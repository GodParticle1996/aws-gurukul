'use strict';
// Lab: Invoice nahi bana (Asli Chaos). SNS → SQS fan-out.
// Round 1 galti: invoice queue par email queue ki policy copy hui — Resource abhi bhi email queue ka ARN (invoice ke liye koi allow nahi).
// Round 2 galti: invoice subscription par filter policy, par scope default (MessageAttributes); publisher type body mein bhejta hai.
const { randomUUID } = require('node:crypto');
const TOPIC = 'shopkaro-order-events', EMAIL = 'shopkaro-email-q', INVOICE = 'shopkaro-invoice-q';

function policyFor(queueArn, topicArn) {
  return JSON.stringify({
    Version: '2012-10-17',
    Statement: [{ Sid: 'AllowOrderEvents', Effect: 'Allow', Principal: { Service: 'sns.amazonaws.com' },
      Action: 'sqs:SendMessage', Resource: queueArn, Condition: { ArnEquals: { 'aws:SourceArn': topicArn } } }],
  });
}
async function names(ctx) {
  const topicArn = (await ctx.json(['sns', 'list-topics'])).Topics.map(t => t.TopicArn).find(a => a.endsWith(':' + TOPIC));
  const q = async n => {
    const url = (await ctx.json(['sqs', 'get-queue-url', '--queue-name', n])).QueueUrl;
    const arn = (await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', url, '--attribute-names', 'QueueArn'])).Attributes.QueueArn;
    return { url, arn };
  };
  return { topicArn, email: await q(EMAIL), invoice: await q(INVOICE) };
}
async function drain(ctx, url) {
  const got = [];
  for (let i = 0; i < 5; i++) {
    const r = await ctx.json(['sqs', 'receive-message', '--queue-url', url, '--max-number-of-messages', '10', '--wait-time-seconds', '1']);
    const msgs = r.Messages || [];
    if (!msgs.length && i > 0) break;
    for (const m of msgs) {
      got.push(m.Body);
      await ctx.run(['sqs', 'delete-message', '--queue-url', url, '--receipt-handle', m.ReceiptHandle]);
    }
  }
  return got;
}
// Ek asli test: publish karo, phir dekho kis queue tak pahuncha. (raw delivery on hai, body seedha aata hai.)
async function probe(ctx, n, events) {
  await drain(ctx, n.email.url); await drain(ctx, n.invoice.url);
  for (const e of events) await ctx.json(['sns', 'publish', '--topic-arn', n.topicArn, '--message', JSON.stringify(e)]);
  await ctx.sleep(1500);
  const ids = bodies => bodies.map(b => { try { return JSON.parse(b).orderId; } catch { return '?'; } });
  return { email: ids(await drain(ctx, n.email.url)), invoice: ids(await drain(ctx, n.invoice.url)) };
}
async function subFor(ctx, n, queueArn) {
  const subs = (await ctx.json(['sns', 'list-subscriptions-by-topic', '--topic-arn', n.topicArn])).Subscriptions || [];
  return subs.find(s => s.Endpoint === queueArn);
}

async function invoicePolicy(ctx, n) {
  const a = await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', n.invoice.url, '--attribute-names', 'Policy']);
  let policy;
  try { policy = JSON.parse(a.Attributes.Policy); } catch { return false; }
  const statements = [].concat(policy?.Statement || []);
  const only = (v, match) => [].concat(v || []).length === 1 && match([].concat(v)[0]);
  return statements.length > 0 && statements.every(s => {
    const source = Object.entries(s.Condition || {}).find(([op]) => ['arnequals', 'arnlike', 'stringequals', 'stringlike'].includes(op.toLowerCase()));
    const arn = Object.entries(source?.[1] || {}).find(([key]) => key.toLowerCase() === 'aws:sourcearn');
    return s.Effect === 'Allow' && only(s.Resource, r => r === n.invoice.arn) &&
      only(s.Action, a => String(a).toLowerCase() === 'sqs:sendmessage') &&
      Object.keys(s.Principal || {}).length === 1 && only(s.Principal?.Service, v => v === 'sns.amazonaws.com') &&
      only(arn?.[1], v => v === n.topicArn);
  });
}

module.exports = {
  async setup(ctx) {
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    const topicArn = (await step(['sns', 'create-topic', '--name', TOPIC])).TopicArn;
    const mk = async n => {
      const url = (await step(['sqs', 'create-queue', '--queue-name', n])).QueueUrl;
      const arn = (await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', url, '--attribute-names', 'QueueArn'])).Attributes.QueueArn;
      return { url, arn };
    };
    const email = await mk(EMAIL), invoice = await mk(INVOICE);
    await step(['sqs', 'set-queue-attributes', '--queue-url', email.url, '--attributes', JSON.stringify({ Policy: policyFor(email.arn, topicArn) })],
      'sqs set-queue-attributes --queue-url $EMAIL_Q --attributes Policy=…');
    // chhupi galti: copy-paste — Resource abhi bhi email queue ka. Wahi file lab folder mein bhi rakho.
    ctx.write('invoice-attrs.json', JSON.stringify({ Policy: policyFor(email.arn, topicArn) }, null, 2) + '\n');
    await ctx.json(['sqs', 'set-queue-attributes', '--queue-url', invoice.url, '--attributes', 'file://invoice-attrs.json']);
    log.push('$ aws sqs set-queue-attributes --queue-url $INVOICE_Q --attributes file://invoice-attrs.json   (kal raat kisi ne lagaya)');
    for (const q of [email, invoice]) {
      await step(['sns', 'subscribe', '--topic-arn', topicArn, '--protocol', 'sqs', '--notification-endpoint', q.arn,
        '--attributes', 'RawMessageDelivery=true'], `sns subscribe --topic-arn $TOPIC --protocol sqs --notification-endpoint ${q === email ? '$EMAIL_ARN' : '$INVOICE_ARN'} --attributes RawMessageDelivery=true`);
    }
    return { ok: true, log, vars: { TOPIC: topicArn, EMAIL_Q: email.url, INVOICE_Q: invoice.url, EMAIL_ARN: email.arn, INVOICE_ARN: invoice.arn },
      note: 'Account taiyaar hai — aur kahin ek galti chhupi hai. Kal raat se email aa rahe hain, invoice nahi.' };
  },

  async fixPolicy(ctx) {
    const n = await names(ctx);
    const scoped = await invoicePolicy(ctx, n);
    const id = randomUUID();
    const got = await probe(ctx, n, [{ type: 'OrderPlaced', orderId: id }]);
    const checks = [
      { name: 'Invoice queue par isi topic ke SNS ko SendMessage ki permission hai', ok: scoped },
      { name: 'Naya order invoice queue tak pahuncha', ok: got.invoice.includes(id) },
      { name: 'Wahi order email queue tak bhi pahuncha', ok: got.email.includes(id) },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, verdict: ok ? 'Invoice wapas ban rahe hain! SNS ko ab invoice queue mein likhne ki ijaazat hai.' :
      'Abhi bhi kuch gadbad hai. Laal line dekho.' };
  },

  async round2(ctx) {
    const n = await names(ctx);
    const sub = await subFor(ctx, n, n.invoice.arn);
    await ctx.json(['sns', 'set-subscription-attributes', '--subscription-arn', sub.SubscriptionArn,
      '--attribute-name', 'FilterPolicy', '--attribute-value', JSON.stringify({ type: ['OrderPlaced'] })]);
    return { ok: true, vars: { INVOICE_SUB: sub.SubscriptionArn },
      log: ['$ aws sns set-subscription-attributes --subscription-arn $INVOICE_SUB --attribute-name FilterPolicy --attribute-value \'{"type":["OrderPlaced"]}\'   (marketing team)'],
      note: 'Agle din marketing team ne invoice subscription par filter lagaya: sirf OrderPlaced invoice mein jaaye, cancel nahi.' };
  },

  async fixFilter(ctx) {
    const n = await names(ctx);
    const sub = await subFor(ctx, n, n.invoice.arn);
    const attrs = sub ? (await ctx.json(['sns', 'get-subscription-attributes', '--subscription-arn', sub.SubscriptionArn])).Attributes : {};
    let fp = null;
    try { fp = JSON.parse(attrs.FilterPolicy || 'null'); } catch {}
    const placed = randomUUID(), cancelled = randomUUID();
    const got = await probe(ctx, n, [{ type: 'OrderPlaced', orderId: placed }, { type: 'OrderCancelled', orderId: cancelled }]);
    const checks = [
      { name: 'Filter abhi bhi laga hai (hataya nahi)', ok: Array.isArray(fp?.type) && fp.type.length === 1 && fp.type[0] === 'OrderPlaced', detail: fp ? JSON.stringify(fp) : 'filter hata diya — ab cancel bhi invoice banayega' },
      { name: 'Filter ka scope MessageBody hai', ok: attrs.FilterPolicyScope === 'MessageBody' },
      { name: 'Queue policy ab bhi isi topic ke liye hai', ok: await invoicePolicy(ctx, n) },
      { name: 'OrderPlaced invoice tak pahuncha', ok: got.invoice.includes(placed), detail: 'invoice ko mile: ' + (got.invoice.join(', ') || 'kuch nahi') },
      { name: 'OrderCancelled invoice tak NAHI pahuncha', ok: !got.invoice.includes(cancelled) },
      { name: 'Email queue ko dono mile', ok: got.email.includes(placed) && got.email.includes(cancelled), detail: 'email ko mile: ' + got.email.join(', ') },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, verdict: ok ? 'Filter ab sahi jagah (message body) dekh raha hai.' : 'Abhi theek nahi. Laal line dekho.' };
  },
};

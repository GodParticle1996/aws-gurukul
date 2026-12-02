'use strict';
// Lab: Order event kho gaya (Asli Chaos + Replay). EventBridge custom bus → do rules → do SQS queues, aur ek archive.
// Galti: order service ke naye version ne detail-type "OrderPlaced" se "Order Placed" kar diya. invoice-rule ka pattern
// purana naam dhoondhta hai, toh naye events kisi invoice tak nahi pahunche (email-rule sirf source dekhta hai, woh chalta raha).
// Theek karne ke baad: archive se sirf invoice-rule ke liye replay (FilterArns), warna customers ko email dobara jaayenge.
const { randomUUID } = require('node:crypto');
const BUS = 'shopkaro-bus', ARCHIVE = 'shopkaro-archive', SOURCE = 'shopkaro.orders';
const EMAIL = 'shopkaro-email-q', INVOICE = 'shopkaro-invoice-q', EMAIL_RULE = 'email-rule', INVOICE_RULE = 'invoice-rule';
const OLD = ['O-101', 'O-102'], LOST = ['O-103', 'O-104', 'O-105', 'O-106', 'O-107'];

const queuePolicy = (queueArn, ruleArn) => JSON.stringify({
  Version: '2012-10-17',
  Statement: [{ Effect: 'Allow', Principal: { Service: 'events.amazonaws.com' }, Action: 'sqs:SendMessage',
    Resource: queueArn, Condition: { ArnEquals: { 'aws:SourceArn': ruleArn } } }],
});
const entry = (detailType, orderId, source = SOURCE) =>
  ({ Source: source, DetailType: detailType, Detail: JSON.stringify({ orderId, amount: 499 }), EventBusName: BUS });
const isoNow = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

// Queue ke messages padho bina delete kiye (5 s ke liye chhupao, phir wapas dikhte hain). Check beech mein toote toh saboot bacha rahe.
// handles: fail hone par inhi se delete karo (chhupe messages drain ko nahi dikhte).
async function peek(ctx, url, handles = []) {
  const got = [], seen = new Set();
  for (let i = 0; i < 8; i++) {
    const r = await ctx.json(['sqs', 'receive-message', '--queue-url', url, '--max-number-of-messages', '10', '--wait-time-seconds', '1',
      '--visibility-timeout', '5']);
    const msgs = (r.Messages || []).filter(m => !seen.has(m.MessageId));
    if (!msgs.length) break;
    for (const m of msgs) { seen.add(m.MessageId); handles.push([url, m.ReceiptHandle]); try { got.push(JSON.parse(m.Body)); } catch { got.push({}); } }
  }
  return got;
}

async function names(ctx) {
  const q = async n => {
    const url = (await ctx.json(['sqs', 'get-queue-url', '--queue-name', n])).QueueUrl;
    const arn = (await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', url, '--attribute-names', 'QueueArn'])).Attributes.QueueArn;
    return { url, arn };
  };
  const busArn = (await ctx.json(['events', 'describe-event-bus', '--name', BUS])).Arn;
  const archiveArn = (await ctx.json(['events', 'describe-archive', '--archive-name', ARCHIVE])).ArchiveArn;
  const rule = (await ctx.json(['events', 'describe-rule', '--name', INVOICE_RULE, '--event-bus-name', BUS]));
  return { busArn, archiveArn, rule, email: await q(EMAIL), invoice: await q(INVOICE) };
}
// Queue khaali karo; har message ka EventBridge event lautao.
async function drain(ctx, url) {
  const got = [];
  for (let i = 0; i < 8; i++) {
    const r = await ctx.json(['sqs', 'receive-message', '--queue-url', url, '--max-number-of-messages', '10', '--wait-time-seconds', '1']);
    const msgs = r.Messages || [];
    if (!msgs.length) break;
    for (const m of msgs) {
      try { got.push(JSON.parse(m.Body)); } catch { got.push({}); }
      await ctx.json(['sqs', 'delete-message', '--queue-url', url, '--receipt-handle', m.ReceiptHandle]);
    }
  }
  return got;
}
async function put(ctx, entries) {
  const r = await ctx.json(['events', 'put-events', '--entries', JSON.stringify(entries)]);
  if (r.FailedEntryCount) throw new Error('put-events fail hua: ' + JSON.stringify(r.Entries));
}

module.exports = {
  async setup(ctx) {
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    const busArn = (await step(['events', 'create-event-bus', '--name', BUS])).EventBusArn;
    const archiveArn = (await step(['events', 'create-archive', '--archive-name', ARCHIVE, '--event-source-arn', busArn,
      '--retention-days', '7'], `events create-archive --archive-name ${ARCHIVE} --event-source-arn $BUS_ARN --retention-days 7`)).ArchiveArn;
    const mkQueue = async n => {
      const url = (await step(['sqs', 'create-queue', '--queue-name', n])).QueueUrl;
      const arn = (await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', url, '--attribute-names', 'QueueArn'])).Attributes.QueueArn;
      return { url, arn };
    };
    const email = await mkQueue(EMAIL), invoice = await mkQueue(INVOICE);
    const invoicePattern = { source: [SOURCE], 'detail-type': ['OrderPlaced'] };
    const rules = {};
    for (const [rule, q, pattern] of [[EMAIL_RULE, email, { source: [SOURCE] }], [INVOICE_RULE, invoice, invoicePattern]]) {
      rules[rule] = (await step(['events', 'put-rule', '--name', rule, '--event-bus-name', BUS, '--event-pattern', JSON.stringify(pattern)])).RuleArn;
      await step(['sqs', 'set-queue-attributes', '--queue-url', q.url, '--attributes', JSON.stringify({ Policy: queuePolicy(q.arn, rules[rule]) })],
        `sqs set-queue-attributes --queue-url <${rule} ki queue> --attributes Policy=…   (sirf is rule ko SendMessage)`);
      await step(['events', 'put-targets', '--rule', rule, '--event-bus-name', BUS, '--targets', JSON.stringify([{ Id: 'q', Arn: q.arn }])],
        `events put-targets --rule ${rule} --event-bus-name ${BUS} --targets Id=q,Arn=<queue ARN>`);
    }
    // Kal shaam: purana version (OrderPlaced). Phir deploy. Phir naya version ("Order Placed").
    await put(ctx, OLD.map(id => entry('OrderPlaced', id)));
    log.push(`$ (order service v1) ${OLD.length} orders: ${OLD.join(', ')}   detail-type "OrderPlaced"`);
    await ctx.sleep(1500);
    const from = isoNow();
    await ctx.sleep(1200);
    await put(ctx, LOST.map(id => entry('Order Placed', id)));
    log.push(`$ (deploy ke baad, order service v2) ${LOST.length} orders: ${LOST.join(', ')}`);
    await ctx.sleep(1200);
    const to = isoNow();
    await ctx.sleep(1500);
    // Email aur invoice services ne apne messages utha liye (queues khaali).
    await drain(ctx, email.url); await drain(ctx, invoice.url);
    ctx.write('invoice-pattern.json', JSON.stringify(invoicePattern, null, 2) + '\n');
    ctx.write('last-event.json', JSON.stringify({
      version: '0', id: randomUUID(), 'detail-type': 'Order Placed', source: SOURCE, account: '000000000000',
      time: to, region: ctx.region, resources: [], detail: { orderId: LOST[LOST.length - 1], amount: 499 },
    }, null, 2) + '\n');
    return { ok: true, log,
      vars: { BUS, BUS_ARN: busArn, ARCHIVE_ARN: archiveArn, EMAIL_Q: email.url, INVOICE_Q: invoice.url,
        INVOICE_RULE_ARN: rules[INVOICE_RULE], FROM: from, TO: to },
      note: `Kal ${OLD.length} orders purane version se aaye (invoice bane). Deploy ke baad ${LOST.length} orders ($FROM se $TO ke beech) — ` +
        'emails gaye, invoice ek bhi nahi. Lab folder: invoice-pattern.json (rule ka pattern), last-event.json (naye version ka ek event).' };
  },

  async fixRule(ctx) {
    const n = await names(ctx);
    let pattern = null;
    try { pattern = JSON.parse(n.rule.EventPattern); } catch { /* checked below */ }
    const targets = (await ctx.json(['events', 'list-targets-by-rule', '--rule', INVOICE_RULE, '--event-bus-name', BUS])).Targets || [];
    // Asli test: chaar naye events, unique ids ke saath.
    const id = () => 'TEST-' + randomUUID().slice(0, 8);
    const ids = { placed: id(), placedNew: id(), cancelled: id(), shipped: id(), other: id() };
    await drain(ctx, n.invoice.url); await drain(ctx, n.email.url);
    await put(ctx, [entry('OrderPlaced', ids.placed), entry('Order Placed', ids.placedNew), entry('Order Cancelled', ids.cancelled),
      entry('Order Shipped', ids.shipped), entry('Order Placed', ids.other, 'shopkaro.marketing')]);
    await ctx.sleep(1500);
    const got = (await drain(ctx, n.invoice.url)).map(e => e.detail?.orderId);
    await drain(ctx, n.email.url);
    const checks = [
      { name: 'invoice-rule ENABLED hai aur target abhi bhi invoice queue', ok: n.rule.State === 'ENABLED' && targets.some(t => t.Arn === n.invoice.arn),
        detail: n.rule.State },
      { name: 'Pattern mein source abhi bhi sirf shopkaro.orders',
        ok: [JSON.stringify([SOURCE]), JSON.stringify([{ prefix: SOURCE }])].includes(JSON.stringify(pattern?.source)),
        detail: JSON.stringify(pattern?.source || null) },
      { name: 'Purana naam (OrderPlaced) invoice tak pahuncha', ok: got.includes(ids.placed) },
      { name: 'Naya naam (Order Placed) invoice tak pahuncha', ok: got.includes(ids.placedNew) },
      { name: 'Order Cancelled invoice tak NAHI pahuncha', ok: !got.includes(ids.cancelled) },
      { name: 'Order Shipped invoice tak NAHI pahuncha (sirf do sahi naam chalne chahiye, baaki sab nahi)', ok: !got.includes(ids.shipped) },
      { name: 'Doosre source (shopkaro.marketing) ka event invoice tak NAHI pahuncha', ok: !got.includes(ids.other) },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, verdict: ok ? 'Rule theek! Ab naye orders ke invoice banenge — dono naam se.' : 'Abhi theek nahi.' };
  },

  async checkReplay(ctx) {
    const n = await names(ctx);
    const list = async () => (await ctx.json(['events', 'list-replays', '--event-source-arn', n.archiveArn])).Replays || [];
    let replays = await list();
    for (let i = 0; i < 30 && replays.some(r => ['STARTING', 'RUNNING'].includes(r.State)); i++) { await ctx.sleep(1000); replays = await list(); }
    if (!replays.length) return { ok: false, verdict: 'Abhi koi replay nahi chala. Pehle aws events start-replay chalao.' };
    await ctx.sleep(2000);
    // Sirf replay se aaye messages gino (unmein "replay-name" hota hai) — haath se bheje messages nahi.
    const handles = [];
    const invoice = (await peek(ctx, n.invoice.url, handles)).filter(e => e['replay-name']);
    const email = await peek(ctx, n.email.url, handles);
    const count = {};
    invoice.forEach(e => { const id = e.detail?.orderId; count[id] = (count[id] || 0) + 1; });
    const restored = LOST.filter(id => count[id] >= 1).length;
    const extra = invoice.length - restored;
    const emailedAgain = email.filter(e => e['replay-name']).length;
    const done = replays.filter(r => r.State === 'COMPLETED').length;
    const used = [...new Set(invoice.map(e => e['replay-name']))];
    const filters = [];
    for (const name of used) filters.push((await ctx.json(['events', 'describe-replay', '--replay-name', name])).Destination?.FilterArns || []);
    const filterOk = filters.length > 0 && filters.every(f => f.length === 1 && f[0] === n.rule.Arn);
    const emailRule = await ctx.json(['events', 'describe-rule', '--name', EMAIL_RULE, '--event-bus-name', BUS]);
    const emailTargets = (await ctx.json(['events', 'list-targets-by-rule', '--rule', EMAIL_RULE, '--event-bus-name', BUS])).Targets || [];
    const emailRuleOk = emailRule.State === 'ENABLED' && emailTargets.some(t => t.Arn === n.email.arn);
    const rows = [
      { label: 'Khoye invoices wapas bane (5 mein se, replay se)', value: restored, ok: restored === LOST.length },
      { label: 'Extra / dobara invoice (purane ya duplicate)', value: extra, ok: extra === 0 },
      { label: 'Customers ko dobara email', value: emailedAgain, ok: emailedAgain === 0 },
      { label: 'Replay ka FilterArns = sirf invoice-rule', value: filterOk ? 'haan' : JSON.stringify(filters[0] || null), ok: filterOk },
      { label: 'email-rule abhi bhi ENABLED (naye orders ke email chalte rahein)', value: emailRule.State, ok: emailRuleOk },
      { label: 'Replays COMPLETED', value: `${done}/${replays.length}`, ok: done === replays.length },
    ];
    const ok = rows.every(r => r.ok);
    let verdict = 'Sahi replay! Sirf khoye orders, sirf invoice rule ko.';
    if (!ok) {
      verdict = !emailRuleOk ? 'email-rule band hai ya uska target hata — naye customers ko email nahi jaayega. Use wapas chalu karo ' +
          '(aws events enable-rule), aur replay mein FilterArns se sirf invoice-rule chuno.'
        : emailedAgain ? 'Replay saari rules ko gaya — customers ko email dobara chale gaye. FilterArns se sirf invoice-rule chuno.'
        : !filterOk && restored ? 'Replay mein FilterArns sirf invoice-rule ka ARN hona chahiye ($INVOICE_RULE_ARN).'
        : extra ? 'Window bada tha ya replay do baar chala — kuch invoice dobara bane. $FROM aur $TO ke beech hi replay karo.'
        : 'Saare 5 invoice nahi bane. Kya rule pehle theek hua? Kya window $FROM se $TO hai?';
      for (const [u, h] of handles) await ctx.json(['sqs', 'delete-message', '--queue-url', u, '--receipt-handle', h]);
      await drain(ctx, n.invoice.url); await drain(ctx, n.email.url);
      verdict += ' (Dono queues saaf kar di hain — naye replay naam se dobara try karo.)';
    }
    return { ok, rows, verdict };
  },
};

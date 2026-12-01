'use strict';
// Lab: Ek kharab order, poora batch? (Code lab). Learner apna SQS batch handler likhta hai (partial batch response).
const fs = require('fs');
const { randomUUID, randomInt } = require('node:crypto');
const path = require('path');
const FN = 'shopkaro-packing', ROLE = 'shopkaro-packing-role', Q = 'shopkaro-packing-q', DLQ = 'shopkaro-packing-dlq';
const FN_TIMEOUT = 2;

const STARTER = `import json


def process(order):
    """Order pack karo. Galat pincode par ValueError."""
    if order.get("pincode") == "00000":
        raise ValueError("galat pincode")
    return "packed " + order["orderId"]


def handler(event, context):
    # TODO: har record ke liye process() chalao.
    # Jo record fail ho (kharab JSON bhi!), sirf uska messageId batchItemFailures mein lautao.
    for rec in event["Records"]:
        order = json.loads(rec["body"])
        process(order)   # abhi: ek bhi fail = poora batch fail
    return {}
`;

const trust = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] });
const rec = (id, body) => ({ messageId: id, receiptHandle: 'rh-' + id, body, attributes: { ApproximateReceiveCount: '1' },
  messageAttributes: {}, eventSource: 'aws:sqs', eventSourceARN: `arn:aws:sqs:ap-south-1:000000000000:${Q}`, awsRegion: 'ap-south-1' });
const order = (id, pin) => JSON.stringify({ orderId: id, pincode: pin || '560001' });

async function waitFn(ctx) {
  for (let i = 0; i < 30; i++) {
    const c = await ctx.json(['lambda', 'get-function-configuration', '--function-name', FN]);
    if (c.State === 'Active' && (!c.LastUpdateStatus || c.LastUpdateStatus === 'Successful')) return c;
    if (c.LastUpdateStatus === 'Failed') return c;
    await ctx.sleep(300);
  }
  return null;
}
async function invoke(ctx, event) {
  ctx.write('event.json', JSON.stringify(event));
  const r = await ctx.run(['lambda', 'invoke', '--function-name', FN, '--payload', 'fileb://event.json', 'out.json']);
  if (r.code !== 0) return { error: r.stderr.trim().slice(0, 300) };
  const meta = JSON.parse(r.stdout || '{}');
  try { return { fnError: meta.FunctionError, body: JSON.parse(fs.readFileSync(path.join(ctx.dir, 'out.json'), 'utf8')) }; }
  catch { return { error: 'Function ka JSON jawab padh nahi paaye.' }; }
}
const failedIds = body => (body && Array.isArray(body.batchItemFailures) ? body.batchItemFailures.map(f => f && f.itemIdentifier).sort() : null);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b.slice().sort());
// AWS: koi failure nahi ho toh null, {} ya batchItemFailures: [] — teeno "sab safal" maane jaate hain
const allOk = r => !r.error && !r.fnError && (r.body == null || (typeof r.body === 'object' && !Array.isArray(r.body) &&
  (Object.keys(r.body).length === 0 || r.body.batchItemFailures === null || (Array.isArray(r.body.batchItemFailures) && !r.body.batchItemFailures.length))));

module.exports = {
  async setup(ctx) {
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    const role = (await step(['iam', 'create-role', '--role-name', ROLE, '--assume-role-policy-document', trust],
      `iam create-role --role-name ${ROLE} --assume-role-policy-document <lambda trust>`)).Role.Arn;
    await ctx.zip('fn.zip', { 'handler.py': STARTER });
    await step(['lambda', 'create-function', '--function-name', FN, '--runtime', 'python3.12', '--handler', 'handler.handler',
      '--role', role, '--zip-file', 'fileb://fn.zip', '--timeout', String(FN_TIMEOUT)],
    `lambda create-function --function-name ${FN} --runtime python3.12 --handler handler.handler --timeout ${FN_TIMEOUT} --zip-file fileb://fn.zip`);
    const cfg = await waitFn(ctx);
    if (!cfg || cfg.LastUpdateStatus === 'Failed') throw new Error('Function taiyaar nahi hua. Setup dobara karo.');
    ctx.write('sample-event.json', JSON.stringify({ Records: [rec('s1', order('O-11')), rec('s2', order('O-12', '00000')), rec('s3', order('O-13')),
      rec('s4', order('O-14')), rec('s5', order('O-15'))] }, null, 2) + '\n');
    return { ok: true, log, vars: { FN }, note: `Function ${FN} starter code ke saath deploy hua. Ab neeche editor mein code theek karo.` };
  },

  async deployTest(ctx, input) {
    const code = String(input.code || '');
    if (!code.trim()) return { ok: false, verdict: 'Code khaali hai.' };
    await ctx.zip('fn.zip', { 'handler.py': code });
    const up = await ctx.run(['lambda', 'update-function-code', '--function-name', FN, '--zip-file', 'fileb://fn.zip']);
    if (up.code !== 0) return { ok: false, verdict: 'Deploy fail: ' + up.stderr.trim().slice(0, 300) };
    const c = await waitFn(ctx);
    if (!c || c.LastUpdateStatus === 'Failed') return { ok: false, verdict: 'Deploy poora nahi hua: ' + (c?.LastUpdateStatusReason || 'timeout') };

    const badPin = rec(randomUUID(), order('O-2', '00000')), badJson = rec(randomUUID(), '{oops');
    const records = [badPin, badJson, ...['O-1', 'O-3', 'O-5'].map(id => rec(randomUUID(), order(id)))];
    for (let i = records.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [records[i], records[j]] = [records[j], records[i]];
    }
    const mixed = await invoke(ctx, { Records: records });
    const good = await invoke(ctx, { Records: [rec(randomUUID(), order('O-7')), rec(randomUUID(), order('O-8'))] });
    const empty = await invoke(ctx, { Records: [] });
    const show = r => r.error ? 'error: ' + r.error : r.fnError ? 'function crash (' + r.fnError + '): ' + JSON.stringify(r.body).slice(0, 160) : JSON.stringify(r.body);
    const checks = [
      { name: 'Mixed batch: function crash nahi hua', ok: !mixed.error && !mixed.fnError, detail: show(mixed) },
      { name: 'Mixed batch: sirf galat pincode aur kharab JSON ke messageId lautaye', ok: !mixed.fnError && same(failedIds(mixed.body) || ['x'], [badPin.messageId, badJson.messageId]),
        detail: 'lautaye: ' + JSON.stringify(failedIds(mixed.body)) },
      { name: 'Sab achhe orders: koi failure nahi lautaya', ok: allOk(good), detail: show(good) },
      { name: 'Khaali event: crash nahi, koi failure nahi', ok: allOk(empty), detail: show(empty) },
    ];
    const ok = checks.every(x => x.ok);
    return { ok, checks, verdict: ok ? 'Handler sahi! Ek kharab order ab sirf khud ko retry karwata hai, baaki 3 ko dobara bhejne ke liye nahi kehta.' :
      'Abhi theek nahi. Detail padho — function ne kya lautaya?' };
  },

  async liveRun(ctx) {
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    const dlq = await step(['sqs', 'create-queue', '--queue-name', DLQ]);
    const dlqArn = (await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', dlq.QueueUrl, '--attribute-names', 'QueueArn'])).Attributes.QueueArn;
    const attrs = JSON.stringify({ VisibilityTimeout: '12', RedrivePolicy: JSON.stringify({ deadLetterTargetArn: dlqArn, maxReceiveCount: '5' }) });
    const q = await ctx.tryJson(['sqs', 'get-queue-url', '--queue-name', Q]) || await step(['sqs', 'create-queue', '--queue-name', Q]);
    const qUrl = q.QueueUrl;
    await step(['sqs', 'set-queue-attributes', '--queue-url', qUrl, '--attributes', attrs]);
    const qArn = (await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', qUrl, '--attribute-names', 'QueueArn'])).Attributes.QueueArn;
    await step(['iam', 'put-role-policy', '--role-name', ROLE, '--policy-name', 'queue-padho', '--policy-document', JSON.stringify({
      Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'sqs:GetQueueAttributes'], Resource: qArn }] })],
    `iam put-role-policy --role-name ${ROLE} --policy-name queue-padho --policy-document <sirf is queue ke 3 actions>`);
    const mappings = await ctx.json(['lambda', 'list-event-source-mappings', '--function-name', FN, '--event-source-arn', qArn]);
    const mapping = mappings.EventSourceMappings[0];
    if (!mapping) await step(['lambda', 'create-event-source-mapping', '--function-name', FN, '--event-source-arn', qArn,
      '--batch-size', '10', '--function-response-types', 'ReportBatchItemFailures']);
    else if (mapping.State === 'Disabled' || mapping.BatchSize !== 10 || !mapping.FunctionResponseTypes?.includes('ReportBatchItemFailures'))
      await step(['lambda', 'update-event-source-mapping', '--uuid', mapping.UUID, '--enabled', '--batch-size', '10', '--function-response-types', 'ReportBatchItemFailures']);
    const tag = randomUUID() + '-';
    const ids = [];
    const entries = [];
    for (let i = 1; i <= 10; i++) {
      const bad = i === 4 || i === 9;
      ids.push({ id: tag + i, bad });
      entries.push({ Id: 'e' + i, MessageBody: order(tag + i, bad ? '00000' : null) });
    }
    const sent = await step(['sqs', 'send-message-batch', '--queue-url', qUrl, '--entries', JSON.stringify(entries)], 'sqs send-message-batch --queue-url <packing-q> --entries <10 orders, 2 zehreele>');
    if (sent.Successful?.length !== entries.length || sent.Failed?.length) return { ok: false, verdict: 'Saare 10 orders queue tak nahi pahunche. Dobara chalao.' };
    let left = -1;
    for (let i = 0; i < 60; i++) {
      await ctx.sleep(2000);
      const a = (await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', qUrl, '--attribute-names',
        'ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'])).Attributes;
      left = Number(a.ApproximateNumberOfMessages) + Number(a.ApproximateNumberOfMessagesNotVisible);
      if (left === 0) break;
    }
    const inDlq = new Set();
    for (;;) {
      const r = await ctx.json(['sqs', 'receive-message', '--queue-url', dlq.QueueUrl, '--max-number-of-messages', '10', '--wait-time-seconds', '1']);
      if (!r.Messages?.length) break;
      for (const m of r.Messages) {
        const id = JSON.parse(m.Body).orderId;
        if (id?.startsWith(tag)) inDlq.add(id);
        await ctx.json(['sqs', 'delete-message', '--queue-url', dlq.QueueUrl, '--receipt-handle', m.ReceiptHandle]);
      }
    }
    const bad = ids.filter(x => x.bad && inDlq.has(x.id)).length;
    const rows = [
      { label: 'Queue khaali hui', value: left === 0 ? 'haan' : `nahi (${left} baaki)`, ok: left === 0 },
      { label: 'Isi round ke zehreele orders DLQ mein', value: bad, ok: bad === 2 },
      { label: 'Isi round ke doosre orders DLQ mein', value: inDlq.size - bad, ok: inDlq.size === bad },
    ];
    const ok = rows.every(r => r.ok);
    return { ok, rows, log, verdict: ok ? 'Asli pipeline mein bhi: source queue khaali hai. Is round ke sirf 2 zehreele orders DLQ mein mile.' : 'Kuch gadbad — upar ki laal line dekho.' };
  },
};
module.exports.STARTER = STARTER;

'use strict';
// Lab: Zehreela order (SQS visibility timeout, maxReceiveCount, DLQ, retention).
const Q = 'shopkaro-orders', DLQ = 'shopkaro-orders-dlq';

async function urls(ctx) {
  const main = await ctx.json(['sqs', 'get-queue-url', '--queue-name', Q]);
  const dlq = await ctx.json(['sqs', 'get-queue-url', '--queue-name', DLQ]);
  return { ORDERS: main.QueueUrl, DLQ: dlq.QueueUrl };
}
async function attrs(ctx, url) {
  return (await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', url, '--attribute-names', 'All'])).Attributes || {};
}

module.exports = {
  async setup(ctx) {
    const log = [];
    const step = async (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    const dlq = await step(['sqs', 'create-queue', '--queue-name', DLQ]);
    const dlqArn = (await attrs(ctx, dlq.QueueUrl)).QueueArn;
    const redrive = JSON.stringify({ deadLetterTargetArn: dlqArn, maxReceiveCount: '3' });
    const main = await step(['sqs', 'create-queue', '--queue-name', Q, '--attributes',
      JSON.stringify({ VisibilityTimeout: '15', ReceiveMessageWaitTimeSeconds: '2', RedrivePolicy: redrive })],
    `sqs create-queue --queue-name ${Q} --attributes VisibilityTimeout=15,ReceiveMessageWaitTimeSeconds=2,RedrivePolicy={maxReceiveCount:3 → ${DLQ}}`);
    await step(['sqs', 'send-message', '--queue-url', main.QueueUrl, '--message-body',
      JSON.stringify({ orderId: '1042', amount: 1499, pincode: '00000' })], `sqs send-message --queue-url $ORDERS --message-body '{"orderId":"1042",...}'`);
    return { ok: true, log, vars: { ORDERS: main.QueueUrl, DLQ: dlq.QueueUrl, DLQ_ARN: dlqArn },
      note: 'Account taiyaar. Neeche $ORDERS aur $DLQ variables hain — command mein seedhe likh sakte ho.' };
  },

  async fixVisibility(ctx) {
    const u = await urls(ctx);
    const a = await attrs(ctx, u.ORDERS);
    const dlqArn = (await attrs(ctx, u.DLQ)).QueueArn;
    const vt = Number(a.VisibilityTimeout);
    let rp = {};
    try { rp = JSON.parse(a.RedrivePolicy || '{}'); } catch {}
    const checks = [
      { name: 'Visibility timeout ≥ 60 second', ok: vt >= 60, detail: 'abhi ' + vt + ' s' },
      { name: 'Visibility timeout ≤ 900 second (is lab ki hadd: bahut lamba = crash ke baad order der se lautega)', ok: vt <= 900, detail: vt + ' s' },
      { name: 'DLQ redrive abhi bhi laga hai (maxReceiveCount 3)', ok: String(rp.maxReceiveCount) === '3' && rp.deadLetterTargetArn === dlqArn,
        detail: a.RedrivePolicy ? 'maxReceiveCount ' + rp.maxReceiveCount : 'RedrivePolicy gayab!' },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, verdict: ok ? '40 second ke kaam ke beech jaldi retry ka risk ghat gaya. Payment dobara aaye toh bhi order ID se pehle hua charge check karo.' :
      'Abhi theek nahi. Upar laal line dekho.' };
  },

  async fixRetention(ctx) {
    const u = await urls(ctx);
    const d = await attrs(ctx, u.DLQ), m = await attrs(ctx, u.ORDERS);
    const dr = Number(d.MessageRetentionPeriod), mr = Number(m.MessageRetentionPeriod);
    const checks = [
      { name: 'DLQ retention = 14 din (1209600 s)', ok: dr === 1209600, detail: 'abhi ' + dr + ' s (' + (dr / 86400).toFixed(1) + ' din)' },
      { name: 'DLQ retention main queue se lambi', ok: dr > mr, detail: 'main ' + (mr / 86400).toFixed(1) + ' din' },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, verdict: ok ? 'Ab order pehli baar bheje jaane ke 14 din baad tak rahega (source queue mein bita waqt bhi gina jaata hai).' : 'Abhi theek nahi.' };
  },
};

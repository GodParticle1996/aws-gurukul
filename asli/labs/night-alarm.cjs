'use strict';
// Lab: Raat 2 baje kaun jagayega? CloudWatch alarm on a DLQ → SNS → on-call queue (pager ki jagah).
// Galti: teammate ka alarm DLQ ke NumberOfMessagesSent par hai. Redrive se DLQ mein aaye messages is metric mein nahi ginte,
// toh alarm kabhi nahi bajta. Fix: ApproximateNumberOfMessagesVisible (DLQ par), aur asli test: alarm baje + pager ko message.
const Q = 'shopkaro-pay-q', DLQ = 'shopkaro-pay-dlq', TOPIC = 'shopkaro-oncall', PAGER = 'shopkaro-oncall-q', ALARM = 'pay-dlq-alarm';
const ACCOUNT = '000000000000';

async function url(ctx, name) { return (await ctx.json(['sqs', 'get-queue-url', '--queue-name', name])).QueueUrl; }
async function depth(ctx, u) {
  return Number((await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', u, '--attribute-names', 'ApproximateNumberOfMessages']))
    .Attributes.ApproximateNumberOfMessages || 0);
}
async function alarm(ctx) {
  return (await ctx.json(['cloudwatch', 'describe-alarms', '--alarm-names', ALARM])).MetricAlarms?.[0] || null;
}
// Pager queue se alarm notifications padho. remove=false: sirf dekho (visibility 0), taaki saboot bacha rahe —
// check beech mein toot jaaye (page reload) toh agla check bhi wahi message dekhe.
async function pages(ctx, remove) {
  const u = await url(ctx, PAGER), out = [];
  for (let i = 0; i < (remove ? 5 : 3); i++) {
    const r = await ctx.json(['sqs', 'receive-message', '--queue-url', u, '--max-number-of-messages', '10', '--wait-time-seconds', '1',
      ...(remove ? [] : ['--visibility-timeout', '0'])]);
    if (!r.Messages?.length) { if (remove) break; continue; }
    for (const m of r.Messages) {
      try { out.push(JSON.parse(m.Body)); } catch { out.push({}); }
      if (remove) await ctx.json(['sqs', 'delete-message', '--queue-url', u, '--receipt-handle', m.ReceiptHandle]);
    }
    if (!remove) break;
  }
  return out;
}
async function waitState(ctx, want, secs) {
  let a = await alarm(ctx);
  for (let t = 0; t < secs && a?.StateValue !== want; t += 5) { await ctx.sleep(5000); a = await alarm(ctx); }
  return a;
}

module.exports = {
  async setup(ctx) {
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    const dlqUrl = (await step(['sqs', 'create-queue', '--queue-name', DLQ])).QueueUrl;
    const dlqArn = `arn:aws:sqs:${ctx.region}:${ACCOUNT}:${DLQ}`;
    // Visibility 1 s aur maxReceiveCount 1 sirf lab ki speed ke liye.
    const qUrl = (await step(['sqs', 'create-queue', '--queue-name', Q, '--attributes', JSON.stringify({ VisibilityTimeout: '1',
      RedrivePolicy: JSON.stringify({ deadLetterTargetArn: dlqArn, maxReceiveCount: '1' }) })],
    `sqs create-queue --queue-name ${Q} --attributes VisibilityTimeout=1,RedrivePolicy={…DLQ, maxReceiveCount 1}`)).QueueUrl;
    const topicArn = (await step(['sns', 'create-topic', '--name', TOPIC])).TopicArn;
    const pagerUrl = (await step(['sqs', 'create-queue', '--queue-name', PAGER])).QueueUrl;
    const pagerArn = `arn:aws:sqs:${ctx.region}:${ACCOUNT}:${PAGER}`;
    await step(['sqs', 'set-queue-attributes', '--queue-url', pagerUrl, '--attributes', JSON.stringify({ Policy: JSON.stringify({
      Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'sns.amazonaws.com' }, Action: 'sqs:SendMessage',
        Resource: pagerArn, Condition: { ArnEquals: { 'aws:SourceArn': topicArn } } }] }) })],
    `sqs set-queue-attributes --queue-url $PAGER_Q --attributes Policy=…   (sirf ${TOPIC} topic likh sakta hai)`);
    await step(['sns', 'subscribe', '--topic-arn', topicArn, '--protocol', 'sqs', '--notification-endpoint', pagerArn, '--attributes', 'RawMessageDelivery=true']);
    await step(['cloudwatch', 'put-metric-alarm', '--alarm-name', ALARM, '--namespace', 'AWS/SQS', '--metric-name', 'NumberOfMessagesSent',
      '--dimensions', `Name=QueueName,Value=${DLQ}`, '--statistic', 'Sum', '--period', '60', '--evaluation-periods', '1',
      '--threshold', '0', '--comparison-operator', 'GreaterThanThreshold', '--alarm-actions', topicArn],
    `cloudwatch put-metric-alarm --alarm-name ${ALARM} --namespace AWS/SQS --metric-name NumberOfMessagesSent ` +
      `--dimensions Name=QueueName,Value=${DLQ} --statistic Sum --period 60 --evaluation-periods 1 --threshold 0 ` +
      '--comparison-operator GreaterThanThreshold --alarm-actions $TOPIC   (teammate ne banaya tha)');
    return { ok: true, log, vars: { PAY_Q: qUrl, DLQ: dlqUrl, DLQ_NAME: DLQ, TOPIC: topicArn, PAGER_Q: pagerUrl, ALARM },
      note: `Teammate ka alarm ${ALARM} DLQ par laga hai aur SNS topic ${TOPIC} ko bhejta hai. ${PAGER} queue = on-call ka pager.` };
  },

  // 3 zehreele orders: consumer har baar fail, maxReceiveCount ke baad SQS khud DLQ mein daalta hai (redrive).
  async poison(ctx) {
    const qUrl = await url(ctx, Q), dlqUrl = await url(ctx, DLQ);
    const before = await depth(ctx, dlqUrl);
    for (let i = 1; i <= 3; i++) await ctx.json(['sqs', 'send-message', '--queue-url', qUrl, '--message-body', JSON.stringify({ orderId: `P-${i}`, pincode: '00000' })]);
    for (let i = 0; i < 6 && (await depth(ctx, dlqUrl)) < before + 3; i++) {
      await ctx.json(['sqs', 'receive-message', '--queue-url', qUrl, '--max-number-of-messages', '10']);   // consumer crash: delete nahi
      await ctx.sleep(1500);
    }
    const d = await depth(ctx, dlqUrl);
    const a = await waitState(ctx, 'ALARM', 100);
    const got = (await pages(ctx, true)).filter(p => p.AlarmName === ALARM && p.NewStateValue === 'ALARM').length;
    const rows = [
      { label: 'DLQ mein messages', value: d, ok: d >= 3 },
      { label: `Alarm ${ALARM} ki state (~100 s baad)`, value: a?.StateValue || '—', ok: a?.StateValue === 'ALARM' },
      { label: 'On-call ke pager par messages', value: got, ok: got > 0 },
    ];
    return { ok: true, rows, verdict: a?.StateValue === 'ALARM' ? 'Alarm baja.' : 'DLQ mein 3 orders pade hain — aur alarm chup hai. Raat bhar kisi ko pata nahi chalega.' };
  },

  async checkAlarm(ctx) {
    const a = await alarm(ctx);
    const dims = Object.fromEntries((a?.Dimensions || []).map(d => [d.Name, d.Value]));
    const topicArn = `arn:aws:sns:${ctx.region}:${ACCOUNT}:${TOPIC}`;
    const fires = a && (a.ComparisonOperator === 'GreaterThanThreshold' ? a.Threshold === 0
      : a.ComparisonOperator === 'GreaterThanOrEqualToThreshold' ? a.Threshold === 1 : false);
    const checks = [
      { name: `Alarm ${ALARM} hai (wahi naam)`, ok: !!a },
      { name: 'Metric: AWS/SQS ApproximateNumberOfMessagesVisible', ok: a?.Namespace === 'AWS/SQS' && a?.MetricName === 'ApproximateNumberOfMessagesVisible',
        detail: a ? `${a.Namespace} ${a.MetricName}` : '' },
      { name: `Queue: DLQ (${DLQ}), source queue nahi`, ok: dims.QueueName === DLQ && Object.keys(dims).length === 1, detail: dims.QueueName || '' },
      { name: 'Statistic gehrai naape (Maximum/Sum/Average/Minimum) — SampleCount nahi', ok: ['Maximum', 'Sum', 'Average', 'Minimum'].includes(a?.Statistic),
        detail: a?.Statistic || a?.ExtendedStatistic || '' },
      { name: 'Ek bhi message ho toh baje (> 0, ya ≥ 1)', ok: !!fires, detail: a ? `${a.ComparisonOperator} ${a.Threshold}` : '' },
      { name: 'Jaldi baje: period 60 s, 1 evaluation period', ok: a?.Period === 60 && a?.EvaluationPeriods === 1, detail: a ? `${a.Period} s × ${a.EvaluationPeriods}` : '' },
      { name: `Alarm action = ${TOPIC} topic, actions on`, ok: !!a && a.ActionsEnabled !== false && (a.AlarmActions || []).includes(topicArn) },
    ];
    if (!checks.every(c => c.ok)) return { ok: false, checks, verdict: 'Abhi theek nahi.' };
    const dlqUrl = await url(ctx, DLQ);
    // DLQ khaali dikhe (learner ne receive karke chhupa diya ya purge kiya) toh test ke liye ek zehreela order khud daalo.
    let added = false;
    if (await depth(ctx, dlqUrl) < 1) {
      await ctx.json(['sqs', 'send-message', '--queue-url', dlqUrl, '--message-body', JSON.stringify({ orderId: 'P-TEST', pincode: '00000' })]);
      added = true;
    }
    const now = await waitState(ctx, 'ALARM', 150);
    const got = (await pages(ctx, false)).filter(p => p.AlarmName === ALARM && p.NewStateValue === 'ALARM');
    if (added) checks.push({ name: 'DLQ khaali dikhi — test ke liye ek zehreela order (P-TEST) DLQ mein daala', ok: true });
    checks.push({ name: 'Asli test: alarm ALARM state mein gaya', ok: now?.StateValue === 'ALARM', detail: now?.StateValue });
    checks.push({ name: 'Asli test: on-call ke pager par message pahuncha', ok: got.length > 0,
      detail: got[0]?.NewStateReason ? got[0].NewStateReason.slice(0, 90) + '…' : '' });
    const ok = checks.every(c => c.ok);
    const verdict = ok ? 'Pager baja! Ab DLQ mein ek bhi order gira toh kisi ko pata chalega.'
      : now?.StateValue === 'ALARM' ? 'Alarm baja, par pager queue mein message nahi dikha. Kya tumne pager queue se receive kiya ' +
        '(message 30 s chhupa rehta hai) ya purge kiya? 30 second ruk kar dobara Check karo.'
      : 'Config theek, par 150 s mein alarm nahi baja. Metric aane mein der lagti hai — ek minute ruk kar dobara Check karo.';
    return { ok, checks, verdict };
  },
};

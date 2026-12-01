'use strict';
// Lab: Double charge (Banao aur Todo). Learner SQS → Lambda → DynamoDB payment pipeline banata hai; bridge traffic bhejta hai.
const FN = 'shopkaro-pay', ROLE = 'shopkaro-pay-role', TABLE = 'shopkaro-payments', LEDGER = 'shopkaro-ledger';
const Q = 'shopkaro-pay-q', DLQ = 'shopkaro-pay-dlq';
const FN_TIMEOUT = 2;
const MAX_VT = 30;   // lab ki shart: test jaldi khatam ho

// Payment consumer (diya hua). Idempotent: orderId par conditional put; charge sirf pehli baar.
const PAY_CODE = `import json, os, uuid
import boto3

ddb = boto3.client("dynamodb")
TABLE = os.environ.get("TABLE", "${TABLE}")
LEDGER = os.environ.get("LEDGER", "${LEDGER}")


def handler(event, context):
    failures = []
    for rec in event.get("Records", []):
        try:
            order = json.loads(rec["body"])
            if order.get("pincode") == "00000":
                raise ValueError("galat pincode")
            try:
                ddb.put_item(
                    TableName=TABLE,
                    Item={"orderId": {"S": order["orderId"]}, "amount": {"N": str(order["amount"])}},
                    ConditionExpression="attribute_not_exists(orderId)",
                )
            except Exception as e:
                if getattr(e, "response", {}).get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                    print("duplicate, charge nahi", order["orderId"])
                    continue
                raise
            # payment gateway ko charge — ledger = gateway ki apni copy
            ddb.put_item(TableName=LEDGER, Item={"chargeId": {"S": str(uuid.uuid4())}, "orderId": {"S": order["orderId"]}})
        except Exception as e:
            print("FAIL", rec.get("messageId"), repr(e))
            failures.append({"itemIdentifier": rec["messageId"]})
    return {"batchItemFailures": failures}
`;

const trust = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] });

async function waitActiveTable(ctx, name) {
  for (let i = 0; i < 30; i++) {
    const d = await ctx.tryJson(['dynamodb', 'describe-table', '--table-name', name]);
    if (d?.Table?.TableStatus === 'ACTIVE') return d.Table;
    await ctx.sleep(300);
  }
  return null;
}
async function queue(ctx, name) {
  const u = await ctx.tryJson(['sqs', 'get-queue-url', '--queue-name', name]);
  if (!u) return null;
  const a = (await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', u.QueueUrl, '--attribute-names', 'All'])).Attributes;
  return { url: u.QueueUrl, a };
}
async function mapping(ctx) {
  const m = (await ctx.json(['lambda', 'list-event-source-mappings', '--function-name', FN])).EventSourceMappings || [];
  return m[0] || null;
}
async function scanAll(ctx, table) {
  const r = await ctx.tryJson(['dynamodb', 'scan', '--table-name', table]);
  return r?.Items || [];
}

// Role ki policies se dekho ki action allowed hai ya nahi (sirf lab ke liye seedha check: inline + Resource match).
async function rolePolicies(ctx) {
  const names = (await ctx.json(['iam', 'list-role-policies', '--role-name', ROLE])).PolicyNames || [];
  const out = [];
  for (const n of names) {
    const p = (await ctx.json(['iam', 'get-role-policy', '--role-name', ROLE, '--policy-name', n])).PolicyDocument;
    out.push(typeof p === 'string' ? JSON.parse(decodeURIComponent(p)) : p);
  }
  const attached = (await ctx.json(['iam', 'list-attached-role-policies', '--role-name', ROLE])).AttachedPolicies || [];
  return { docs: out, attached };
}
function allows(docs, action, resource) {
  const match = (pat, v) => new RegExp('^' + String(pat).split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(v);
  return docs.some(d => [].concat(d.Statement || []).some(s => s.Effect === 'Allow' &&
    [].concat(s.Action || []).some(a => match(a, action)) && [].concat(s.Resource || []).some(r => match(r, resource))));
}

async function drained(ctx, url, maxSecs) {
  for (let i = 0; i < maxSecs / 2; i++) {
    const a = (await ctx.json(['sqs', 'get-queue-attributes', '--queue-url', url, '--attribute-names',
      'ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'])).Attributes;
    const left = Number(a.ApproximateNumberOfMessages) + Number(a.ApproximateNumberOfMessagesNotVisible);
    if (left === 0) return 0;
    if (i === maxSecs / 2 - 1) return left;
    await ctx.sleep(2000);
  }
  return -1;
}

async function traffic(ctx, tag) {
  let q = await queue(ctx, Q);
  if (!q || !(await queue(ctx, DLQ))) return { ok: false, verdict: 'Queue ya DLQ nahi mili. Pehle Banao wale steps poore karo.' };
  if (await drained(ctx, q.url, 120)) return { ok: false, verdict: 'Pichhle round ke messages abhi queue mein hain. Thoda ruk kar dobara chalao.' };
  const d = await queue(ctx, DLQ);
  const dlqBefore = Number(d.a.ApproximateNumberOfMessages || 0);
  const ledgerBefore = (await scanAll(ctx, LEDGER)).length;
  const orders = [];
  for (let i = 1; i <= 30; i++) orders.push({ orderId: `${tag}-${i}`, amount: 100 + i, pincode: '560001' });
  for (const i of [3, 7, 11, 19, 23, 29]) orders.push({ orderId: `${tag}-${i}`, amount: 100 + i, pincode: '560001' });  // retry/duplicate
  for (let i = 1; i <= 4; i++) orders.push({ orderId: `${tag}-P${i}`, amount: 999, pincode: '00000' });  // zehreela
  orders.sort((a, b) => (a.orderId.length * 7 + a.orderId.charCodeAt(a.orderId.length - 1)) % 5 - (b.orderId.length * 7 + b.orderId.charCodeAt(b.orderId.length - 1)) % 5);
  for (let i = 0; i < orders.length; i += 10) {
    const entries = orders.slice(i, i + 10).map((o, k) => ({ Id: 'm' + (i + k), MessageBody: JSON.stringify(o) }));
    await ctx.json(['sqs', 'send-message-batch', '--queue-url', q.url, '--entries', JSON.stringify(entries)]);
  }
  // queue khaali hone tak ruko (visible + in-flight = 0), max ~180 s
  const t0 = Date.now();
  await ctx.sleep(2000);
  const left = await drained(ctx, q.url, 180);
  const secs = Math.round((Date.now() - t0) / 1000);
  const ledger = (await scanAll(ctx, LEDGER)).slice(0).map(it => it.orderId.S).filter(id => id.startsWith(tag + '-'));
  const per = {};
  ledger.forEach(id => { per[id] = (per[id] || 0) + 1; });
  const unique = Object.keys(per).length;
  const doubles = Object.values(per).filter(n => n > 1).length;
  const dlqNow = Number((await queue(ctx, DLQ)).a.ApproximateNumberOfMessages || 0) - dlqBefore;
  const good = 30;
  const lost = good - unique;
  return { secs, left, unique, doubles, dlq: dlqNow, lost, ledgerAdded: ledger.length, ledgerBefore };
}

module.exports = {
  PAY_CODE,
  async setup(ctx) {
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    await step(['dynamodb', 'create-table', '--table-name', LEDGER, '--attribute-definitions', 'AttributeName=chargeId,AttributeType=S',
      '--key-schema', 'AttributeName=chargeId,KeyType=HASH', '--billing-mode', 'PAY_PER_REQUEST']);
    const role = (await step(['iam', 'create-role', '--role-name', ROLE, '--assume-role-policy-document', trust],
      `iam create-role --role-name ${ROLE} --assume-role-policy-document <lambda trust>`)).Role.Arn;
    await waitActiveTable(ctx, LEDGER);
    await step(['iam', 'put-role-policy', '--role-name', ROLE, '--policy-name', 'ledger-likho', '--policy-document',
      JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 'dynamodb:PutItem', Resource: `arn:aws:dynamodb:${ctx.region}:000000000000:table/${LEDGER}` }] })],
    `iam put-role-policy --role-name ${ROLE} --policy-name ledger-likho --policy-document <sirf ledger PutItem>`);
    ctx.write('handler.py', PAY_CODE);
    ctx.write('queue-attrs.json', JSON.stringify({ VisibilityTimeout: 'TODO',
      RedrivePolicy: JSON.stringify({ deadLetterTargetArn: 'TODO-DLQ-ka-ARN', maxReceiveCount: 'TODO' }) }, null, 2) + '\n');
    ctx.write('pay-policy.json', JSON.stringify({ Version: '2012-10-17', Statement: [
      { Effect: 'Allow', Action: 'TODO', Resource: 'TODO-table-ka-ARN' },
      { Effect: 'Allow', Action: ['TODO'], Resource: 'TODO-queue-ka-ARN' }] }, null, 2) + '\n');
    await ctx.zip('pay.zip', { 'handler.py': PAY_CODE });
    await step(['lambda', 'create-function', '--function-name', FN, '--runtime', 'python3.12', '--handler', 'handler.handler',
      '--role', role, '--zip-file', 'fileb://pay.zip', '--timeout', String(FN_TIMEOUT)],
    `lambda create-function --function-name ${FN} --runtime python3.12 --handler handler.handler --timeout ${FN_TIMEOUT} --zip-file fileb://pay.zip`);
    return { ok: true, log, vars: { FN, ROLE, ROLE_ARN: role, LEDGER_TABLE: LEDGER },
      note: `Payment function ${FN} (timeout ${FN_TIMEOUT} s) aur ledger table taiyaar. Code dekhna ho toh: cat handler.py` };
  },

  async checkTable(ctx) {
    const t = await waitActiveTable(ctx, TABLE);
    const key = t ? t.KeySchema.map(k => k.AttributeName + ':' + k.KeyType).join(',') : '';
    const checks = [
      { name: `Table ${TABLE} bani aur ACTIVE hai`, ok: !!t, detail: t ? '' : 'table nahi mili' },
      { name: 'Partition key = orderId (sirf HASH, koi sort key nahi)', ok: key === 'orderId:HASH', detail: key || '—' },
      { name: 'orderId ka type String (S)', ok: !!t && t.AttributeDefinitions.some(a => a.AttributeName === 'orderId' && a.AttributeType === 'S') },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, verdict: ok ? 'Har order ki ek hi row ho sakti hai — conditional put isi key par duplicate pakdega.' : 'Abhi theek nahi.' };
  },

  async checkQueues(ctx) {
    const q = await queue(ctx, Q), d = await queue(ctx, DLQ);
    let rp = {};
    try { rp = JSON.parse(q?.a.RedrivePolicy || '{}'); } catch {}
    const vt = Number(q?.a.VisibilityTimeout || 0);
    const checks = [
      { name: `DLQ ${DLQ} bani`, ok: !!d },
      { name: `Queue ${Q} bani`, ok: !!q },
      { name: `VisibilityTimeout ≥ 6 × function timeout (${6 * FN_TIMEOUT} s)`, ok: vt >= 6 * FN_TIMEOUT, detail: q ? 'abhi ' + vt + ' s' : '—' },
      { name: `VisibilityTimeout ≤ ${MAX_VT} s (sirf is lab ki shart — test jaldi chale)`, ok: vt <= MAX_VT, detail: q ? vt + ' s' : '—' },
      { name: 'Redrive: DLQ ki taraf, maxReceiveCount 5 (Lambda ke saath AWS kam se kam 5 kehta hai)', ok: !!d && rp.deadLetterTargetArn === d.a.QueueArn && Number(rp.maxReceiveCount) === 5,
        detail: q?.a.RedrivePolicy ? 'maxReceiveCount ' + rp.maxReceiveCount : 'RedrivePolicy nahi' },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, vars: ok ? { PAY_Q: q.url, PAY_Q_ARN: q.a.QueueArn, PAY_DLQ: d.url } : undefined,
      verdict: ok ? 'Queue taiyaar. Lambda ka kaam chalte waqt message jaldi dobara nahi dikhega, aur 5 delivery ke baad DLQ.' : 'Abhi theek nahi.' };
  },

  async checkRole(ctx) {
    const q = await queue(ctx, Q);
    const { docs, attached } = await rolePolicies(ctx);
    const tArn = `arn:aws:dynamodb:${ctx.region}:000000000000:table/${TABLE}`;
    const otherTable = `arn:aws:dynamodb:${ctx.region}:000000000000:table/some-other-table`;
    const qArn = q?.a.QueueArn || 'x';
    const checks = [
      { name: 'Role payments table par PutItem kar sakta hai', ok: allows(docs, 'dynamodb:PutItem', tArn) },
      { name: 'Role queue se ReceiveMessage, DeleteMessage, GetQueueAttributes kar sakta hai',
        ok: ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'sqs:GetQueueAttributes'].every(a => allows(docs, a, qArn)) },
      { name: 'Least privilege: doosri tables par PutItem nahi', ok: !allows(docs, 'dynamodb:PutItem', otherTable),
        detail: allows(docs, 'dynamodb:PutItem', otherTable) ? 'Resource "*" ya bahut khula hai' : '' },
      { name: 'Least privilege: koi badi managed policy (jaise AdministratorAccess) nahi', ok: !attached.some(p => /Admin|FullAccess|PowerUser/.test(p.PolicyName)),
        detail: attached.map(p => p.PolicyName).join(', ') },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, verdict: ok ? 'Role ke paas utna hi hai jitna kaam ke liye chahiye.' : 'Abhi theek nahi.' };
  },

  async checkMapping(ctx) {
    const m = await mapping(ctx);
    const q = await queue(ctx, Q);
    const checks = [
      { name: 'Event source mapping bani (queue → function)', ok: !!m && m.EventSourceArn === q?.a.QueueArn, detail: m ? m.EventSourceArn : 'nahi mili' },
      { name: 'Enabled hai', ok: !!m && /Enabled|Enabling|Creating/.test(m.State), detail: m?.State },
      { name: 'Batch size 10 ya kam', ok: !!m && m.BatchSize <= 10, detail: m ? String(m.BatchSize) : '' },
      { name: 'FunctionResponseTypes mein ReportBatchItemFailures', ok: !!m && (m.FunctionResponseTypes || []).includes('ReportBatchItemFailures') },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, vars: m ? { ESM_UUID: m.UUID } : undefined,
      verdict: ok ? 'Pipeline judi! Ab asli traffic bhejo.' : 'Abhi theek nahi.' };
  },

  async load(ctx) {
    const t = await traffic(ctx, 'A');
    if (t.ok === false) return t;
    const rows = [
      { label: 'Achhe orders jo charge hue (30 mein se)', value: t.unique, ok: t.unique === 30 },
      { label: 'Double charge (ek order 2 baar)', value: t.doubles, ok: t.doubles === 0 },
      { label: 'Zehreele orders DLQ mein (4 mein se)', value: t.dlq, ok: t.dlq === 4 },
      { label: 'Kho gaye achhe orders', value: t.lost, ok: t.lost === 0 },
      { label: 'Queue khaali hone mein', value: t.secs + ' s' + (t.left ? ` (abhi ${t.left} baaki)` : ''), ok: t.left === 0 },
    ];
    const ok = rows.every(r => r.ok);
    return { ok, rows, verdict: ok ? '40 messages: 30 charge, 6 duplicate pakde, 4 DLQ mein. Koi double charge nahi!' :
      'Scorecard mein laal hai. Upar ke Banao steps dobara jaancho (key, timeout, role, mapping).' };
  },

  async breakPartial(ctx) {
    const m = await mapping(ctx);
    if (!m) return { ok: false, verdict: 'Mapping nahi mili.' };
    await ctx.json(['lambda', 'update-event-source-mapping', '--uuid', m.UUID, '--function-response-types', '[]']);
    const t = await traffic(ctx, 'B');
    if (t.ok === false) return t;
    const rows = [
      { label: 'Achhe orders jo charge hue (30 mein se)', value: t.unique },
      { label: 'Zehreele orders DLQ mein (4 mein se)', value: t.dlq },
      { label: 'Double charge', value: t.doubles },
    ];
    return { ok: true, rows, log: ['$ aws lambda update-event-source-mapping --uuid $ESM_UUID --function-response-types []   (kisi ne hata diya)'],
      verdict: t.dlq === 0 ? 'Zehreele orders DLQ mein nahi pahunche — woh chupchaap gayab ho gaye.' : 'Dekho DLQ ka number.' };
  },
};

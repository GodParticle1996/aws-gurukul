'use strict';
// Lab: AccessDenied (Asli Chaos, 2 round). Lambda shopkaro-report ka role.
// Round 1 galti: policy mein Query sirf table ARN par — GSI (index) ka ARN alag hai, toh Query AccessDenied.
// Round 2 galti: security team ka guardrail "no-deletes" Deny "dynamodb:*Item" — yeh GetItem/PutItem bhi rokta hai.
//   Allow jodne se kuch nahi hota (explicit deny jeetta hai). Fix: guardrail ko sirf DeleteItem tak chhota karo (hatao mat).
const fs = require('node:fs'), path = require('node:path');
const FN = 'shopkaro-report', ROLE = 'shopkaro-report-role', ORDERS = 'shopkaro-orders', REPORTS = 'shopkaro-reports';
const INDEX = 'by-city', ACCOUNT = '000000000000';

const CODE = `import uuid
import boto3
from botocore.exceptions import ClientError

ddb = boto3.client("dynamodb")
ORDERS = "${ORDERS}"
REPORTS = "${REPORTS}"


def handler(event, context):
    if event.get("mode") == "delete-test":   # sirf lab ka grader: kya delete abhi bhi ruka hai?
        try:
            ddb.delete_item(TableName=ORDERS, Key={"orderId": {"S": "O-DELETE-TEST"}})
            return {"delete": "ALLOWED"}
        except ClientError as e:
            return {"delete": e.response["Error"]["Code"], "message": e.response["Error"]["Message"]}
    first = ddb.get_item(TableName=ORDERS, Key={"orderId": {"S": "O-1"}})
    pune = ddb.query(TableName=ORDERS, IndexName="${INDEX}", KeyConditionExpression="city = :c",
                     ExpressionAttributeValues={":c": {"S": "Pune"}})
    ddb.put_item(TableName=REPORTS, Item={"reportId": {"S": str(uuid.uuid4())}, "puneOrders": {"N": str(pune["Count"])}})
    return {"report": "ban gaya", "firstOrder": "Item" in first, "puneOrders": pune["Count"]}
`;

const arn = (ctx, t) => `arn:aws:dynamodb:${ctx.region}:${ACCOUNT}:table/${t}`;
const reportPolicy = ctx => ({ Version: '2012-10-17', Statement: [
  { Sid: 'ReadOrders', Effect: 'Allow', Action: ['dynamodb:GetItem', 'dynamodb:Query'], Resource: arn(ctx, ORDERS) },
  { Sid: 'WriteReports', Effect: 'Allow', Action: 'dynamodb:PutItem', Resource: arn(ctx, REPORTS) }] });
const guardrail = () => ({ Version: '2012-10-17', Statement: [
  { Sid: 'NoDeletes', Effect: 'Deny', Action: 'dynamodb:*Item', Resource: '*' }] });

async function invoke(ctx, event) {
  ctx.write('grader-event.json', JSON.stringify(event));
  const r = await ctx.run(['lambda', 'invoke', '--function-name', FN, '--payload', 'fileb://grader-event.json', 'grader-out.json']);
  if (r.code !== 0) return { error: r.stderr.trim().slice(0, 300) };
  const meta = JSON.parse(r.stdout || '{}');
  let body = null;
  try { body = JSON.parse(fs.readFileSync(path.join(ctx.dir, 'grader-out.json'), 'utf8')); } catch { /* shown below */ }
  return { fnError: meta.FunctionError, body };
}
const short = r => r.error || (r.fnError ? String(r.body?.errorMessage || r.fnError).replace(/^.*?: User: \S+ /, '').slice(0, 160) : 'OK');

async function policies(ctx) {
  const names = (await ctx.json(['iam', 'list-role-policies', '--role-name', ROLE])).PolicyNames || [];
  const docs = {};
  for (const n of names) {
    const d = (await ctx.json(['iam', 'get-role-policy', '--role-name', ROLE, '--policy-name', n])).PolicyDocument;
    docs[n] = typeof d === 'string' ? JSON.parse(d.trim().startsWith('{') ? d : decodeURIComponent(d)) : d;
  }
  const attached = (await ctx.json(['iam', 'list-attached-role-policies', '--role-name', ROLE])).AttachedPolicies || [];
  return { names, docs, attached };
}
const list = v => [].concat(v ?? []);

// Least privilege: har Allow mein har (action, resource) jodi zaroori ho. Function orders se ek order padhta hai (GetItem),
// index se Query karta hai, aur reports mein likhta hai (PutItem). Deny statements ki chhoot.
function leastPrivilege(ctx, docs, attached) {
  const table = arn(ctx, ORDERS);
  // Index par GetItem kuch nahi karta (GetItem index par chalta hi nahi), isliye [GetItem, Query] → [table, index] theek hai.
  const idx = ['dynamodb:query', 'dynamodb:getitem'];
  const need = { [table]: ['dynamodb:getitem', 'dynamodb:query'], [`${table}/index/${INDEX}`]: idx, [`${table}/index/*`]: idx,
    [arn(ctx, REPORTS)]: ['dynamodb:putitem'] };
  const allows = Object.values(docs).flatMap(d => list(d.Statement)).filter(s => s.Effect === 'Allow');
  let bad = null;
  for (const s of allows) {
    if (s.NotAction || s.NotResource) { bad = 'NotAction/NotResource wali Allow mat likho'; break; }
    for (const a of list(s.Action)) for (const r of list(s.Resource)) {
      if (!bad && !(need[r] || []).includes(String(a).toLowerCase())) bad = `"${a}" on "${r.replace(/^arn:aws:dynamodb:[^:]+:\d+:/, '')}" nahi chahiye`;
    }
    if (bad) break;
  }
  if (bad) return { ok: false, detail: bad + ' — orders table: GetItem/Query, index: Query, reports: PutItem' };
  return { ok: !attached.length, detail: attached.length ? 'attached policy hatao: ' + attached.map(p => p.PolicyName).join(', ') : '' };
}

module.exports = {
  async setup(ctx) {
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    await step(['dynamodb', 'create-table', '--table-name', ORDERS, '--attribute-definitions', 'AttributeName=orderId,AttributeType=S',
      'AttributeName=city,AttributeType=S', '--key-schema', 'AttributeName=orderId,KeyType=HASH', '--global-secondary-indexes',
      JSON.stringify([{ IndexName: INDEX, KeySchema: [{ AttributeName: 'city', KeyType: 'HASH' }], Projection: { ProjectionType: 'ALL' } }]),
      '--billing-mode', 'PAY_PER_REQUEST'], `dynamodb create-table --table-name ${ORDERS} … --global-secondary-indexes ${INDEX} (city)`);
    await step(['dynamodb', 'create-table', '--table-name', REPORTS, '--attribute-definitions', 'AttributeName=reportId,AttributeType=S',
      '--key-schema', 'AttributeName=reportId,KeyType=HASH', '--billing-mode', 'PAY_PER_REQUEST'], `dynamodb create-table --table-name ${REPORTS} …`);
    for (const t of [ORDERS, REPORTS]) {
      for (let i = 0; i < 30; i++) {
        if ((await ctx.tryJson(['dynamodb', 'describe-table', '--table-name', t]))?.Table?.TableStatus === 'ACTIVE') break;
        await ctx.sleep(500);
      }
    }
    const items = [['O-1', 'Pune'], ['O-2', 'Mumbai'], ['O-3', 'Pune'], ['O-4', 'Delhi']].map(([id, city]) =>
      ({ PutRequest: { Item: { orderId: { S: id }, city: { S: city }, amount: { N: '499' } } } }));
    await step(['dynamodb', 'batch-write-item', '--request-items', JSON.stringify({ [ORDERS]: items })], `dynamodb batch-write-item … (4 orders, 2 Pune)`);
    const role = (await step(['iam', 'create-role', '--role-name', ROLE, '--assume-role-policy-document', JSON.stringify({ Version: '2012-10-17',
      Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] })],
    `iam create-role --role-name ${ROLE} …`)).Role.Arn;
    await step(['iam', 'put-role-policy', '--role-name', ROLE, '--policy-name', 'report-access', '--policy-document', JSON.stringify(reportPolicy(ctx))],
      `iam put-role-policy --role-name ${ROLE} --policy-name report-access --policy-document file://report-policy.json`);
    ctx.write('report-policy.json', JSON.stringify(reportPolicy(ctx), null, 2) + '\n');
    ctx.write('report.py', CODE);
    await ctx.zip('report.zip', { 'report.py': CODE });
    await step(['lambda', 'create-function', '--function-name', FN, '--runtime', 'python3.12', '--handler', 'report.handler', '--role', role,
      '--zip-file', 'fileb://report.zip', '--timeout', '10'], `lambda create-function --function-name ${FN} --handler report.handler …`);
    for (let i = 0; i < 30; i++) {
      if ((await ctx.tryJson(['lambda', 'get-function-configuration', '--function-name', FN]))?.State === 'Active') break;
      await ctx.sleep(500);
    }
    return { ok: true, log, vars: { FN, ROLE, ORDERS_ARN: arn(ctx, ORDERS), REPORTS_ARN: arn(ctx, REPORTS) },
      note: 'Report function taiyaar. Code: cat report.py · Role ki policy: cat report-policy.json' };
  },

  async fixQuery(ctx) {
    const r = await invoke(ctx, {});
    const { docs, attached } = await policies(ctx);
    const lp = leastPrivilege(ctx, docs, attached);
    const checks = [
      { name: 'Report function chala (koi AccessDenied nahi)', ok: !r.error && !r.fnError, detail: short(r) },
      { name: 'Pune ke 2 orders gine (index se Query)', ok: r.body?.puneOrders === 2, detail: String(r.body?.puneOrders ?? '—') },
      { name: 'Least privilege (sirf utni permission jitni chahiye): orders par GetItem/Query, index par Query, reports par PutItem', ok: lp.ok, detail: lp.detail },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, verdict: ok ? 'Report ban gaya! Index ka apna ARN hota hai — table ka ARN use cover nahi karta.' : 'Abhi theek nahi.' };
  },

  async round2(ctx) {
    await ctx.json(['iam', 'put-role-policy', '--role-name', ROLE, '--policy-name', 'no-deletes', '--policy-document', JSON.stringify(guardrail())]);
    ctx.write('guardrail.json', JSON.stringify(guardrail(), null, 2) + '\n');
    return { ok: true, log: [`$ aws iam put-role-policy --role-name ${ROLE} --policy-name no-deletes --policy-document file://guardrail.json   (security team)`],
      note: 'Security team ne guardrail lagaya: "report function kabhi orders delete na kare." File: cat guardrail.json' };
  },

  async fixGuard(ctx) {
    const r = await invoke(ctx, {});
    const del = await invoke(ctx, { mode: 'delete-test' });
    const { names, docs, attached } = await policies(ctx);
    const lp = leastPrivilege(ctx, docs, attached);
    const denied = del.body?.delete === 'AccessDeniedException', explicit = denied && /explicit deny/.test(del.body?.message || '');
    const kept = names.includes('no-deletes');
    const checks = [
      { name: 'Report function chala', ok: !r.error && !r.fnError && r.body?.puneOrders === 2, detail: short(r) },
      { name: 'Guardrail policy no-deletes abhi bhi lagi hai (hatayi nahi)', ok: kept },
      { name: 'Asli test: function ka DeleteItem explicit deny se ruka', ok: explicit,
        detail: explicit ? 'explicit deny' : denied ? 'sirf implicit deny — Deny ka Action/Resource DeleteItem par nahi lagta' : (del.body?.delete || short(del)) },
      { name: 'Least privilege abhi bhi (Allow mein koi "*" nahi)', ok: lp.ok, detail: lp.detail },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, verdict: ok ? 'Guardrail sahi jagah — delete ruka, report chala.'
      : !kept ? 'Guardrail hata diya? Security team ko chahiye: delete kabhi nahi. Guardrail wapas lagao aur use sirf chhota karo.'
      : !explicit ? 'Guardrail ab DeleteItem ko explicit deny se nahi rokta — Deny ka Action DeleteItem par aur Resource orders table par lagna chahiye.'
      : 'Abhi theek nahi.' };
  },
};

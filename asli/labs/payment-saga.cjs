'use strict';
// Lab: Payment saga (Banao aur Todo). Step Functions: ReserveStock → ChargePayment → Ship.
// Learner ChargePayment par Retry (sirf GatewayTimeout) aur Catch (→ ReleaseStock, ResultPath se orderId bachao) lagata hai.
// Phir 12 orders ka load, aur "todo": Catch se ResultPath hatao → ReleaseStock ko orderId nahi milta → stock atka.
const { randomUUID } = require('node:crypto');
const SM = 'shopkaro-saga', FN_ROLE = 'shopkaro-saga-fn-role', SFN_ROLE = 'shopkaro-saga-sfn-role';
const RES = 'shopkaro-reservations', ATT = 'shopkaro-attempts';
const FNS = { reserve: 'shopkaro-reserve', charge: 'shopkaro-charge', release: 'shopkaro-release' };
const ACCOUNT = '000000000000';

const CODE = `import boto3

ddb = boto3.client("dynamodb")
RES = "${RES}"
ATT = "${ATT}"


class GatewayTimeout(Exception):
    pass


class CardDeclined(Exception):
    pass


def reserve(event, context):
    ddb.put_item(TableName=RES, Item={"orderId": {"S": event["orderId"]}})
    return event


def charge(event, context):
    oid = event["orderId"]
    n = int(ddb.update_item(TableName=ATT, Key={"orderId": {"S": oid}}, UpdateExpression="ADD n :one",
                            ExpressionAttributeValues={":one": {"N": "1"}},
                            ReturnValues="UPDATED_NEW")["Attributes"]["n"]["N"])
    if event.get("card") == "declined":
        raise CardDeclined("bank ne card decline kiya: " + oid)
    # gatewayTimeouts = lab ka knob: gateway pehli itni koshishon mein jawab nahi deta
    if n <= int(event.get("gatewayTimeouts", 0)):
        raise GatewayTimeout("gateway ne jawab nahi diya (koshish %d)" % n)
    return dict(event, charged=True, tries=n)


def release(event, context):
    ddb.delete_item(TableName=RES, Key={"orderId": {"S": event["orderId"]}})
    return dict(event, released=True)
`;

const fnArn = (ctx, k) => `arn:aws:lambda:${ctx.region}:${ACCOUNT}:function:${FNS[k]}`;
const smArn = ctx => `arn:aws:states:${ctx.region}:${ACCOUNT}:stateMachine:${SM}`;
const tableArn = (ctx, t) => `arn:aws:dynamodb:${ctx.region}:${ACCOUNT}:table/${t}`;
function v1(ctx) {
  return { Comment: 'ShopKaro payment saga v1', StartAt: 'ReserveStock', States: {
    ReserveStock: { Type: 'Task', Resource: fnArn(ctx, 'reserve'), Next: 'ChargePayment' },
    ChargePayment: { Type: 'Task', Resource: fnArn(ctx, 'charge'), Next: 'Ship' },
    Ship: { Type: 'Pass', Result: 'shipped', ResultPath: '$.ship', End: true },
  } };
}
function template(ctx) {
  const d = v1(ctx);
  d.Comment = 'ShopKaro payment saga v2 — TODO bharo';
  d.States.ChargePayment = { Type: 'Task', Resource: fnArn(ctx, 'charge'),
    Retry: 'TODO: kis error par, kitni baar (3; lab mein 4 se zyada nahi), kitne gap se (1–3 s)?',
    Catch: 'TODO: retry ke baad bhi fail ho toh ReleaseStock. Input ka orderId mat khona!',
    Next: 'Ship' };
  d.States.ReleaseStock = { Type: 'Task', Resource: fnArn(ctx, 'release'), Next: 'PaymentFailed' };
  d.States.PaymentFailed = { Type: 'Fail', Error: 'PaymentFailed', Cause: 'Payment nahi hua, stock wapas kiya' };
  return d;
}

async function waitTable(ctx, t) {
  for (let i = 0; i < 30; i++) {
    const r = await ctx.tryJson(['dynamodb', 'describe-table', '--table-name', t]);
    if (r?.Table?.TableStatus === 'ACTIVE') return;
    await ctx.sleep(500);
  }
  throw new Error(`Table ${t} ACTIVE nahi hui. Setup dobara chalao.`);
}
async function waitFn(ctx, name) {
  for (let i = 0; i < 30; i++) {
    const r = await ctx.tryJson(['lambda', 'get-function-configuration', '--function-name', name]);
    if (r?.State === 'Active') return;
    await ctx.sleep(500);
  }
  throw new Error(`Function ${name} Active nahi hua. Setup dobara chalao.`);
}
async function definition(ctx) {
  const d = await ctx.json(['stepfunctions', 'describe-state-machine', '--state-machine-arn', smArn(ctx)]);
  return JSON.parse(d.definition);
}
// Orders chalao (parallel), sab khatam hone tak ruko. Har order ka status, error, koshishein aur stock.
async function runOrders(ctx, orders) {
  const started = [];
  for (const o of orders) {
    const r = await ctx.json(['stepfunctions', 'start-execution', '--state-machine-arn', smArn(ctx), '--name', o.orderId, '--input', JSON.stringify(o)]);
    started.push({ o, arn: r.executionArn });
  }
  const out = [];
  const deadline = Date.now() + 90000;
  for (const s of started) {
    let d;
    do {
      d = await ctx.json(['stepfunctions', 'describe-execution', '--execution-arn', s.arn]);
      if (d.status === 'RUNNING') await ctx.sleep(700);
    } while (d.status === 'RUNNING' && Date.now() < deadline);
    const att = await ctx.json(['dynamodb', 'get-item', '--table-name', ATT, '--key', JSON.stringify({ orderId: { S: s.o.orderId } }), '--consistent-read']);
    const res = await ctx.json(['dynamodb', 'get-item', '--table-name', RES, '--key', JSON.stringify({ orderId: { S: s.o.orderId } }), '--consistent-read']);
    out.push({ ...s.o, status: d.status, error: d.error || '', tries: Number(att.Item?.n?.N || 0), reserved: !!res.Item });
  }
  return out;
}
const order = (tag, extra) => ({ orderId: `${tag}-${randomUUID().slice(0, 8)}`, amount: 499, card: 'ok', gatewayTimeouts: 0, ...extra });
const isLeak = r => r.status !== 'SUCCEEDED' && r.reserved;

function retryRules(def) {
  const ch = def?.States?.ChargePayment || {};
  const retry = Array.isArray(ch.Retry) ? ch.Retry : [];
  // Sabse bura intezaar: har retry ka gap (Interval × Backoff^k, MaxDelaySeconds tak) jodo. Lab ki 90 s deadline ke andar rahe.
  const wait = r => {
    let t = 0;
    for (let k = 0; k < (r.MaxAttempts ?? 3); k++) t += Math.min((r.IntervalSeconds ?? 1) * (r.BackoffRate ?? 2) ** k, r.MaxDelaySeconds ?? Infinity);
    return t;
  };
  const worst = retry.reduce((m, r) => Math.max(m, wait(r)), 0);
  return { retry, worst, ok: retry.length > 0 && worst <= 45 && retry.every(r => (r.IntervalSeconds ?? 1) <= 3 && (r.MaxAttempts ?? 3) <= 4) };
}

async function checkBuild(ctx) {
  let def = null;
  try { def = await definition(ctx); } catch { /* checked below */ }
  const rules = retryRules(def);
  const [flaky, declined, exhausted] = await runOrders(ctx, [
    order('FLAKY', { gatewayTimeouts: 2 }), order('DECLINED', { card: 'declined' }), order('DOWN', { gatewayTimeouts: 9 })]);
  const checks = [
    { name: 'ChargePayment par Retry hai (lab speed: pehla gap ≤ 3 s, MaxAttempts ≤ 4, kul intezaar ≤ 45 s)', ok: rules.ok,
      detail: rules.retry.length ? `${JSON.stringify(rules.retry.map(r => r.ErrorEquals))}, kul intezaar ~${Math.round(rules.worst)} s`
        : 'Retry nahi mila — machine abhi v1 hai? update-state-machine chalaya?' },
    { name: 'Gateway 2 baar timeout → retry se payment ho gaya', ok: flaky.status === 'SUCCEEDED', detail: `${flaky.status}, ${flaky.tries} koshish` },
    { name: 'Declined card par dobara charge NAHI kiya (sirf 1 koshish)', ok: declined.tries === 1, detail: `${declined.tries} koshish` },
    { name: 'Declined → stock release, execution PaymentFailed', ok: declined.status === 'FAILED' && declined.error === 'PaymentFailed' && !declined.reserved,
      detail: `${declined.status} ${declined.error}${declined.reserved ? ', stock atka' : ''}` },
    { name: 'Retries khatam (gateway down) → bhi stock release, PaymentFailed', ok: exhausted.status === 'FAILED' && exhausted.error === 'PaymentFailed' && !exhausted.reserved,
      detail: exhausted.status === 'RUNNING' ? `abhi tak chal raha hai (${exhausted.tries} koshish) — retry ka gap bahut bada hai`
        : `${exhausted.status} ${exhausted.error}, ${exhausted.tries} koshish${exhausted.reserved ? ', stock atka' : ''}` },
  ];
  return { ok: checks.every(c => c.ok), checks };
}

module.exports = {
  async setup(ctx) {
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    for (const t of [RES, ATT]) {
      await step(['dynamodb', 'create-table', '--table-name', t, '--attribute-definitions', 'AttributeName=orderId,AttributeType=S',
        '--key-schema', 'AttributeName=orderId,KeyType=HASH', '--billing-mode', 'PAY_PER_REQUEST'],
      `dynamodb create-table --table-name ${t} … (key orderId)`);
    }
    const trust = svc => JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: svc }, Action: 'sts:AssumeRole' }] });
    const fnRole = (await step(['iam', 'create-role', '--role-name', FN_ROLE, '--assume-role-policy-document', trust('lambda.amazonaws.com')],
      `iam create-role --role-name ${FN_ROLE} …`)).Role.Arn;
    await step(['iam', 'put-role-policy', '--role-name', FN_ROLE, '--policy-name', 'saga-tables', '--policy-document', JSON.stringify({
      Version: '2012-10-17', Statement: [
        { Effect: 'Allow', Action: ['dynamodb:PutItem', 'dynamodb:DeleteItem'], Resource: tableArn(ctx, RES) },
        { Effect: 'Allow', Action: 'dynamodb:UpdateItem', Resource: tableArn(ctx, ATT) }] })],
    `iam put-role-policy --role-name ${FN_ROLE} --policy-name saga-tables …`);
    const sfnRole = (await step(['iam', 'create-role', '--role-name', SFN_ROLE, '--assume-role-policy-document', trust('states.amazonaws.com')],
      `iam create-role --role-name ${SFN_ROLE} …`)).Role.Arn;
    await step(['iam', 'put-role-policy', '--role-name', SFN_ROLE, '--policy-name', 'invoke-saga', '--policy-document', JSON.stringify({
      Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 'lambda:InvokeFunction', Resource: Object.keys(FNS).map(k => fnArn(ctx, k)) }] })],
    `iam put-role-policy --role-name ${SFN_ROLE} --policy-name invoke-saga …`);
    await waitTable(ctx, RES); await waitTable(ctx, ATT);
    ctx.write('saga.py', CODE);
    await ctx.zip('saga.zip', { 'saga.py': CODE });
    for (const k of Object.keys(FNS)) {
      await step(['lambda', 'create-function', '--function-name', FNS[k], '--runtime', 'python3.12', '--handler', 'saga.' + k,
        '--role', fnRole, '--zip-file', 'fileb://saga.zip', '--timeout', '5'],
      `lambda create-function --function-name ${FNS[k]} --handler saga.${k} …`);
    }
    for (const k of Object.keys(FNS)) await waitFn(ctx, FNS[k]);
    await step(['stepfunctions', 'create-state-machine', '--name', SM, '--role-arn', sfnRole, '--definition', JSON.stringify(v1(ctx))],
      `stepfunctions create-state-machine --name ${SM} --definition <ReserveStock → ChargePayment → Ship>`);
    ctx.write('saga.asl.json', JSON.stringify(template(ctx), null, 2) + '\n');
    return { ok: true, log, vars: { SAGA: smArn(ctx), RESERVATIONS: RES },
      note: 'Saga v1 chalu: ReserveStock → ChargePayment → Ship. Abhi koi Retry ya Catch nahi. Code: cat saga.py · Naya design: cat saga.asl.json' };
  },

  // Pehle andaaza: v1 par ek flaky aur ek declined order.
  async tryV1(ctx) {
    const [flaky, declined] = await runOrders(ctx, [order('FLAKY', { gatewayTimeouts: 1 }), order('DECLINED', { card: 'declined' })]);
    const rows = [flaky, declined].map(r => ({ label: `${r.orderId} (${r.card === 'declined' ? 'card declined' : 'gateway 1 baar timeout'})`,
      value: `${r.status} · ${r.error || '—'}${r.reserved ? ' · stock atka' : ''}`, ok: false }));
    return { ok: true, rows, verdict: 'Dono FAILED, aur dono ka stock reserved pada hai — koi wapas nahi karega.' };
  },

  async checkSaga(ctx) {
    const r = await checkBuild(ctx);
    return { ...r, verdict: r.ok ? 'Saga theek! Retry sirf usi galti par jo dobara try karne se theek ho sakti hai, aur baaki par stock wapas.' : 'Abhi theek nahi.' };
  },

  async load(ctx) {
    const rules = retryRules(await definition(ctx).catch(() => null));
    if (!rules.ok) return { ok: false, verdict: 'ChargePayment par Retry nahi mila (ya lab speed se bahar). Pehle Banao wala step poora karo.' };
    const orders = [
      ...Array.from({ length: 7 }, () => order('OK')),
      order('FLAKY', { gatewayTimeouts: 1 }), order('FLAKY', { gatewayTimeouts: 1 }), order('FLAKY', { gatewayTimeouts: 2 }),
      order('DECLINED', { card: 'declined' }), order('DOWN', { gatewayTimeouts: 9 })];
    const t0 = Date.now();
    const res = await runOrders(ctx, orders);
    const ok = res.filter(r => r.status === 'SUCCEEDED').length;
    const compensated = res.filter(r => r.status === 'FAILED' && r.error === 'PaymentFailed' && !r.reserved).length;
    const leaked = res.filter(isLeak).length;
    const declinedRetried = res.filter(r => r.card === 'declined' && r.tries > 1).length;
    const rows = [
      { label: 'Orders jo pure hue (12 mein se 10 hone chahiye)', value: ok, ok: ok === 10 },
      { label: 'Fail hue par stock wapas (2 hone chahiye)', value: compensated, ok: compensated === 2 },
      { label: 'Stock atka (fail hua par reserved)', value: leaked, ok: leaked === 0 },
      { label: 'Declined card par dobara charge try', value: declinedRetried, ok: declinedRetried === 0 },
      { label: 'Gateway ko kul calls', value: res.reduce((a, r) => a + r.tries, 0), ok: true },
      { label: 'Sab executions khatam hone mein', value: Math.round((Date.now() - t0) / 1000) + ' s', ok: res.every(r => r.status !== 'RUNNING') },
    ];
    const pass = rows.every(r => r.ok);
    return { ok: pass, rows, verdict: pass ? 'Scorecard hara! Flaky gateway ko retry ne sambhala, aur fail hone par stock wapas gaya.'
      : 'Kuch laal hai — upar wale Banao step ka kaunsa hissa us line se juda hai?' };
  },

  // Todo: Catch se ResultPath hatao (koi "safai" kar raha tha). Phir 3 failing orders.
  async breakResultPath(ctx) {
    const def = await definition(ctx);
    const catches = def.States?.ChargePayment?.Catch;
    if (!Array.isArray(catches) || !catches.length) return { ok: false, verdict: 'ChargePayment par Catch nahi mila. Pehle Banao wala step poora karo.' };
    const original = JSON.stringify(def);
    catches.forEach(c => delete c.ResultPath);
    let res;
    try {
      await ctx.json(['stepfunctions', 'update-state-machine', '--state-machine-arn', smArn(ctx), '--definition', JSON.stringify(def)]);
      await ctx.sleep(500);
      res = await runOrders(ctx, [order('DECLINED', { card: 'declined' }), order('DECLINED', { card: 'declined' }), order('DOWN', { gatewayTimeouts: 9 })]);
    } finally {
      // Learner ka design wapas lagao (beech mein error aaye tab bhi), taaki lab ke baad bhi saga theek rahe.
      await ctx.json(['stepfunctions', 'update-state-machine', '--state-machine-arn', smArn(ctx), '--definition', original]);
    }
    const leaked = res.filter(isLeak).length;
    const errors = [...new Set(res.map(r => r.error))].join(', ');
    const rows = [
      { label: 'Fail hue orders', value: res.length, ok: true },
      { label: 'Execution ka error (PaymentFailed hona chahiye)', value: errors, ok: errors === 'PaymentFailed' },
      { label: 'Stock atka', value: leaked, ok: leaked === 0 },
    ];
    return { ok: true, rows, log: ['$ aws stepfunctions update-state-machine … (Catch se ResultPath hata diya)', '… 3 orders chale …',
      '$ aws stepfunctions update-state-machine … (tumhara design wapas lagaya)'],
    verdict: leaked ? `ReleaseStock khud fail hua (${errors}) — ${leaked} orders ka stock atka.` : 'Stock nahi atka — kya tumhara Catch orderId kisi aur tareeke se bachata hai?' };
  },
};

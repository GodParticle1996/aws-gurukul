'use strict';
// Lab: Key band, checkout band (Asli Chaos). KMS key se card tokens encrypted hain; checkout Lambda unhe decrypt karta hai.
// Galti: "cost cleanup" script ne key ko "unused" samajh kar disable kiya aur 7 din mein delete ke liye schedule kar diya.
// Bachav: pehle cancel-key-deletion (key Disabled ho jaati hai), phir enable-key. Seedha enable-key fail hota hai.
const fs = require('node:fs'), path = require('node:path');
const ALIAS = 'alias/shopkaro-pay', TABLE = 'shopkaro-cards', FN = 'shopkaro-checkout', ROLE = 'shopkaro-checkout-role';
const ACCOUNT = '000000000000', CUSTOMERS = ['C-1', 'C-2', 'C-3'];

const CODE = `import base64

import boto3

ddb = boto3.client("dynamodb")
kms = boto3.client("kms")


def handler(event, context):
    item = ddb.get_item(TableName="${TABLE}", Key={"customerId": {"S": event["customerId"]}})["Item"]
    token = kms.decrypt(CiphertextBlob=base64.b64decode(item["cardToken"]["S"]))["Plaintext"].decode()
    return {"customerId": event["customerId"], "charged": True, "card": "****" + token[-4:]}
`;

async function key(ctx) {
  const aliases = (await ctx.json(['kms', 'list-aliases'])).Aliases || [];
  const id = aliases.find(a => a.AliasName === ALIAS)?.TargetKeyId;
  return id ? (await ctx.json(['kms', 'describe-key', '--key-id', id])).KeyMetadata : null;
}
async function invoke(ctx, customerId) {
  ctx.write('grader-event.json', JSON.stringify({ customerId }));
  const r = await ctx.run(['lambda', 'invoke', '--function-name', FN, '--payload', 'fileb://grader-event.json', 'grader-out.json']);
  if (r.code !== 0) return { error: r.stderr.trim().slice(0, 200) };
  let body = null;
  try { body = JSON.parse(fs.readFileSync(path.join(ctx.dir, 'grader-out.json'), 'utf8')); } catch { /* below */ }
  return { fnError: JSON.parse(r.stdout || '{}').FunctionError, body };
}

module.exports = {
  async setup(ctx) {
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    const k = (await step(['kms', 'create-key', '--description', 'ShopKaro card tokens'])).KeyMetadata;
    await step(['kms', 'create-alias', '--alias-name', ALIAS, '--target-key-id', k.KeyId]);
    await step(['dynamodb', 'create-table', '--table-name', TABLE, '--attribute-definitions', 'AttributeName=customerId,AttributeType=S',
      '--key-schema', 'AttributeName=customerId,KeyType=HASH', '--billing-mode', 'PAY_PER_REQUEST'], `dynamodb create-table --table-name ${TABLE} …`);
    for (let i = 0; i < 30; i++) {
      if ((await ctx.tryJson(['dynamodb', 'describe-table', '--table-name', TABLE]))?.Table?.TableStatus === 'ACTIVE') break;
      await ctx.sleep(500);
    }
    for (const [i, c] of CUSTOMERS.entries()) {
      const ct = (await ctx.json(['kms', 'encrypt', '--key-id', ALIAS, '--plaintext', `tok_visa_42${i}${i}`])).CiphertextBlob;
      await ctx.json(['dynamodb', 'put-item', '--table-name', TABLE, '--item', JSON.stringify({ customerId: { S: c }, cardToken: { S: ct } })]);
    }
    log.push(`$ aws kms encrypt --key-id ${ALIAS} … → ${TABLE} (${CUSTOMERS.length} customers ke card tokens)`);
    const role = (await step(['iam', 'create-role', '--role-name', ROLE, '--assume-role-policy-document', JSON.stringify({ Version: '2012-10-17',
      Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] })], `iam create-role --role-name ${ROLE} …`)).Role.Arn;
    await step(['iam', 'put-role-policy', '--role-name', ROLE, '--policy-name', 'checkout', '--policy-document', JSON.stringify({ Version: '2012-10-17',
      Statement: [{ Effect: 'Allow', Action: 'dynamodb:GetItem', Resource: `arn:aws:dynamodb:${ctx.region}:${ACCOUNT}:table/${TABLE}` },
        { Effect: 'Allow', Action: 'kms:Decrypt', Resource: k.Arn }] })], `iam put-role-policy --role-name ${ROLE} --policy-name checkout … (GetItem + kms:Decrypt)`);
    ctx.write('checkout.py', CODE);
    await ctx.zip('checkout.zip', { 'checkout.py': CODE });
    await step(['lambda', 'create-function', '--function-name', FN, '--runtime', 'python3.12', '--handler', 'checkout.handler', '--role', role,
      '--zip-file', 'fileb://checkout.zip', '--timeout', '10'], `lambda create-function --function-name ${FN} …`);
    for (let i = 0; i < 30; i++) {
      if ((await ctx.tryJson(['lambda', 'get-function-configuration', '--function-name', FN]))?.State === 'Active') break;
      await ctx.sleep(500);
    }
    const ok = await invoke(ctx, 'C-1');
    if (ok.fnError || ok.error) throw new Error('Checkout pehli baar hi nahi chala: ' + (ok.error || JSON.stringify(ok.body)).slice(0, 200));
    log.push(`$ aws lambda invoke --function-name ${FN} … → ${ok.body.card} charged ✓`);
    // Raat ki "cost cleanup" script.
    await ctx.json(['kms', 'disable-key', '--key-id', k.KeyId]);
    await ctx.json(['kms', 'schedule-key-deletion', '--key-id', k.KeyId, '--pending-window-in-days', '7']);
    ctx.write('cleanup-log.txt', [
      '02:00 cost-cleanup: KMS keys jinka naam "test" ya description khaali/purani lage → unused',
      `02:00 cost-cleanup: ${k.KeyId} (ShopKaro card tokens) → unused maana`,
      `02:00 $ aws kms disable-key --key-id ${k.KeyId}`,
      `02:00 $ aws kms schedule-key-deletion --key-id ${k.KeyId} --pending-window-in-days 7`,
      '02:00 cost-cleanup: done, 1 key "saaf"', ''].join('\n'));
    log.push('$ (02:00 raat) cost-cleanup script chali — cat cleanup-log.txt');
    return { ok: true, log, vars: { KEY: k.KeyId, KEY_ARN: k.Arn, FN },
      note: 'Kal tak checkout chal raha tha. Raat 2 baje ek cleanup script chali. Customers C-1, C-2, C-3 ke card tokens KMS se encrypted hain.' };
  },

  async rescue(ctx) {
    const k = await key(ctx);
    const runs = [];
    for (const c of CUSTOMERS) runs.push(await invoke(ctx, c));
    const good = runs.filter(r => !r.error && !r.fnError && r.body?.charged).length;
    const checks = [
      { name: 'Key ki deletion cancel hui (koi DeletionDate nahi)', ok: !!k && !k.DeletionDate && k.KeyState !== 'PendingDeletion', detail: k?.KeyState },
      { name: 'Key Enabled hai', ok: k?.KeyState === 'Enabled', detail: k?.KeyState },
      { name: 'Checkout teeno customers ke liye chala (decrypt hua)', ok: good === CUSTOMERS.length, detail: `${good}/${CUSTOMERS.length}` },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, verdict: ok ? 'Key bach gayi, checkout wapas!' : 'Abhi theek nahi.' };
  },
};

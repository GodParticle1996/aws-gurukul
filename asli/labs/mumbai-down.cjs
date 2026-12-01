'use strict';
// Lab: Mumbai down (Region drill). Do emulators = do regions. Mumbai ka process band = region outage.
const TABLE = 'shopkaro-orders';
const order = i => ({ PutRequest: { Item: { orderId: { S: 'O-' + String(i).padStart(3, '0') }, amount: { N: String(200 + i) }, placedAt: { S: i <= 40 ? '08:' + String(10 + i).padStart(2, '0') : '09:' + String(i - 35).padStart(2, '0') } } } });
const tableArgs = r => ['dynamodb', 'create-table', '--table-name', TABLE, '--attribute-definitions', 'AttributeName=orderId,AttributeType=S',
  '--key-schema', 'AttributeName=orderId,KeyType=HASH', '--billing-mode', 'PAY_PER_REQUEST', '--region', r];

async function active(ctx, r) {
  for (let i = 0; i < 30; i++) {
    const d = await ctx.tryJson(['dynamodb', 'describe-table', '--table-name', TABLE, '--region', r]);
    if (d?.Table?.TableStatus === 'ACTIVE') return true;
    await ctx.sleep(300);
  }
  return false;
}
async function ids(ctx, r) {
  const out = [];
  let start = null;
  for (let i = 0; i < 20; i++) {
    const args = ['dynamodb', 'scan', '--table-name', TABLE, '--region', r, '--projection-expression', 'orderId'];
    if (start) args.push('--exclusive-start-key', JSON.stringify(start));
    const page = await ctx.tryJson(args);
    if (!page) return null;
    (page.Items || []).forEach(it => out.push(it.orderId.S));
    if (!page.LastEvaluatedKey) break;
    start = page.LastEvaluatedKey;
  }
  return out.sort();
}

module.exports = {
  async setup(ctx) {
    const [MUM, SIN] = [ctx.region, ctx.regions.find(r => r !== ctx.region)];
    await ctx.startRegion(SIN);
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    await step(tableArgs(MUM), `dynamodb create-table --table-name ${TABLE} … --region ${MUM}`);
    await step(tableArgs(SIN), `dynamodb create-table --table-name ${TABLE} … --region ${SIN}   (pilot light: khaali table pehle se)`);
    await active(ctx, MUM); await active(ctx, SIN);
    const all = Array.from({ length: 50 }, (_, k) => order(k + 1));
    for (let i = 0; i < 50; i += 25) {
      ctx.write('batch.json', JSON.stringify({ [TABLE]: all.slice(i, i + 25) }));
      await ctx.json(['dynamodb', 'batch-write-item', '--request-items', 'file://batch.json', '--region', MUM]);
    }
    log.push(`$ aws dynamodb batch-write-item … --region ${MUM}   (subah se 50 orders)`);
    // 09:00 ka backup: pehle 40 orders, batch-write ki 25 ki hadd ke hisaab se do files
    ctx.write('backup-0900-part1.json', JSON.stringify({ [TABLE]: all.slice(0, 25) }, null, 1) + '\n');
    ctx.write('backup-0900-part2.json', JSON.stringify({ [TABLE]: all.slice(25, 40) }, null, 1) + '\n');
    require('fs').rmSync(require('path').join(ctx.dir, 'batch.json'), { force: true });
    log.push('backup-0900-part1.json + backup-0900-part2.json  (har ghante ka backup, aakhri 09:00 par — lab folder mein)');
    return { ok: true, log, vars: { MUM, SIN },
      note: `Ghadi: 09:40. Mumbai (${MUM}) mein orders table chal rahi hai. Singapore (${SIN}) mein khaali table taiyaar hai (pilot light). ` +
        'Backup files lab folder mein hain: ls' };
  },

  async outage(ctx) {
    await ctx.stopRegion(ctx.region);
    return { ok: true, log: [`🚨 09:41 — ${ctx.region} region down. Endpoint jawab nahi de raha.`],
      note: 'Mumbai gaya. Kab lautega — pata nahi. Customers ShopKaro khol rahe hain.' };
  },

  async checkRestore(ctx) {
    const SIN = ctx.regions.find(r => r !== ctx.region);
    const got = await ids(ctx, SIN);
    const want = Array.from({ length: 40 }, (_, k) => 'O-' + String(k + 1).padStart(3, '0'));
    const has = new Set(got || []);
    const missing = want.filter(x => !has.has(x));
    const checks = [
      { name: `Singapore (${SIN}) ki table padh sakte hain`, ok: !!got },
      { name: 'Backup ke saare 40 orders Singapore mein', ok: !!got && missing.length === 0, detail: got ? `mile ${got.length}, kam ${missing.length}` : '' },
      { name: 'Backup ke baad wale orders (O-041…O-050) nahi — woh backup mein the hi nahi', ok: !!got && !got.some(x => x > 'O-040') },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, rows: ok ? [{ label: 'Restore hue orders', value: 40, ok: true }, { label: 'Kho gaye orders (09:00–09:40 ke)', value: 10, ok: false },
      { label: 'RPO (kitna data gaya)', value: '~40 minute', ok: false }] : undefined,
    verdict: ok ? 'Singapore chalu — par 10 orders (09:00 ke baad wale) gaye. Yahi RPO hai.' : 'Abhi restore poora nahi hua.' };
  },
};

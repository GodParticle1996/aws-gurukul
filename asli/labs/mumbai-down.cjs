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
module.exports = {
  async setup(ctx) {
    const [MUM, SIN] = [ctx.region, ctx.regions.find(r => r !== ctx.region)];
    await ctx.startRegion(SIN);
    const log = [];
    const step = (args, show) => { log.push('$ aws ' + (show || args.join(' '))); return ctx.json(args); };
    await step(tableArgs(MUM), `dynamodb create-table --table-name ${TABLE} … --region ${MUM}`);
    await step(tableArgs(SIN), `dynamodb create-table --table-name ${TABLE} … --region ${SIN}   (backup restore ke liye khaali table)`);
    if (!await active(ctx, MUM) || !await active(ctx, SIN)) throw new Error('Orders table ACTIVE nahi hui. Setup dobara chalao.');
    const all = Array.from({ length: 50 }, (_, k) => order(k + 1));
    for (let i = 0; i < 50; i += 25) {
      let pending = { [TABLE]: all.slice(i, i + 25) };
      for (let attempt = 0; pending[TABLE]?.length; attempt++) {
        if (attempt === 5) throw new Error('Mumbai mein saare orders nahi likhe gaye. Setup dobara chalao.');
        if (attempt) await ctx.sleep(100 * 2 ** attempt);
        const result = await ctx.json(['dynamodb', 'batch-write-item', '--request-items', JSON.stringify(pending), '--region', MUM]);
        pending = result.UnprocessedItems || {};
      }
    }
    log.push(`$ aws dynamodb batch-write-item … --region ${MUM}   (subah se 50 orders)`);
    // 09:00 ka backup: pehle 40 orders, batch-write ki 25 ki hadd ke hisaab se do files
    ctx.write('backup-0900-part1.json', JSON.stringify({ [TABLE]: all.slice(0, 25) }, null, 1) + '\n');
    ctx.write('backup-0900-part2.json', JSON.stringify({ [TABLE]: all.slice(25, 40) }, null, 1) + '\n');
    log.push('backup-0900-part1.json + backup-0900-part2.json  (har ghante ka backup, aakhri 09:00 par — lab folder mein)');
    return { ok: true, log, vars: { MUM, SIN },
      note: `Ghadi: 09:40. Mumbai (${MUM}) mein orders table chal rahi hai. Singapore (${SIN}) mein backup ke liye khaali table taiyaar hai. ` +
        'Backup files lab folder mein hain: ls' };
  },

  async outage(ctx) {
    await ctx.stopRegion(ctx.region);
    return { ok: true, log: [`🚨 09:41 — ${ctx.region} region down. Endpoint jawab nahi de raha.`],
      note: 'Mumbai gaya. Kab lautega — pata nahi. Customers ShopKaro khol rahe hain.' };
  },

  async checkRestore(ctx) {
    const SIN = ctx.regions.find(r => r !== ctx.region);
    const scan = await ctx.tryJson(['dynamodb', 'scan', '--table-name', TABLE, '--region', SIN, '--consistent-read']);
    const items = scan?.Items || [];
    const byId = new Map(items.map(it => [it.orderId?.S, it]));
    const want = Array.from({ length: 40 }, (_, k) => order(k + 1).PutRequest.Item);
    const complete = want.filter(w => {
      const item = byId.get(w.orderId.S);
      return item?.amount?.N !== undefined && Number(item.amount.N) === Number(w.amount.N) &&
        item.placedAt?.S === w.placedAt.S && Object.keys(item).length === Object.keys(w).length;
    }).length;
    const checks = [
      { name: `Singapore (${SIN}) ki table padh sakte hain`, ok: Array.isArray(scan?.Items) },
      { name: 'Backup ke 40 orders, sahi amount aur waqt ke saath', ok: complete === 40, detail: `${complete}/40 mile` },
      { name: 'Table mein sirf backup wale orders hain', ok: items.length === 40 && want.every(w => byId.has(w.orderId.S)) },
    ];
    const ok = checks.every(c => c.ok);
    return { ok, checks, rows: ok ? [{ label: 'Restore hue orders', value: 40, ok: true }, { label: 'Kho gaye orders (09:00–09:40 ke)', value: 10, ok: false },
      { label: 'Backup aur outage ke beech ka waqt', value: '41 minute', ok: false }] : undefined,
    verdict: ok ? 'Singapore ki table restore hui. 09:00 ke baad wale 10 orders backup mein nahi the.' : 'Abhi restore poora nahi hua.' };
  },
};

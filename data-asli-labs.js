/* 🧪 Asli AWS labs — asli AWS Emulator par (asli.js + asli/bridge.js).
 *
 * Har lab apni file mein: data-asli-<id>.js → AG.asliLabs.push({...}). Server side: asli/labs/<id>.cjs.
 *
 * Lab:  { id, icon, title, kindLabel, minutes, pitch, story, xp, takeaway, level?, steps: [...] }
 * Step kinds:
 *   setup   { kind:'setup', text, button? }                 → bridge emulator saaf karta hai, phir lab.setup(ctx) chalata hai.
 *           { kind:'setup', reset:false, action:'round2', text } → bina saaf kiye agla chaos round (lab.round2).
 *   predict { kind:'predict', text, options[], answer, why,  → pehle andaaza; phir learner command chalata hai; tab sach.
 *             run:{ cmd, match, say?, publish?, expect:[{ want:[cond…], ok?, miss? }, …] } }
 *             match = validator ka regex. UI cmd ke arguments aur resource ko CLI ke parsed arguments se milata hai.
 *             expect = kramvaar shartein; har matching command agli shart se milaya jaata hai (miss = hint, ok = ✓ line).
 *             cond: 'ok' · 'empty' (SQS receive khaali) · 'count:<n>' · 'functionError' · 'has:<text>' · 'hasnt:<text>' · 'err:<text>' (command fail hona chahiye)
 *   quiz    { kind:'quiz', text, options[], answer, why }    → recap sawaal, bina command.
 *   task    { kind:'task', text, action, hints[], button? }  → learner khud fix karta hai; "Check" = lab[action](ctx).
 *   code    { kind:'code', text, action, starter, hints[] }  → editor; "Deploy + test" = lab[action](ctx, { code }).
 *   traffic { kind:'traffic', text, action, hints[] }        → lab[action](ctx) load bhejta hai, scorecard lautata hai.
 *   task/code/traffic par options+answer+why bhi de sakte ho → pehle andaaza, button baad mein, result ke baad sach.
 * Server action return: { ok, checks?:[{name, ok, detail?}], rows?:[{label, value, ok?}], verdict?, vars?, log?, note? }
 *   setup ko { vars, log, note } lautana chahiye. log = setup ne kaunse commands chalaaye (learner padhta hai).
 *
 * Terminal built-ins: ls · cat <file> · edit <file> (lab folder, command mein file://<file>) · vars · clear · help.
 *   Lab script ctx.write(name, content) se file pehle se rakh sakta hai.
 *
 * Niyam: sirf woh behaviour sikhao jo emulator ne asli AWS jaisa dikhaya (jobs/emulator/out/spike-1.md).
 *        ECS ka process chalna, CloudFront delivery, RDS failover — grading mein NAHI.
 */
AG.asliLabs = [];

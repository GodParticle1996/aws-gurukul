/* 🧪 Asli AWS labs — asli AWS Emulator par (asli.js + asli/bridge.js).
 *
 * Har lab apni file mein: data-asli-<id>.js → AG.asliLabs.push({...}). Server side: asli/labs/<id>.cjs.
 *
 * Lab:  { id, icon, title, kindLabel, minutes, pitch, story, xp, takeaway, level?, steps: [...] }
 * Step kinds:
 *   setup   { kind:'setup', text, button? }                 → bridge emulator saaf karta hai, phir lab.setup(ctx) chalata hai.
 *   predict { kind:'predict', text, options[], answer, why,  → pehle andaaza; phir learner command chalata hai; tab sach.
 *             run:{ cmd, match, times?, needOutput?, emptyHint?, say?, allowError? } }
 *             match = regex, "raw command + ' ' + $VARS expand kiya command" par chalta hai.
 *   quiz    { kind:'quiz', text, options[], answer, why }    → recap sawaal, bina command.
 *   task    { kind:'task', text, action, hints[], button? }  → learner khud fix karta hai; "Check" = lab[action](ctx).
 *   code    { kind:'code', text, action, starter, hints[] }  → editor; "Deploy + test" = lab[action](ctx, { code }).
 *   traffic { kind:'traffic', text, action, hints[] }        → lab[action](ctx) load bhejta hai, scorecard lautata hai.
 * Server action return: { ok, checks?:[{name, ok, detail?}], rows?:[{label, value, ok?}], verdict?, vars?, log?, note? }
 *   setup ko { vars, log, note } lautana chahiye. log = setup ne kaunse commands chalaaye (learner padhta hai).
 *
 * Niyam: sirf woh behaviour sikhao jo emulator ne asli AWS jaisa dikhaya (jobs/emulator/out/spike-1.md).
 *        ECS ka process chalna, CloudFront delivery, RDS failover — grading mein NAHI.
 */
AG.asliLabs = [];

// 🧪 Asli AWS labs: data shape, server actions, regex/commands, language, bridge arg guard. `node validate-asli.js`
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const src = fs.readFileSync(path.join(__dirname, 'validate.js'), 'utf8');
const head = src.slice(src.indexOf('const ENGINE'), src.indexOf('/* ================= 1. SYNTAX'));
const sandbox = new Function('fs', 'path', 'vm', 'DIR', head + '\nreturn mkSandbox(true);')(fs, path, vm, __dirname);
const AG = vm.runInContext('AG', sandbox);
const { tokenize, checkArgs } = require('./asli/bridge.js');

const BOOKISH = /\b(vaakya|misaal|tulna|pushti|surakshit|upyog|prayog|avashyak|uchit|sthiti|kripya)\b/i;
const KINDS = ['setup', 'predict', 'quiz', 'task', 'code', 'traffic'];
const COND = /^(ok|empty|count:\d+|functionError|has:.+|hasnt:.+|err:.+)$/;
const labs = Array.from(AG.asliLabs);
assert.ok(labs.length >= 4, 'kam se kam 4 labs');
assert.equal(new Set(labs.map(l => l.id)).size, labs.length, 'lab ids unique');
const files = fs.readdirSync(path.join(__dirname, 'asli', 'labs')).filter(f => f.endsWith('.cjs')).map(f => f.slice(0, -4)).sort();
assert.deepEqual(files, labs.map(l => l.id).sort(), 'har lab ki ek server file, aur faltu file nahi');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

for (const lab of labs) {
  const at = lab.id;
  for (const k of ['icon', 'title', 'kindLabel', 'pitch', 'story', 'takeaway']) assert.ok(typeof lab[k] === 'string' && lab[k].length, at + ' ' + k);
  assert.ok(Number.isInteger(lab.minutes) && Number.isInteger(lab.xp) && lab.xp > 0, at + ' minutes/xp');
  if (lab.level) assert.ok(AG.findLevel(lab.level), at + ' level link ' + lab.level);
  assert.ok(html.includes(`<script src="data-asli-${lab.id}.js"></script>`), at + ' index.html mein');
  const mod = require(`./asli/labs/${lab.id}.cjs`);
  assert.equal(typeof mod.setup, 'function', at + ' setup()');
  assert.equal(lab.steps[0].kind, 'setup', at + ' pehla step setup');
  assert.ok(lab.steps[0].reset !== false, at + ' pehla setup saaf account se');
  const texts = [lab.story, lab.takeaway, lab.pitch];
  lab.steps.forEach((s, i) => {
    const where = `${at} step ${i} (${s.kind})`;
    assert.ok(KINDS.includes(s.kind), where + ' kind');
    assert.ok(typeof s.text === 'string' && s.text.length > 10, where + ' text');
    texts.push(s.text, s.why || '', ...(s.options || []), ...(s.hints || []));
    if (s.options || s.kind === 'predict' || s.kind === 'quiz') {
      assert.ok(Array.isArray(s.options) && s.options.length >= 2 && s.options.length <= 4, where + ' options');
      assert.ok(Number.isInteger(s.answer) && s.answer >= 0 && s.answer < s.options.length, where + ' answer');
      assert.ok(typeof s.why === 'string' && s.why.length > 20, where + ' why');
    }
    if (s.kind === 'predict' && s.run) {
      const re = new RegExp(s.run.match);
      assert.ok(re.test(s.run.cmd), where + ' run.cmd apne match regex se milna chahiye');
      assert.ok(s.run.cmd.startsWith('aws '), where + ' run.cmd aws se shuru');
      assert.ok(Array.isArray(s.run.expect) && s.run.expect.length, where + ' expect');
      s.run.expect.forEach(e => e.want.forEach(c => assert.match(c, COND, where + ' cond ' + c)));
      // learner ka command bridge guard se paas hona chahiye ($VAR ko ek saada value maan kar)
      assert.doesNotThrow(() => checkArgs(tokenize(s.run.cmd.replace(/\$[A-Z_]+/g, 'X'))), where + ' cmd bridge par chalega');
    }
    if (['task', 'code', 'traffic'].includes(s.kind) || (s.kind === 'setup' && s.action)) {
      const name = s.action || 'setup';
      assert.ok(Object.hasOwn(mod, name) && typeof mod[name] === 'function', where + ' server action ' + name);
    }
    if (s.kind === 'code') {
      assert.ok(typeof s.starter === 'string' && s.starter.length > 20, where + ' starter');
      if (mod.STARTER) assert.equal(s.starter, mod.STARTER, where + ' starter = server STARTER');
    }
  });
  texts.forEach(t => assert.ok(!BOOKISH.test(t), `${at}: kitabi shabd "${(t.match(BOOKISH) || [])[0]}" — saada Hinglish likho`));
}

// Bridge guard: yeh chalne chahiye
for (const c of ['aws sqs list-queues', 'aws sqs set-queue-attributes --queue-url u --attributes file://a.json',
  'aws ssm get-parameter --name /app/db', 'aws lambda invoke --function-name f out.json',
  "aws sns publish --topic-arn t --message '{\"type\":\"OrderPlaced\"}'", 'aws dynamodb put-item --table-name t --item file://item.json'])
  assert.doesNotThrow(() => checkArgs(tokenize(c)), 'allow: ' + c);
// …aur yeh rukne chahiye
for (const c of ['ls -la', 'aws sqs list-queues | cat', 'aws configure list', 'aws sqs list-queues --endpoint-url https://sqs.ap-south-1.amazonaws.com',
  'aws sqs list-queues --profile prod', 'aws sqs list-queues --debug', 'aws sqs x --cli-input-json file://a.json',
  'aws s3api get-object --bucket b --key k /home/x/.bashrc', 'aws --region ap-south-1 s3 cp /etc/passwd s3://b/k',
  'aws s3 cp ../x s3://b/k', 'aws sqs y --attributes=file:///etc/passwd', 'aws lambda invoke --function-name f ~/out.json',
  'aws sqs z --attributes file://../a.json', 'aws sqs list-queues $(id)'])
  assert.throws(() => checkArgs(tokenize(c)), 'block: ' + c);

// Local CLI helpers and extra output files are outside the lab command contract.
for (const args of [
  ['aws', 'lambda', 'invoke', '--function-name', 'packing', 'one.json', 'two.json'],
  ['aws', 'lambda', 'invoke', '--function-name', 'packing'],
  ['aws', 'sqs', 'list-queues', '--profile=demo'],
  ['aws', 'configure', 'list'],
]) assert.throws(() => checkArgs(args));

// Progress record shape
assert.ok(AG.asli.valid({ 'poison-order': { step: 2, done: false, run: 'abc', vars: { ORDERS: 'u' } } }));
assert.ok(!AG.asli.valid({ x: { step: -1, done: false } }) && !AG.asli.valid({ x: { step: 1, done: false, evil: 1 } }));
console.log('Asli AWS passed · ' + labs.length + ' labs, ' + labs.reduce((n, l) => n + l.steps.length, 0) + ' steps, server actions, regexes, language, bridge guard.');

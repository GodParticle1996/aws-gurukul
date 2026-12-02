#!/usr/bin/env node
/*
 * Asli AWS bridge — AWS Gurukul app ko asli AWS Emulator se jodta hai.
 *
 *   node asli/bridge.js            (asli/start.sh yahi chalata hai)
 *
 * Kya karta hai:
 *   1. App ko http://127.0.0.1:8791 par serve karta hai (same origin, isliye browser ko CORS/TLS ki dikkat nahi).
 *   2. AWS Emulator ko apne child process ke roop mein chalata hai (--telemetry off, sirf 127.0.0.1).
 *   3. /asli/api/* par app ke terminal ke `aws ...` commands asli AWS CLI se emulator par chalata hai.
 *
 * Suraksha: sirf 127.0.0.1 par sunta hai; API ko custom header + Host/Origin check chahiye (doosri website trigger
 * nahi kar sakti); command shell ke bina chalta hai (execFile); sirf `aws`; local files sirf lab ke work folder mein.
 */
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const ROOT_REAL = fs.realpathSync(ROOT);
const HERE = __dirname;
const BRIDGE_PORT = Number(process.env.ASLI_PORT || 8791);
const REGION = process.env.ASLI_REGION || 'ap-south-1';
// Region drill ke liye do emulators: har "region" ka apna process aur port.
const REGIONS = { [REGION]: Number(process.env.ASLI_EMU_PORT || 9297) };
// Region drill ka doosra region (DR). Sirf lab maange tab chalta hai (ctx.startRegion) — RAM bachao.
const DR_REGION = process.env.ASLI_DR_REGION || 'ap-southeast-1';
REGIONS[DR_REGION] = Number(process.env.ASLI_DR_PORT || REGIONS[REGION] + 2);
const EMU_BIN = process.env.ASLI_EMU_BIN || path.join(HERE, '.emulator', 'opt', 'aws-emulator', 'bin', 'aws-emulator');
const AWS_BIN = process.env.ASLI_AWS_BIN || path.join(HERE, '.venv', 'bin', 'aws');
const WORK = path.join(HERE, '.work');
const LABS = path.join(HERE, 'labs');
// Emulator apni credential files $HOME/.aws/emulator/<port>/ mein likhta hai — tumhara asli ~/.aws na chhuye, isliye alag HOME.
const EMU_HOME = path.join(WORK, 'home');
const MAX_OUT = 200 * 1024;

/* ---------------- emulator processes ---------------- */
const emus = {};   // region -> { proc, port, up }
let RUN = newRun();   // har naye (saaf) account ka id — browser isse resume karta hai
function newRun() { return Math.random().toString(36).slice(2, 10); }

function credDir(port) { return path.join(EMU_HOME, '.aws', 'emulator', String(port)); }

function health(port) {
  return new Promise(resolve => {
    let ca;
    try { ca = fs.readFileSync(path.join(credDir(port), 'ca.pem')); } catch { return resolve(false); }
    const req = https.get({ host: '127.0.0.1', port, path: '/__admin/health', ca, timeout: 1500 }, res => {
      let body = ''; res.on('data', d => { body += d; });
      res.on('end', () => resolve(res.statusCode === 200 && body.trim() === 'ok'));
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function startEmu(region) {
  const port = REGIONS[region];
  if (!fs.existsSync(EMU_BIN)) throw new Error('AWS Emulator nahi mila. Pehle asli/start.sh chalao.');
  const proc = spawn(EMU_BIN, ['-p', String(port), '--telemetry', 'off', '-b', '127.0.0.1'], {
    stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH, HOME: EMU_HOME, EMULATOR_TELEMETRY: 'off' },
  });
  let err = '';
  proc.stderr.on('data', d => { err = (err + d).slice(-2000); });
  emus[region] = { proc, port, up: false };
  proc.on('exit', code => {
    if (emus[region]?.proc === proc) emus[region].up = false;
    if (code && !proc.killedByBridge) console.error(`[asli] emulator ${region} band hua (code ${code}): ${err.trim().slice(-300)}`);
  });
  for (let i = 0; i < 60; i++) {
    if (proc.exitCode !== null) throw new Error('Emulator start nahi hua: ' + err.trim().slice(-300));
    if (await health(port)) { writeCliConfig(region); emus[region].up = true; return; }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Emulator 15 second mein healthy nahi hua.');
}

function stopEmu(region) {
  const e = emus[region];
  if (!e) return Promise.resolve();
  return new Promise(resolve => {
    if (e.proc.exitCode !== null || e.proc.signalCode !== null) return resolve();
    e.proc.killedByBridge = true;
    e.proc.once('exit', () => resolve());
    e.proc.kill('SIGTERM');
    setTimeout(() => { try { e.proc.kill('SIGKILL'); } catch {} }, 4000);
  });
}

/* Local reset removes the in-memory accounts and starts a new primary region. */
async function resetAll() {
  RUN = newRun();
  for (const r of Object.keys(REGIONS)) await stopEmu(r);
  await startEmu(REGION);   // DR region sirf lab ke maangne par
}

/* ---------------- aws CLI runner ---------------- */
function tokenize(line) {
  const out = []; let cur = ''; let quote = null; let has = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) { quote = null; continue; }
      if (c === '\\' && quote === '"' && (line[i + 1] === '"' || line[i + 1] === '\\')) { cur += line[++i]; continue; }
      cur += c; continue;
    }
    if (c === "'" || c === '"') { quote = c; has = true; continue; }
    if (c === '\\' && i + 1 < line.length) { cur += line[++i]; has = true; continue; }
    if (/\s/.test(c)) { if (has) { out.push(cur); cur = ''; has = false; } continue; }
    if ('|;&<>`$'.includes(c)) throw new Error(`'${c}' yahan nahi chalta — shell nahi hai, sirf ek aws command. --query use karo.`);
    cur += c; has = true;
  }
  if (quote) throw new Error('Quote band nahi hua.');
  if (has) out.push(cur);
  return out;
}

// Only API operations used to build, inspect or repair these labs. CLI helpers have other host-side effects.
const OPERATIONS = {
  sqs: 'list-queues create-queue delete-queue get-queue-url get-queue-attributes set-queue-attributes send-message send-message-batch receive-message delete-message purge-queue change-message-visibility list-dead-letter-source-queues',
  sns: 'list-topics create-topic subscribe list-subscriptions list-subscriptions-by-topic get-subscription-attributes set-subscription-attributes get-topic-attributes publish unsubscribe',
  iam: 'get-role create-role list-roles list-role-policies get-role-policy put-role-policy delete-role-policy list-attached-role-policies attach-role-policy detach-role-policy get-policy get-policy-version',
  dynamodb: 'list-tables create-table update-table delete-table describe-table describe-time-to-live scan query get-item put-item delete-item batch-write-item',
  lambda: 'list-functions get-function get-function-configuration create-function update-function-code invoke list-event-source-mappings get-event-source-mapping create-event-source-mapping update-event-source-mapping delete-event-source-mapping',
  logs: 'describe-log-groups describe-log-streams get-log-events filter-log-events',
  events: 'list-event-buses describe-event-bus create-event-bus list-rules describe-rule put-rule enable-rule disable-rule list-targets-by-rule put-targets remove-targets put-events test-event-pattern list-archives describe-archive create-archive start-replay describe-replay list-replays',
  stepfunctions: 'list-state-machines describe-state-machine create-state-machine update-state-machine start-execution describe-execution list-executions get-execution-history',
  cloudwatch: 'list-metrics get-metric-statistics put-metric-alarm describe-alarms describe-alarm-history delete-alarms',
  kms: 'list-keys list-aliases describe-key create-key create-alias encrypt decrypt enable-key disable-key schedule-key-deletion cancel-key-deletion get-key-rotation-status enable-key-rotation',
  ssm: 'get-parameter', sts: 'get-caller-identity',
};
const OPTIONS = new Set(('region output query queue-url queue-name queue-name-prefix name topic-arn subscription-arn protocol notification-endpoint ' +
  'message message-body message-attributes attribute-name attribute-value attribute-names attributes entries receipt-handle max-number-of-messages ' +
  'wait-time-seconds visibility-timeout delay-seconds table-name attribute-definitions key-schema billing-mode provisioned-throughput item key select ' +
  'projection-expression filter-expression expression-attribute-names expression-attribute-values exclusive-start-key request-items limit role role-name ' +
  'assume-role-policy-document policy-name policy-document policy-arn version-id function-name function-response-types event-source-arn batch-size uuid ' +
  'timeout handler runtime zip-file payload invocation-type log-type maximum-batching-window-in-seconds log-group-name log-group-name-prefix log-stream-name filter-pattern ' +
  'index-name key-condition-expression max-items page-size starting-token return-consumed-capacity ' +
  'event-bus-name rule name-prefix event-pattern event targets ids archive-name event-source-arn retention-days replay-name ' +
  'event-start-time event-end-time destination state description state-machine-arn definition role-arn execution-arn input ' +
  'status-filter max-results namespace metric-name dimensions statistic statistics period evaluation-periods datapoints-to-alarm ' +
  'threshold comparison-operator treat-missing-data alarm-actions ok-actions alarm-name alarm-names alarm-name-prefix start-time ' +
  'end-time state-value history-item-type key-id ciphertext-blob plaintext pending-window-in-days alias-name target-key-id global-secondary-indexes').split(' '));
const SWITCHES = new Set(['--consistent-read', '--enabled', '--no-enabled', '--no-paginate', '--scan-index-forward', '--no-scan-index-forward', '--reverse-order', '--include-execution-data']);
const LISTS = new Set(['attribute-names', 'attribute-definitions', 'key-schema', 'entries', 'function-response-types', 'targets', 'ids',
  'dimensions', 'statistics', 'alarm-actions', 'ok-actions', 'alarm-names']);
const LOCAL_FILE = /^[\w][\w.-]{0,39}$/;
function localFile(dir, name) {
  if (!LOCAL_FILE.test(name)) throw new Error('File ka naam saada rakho, jaise out.json.');
  const file = path.join(dir, name);
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (st && (!st.isFile() || st.nlink !== 1)) throw new Error('Sirf lab folder ki apni file khol sakte ho.');
  return file;
}

function labArgv(words) {
  const args = words.slice();
  const globals = [];
  for (let i = 1; i <= 2 && i < args.length;) {
    const flag = args[i].split('=')[0];
    if (['--region', '--output', '--query'].includes(flag)) {
      const count = args[i].includes('=') ? 1 : 2;
      if (count === 2 && (i + 1 >= args.length || args[i + 1].startsWith('-'))) throw new Error(flag + ' ki value chahiye.');
      globals.push(...args.splice(i, count));
    } else i++;
  }
  return args.concat(globals);
}

function checkArgs(argv, dir) {
  if (argv[0] !== 'aws') throw new Error("Yahan sirf 'aws ...' commands chalte hain.");
  if (!Object.hasOwn(OPERATIONS, argv[1]) || !OPERATIONS[argv[1]].split(' ').includes(argv[2]))
    throw new Error(`Is lab mein "aws ${argv[1] || ''} ${argv[2] || ''}" nahi chalta. Lab ke SQS, SNS, DynamoDB, IAM, Lambda, Logs, ` +
      'EventBridge, Step Functions, CloudWatch aur KMS ke commands chalte hain — hints dekho.');
  const invoke = argv[1] === 'lambda' && argv[2] === 'invoke';
  let outfile = null;
  const seen = new Set();
  function value(name, v) {
    if (!v || v.startsWith('-')) throw new Error('--' + name + ' ki value chahiye.');
    if (/fileb?:|@=/i.test(v)) {
      const m = v.match(/^fileb?:\/\/([\w][\w.-]{0,39})$/);
      if (!m) throw new Error('File ke liye file://naam ya fileb://naam alag value mein likho.');
      if (dir) localFile(dir, m[1]);
    }
    if (name === 'protocol' && v !== 'sqs') throw new Error('Is lab mein SNS subscription SQS queue ke liye hai.');
  }
  for (let i = 3; i < argv.length; i++) {
    const word = argv[i];
    if (SWITCHES.has(word)) continue;
    if (!word.startsWith('--')) {
      if (!invoke || outfile || !LOCAL_FILE.test(word)) throw new Error('Command mein file ya extra value sahi nahi hai.');
      outfile = word;
      if (dir) localFile(dir, outfile);
      continue;
    }
    const split = word.indexOf('=');
    const name = word.slice(2, split < 0 ? undefined : split);
    if (!OPTIONS.has(name) || seen.has(name)) throw new Error('Is lab mein yeh option nahi chalta ya do baar diya: --' + name);
    seen.add(name);
    value(name, split < 0 ? argv[++i] : word.slice(split + 1));
    while (LISTS.has(name) && i + 1 < argv.length && !argv[i + 1].startsWith('-')) value(name, argv[++i]);
  }
  if (invoke && !outfile) throw new Error('Invoke ka jawab rakhne ke liye out.json jaisa naam do.');
}

function regionOf(argv) {
  const i = argv.indexOf('--region');
  const r = i > 0 ? argv[i + 1] : (argv.find(a => a.startsWith('--region=')) || '').slice(9) || REGION;
  if (!Object.hasOwn(REGIONS, r)) throw new Error(`Is lab mein region ${r} nahi hai. Regions: ${Object.keys(REGIONS).join(', ')}`);
  return r;
}

// Apni CLI config: region, CA, aur URL wale parameter ko fetch karna BAND (cli_follow_urlparam = false).
function writeCliConfig(region) {
  const port = REGIONS[region], dir = path.join(WORK, 'cli'), file = path.join(dir, port + '.config');
  fs.mkdirSync(dir, { recursive: true });
  try { fs.chmodSync(file, 0o600); } catch {}
  fs.writeFileSync(file, `[default]\nregion = ${region}\nca_bundle = ${path.join(credDir(port), 'ca.pem')}\n` +
    'cli_follow_urlparam = false\ns3 =\n  signature_version = s3v4\n');
  fs.chmodSync(file, 0o444);
  return file;
}

function cliEnv(region) {
  const port = REGIONS[region], dir = credDir(port);
  const env = {};
  for (const k of ['PATH', 'LANG', 'LC_ALL', 'TZ']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    HOME: EMU_HOME,
    AWS_ENDPOINT_URL: `https://127.0.0.1:${port}`,
    AWS_SHARED_CREDENTIALS_FILE: path.join(dir, 'emulator_credentials'),
    AWS_CONFIG_FILE: path.join(WORK, 'cli', port + '.config'),
    AWS_CA_BUNDLE: path.join(dir, 'ca.pem'),
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_DISABLE_HOST_PREFIX_INJECTION: 'true',
    AWS_REGION: region, AWS_DEFAULT_REGION: region,
    AWS_PAGER: '', AWS_DEFAULT_OUTPUT: 'json', PYTHONWARNINGS: 'ignore',
  });
  return env;
}

function labDir(lab) {
  const id = /^[a-z0-9-]{1,40}$/.test(lab || '') ? lab : 'scratch';
  const dir = path.join(WORK, 'labs', id);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.realpathSync(dir) !== path.join(ROOT_REAL, 'asli', '.work', 'labs', id)) throw new Error('Lab folder ka path galat hai.');
  return dir;
}

/* argv chalao. Labs ke setup/check scripts bhi isi ko use karte hain. */
function aws(argv, { lab, timeout = 60000 } = {}) {
  return new Promise(resolve => {
    let region;
    try { checkArgs(argv, labDir(lab)); region = regionOf(argv); }
    catch (e) { return resolve({ code: 2, stdout: '', stderr: e.message }); }
    if (!emus[region]?.up) {
      const svc = argv.slice(1).find(a => !a.startsWith('-')) || 'service';
      return resolve({ code: 255, stdout: '', stderr: `\nCould not connect to the endpoint URL: "https://${svc}.${region}.amazonaws.com/"\n` +
        `(asli: is region ka emulator band hai — region down)\n` });
    }
    // awscli v1 AWS_ENDPOINT_URL nahi padhta — endpoint hamesha khud jodo, taaki koi call asli AWS tak na jaaye.
    const args = [...argv.slice(1), '--endpoint-url', `https://127.0.0.1:${REGIONS[region]}`];
    execFile(AWS_BIN, args, { env: cliEnv(region), cwd: labDir(lab), timeout, maxBuffer: MAX_OUT * 4 },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ code, stdout: String(stdout).slice(0, MAX_OUT), stderr: String(stderr).slice(0, MAX_OUT) });
      });
  });
}

/* Lab scripts ke liye chhota helper: json milta hai, fail par error. */
function labCtx(lab) {
  const ctx = {
    lab, region: REGION, regions: Object.keys(REGIONS), dir: labDir(lab),
    run: (args, opts) => aws(['aws', ...args], { lab, ...opts }),
    async json(args, opts) {
      const r = await ctx.run(args, opts);
      if (r.code !== 0) { const e = new Error(r.stderr.trim() || 'aws exit ' + r.code); e.result = r; throw e; }
      return r.stdout.trim() ? JSON.parse(r.stdout) : {};
    },
    async tryJson(args, opts) { try { return await ctx.json(args, opts); } catch { return null; } },
    write(name, content) {
      fs.writeFileSync(localFile(ctx.dir, name), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
    },
    zip(name, files) {
      const output = localFile(ctx.dir, name);
      if (!name.endsWith('.zip') || !Object.keys(files).every(n => LOCAL_FILE.test(n))) throw new Error('bad zip name');
      return new Promise((resolve, reject) => {
        const child = execFile('python3', ['-I', '-c',
          'import sys,json,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w") as z:\n' +
          ' for n,c in json.load(sys.stdin).items(): z.writestr(zipfile.ZipInfo(n,(2020,1,1,0,0,0)),c)', output],
        { timeout: 20000 }, err => err ? reject(err) : resolve(name));
        child.stdin.on('error', reject);
        child.stdin.end(JSON.stringify(files));
      });
    },
    async startRegion(r) { if (!emus[r]?.up) await startEmu(r); },
    async stopRegion(r) { await stopEmu(r); if (emus[r]) emus[r].up = false; },
    sleep: ms => new Promise(r => setTimeout(r, ms)),
  };
  return ctx;
}

function loadLab(id) {
  if (!/^[a-z0-9-]{1,40}$/.test(id || '')) return null;
  const file = path.join(LABS, id + '.cjs');
  if (!fs.existsSync(file)) return null;
  delete require.cache[require.resolve(file)];
  return require(file);
}

/* ---------------- HTTP ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.cjs': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };

const SAFE_HEADERS = { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' };

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SAFE_HEADERS });
  res.end(JSON.stringify(obj));
}

function serveStatic(req, res) {
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  // dotfiles (.emulator, .venv, .work, .git) aur node_modules kabhi serve nahi
  if (parts.some(p => p.startsWith('.') || p === 'node_modules')) { res.writeHead(404, SAFE_HEADERS); return res.end('not found'); }
  const notFound = () => { res.writeHead(404, SAFE_HEADERS); res.end('not found'); };
  // symlink ho toh asli target bhi repo ke andar aur dotfile ke bahar hona chahiye
  fs.realpath(path.join(ROOT, ...parts), (err, file) => {
    if (err || !file.startsWith(ROOT_REAL + path.sep)) return notFound();
    if (path.relative(ROOT_REAL, file).split(path.sep).some(p => p.startsWith('.') || p === 'node_modules')) return notFound();
    fs.stat(file, (e, st) => {
      if (e || !st.isFile()) return notFound();
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SAFE_HEADERS });
      // App ko batao ki bridge ke through khula hai (warna app /asli/api ko poochta hi nahi)
      if (file === path.join(ROOT_REAL, 'index.html'))
        return res.end(fs.readFileSync(file, 'utf8').replace('</head>', '<script>window.ASLI_BRIDGE = true;</script></head>'));
      fs.createReadStream(file).pipe(res);
    });
  });
}

const OK_HOSTS = [`127.0.0.1:${BRIDGE_PORT}`, `localhost:${BRIDGE_PORT}`];
function apiAllowed(req) {
  const okHosts = OK_HOSTS;
  if (req.headers['x-asli'] !== '1') return false;                      // custom header = CORS preflight; hum allow nahi karte
  const origin = req.headers.origin;
  if (origin && !okHosts.map(h => 'http://' + h).includes(origin)) return false;
  return true;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 64 * 1024) { reject(new Error('body too big')); req.destroy(); } });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch (e) { reject(e); } });
  });
}

let busy = Promise.resolve();   // ek waqt par ek kaam — output gadbad na ho
function serial(fn) { const p = busy.then(fn, fn); busy = p.catch(() => {}); return p; }

let CLI_VERSION;
async function cliVersion() {
  if (CLI_VERSION !== undefined) return CLI_VERSION;
  CLI_VERSION = await new Promise(r => execFile(AWS_BIN, ['--version'], { timeout: 10000, env: { PATH: process.env.PATH, HOME: EMU_HOME } },
    (e, o, s) => r(e ? null : (o || s).trim())));
  return CLI_VERSION;
}

async function api(req, res, route) {
  if (route === 'status' && req.method === 'GET') {
    const regions = {};
    for (const [r, port] of Object.entries(REGIONS)) regions[r] = { port, up: !!emus[r]?.up && await health(port) };
    return sendJson(res, 200, { bridge: 1, run: RUN, region: REGION, dr: DR_REGION, regions, cli: await cliVersion(),
      labs: fs.existsSync(LABS) ? fs.readdirSync(LABS).filter(f => f.endsWith('.cjs')).map(f => f.slice(0, -4)) : [] });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST chahiye' });
  const body = await readBody(req);
  return serial(() => dispatch(res, route, body));
}

async function dispatch(res, route, body) {
  if (body.run !== undefined && body.run !== RUN)
    return sendJson(res, 409, { error: 'Doosre tab ne naya lab shuru kiya. Page reload karo.' });
  if (route === 'run') {
    if (typeof body.cmd !== 'string' || body.cmd.length > 8000) return sendJson(res, 400, { error: 'cmd chahiye' });
    let argv;
    try { argv = labArgv(tokenize(body.cmd.trim())); } catch (e) { return sendJson(res, 200, { code: 2, stdout: '', stderr: e.message }); }
    if (!argv.length) return sendJson(res, 200, { code: 0, stdout: '', stderr: '' });
    return sendJson(res, 200, { ...await aws(argv, { lab: body.lab }), argv });
  }
  if (route === 'reset') {
    await resetAll();
    const dir = labDir(body.lab);
    fs.rmSync(dir, { recursive: true, force: true });
    labDir(body.lab);
    return sendJson(res, 200, { ok: true, run: RUN });
  }
  if (route === 'file') {
    // Lab folder ki chhoti text files: terminal ke edit/cat/ls ke liye. Sirf saade naam, sirf lab folder.
    const dir = labDir(body.lab);
    if (body.list) return sendJson(res, 200, { files: fs.readdirSync(dir, { withFileTypes: true })
      .filter(f => LOCAL_FILE.test(f.name) && f.isFile() && fs.lstatSync(path.join(dir, f.name)).nlink === 1).map(f => f.name) });
    if (typeof body.name !== 'string' || !LOCAL_FILE.test(body.name)) return sendJson(res, 400, { error: 'File ka naam saada rakho (jaise policy.json)' });
    const file = localFile(dir, body.name);
    const writing = typeof body.content === 'string';
    if (writing && Buffer.byteLength(body.content) > 32 * 1024) return sendJson(res, 400, { error: 'File bahut badi hai' });
    const flags = writing ? fs.constants.O_WRONLY | fs.constants.O_CREAT : fs.constants.O_RDONLY;
    let fd;
    try {
      fd = fs.openSync(file, flags | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600);
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1) return sendJson(res, 400, { error: 'Sirf lab folder ki apni file khol sakte ho.' });
      if (writing) {
        fs.ftruncateSync(fd);
        fs.writeFileSync(fd, body.content);
        return sendJson(res, 200, { ok: true });
      }
      if (st.size > 32 * 1024) return sendJson(res, 400, { error: 'Editor ke liye file bahut badi hai.' });
      const buf = Buffer.alloc(st.size);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return sendJson(res, 200, { content: buf.toString('utf8', 0, n) });
    } catch (e) {
      if (!writing && e.code === 'ENOENT') return sendJson(res, 200, { content: null });
      throw e;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  const m = route.match(/^lab\/([a-z0-9-]{1,40})\/([a-zA-Z][a-zA-Z0-9]{0,29})$/);
  if (m) {
    const mod = loadLab(m[1]);
    if (!mod || !Object.hasOwn(mod, m[2]) || typeof mod[m[2]] !== 'function') return sendJson(res, 404, { error: 'lab action nahi mila' });
    try {
      // fresh = saaf account + setup ek hi serial kaam mein (do tabs beech mein na ghusein)
      if (body.fresh) {
        if (m[2] !== 'setup') return sendJson(res, 400, { error: 'Naya account setup step par banta hai.' });
        await resetAll();
        fs.rmSync(labDir(m[1]), { recursive: true, force: true });
      }
      const out = await mod[m[2]](labCtx(m[1]), body.input || {});
      return sendJson(res, 200, { ok: true, run: RUN, result: out ?? null });
    } catch (e) {
      return sendJson(res, 200, { ok: false, run: RUN, error: e.message, stderr: e.result?.stderr });
    }
  }
  return sendJson(res, 404, { error: 'route nahi mila' });
}

const server = http.createServer((req, res) => {
  const url = req.url || '/';
  // DNS rebinding se bachav: har request (static bhi) sirf apne Host naam par
  if (!OK_HOSTS.includes(req.headers.host)) { res.writeHead(403, SAFE_HEADERS); return res.end('forbidden'); }
  if (url.startsWith('/asli/api/')) {
    if (!apiAllowed(req)) return sendJson(res, 403, { error: 'forbidden' });
    const route = url.slice('/asli/api/'.length).split('?')[0];
    return api(req, res, route).catch(e => sendJson(res, 500, { error: e.message }));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  serveStatic(req, res);
});

async function main() {
  fs.mkdirSync(EMU_HOME, { recursive: true });
  if (!fs.existsSync(AWS_BIN)) { console.error('[asli] aws CLI nahi mila: ' + AWS_BIN + ' — asli/start.sh chalao.'); process.exit(1); }
  for (const r of Object.keys(REGIONS)) {
    if (await health(REGIONS[r])) { console.error(`[asli] port ${REGIONS[r]} par pehle se kuch chal raha hai. Use band karo.`); process.exit(1); }
  }
  {
    const r = REGION;
    await startEmu(r);
    console.log(`[asli] ✅ AWS Emulator (${r}) chalu — https://127.0.0.1:${REGIONS[r]}  (DR region ${DR_REGION} sirf Region drill mein)`);
  }
  server.listen(BRIDGE_PORT, '127.0.0.1', () => {
    console.log(`[asli] ✅ Bridge chalu. Browser mein kholo: http://127.0.0.1:${BRIDGE_PORT}/#asli`);
    console.log('[asli] Band karne ke liye Ctrl+C dabao (emulator bhi band hoga, saara data mit jaayega).');
  });
}

async function shutdown() {
  server.close();
  await Promise.all(Object.keys(emus).map(stopEmu));
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (require.main === module) main().catch(e => { console.error('[asli] ' + e.message); shutdown(); });
module.exports = { tokenize, checkArgs };

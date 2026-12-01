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
const HERE = __dirname;
const BRIDGE_PORT = Number(process.env.ASLI_PORT || 8791);
const REGION = process.env.ASLI_REGION || 'ap-south-1';
// Region drill ke liye do emulators: har "region" ka apna process aur port.
const REGIONS = { [REGION]: Number(process.env.ASLI_EMU_PORT || 9297) };
if (process.env.ASLI_EMU2_REGION) REGIONS[process.env.ASLI_EMU2_REGION] = Number(process.env.ASLI_EMU2_PORT || 9299);
const EMU_BIN = process.env.ASLI_EMU_BIN || path.join(HERE, '.emulator', 'opt', 'aws-emulator', 'bin', 'aws-emulator');
const AWS_BIN = process.env.ASLI_AWS_BIN || path.join(HERE, '.venv', 'bin', 'aws');
const WORK = path.join(HERE, '.work');
const LABS = path.join(HERE, 'labs');
// Emulator apni credential files $HOME/.aws/emulator/<port>/ mein likhta hai — tumhara asli ~/.aws na chhuye, isliye alag HOME.
const EMU_HOME = path.join(WORK, 'home');
const MAX_OUT = 200 * 1024;

/* ---------------- emulator processes ---------------- */
const emus = {};   // region -> { proc, port, up }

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
    if (await health(port)) { emus[region].up = true; return; }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Emulator 15 second mein healthy nahi hua.');
}

function stopEmu(region) {
  const e = emus[region];
  if (!e) return Promise.resolve();
  return new Promise(resolve => {
    if (e.proc.exitCode !== null) return resolve();
    e.proc.killedByBridge = true;
    e.proc.once('exit', () => resolve());
    e.proc.kill('SIGTERM');
    setTimeout(() => { try { e.proc.kill('SIGKILL'); } catch {} }, 4000);
  });
}

/* Region down drill: ek region ka emulator band (state bhi chali jaati hai — asli outage jaisa). */
async function resetAll() {
  for (const r of Object.keys(REGIONS)) { await stopEmu(r); await startEmu(r); }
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

const BLOCKED = ['--endpoint-url', '--profile', '--ca-bundle', '--no-verify-ssl'];
function checkArgs(argv) {
  if (argv[0] !== 'aws') throw new Error("Yahan sirf 'aws ...' commands chalte hain.");
  if (argv[1] === 'configure') throw new Error('aws configure ki zaroorat nahi — bridge emulator ke credentials khud deta hai.');
  for (const a of argv) {
    const flag = a.split('=')[0];
    if (BLOCKED.includes(flag)) throw new Error(`${flag} bridge khud set karta hai; yeh flag hatao.`);
    const file = a.match(/^fileb?:\/\/(.*)$/);
    const p = file ? file[1] : a;
    if ((file || argv[1] === 's3') && (p.startsWith('/') || p.startsWith('~') || p.split(/[\\/]/).includes('..')))
      throw new Error('Local file sirf lab folder ke andar ka naam ho sakta hai (jaise file://policy.json).');
  }
}

function regionOf(argv) {
  const i = argv.indexOf('--region');
  const r = i > 0 ? argv[i + 1] : (argv.find(a => a.startsWith('--region=')) || '').slice(9) || REGION;
  if (!REGIONS[r]) throw new Error(`Is lab mein region ${r} nahi hai. Regions: ${Object.keys(REGIONS).join(', ')}`);
  return r;
}

function cliEnv(region) {
  const port = REGIONS[region], dir = credDir(port);
  const env = {};
  for (const k of ['PATH', 'LANG', 'LC_ALL', 'TZ']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    HOME: EMU_HOME,
    AWS_ENDPOINT_URL: `https://127.0.0.1:${port}`,
    AWS_SHARED_CREDENTIALS_FILE: path.join(dir, 'emulator_credentials'),
    AWS_CONFIG_FILE: path.join(dir, 'config'),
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
  return dir;
}

/* argv chalao. Labs ke setup/check scripts bhi isi ko use karte hain. */
function aws(argv, { lab, timeout = 60000 } = {}) {
  return new Promise(resolve => {
    let region;
    try { checkArgs(argv); region = regionOf(argv); }
    catch (e) { return resolve({ code: 2, stdout: '', stderr: e.message }); }
    if (!emus[region]?.up) return resolve({ code: 3, stdout: '', stderr: `Region ${region} ka emulator chal nahi raha (down).` +
      ' Could not connect to the endpoint URL.' });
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
      if (!/^[\w.-]+$/.test(name)) throw new Error('bad file name');
      fs.writeFileSync(path.join(ctx.dir, name), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
    },
    stopRegion: stopEmu, startRegion: startEmu,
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

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function serveStatic(req, res) {
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  // dotfiles (.emulator, .venv, .work, .git) aur node_modules kabhi serve nahi
  if (parts.some(p => p.startsWith('.') || p === 'node_modules')) { res.writeHead(404); return res.end('not found'); }
  const file = path.join(ROOT, ...parts);
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(404); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}

function apiAllowed(req) {
  const okHosts = [`127.0.0.1:${BRIDGE_PORT}`, `localhost:${BRIDGE_PORT}`];
  if (!okHosts.includes(req.headers.host)) return false;               // DNS rebinding se bachav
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

async function cliVersion() {
  return new Promise(r => execFile(AWS_BIN, ['--version'], { timeout: 10000 }, (e, o, s) => r(e ? null : (o || s).trim())));
}

async function api(req, res, route) {
  if (route === 'status' && req.method === 'GET') {
    const regions = {};
    for (const [r, port] of Object.entries(REGIONS)) regions[r] = { port, up: !!emus[r]?.up && await health(port) };
    return sendJson(res, 200, { bridge: 1, region: REGION, regions, cli: await cliVersion(),
      labs: fs.existsSync(LABS) ? fs.readdirSync(LABS).filter(f => f.endsWith('.cjs')).map(f => f.slice(0, -4)) : [] });
  }
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST chahiye' });
  const body = await readBody(req);
  if (route === 'run') {
    if (typeof body.cmd !== 'string' || body.cmd.length > 8000) return sendJson(res, 400, { error: 'cmd chahiye' });
    let argv;
    try { argv = tokenize(body.cmd.trim()); } catch (e) { return sendJson(res, 200, { code: 2, stdout: '', stderr: e.message }); }
    if (!argv.length) return sendJson(res, 200, { code: 0, stdout: '', stderr: '' });
    return sendJson(res, 200, await serial(() => aws(argv, { lab: body.lab })));
  }
  if (route === 'reset') {
    await serial(async () => {
      await resetAll();
      const dir = labDir(body.lab); fs.rmSync(dir, { recursive: true, force: true }); labDir(body.lab);
    });
    return sendJson(res, 200, { ok: true });
  }
  const m = route.match(/^lab\/([a-z0-9-]{1,40})\/([a-zA-Z]{1,30})$/);
  if (m) {
    const mod = loadLab(m[1]);
    if (!mod || !Object.hasOwn(mod, m[2]) || typeof mod[m[2]] !== 'function') return sendJson(res, 404, { error: 'lab action nahi mila' });
    try {
      const out = await serial(() => mod[m[2]](labCtx(m[1]), body.input || {}));
      return sendJson(res, 200, { ok: true, result: out ?? null });
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: e.message, stderr: e.result?.stderr });
    }
  }
  return sendJson(res, 404, { error: 'route nahi mila' });
}

const server = http.createServer((req, res) => {
  const url = req.url || '/';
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
    await startEmu(r);
    console.log(`[asli] ✅ AWS Emulator (${r}) chalu — https://127.0.0.1:${REGIONS[r]}`);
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

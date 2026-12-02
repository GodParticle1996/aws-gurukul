/* 🧪 Asli AWS — asli AWS Emulator par labs (asli/bridge.js ke through).
 * Lab data: AG.asliLabs (data-asli-labs.js). Server side setup/check: asli/labs/<id>.cjs.
 * Step kinds: setup · predict · task · quiz · code · traffic (har ek ka shape data file ke header mein). */
AG.asli = (() => {
  const API = '/asli/api/';
  // Code editor: lines na tootein (Python indent), Tab = 4 spaces
  function codeArea(value) {
    const ta = document.createElement('textarea');
    ta.className = 'asli-editor'; ta.spellcheck = false; ta.wrap = 'off'; ta.value = value;
    ta.addEventListener('keydown', e => {
      if (e.key !== 'Tab' || e.shiftKey) return;
      e.preventDefault();
      const a = ta.selectionStart;
      ta.value = ta.value.slice(0, a) + '    ' + ta.value.slice(ta.selectionEnd);
      ta.selectionStart = ta.selectionEnd = a + 4;
      ta.dispatchEvent(new Event('input'));
    });
    return ta;
  }
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  async function call(route, body) {
    const res = await fetch(API + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Asli': '1', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error((await res.json()).error || 'bridge ' + res.status);
    return res.json();
  }
  async function status() {
    if (!window.ASLI_BRIDGE) return null;   // bridge index.html mein yeh nishaan daalta hai
    try { return await call('status'); } catch { return null; }
  }

  function progress(id) {
    AG.state.asli = AG.state.asli || {};
    return AG.state.asli[id] || (AG.state.asli[id] = { step: 0, done: false });
  }

  /* ---------- setup card (jab bridge nahi mila) ---------- */
  function setupCard() {
    const box = el('section', 'asli-setup');
    box.append(el('h3', '', 'Asli AWS abhi band hai'),
      el('p', '', 'Yeh labs asli AWS Emulator par chalte hain. Emulator tumhare laptop par chalta hai. AWS account ya bill nahi lagta.'),
      el('p', '', 'Repo ke root folder se yeh command chalao (pehli baar ~240 MB download, 2–3 minute):'));
    const pre = el('pre', 'dk-cmd', './asli/start.sh');
    box.append(pre, el('p', '', 'Phir browser mein yeh kholo:'));
    const a = el('a', '', 'http://127.0.0.1:8791/#asli'); a.href = 'http://127.0.0.1:8791/#asli';
    box.append(a, el('p', 'muted', 'Sirf Linux ya WSL par. Ctrl+C se band karo — band karte hi emulator ka saara data mit jaata hai.'));
    return box;
  }

  /* ---------- hub ---------- */
  let navToken = 0;   // purana (slow) await nayi screen ko overwrite na kare
  async function show() {
    const token = ++navToken;
    AG.session = null; AG.nav.set('asli');
    appEl.innerHTML = '';
    const p = el('section', 'panel asli-hub');
    const home = el('button', 'btn small ghost', '← Home'); home.onclick = () => showHome();
    p.append(home, el('h2', '', '🧪 Asli AWS'),
      el('p', '', 'Local AWS Emulator par pehle andaaza lagao, phir command chala kar jawab dekho.'));
    const pill = el('p', 'asli-pill', 'Emulator dhoondh rahe hain…');
    p.appendChild(pill);
    appEl.appendChild(p); window.scrollTo(0, 0);
    const st = await status();
    if (token !== navToken) return;
    if (!st) { pill.textContent = '🔴 Emulator nahi mila'; p.appendChild(setupCard()); }
    else {
      const regions = Object.entries(st.regions).filter(([r, v]) => r !== st.dr || v.up).map(([r, v]) => (v.up ? '🟢 ' : '🔴 ') + r).join(' · ');
      pill.textContent = 'Emulator chalu: ' + regions;
    }
    const list = el('div', 'asli-list');
    for (const lab of AG.asliLabs) {
      const pr = progress(lab.id);
      const card = el('button', 'feat-card asli-card' + (pr.done ? ' done' : ''));
      const icon = el('span', 'strip-icon', lab.icon);
      const body = el('span');
      body.append(el('b', '', lab.title + (pr.done ? ' ✅' : '')),
        el('span', 'strip-sub', lab.kindLabel + ' · ' + lab.minutes + ' min · ' + lab.pitch));
      card.append(icon, body);
      card.disabled = !st;
      card.onclick = () => open(lab.id);
      list.appendChild(card);
    }
    p.appendChild(list);
  }

  /* ---------- lab page ---------- */
  async function open(id) {
    const lab = AG.asliLabs.find(l => l.id === id);
    if (!lab) return show();
    const token = ++navToken;
    const st = await status();
    if (token !== navToken) return;
    if (!st) return show();
    AG.session = null; AG.nav.set('asli/' + id);
    appEl.innerHTML = '';
    const pr = progress(id);
    // Reload: wahi emulator run hai (account wahi) toh wahin se chalo, warna shuru se.
    let resumeNote = '';
    if (pr.step >= lab.steps.length) pr.step = 0;
    if (pr.ready && pr.run === st.run) pr.step++;
    delete pr.ready;
    if (pr.step > 0 && pr.run !== st.run) { pr.step = 0; resumeNote = 'Emulator naya hai (purana account mit gaya), isliye lab shuru se.'; }
    if (pr.step === 0) { delete pr.vars; delete pr.run; }
    AG.saveState();
    let currentRun = st.run;
    const labCall = (route, body) => call(route, { ...body, run: currentRun });
    const vars = Object.assign({}, pr.vars || {});
    const page = el('section', 'panel asli-lab');
    const back = el('button', 'btn small ghost', '← Asli AWS'); back.onclick = () => show();
    const restart = el('button', 'btn small ghost', '↺ Lab shuru se');
    restart.onclick = () => { delete pr.ready; pr.step = 0; delete pr.vars; delete pr.run; AG.saveState(); open(id); };
    const top = el('div', 'btnrow'); top.append(back, restart);
    page.append(top, el('h2', '', lab.icon + ' ' + lab.title), el('p', 'asli-story', lab.story));
    const dots = el('div', 'asli-dots');
    const stepBox = el('div', 'asli-step');
    const varBox = el('div', 'asli-vars');
    page.append(dots, stepBox, varBox);

    /* terminal */
    const term = el('div', 'terminal');
    const bar = el('div', 'term-bar');
    bar.append(el('span', 'dot'), el('span', 'dot'), el('span', 'dot'), el('span', '', 'asli aws · ' + st.region));
    const out = el('div', 'term-out');
    out.setAttribute('aria-live', 'polite');
    const inRow = el('div', 'term-in');
    const input = el('input');
    input.setAttribute('aria-label', 'aws command'); input.placeholder = 'aws sqs list-queues';
    input.autocomplete = 'off'; input.spellcheck = false;
    inRow.append(el('span', 'ps1', '$'), input);
    term.append(bar, out, inRow);
    page.appendChild(term);
    appEl.appendChild(page); window.scrollTo(0, 0);

    const print = (cls, text) => { out.appendChild(el('div', cls, text)); out.scrollTop = out.scrollHeight; };
    const history = []; let hIdx = 0; let running = false;
    const listeners = [];   // predict steps sunte hain ki kaunsa command chala

    function showVars() {
      varBox.innerHTML = '';
      const names = Object.keys(vars);
      if (!names.length) return;
      varBox.appendChild(el('span', 'muted', 'Variables (command mein $NAAM likho): '));
      for (const n of names) {
        const chip = el('button', 'asli-chip', '$' + n);
        chip.title = vars[n];
        chip.onclick = () => { input.value += (input.value && !input.value.endsWith(' ') ? ' ' : '') + '$' + n; input.focus(); };
        varBox.appendChild(chip);
      }
    }
    const expand = cmd => cmd.replace(/\$([A-Z][A-Z0-9_]*)/g, (m, n) => (n in vars ? vars[n] : m));

    async function run(raw) {
      const cmd = raw.trim();
      if (!cmd || running) return;
      history.push(cmd); hIdx = history.length;
      print('t-cmd', cmd);
      if (cmd === 'clear') { out.innerHTML = ''; return; }
      if (cmd === 'vars') { Object.entries(vars).forEach(([k, v]) => print('t-sys', '$' + k + ' = ' + v)); return; }
      const fileCmd = cmd.match(/^(edit|cat)\s+(\S+)$/);
      if (cmd === 'ls') {
        const r = await labCall('file', { lab: id, list: true }).catch(e => ({ error: e.message }));
        if (r.error) { print('t-err', r.error); return; }
        print('t-ok', r.files.length ? r.files.join('  ') : '(lab folder khaali hai)'); return;
      }
      if (fileCmd) {
        const r = await labCall('file', { lab: id, name: fileCmd[2] }).catch(e => ({ error: e.message }));
        if (r.error) { print('t-err', r.error); return; }
        if (fileCmd[1] === 'cat') { print(r.content == null ? 't-err' : 't-ok', r.content == null ? 'File nahi mili: ' + fileCmd[2] : r.content); return; }
        return openEditor(fileCmd[2], r.content || '');
      }
      if (cmd === 'help') {
        print('t-sys', "Lab ke SQS, SNS, DynamoDB, IAM, Lambda, EventBridge, Step Functions, CloudWatch aur KMS commands yahan chalte hain. Shell nahi hai: | ; > kaam nahi karte — '--query' aur '--output text' use karo.");
        print('t-sys', "'ls' · 'cat file.json' · 'edit file.json' = lab folder ki files. Command mein file://file.json likho.");
        print('t-sys', "'vars' = lab ke variables · 'clear' = screen saaf · upar/neeche tir = purane commands.");
        return;
      }
      const unknown = (expand(cmd).match(/\$[A-Z][A-Z0-9_]*/g) || []);
      if (unknown.length) {
        print('t-err', 'Variable ' + unknown.join(', ') + ' abhi bana nahi. ' + (Object.keys(vars).length ?
          "Yeh variables hain: " + Object.keys(vars).map(v => '$' + v).join(' ') : 'Pehle upar wala setup step poora karo.'));
        return;
      }
      running = true; input.disabled = true;
      const wait = el('div', 't-sys', '… chal raha hai'); out.appendChild(wait);
      let r;
      try { r = await labCall('run', { cmd: expand(cmd), lab: id }); }
      catch (e) { r = { code: 1, stdout: '', stderr: e.message }; }
      wait.remove();
      if (r.stdout) print('t-ok', r.stdout.replace(/\n$/, ''));
      if (r.stderr) print('t-err', r.stderr.trim());
      if (!r.stdout && !r.stderr && r.code === 0) print('t-sys', '(koi output nahi — command safal)');
      running = false; input.disabled = false; input.focus();
      listeners.slice().forEach(fn => fn(r));
    }
    function openEditor(name, content) {
      page.querySelector('.asli-file')?.remove();
      const box = el('div', 'asli-file');
      const ta = codeArea(content);
      ta.rows = Math.min(22, Math.max(6, content.split('\n').length + 2));
      ta.setAttribute('aria-label', name);
      const save = el('button', 'btn', 'Save ' + name), cancel = el('button', 'btn ghost', 'Band karo');
      save.onclick = async () => {
        const r = await labCall('file', { lab: id, name, content: ta.value }).catch(e => ({ error: e.message }));
        print(r.error ? 't-err' : 't-sys', r.error || name + ' save ho gaya (' + ta.value.length + ' akshar).');
        if (!r.error) { box.remove(); input.focus(); }
      };
      cancel.onclick = () => { box.remove(); input.focus(); };
      const row = el('div', 'btnrow'); row.append(save, cancel);
      box.append(el('b', '', '📝 ' + name), ta, row);
      term.after(box); ta.focus();
    }
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { const v = input.value; input.value = ''; run(v); }
      else if (e.key === 'ArrowUp' && hIdx > 0) { input.value = history[--hIdx]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { hIdx = Math.min(history.length, hIdx + 1); input.value = history[hIdx] || ''; e.preventDefault(); }
    });
    print('t-sys', "AWS CLI local emulator par chalta hai. Lab ke commands ke liye hints dekho. Terminal ki madad ke liye 'help' likho.");

    /* steps */
    function drawDots() {
      dots.innerHTML = '';
      lab.steps.forEach((s, i) => dots.appendChild(el('span', 'asli-dot' + (i < pr.step ? ' done' : i === pr.step ? ' now' : ''))));
    }
    function next() {
      listeners.length = 0;
      delete pr.ready; pr.step++; AG.saveState();
      draw();
    }
    function checkList(box, res) {
      const ul = el('ul', 'term-tasks');
      (res.checks || []).forEach(c => {
        const li = el('li', c.ok ? 'done' : '', c.name + (c.detail ? ' — ' + c.detail : ''));
        ul.appendChild(li);
      });
      box.appendChild(ul);
      if (res.rows) {
        const t = el('table', 'asli-score');
        res.rows.forEach(r => { const tr = el('tr', r.ok === false ? 'bad' : r.ok ? 'good' : ''); tr.append(el('td', '', r.label), el('td', '', String(r.value))); t.appendChild(tr); });
        box.appendChild(t);
      }
      if (res.verdict) box.appendChild(el('p', res.ok ? 'asli-ok' : 'asli-bad', res.verdict));
    }
    async function action(name, input, box, btn, fresh) {
      btn.disabled = true; const old = btn.textContent; btn.textContent = 'Ruko…';
      let res;
      try {
        const r = await labCall('lab/' + id + '/' + name, { input, fresh: !!fresh });
        if (token !== navToken) return { ok: false };
        if (r.run) { currentRun = pr.run = r.run; AG.saveState(); }
        if (fresh && r.ok) print('t-sys', '— emulator saaf kiya (naya account) —');
        res = r.ok ? (r.result || {}) : { ok: false, verdict: 'Lab script error: ' + r.error };
      } catch (e) { res = { ok: false, verdict: e.message }; }
      btn.disabled = false; btn.textContent = old;
      (res.log || []).forEach(line => print('t-sys', line));
      if (res.vars) { Object.assign(vars, res.vars); pr.vars = Object.assign({}, vars); AG.saveState(); showVars(); }
      return res;
    }
    function optionsBox(step, onPick) {
      const box = el('div', 'asli-opts');
      step.options.forEach((o, i) => {
        const b = el('button', 'btn ghost asli-opt', o);
        b.onclick = () => { box.querySelectorAll('button').forEach(x => { x.disabled = true; }); b.classList.add('picked'); onPick(i, box); };
        box.appendChild(b);
      });
      return box;
    }
    // expect condition: 'ok' · 'empty' (koi Messages/Items nahi) · 'has:<text>' · 'hasnt:<text>' · 'err:<text>'
    // Bridge jaisa: quotes hatao, unke andar ki space ek hi word mein rakho.
    function splitWords(line) {
      const out = []; let cur = '', quote = null, has = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote) {
          if (c === quote) quote = null;
          else if (c === '\\' && quote === '"' && (line[i + 1] === '"' || line[i + 1] === '\\')) cur += line[++i];
          else cur += c;
          continue;
        }
        if (c === "'" || c === '"') { quote = c; has = true; continue; }
        if (c === '\\' && i + 1 < line.length) { cur += line[++i]; has = true; continue; }
        if (/\s/.test(c)) { if (has) { out.push(cur); cur = ''; has = false; } continue; }
        cur += c; has = true;
      }
      if (has) out.push(cur);
      return out;
    }
    // These prediction commands have single-value options and, for invoke, one output file.
    function predictionArgs(words) {
      const opts = {}, pos = [];
      for (let i = 3; i < words.length; i++) {
        const word = words[i];
        if (!word.startsWith('--')) { pos.push(word); continue; }
        const eq = word.indexOf('=');
        const key = eq < 0 ? word : word.slice(0, eq);
        opts[key] = eq < 0 ? words[++i] : word.slice(eq + 1);
      }
      if (opts['--region'] === st.region) delete opts['--region'];
      if (opts['--output'] === 'json') delete opts['--output'];
      return JSON.stringify([words.slice(0, 3), pos, Object.entries(opts).sort()]);
    }
    function meets(conds, r) {
      let data;
      try { data = JSON.parse(r.stdout || '{}'); } catch { /* text is not a JSON observation */ }
      return conds.every(c => {
        if (c.startsWith('err:')) return r.code !== 0 && r.stderr.includes(c.slice(4));
        if (r.code !== 0) return false;
        if (c === 'ok') return true;
        if (c === 'empty') return data && !Array.isArray(data) && typeof data === 'object' &&
          (Object.keys(data).length === 0 || (Array.isArray(data.Messages) && !data.Messages.length));
        if (c.startsWith('count:')) return data?.Count === Number(c.slice(6));
        if (c === 'functionError') return !!data?.FunctionError;
        if (c.startsWith('has:')) return r.stdout.includes(c.slice(4));
        if (c.startsWith('hasnt:')) return !r.stdout.includes(c.slice(6));
        return false;
      });
    }
    function reveal(step, picked, box) {
      const right = picked === step.answer;
      box.children[step.answer].classList.add('right');
      if (!right) box.children[picked].classList.add('wrong');
      const why = el('div', 'asli-why');
      why.append(el('b', '', right ? '✅ Andaaza sahi! ' : '❌ Andaaza galat — aur yahi yaad rahega. '), el('span', '', step.why));
      return why;
    }
    function nextBtn(box) {
      pr.ready = true; AG.saveState();
      const b = el('button', 'btn', pr.step + 1 < lab.steps.length ? 'Agla step →' : 'Lab poora karo 🎉');
      b.onclick = next; box.appendChild(b); b.focus();
    }

    function draw() {
      drawDots();
      stepBox.innerHTML = '';
      if (pr.step >= lab.steps.length) return finish();
      const step = lab.steps[pr.step];
      const box = el('div', 'asli-card-step');
      box.append(el('div', 'asli-kind', step.kind === 'predict' ? '🔮 Pehle socho' : step.kind === 'quiz' ? '🧠 Yaad karo' :
        step.kind === 'setup' ? '🧰 Taiyaari' : step.kind === 'code' ? '💻 Code' : step.kind === 'traffic' ? '🚦 Load test' : '🛠️ Karo'));
      box.appendChild(el('p', 'asli-q', step.text));
      stepBox.appendChild(box);

      if (step.kind === 'setup') {
        const b = el('button', 'btn', step.button || 'Lab account taiyaar karo');
        b.onclick = async () => {
          const fresh = step.reset !== false;
          const res = await action(step.action || 'setup', {}, box, b, fresh);
          if (res.ok === false) { checkList(box, res); return; }
          b.remove();
          if (res.note) box.appendChild(el('p', 'asli-why', res.note));
          nextBtn(box);
        };
        box.appendChild(b);
      } else if (step.kind === 'predict' || step.kind === 'quiz') {
        box.appendChild(optionsBox(step, (picked, opts) => {
          if (step.kind === 'quiz' || !step.run) { box.appendChild(reveal(step, picked, opts)); return nextBtn(box); }
          const expected = predictionArgs(splitWords(expand(step.run.cmd)));
          const expectedOp = JSON.stringify(JSON.parse(expected)[0]);
          let nearMissShown = false;
          let published = false;
          const want = step.run.expect || [{ want: ['ok'] }];
          let at = 0;
          const doIt = el('div', 'asli-run');
          doIt.append(el('span', '', (step.run.say || 'Ab chalao aur output dekho:') + ' '), el('code', '', step.run.cmd));
          const paste = el('button', 'btn small ghost', 'Terminal mein daalo');
          paste.onclick = () => { input.value = step.run.cmd; input.focus(); };
          doIt.appendChild(paste);
          box.appendChild(doIt);
          listeners.push(r => {
            const words = r.argv || [];
            if (step.run.publish && words[1] === 'sns' && words[2] === 'publish' && r.code === 0) {
              const value = flag => words.includes(flag) ? words[words.indexOf(flag) + 1] : words.find(w => w.startsWith(flag + '='))?.slice(flag.length + 1);
              try {
                published = value('--topic-arn') === vars.TOPIC && JSON.parse(value('--message')).type === 'OrderPlaced' && !!JSON.parse(r.stdout).MessageId;
              } catch { published = false; }
              if (!published) print('t-hint', '💡 Publish hua, par is step ka message nahi. --topic-arn $TOPIC do, aur JSON ko single quotes mein likho: ' +
                "--message '{\"type\":\"OrderPlaced\",\"orderId\":\"2001\"}'");
              return;
            }
            if (at >= want.length) return;
            if (predictionArgs(words) !== expected) {
              // Same operation, different options: tell the learner why nothing happened.
              if (!nearMissShown && JSON.stringify(words.slice(0, 3)) === expectedOp) {
                nearMissShown = true;
                print('t-hint', '💡 Is step ke liye upar wala command waise hi chalao ("Terminal mein daalo" dabao) — alag options ke bina.');
              }
              return;
            }
            if (step.run.publish && !published) { print('t-hint', 'Pehle isi topic par OrderPlaced publish karo.'); return; }
            if (!meets(want[at].want, r)) {
              if (r.code === 0 && want[at].miss) print('t-hint', '💡 ' + want[at].miss);
              return;
            }
            if (want[at].ok) print('t-hint', '✓ ' + want[at].ok);
            if (++at < want.length) return;
            box.appendChild(reveal(step, picked, opts));
            nextBtn(box);
          });
        }));
      } else {
        // task · code · traffic — sabka ek server action hai jo checks/rows/verdict lautata hai
        let editor = null;
        if (step.kind === 'code') {
          editor = codeArea('');
          editor.rows = Math.min(24, (step.starter || '').split('\n').length + 2);
          editor.value = pr.code?.[pr.step] ?? step.starter ?? '';
          editor.oninput = () => { pr.code = pr.code || {}; pr.code[pr.step] = editor.value; AG.saveState(); };
          box.appendChild(editor);
        }
        const hints = step.hints || [];
        let shown = 0;
        const hintBox = el('div', 'asli-hints');
        const result = el('div', 'asli-result');
        const row = el('div', 'btnrow');
        const b = el('button', 'btn', step.button || (step.kind === 'code' ? 'Deploy + test' : step.kind === 'traffic' ? 'Traffic bhejo' : 'Check karo'));
        let picked = -1, opts = null;
        b.onclick = async () => {
          if (step.options && picked < 0) return;
          result.innerHTML = '';
          if (step.kind === 'traffic') result.appendChild(el('p', 'muted', '🚦 Traffic chal raha hai — 1–2 minute lag sakte hain…'));
          const res = await action(step.action, editor ? { code: editor.value } : {}, box, b);
          result.innerHTML = '';
          checkList(result, res);
          if (res.ok) {
            b.remove(); hb.remove();
            if (opts) box.appendChild(reveal(step, picked, opts));
            nextBtn(box);
          }
        };
        const hb = el('button', 'btn ghost', 'Hint');
        hb.onclick = () => { if (shown < hints.length) hintBox.appendChild(el('p', 't-hint', '💡 ' + hints[shown++])); if (shown >= hints.length) hb.disabled = true; };
        if (!hints.length) hb.disabled = true;
        row.append(b, hb);
        if (step.options) {   // pehle andaaza, phir button
          row.style.display = 'none'; b.disabled = true;
          opts = optionsBox(step, i => { picked = i; row.style.display = ''; b.disabled = false; b.focus(); });
          box.appendChild(opts);
        }
        box.append(hintBox, row, result);
      }
    }
    function finish() {
      const box = el('div', 'stage-summary pop');
      const first = !pr.done;
      pr.done = true; AG.saveState();
      const xp = first ? AG.addXP(lab.xp || 60) : 0;
      box.append(el('div', 'sum-emoji', '🎉'), el('div', 'sum-title', 'Lab poora!' + (xp ? ' +' + xp + ' XP' : '')),
        el('p', '', lab.takeaway));
      const again = el('button', 'btn ghost', 'Dobara karo');
      again.onclick = () => { pr.step = 0; AG.saveState(); open(id); };
      const hub = el('button', 'btn', 'Agla lab');
      hub.onclick = () => show();
      const row = el('div', 'btnrow'); row.append(again, hub);
      box.appendChild(row);
      stepBox.appendChild(box);
    }
    if (resumeNote) print('t-sys', resumeNote);
    else if (pr.step > 0) print('t-sys', 'Wahin se shuru jahan chhoda tha (step ' + (pr.step + 1) + ').');
    showVars();
    draw();
  }

  function valid(saved) {
    const rec = v => v && typeof v === 'object' && !Array.isArray(v);
    return rec(saved) && Object.keys(saved).length <= 64 && Object.values(saved).every(v =>
      rec(v) && Object.keys(v).every(k => ['step', 'done', 'code', 'run', 'vars', 'ready'].includes(k)) &&
      (v.ready === undefined || typeof v.ready === 'boolean') &&
      (v.run === undefined || (typeof v.run === 'string' && v.run.length <= 20)) &&
      (v.vars === undefined || (rec(v.vars) && Object.keys(v.vars).length <= 24 && Object.values(v.vars).every(x => typeof x === 'string' && x.length <= 600))) &&
      Number.isInteger(v.step) && v.step >= 0 && v.step <= 64 && typeof v.done === 'boolean' &&
      (v.code === undefined || (rec(v.code) && Object.values(v.code).every(c => typeof c === 'string' && c.length <= 20000))));
  }
  return { show, open, valid, status };
})();

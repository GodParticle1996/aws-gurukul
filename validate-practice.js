#!/usr/bin/env node
/* Exercise the learner controls with the same simulated DOM as validate.js. */
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const DIR = __dirname;
const runner = fs.readFileSync(path.join(DIR, 'validate.js'), 'utf8');
const head = runner.slice(runner.indexOf('const ENGINE'), runner.indexOf('/* ================= 1. SYNTAX'));
const { mkSandbox, mkNode } = new Function('fs', 'path', 'vm', 'DIR', head + '\nreturn { mkSandbox, mkNode };')(fs, path, vm, DIR);
const sb = mkSandbox(true);
const { AG, appEl } = vm.runInContext('({AG, appEl})', sb);
const levels = AG.tracks.flatMap(t => AG.levelsOf(t));
let missions = 0, frames = 0, guided = 0;

for (const level of levels) {
  const stages = [...level.stages, ...level.interview.questions.map(q => q.terminal)].filter(s => s && s.account);
  for (const stage of stages) {
    let won = 0;
    const arena = mkNode('div');
    AG.renderers.terminal(stage, arena, result => { won++; assert.equal(result.firstTry, 0); });
    const term = arena.querySelector('.terminal');
    const prompt = term.querySelector('input');
    const hint = arena.querySelector('.term-btns').children[0];
    const output = term.querySelector('.term-out');
    assert.equal(arena.querySelectorAll('.now').length, 1, level.id);
    for (const _ of stage.hints) hint.click();
    for (let tries = 0; tries < 55 && !won; tries++) {
      hint.click();
      const suggested = prompt.value;
      assert.ok(suggested, level.id + ' needs a command: ' + output._kids.slice(-5).map(n => n.textContent).join('\n'));
      assert.equal(won, 0, 'revealing a command must not run it');
      prompt.fire('keydown', { key: 'Enter' });
      guided++;
    }
    assert.equal(won, 1, level.id + ': ' + output._kids.slice(-7).map(n => n.textContent).join('\n'));
    assert.equal(prompt.disabled, true);
    assert.equal(hint.disabled, true);
    missions++;
  }

  const dry = level.stages.find(s => s.type === 'dryrun');
  assert.ok(dry && dry.nodes.length && dry.steps.length > 1, level.id);
  const scene = AG.scenePlayer(level, null);
  const next = scene.querySelector('.scene-next'), prev = scene.querySelector('.scene-prev');
  const say = scene.querySelector('.scene-say'), canvas = scene.querySelector('.scene-canvas');
  const first = canvas.innerHTML;
  assert.ok(prev.disabled);
  const xp = AG.state.xp;
  const slides = [];
  for (const step of dry.steps) {
    assert.equal(say.innerHTML, step.say);
    assert.match(canvas.innerHTML, /<svg /);
    slides.push(canvas.innerHTML);
    next.click();
    frames++;
  }
  assert.equal(canvas.innerHTML, first, 'scene restart');
  next.click();
  prev.click();
  assert.equal(canvas.innerHTML, first, 'scene rewind');
  assert.equal(AG.state.xp, xp, 'viewing a scene has no score');
  assert.ok(new Set(slides).size > 1, 'diagram changes ' + level.id);
}

// A learner may type the offered command with different spacing. The helper must still move on.
for (const level of levels) {
  for (const stage of [...level.stages, ...level.interview.questions.map(q => q.terminal)].filter(s => s && s.account)) {
    let won = 0;
    const arena = mkNode('div');
    AG.renderers.terminal(stage, arena, () => won++);
    const prompt = arena.querySelector('.terminal').querySelector('input');
    const hint = arena.querySelector('.term-btns').children[0];
    for (const _ of stage.hints) hint.click();
    hint.click();
    prompt.value = '  ' + prompt.value.replace(' ', '   ') + ' ';
    prompt.fire('keydown', { key: 'Enter' });
    for (let tries = 0; tries < 55 && !won; tries++) {
      hint.click();
      prompt.fire('keydown', { key: 'Enter' });
    }
    assert.equal(won, 1, level.id + ' helper stuck after extra spaces');
  }
}
assert.equal(new Set(AG.sochCases.map(c => c.id)).size, 30);
const positions = [0, 0, 0, 0];
let longest = 0;
for (const scenario of AG.sochCases) {
  const source = AG.findLevel(scenario.id).stages.find(s => s.type === 'triage');
  assert.ok(source.commands.some(c => c.clue) && source.questions.length >= 2);
  const qs = [...source.questions.slice(0, 2), scenario];
  const lens = scenario.choices.map(c => c.length);
  const right = lens.splice(scenario.answer, 1)[0];
  assert.ok(right < 1.15 * Math.max(...lens) && right > 0.85 * Math.min(...lens), scenario.id + ' option length');
  if (right > Math.max(...lens)) longest++;
  assert.ok(scenario.explain.length > 80);
  positions[scenario.answer]++;
  const before = AG.state.xp;
  for (const [miss, expectedBest] of [[true, 0], [false, 3], [true, 3]]) {
    AG.showSoch(scenario);
    for (let i = 0; i < qs.length; i++) {
      const buttons = appEl.querySelectorAll('.choice');
      if (miss) buttons.find(b => +b.dataset.i !== qs[i].answer).click();
      buttons.find(b => +b.dataset.i === qs[i].answer).click();
      appEl.querySelector('.soch-next').click();
    }
    assert.equal(AG.state.xp, before + AG.XP_PER_ITEM, 'single reward ' + scenario.id);
    assert.equal(AG.state.soch[scenario.id], expectedBest);
    assert.ok(appEl.querySelector('.soch-result').innerHTML.startsWith(miss ? '0 / 3' : '3 / 3'));
  }
}
assert.equal(Math.max(...positions) - Math.min(...positions), 1);
assert.ok(longest >= 5 && longest <= 9, 'length cues ' + longest);
assert.deepEqual(Object.keys(AG.readProgress({ soch: { rds: 0, edge: 3, broken: 4, bad: -1, old: '2' } }).soch), ['rds','edge']);
AG.state = AG.defaultState();
for (const level of levels) {
  assert.equal(AG.nextLevel().id, level.id);
  AG.state.completed.push(level.id);
}
assert.equal(AG.nextLevel(), null);
console.log('Practice checks passed: ' + missions + ' guided missions, ' + guided + ' commands, ' + frames +
  ' scene frames, ' + AG.sochCases.length + ' cases solved three times. New MCQs: 0 length flags; ' + longest + '/30 longest.');

// The terminal catches tick exceptions and can still finish with a stale pager.
// Surface those exceptions and any thrown by the report-card timer.
sb.console.error = (label, error) => { throw error || new Error(label); };
sb.setTimeout = callback => { callback(); return 0; };

function checkOncallPager(stage, undoHeartbeat = false) {
  const arena = mkNode('div');
  let completions = 0;
  AG.renderers.oncall(stage, arena, () => completions++);
  const { mission, INC } = arena._oncall;
  const pager = arena.querySelector('.oc-pager');
  const terminal = arena.querySelector('.terminal');
  const input = terminal.querySelector('input');
  const output = terminal.querySelector('.term-out');
  const alertsSeen = new Set();
  const firing = i => pager.innerHTML.includes('[FIRING] ' + INC[i].sev + ' ' + INC[i].id + '</b>');
  function enter(command) {
    const before = output.children.length;
    input.value = command;
    input.fire('keydown', { key: 'Enter', preventDefault() {} });
    const error = output.children.slice(before).find(row => row._cls.has('t-err'));
    assert.ok(!error, stage.shift + ' · ' + command + ' · ' + error?.textContent);
    INC.forEach((_, i) => { if (firing(i)) alertsSeen.add(i); });
  }
  assert.ok(firing(0), stage.shift + ' should open on alert 1');
  alertsSeen.add(0);
  let reopened = false;
  for (const command of mission.solution) {
    enter(command);
    if (undoHeartbeat && !reopened && firing(1)) {
      const repair = mission.solution.find(c => c.startsWith('aws cloudwatch put-metric-alarm --alarm-name checkout-heartbeat '));
      // A healthy heartbeat emits 1. Raising the threshold to 2 breaks the repair.
      enter(repair.replace('--threshold 1 ', '--threshold 2 '));
      assert.ok(firing(0), 'Undo during alert 2 should reopen the heartbeat alert');
      assert.ok(!pager.innerHTML.includes('✅ ' + INC[0].id), 'Reopened alert still marked resolved');
      enter(repair);
      assert.ok(firing(0), 'The second repair still needs verification');
      enter('aws cloudwatch describe-alarms --alarm-names checkout-heartbeat');
      assert.ok(firing(1), 'Verifying the second repair should restore alert 2');
      reopened = true;
    }
  }
  assert.equal(reopened, undoHeartbeat);
  assert.deepEqual([...alertsSeen], Array.from(INC.keys()), stage.shift);
  assert.match(pager.innerHTML, /Shift handover/, stage.shift);
  assert.equal(arena.querySelectorAll('.oc-card').length, 1, stage.shift);
  assert.match(arena.querySelector('.oc-card').innerHTML, /khatarnaak commands: <b>0<\/b>/, stage.shift);
  assert.equal(completions, 0);
  arena.querySelector('.oc-next').click();
  assert.equal(completions, 1, stage.shift);
}

const pagerStages = levels.flatMap(l => l.stages).filter(s => s.type === 'oncall');
assert.equal(pagerStages.length, 14);
assert.deepEqual(Array.from(pagerStages, s => s.shift).sort(), Array.from(AG.oncall.ids()).sort());
for (const stage of pagerStages) checkOncallPager(stage);
checkOncallPager(pagerStages.find(s => s.shift === 'blind-alarms'), true);
console.log('On-call pager checks passed: ' + pagerStages.length + ' full shifts, zero risky commands, plus heartbeat undo and repair.');

const decks = levels.flatMap(l => l.stages).filter(s => s.type === 'chaos');
assert.equal(decks.length, 14);
assert.deepEqual(Array.from(decks, s => s.deck).sort(), Array.from(AG.chaos.ids()).sort());
const math = vm.runInContext('Math', sb);
let cards = 0;
for (const stage of decks) {
  const deck = AG.chaos.deck(stage.deck);
  for (const [index, card] of deck.cards.entries()) {
    const arena = mkNode('div'), label = stage.deck + '/' + card.id;
    const scores = [];
    // Start a fresh deck and control only its initial random draw.
    AG.drill.practice().seen['chaos:' + deck.id] = [];
    const random = math.random;
    try {
      math.random = () => (index + 0.5) / deck.cards.length;
      AG.renderers.chaos(stage, arena, score => scores.push(score));
    } finally { math.random = random; }
    assert.equal(arena._chaos.card.id, card.id, label);
    const terminal = arena.querySelector('.terminal'), input = terminal.querySelector('input');
    const output = terminal.querySelector('.term-out');
    for (const cmd of card.solution) {
      assert.equal(arena.querySelectorAll('.cx-opt').length, 0, label + ' finished too early');
      const before = output.children.length;
      input.value = cmd;
      input.fire('keydown', { key: 'Enter', preventDefault() {} });
      const error = output.children.slice(before).find(row => row._cls.has('t-err'));
      assert.ok(!error, label + ' · ' + cmd + ' · ' + error?.textContent);
    }
    const choices = arena.querySelectorAll('.cx-opt');
    assert.equal(choices.length, 3, label);
    choices.find(b => b.dataset.id === card.id).click();
    assert.equal(scores.length, 0, label);
    const next = arena.querySelectorAll('.cx-next');
    assert.equal(next.length, 1, label);
    next[0].click();
    assert.equal(scores.length, 1, label);
    assert.equal(scores[0].firstTry, 2, label);
    assert.equal(scores[0].total, 2, label);
    cards++;
  }
}
console.log('Chaos renderer checks passed: ' + cards + ' cards in ' + decks.length + ' decks, each solved and scored 2/2.');

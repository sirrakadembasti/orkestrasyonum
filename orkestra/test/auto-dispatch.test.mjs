import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readBrain, runAuto, startAuto, updateBrain } from '../src/auto.mjs';
import { executeRun } from '../src/exec.mjs';
import { addTask, readPlan, setTask, updatePlan } from '../src/plan.mjs';
import { createRun } from '../src/runlog.mjs';
import { buildWorkers } from '../src/workers.mjs';
import { CATALOG, fakeResolve } from './helpers.mjs';

process.env.ORKESTRA_HOME = mkdtempSync(join(tmpdir(), 'orkestra-home-'));
const workers = buildWorkers({ catalog: CATALOG });
const FENCE = '```';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', msg); };
const reply = (summary, actions) => `Tamam.\n${FENCE}json\n${JSON.stringify({ summary, actions })}\n${FENCE}\n`;
const REQ = '# Gereksinim\n\nG-1.1: Kullanıcı kayıt olabilir\nG-1.2: Kısa şifre reddedilir\nG-2.1: Not eklenir\n';
const ASK = reply('soru', [{ type: 'ask_user', question: '?' }]);
const dispatch = (o = {}) => ({ type: 'dispatch', task: 't1', worker: 'codex', prompt: 'src/kayit.js dosyasını yaz', ...o });

function fakeBrain(replies) {
  const calls = [];
  const call = async ({ prompt }) => { calls.push(prompt); return { status: 'ok', output: replies[calls.length - 1], runId: `run-${calls.length}` }; };
  return { call, calls };
}

function atExecute() {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-disp-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.gitignore'), '.orkestra/\n');
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), REQ);
  startAuto(dir, { goal: 'Not uygulaması', worker: 'claude', need: 'derin', maxSteps: 40, testCmd: '' });
  updatePlan(dir, (p) => {
    addTask(p, { title: 'Kayıt olma', criteria: ['G-1.1', 'G-1.2'] });
    addTask(p, { title: 'Not ekleme', criteria: ['G-2.1'], depends: ['t1'] });
  });
  updateBrain(dir, (s) => { s.stage = 'execute'; s.approvals = { requirements: {}, design: {}, tasks: {} }; });
  commit(dir, 'spec');
  git(dir, 'switch', '-q', '-c', 'orkestra-hedef/deneme');
  return dir;
}

// Sahte işçi çalıştırıcı: çağrıları kaydeder, hazır sonuç döner.
function fakeRun(result = {}) {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    args.onStart?.({ id: 'claude-run-1' });
    return { result: { status: 'ok', output: 'işi bitirdim', runId: 'claude-run-1', worker: args.worker, ...result } };
  };
  return { run, calls };
}
const OPTS = { workers: ['codex', 'claude', 'kimi'], writable: ['codex', 'claude'] };

async function rejected(actions, expected, setup = () => {}) {
  const dir = atExecute();
  setup(dir);
  const run = fakeRun();
  const brain = fakeBrain([reply('x', actions), reply('x', actions)]);
  const state = await runAuto(dir, { call: brain.call, run: run.run, ...OPTS });
  assert.equal(state.waiting.type, 'error');
  assert.match(state.waiting.message, expected);
  assert.equal(run.calls.length, 0, 'işçi başlatılmaz');
  return dir;
}

test('dispatch doğrulama: görev, hazırlık, işçi, deneme, prompt ve sıra kuralları (D-1)', async () => {
  await rejected([dispatch({ task: 't9' })], /bilinmeyen görev: t9/);
  await rejected([dispatch({ task: 't2' })], /t2.*hazır değil|bağımlılık.*t1/s);
  await rejected([dispatch({ worker: 'yok' })], /bilinmeyen işçi: yok/);
  await rejected([dispatch({ worker: 'kimi' })], /kimi.*yazamaz|yazma/s);
  await rejected([dispatch({ prompt: '  ' })], /prompt/);
  await rejected([dispatch({ continue: 'baska-calisma' })], /continue.*t1'in çalışması değil|continue/s);
  await rejected([dispatch(), { type: 'plan_set', task: 't1', note: 'x' }], /dispatch.*son eylem/s);
  await rejected([dispatch(), dispatch()], /bir dispatch/);
  await rejected([dispatch()], /deneme sınırı/, (dir) => updateBrain(dir, (s) => { s.execute = { workBranch: 'orkestra-hedef/deneme', current: null, attempts: { t1: 3 }, tests: null, userChecks: {} }; }));
});

test('dispatch: işçi çalıştırılır; prompt\'a ölçüt metinleri ve spec yolları eklenir, deneme sayılır, sonuç beyne gösterilir (D-2)', async () => {
  const dir = atExecute();
  const run = fakeRun();
  const brain = fakeBrain([reply('t1\'i ver', [dispatch()]), ASK]);
  const state = await runAuto(dir, { call: brain.call, run: run.run, ...OPTS });
  assert.equal(run.calls.length, 1);
  const c = run.calls[0];
  assert.equal(c.worker, 'codex');
  assert.equal(c.task, 't1');
  assert.ok(c.prompt.includes('src/kayit.js dosyasını yaz'), 'beynin prompt\'u');
  assert.ok(c.prompt.includes('G-1.1: Kullanıcı kayıt olabilir') && c.prompt.includes('G-1.2: Kısa şifre reddedilir'), 'ölçütlerin tam metni');
  assert.ok(!c.prompt.includes('Not eklenir'), 'başka görevin ölçütü yok');
  assert.ok(c.prompt.includes('docs/spec/requirements.md') && /önce.*test/is.test(c.prompt), 'spec yolları ve önce test kuralı');
  assert.equal(state.execute.attempts.t1, 1);
  assert.equal(state.execute.current, null);
  assert.equal(state.execute.lastRun.task, 't1');
  assert.equal(state.execute.lastRun.status, 'ok');
  assert.ok(state.log.some((e) => /dispatch t1 → codex: işi bitirdi/.test(e.summary)), 'başarılı işçi "aktif" değil "işi bitirdi" diye anılır');
  assert.equal(state.execute.lastRun.statusText, 'işi bitirdi');
  assert.equal(state.waiting.type, 'answer', 'dispatch sonrası döngü sürer, beyin yeniden çağrılır');
  assert.equal(brain.calls.length, 2);
  assert.ok(brain.calls[1].includes('Son işçi raporu') && brain.calls[1].includes('işi bitirdim'), 'rapor sonraki prompt\'ta');
});

test('dispatch: işçi başarısız olursa ya da hata fırlatırsa döngü çökmez, sonuç beyne gösterilir (D-2)', async () => {
  const dir = atExecute();
  const failing = fakeRun({ status: 'timeout', output: '' });
  const brain = fakeBrain([reply('ver', [dispatch()]), ASK]);
  await runAuto(dir, { call: brain.call, run: failing.run, ...OPTS });
  assert.ok(/zaman aşımı|timeout/i.test(brain.calls[1]));
  assert.equal(readBrain(dir).execute.attempts.t1, 1);

  const dir2 = atExecute();
  const throwing = async () => { throw new Error('worktree açılamadı'); };
  const brain2 = fakeBrain([reply('ver', [dispatch()]), ASK]);
  const state = await runAuto(dir2, { call: brain2.call, run: throwing, ...OPTS });
  assert.equal(state.execute.current, null);
  assert.ok(brain2.calls[1].includes('worktree açılamadı'));
});

test('dispatch: gerçek çalıştırıcı (worktree + plan): dal oluşur, görev review olur, ana dal temiz kalır (D-3)', async () => {
  const dir = atExecute();
  const run = ({ worker, prompt, task, continueId, onStart }) => executeRun(workers[worker], {
    prompt, dir, write: true, worktree: true, task, continueId, onStart,
    resolve: fakeResolve, env: { ...process.env, FAKE_MODE: 'write', FAKE_FILE: 'kayit.txt', FAKE_CONTENT: 'kayıt' },
  });
  const brain = fakeBrain([reply('ver', [dispatch()]), ASK]);
  const state = await runAuto(dir, { call: brain.call, run, ...OPTS });
  const t1 = readPlan(dir).tasks[0];
  assert.equal(t1.status, 'review');
  assert.match(t1.branch, /^orkestra\/codex-/);
  assert.equal(git(dir, 'show', `${t1.branch}:kayit.txt`), 'kayıt');
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'orkestra-hedef/deneme');
  assert.equal(git(dir, 'status', '--porcelain', '--', '.', ':(exclude).orkestra'), '');
  assert.equal(state.execute.lastRun.branch, t1.branch);
  assert.match(brain.calls[1], /t1 \[review\]/);
});

test('süreç ölünce kurtarma: yarıda kalan dispatch görevi failed yapar ve nedeni söyler (D-4)', async () => {
  const dir = atExecute();
  const log = createRun({ worker: 'codex', dir, access: 'yazma', prompt: 'x' }, { pid: 2147483646 });
  updatePlan(dir, (p) => setTask(p, 't1', { status: 'doing', worker: 'codex', run: log.id }));
  updateBrain(dir, (s) => { s.execute = { workBranch: 'orkestra-hedef/deneme', current: { task: 't1', run: log.id, worker: 'codex', startedAt: new Date().toISOString() }, attempts: { t1: 1 }, tests: null, userChecks: {} }; });
  const brain = fakeBrain([]);
  const state = await runAuto(dir, { call: brain.call, run: fakeRun().run, ...OPTS });
  assert.equal(brain.calls.length, 0);
  assert.equal(state.waiting.type, 'error');
  assert.match(state.waiting.message, /t1.*yarıda kaldı/s);
  assert.equal(state.execute.current, null);
  const t1 = readPlan(dir).tasks[0];
  assert.equal(t1.status, 'failed');
  assert.ok(t1.notes.some((n) => /yarıda kaldı/.test(n)));
});

test('süreç ölünce kurtarma: işçi hâlâ çalışıyorsa dokunulmaz, beklenir (D-4)', async () => {
  const dir = atExecute();
  const log = createRun({ worker: 'codex', dir, access: 'yazma', prompt: 'x' }); // bu süreç canlı
  updatePlan(dir, (p) => setTask(p, 't1', { status: 'doing', worker: 'codex', run: log.id }));
  updateBrain(dir, (s) => { s.execute = { workBranch: 'orkestra-hedef/deneme', current: { task: 't1', run: log.id, worker: 'codex', startedAt: new Date().toISOString() }, attempts: { t1: 1 }, tests: null, userChecks: {} }; });
  const state = await runAuto(dir, { call: fakeBrain([]).call, run: fakeRun().run, ...OPTS });
  assert.match(state.waiting.message, /hâlâ çalışıyor/);
  assert.equal(readPlan(dir).tasks[0].status, 'doing');
  assert.ok(state.execute.current, 'kayıt korunur');
});

test('execute prompt: dispatch eylemi ve yazabilen işçiler anlatılır (D-5)', async () => {
  const dir = atExecute();
  const brain = fakeBrain([ASK]);
  await runAuto(dir, { call: brain.call, run: fakeRun().run, ...OPTS });
  const p = brain.calls[0];
  assert.ok(p.includes('"dispatch"') && p.includes('codex, claude'), 'dispatch şablonu ve yazabilen işçiler');
  assert.ok(!p.includes('kimi'), 'yazamayan işçi önerilmez');
});

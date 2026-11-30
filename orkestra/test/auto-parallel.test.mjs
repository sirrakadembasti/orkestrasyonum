import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { configAuto, readBrain, runAuto, updateBrain } from '../src/auto.mjs';
import { addTask, readPlan, setTask, updatePlan } from '../src/plan.mjs';
import { createRun } from '../src/runlog.mjs';
import { ASK, atReview, fakeBrain, merge, OPTS, reply } from './auto-fixture.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');
const dispatch = (task, worker, o = {}) => ({ type: 'dispatch', task, worker, prompt: `${task} işini yap`, ...o });

// t1 ve t3 hazır (todo, bağımsız); t2, t1'e bağlı. parallel: eşzamanlı dispatch sınırı.
function atTodo(parallel = 2) {
  const dir = atReview();
  updatePlan(dir, (p) => {
    setTask(p, 't1', { status: 'todo', branch: null });
    addTask(p, { title: 'Üçüncü iş', criteria: ['G-1.2'] });
  });
  if (parallel > 1) configAuto(dir, { parallel });
  return dir;
}

// Sahte işçi çalıştırıcı: hepsi başlamadan hiçbiri bitmez. Sıralı çalışsa kilitlenir (zaman aşımıyla yakalanır).
function barrierRun(expected, { failTask = null } = {}) {
  const started = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const run = async ({ worker, task, onStart }) => {
    onStart?.({ id: `${worker}-run` });
    started.push(task);
    if (started.length >= expected) release('birlikte');
    const how = await Promise.race([gate, new Promise((r) => setTimeout(() => r('sıralı'), 1500))]);
    if (task === failTask) throw new Error(`${task} patladı`);
    return { result: { status: 'ok', output: `${task} bitti (${how})`, runId: `${worker}-run`, worker } };
  };
  return { run, started };
}

async function rejected(actions, expected, parallel = 2) {
  const dir = atTodo(parallel);
  const { run } = barrierRun(2);
  const state = await runAuto(dir, { call: fakeBrain([reply('x', actions), reply('x', actions)]).call, run, ...OPTS });
  assert.equal(state.waiting.type, 'error');
  assert.match(state.waiting.message, expected);
  assert.equal(readPlan(dir).tasks[0].status, 'todo', 'hiçbir işçi başlatılmaz');
}

test('auto config --parallel: 1..3 arası tam sayı; CLI ve status (Q-1)', () => {
  const dir = atReview();
  for (const bad of [0, 4, 1.5, 'x']) assert.throws(() => configAuto(dir, { parallel: bad }), /parallel.*1.*3/);
  assert.equal(configAuto(dir, { parallel: 2 }).parallel, 2);
  const cli = (...a) => spawnSync(process.execPath, [BIN, 'auto', ...a, '--dir', dir], { encoding: 'utf8', env: process.env });
  assert.equal(cli('config', '--parallel', '3').status, 0);
  assert.equal(readBrain(dir).parallel, 3);
  assert.match(cli('status').stdout, /eşzamanlı işçi: 3/);
  assert.notEqual(cli('config', '--parallel', '9').status, 0);
});

test('paralel dispatch doğrulama: sınır, farklı CLI, farklı görev, hazırlık, son eylem (Q-2)', async () => {
  await rejected([dispatch('t1', 'codex'), dispatch('t3', 'claude'), dispatch('t2', 'codex')], /en fazla 2 dispatch/);
  await rejected([dispatch('t1', 'codex'), dispatch('t3', 'codex')], /aynı işçi.*codex|farklı.*işçi/s);
  await rejected([dispatch('t1', 'codex'), dispatch('t1', 'claude')], /t1.*iki kez|aynı görev/s);
  await rejected([dispatch('t1', 'codex'), dispatch('t2', 'claude')], /t2.*hazır değil/s);
  await rejected([dispatch('t1', 'codex'), { type: 'plan_set', task: 't3', note: 'x' }], /dispatch.*son eylem/s);
  await rejected([dispatch('t1', 'codex'), merge()], /dispatch.*merge|birlikte/s);
  await rejected([dispatch('t1', 'codex'), dispatch('t3', 'claude')], /en fazla bir dispatch/, 1);
});

test('paralel dispatch: işçiler gerçekten aynı anda çalışır, her görevin sonucu beyne gösterilir (Q-3)', async () => {
  const dir = atTodo();
  const barrier = barrierRun(2);
  const brain = fakeBrain([reply('ikisini ver', [dispatch('t1', 'codex'), dispatch('t3', 'claude')]), ASK]);
  const state = await runAuto(dir, { call: brain.call, run: barrier.run, ...OPTS });
  assert.deepEqual(barrier.started.sort(), ['t1', 't3']);
  assert.equal(state.execute.attempts.t1, 1);
  assert.equal(state.execute.attempts.t3, 1);
  assert.equal(state.execute.current, null);
  assert.equal(state.execute.lastRuns.length, 2);
  assert.ok(state.execute.lastRuns.every((r) => /birlikte/.test(r.report)), 'ikisi de diğeri başlamadan bitmedi');
  assert.match(brain.calls[1], /t1 bitti/);
  assert.match(brain.calls[1], /t3 bitti/);
  assert.equal(state.waiting.type, 'answer');
});

test('paralel dispatch: biri hata verse diğerinin sonucu korunur, döngü çökmez (Q-4)', async () => {
  const dir = atTodo();
  const barrier = barrierRun(2, { failTask: 't3' });
  const brain = fakeBrain([reply('ver', [dispatch('t1', 'codex'), dispatch('t3', 'claude')]), ASK]);
  const state = await runAuto(dir, { call: brain.call, run: barrier.run, ...OPTS });
  const byTask = Object.fromEntries(state.execute.lastRuns.map((r) => [r.task, r]));
  assert.equal(byTask.t1.status, 'ok');
  assert.equal(byTask.t3.status, 'error');
  assert.match(brain.calls[1], /t3 patladı/);
  assert.equal(state.execute.current, null);
});

test('süreç ölünce kurtarma: listedeki her yarım kalan görev failed olur; çalışan işçiye dokunulmaz (Q-5)', async () => {
  const dir = atTodo();
  const dead1 = createRun({ worker: 'codex', dir, access: 'yazma', prompt: 'x' }, { pid: 2147483646 });
  const dead2 = createRun({ worker: 'claude', dir, access: 'yazma', prompt: 'x' }, { pid: 2147483645 });
  updatePlan(dir, (p) => { setTask(p, 't1', { status: 'doing', worker: 'codex', run: dead1.id }); setTask(p, 't3', { status: 'doing', worker: 'claude', run: dead2.id }); });
  const at = new Date().toISOString();
  updateBrain(dir, (s) => { s.execute = { workBranch: 'orkestra-hedef/deneme', current: [{ task: 't1', run: dead1.id, worker: 'codex', startedAt: at }, { task: 't3', run: dead2.id, worker: 'claude', startedAt: at }], attempts: {}, tests: null, userChecks: {} }; });
  const state = await runAuto(dir, { call: fakeBrain([]).call, run: async () => {}, ...OPTS });
  assert.equal(state.waiting.type, 'error');
  assert.match(state.waiting.message, /t1/);
  assert.match(state.waiting.message, /t3/);
  assert.deepEqual(readPlan(dir).tasks.filter((t) => ['t1', 't3'].includes(t.id)).map((t) => t.status), ['failed', 'failed']);
  assert.equal(state.execute.current, null);
});

test('execute prompt: paralel açıkken sınır ve dosya ayırma uyarısı gösterilir, kapalıyken gösterilmez (Q-6)', async () => {
  const on = fakeBrain([ASK]);
  await runAuto(atTodo(2), { call: on.call, run: async () => {}, ...OPTS });
  assert.match(on.calls[0], /en çok 2 dispatch/);
  assert.match(on.calls[0], /farklı dosyalar/);
  const off = fakeBrain([ASK]);
  await runAuto(atTodo(1), { call: off.call, run: async () => {}, ...OPTS });
  assert.ok(!/en çok \d dispatch/.test(off.calls[0]));
});

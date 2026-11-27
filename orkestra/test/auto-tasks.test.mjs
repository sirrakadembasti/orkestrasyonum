import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { approveAuto, readBrain, reviseAuto, runAuto, startAuto, waitingText } from '../src/auto.mjs';
import { addTask, readPlan, updatePlan } from '../src/plan.mjs';
import { FAKE_CLI } from './helpers.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');
const winOnly = { skip: process.platform !== 'win32' && 'shim testi Windows için' };
const FENCE = '```';

const reply = (summary, actions) => `Tamam.\n${FENCE}json\n${JSON.stringify({ summary, actions })}\n${FENCE}\n`;
const REQ = '# Gereksinim\n\nG-1.1: Kullanıcı kayıt olabilir\nG-1.2: Kısa şifre reddedilir\nG-2.1: Not eklenir\n';
const DES = '# Tasarım\n\nKayıt ekranı. G-1.1, G-1.2\nNot ekranı. G-2.1\n';
const TASKS_MD = '# Görevler\n\n- t1 Kayıt (G-1.1, G-1.2)\n- t2 Not ekleme (G-2.1)\n';
const writeSpec = (stage, content) => ({ type: 'write_spec', stage, content });
const add = (title, criteria, extra = {}) => ({ type: 'plan_add', title, criteria, ...extra });
const GOOD = [writeSpec('tasks', TASKS_MD), add('Kayıt olma', ['G-1.1', 'G-1.2'], { worker: 'codex' }), add('Not ekleme', ['G-2.1'], { depends: [1], note: 'önce kayıt' })];

function fakeBrain(replies) {
  const calls = [];
  const call = async ({ prompt }) => {
    calls.push(prompt);
    return { status: 'ok', output: replies[calls.length - 1], runId: `run-${calls.length}` };
  };
  return { call, calls };
}

// requirements ve design onaylanmış, sıra tasks aşamasında olan bir proje.
async function atTasksStage() {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-auto-'));
  startAuto(dir, { goal: 'Not uygulaması', worker: 'codex', need: 'derin', maxSteps: 40 });
  await runAuto(dir, { call: fakeBrain([reply('Gereksinim', [writeSpec('requirements', REQ)])]).call });
  approveAuto(dir, 'requirements');
  await runAuto(dir, { call: fakeBrain([reply('Tasarım', [writeSpec('design', DES)])]).call });
  approveAuto(dir, 'design');
  assert.equal(readBrain(dir).stage, 'tasks');
  return dir;
}

test('tasks aşaması: tasks.md yazılır, görevler plana eklenir, onay beklenir (O-4)', async () => {
  const dir = await atTasksStage();
  const brain = fakeBrain([reply('Görevleri çıkardım', GOOD)]);
  const state = await runAuto(dir, { call: brain.call, workers: ['codex', 'claude'] });
  assert.ok(brain.calls[0].includes('plan_add') && brain.calls[0].includes('G-2.1'), 'talimat ve gereksinim prompt\'ta');
  assert.ok(brain.calls[0].includes('Kayıt ekranı'), 'onaylı tasarım prompt\'ta');
  assert.ok(brain.calls[0].includes('codex, claude'), 'kullanılabilir işçiler prompt\'ta');
  assert.equal(readFileSync(join(dir, 'docs', 'spec', 'tasks.md'), 'utf8'), TASKS_MD);
  const tasks = readPlan(dir).tasks;
  assert.deepEqual(tasks.map((t) => [t.id, t.title, t.criteria, t.depends, t.worker, t.status, t.source]), [
    ['t1', 'Kayıt olma', ['G-1.1', 'G-1.2'], [], 'codex', 'todo', 'auto'],
    ['t2', 'Not ekleme', ['G-2.1'], ['t1'], null, 'todo', 'auto'],
  ]);
  assert.deepEqual(tasks[1].notes, ['önce kayıt']);
  assert.deepEqual(state.waiting, { type: 'approval', stage: 'tasks' });
  assert.deepEqual(state.log.at(-1).actions, ['write_spec', 'plan_add', 'plan_add']);
});

test('tasks aşaması: kapsanmayan ölçüt kalırsa cevap reddedilir; hiçbir şey yazılmaz, düzeltme adımı hatayı söyler (O-4)', async () => {
  const dir = await atTasksStage();
  const partial = [writeSpec('tasks', TASKS_MD), add('Yalnızca kayıt', ['G-1.1'])];
  const brain = fakeBrain([reply('eksik', partial), reply('tam', GOOD)]);
  const state = await runAuto(dir, { call: brain.call });
  assert.ok(brain.calls[1].includes('kapsanmayan ölçüt: G-1.2, G-2.1'), 'düzeltme prompt\'u eksikleri sayar');
  assert.equal(readPlan(dir).tasks.length, 2, 'ilk (geçersiz) cevabın görevi eklenmedi');
  assert.deepEqual(state.waiting, { type: 'approval', stage: 'tasks' });
});

test('tasks aşaması: geçersiz plan_add ve eylemler reddedilir, plan ve belge değişmez (O-4)', async () => {
  const cases = [
    [[writeSpec('tasks', TASKS_MD), add('x', ['G-9.9'])], /spec'te olmayan ölçüt: G-9\.9/],
    [[writeSpec('tasks', TASKS_MD), add('x', [])], /ölçüt listesi boş/],
    [[writeSpec('tasks', TASKS_MD), add('  ', ['G-1.1'])], /başlık gerekli/],
    [[writeSpec('tasks', TASKS_MD)], /en az bir plan_add/],
    [[add('x', ['G-1.1', 'G-1.2', 'G-2.1'])], /tam olarak bir write_spec/],
    [[writeSpec('tasks', TASKS_MD), add('a', ['G-1.1', 'G-1.2', 'G-2.1'], { depends: [2] })], /depends: 2/],
    [[writeSpec('tasks', TASKS_MD), add('a', ['G-1.1', 'G-1.2', 'G-2.1'], { depends: ['t1'] })], /depends: t1/],
    [[writeSpec('tasks', TASKS_MD), add('a', ['G-1.1', 'G-1.2', 'G-2.1'], { worker: 'yok-isci' })], /bilinmeyen işçi: yok-isci/],
    [[writeSpec('tasks', TASKS_MD), { type: 'ask_user', question: 'x?' }], /izinsiz eylem: ask_user/],
    [[writeSpec('design', TASKS_MD), add('a', ['G-1.1', 'G-1.2', 'G-2.1'])], /write_spec aşaması tasks olmalı/],
  ];
  for (const [actions, pattern] of cases) {
    const dir = await atTasksStage();
    const brain = fakeBrain([reply('s', actions), reply('s', actions)]);
    const state = await runAuto(dir, { call: brain.call, workers: ['codex'] });
    assert.equal(state.waiting.type, 'error', JSON.stringify(actions));
    assert.match(state.waiting.message, pattern, JSON.stringify(actions));
    assert.equal(readPlan(dir).tasks.length, 0, 'plan değişmedi');
    assert.ok(!existsSync(join(dir, 'docs', 'spec', 'tasks.md')), 'belge yazılmadı');
  }
});

test('revise tasks: auto\'nun eklediği todo görevler silinir, kullanıcının görevleri kalır, yeniden yazılınca ikilenmez (O-5)', async () => {
  const dir = await atTasksStage();
  updatePlan(dir, (p) => { addTask(p, { title: 'Elle eklenen', criteria: ['G-1.1'] }); });
  await runAuto(dir, { call: fakeBrain([reply('ilk', GOOD)]).call });
  assert.equal(readPlan(dir).tasks.length, 3);

  const revised = reviseAuto(dir, 'tasks', 'Not eklemeyi ikiye böl');
  assert.deepEqual(readPlan(dir).tasks.map((t) => t.title), ['Elle eklenen'], 'yalnızca auto görevleri silindi');
  assert.equal(revised.pending.revise, 'Not eklemeyi ikiye böl');

  const second = [writeSpec('tasks', `${TASKS_MD}- t3 ayrı\n`), add('Kayıt olma', ['G-1.2']), add('Not ekle', ['G-2.1']), add('Not listele', ['G-2.1'])];
  const brain = fakeBrain([reply('ikinci', second)]);
  await runAuto(dir, { call: brain.call });
  assert.ok(brain.calls[0].includes('Not eklemeyi ikiye böl'));
  assert.ok(brain.calls[0].includes('t1 Kayıt (G-1.1, G-1.2)'), 'mevcut tasks.md prompt\'ta');
  assert.deepEqual(readPlan(dir).tasks.map((t) => t.title), ['Elle eklenen', 'Kayıt olma', 'Not ekle', 'Not listele'], 'görevler ikilenmedi');
});

test('revise: tasks dışındaki aşamalarda plana dokunmaz', async () => {
  const dir = await atTasksStage();
  await runAuto(dir, { call: fakeBrain([reply('ilk', GOOD)]).call });
  approveAuto(dir, 'tasks');
  assert.equal(readPlan(dir).tasks.length, 2, 'onaylanan görevler planda kalır');
});

test('execute: tasks onaylanınca auto run beyni çağırmadan Faz 2 devrini söyler (O-2)', async () => {
  const dir = await atTasksStage();
  await runAuto(dir, { call: fakeBrain([reply('ilk', GOOD)]).call });
  assert.equal(approveAuto(dir, 'tasks').stage, 'execute');
  const brain = fakeBrain([]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 0);
  assert.equal(state.waiting.type, 'handoff');
  assert.match(waitingText(state.waiting), /uygulama döngüsü Faz 2'de.*plan show.*run --task/s);
  assert.equal((await runAuto(dir, { call: brain.call })).waiting.type, 'handoff', 'devir sürer');
});

test('desteklenmeyen aşama (accept): açık hata, beyin çağrılmaz', async () => {
  const dir = await atTasksStage();
  const { updateBrain } = await import('../src/auto.mjs');
  updateBrain(dir, (s) => { s.stage = 'accept'; });
  const brain = fakeBrain([]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 0);
  assert.match(state.waiting.message, /accept aşaması henüz desteklenmiyor/);
});

function cliSetup() {
  const bin = mkdtempSync(join(tmpdir(), 'orkestra-bin-'));
  copyFileSync(FAKE_CLI, join(bin, 'fake.js'));
  writeFileSync(join(bin, 'package.json'), '{"type":"module"}');
  writeFileSync(join(bin, 'codex.cmd'), '@echo off\r\nnode "%dp0%\\fake.js" %*\r\n');
  const home = mkdtempSync(join(tmpdir(), 'orkestra-home-'));
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-auto-'));
  const script = join(mkdtempSync(join(tmpdir(), 'orkestra-script-')), 'brain.json');
  const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8', env: { ...process.env, PATH: bin, Path: bin, ORKESTRA_HOME: home, FAKE_MODE: 'brain', FAKE_BRAIN_SCRIPT: script },
  });
  return { dir, cli, script };
}

test('komut satırı: hedeften onaylı plana kadar tüm Faz 1 akışı', winOnly, () => {
  const { dir, cli, script } = cliSetup();
  const badWorker = [writeSpec('tasks', TASKS_MD), add('a', ['G-1.1', 'G-1.2', 'G-2.1'], { worker: 'yok-isci' })];
  writeFileSync(script, JSON.stringify([
    reply('Gereksinim', [writeSpec('requirements', REQ)]),
    reply('Tasarım', [writeSpec('design', DES)]),
    reply('Hatalı işçi', badWorker),
    reply('Görevler', GOOD),
  ]));
  cli('auto', 'start', '--dir', dir, '--brain', 'codex', '--', 'Not uygulaması');
  assert.match(cli('auto', 'run', '--dir', dir).stdout, /onay bekliyor: requirements/);
  cli('auto', 'approve', 'requirements', '--dir', dir);
  assert.match(cli('auto', 'run', '--dir', dir).stdout, /onay bekliyor: design/);
  cli('auto', 'approve', 'design', '--dir', dir);

  const tasks = cli('auto', 'run', '--dir', dir);
  assert.equal(tasks.status, 0, tasks.stderr);
  assert.match(tasks.stderr, /geçersiz cevap: bilinmeyen işçi: yok-isci/, 'CLI bilinen işçileri doğrular, düzeltme adımı yapılır');
  assert.match(tasks.stdout, /onay bekliyor: tasks/);

  const show = cli('plan', 'show', '--dir', dir);
  assert.match(show.stdout, /t1.*yapılacak.*codex.*G-1\.1,G-1\.2.*Kayıt olma/);
  assert.match(show.stdout, /kapsanmayan ölçüt: yok/);
  assert.equal(cli('auto', 'approve', 'tasks', '--dir', dir).status, 0);
  const handoff = cli('auto', 'run', '--dir', dir);
  assert.equal(handoff.status, 0, handoff.stderr);
  assert.match(handoff.stdout, /uygulama döngüsü Faz 2'de/);
  assert.match(cli('auto', 'status', '--dir', dir).stdout, /onaylanan: requirements, design, tasks/);
});

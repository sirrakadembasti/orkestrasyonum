import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { confirmAuto, readBrain, rejectAuto, runAuto, startAuto, updateBrain, waitingText } from '../src/auto.mjs';
import { addTask, readPlan, setTask, updatePlan } from '../src/plan.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');
process.env.ORKESTRA_HOME = mkdtempSync(join(tmpdir(), 'orkestra-home-'));
const FENCE = '```';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', msg); };
const reply = (summary, actions) => `Tamam.\n${FENCE}json\n${JSON.stringify({ summary, actions })}\n${FENCE}\n`;
const REQ = '# Gereksinim\n\nG-1.1: Kullanıcı kayıt olabilir\nG-1.2: Kayıt formu tarayıcıda görünür\nG-2.1: Not eklenir\n';
const ASK = reply('soru', [{ type: 'ask_user', question: '?' }]);
const merge = () => ({ type: 'merge', task: 't1' });
const res = (criterion, kind = 'test', status = 'pass', evidence = 'testi geçti') => ({ criterion, kind, status, evidence });
const verify = (o = {}) => ({ type: 'verify_result', task: 't1', decision: 'done', results: [res('G-1.1'), res('G-1.2')], ...o });
const OPTS = { workers: ['codex'], writable: ['codex'] };
const GREEN = 'node -e "console.log(\'yesil\')"';
const RED = 'node -e "process.exit(3)"';

function fakeBrain(replies) {
  const calls = [];
  const call = async ({ prompt }) => { calls.push(prompt); return { status: 'ok', output: replies[calls.length - 1], runId: `run-${calls.length}` }; };
  return { call, calls };
}

// t1 işçi dalında bitmiş (review). merged: dal çalışma dalına birleştirilmiş ve testCmd çalışmış gibi durum hazır.
function atReview({ testCmd = GREEN } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-verify-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.gitignore'), '.orkestra/\n');
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), REQ);
  startAuto(dir, { goal: 'Not uygulaması', worker: 'claude', need: 'derin', maxSteps: 40, testCmd });
  updatePlan(dir, (p) => {
    addTask(p, { title: 'Kayıt olma', criteria: ['G-1.1', 'G-1.2'] });
    addTask(p, { title: 'Not ekleme', criteria: ['G-2.1'], depends: ['t1'] });
  });
  updateBrain(dir, (s) => { s.stage = 'execute'; s.approvals = { requirements: {}, design: {}, tasks: {} }; });
  commit(dir, 'spec');
  git(dir, 'switch', '-q', '-c', 'orkestra-hedef/deneme');
  git(dir, 'switch', '-q', '-c', 'orkestra/codex-1');
  writeFileSync(join(dir, 'kayit.txt'), 'işçi işi\n');
  commit(dir, 'orkestra: codex');
  git(dir, 'switch', '-q', 'orkestra-hedef/deneme');
  updatePlan(dir, (p) => setTask(p, 't1', { status: 'review', worker: 'codex', branch: 'orkestra/codex-1' }));
  return dir;
}

// Bir beyin cevabı dizisi çalıştırır; ilk cevaptaki eylemlerin reddedilmesini bekler.
async function rejected(actions, expected, { merged = true, setup = () => {}, opts } = {}) {
  const dir = atReview(opts);
  setup(dir);
  const first = merged ? [reply('birleştir', [merge()]), reply('x', actions), reply('x', actions)] : [reply('x', actions), reply('x', actions)];
  const state = await runAuto(dir, { call: fakeBrain(first).call, ...OPTS });
  assert.equal(state.waiting.type, 'error', `bekleme: ${JSON.stringify(state.waiting)}`);
  assert.match(state.waiting.message, expected);
  assert.equal(readPlan(dir).tasks[0].status, 'review', 'görev review kalır');
  return dir;
}

test('verify_result doğrulama: görev, kapsama, tür/durum/kanıt, karar ve sıra kuralları (V-1)', async () => {
  await rejected([verify({ task: 't9' })], /bilinmeyen görev: t9/);
  await rejected([verify({ task: 't2' })], /t2.*review değil/s);
  await rejected([verify({ results: [res('G-1.1')] })], /kapsanmayan ölçüt: G-1\.2/);
  await rejected([verify({ results: [res('G-1.1'), res('G-1.2'), res('G-2.1')] })], /t1'in ölçütü değil: G-2\.1/);
  await rejected([verify({ results: [res('G-1.1', 'manuel'), res('G-1.2')] })], /tür.*test.*user|kind/s);
  await rejected([verify({ results: [res('G-1.1', 'test', 'belki'), res('G-1.2')] })], /durum.*pass.*fail|status/s);
  await rejected([verify({ results: [res('G-1.1', 'test', 'pass', ' '), res('G-1.2')] })], /kanıt/);
  await rejected([verify({ decision: 'belki' })], /karar.*done.*rework.*failed/s);
  await rejected([verify({ results: [res('G-1.1', 'test', 'fail', 'kırmızı'), res('G-1.2')] })], /fail.*done|done.*fail/s);
  await rejected([verify({ decision: 'rework' })], /fail sonucu gerekli/);
  await rejected([verify(), { type: 'plan_set', task: 't1', note: 'x' }], /verify_result.*son eylem/s);
  await rejected([verify(), verify()], /bir verify_result/);
});

test('verify_result: test türü pass için dal birleşmiş ve birleşmeden sonraki test yeşil olmalı (V-2)', async () => {
  await rejected([verify()], /birleşmemiş|birleştirilmemiş/, { merged: false });
  await rejected([verify()], /test çalıştırılmadı|test sonucu yok/, { merged: false, setup: (dir) => git(dir, '-c', 'user.name=t', '-c', 'user.email=t@l', 'merge', '-q', '--no-ff', '-m', 'm', 'orkestra/codex-1') });
  await rejected([verify()], /test.*kırmızı|çıkış 3/, { opts: { testCmd: RED } });
  await rejected([verify()], /test çalıştırılmadı|testsiz/, { merged: false, opts: { testCmd: '' }, setup: (dir) => git(dir, '-c', 'user.name=t', '-c', 'user.email=t@l', 'merge', '-q', '--no-ff', '-m', 'm', 'orkestra/codex-1') });
});

test('verify_result: tüm ölçütler test + pass ve test yeşilse görev done olur, kanıt nota yazılır (V-3)', async () => {
  const dir = atReview();
  const brain = fakeBrain([reply('birleştir', [merge()]), reply('doğrula', [verify()]), ASK]);
  const state = await runAuto(dir, { call: brain.call, ...OPTS });
  const t1 = readPlan(dir).tasks[0];
  assert.equal(t1.status, 'done');
  assert.ok(t1.notes.some((n) => /G-1\.1/.test(n) && /testi geçti/.test(n)), 'kanıt notu');
  assert.equal(state.waiting.type, 'answer', 'döngü sürer');
  assert.ok(state.log.some((e) => /verify_result t1/.test(e.summary) || e.actions.includes('verify_result')));
  assert.match(brain.calls[2], /t2/);
});

test('verify_result: user ölçütü varsa görev review\'da kalır, confirm beklenir; auto confirm görevi done yapar (V-4)', async () => {
  const dir = atReview();
  const actions = verify({ results: [res('G-1.1'), res('G-1.2', 'user', 'pass', 'ekrana bakılacak')], how: 'tarayıcıda kayıt formunu aç' });
  const brain = fakeBrain([reply('birleştir', [merge()]), reply('doğrula', [actions])]);
  const state = await runAuto(dir, { call: brain.call, ...OPTS });
  assert.equal(state.waiting.type, 'confirm');
  assert.equal(state.waiting.task, 't1');
  assert.deepEqual(state.waiting.items.map((i) => i.criterion), ['G-1.2']);
  assert.match(waitingText(state.waiting), /auto confirm t1/);
  assert.match(waitingText(state.waiting), /tarayıcıda kayıt formunu aç/);
  assert.equal(readPlan(dir).tasks[0].status, 'review');

  assert.throws(() => confirmAuto(dir, 't2'), /t1.*bekleniyor|t2/);
  const after = confirmAuto(dir, 't1', { note: 'baktım, tamam' });
  assert.equal(after.waiting, null);
  const t1 = readPlan(dir).tasks[0];
  assert.equal(t1.status, 'done');
  assert.ok(t1.notes.some((n) => /baktım, tamam/.test(n)));
  assert.deepEqual(readBrain(dir).execute.userChecks.t1 ?? [], []);
  assert.throws(() => confirmAuto(dir, 't1'), /doğrulama beklenmiyor/);
});

test('auto reject: görev todo\'ya döner, neden notlanır ve sonraki prompt\'a girer; neden zorunlu (V-5)', async () => {
  const dir = atReview();
  const actions = verify({ results: [res('G-1.1'), res('G-1.2', 'user', 'pass', 'bak')], how: 'formu aç' });
  await runAuto(dir, { call: fakeBrain([reply('birleştir', [merge()]), reply('doğrula', [actions])]).call, ...OPTS });
  assert.throws(() => rejectAuto(dir, 't1', ' '), /neden/);
  const after = rejectAuto(dir, 't1', 'form hiç görünmüyor');
  assert.equal(after.waiting, null);
  const t1 = readPlan(dir).tasks[0];
  assert.equal(t1.status, 'todo');
  assert.ok(t1.notes.some((n) => /form hiç görünmüyor/.test(n)));
  const brain = fakeBrain([ASK]);
  await runAuto(dir, { call: brain.call, ...OPTS });
  assert.match(brain.calls[0], /form hiç görünmüyor/);
});

test('verify_result: rework görevi todo\'ya, failed görevi failed\'a çevirir; gerekçe notlanır (V-6)', async () => {
  for (const [decision, status] of [['rework', 'todo'], ['failed', 'failed']]) {
    const dir = atReview();
    const bad = verify({ decision, results: [res('G-1.1', 'test', 'fail', 'kısa şifre kabul ediliyor'), res('G-1.2')] });
    const state = await runAuto(dir, { call: fakeBrain([reply('birleştir', [merge()]), reply('doğrula', [bad]), ASK]).call, ...OPTS });
    const t1 = readPlan(dir).tasks[0];
    assert.equal(t1.status, status);
    assert.ok(t1.notes.some((n) => /kısa şifre kabul ediliyor/.test(n)), 'gerekçe');
    assert.equal(state.waiting.type, 'answer');
  }
});

test('execute prompt: verify_result eylemi anlatılır, görev notları plan tablosunda görünür (V-7)', async () => {
  const dir = atReview();
  updatePlan(dir, (p) => setTask(p, 't1', { note: 'eski gerekçe: boş alan' }));
  const brain = fakeBrain([ASK]);
  await runAuto(dir, { call: brain.call, ...OPTS });
  assert.ok(brain.calls[0].includes('"verify_result"'));
  assert.ok(brain.calls[0].includes('eski gerekçe: boş alan'));
});

test('auto confirm / reject komutları: kullanım hataları ve çalışma (V-8)', async () => {
  const dir = atReview();
  const actions = verify({ results: [res('G-1.1'), res('G-1.2', 'user', 'pass', 'bak')], how: 'formu aç' });
  await runAuto(dir, { call: fakeBrain([reply('birleştir', [merge()]), reply('doğrula', [actions])]).call, ...OPTS });
  const cli = (sub, ...a) => spawnSync(process.execPath, [BIN, 'auto', sub, '--dir', dir, ...a], { encoding: 'utf8', env: process.env });
  assert.match(cli('confirm').stderr, /görev ver/);
  assert.match(cli('reject', 't1').stderr, /neden/);
  const rej = cli('reject', 't1', '--', 'çalışmıyor');
  assert.equal(rej.status, 0, rej.stderr);
  assert.equal(readPlan(dir).tasks[0].status, 'todo');
  assert.match(cli('confirm', 't1').stderr, /doğrulama beklenmiyor/);
});

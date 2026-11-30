import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readBrain, runAuto, startAuto, updateBrain } from '../src/auto.mjs';
import { addTask, readPlan, setTask, updatePlan } from '../src/plan.mjs';

process.env.ORKESTRA_HOME = mkdtempSync(join(tmpdir(), 'orkestra-home-'));
const FENCE = '```';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', msg); };
const reply = (summary, actions) => `Tamam.\n${FENCE}json\n${JSON.stringify({ summary, actions })}\n${FENCE}\n`;
const REQ = '# Gereksinim\n\nG-1.1: Kullanıcı kayıt olabilir\nG-2.1: Not eklenir\n';
const ASK = reply('soru', [{ type: 'ask_user', question: '?' }]);
const merge = (o = {}) => ({ type: 'merge', task: 't1', ...o });
const OPTS = { workers: ['codex', 'claude'], writable: ['codex', 'claude'] };
const GREEN = 'node -e "console.log(\'hepsi yesil\')"';
const RED = 'node -e "console.log(\'bir test kirmizi\'); process.exit(3)"';

function fakeBrain(replies) {
  const calls = [];
  const call = async ({ prompt }) => { calls.push(prompt); return { status: 'ok', output: replies[calls.length - 1], runId: `run-${calls.length}` }; };
  return { call, calls };
}

// execute aşamasında, t1 işçi dalında bitmiş (review) bir proje. conflict: ana dal da aynı dosyayı değiştirir.
function atReview({ testCmd = GREEN, conflict = false, review = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-merge-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.gitignore'), '.orkestra/\n');
  writeFileSync(join(dir, 'a.txt'), 'ilk\n');
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), REQ);
  startAuto(dir, { goal: 'Not uygulaması', worker: 'claude', need: 'derin', maxSteps: 40, testCmd });
  updatePlan(dir, (p) => {
    addTask(p, { title: 'Kayıt olma', criteria: ['G-1.1'] });
    addTask(p, { title: 'Not ekleme', criteria: ['G-2.1'], depends: ['t1'] });
  });
  updateBrain(dir, (s) => { s.stage = 'execute'; s.approvals = { requirements: {}, design: {}, tasks: {} }; });
  commit(dir, 'spec');
  git(dir, 'switch', '-q', '-c', 'orkestra-hedef/deneme');
  git(dir, 'switch', '-q', '-c', 'orkestra/codex-20260101');
  writeFileSync(join(dir, conflict ? 'a.txt' : 'kayit.txt'), 'işçi işi\n');
  commit(dir, 'orkestra: codex');
  git(dir, 'switch', '-q', 'orkestra-hedef/deneme');
  if (conflict) { writeFileSync(join(dir, 'a.txt'), 'ana daldaki değişiklik\n'); commit(dir, 'ana dal'); }
  if (review) updatePlan(dir, (p) => setTask(p, 't1', { status: 'review', worker: 'codex', branch: 'orkestra/codex-20260101' }));
  return dir;
}

async function rejected(actions, expected, setup = () => {}, opts = {}) {
  const dir = atReview(opts);
  setup(dir);
  const brain = fakeBrain([reply('x', actions), reply('x', actions)]);
  const state = await runAuto(dir, { call: brain.call, ...OPTS });
  assert.equal(state.waiting.type, 'error');
  assert.match(state.waiting.message, expected);
  assert.equal(git(dir, 'rev-list', '--merges', '--count', 'HEAD'), '0', 'birleştirme yapılmadı');
  return dir;
}

test('merge doğrulama: görev, durum, dal, ağaç ve sıra kuralları (M-1)', async () => {
  await rejected([merge({ task: 't9' })], /bilinmeyen görev: t9/);
  await rejected([merge({ task: 't2' })], /t2.*review değil|review/s);
  await rejected([merge()], /dalı yok|dal kayıtlı değil/, (dir) => updatePlan(dir, (p) => setTask(p, 't1', { branch: null })));
  await rejected([merge()], /orkestra\/ dalı değil|işçi dalı/, (dir) => updatePlan(dir, (p) => setTask(p, 't1', { branch: 'master' })));
  await rejected([merge()], /dalı bulunamadı/, (dir) => updatePlan(dir, (p) => setTask(p, 't1', { branch: 'orkestra/silinmis' })));
  await rejected([merge()], /temiz değil/, (dir) => writeFileSync(join(dir, 'kirli.txt'), 'x'));
  await rejected([merge(), { type: 'plan_set', task: 't1', note: 'x' }], /merge.*son eylem/s);
  await rejected([merge(), { type: 'dispatch', task: 't1', worker: 'codex', prompt: 'x' }], /merge.*dispatch|bir.*(merge|dispatch)/s);
});

test('merge: temiz birleşme --no-ff ile çalışma dalına girer, test çalışır, sonuç beyne gösterilir, dal silinmez (M-2)', async () => {
  const dir = atReview();
  const brain = fakeBrain([reply('birleştir', [merge()]), ASK]);
  const state = await runAuto(dir, { call: brain.call, ...OPTS });
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'orkestra-hedef/deneme');
  assert.equal(git(dir, 'rev-list', '--merges', '--count', 'HEAD'), '1', '--no-ff birleştirme commit\'i');
  assert.ok(existsSync(join(dir, 'kayit.txt')));
  assert.ok(git(dir, 'branch', '--list', 'orkestra/codex-20260101'), 'işçi dalı silinmez');
  assert.equal(git(dir, 'rev-parse', 'main'), git(dir, 'rev-parse', 'HEAD^1'), 'main dokunulmadı, yalnızca çalışma dalı ilerledi');
  const t = state.execute.tests;
  assert.equal(t.exit, 0);
  assert.match(t.tail, /hepsi yesil/);
  assert.equal(t.afterMerge, 't1');
  assert.equal(t.head, git(dir, 'rev-parse', 'HEAD'));
  assert.equal(t.branch, 'orkestra-hedef/deneme');
  assert.ok(state.log.some((e) => /merge t1/.test(e.summary)));
  assert.equal(readPlan(dir).tasks[0].status, 'review', 'görev yalnızca verify_result ile done olur');
  assert.equal(state.waiting.type, 'answer', 'merge sonrası döngü sürer');
  assert.ok(brain.calls[1].includes('Son test sonucu') && brain.calls[1].includes('hepsi yesil'));
});

test('merge: test kırmızıysa birleşme geri alınmaz, çıkış kodu ve çıktı beyne gösterilir (M-3)', async () => {
  const dir = atReview({ testCmd: RED });
  const brain = fakeBrain([reply('birleştir', [merge()]), ASK]);
  const state = await runAuto(dir, { call: brain.call, ...OPTS });
  assert.equal(state.execute.tests.exit, 3);
  assert.match(state.execute.tests.tail, /bir test kirmizi/);
  assert.equal(git(dir, 'rev-list', '--merges', '--count', 'HEAD'), '1');
  assert.match(brain.calls[1], /çıkış 3/);
});

test('merge: yalnızca son 80 satır saklanır (M-3)', async () => {
  const dir = atReview({ testCmd: 'node -e "for (let i=1;i<=200;i++) console.log(\'satir\'+i)"' });
  const state = await runAuto(dir, { call: fakeBrain([reply('b', [merge()]), ASK]).call, ...OPTS });
  const lines = state.execute.tests.tail.split('\n').filter(Boolean);
  assert.equal(lines.length, 80);
  assert.equal(lines.at(-1), 'satir200');
  assert.equal(lines[0], 'satir121');
});

test('merge: çakışmada birleşme geri alınır, ağaç temiz kalır, görev review\'da, hata dosyayı söyler (M-4)', async () => {
  const dir = atReview({ conflict: true });
  const brain = fakeBrain([reply('birleştir', [merge()])]);
  const state = await runAuto(dir, { call: brain.call, ...OPTS });
  assert.equal(state.waiting.type, 'error');
  assert.match(state.waiting.message, /çakış/i);
  assert.match(state.waiting.message, /a\.txt/);
  assert.equal(git(dir, 'status', '--porcelain', '--', '.', ':(exclude).orkestra'), '');
  assert.ok(!existsSync(join(dir, '.git', 'MERGE_HEAD')), 'yarım birleşme kalmaz');
  assert.equal(git(dir, 'rev-list', '--merges', '--count', 'HEAD'), '0');
  assert.equal(readPlan(dir).tasks[0].status, 'review');
  assert.equal(state.execute.tests, null, 'test çalıştırılmaz');
  assert.equal(brain.calls.length, 1);
});

test('merge: testsiz proje (testCmd "") test çalıştırmaz, bunu söyler (M-5)', async () => {
  const dir = atReview({ testCmd: '' });
  const brain = fakeBrain([reply('birleştir', [merge()]), ASK]);
  const state = await runAuto(dir, { call: brain.call, ...OPTS });
  assert.equal(git(dir, 'rev-list', '--merges', '--count', 'HEAD'), '1');
  assert.equal(state.execute.tests, null);
  assert.match(brain.calls[1], /testsiz|test komutu yok/i);
});

test('execute prompt: merge eylemi anlatılır, yalnızca review görevler birleştirilebilir (M-6)', async () => {
  const dir = atReview();
  const brain = fakeBrain([ASK]);
  await runAuto(dir, { call: brain.call, ...OPTS });
  assert.ok(brain.calls[0].includes('"merge"'));
  assert.equal(readBrain(dir).execute.attempts.t1 ?? 0, 0);
});

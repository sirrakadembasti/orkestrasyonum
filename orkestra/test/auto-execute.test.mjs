import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { answerAuto, approveAuto, configAuto, readBrain, reviseAuto, runAuto, startAuto, suggestTestCmd, updateBrain, waitingText } from '../src/auto.mjs';
import { addTask, readPlan, setTask, updatePlan } from '../src/plan.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');
const FENCE = '```';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', msg); };

const reply = (summary, actions) => `Tamam.\n${FENCE}json\n${JSON.stringify({ summary, actions })}\n${FENCE}\n`;
const REQ = '# Gereksinim\n\nG-1.1: Kullanıcı kayıt olabilir\nG-1.2: Kısa şifre reddedilir\nG-2.1: Not eklenir\n';

function fakeBrain(replies) {
  const calls = [];
  const call = async ({ prompt }) => {
    calls.push(prompt);
    return { status: 'ok', output: replies[calls.length - 1], runId: `run-${calls.length}` };
  };
  return { call, calls };
}

// execute aşamasında, git deposunda, çalışma dalında ve spec'leri commit edilmiş bir proje.
function atExecute({ branch = 'orkestra-hedef/deneme', testCmd = 'npm test', dirty = false, repo = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-exec-'));
  if (repo) {
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(join(dir, '.gitignore'), '.orkestra/\n');
  }
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), REQ);
  startAuto(dir, { goal: 'Not uygulaması', worker: 'codex', need: 'derin', maxSteps: 40, testCmd });
  updatePlan(dir, (p) => {
    addTask(p, { title: 'Kayıt olma', criteria: ['G-1.1', 'G-1.2'] });
    addTask(p, { title: 'Not ekleme', criteria: ['G-2.1'], depends: ['t1'] });
  });
  updateBrain(dir, (s) => { s.stage = 'execute'; s.approvals = { requirements: {}, design: {}, tasks: {} }; });
  if (repo) {
    commit(dir, 'spec');
    if (branch) git(dir, 'switch', '-q', '-c', branch);
    if (dirty) writeFileSync(join(dir, 'kirli.txt'), 'x');
  }
  return dir;
}

const stops = async (dir, expected) => {
  const brain = fakeBrain([]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 0, 'beyin çağrılmaz');
  assert.equal(state.waiting.type, 'error');
  assert.match(state.waiting.message, expected);
  assert.equal(state.steps, 0);
};

test('start: testCmd kaydedilir; verilmezse null, boş dize "testsiz" demektir (E-1)', () => {
  const mk = (extra) => { const d = mkdtempSync(join(tmpdir(), 'orkestra-auto-')); return startAuto(d, { goal: 'g', worker: 'codex', need: 'derin', maxSteps: 5, ...extra }); };
  assert.equal(mk({}).testCmd, null);
  assert.equal(mk({ testCmd: 'npm test' }).testCmd, 'npm test');
  assert.equal(mk({ testCmd: '' }).testCmd, '');
});

test('config: test komutu sonradan verilir; çalışırken reddedilir (E-1)', () => {
  const dir = atExecute({ testCmd: null });
  assert.equal(readBrain(dir).testCmd, null);
  assert.equal(configAuto(dir, { testCmd: 'node --test' }).testCmd, 'node --test');
  assert.equal(readBrain(dir).testCmd, 'node --test');
  assert.throws(() => configAuto(dir, {}), /--test-cmd/);
});

test('suggestTestCmd: package.json scripts.test varsa npm test önerilir (E-1)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-sug-'));
  assert.equal(suggestTestCmd(dir), null);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  assert.equal(suggestTestCmd(dir), 'npm test');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: {} }));
  assert.equal(suggestTestCmd(dir), null);
});

test('başlangıç koşulları: git deposu değil, çalışma dalında değil, kirli ağaç, test komutu yok → beyin çağrılmaz (E-2)', async () => {
  await stops(atExecute({ repo: false }), /git deposu değil/);
  await stops(atExecute({ branch: null }), /orkestra-hedef\/.*git .* switch -c/s);
  await stops(atExecute({ dirty: true }), /temiz değil.*kirli\.txt/s);
  await stops(atExecute({ testCmd: null }), /test komutu.*auto config.*--test-cmd/s);
});

test('başlangıç koşulları: .orkestra/ kirli sayılmaz; çalışma dalı kaydedilir, sonra değişirse durur (E-2)', async () => {
  const dir = atExecute();
  const brain = fakeBrain([reply('soru', [{ type: 'ask_user', question: '1. Hangi renk?' }])]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(state.waiting.type, 'answer');
  assert.equal(state.execute.workBranch, 'orkestra-hedef/deneme');
  answerAuto(dir, 'mavi');
  git(dir, 'switch', '-q', 'main');
  await stops2(dir, /orkestra-hedef\/deneme/);
});
async function stops2(dir, expected) {
  const brain = fakeBrain([]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 0);
  assert.match(state.waiting.message, expected);
}

test('testsiz: boş test komutu ile başlanabilir (E-2)', async () => {
  const dir = atExecute({ testCmd: '' });
  const state = await runAuto(dir, { call: fakeBrain([reply('s', [{ type: 'ask_user', question: '?' }])]).call });
  assert.equal(state.waiting.type, 'answer');
});

test('execute prompt: hedef, plan tablosu, hazır görev, işçiler ve izinli eylemler (E-3)', async () => {
  const dir = atExecute();
  updatePlan(dir, (p) => setTask(p, 't1', { note: 'ilk not' }));
  const brain = fakeBrain([reply('soru', [{ type: 'ask_user', question: '?' }])]);
  await runAuto(dir, { call: brain.call, workers: ['codex', 'claude'] });
  const p = brain.calls[0];
  assert.ok(p.includes('Not uygulaması') && p.includes('execute'));
  assert.ok(p.includes('t1') && p.includes('Kayıt olma') && p.includes('G-1.1'), 'plan tablosu');
  assert.ok(/hazır görevler?:.*t1/i.test(p), 'hazır görev');
  assert.ok(!/hazır görevler?:.*t2/i.test(p), 't2 bağımlı olduğu için hazır değil');
  assert.ok(p.includes('codex, claude'), 'işçiler');
  assert.ok(p.includes('ask_user') && p.includes('plan_set') && p.includes('"done"'), 'izinli eylemler');
  assert.ok(p.includes('"merge"') && p.includes('"verify_result"'), 'merge ve verify_result var');
});

test('plan_set: todo/failed/blocked ve not; done yasak, bilinmeyen görev ve durum reddedilir (E-3)', async () => {
  const dir = atExecute();
  const set = (o) => ({ type: 'plan_set', ...o });
  const bad = (o) => reply('x', [set(o)]);
  const brain = fakeBrain([
    bad({ task: 't1', status: 'done' }), bad({ task: 't1', status: 'done' }),
  ]);
  const state = await runAuto(dir, { call: brain.call });
  assert.match(state.waiting.message, /plan_set.*done.*yasak|done.*verify_result/s);
  assert.equal(readPlan(dir).tasks[0].status, 'todo');

  const dir2 = atExecute();
  const ok = fakeBrain([reply('engelle', [set({ task: 't1', status: 'blocked', note: 'API anahtarı yok' })]), reply('soru', [{ type: 'ask_user', question: '?' }])]);
  await runAuto(dir2, { call: ok.call });
  const t = readPlan(dir2).tasks[0];
  assert.equal(t.status, 'blocked');
  assert.ok(t.notes.some((n) => n.includes('API anahtarı yok')));

  const dir3 = atExecute();
  const unknown = fakeBrain([bad({ task: 't9', status: 'failed' }), bad({ task: 't9', status: 'failed' })]);
  assert.match((await runAuto(dir3, { call: unknown.call })).waiting.message, /bilinmeyen görev: t9/);
  const dir4 = atExecute();
  const badStatus = fakeBrain([bad({ task: 't1', status: 'review' }), bad({ task: 't1', status: 'review' })]);
  assert.match((await runAuto(dir4, { call: badStatus.call })).waiting.message, /durum/);
});

test('izinsiz eylem: plan_add execute aşamasında yok; write_spec execute aşamasında reddedilir (E-3)', async () => {
  const dir = atExecute();
  const brain = fakeBrain([reply('x', [{ type: 'plan_add', title: 'x', criteria: ['G-1.1'] }]), reply('x', [{ type: 'write_spec', stage: 'tasks', content: 'a' }])]);
  const state = await runAuto(dir, { call: brain.call });
  assert.match(state.waiting.message, /izinsiz eylem: write_spec/);
  assert.match(brain.calls[1], /izinsiz eylem: plan_add/, 'düzeltme adımı hatayı gösterir');
});

test('done: yalnızca tüm görevler bitince; kabul aşamasına geçer, approve accept işi bitirir (E-4)', async () => {
  const dir = atExecute();
  const early = fakeBrain([reply('bitti', [{ type: 'done', summary: 'hepsi tamam' }]), reply('bitti', [{ type: 'done', summary: 'hepsi tamam' }])]);
  assert.match((await runAuto(dir, { call: early.call })).waiting.message, /done.*t1, t2|bitmemiş.*t1, t2/s);

  const dir2 = atExecute();
  updatePlan(dir2, (p) => { setTask(p, 't1', { status: 'done' }); setTask(p, 't2', { status: 'done' }); });
  const brain = fakeBrain([reply('Hepsi tamam', [{ type: 'done', summary: 'hepsi tamam' }])]);
  const state = await runAuto(dir2, { call: brain.call });
  assert.equal(state.stage, 'accept');
  assert.deepEqual(state.waiting, { type: 'approval', stage: 'accept' });
  assert.match(waitingText(state.waiting), /kabul.*auto approve accept/s);
  assert.throws(() => reviseAuto(dir2, 'accept', 'not'), /accept için/);
  const fin = approveAuto(dir2, 'accept', { note: 'güzel' });
  assert.equal(fin.stage, 'accept');
  assert.equal(fin.waiting.type, 'finished');
  assert.match(waitingText(fin.waiting), /kabul edildi/);
  assert.equal((await runAuto(dir2, { call: fakeBrain([]).call })).waiting.type, 'finished', 'bitmiş iş yeniden çalışmaz');
});

test('komut satırı: auto config --test-cmd ve auto status execute bilgisini gösterir (E-1, E-5)', () => {
  const dir = atExecute({ testCmd: null });
  const cli = (...a) => spawnSync(process.execPath, [BIN, ...a], { encoding: 'utf8' });
  const cfg = cli('auto', 'config', '--dir', dir, '--test-cmd', 'node --test');
  assert.equal(cfg.status, 0, cfg.stderr);
  assert.match(cfg.stdout, /node --test/);
  assert.notEqual(cli('auto', 'config', '--dir', dir).status, 0);
  updateBrain(dir, (s) => { s.execute = { workBranch: 'orkestra-hedef/deneme', current: null, attempts: {}, tests: null, userChecks: {} }; });
  const st = cli('auto', 'status', '--dir', dir).stdout;
  assert.match(st, /çalışma dalı: orkestra-hedef\/deneme/);
  assert.match(st, /test komutu: node --test/);
  assert.match(st, /görevler: .*todo|yapılacak/);
});

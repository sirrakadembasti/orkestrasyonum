import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { executeRun } from '../src/exec.mjs';
import { addTask, initPlan, readPlan, updatePlan } from '../src/plan.mjs';
import { readRun } from '../src/runlog.mjs';
import { buildWorkers } from '../src/workers.mjs';
import { CATALOG, fakeResolve } from './helpers.mjs';

const workers = buildWorkers({ catalog: CATALOG });
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

process.env.ORKESTRA_HOME = mkdtempSync(join(tmpdir(), 'orkestra-home-'));

function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), 'orkestra-exec-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'app.js'), 'export const x = 1;\n');
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=test', '-c', 'user.email=test@localhost', 'commit', '-q', '-m', 'ilk');
  return repo;
}
const fake = (mode, extra = {}) => ({ resolve: fakeResolve, env: { ...process.env, FAKE_MODE: mode, ...extra } });

test('executeRun: salt okunur çalışma sonucu ve çalışma kaydını döner, bildirimleri notify ile iletir', async () => {
  const repo = makeRepo();
  const notes = [];
  const { result, log } = await executeRun(workers.claude, { prompt: 'merhaba', dir: repo, notify: (l) => notes.push(l), ...fake('echo') });
  assert.equal(result.status, 'ok');
  assert.equal(result.runId, log.id);
  assert.equal(readRun(log.id).status, 'ok');
  assert.ok(notes.some((l) => l.startsWith('[izleme] kimlik: ')), 'izleme satırı notify ile gelir');
});

test('executeRun: --write --worktree --task: dal oluşur, görev review olur ve dalı kaydedilir', async () => {
  const repo = makeRepo();
  initPlan(repo, 'hedef');
  const task = updatePlan(repo, (p) => addTask(p, { title: 'dosya yaz' }));
  const notes = [];
  const { result } = await executeRun(workers.codex, {
    prompt: 'yaz', dir: repo, write: true, worktree: true, task: task.id, notify: (l) => notes.push(l),
    ...fake('write', { FAKE_FILE: 'yeni.txt', FAKE_CONTENT: 'içerik' }),
  });
  assert.equal(result.status, 'ok');
  assert.match(result.worktree.branch, /^orkestra\/codex-/);
  assert.equal(git(repo, 'show', `${result.worktree.branch}:yeni.txt`), 'içerik');
  const t = readPlan(repo).tasks.find((x) => x.id === task.id);
  assert.equal(t.status, 'review');
  assert.equal(t.branch, result.worktree.branch);
  assert.ok(notes.some((l) => l.includes(`[plan] ${task.id} → doğrulanacak`)));
});

test('executeRun: işçi başarısızsa görev failed olur', async () => {
  const repo = makeRepo();
  initPlan(repo, 'hedef');
  const task = updatePlan(repo, (p) => addTask(p, { title: 'dosya yaz' }));
  const { result } = await executeRun(workers.claude, { prompt: 'x', dir: repo, task: task.id, ...fake('expired') });
  assert.notEqual(result.status, 'ok');
  assert.equal(readPlan(repo).tasks[0].status, 'failed');
});

test('executeRun: geçersiz kullanım işçi başlamadan açık hatayla reddedilir', async () => {
  const repo = makeRepo();
  const run = (opts) => executeRun(workers.claude, { prompt: 'x', ...fake('echo'), ...opts });
  await assert.rejects(run({ write: true }), /--write için --dir/);
  await assert.rejects(run({ dir: repo, worktree: true }), /--worktree yalnızca --write/);
  initPlan(repo, 'hedef');
  await assert.rejects(run({ dir: repo, task: 't9' }), /bilinmeyen görev: t9/);
  await assert.rejects(run({ dir: repo, continueId: 'yok-yok' }), /./);
});

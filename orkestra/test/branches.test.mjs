import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanBranches, listBranches } from '../src/branches.mjs';
import { addTask, initPlan, setTask, updatePlan } from '../src/plan.mjs';
import { createWorktree, finalizeWorktree } from '../src/worktree.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const gitId = ['-c', 'user.name=test', '-c', 'user.email=test@localhost'];
const branchExists = (repo, name) => git(repo, 'branch', '--list', name) !== '';

function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), 'orkestra-dal-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'app.js'), 'export const x = 1;\n');
  git(repo, 'add', '-A');
  git(repo, ...gitId, 'commit', '-q', '-m', 'ilk');
  return repo;
}

// İşçi dalı: kopya açılır, bir dosya yazılır, commit edilir, kopya silinir (gerçek akış).
function workerBranch(repo, worker, file) {
  const wt = createWorktree(repo, worker);
  writeFileSync(join(wt.path, file), `${file}\n`);
  return finalizeWorktree(wt, { message: `orkestra: ${worker}` }).branch;
}

// Dört durumu da içeren depo: birleşmiş, birleşmemiş, kullanımda ve işçi olmayan dallar.
function scenario() {
  const repo = makeRepo();
  const merged = workerBranch(repo, 'codex', 'a.txt');
  git(repo, ...gitId, 'merge', '-q', '--no-ff', '-m', 'birleştir', merged);
  const unmerged = workerBranch(repo, 'claude', 'b.txt');
  const busy = createWorktree(repo, 'agy'); // işçi hâlâ çalışıyor: kopya açık
  git(repo, 'branch', 'feature/x'); // kullanıcının kendi dalı (ucu main'de: "birleşmiş" ama işçi dalı değil)
  git(repo, 'branch', 'orkestra-hedef/not'); // çalışma dalı
  return { repo, merged, unmerged, busy };
}

test('dallar: yalnızca işçi dalları listelenir; durum birleşmiş, birleşmemiş ve kullanımda (B-1, B-2)', () => {
  const { repo, merged, unmerged, busy } = scenario();
  try {
    const { rows } = listBranches(repo);
    assert.deepEqual(rows.map((r) => r.name).sort(), [merged, unmerged, busy.branch].sort());
    const by = Object.fromEntries(rows.map((r) => [r.name, r]));
    assert.equal(by[merged].state, 'merged');
    assert.equal(by[unmerged].state, 'unmerged');
    assert.equal(by[unmerged].ahead, 1, 'geçerli dalın önünde 1 commit');
    assert.equal(by[busy.branch].state, 'inuse');
    assert.match(by[merged].date, /^\d{4}-\d{2}-\d{2}$/);
  } finally {
    finalizeWorktree(busy, { message: 'x' });
  }
});

test('dallar: bağlı plan görevi gösterilir (B-1)', () => {
  const { repo, merged, busy } = scenario();
  try {
    initPlan(repo, 'hedef');
    updatePlan(repo, (p) => { addTask(p, { title: 'a' }); setTask(p, 't1', { branch: merged }); });
    const row = listBranches(repo).rows.find((r) => r.name === merged);
    assert.equal(row.task, 't1');
  } finally {
    finalizeWorktree(busy, { message: 'x' });
  }
});

test('temizlik: yalnızca birleşmiş dal silinir; birleşmemiş, kullanımda ve işçi olmayan dallar kalır (B-3, B-4, B-5)', () => {
  const { repo, merged, unmerged, busy } = scenario();
  try {
    const dry = cleanBranches(repo, { yes: false });
    assert.deepEqual(dry.candidates, [merged]);
    assert.deepEqual(dry.deleted, []);
    assert.ok(branchExists(repo, merged), 'kuru çalıştırma silmez');

    const real = cleanBranches(repo, { yes: true });
    assert.deepEqual(real.deleted, [merged]);
    assert.ok(!branchExists(repo, merged));
    assert.ok(branchExists(repo, unmerged), 'birleşmemiş dal silinmez');
    assert.ok(branchExists(repo, busy.branch), 'kullanımdaki dal silinmez');
    assert.ok(branchExists(repo, 'feature/x') && branchExists(repo, 'orkestra-hedef/not'), 'işçi olmayan dallara dokunulmaz');
    assert.deepEqual(real.kept.map((k) => k.name).sort(), [unmerged, busy.branch].sort());
    assert.deepEqual(cleanBranches(repo, { yes: true }).candidates, [], 'silinecek bir şey kalmadı');
  } finally {
    finalizeWorktree(busy, { message: 'x' });
  }
});

test('temizlik: silinen dal plandaki görevin alanını değiştirmez (B-6)', () => {
  const { repo, merged, busy } = scenario();
  try {
    initPlan(repo, 'hedef');
    updatePlan(repo, (p) => { addTask(p, { title: 'a' }); setTask(p, 't1', { branch: merged }); });
    cleanBranches(repo, { yes: true });
    assert.equal(JSON.parse(execFileSync('node', [BIN, 'plan', 'show', '--dir', repo, '--json'], { encoding: 'utf8' })).plan.tasks[0].branch, merged);
  } finally {
    finalizeWorktree(busy, { message: 'x' });
  }
});

test('dallar: git deposu olmayan klasör açık hata verir (B-7)', () => {
  const plain = mkdtempSync(join(tmpdir(), 'orkestra-duz-'));
  assert.throws(() => listBranches(plain), /git deposu değil/);
});

test('komut satırı: branches listeler, branches clean kuru çalışır, --yes siler (B-3, B-4, B-7)', () => {
  const { repo, merged, unmerged, busy } = scenario();
  const home = mkdtempSync(join(tmpdir(), 'orkestra-home-'));
  const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, ORKESTRA_HOME: home } });
  try {
    const list = cli('branches', '--dir', repo);
    assert.equal(list.status, 0, list.stderr);
    assert.ok(list.stdout.includes(merged) && list.stdout.includes(unmerged) && list.stdout.includes(busy.branch));
    assert.match(list.stdout, /birleşmiş/);
    assert.match(list.stdout, /birleşmemiş/);
    assert.match(list.stdout, /kullanımda/);

    const dry = cli('branches', 'clean', '--dir', repo);
    assert.equal(dry.status, 0, dry.stderr);
    assert.ok(dry.stdout.includes(merged));
    assert.match(dry.stdout, /silmek için: .*--yes/);
    assert.ok(branchExists(repo, merged), 'kuru çalıştırma silmez');

    const real = cli('branches', 'clean', '--dir', repo, '--yes');
    assert.equal(real.status, 0, real.stderr);
    assert.match(real.stdout, /silindi/);
    assert.ok(!branchExists(repo, merged));
    assert.ok(branchExists(repo, unmerged));

    const none = cli('branches', 'clean', '--dir', repo, '--yes');
    assert.match(none.stdout, /silinecek birleşmiş dal yok/);
    assert.match(cli('branches', '--dir', mkdtempSync(join(tmpdir(), 'orkestra-duz-'))).stderr, /git deposu değil/);
  } finally {
    finalizeWorktree(busy, { message: 'x' });
  }
});

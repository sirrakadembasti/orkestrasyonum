import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readPlan } from '../src/plan.mjs';
import { FAKE_CLI } from './helpers.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');

// PATH'te yalnızca sahte "codex" var; gerçek bir AI CLI'ına ulaşılamaz.
function setup({ extraPath = '' } = {}) {
  const bin = mkdtempSync(join(tmpdir(), 'orkestra-bin-'));
  const path = bin + extraPath;
  copyFileSync(FAKE_CLI, join(bin, 'fake.js'));
  writeFileSync(join(bin, 'package.json'), '{"type":"module"}');
  writeFileSync(join(bin, 'codex.cmd'), '@echo off\r\nnode "%dp0%\\fake.js" %*\r\n');
  const home = mkdtempSync(join(tmpdir(), 'orkestra-home-'));
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-proje-'));
  const cli = (mode, ...args) => spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8', env: { ...process.env, PATH: path, Path: path, ORKESTRA_HOME: home, FAKE_MODE: mode },
  });
  return { dir, cli };
}

const winOnly = { skip: process.platform !== 'win32' && 'shim testi Windows için' };

test('komut satırı: plan init, add, set ve show', winOnly, () => {
  const { dir, cli } = setup();
  assert.equal(cli('ok', 'plan', 'init', '--dir', dir, '--', 'Giriş sayfası').status, 0);
  assert.equal(cli('ok', 'plan', 'add', '--dir', dir, '--worker', 'codex', '--', 'API yaz').status, 0);
  const add2 = cli('ok', 'plan', 'add', '--dir', dir, '--depends', 't1', '--', 'Test yaz');
  assert.equal(add2.status, 0, add2.stderr);
  assert.match(add2.stdout, /t2/);

  const show = cli('ok', 'plan', 'show', '--dir', dir);
  assert.equal(show.status, 0, show.stderr);
  assert.match(show.stdout, /Giriş sayfası/);
  assert.match(show.stdout, /t1.*yapılacak.*codex.*API yaz/);
  assert.match(show.stdout, /hazır: t1/);

  const set = cli('ok', 'plan', 'set', 't1', '--dir', dir, '--status', 'done', '--note', 'doğrulandı');
  assert.equal(set.status, 0, set.stderr);
  const json = JSON.parse(cli('ok', 'plan', 'show', '--dir', dir, '--json').stdout);
  assert.equal(json.plan.tasks[0].status, 'done');
  assert.deepEqual(json.ready.map((t) => t.id), ['t2']);

  assert.match(cli('ok', 'plan', 'set', 't1', '--dir', dir, '--status', 'olmaz').stderr, /geçersiz durum/);
  assert.match(cli('ok', 'plan', 'init', '--dir', dir, '--', 'x').stderr, /plan zaten var/);
});

test('komut satırı: tire ile başlayan not sessizce kaybolmaz', () => {
  const { dir, cli } = setup();
  cli('ok', 'plan', 'init', '--dir', dir, '--', 'Hedef');
  cli('ok', 'plan', 'add', '--dir', dir, '--note', '--force kullanma', '--', 'Görev');
  const set = cli('ok', 'plan', 'set', 't1', '--dir', dir, '--note', '- testler geçti', '--status', 'done');
  assert.equal(set.status, 0, set.stderr);
  const set2 = cli('ok', 'plan', 'set', 't1', '--dir', dir, '--note', '-- iki tire');
  assert.equal(set2.status, 0, set2.stderr);
  const task = readPlan(dir).tasks[0];
  assert.equal(task.status, 'done');
  assert.deepEqual(task.notes, ['--force kullanma', '- testler geçti', '-- iki tire']);
});

test('komut satırı: run --task görevi başlatır, işçi bitince "doğrulanacak" yapar', winOnly, () => {
  const { dir, cli } = setup();
  cli('ok', 'plan', 'init', '--dir', dir, '--', 'hedef');
  cli('ok', 'plan', 'add', '--dir', dir, '--', 'API yaz');
  cli('ok', 'plan', 'add', '--dir', dir, '--', 'Hatalı iş');

  const ok = cli('session', 'run', 'codex', '--dir', dir, '--task', 't1', '--', 'API yaz');
  assert.equal(ok.status, 0, ok.stderr);
  const runId = ok.stderr.match(/\[izleme\] kimlik: (\S+)/)[1];
  let t1 = readPlan(dir).tasks[0];
  assert.equal(t1.status, 'review', 'başarılı işçi sonucu beyin doğrulayana kadar "review"');
  assert.deepEqual(t1.runs, [runId]);
  assert.deepEqual(t1.history.map((h) => h.status), ['doing', 'review']);
  assert.equal(t1.worker, 'codex', 'görevi alan işçi kaydedilir');

  const bad = cli('invalid', 'run', 'codex', '--dir', dir, '--task', 't2', '--', 'x');
  assert.equal(bad.status, 1);
  const t2 = readPlan(dir).tasks[1];
  assert.equal(t2.status, 'failed');
  assert.match(t2.history.at(-1).note, /geçersiz anahtar/);

  // --continue ile aynı göreve devam: önceki çalışmanın klasöründeki plan kullanılır.
  const cont = cli('session', 'run', 'codex', '--continue', runId, '--task', 't1', '--', 'devam');
  assert.equal(cont.status, 0, cont.stderr);
  t1 = readPlan(dir).tasks[0];
  assert.equal(t1.runs.length, 2);
});

test('komut satırı: worktree işçisi hatayla bitse de dalı plana yazılır (iş kaybolmasın)', winOnly, () => {
  // worktree için orkestra git'i de bulmalı (sahte CLI'lar yine tek AI CLI'ı).
  const gitDir = dirname(spawnSync('where', ['git'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]);
  const { dir, cli } = setup({ extraPath: `;${gitDir}` });
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'ilk');
  cli('ok', 'plan', 'init', '--dir', dir, '--', 'hedef');
  cli('ok', 'plan', 'add', '--dir', dir, '--', 'iş');
  const r = cli('write-fail', 'run', 'codex', '--dir', dir, '--write', '--worktree', '--task', 't1', '--', 'x');
  assert.equal(r.status, 1, r.stderr);
  const t1 = readPlan(dir).tasks[0];
  assert.equal(t1.status, 'failed');
  assert.match(t1.branch ?? '', /^orkestra\/codex-/, 'başarısız görevin dalı da kaydedilmeli');
  assert.equal(git('rev-parse', '--verify', '-q', t1.branch).status, 0, 'dal gerçekten var olmalı');
});

test('komut satırı: bilinmeyen görev ya da plan yoksa işçi başlatılmaz', winOnly, () => {
  const { dir, cli } = setup();
  const noPlan = cli('ok', 'run', 'codex', '--dir', dir, '--task', 't1', '--', 'x');
  assert.equal(noPlan.status, 2);
  assert.match(noPlan.stderr, /plan yok/);
  assert.doesNotMatch(noPlan.stderr, /\[izleme\]/);
  cli('ok', 'plan', 'init', '--dir', dir, '--', 'hedef');
  const unknown = cli('ok', 'run', 'codex', '--dir', dir, '--task', 't5', '--', 'x');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /bilinmeyen görev: t5/);
  assert.doesNotMatch(unknown.stderr, /\[izleme\]/);
});

// --continue + --worktree: devam oturumu işçinin dalında, aynı geçici yolda sürer (G-1, G-2, G-5, G-6).
test('komut satırı: worktree çalışmasının devamı aynı dalda ve aynı yolda yapılır', winOnly, () => {
  const gitDir = dirname(spawnSync('where', ['git'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]);
  const { dir, cli } = setup({ extraPath: `;${gitDir}` });
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'ilk');
  cli('ok', 'plan', 'init', '--dir', dir, '--', 'hedef');
  cli('ok', 'plan', 'add', '--dir', dir, '--', 'iş');
  process.env.FAKE_FILE = 'bir.txt';
  const first = cli('write-session', 'run', 'codex', '--dir', dir, '--write', '--worktree', '--task', 't1', '--', 'ilk');
  assert.equal(first.status, 0, first.stderr);
  const id = first.stderr.match(/\[izleme\] kimlik: (\S+)/)[1];
  const branch = first.stderr.match(/\[worktree\] dal: (\S+)/)[1];
  const cwd1 = first.stdout.match(/cwd: (.+)/)[1].trim();

  process.env.FAKE_FILE = 'iki.txt';
  const next = cli('write-session', 'run', 'codex', '--continue', id, '--write', '--worktree', '--task', 't1', '--', 'devam');
  delete process.env.FAKE_FILE;
  assert.equal(next.status, 0, next.stderr);
  assert.equal(next.stdout.match(/cwd: (.+)/)[1].trim(), cwd1, 'oturum aynı yolda sürer');
  assert.ok(next.stderr.includes(`[worktree] dal: ${branch} `), 'aynı dal bildirilir');
  assert.match(next.stderr, /birleştirmek için: git -C .* merge --no-ff orkestra\//);
  assert.equal(git('show', `${branch}:bir.txt`).status, 0);
  assert.equal(git('show', `${branch}:iki.txt`).status, 0, 'yeni değişiklik aynı dalda');
  assert.equal(git('rev-list', '--count', `main..${branch}`).stdout.trim(), '2', 'iki commit');
  assert.equal(git('status', '--porcelain').stdout.split('\n').filter((l) => l && !l.includes('.orkestra')).length, 0, 'ana klasör temiz');
  assert.equal(readPlan(dir).tasks[0].branch, branch, 'plan aynı dalı yazar');

  // G-5: dal ana klasörde checkout ise reddedilir, görev değişmez.
  git('switch', '-q', branch);
  const before = readPlan(dir).tasks[0];
  const busy = cli('write-session', 'run', 'codex', '--continue', id, '--write', '--worktree', '--task', 't1', '--', 'x');
  assert.equal(busy.status, 2);
  assert.match(busy.stderr, /başka bir yerde checkout/);
  assert.doesNotMatch(busy.stderr, /\[izleme\] kimlik/, 'çalışma kaydı açılmaz');
  assert.deepEqual(readPlan(dir).tasks[0], before);
});

// Plan ↔ spec bağı (P-1…P-5).
test('komut satırı: plan add/set --criteria ve plan show ölçüt kapsaması', winOnly, () => {
  const { dir, cli } = setup();
  cli('ok', 'plan', 'init', '--dir', dir, '--', 'hedef');
  // Spec yokken: ölçüt kaydedilir, kapsama satırları çıkmaz, uyarı yoktur.
  const add1 = cli('ok', 'plan', 'add', '--dir', dir, '--criteria', 'G-1.1,G-1.2', '--', 'Kayıt');
  assert.equal(add1.status, 0, add1.stderr);
  assert.doesNotMatch(add1.stderr, /uyarı/);
  const noSpec = cli('ok', 'plan', 'show', '--dir', dir);
  assert.match(noSpec.stdout, /ÖLÇÜT/);
  assert.match(noSpec.stdout, /G-1\.1,G-1\.2/);
  assert.doesNotMatch(noSpec.stdout, /kapsanmayan|kanıtlanan/);

  assert.match(cli('ok', 'plan', 'add', '--dir', dir, '--criteria', 'xyz', '--', 'Kötü').stderr, /geçersiz ölçüt kimliği/);
  assert.equal(readPlan(dir).tasks.length, 1, 'geçersiz kimlikle görev eklenmez');

  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), 'G-1.1: a\nG-1.2: b\nG-2.1: c\n');
  // Spec'te olmayan kimlik: uyarı verir ama kaydeder.
  const add2 = cli('ok', 'plan', 'add', '--dir', dir, '--criteria', 'G-9.9', '--', 'Hayalet');
  assert.equal(add2.status, 0, add2.stderr);
  assert.match(add2.stderr, /uyarı.*G-9\.9/);
  const set = cli('ok', 'plan', 'set', 't1', '--dir', dir, '--status', 'done');
  assert.equal(set.status, 0, set.stderr);
  const setC = cli('ok', 'plan', 'set', 't2', '--dir', dir, '--criteria', 'G-2.1');
  assert.equal(setC.status, 0, setC.stderr);
  assert.equal(setC.stderr.includes('uyarı'), false);

  const show = cli('ok', 'plan', 'show', '--dir', dir);
  assert.match(show.stdout, /kapsanmayan ölçüt: yok/);
  assert.match(show.stdout, /bilinmeyen ölçüt: yok/);
  assert.match(show.stdout, /ölçüt kanıtlanan: 2\/3/);
  const json = JSON.parse(cli('ok', 'plan', 'show', '--dir', dir, '--json').stdout);
  assert.deepEqual(json.plan.tasks[0].criteria, ['G-1.1', 'G-1.2']);
  assert.deepEqual(json.coverage, { uncovered: [], unknown: [], proven: ['G-1.1', 'G-1.2'], total: 3 });
});

// Worktree işçisinin raporundaki kopya yolları proje klasörüne çevrilir; günlük ham kalır (L-1, L-3, L-6).
test('komut satırı: worktree raporundaki yollar proje klasörüne çevrilir, günlük değişmez', winOnly, () => {
  const gitDir = dirname(spawnSync('where', ['git'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]);
  const { dir, cli } = setup({ extraPath: `;${gitDir}` });
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'ilk');
  const r = cli('write-paths', 'run', 'codex', '--dir', dir, '--write', '--worktree', '--', 'x');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /orkestra-worktrees/, 'silinen kopyanın yolu raporda kalmaz');
  const fwd = dir.split(String.fromCharCode(92)).join('/');
  assert.ok(r.stdout.toLowerCase().includes(`](${fwd}/yeni.txt)`.toLowerCase()), 'markdown bağlantısı proje klasörüne işaret eder');
  assert.ok(r.stdout.toLowerCase().includes(`file:///${fwd}/yeni.txt:3:4`.toLowerCase()));
  assert.ok(r.stdout.toLowerCase().includes(`${dir}${String.fromCharCode(92)}yeni.txt`.toLowerCase()));
  assert.match(r.stdout, /başka: C:\/baska\/yer\/a\.js/, 'başka yollara dokunulmaz');
  assert.match(r.stderr, /yolları proje klasörüne çevrildi.*orkestra\/codex-/s);
  const log = readFileSync(r.stderr.match(/günlük: (.+)/)[1].trim(), 'utf8');
  assert.match(log, /orkestra-worktrees/, 'günlük işçinin ham çıktısıdır');
});

// plan verify (V-1…V-7).
test('komut satırı: plan verify doğrulanacak görevleri ölçüt kontrol listesiyle basar, planı değiştirmez', winOnly, () => {
  const { dir, cli } = setup();
  cli('ok', 'plan', 'init', '--dir', dir, '--', 'hedef');
  assert.match(cli('ok', 'plan', 'verify', '--dir', dir).stdout, /doğrulanacak görev yok/);
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), 'G-1.1: Kullanıcı kayıt olabilir\nG-1.2: Kısa şifre reddedilir\n');
  cli('ok', 'plan', 'add', '--dir', dir, '--criteria', 'G-1.1,G-1.2,G-9.9', '--', 'Kayıt');
  cli('ok', 'plan', 'add', '--dir', dir, '--', 'Ölçütsüz');
  cli('ok', 'plan', 'add', '--dir', dir, '--', 'Henüz değil');
  cli('ok', 'plan', 'set', 't1', '--dir', dir, '--status', 'review', '--note', 'işçi bitirdi');
  cli('ok', 'plan', 'set', 't2', '--dir', dir, '--status', 'review');
  const before = readFileSync(join(dir, '.orkestra', 'plan.json'), 'utf8');

  const out = cli('ok', 'plan', 'verify', '--dir', dir);
  assert.equal(out.status, 0, out.stderr);
  assert.ok(out.stdout.includes('t1 · Kayıt'));
  assert.ok(out.stdout.includes('[ ] G-1.1: Kullanıcı kayıt olabilir'));
  assert.ok(out.stdout.includes('[ ] G-1.2: Kısa şifre reddedilir'));
  assert.ok(out.stdout.includes("[ ] G-9.9 (spec'te yok)"));
  assert.ok(out.stdout.includes('işçi bitirdi'), 'notlar görünür');
  assert.match(out.stdout, /t2 · Ölçütsüz[\s\S]*ölçüt bağlı değil/);
  assert.doesNotMatch(out.stdout, /Henüz değil/, 'review olmayan görev listelenmez');
  assert.equal(readFileSync(join(dir, '.orkestra', 'plan.json'), 'utf8'), before, 'plan değişmez');

  assert.ok(cli('ok', 'plan', 'verify', '--dir', dir, '--task', 't3').stdout.includes('t3 · Henüz değil'), '--task durumdan bağımsız');
  assert.match(cli('ok', 'plan', 'verify', '--dir', dir, '--task', 't99').stderr, /bilinmeyen görev/);
  const json = JSON.parse(cli('ok', 'plan', 'verify', '--dir', dir, '--json').stdout);
  assert.deepEqual(json.tasks.map((t) => t.id), ['t1', 't2']);
  assert.deepEqual(json.tasks[0].criteria[0], { id: 'G-1.1', text: 'Kullanıcı kayıt olabilir', inSpec: true });
});

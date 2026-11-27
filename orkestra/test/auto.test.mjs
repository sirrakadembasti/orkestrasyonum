import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brainPath, readBrain, startAuto, updateBrain, waitingText, withBrainLock } from '../src/auto.mjs';
import { initPlan, readPlan } from '../src/plan.mjs';
import { FAKE_CLI } from './helpers.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');
const project = () => mkdtempSync(join(tmpdir(), 'orkestra-auto-'));
const winOnly = { skip: process.platform !== 'win32' && 'shim testi Windows için' };

test('auto start: brain.json yazılır, plan yoksa açılır (O-1)', () => {
  const dir = project();
  const state = startAuto(dir, { goal: 'Not uygulaması', worker: 'claude', need: 'derin', maxSteps: 40 });
  assert.equal(brainPath(dir), join(dir, '.orkestra', 'brain.json'));
  assert.deepEqual(readBrain(dir), state);
  assert.equal(state.version, 1);
  assert.equal(state.goal, 'Not uygulaması');
  assert.deepEqual(state.brain, { worker: 'claude', need: 'derin' });
  assert.equal(state.stage, 'requirements');
  assert.equal(state.waiting, null);
  assert.deepEqual(state.approvals, {});
  assert.deepEqual(state.pending, { revise: null });
  assert.deepEqual(state.qa, [], 'soru-cevap geçmişi boş başlar');
  assert.deepEqual(state.specs, {}, 'auto henüz hiçbir spec yazmadı');
  assert.equal(state.steps, 0);
  assert.equal(state.maxSteps, 40);
  assert.deepEqual(state.log, []);
  assert.equal(readPlan(dir).goal, 'Not uygulaması', 'plan yoksa hedefle açılır');
});

test('auto start: var olan plana dokunmaz; ikinci start reddedilir (O-1)', () => {
  const dir = project();
  initPlan(dir, 'eski hedef');
  startAuto(dir, { goal: 'yeni hedef', worker: 'codex', need: 'normal', maxSteps: 10 });
  assert.equal(readPlan(dir).goal, 'eski hedef', 'mevcut plan bozulmaz');
  assert.throws(() => startAuto(dir, { goal: 'bir daha', worker: 'codex', need: 'normal', maxSteps: 10 }), /auto zaten var/);
  assert.equal(readBrain(dir).goal, 'yeni hedef');
});

test('auto start: boş hedef, geçersiz ihtiyaç ve adım sınırı reddedilir', () => {
  const dir = project();
  const base = { goal: 'x', worker: 'codex', need: 'derin', maxSteps: 40 };
  assert.throws(() => startAuto(dir, { ...base, goal: '  ' }), /hedef boş/);
  assert.throws(() => startAuto(dir, { ...base, need: 'çok' }), /geçersiz ihtiyaç/);
  assert.throws(() => startAuto(dir, { ...base, maxSteps: 0 }), /geçersiz adım sınırı/);
  assert.throws(() => startAuto(dir, { ...base, maxSteps: 'on' }), /geçersiz adım sınırı/);
  assert.ok(!existsSync(brainPath(dir)), 'hatalı başlatma dosya bırakmaz');
});

test('auto durumu: okunamayan proje açık hata verir; updateBrain atomik yazar (O-9)', () => {
  const dir = project();
  assert.throws(() => readBrain(dir), /auto yok/);
  startAuto(dir, { goal: 'x', worker: 'codex', need: 'derin', maxSteps: 5 });
  const before = readBrain(dir).updatedAt;
  const out = updateBrain(dir, (s) => { s.steps += 1; return 'tamam'; });
  assert.equal(out, 'tamam', 'fn dönüşü updateBrain dönüşüdür');
  assert.equal(readBrain(dir).steps, 1);
  assert.ok(readBrain(dir).updatedAt >= before);
  assert.deepEqual(readdirSync(join(dir, '.orkestra')).filter((f) => f.endsWith('.tmp')), [], 'geçici dosya kalmaz');
});

test('auto kilidi: canlı süreç tutuyorsa alınamaz, ölü sürecin kilidi bayat sayılır (O-9)', () => {
  const dir = project();
  startAuto(dir, { goal: 'x', worker: 'codex', need: 'derin', maxSteps: 5 });
  let inside = false;
  withBrainLock(dir, () => {
    inside = true;
    assert.throws(() => withBrainLock(dir, () => {}), /başka bir auto run çalışıyor/);
  });
  assert.ok(inside);
  assert.ok(!existsSync(join(dir, '.orkestra', 'brain.lock')), 'iş bitince kilit kalkar');
  // Ölü süreç: kısa ömürlü bir çocuğun kimliği.
  const dead = spawnSync(process.execPath, ['-e', '0']).pid;
  writeFileSync(join(dir, '.orkestra', 'brain.lock'), String(dead));
  assert.equal(withBrainLock(dir, () => 'alındı'), 'alındı');
  // Fonksiyon hata verse de kilit kalkar.
  assert.throws(() => withBrainLock(dir, () => { throw new Error('patladı'); }), /patladı/);
  assert.ok(!existsSync(join(dir, '.orkestra', 'brain.lock')));
});

test('auto durum metni: bekleme türleri okunur anlatılır (O-10)', () => {
  assert.match(waitingText(null), /auto run ile sürdür/);
  assert.match(waitingText({ type: 'approval', stage: 'design' }), /onay bekliyor: design.*auto approve design/);
  assert.match(waitingText({ type: 'answer', question: 'Kim kullanacak?' }), /cevap bekliyor: Kim kullanacak\?.*auto answer/);
  assert.match(waitingText({ type: 'error', message: 'şema hatalı' }), /hata: şema hatalı/);
});

// Komut satırı: PATH'te yalnızca sahte "codex" var; gerçek bir AI CLI'ına ulaşılamaz.
function setup() {
  const bin = mkdtempSync(join(tmpdir(), 'orkestra-bin-'));
  copyFileSync(FAKE_CLI, join(bin, 'fake.js'));
  writeFileSync(join(bin, 'package.json'), '{"type":"module"}');
  writeFileSync(join(bin, 'codex.cmd'), '@echo off\r\nnode "%dp0%\\fake.js" %*\r\n');
  const home = mkdtempSync(join(tmpdir(), 'orkestra-home-'));
  const dir = project();
  const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8', env: { ...process.env, PATH: bin, Path: bin, ORKESTRA_HOME: home },
  });
  return { dir, cli, bin };
}

test('komut satırı: auto start ve auto status', winOnly, () => {
  const { dir, cli } = setup();
  const start = cli('auto', 'start', '--dir', dir, '--brain', 'codex', '--', 'Giriş yapılan bir not uygulaması');
  assert.equal(start.status, 0, start.stderr);
  assert.match(start.stdout, /auto başlatıldı/);
  assert.match(start.stdout, /auto run/);
  const state = readBrain(dir);
  assert.equal(state.goal, 'Giriş yapılan bir not uygulaması');
  assert.deepEqual(state.brain, { worker: 'codex', need: 'derin' }, 'varsayılan ihtiyaç derin');
  assert.equal(state.maxSteps, 40);

  const status = cli('auto', 'status', '--dir', dir);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /hedef: Giriş yapılan bir not uygulaması/);
  assert.match(status.stdout, /beyin: codex \(derin\)/);
  assert.match(status.stdout, /aşama: requirements/);
  assert.match(status.stdout, /adım: 0\/40/);
  assert.match(status.stdout, /auto run ile sürdür/);
  assert.deepEqual(JSON.parse(cli('auto', 'status', '--dir', dir, '--json').stdout), state);

  assert.match(cli('auto', 'start', '--dir', dir, '--brain', 'codex', '--', 'bir daha').stderr, /auto zaten var/);
});

test('komut satırı: auto start --need ve --max-steps değerlerini alır', winOnly, () => {
  const { dir, cli } = setup();
  assert.equal(cli('auto', 'start', '--dir', dir, '--brain', 'codex', '--need', 'normal', '--max-steps', '12', '--', 'hedef').status, 0);
  const state = readBrain(dir);
  assert.deepEqual(state.brain, { worker: 'codex', need: 'normal' });
  assert.equal(state.maxSteps, 12);
});

test('komut satırı: auto start hazır olmayan beyin işçisini reddeder, dosya bırakmaz (O-1)', winOnly, () => {
  const { dir, cli } = setup();
  assert.match(cli('auto', 'start', '--dir', dir, '--brain', 'claude', '--', 'x').stderr, /claude kurulu değil/);
  assert.match(cli('auto', 'start', '--dir', dir, '--brain', 'yok-boyle-isci', '--', 'x').stderr, /Bilinmeyen işçi/);
  assert.match(cli('auto', 'start', '--dir', dir, '--', 'x').stderr, /--brain/);
  assert.match(cli('auto', 'start', '--dir', dir, '--brain', 'codex').stderr, /hedef boş/i);
  assert.ok(!existsSync(brainPath(dir)));
  assert.ok(!existsSync(join(dir, '.orkestra', 'plan.json')), 'reddedilen başlatma plan da açmaz');

  const config = join(mkdtempSync(join(tmpdir(), 'orkestra-cfg-')), 'orkestra.config.json');
  writeFileSync(config, JSON.stringify({ disabled: ['codex'] }));
  const off = spawnSync(process.execPath, [BIN, 'auto', 'start', '--dir', dir, '--brain', 'codex', '--', 'x'], {
    encoding: 'utf8', env: { ...process.env, PATH: '', Path: '', ORKESTRA_CONFIG: config },
  });
  assert.match(off.stderr, /codex pasif/);
});

test('komut satırı: auto status ve bilinmeyen alt komut açık hata verir', winOnly, () => {
  const { dir, cli } = setup();
  assert.match(cli('auto', 'status', '--dir', dir).stderr, /auto yok/);
  assert.match(cli('auto', 'olmaz', '--dir', dir).stderr, /Bilinmeyen auto komutu: olmaz/);
});

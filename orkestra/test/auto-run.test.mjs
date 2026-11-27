import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { answerAuto, readBrain, runAuto, startAuto, updateBrain } from '../src/auto.mjs';
import { buildPrompt, parseBrainReply } from '../src/brain-prompt.mjs';
import { FAKE_CLI } from './helpers.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');
const winOnly = { skip: process.platform !== 'win32' && 'shim testi Windows için' };
const FENCE = '```';

// Beynin cevabı: serbest metin + tek bir json bloğu.
const reply = (summary, actions) => `Düşündüm.\n${FENCE}json\n${JSON.stringify({ summary, actions })}\n${FENCE}\n`;
const SPEC = '# Gereksinim\n\nG-1.1: Kullanıcı kayıt olabilir\nG-1.2: Kısa şifre reddedilir\n';
const writeSpec = (content = SPEC, stage = 'requirements') => ({ type: 'write_spec', stage, content });
const ask = (question) => ({ type: 'ask_user', question });

function begin({ maxSteps = 40 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-auto-'));
  startAuto(dir, { goal: 'Not uygulaması', worker: 'codex', need: 'derin', maxSteps });
  return dir;
}

// Sahte beyin: sırayla hazır cevap verir ve aldığı prompt'ları kaydeder.
function fakeBrain(replies) {
  const calls = [];
  const call = async ({ prompt }) => {
    calls.push(prompt);
    const next = replies[calls.length - 1];
    return typeof next === 'object' && next.status ? next : { status: 'ok', output: next, runId: `run-${calls.length}` };
  };
  return { call, calls };
}

test('cevap ayrıştırma: son json bloğu alınır; blok ya da şema yoksa açık hata (O-4)', () => {
  const two = `${FENCE}json\n{"summary":"eski","actions":[]}\n${FENCE}\naraya yazı\n${FENCE}json\n{"summary":"yeni","actions":[{"type":"ask_user","question":"?"}]}\n${FENCE}`;
  assert.deepEqual(parseBrainReply(two), { summary: 'yeni', actions: [{ type: 'ask_user', question: '?' }] });
  assert.equal(parseBrainReply(reply(undefined, [ask('s')])).summary, '', 'özet yoksa boş');
  assert.throws(() => parseBrainReply('json bloğu yok'), /json bloğu yok/);
  assert.throws(() => parseBrainReply(`${FENCE}json\n{bozuk\n${FENCE}`), /geçerli JSON değil/);
  assert.throws(() => parseBrainReply(`${FENCE}json\n{"summary":"x"}\n${FENCE}`), /actions/);
  assert.throws(() => parseBrainReply(`${FENCE}json\n{"actions":[{"question":"x"}]}\n${FENCE}`), /type/);
});

test('prompt: hedef, aşama talimatı, cevap biçimi, soru-cevap geçmişi ve hata içerir (O-3)', () => {
  const dir = begin();
  const state = readBrain(dir);
  state.qa = [{ q: 'Kim kullanacak?', a: 'Öğrenciler' }];
  const p = buildPrompt(state, { dir, error: 'belgede ölçüt yok' });
  assert.ok(p.includes('Not uygulaması'), 'hedef');
  assert.ok(p.includes('requirements'), 'aşama');
  assert.ok(p.includes('G-2.3'), 'ölçüt biçimi örneği');
  assert.ok(p.includes(`${FENCE}json`), 'cevap biçimi');
  assert.ok(p.includes('write_spec') && p.includes('ask_user'), 'izinli eylemler');
  assert.ok(p.includes('Kim kullanacak?') && p.includes('Öğrenciler'), 'soru-cevap geçmişi');
  assert.ok(p.includes('belgede ölçüt yok'), 'önceki cevabın hatası');
  assert.ok(p.includes('komut çalıştırma') || p.includes('dosya yazma'), 'beyin yalnızca karar verir');
});

test('requirements: write_spec belgeyi yazar, onay bekler, günlüğe kaydeder (O-3, O-4, O-5)', async () => {
  const dir = begin();
  const brain = fakeBrain([reply('Belgeyi yazdım', [writeSpec()])]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(readFileSync(join(dir, 'docs', 'spec', 'requirements.md'), 'utf8'), SPEC);
  assert.deepEqual(state.waiting, { type: 'approval', stage: 'requirements' });
  assert.equal(state.steps, 1);
  assert.deepEqual(state.log.map((e) => [e.stage, e.summary, e.actions, e.run]), [['requirements', 'Belgeyi yazdım', ['write_spec'], 'run-1']]);
  assert.deepEqual(readBrain(dir), state, 'durum diske yazıldı');
  assert.equal(brain.calls.length, 1);
});

test('requirements: ask_user döngüyü durdurur; cevap verilince soru-cevap geçmişiyle devam eder (O-6)', async () => {
  const dir = begin();
  const brain = fakeBrain([reply('Soru var', [ask('Kim kullanacak?')]), reply('Yazdım', [writeSpec()])]);
  let state = await runAuto(dir, { call: brain.call });
  assert.deepEqual(state.waiting, { type: 'answer', question: 'Kim kullanacak?' });
  assert.deepEqual(state.qa, [{ q: 'Kim kullanacak?', a: null }]);
  assert.equal(brain.calls.length, 1, 'cevap gelmeden beyin tekrar çağrılmaz');
  // Bekleme varken run beyni çağırmaz.
  await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 1);

  state = answerAuto(dir, 'Öğrenciler kullanacak');
  assert.equal(state.waiting, null);
  assert.deepEqual(state.qa, [{ q: 'Kim kullanacak?', a: 'Öğrenciler kullanacak' }]);
  state = await runAuto(dir, { call: brain.call });
  assert.ok(brain.calls[1].includes('Öğrenciler kullanacak'), 'cevap bir sonraki prompt\'ta');
  assert.deepEqual(state.waiting, { type: 'approval', stage: 'requirements' });
  assert.equal(state.steps, 2);
});

test('cevap verme: yalnızca cevap beklerken kabul edilir, boş cevap reddedilir', async () => {
  const dir = begin();
  assert.throws(() => answerAuto(dir, 'x'), /cevap beklenmiyor/);
  await runAuto(dir, { call: fakeBrain([reply('s', [ask('Soru?')])]).call });
  assert.throws(() => answerAuto(dir, '   '), /cevap boş/);
  assert.equal(readBrain(dir).waiting.type, 'answer', 'boş cevap durumu değiştirmez');
});

test('geçersiz cevap: tek düzeltme adımı yapılır ve hata beyne gösterilir (O-4)', async () => {
  const dir = begin();
  const brain = fakeBrain(['json bloğu olmayan cevap', reply('Düzelttim', [writeSpec()])]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 2);
  assert.ok(brain.calls[1].includes('json bloğu yok'), 'ikinci prompt ilk cevabın hatasını söyler');
  assert.deepEqual(state.waiting, { type: 'approval', stage: 'requirements' });
  assert.equal(state.steps, 2);
  assert.match(state.log[0].summary, /geçersiz cevap/);
});

test('geçersiz cevap iki kez gelirse döngü hatayla durur (O-4)', async () => {
  const dir = begin();
  const brain = fakeBrain(['hatalı 1', 'hatalı 2', reply('asla çağrılmaz', [writeSpec()])]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 2, 'üçüncü çağrı yok');
  assert.equal(state.waiting.type, 'error');
  assert.match(state.waiting.message, /beyin cevabı geçersiz.*json bloğu yok/);
  assert.ok(!existsSync(join(dir, 'docs', 'spec', 'requirements.md')));
});

test('eylem doğrulama: ölçütsüz belge, izinsiz eylem, karışık eylem ve yanlış aşama reddedilir (O-4)', async () => {
  const cases = [
    [[writeSpec('# Başlık\nMetin var ama ölçüt yok\n')], /ölçüt/],
    [[{ type: 'dispatch', worker: 'codex' }], /izinsiz eylem: dispatch/],
    [[ask('Soru?'), writeSpec()], /ask_user tek başına/],
    [[writeSpec(SPEC, 'design')], /aşama.*requirements/],
    [[writeSpec('  ')], /içerik boş/],
    [[ask(' ')], /soru boş/],
    [[], /eylem yok/],
  ];
  for (const [actions, pattern] of cases) {
    const dir = begin();
    const brain = fakeBrain([reply('s', actions), reply('s', actions)]);
    const state = await runAuto(dir, { call: brain.call });
    assert.equal(state.waiting.type, 'error', JSON.stringify(actions));
    assert.match(state.waiting.message, pattern, JSON.stringify(actions));
    assert.ok(!existsSync(join(dir, 'docs', 'spec', 'requirements.md')), 'geçersiz eylem dosya yazmaz');
  }
});

test('beyin işçisi başarısız olursa düzeltme denenmez, hata beklemesi olur (O-3)', async () => {
  const dir = begin();
  const brain = fakeBrain([{ status: 'timeout', output: '', runId: 'run-1' }]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 1);
  assert.equal(state.waiting.type, 'error');
  assert.match(state.waiting.message, /beyin işçisi başarısız: zaman aşımı/);
});

test('adım sınırı: aşılırsa beyin çağrılmaz, hata beklemesi olur (O-4)', async () => {
  const dir = begin({ maxSteps: 1 });
  const brain = fakeBrain(['hatalı', reply('s', [writeSpec()])]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 1, 'düzeltme adımı sınırı aşacağı için yapılmaz');
  assert.match(state.waiting.message, /adım sınırı \(1\)/);
});

test('mevcut spec dosyası auto\'ya ait değilse ezilmez, beyin çağrılmaz', async () => {
  const dir = begin();
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), 'G-1.1: kullanıcının kendi yazdığı spec\n');
  const brain = fakeBrain([reply('s', [writeSpec()])]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 0);
  assert.match(state.waiting.message, /requirements\.md zaten var ve auto'ya ait değil/);
  assert.equal(readFileSync(join(dir, 'docs', 'spec', 'requirements.md'), 'utf8'), 'G-1.1: kullanıcının kendi yazdığı spec\n');
});

test('desteklenmeyen aşama: açık hata, beyin çağrılmaz', async () => {
  const dir = begin();
  updateBrain(dir, (s) => { s.stage = 'execute'; });
  const brain = fakeBrain([]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 0);
  assert.match(state.waiting.message, /execute aşaması henüz desteklenmiyor/);
});

test('auto run süresince kilit tutulur, bitince bırakılır; ikinci run reddedilir (O-9)', async () => {
  const dir = begin();
  const lock = join(dir, '.orkestra', 'brain.lock');
  let during = null;
  let second = null;
  const call = async () => {
    during = existsSync(lock);
    second = await runAuto(dir, { call: async () => ({ status: 'ok', output: '' }) }).catch((e) => e.message);
    return { status: 'ok', output: reply('s', [writeSpec()]), runId: 'r' };
  };
  await runAuto(dir, { call });
  assert.equal(during, true);
  assert.match(second, /başka bir auto run çalışıyor/);
  assert.equal(existsSync(lock), false);
});

test('onStep: her beyin adımı kullanıcıya bildirilir (O-3)', async () => {
  const dir = begin();
  const seen = [];
  await runAuto(dir, { call: fakeBrain(['hatalı', reply('Yazdım', [writeSpec()])]).call, onStep: (e) => seen.push(e.summary) });
  assert.equal(seen.length, 2);
  assert.match(seen[0], /geçersiz cevap/);
  assert.equal(seen[1], 'Yazdım');
});

// Uçtan uca: PATH'teki sahte "codex" beyin görevi görür; gerçek AI'a ulaşılamaz.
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
  return { dir, cli, script, home };
}

test('komut satırı: auto run soru sorar, auto answer cevaplar, auto run belgeyi yazıp onay bekler', winOnly, () => {
  const { dir, cli, script, home } = cliSetup();
  writeFileSync(script, JSON.stringify([reply('Soru var', [ask('Kim kullanacak?')]), reply('Belgeyi yazdım', [writeSpec()])]));
  assert.equal(cli('auto', 'start', '--dir', dir, '--brain', 'codex', '--', 'Not uygulaması').status, 0);

  const first = cli('auto', 'run', '--dir', dir);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /cevap bekliyor: Kim kullanacak\?/);
  assert.match(first.stderr, /\[auto\] adım 1.*Soru var/);

  assert.match(cli('auto', 'answer', '--dir', dir).stderr, /cevap boş/);
  assert.equal(cli('auto', 'answer', '--dir', dir, '--', 'Öğrenciler kullanacak').status, 0);
  const second = cli('auto', 'run', '--dir', dir);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /onay bekliyor: requirements/);
  assert.equal(readFileSync(join(dir, 'docs', 'spec', 'requirements.md'), 'utf8'), SPEC);

  const status = cli('auto', 'status', '--dir', dir);
  assert.match(status.stdout, /adım: 2\/40/);
  assert.match(status.stdout, /\[requirements\] Belgeyi yazdım/);
  // Beyin çağrıları çalışma kaydına düşer ve salt okunur çalışır.
  const runs = JSON.parse(cli('runs', '--json').stdout);
  assert.equal(runs.filter((r) => r.worker === 'codex').length, 2);
  assert.ok(runs.every((r) => r.access === 'okuma'), 'beyin hep salt okunur');
  assert.ok(home);
});

test('komut satırı: auto run hata beklemesinde 1 ile çıkar, nedeni yazar', winOnly, () => {
  const { dir, cli, script } = cliSetup();
  writeFileSync(script, JSON.stringify(['hatalı 1', 'hatalı 2']));
  cli('auto', 'start', '--dir', dir, '--brain', 'codex', '--', 'Hedef');
  const r = cli('auto', 'run', '--dir', dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /hata: beyin cevabı geçersiz/);
  assert.match(cli('auto', 'run', '--dir', dir).stdout, /hata: beyin cevabı geçersiz/, 'hata beklemesi sürer');
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { approveAuto, readBrain, reviseAuto, runAuto, startAuto, withBrainLock } from '../src/auto.mjs';
import { buildPrompt } from '../src/brain-prompt.mjs';
import { FAKE_CLI } from './helpers.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');
const winOnly = { skip: process.platform !== 'win32' && 'shim testi Windows için' };
const FENCE = '```';

const reply = (summary, actions) => `Tamam.\n${FENCE}json\n${JSON.stringify({ summary, actions })}\n${FENCE}\n`;
const REQ = '# Gereksinim\n\nG-1.1: Kullanıcı kayıt olabilir\nG-1.2: Kısa şifre reddedilir\n';
const DES = '# Tasarım\n\n## Kayıt ekranı\nAlan: kullanıcı adı. Hizmet ettiği ölçüt: G-1.1\n';
const writeSpec = (stage, content) => ({ type: 'write_spec', stage, content });

function fakeBrain(replies) {
  const calls = [];
  const call = async ({ prompt }) => {
    calls.push(prompt);
    return { status: 'ok', output: replies[calls.length - 1], runId: `run-${calls.length}` };
  };
  return { call, calls };
}

// requirements belgesi yazılmış ve onay bekleyen bir proje.
async function atRequirementsApproval() {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-auto-'));
  startAuto(dir, { goal: 'Not uygulaması', worker: 'codex', need: 'derin', maxSteps: 40 });
  await runAuto(dir, { call: fakeBrain([reply('Gereksinim', [writeSpec('requirements', REQ)])]).call });
  return dir;
}

test('approve: bekleyen aşamayı onaylar, kaydeder ve sonraki aşamaya geçirir (O-2, O-5)', async () => {
  const dir = await atRequirementsApproval();
  const state = approveAuto(dir, 'requirements', { note: 'iyi görünüyor' });
  assert.equal(state.stage, 'design');
  assert.equal(state.waiting, null);
  assert.equal(state.approvals.requirements.note, 'iyi görünüyor');
  assert.match(state.approvals.requirements.at, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(readBrain(dir), state, 'diske yazıldı');
  assert.equal(approveAuto(await atRequirementsApproval(), 'requirements').approvals.requirements.note, null, 'not isteğe bağlı');
});

test('approve: onay beklenmiyorsa, aşama tutmuyorsa ya da aşama bilinmiyorsa reddedilir; onaysız aşama atlanmaz (O-2)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-auto-'));
  startAuto(dir, { goal: 'x', worker: 'codex', need: 'derin', maxSteps: 40 });
  assert.throws(() => approveAuto(dir, 'requirements'), /onay beklenmiyor/);
  const waiting = await atRequirementsApproval();
  assert.throws(() => approveAuto(waiting, 'design'), /requirements için onay bekleniyor.*design/);
  assert.throws(() => approveAuto(waiting, 'tasks'), /requirements için onay bekleniyor/, 'aşama atlanamaz');
  assert.throws(() => approveAuto(waiting, 'olmaz'), /bilinmeyen aşama: olmaz/);
  assert.equal(readBrain(waiting).stage, 'requirements', 'reddedilen onay durumu değiştirmez');
  approveAuto(waiting, 'requirements');
  assert.throws(() => approveAuto(waiting, 'requirements'), /onay beklenmiyor/, 'onaylanan aşamaya geri dönülmez');
});

test('approve ve revise: auto run sürerken reddedilir', async () => {
  const dir = await atRequirementsApproval();
  withBrainLock(dir, () => {
    assert.throws(() => approveAuto(dir, 'requirements'), /auto run çalışıyor/);
    assert.throws(() => reviseAuto(dir, 'requirements', 'not'), /auto run çalışıyor/);
  });
  assert.equal(approveAuto(dir, 'requirements').stage, 'design', 'kilit kalkınca olur');
});

test('revise: notu kaydeder, aynı aşamada kalır; beyin notla ve mevcut belgeyle yeniden yazar (O-5)', async () => {
  const dir = await atRequirementsApproval();
  assert.throws(() => reviseAuto(dir, 'requirements', '  '), /düzeltme notu boş/);
  assert.throws(() => reviseAuto(dir, 'design', 'x'), /requirements için onay bekleniyor/);
  const state = reviseAuto(dir, 'requirements', 'Kayıt için e-posta da gereksin');
  assert.equal(state.stage, 'requirements');
  assert.equal(state.waiting, null);
  assert.equal(state.pending.revise, 'Kayıt için e-posta da gereksin');
  assert.deepEqual(state.approvals, {}, 'revise onay sayılmaz');

  const revised = `${REQ}G-1.3: E-posta adresi gerekir\n`;
  const brain = fakeBrain([reply('Düzelttim', [writeSpec('requirements', revised)])]);
  const after = await runAuto(dir, { call: brain.call });
  assert.ok(brain.calls[0].includes('Kayıt için e-posta da gereksin'), 'not prompt\'ta');
  assert.ok(brain.calls[0].includes('G-1.2: Kısa şifre reddedilir'), 'mevcut belge prompt\'ta');
  assert.equal(readFileSync(join(dir, 'docs', 'spec', 'requirements.md'), 'utf8'), revised, 'auto kendi belgesinin üstüne yazabilir');
  assert.equal(after.pending.revise, null, 'not tüketildi');
  assert.deepEqual(after.waiting, { type: 'approval', stage: 'requirements' });
});

test('design aşaması: onaylı gereksinimle çağrılır, design.md yazılır, onay bekler (O-2, O-4)', async () => {
  const dir = await atRequirementsApproval();
  approveAuto(dir, 'requirements');
  const brain = fakeBrain([reply('Tasarımı yazdım', [writeSpec('design', DES)])]);
  const state = await runAuto(dir, { call: brain.call });
  assert.ok(brain.calls[0].includes('G-1.1: Kullanıcı kayıt olabilir'), 'onaylı gereksinim prompt\'ta');
  assert.ok(brain.calls[0].includes('Aşama: design'));
  assert.ok(brain.calls[0].includes('ekran'), 'ekran taslakları talimatı');
  assert.equal(readFileSync(join(dir, 'docs', 'spec', 'design.md'), 'utf8'), DES);
  assert.deepEqual(state.waiting, { type: 'approval', stage: 'design' });
  assert.deepEqual(state.log.at(-1).actions, ['write_spec']);
  // Tasarım onaylanınca sıra tasks'a geçer.
  assert.equal(approveAuto(dir, 'design').stage, 'tasks');
});

test('design aşaması: ask_user serbest, başka aşamanın belgesi ve boş içerik reddedilir', async () => {
  const dir = await atRequirementsApproval();
  approveAuto(dir, 'requirements');
  const asking = await runAuto(dir, { call: fakeBrain([reply('Soru', [{ type: 'ask_user', question: 'Renk tercihi?' }])]).call });
  assert.deepEqual(asking.waiting, { type: 'answer', question: 'Renk tercihi?' });

  const dir2 = await atRequirementsApproval();
  approveAuto(dir2, 'requirements');
  const wrong = reply('s', [writeSpec('requirements', REQ)]);
  const bad = await runAuto(dir2, { call: fakeBrain([wrong, wrong]).call });
  assert.match(bad.waiting.message, /write_spec aşaması design olmalı/);
  assert.ok(!existsSync(join(dir2, 'docs', 'spec', 'design.md')));
});

test('design aşaması: kullanıcının kendi design.md dosyası ezilmez', async () => {
  const dir = await atRequirementsApproval();
  approveAuto(dir, 'requirements');
  writeFileSync(join(dir, 'docs', 'spec', 'design.md'), 'kullanıcının tasarımı\n');
  const brain = fakeBrain([]);
  const state = await runAuto(dir, { call: brain.call });
  assert.equal(brain.calls.length, 0);
  assert.match(state.waiting.message, /design\.md zaten var ve auto'ya ait değil/);
});

test('prompt: sonraki aşamalara onaylı önceki belgeler eklenir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-auto-'));
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), REQ);
  writeFileSync(join(dir, 'docs', 'spec', 'design.md'), DES);
  const base = { goal: 'x', qa: [], pending: { revise: null } };
  const design = buildPrompt({ ...base, stage: 'design' }, { dir });
  assert.ok(design.includes('Onaylı gereksinim belgesi') && design.includes('G-1.2'));
  const tasks = buildPrompt({ ...base, stage: 'tasks' }, { dir });
  assert.ok(tasks.includes('Onaylı gereksinim belgesi') && tasks.includes('Onaylı tasarım belgesi') && tasks.includes('Kayıt ekranı'));
  assert.ok(!buildPrompt({ ...base, stage: 'requirements' }, { dir }).includes('Onaylı gereksinim belgesi'));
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

test('komut satırı: requirements → approve → design → revise → design → approve', winOnly, () => {
  const { dir, cli, script } = cliSetup();
  writeFileSync(script, JSON.stringify([
    reply('Gereksinim', [writeSpec('requirements', REQ)]),
    reply('Tasarım', [writeSpec('design', DES)]),
    reply('Tasarım düzeltildi', [writeSpec('design', `${DES}Mobil: tek sütun. G-1.2\n`)]),
  ]));
  cli('auto', 'start', '--dir', dir, '--brain', 'codex', '--', 'Not uygulaması');
  assert.match(cli('auto', 'run', '--dir', dir).stdout, /onay bekliyor: requirements/);

  assert.match(cli('auto', 'approve', '--dir', dir).stderr, /aşama ver/);
  assert.match(cli('auto', 'approve', 'design', '--dir', dir).stderr, /requirements için onay bekleniyor/);
  const approve = cli('auto', 'approve', 'requirements', '--dir', dir, '--note', 'tamam');
  assert.equal(approve.status, 0, approve.stderr);
  assert.match(approve.stdout, /requirements onaylandı.*aşama: design/s);

  assert.match(cli('auto', 'run', '--dir', dir).stdout, /onay bekliyor: design/);
  assert.match(cli('auto', 'revise', 'design', '--dir', dir).stderr, /düzeltme notu boş/);
  const revise = cli('auto', 'revise', 'design', '--dir', dir, '--', 'Mobil görünümü de yaz');
  assert.equal(revise.status, 0, revise.stderr);
  assert.match(cli('auto', 'run', '--dir', dir).stdout, /onay bekliyor: design/);
  assert.match(readFileSync(join(dir, 'docs', 'spec', 'design.md'), 'utf8'), /Mobil: tek sütun/);

  const status = cli('auto', 'status', '--dir', dir);
  assert.match(status.stdout, /aşama: design/);
  assert.match(status.stdout, /onaylanan: requirements/);
  assert.equal(cli('auto', 'approve', 'design', '--dir', dir).status, 0);
  assert.match(cli('auto', 'status', '--dir', dir).stdout, /aşama: tasks[\s\S]*onaylanan: requirements, design/);
});

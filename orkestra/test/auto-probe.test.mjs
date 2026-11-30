import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { configAuto, readBrain, runAuto } from '../src/auto.mjs';
import { readPlan } from '../src/plan.mjs';
import { ASK, atReview, fakeBrain, merge, OPTS, reply, res, verify } from './auto-fixture.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');
process.env.ORKESTRA_SERVE_TIMEOUT_MS = '3000';
const probe = (checks = [{ path: '/', contains: 'Renk değiştir' }], o = {}) => ({ type: 'probe', task: 't1', checks, ...o });

// Sahte uygulama: sabit bir sayfa sunan küçük sunucu (projenin dışında, geçici klasörde).
const srvDir = mkdtempSync(join(tmpdir(), 'orkestra-srv-'));
const SRV = join(srvDir, 'srv.mjs');
writeFileSync(SRV, `import http from 'node:http';
http.createServer((q, r) => { if (q.url === '/yok') { r.statusCode = 404; r.end('bulunamadı'); return; } r.setHeader('content-type', 'text/html; charset=utf-8'); r.end('<h1>Renk değiştir</h1>'); }).listen(Number(process.argv[2]), '127.0.0.1');
`);
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const up = async (port) => { try { await fetch(`http://127.0.0.1:${port}/`); return true; } catch { return false; } };

async function configured(extra = {}) {
  const port = await freePort();
  const dir = atReview();
  configAuto(dir, { serveCmd: `node "${SRV}" ${port}`, serveUrl: `http://127.0.0.1:${port}`, ...extra });
  return { dir, port };
}
const run = (dir, replies) => runAuto(dir, { call: fakeBrain(replies).call, ...OPTS });

test('auto config --serve-cmd/--serve-url: yalnızca yerel adres kabul edilir, status gösterir (P-1)', async () => {
  const dir = atReview();
  assert.throws(() => configAuto(dir, { serveUrl: 'http://example.com' }), /localhost|127\.0\.0\.1/);
  assert.throws(() => configAuto(dir, { serveUrl: 'file:///a.html' }), /http/);
  assert.throws(() => configAuto(dir, { serveCmd: '  ' }), /serve-cmd boş/);
  const s = configAuto(dir, { serveCmd: 'npm start', serveUrl: 'http://localhost:3000' });
  assert.equal(s.serveCmd, 'npm start');
  assert.equal(s.serveUrl, 'http://localhost:3000');
  const cli = (...a) => spawnSync(process.execPath, [BIN, 'auto', ...a, '--dir', dir], { encoding: 'utf8', env: process.env });
  assert.equal(cli('config', '--serve-cmd', 'npm run dev', '--serve-url', 'http://127.0.0.1:5173').status, 0);
  assert.equal(readBrain(dir).serveCmd, 'npm run dev');
  assert.match(cli('status').stdout, /sunucu: npm run dev → http:\/\/127\.0\.0\.1:5173/);
});

test('probe doğrulama: ayar, birleşme, kontrol listesi ve sıra kuralları (P-2)', async () => {
  const bad = async (setup, actions, expected, merged = true) => {
    const dir = atReview();
    setup(dir);
    const first = merged ? [reply('b', [merge()]), reply('x', actions), reply('x', actions)] : [reply('x', actions), reply('x', actions)];
    const state = await run(dir, first);
    assert.equal(state.waiting.type, 'error');
    assert.match(state.waiting.message, expected);
  };
  await bad(() => {}, [probe()], /sunucu ayarı yok.*auto config.*serve-cmd/s);
  const ok = (dir) => configAuto(dir, { serveCmd: 'node -v', serveUrl: 'http://localhost:3000' });
  await bad(ok, [probe()], /birleşmemiş/, false);
  await bad(ok, [probe([])], /checks boş/);
  await bad(ok, [probe([{ path: 'index.html' }])], /path.*\/ ile başlamalı/);
  await bad(ok, [probe([{ path: '/', contains: 5 }])], /contains.*metin/);
  await bad(ok, [probe(), { type: 'plan_set', task: 't1', note: 'x' }], /probe.*son eylem/s);
  await bad(ok, [probe(undefined, { task: 't2' })], /t2.*review değil/s);
});

test('probe: sunucu başlatılır, kontroller yapılır, sonuç beyne gösterilir, sunucu kapatılır (P-3)', async () => {
  const { dir, port } = await configured();
  const brain = fakeBrain([reply('b', [merge()]), reply('p', [probe([{ path: '/', contains: 'Renk değiştir' }, { path: '/yok' }])]), ASK]);
  const state = await runAuto(dir, { call: brain.call, ...OPTS });
  const p = state.execute.probe;
  assert.equal(p.task, 't1');
  assert.equal(p.error ?? null, null);
  assert.equal(p.results.length, 2);
  assert.deepEqual([p.results[0].status, p.results[0].pass], [200, true]);
  assert.match(p.results[0].excerpt, /Renk değiştir/);
  assert.deepEqual([p.results[1].status, p.results[1].pass], [404, false], '404 yanıtı geçmez');
  assert.equal(p.head, (await import('./auto-fixture.mjs')).git(dir, 'rev-parse', 'HEAD'));
  assert.ok(state.log.some((e) => /probe t1/.test(e.summary)));
  assert.match(brain.calls[2], /Son probe sonucu/);
  assert.match(brain.calls[2], /\/yok.*404|404.*\/yok/s);
  assert.equal(await up(port), false, 'sunucu kapatılmış olmalı');
});

test('probe: contains bulunamazsa pass olmaz; sunucu hiç açılmazsa hata kaydedilir, döngü çökmez (P-4)', async () => {
  const { dir } = await configured();
  const s1 = await run(dir, [reply('b', [merge()]), reply('p', [probe([{ path: '/', contains: 'olmayan metin' }])]), ASK]);
  assert.equal(s1.execute.probe.results[0].pass, false);
  assert.equal(s1.execute.probe.results[0].found, false);

  const dir2 = atReview();
  configAuto(dir2, { serveCmd: 'node -e "setTimeout(() => {}, 100)"', serveUrl: `http://127.0.0.1:${await freePort()}` });
  const brain = fakeBrain([reply('b', [merge()]), reply('p', [probe()]), ASK]);
  const s2 = await runAuto(dir2, { call: brain.call, ...OPTS });
  assert.match(s2.execute.probe.error, /yanıt vermedi/);
  assert.equal(s2.waiting.type, 'answer', 'döngü sürer');
  assert.match(brain.calls[2], /yanıt vermedi/);
});

test('verify_result: probe türü pass yalnızca aynı görevin geçen probe sonucu varsa kabul edilir (P-5)', async () => {
  const withProbe = verify({ results: [res('G-1.1'), res('G-1.2', 'probe', 'pass', 'GET / 200, metin var')] });
  // probe yok
  const a = await configured();
  const noProbe = await run(a.dir, [reply('b', [merge()]), reply('d', [withProbe]), reply('d', [withProbe])]);
  assert.equal(noProbe.waiting.type, 'error');
  assert.match(noProbe.waiting.message, /probe.*çalıştırılmadı|probe sonucu yok/);
  // probe kırmızı
  const b = await configured();
  const failed = await run(b.dir, [reply('b', [merge()]), reply('p', [probe([{ path: '/', contains: 'olmayan' }])]), reply('d', [withProbe]), reply('d', [withProbe])]);
  assert.equal(failed.waiting.type, 'error');
  assert.match(failed.waiting.message, /probe.*geçmedi|probe.*kırmızı/);
  // probe yeşil
  const c = await configured();
  const good = await run(c.dir, [reply('b', [merge()]), reply('p', [probe()]), reply('d', [withProbe]), ASK]);
  assert.equal(good.waiting.type, 'answer');
  assert.equal(readPlan(c.dir).tasks[0].status, 'done');
});

test('execute prompt: probe eylemi yalnızca sunucu ayarı varken anlatılır (P-6)', async () => {
  const brain1 = fakeBrain([ASK]);
  await runAuto(atReview(), { call: brain1.call, ...OPTS });
  assert.ok(!brain1.calls[0].includes('"probe"'));
  const { dir } = await configured();
  const brain2 = fakeBrain([ASK]);
  await runAuto(dir, { call: brain2.call, ...OPTS });
  assert.ok(brain2.calls[0].includes('"probe"'));
});

test('probe: checks[].status beklenen kodu belirler (404 beklenen sayfa geçer), geçersiz status reddedilir (P-7)', async () => {
  const { dir } = await configured();
  const state = await run(dir, [reply('b', [merge()]), reply('p', [probe([{ path: '/yok', status: 404 }, { path: '/', status: 404 }, { path: '/', status: 200, contains: 'Renk' }])]), ASK]);
  assert.deepEqual(state.execute.probe.results.map((r) => r.pass), [true, false, true]);

  const dir2 = (await configured()).dir;
  const bad = await run(dir2, [reply('b', [merge()]), reply('p', [probe([{ path: '/', status: 'iyi' }])]), reply('p', [probe([{ path: '/', status: 99 }])])]);
  assert.equal(bad.waiting.type, 'error');
  assert.match(bad.waiting.message, /status.*100.*599|status.*tam sayı/s);
});

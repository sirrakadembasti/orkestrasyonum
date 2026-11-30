import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { configAuto, confirmAuto, readBrain, runAuto } from '../src/auto.mjs';
import { cleanMergedBranch } from '../src/auto-exec.mjs';
import { readPlan } from '../src/plan.mjs';
import { ASK, atReview, fakeBrain, git, merge, OPTS, reply, res, verify } from './auto-fixture.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'orkestra.mjs');
const branches = (dir) => git(dir, 'branch', '--list', 'orkestra/*');

test('dal temizliği kapalıyken (varsayılan) birleşen dal silinmez (C-1)', async () => {
  const dir = atReview();
  await runAuto(dir, { call: fakeBrain([reply('b', [merge()]), reply('d', [verify()]), ASK]).call, ...OPTS });
  assert.equal(readPlan(dir).tasks[0].status, 'done');
  assert.match(branches(dir), /orkestra\/codex-1/);
});

test('--clean-branches açıkken görev done olunca birleşmiş işçi dalı -d ile silinir, plandaki dal adı kalır, günlüğe yazılır (C-2)', async () => {
  const dir = atReview();
  configAuto(dir, { cleanBranches: true });
  const state = await runAuto(dir, { call: fakeBrain([reply('b', [merge()]), reply('d', [verify()]), ASK]).call, ...OPTS });
  assert.equal(branches(dir), '');
  assert.equal(readPlan(dir).tasks[0].branch, 'orkestra/codex-1');
  assert.ok(state.log.some((e) => /dal silindi: orkestra\/codex-1/.test(e.summary)));
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'orkestra-hedef/deneme');
  assert.ok(git(dir, 'branch', '--list', 'main'), 'main dokunulmaz');
});

test('kullanıcı doğrulamasıyla (auto confirm) done olan görevin dalı da temizlenir (C-3)', async () => {
  const dir = atReview();
  configAuto(dir, { cleanBranches: true });
  const v = verify({ results: [res('G-1.1'), res('G-1.2', 'user', 'pass', 'bak')], how: 'forma bak' });
  await runAuto(dir, { call: fakeBrain([reply('b', [merge()]), reply('d', [v])]).call, ...OPTS });
  assert.match(branches(dir), /orkestra\/codex-1/, 'confirm gelmeden dal durur');
  confirmAuto(dir, 't1');
  assert.equal(branches(dir), '');
});

test('cleanMergedBranch: birleşmemiş dal, orkestra/ olmayan dal ve çalışma dalı silinmez; hata atlanır (C-4)', () => {
  const dir = atReview();
  const log = [];
  // birleşmemiş: -d reddeder
  assert.match(cleanMergedBranch(dir, 'orkestra/codex-1'), /atlandı|silinemedi/);
  assert.match(branches(dir), /orkestra\/codex-1/);
  // orkestra/ ile başlamayan
  assert.match(cleanMergedBranch(dir, 'main'), /atlandı/);
  assert.ok(git(dir, 'branch', '--list', 'main'));
  // çalışma dalı (HEAD)
  assert.match(cleanMergedBranch(dir, 'orkestra-hedef/deneme'), /atlandı/);
  // olmayan dal
  assert.match(cleanMergedBranch(dir, 'orkestra/yok'), /atlandı|silinemedi/);
  assert.equal(log.length, 0);
});

test('auto config --clean-branches / --no-clean-branches ve status (C-5)', async () => {
  const dir = atReview();
  const cli = (...a) => spawnSync(process.execPath, [BIN, 'auto', ...a, '--dir', dir], { encoding: 'utf8', env: process.env });
  assert.equal(readBrain(dir).cleanBranches ?? false, false);
  assert.equal(cli('config', '--clean-branches').status, 0);
  assert.equal(readBrain(dir).cleanBranches, true);
  assert.match(cli('status').stdout, /dal temizliği: açık/);
  assert.equal(cli('config', '--no-clean-branches').status, 0);
  assert.equal(readBrain(dir).cleanBranches, false);
  assert.match(cli('status').stdout, /dal temizliği: kapalı/);
});

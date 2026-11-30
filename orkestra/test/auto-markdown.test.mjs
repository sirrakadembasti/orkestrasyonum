import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readBrain, runAuto, startAuto } from '../src/auto.mjs';
import { buildPrompt, parseBrainReply } from '../src/brain-prompt.mjs';

const FENCE = '```';
const FENCE4 = '````';

// Belge içinde taslak/kod blokları var: 3 ters tırnaklı çitleri bozmamalı.
const DOC = `# Tasarım\n\nG-1.1: Kullanıcı kayıt olabilir\n\n${FENCE}\n+--------+\n| Giriş  |\n+--------+\n${FENCE}\n\n${FENCE}json\n{ "ornek": true }\n${FENCE}\n\nSon satır\n`;
const jsonBlock = (actions, summary = 'özet') => `${FENCE}json\n${JSON.stringify({ summary, actions })}\n${FENCE}\n`;
const mdBlock = (text, fence = FENCE4) => `${fence}markdown\n${text}${fence}\n`;
const spec = (extra = {}) => ({ type: 'write_spec', stage: 'requirements', ...extra });

test('markdown bloğu: content yoksa write_spec içeriği bloktan gelir, içteki ``` blokları bozulmaz (M-1)', () => {
  const r = parseBrainReply(`Belgeyi yazdım.\n\n${mdBlock(DOC)}\n${jsonBlock([spec()])}`);
  assert.equal(r.actions[0].content, DOC);
});

test('markdown bloğu: içindeki ```json bloğu karar bloğu sayılmaz (M-1)', () => {
  const r = parseBrainReply(`${mdBlock(DOC)}\n${jsonBlock([spec()], 'gerçek')}`);
  assert.equal(r.summary, 'gerçek');
  assert.equal(r.actions[0].type, 'write_spec');
});

test('markdown bloğu varsa JSON content yerine o kullanılır; yalnız content da hâlâ kabul edilir (M-2)', () => {
  const both = parseBrainReply(`${mdBlock('# Blok\nG-1.1: a\n')}\n${jsonBlock([spec({ content: '# Dize\nG-1.1: b\n' })])}`);
  assert.equal(both.actions[0].content, '# Blok\nG-1.1: a\n');
  const only = parseBrainReply(jsonBlock([spec({ content: '# Dize\nG-1.1: b\n' })]));
  assert.equal(only.actions[0].content, '# Dize\nG-1.1: b\n');
});

test('markdown bloğu: 3 ters tırnaklı blok belge sayılmaz, çit uzunluğu eşleşmeli (M-1)', () => {
  const r = parseBrainReply(`${mdBlock('# Kısa\nG-1.1: a\n', FENCE)}\n${jsonBlock([spec()])}`);
  assert.equal(r.actions[0].content, undefined);
  const five = parseBrainReply(`${mdBlock(`${FENCE4}\niç\n${FENCE4}\n`, '`````')}\n${jsonBlock([spec()])}`);
  assert.equal(five.actions[0].content, `${FENCE4}\niç\n${FENCE4}\n`);
});

test('markdown bloğu yalnız write_spec eylemine uygulanır; ask_user dokunulmaz (M-1)', () => {
  const r = parseBrainReply(`${mdBlock('# Not\n')}\n${jsonBlock([{ type: 'ask_user', question: '1. Kim?' }])}`);
  assert.deepEqual(r.actions, [{ type: 'ask_user', question: '1. Kim?' }]);
});

test('prompt: write_spec için ayrı ````markdown bloğu istenir (M-3)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-md-'));
  startAuto(dir, { goal: 'Not uygulaması', worker: 'codex', need: 'derin', maxSteps: 40 });
  const p = buildPrompt(readBrain(dir), { dir });
  assert.ok(p.includes(`${FENCE4}markdown`), 'dört ters tırnaklı markdown bloğu');
  assert.ok(!p.includes('"content"'), 'JSON dizesi içeriği artık istenmez');
});

test('requirements: belge markdown bloğundan yazılır, dosya birebir aynıdır (M-1, M-4)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-md-'));
  startAuto(dir, { goal: 'Not uygulaması', worker: 'codex', need: 'derin', maxSteps: 40 });
  const call = async () => ({ status: 'ok', output: `${mdBlock(DOC)}\n${jsonBlock([spec()])}`, runId: 'r1' });
  const state = await runAuto(dir, { call });
  assert.equal(readFileSync(join(dir, 'docs', 'spec', 'requirements.md'), 'utf8'), DOC);
  assert.deepEqual(state.waiting, { type: 'approval', stage: 'requirements' });
  assert.equal(state.steps, 1);
});

test('blok da content de yoksa tek düzeltme adımı, hata markdown bloğunu söyler (M-4)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-md-'));
  startAuto(dir, { goal: 'Not uygulaması', worker: 'codex', need: 'derin', maxSteps: 40 });
  const prompts = [];
  const outputs = [jsonBlock([spec()]), `${mdBlock(DOC)}\n${jsonBlock([spec()])}`];
  const call = async ({ prompt }) => ({ status: 'ok', output: outputs[prompts.push(prompt) - 1], runId: `r${prompts.length}` });
  const state = await runAuto(dir, { call });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /markdown bloğu/);
  assert.deepEqual(state.waiting, { type: 'approval', stage: 'requirements' });
});

test('json bloğu: dize içindeki satır içi ``` (örn. dispatch prompt\'unda ```js) bloğu erken kapatmaz (M-3)', () => {
  const prompt = `README'ye TEK bir ${FENCE}js kod bloğu ekle, ${FENCE} ile kapat.`;
  const r = parseBrainReply(`Veriyorum.\n\n${jsonBlock([{ type: 'dispatch', task: 't2', worker: 'codex', prompt }], 'özet')}`);
  assert.equal(r.actions[0].prompt, prompt);
  assert.equal(r.summary, 'özet');
});

test('json bloğu: kapanış çiti ayrı satırda değilse eski davranış sürer (M-3)', () => {
  const r = parseBrainReply(`${FENCE}json {"summary":"s","actions":[{"type":"ask_user","question":"?"}]}${FENCE}`);
  assert.equal(r.actions[0].type, 'ask_user');
});

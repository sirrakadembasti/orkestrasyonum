import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { addTask, criteriaCoverage, initPlan, parseCriteria, planPath, readPlan, readyTasks, setTask, specCriteria, specCriterionTexts, updatePlan, verifyList } from '../src/plan.mjs';

const project = () => mkdtempSync(join(tmpdir(), 'orkestra-plan-'));

test('plan: proje içinde .orkestra/plan.json oluşturulur, ikinci kez oluşturulamaz', () => {
  const dir = project();
  const plan = initPlan(dir, 'Giriş sayfası yap');
  assert.equal(planPath(dir), join(dir, '.orkestra', 'plan.json'));
  assert.ok(existsSync(planPath(dir)));
  assert.equal(plan.goal, 'Giriş sayfası yap');
  assert.deepEqual(plan.tasks, []);
  assert.throws(() => initPlan(dir, 'başka'), /plan zaten var/);
  assert.throws(() => readPlan(project()), /plan yok/);
});

test('plan: görev eklenir, kimlik sırayla verilir, bağımlılık doğrulanır', () => {
  const dir = project();
  initPlan(dir, 'hedef');
  const t1 = updatePlan(dir, (p) => addTask(p, { title: 'API yaz', worker: 'codex' }));
  const t2 = updatePlan(dir, (p) => addTask(p, { title: 'Test yaz', depends: ['t1'] }));
  assert.equal(t1.id, 't1');
  assert.equal(t2.id, 't2');
  const plan = readPlan(dir);
  assert.deepEqual(plan.tasks.map((t) => [t.id, t.status, t.worker, t.depends]), [['t1', 'todo', 'codex', []], ['t2', 'todo', null, ['t1']]]);
  assert.throws(() => updatePlan(dir, (p) => addTask(p, { title: 'x', depends: ['t9'] })), /bilinmeyen görev: t9/);
  assert.throws(() => updatePlan(dir, (p) => addTask(p, { title: '' })), /başlık/);
});

test('plan: durum güncellenir, geçmiş tutulur, geçersiz durum reddedilir', () => {
  const dir = project();
  initPlan(dir, 'hedef');
  updatePlan(dir, (p) => addTask(p, { title: 'API yaz' }));
  updatePlan(dir, (p) => setTask(p, 't1', { status: 'doing', run: 'codex-1', note: 'başladı' }));
  updatePlan(dir, (p) => setTask(p, 't1', { status: 'review', branch: 'orkestra/codex-1' }));
  const t = readPlan(dir).tasks[0];
  assert.equal(t.status, 'review');
  assert.deepEqual(t.runs, ['codex-1']);
  assert.equal(t.branch, 'orkestra/codex-1');
  assert.deepEqual(t.history.map((h) => h.status), ['doing', 'review']);
  assert.equal(t.history[0].note, 'başladı');
  assert.throws(() => updatePlan(dir, (p) => setTask(p, 't1', { status: 'bitti-gibi' })), /geçersiz durum/);
  assert.throws(() => updatePlan(dir, (p) => setTask(p, 't7', { status: 'done' })), /bilinmeyen görev: t7/);
});

test('plan: hazır görevler yalnızca bağımlılıkları bitmiş "todo" görevlerdir', () => {
  const dir = project();
  initPlan(dir, 'hedef');
  for (const [title, depends] of [['a', []], ['b', ['t1']], ['c', []], ['d', ['t2', 't3']]]) {
    updatePlan(dir, (p) => addTask(p, { title, depends }));
  }
  assert.deepEqual(readyTasks(readPlan(dir)).map((t) => t.id), ['t1', 't3']);
  updatePlan(dir, (p) => setTask(p, 't1', { status: 'review' }));
  assert.deepEqual(readyTasks(readPlan(dir)).map((t) => t.id), ['t3'], '"doğrulanacak" bitmiş sayılmaz');
  updatePlan(dir, (p) => setTask(p, 't1', { status: 'done' }));
  updatePlan(dir, (p) => setTask(p, 't3', { status: 'done' }));
  assert.deepEqual(readyTasks(readPlan(dir)).map((t) => t.id), ['t2']);
});

test('plan: paralel güncellemeler kilitle sıraya girer, hiçbiri kaybolmaz', async () => {
  const dir = project();
  initPlan(dir, 'hedef');
  const url = new URL('../src/plan.mjs', import.meta.url).href;
  const code = `import { updatePlan, addTask } from ${JSON.stringify(url)}; updatePlan(process.argv[1], (p) => addTask(p, { title: process.argv[2] }));`;
  const one = (i) => new Promise((res, rej) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code, dir, `görev ${i}`], { stdio: 'ignore' });
    c.on('close', (codeExit) => (codeExit === 0 ? res() : rej(new Error(`çıkış ${codeExit}`))));
  });
  await Promise.all(Array.from({ length: 40 }, (_, i) => one(i)));
  const plan = JSON.parse(readFileSync(planPath(dir), 'utf8'));
  assert.equal(plan.tasks.length, 40);
  assert.deepEqual(plan.tasks.map((t) => t.id).sort(), Array.from({ length: 40 }, (_, i) => `t${i + 1}`).sort());
  assert.ok(!existsSync(planPath(dir) + '.lock'), 'kilit dosyası kalmamalı');
});

// Plan ↔ spec bağı: görevler karşıladıkları kabul ölçütlerinin kimliklerini yapısal olarak tutar.
test('ölçüt: kimlikler kırpılır, tekrarlar atılır, biçimi bozuk olan reddedilir (P-1)', () => {
  assert.deepEqual(parseCriteria('G-1.1, G-1.2 ,G-1.1'), ['G-1.1', 'G-1.2']);
  assert.deepEqual(parseCriteria(''), []);
  assert.throws(() => parseCriteria('G-1.1,xyz'), /geçersiz ölçüt kimliği: xyz/);
  assert.throws(() => parseCriteria('G1.1'), /geçersiz ölçüt kimliği/);
});

test('ölçüt: görev eklenirken ve set ile yazılır; set verilmezse değişmez, eski planlar boş sayılır (P-1, P-2, P-6)', () => {
  const dir = project();
  initPlan(dir, 'hedef');
  const t1 = updatePlan(dir, (p) => addTask(p, { title: 'Kayıt', criteria: ['G-1.1', 'G-1.2'] }));
  assert.deepEqual(t1.criteria, ['G-1.1', 'G-1.2']);
  const t2 = updatePlan(dir, (p) => addTask(p, { title: 'Giriş' }));
  assert.deepEqual(t2.criteria, []);
  updatePlan(dir, (p) => setTask(p, 't1', { note: 'not' }));
  assert.deepEqual(readPlan(dir).tasks[0].criteria, ['G-1.1', 'G-1.2'], 'criteria verilmezse değişmez');
  updatePlan(dir, (p) => setTask(p, 't1', { criteria: ['G-2.1'] }));
  assert.deepEqual(readPlan(dir).tasks[0].criteria, ['G-2.1'], 'verilen liste öncekini değiştirir');
  // criteria alanı olmayan eski plan hatasız okunur ve ölçütsüz sayılır.
  const old = { goal: 'x', tasks: [{ id: 't1', title: 'eski', status: 'done', depends: [], notes: [], runs: [] }] };
  assert.deepEqual(criteriaCoverage(old, ['G-1.1']).uncovered, ['G-1.1']);
});

test('ölçüt: requirements.md satırlarından kimlikler okunur; dosya yoksa null (P-4, P-5)', () => {
  const dir = project();
  assert.equal(specCriteria(dir), null);
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), [
    '# Gereksinim', '## G-1 Kayıt (başlık kimlik sayılmaz)',
    'G-1.1: Kullanıcı kayıt olabilir', '- G-1.2: Kısa şifre reddedilir', '**G-2.1**: Not eklenir', '* **G-2.2:** Not silinir',
    'Metin içinde G-9.9: geçen kimlik sayılmaz', 'G-1.1: tekrar eden satır',
  ].join('\n'));
  assert.deepEqual(specCriteria(dir), ['G-1.1', 'G-1.2', 'G-2.1', 'G-2.2']);
});

test('ölçüt: kapsanmayan, bilinmeyen ve kanıtlanan ölçütler hesaplanır (P-4)', () => {
  const dir = project();
  initPlan(dir, 'hedef');
  updatePlan(dir, (p) => {
    addTask(p, { title: 'a', criteria: ['G-1.1', 'G-1.2'] });
    addTask(p, { title: 'b', criteria: ['G-2.1', 'G-9.9'] });
    setTask(p, 't1', { status: 'done' });
    setTask(p, 't2', { status: 'review' });
  });
  const cov = criteriaCoverage(readPlan(dir), ['G-1.1', 'G-1.2', 'G-2.1', 'G-2.2']);
  assert.deepEqual(cov.uncovered, ['G-2.2']);
  assert.deepEqual(cov.unknown, ['G-9.9']);
  assert.deepEqual(cov.proven, ['G-1.1', 'G-1.2']);
  assert.equal(cov.total, 4);
});

// plan verify: doğrulanacak görevlerin ölçüt kontrol listesi (V-1…V-7).
const specDir = (lines) => {
  const dir = project();
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), lines.join('\n'));
  return dir;
};

test('doğrulama: spec ölçütlerinin metni okunur, kalın işaretler atılır, ilk satır alınır (V-3)', () => {
  const dir = specDir(['G-1.1: Kullanıcı kayıt olabilir', '- G-1.2: **Kısa** şifre reddedilir', '**G-2.1**: Not eklenir', '  devam satırı sayılmaz']);
  assert.deepEqual(specCriterionTexts(dir), { 'G-1.1': 'Kullanıcı kayıt olabilir', 'G-1.2': 'Kısa şifre reddedilir', 'G-2.1': 'Not eklenir' });
  assert.deepEqual(specCriteria(dir), ['G-1.1', 'G-1.2', 'G-2.1'], 'kimlik listesi aynı sırada');
  assert.equal(specCriterionTexts(project()), null, 'spec yoksa null');
});

test('doğrulama: yalnızca review görevleri, ölçüt metni ve spec dışı etiketiyle listelenir (V-1, V-2, V-3, V-4)', () => {
  const dir = project();
  initPlan(dir, 'hedef');
  updatePlan(dir, (p) => {
    addTask(p, { title: 'Kayıt', worker: 'codex', criteria: ['G-1.1', 'G-9.9'] });
    addTask(p, { title: 'Ölçütsüz' });
    addTask(p, { title: 'Bitmiş', criteria: ['G-1.1'] });
    addTask(p, { title: 'Yapılacak' });
    setTask(p, 't1', { status: 'review', run: 'codex-1', branch: 'orkestra/codex-x', note: 'işçi: testler geçti' });
    setTask(p, 't2', { status: 'review' });
    setTask(p, 't3', { status: 'done' });
  });
  const texts = { 'G-1.1': 'Kullanıcı kayıt olabilir' };
  const list = verifyList(readPlan(dir), texts);
  assert.deepEqual(list.map((t) => t.id), ['t1', 't2'], 'yalnızca doğrulanacaklar');
  assert.deepEqual(list[0].criteria, [
    { id: 'G-1.1', text: 'Kullanıcı kayıt olabilir', inSpec: true },
    { id: 'G-9.9', text: null, inSpec: false },
  ]);
  assert.equal(list[0].run, 'codex-1');
  assert.equal(list[0].branch, 'orkestra/codex-x');
  assert.deepEqual(list[0].notes, ['işçi: testler geçti']);
  assert.deepEqual(list[1].criteria, [], 'ölçütsüz görev yine listelenir');
  // Spec yoksa (texts null) kimlikler listelenir, inSpec belirsiz sayılmaz: true.
  assert.deepEqual(verifyList(readPlan(dir), null)[0].criteria, [
    { id: 'G-1.1', text: null, inSpec: true }, { id: 'G-9.9', text: null, inSpec: true },
  ]);
  assert.deepEqual(verifyList(readPlan(dir), texts, { task: 't4' }).map((t) => t.id), ['t4'], 'task: durumu ne olursa olsun');
  assert.throws(() => verifyList(readPlan(dir), texts, { task: 't99' }), /bilinmeyen görev/);
});

// Beynin (ana ajanın) projedeki kalıcı planı: <proje>/.orkestra/plan.json
// Hedef, görevler, bağımlılıklar, görevin işçisi, çalışma kimlikleri, dal ve durum geçmişi.
// Kararları beyin verir; bu modül yalnızca planı güvenle saklar ve sorgular.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// todo → doing → review (işçi bitirdi, beyin doğrulayacak) → done | failed | blocked
export const TASK_STATUSES = ['todo', 'doing', 'review', 'done', 'failed', 'blocked'];

export const planPath = (dir) => join(dir, '.orkestra', 'plan.json');

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const STALE_LOCK_MS = 30_000;

// Windows'ta silinmekte olan bir dosyayı açmak/üzerine yazmak EEXIST yerine EPERM/EBUSY/EACCES verebilir;
// bunlar da "meşgul, tekrar dene" demektir (40 eşzamanlı süreçle yeniden üretildi).
const BUSY = new Set(['EEXIST', 'EPERM', 'EBUSY', 'EACCES']);

// Paralel işçiler aynı planı güncelleyebilir: dosya kilidi ile sıraya sok.
function withLock(file, fn) {
  const lock = `${file}.lock`;
  const deadline = Date.now() + 15_000;
  for (;;) {
    try { closeSync(openSync(lock, 'wx')); break; } catch (err) {
      if (!BUSY.has(err.code)) throw err;
      try { if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS) unlinkSync(lock); } catch { /* başka süreç sildi */ }
      if (Date.now() > deadline) throw new Error(`plan kilidi alınamadı: ${lock}`);
      sleep(20 + Math.floor(Math.random() * 30));
    }
  }
  try { return fn(); } finally { try { unlinkSync(lock); } catch { /* yok */ } }
}

function write(file, plan) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(plan, null, 2));
  // Yarım yazılmış plan oluşmasın diye yeniden adlandır; hedef o an başka süreçte açıksa (okuyucu, tarayıcı) kısa süre dene.
  for (let i = 0; ; i++) {
    try { renameSync(tmp, file); return; } catch (err) {
      if (!BUSY.has(err.code) || i >= 50) throw err;
      sleep(20);
    }
  }
}

export function initPlan(dir, goal, { now = new Date() } = {}) {
  const file = planPath(dir);
  if (existsSync(file)) throw new Error(`plan zaten var: ${file}`);
  mkdirSync(join(dir, '.orkestra'), { recursive: true });
  const plan = { goal, createdAt: now.toISOString(), updatedAt: now.toISOString(), tasks: [] };
  write(file, plan);
  return plan;
}

export function readPlan(dir) {
  const file = planPath(dir);
  if (!existsSync(file)) throw new Error(`plan yok: ${file} (önce: orkestra plan init --dir <proje> -- "<hedef>")`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

// fn(plan) planı değiştirir; dönüş değeri updatePlan'ın dönüş değeridir.
export function updatePlan(dir, fn) {
  const file = planPath(dir);
  return withLock(file, () => {
    const plan = readPlan(dir);
    const result = fn(plan);
    plan.updatedAt = new Date().toISOString();
    write(file, plan);
    return result;
  });
}

const findTask = (plan, id) => {
  const task = plan.tasks.find((t) => t.id === id);
  if (!task) throw new Error(`bilinmeyen görev: ${id}`);
  return task;
};

// Kabul ölçütü kimliği: harfle başlayan ön ek, sayı ve en az bir ".sayı" (G-2.3, KAYIT-1.10).
const CRITERION_ID = /^[A-Za-z][A-Za-z0-9]*-\d+(?:\.\d+)+$/;

// "G-1.1, G-1.2" → ['G-1.1', 'G-1.2']: kırpılır, tekrarlar atılır, biçimi bozuk kimlik reddedilir.
export function parseCriteria(text) {
  const ids = String(text ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const id of ids) if (!CRITERION_ID.test(id)) throw new Error(`geçersiz ölçüt kimliği: ${id} (beklenen biçim: G-2.3)`);
  return [...new Set(ids)];
}

// Spec'teki ölçüt kimlikleri: <proje>/docs/spec/requirements.md içinde satır başında "G-2.3:" olarak geçenler
// ("- G-2.3:", "**G-2.3**:", "**G-2.3:**" dahil). Dosya yoksa null: kapsama hesaplanmaz.
export function specCriteria(dir) {
  const texts = specCriterionTexts(dir);
  return texts ? Object.keys(texts) : null;
}

// Aynı ölçütler, metinleriyle: { 'G-1.1': 'Kullanıcı kayıt olabilir' } (satırın kalanı, kalın işaretleri atılmış;
// kimlik tekrar ederse ilki). Dosya yoksa null.
export function specCriterionTexts(dir) {
  const file = join(dir, 'docs', 'spec', 'requirements.md');
  if (!existsSync(file)) return null;
  return parseSpecCriteria(readFileSync(file, 'utf8'));
}

// requirements.md metninden ölçütleri çıkarır: { 'G-1.1': 'metin' }.
export function parseSpecCriteria(text) {
  const texts = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*(?:[-*+]\s+)?(?:\*\*)?([A-Za-z][A-Za-z0-9]*-\d+(?:\.\d+)+)(?:\*\*)?:(?:\*\*)?(.*)$/);
    if (m && !(m[1] in texts)) texts[m[1]] = m[2].replace(/\*\*/g, '').trim();
  }
  return texts;
}

// plan verify: doğrulanacak ("review") görevler ve ölçüt kontrol listesi; { task } verilirse yalnızca o görev, durumu ne olursa olsun.
// texts: specCriterionTexts sonucu (spec yoksa null: metin yok, kimlikler spec dışı sayılmaz).
export function verifyList(plan, texts, { task } = {}) {
  const tasks = task ? [findTask(plan, task)] : plan.tasks.filter((t) => t.status === 'review');
  return tasks.map((t) => ({
    id: t.id, title: t.title, status: t.status, worker: t.worker, run: t.runs.at(-1) ?? null, branch: t.branch, notes: t.notes,
    criteria: (t.criteria ?? []).map((id) => ({ id, text: texts?.[id] || null, inSpec: texts ? id in texts : true })),
  }));
}

// Görevlerin ölçütlerini spec ile karşılaştırır. proven: yalnızca "done" görevlerin spec'te olan ölçütleri.
export function criteriaCoverage(plan, spec) {
  const used = new Set(plan.tasks.flatMap((t) => t.criteria ?? []));
  const proven = new Set(plan.tasks.filter((t) => t.status === 'done').flatMap((t) => t.criteria ?? []));
  return {
    uncovered: spec.filter((id) => !used.has(id)),
    unknown: [...used].filter((id) => !spec.includes(id)),
    proven: spec.filter((id) => proven.has(id)),
    total: spec.length,
  };
}

export function addTask(plan, { title, worker = null, depends = [], note = null, criteria = [] }) {
  if (!title?.trim()) throw new Error('görev için başlık gerekli');
  for (const d of depends) findTask(plan, d);
  const n = plan.tasks.reduce((max, t) => Math.max(max, Number(t.id.slice(1)) || 0), 0) + 1;
  const now = new Date().toISOString();
  const task = {
    id: `t${n}`, title: title.trim(), worker, depends, status: 'todo', criteria,
    runs: [], branch: null, notes: note ? [note] : [], history: [], createdAt: now, updatedAt: now,
  };
  plan.tasks.push(task);
  return task;
}

export function setTask(plan, id, { status, worker, run, branch, note, criteria } = {}) {
  const task = findTask(plan, id);
  if (status !== undefined && !TASK_STATUSES.includes(status)) {
    throw new Error(`geçersiz durum: ${status} (geçerli: ${TASK_STATUSES.join(', ')})`);
  }
  const now = new Date().toISOString();
  if (worker !== undefined) task.worker = worker;
  if (criteria !== undefined) task.criteria = criteria;
  if (run && !task.runs.includes(run)) task.runs.push(run);
  if (branch !== undefined) task.branch = branch;
  if (note) task.notes.push(note);
  if (status !== undefined) {
    task.status = status;
    task.history.push({ at: now, status, ...(run ? { run } : {}), ...(note ? { note } : {}) });
  }
  task.updatedAt = now;
  return task;
}

// Başlanabilir görevler: "todo" ve tüm bağımlılıkları "done".
export function readyTasks(plan) {
  const done = new Set(plan.tasks.filter((t) => t.status === 'done').map((t) => t.id));
  return plan.tasks.filter((t) => t.status === 'todo' && t.depends.every((d) => done.has(d)));
}

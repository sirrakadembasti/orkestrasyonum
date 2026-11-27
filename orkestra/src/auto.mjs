// auto: orkestranın kendi yönettiği beyin. Durum <proje>/.orkestra/brain.json dosyasındadır.
// Beyin seçilen bir işçi CLI'ıdır ve hep salt okunur çağrılır; kararlarını yapısal eylemlerle bildirir,
// dosyaları ve planı orkestra yazar. Tasarım: docs/spec/auto-beyin/.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NEEDS } from './effort.mjs';
import { initPlan, planPath } from './plan.mjs';

// requirements → design → tasks → execute → accept; ilk üç aşama ve kabul kullanıcı onayı ister.
export const STAGES = ['requirements', 'design', 'tasks', 'execute', 'accept'];

export const brainPath = (dir) => join(dir, '.orkestra', 'brain.json');
const lockPath = (dir) => join(dir, '.orkestra', 'brain.lock');

export function readBrain(dir) {
  const file = brainPath(dir);
  if (!existsSync(file)) throw new Error(`auto yok: ${file} (önce: orkestra auto start --dir <proje> --brain <işçi> -- "<hedef>")`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

// Yarım yazılmış dosya oluşmasın diye geçici dosyaya yazıp yeniden adlandırır.
function writeBrain(dir, state) {
  const file = brainPath(dir);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, file);
}

// fn(durum) durumu değiştirir; dönüş değeri updateBrain'in dönüş değeridir.
export function updateBrain(dir, fn) {
  const state = readBrain(dir);
  const result = fn(state);
  state.updatedAt = new Date().toISOString();
  writeBrain(dir, state);
  return result;
}

export function startAuto(dir, { goal, worker, need, maxSteps, now = new Date() }) {
  if (!goal?.trim()) throw new Error('hedef boş. Kullanım: orkestra auto start --dir <proje> --brain <işçi> -- "<hedef>"');
  if (!Object.keys(NEEDS).includes(need)) throw new Error(`geçersiz ihtiyaç: ${need} (${Object.keys(NEEDS).join('|')})`);
  if (!Number.isInteger(maxSteps) || maxSteps < 1) throw new Error(`geçersiz adım sınırı: ${maxSteps} (1 ya da daha büyük tam sayı)`);
  if (existsSync(brainPath(dir))) throw new Error(`auto zaten var: ${brainPath(dir)}`);
  if (!existsSync(planPath(dir))) initPlan(dir, goal.trim(), { now });
  const state = {
    version: 1, goal: goal.trim(), brain: { worker, need }, stage: 'requirements', waiting: null,
    approvals: {}, pending: { revise: null, answer: null }, steps: 0, maxSteps, log: [],
    createdAt: now.toISOString(), updatedAt: now.toISOString(),
  };
  writeBrain(dir, state);
  return state;
}

// Aynı projede iki auto run çalışmasın: kilit dosyasında süreç kimliği tutulur; süreç yoksa kilit bayattır.
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
};

export function withBrainLock(dir, fn) {
  const lock = lockPath(dir);
  mkdirSync(join(dir, '.orkestra'), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try { const fd = openSync(lock, 'wx'); writeFileSync(fd, String(process.pid)); closeSync(fd); break; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const pid = Number.parseInt(readFileSync(lock, 'utf8'), 10);
      if (Number.isInteger(pid) && alive(pid)) throw new Error(`başka bir auto run çalışıyor (süreç ${pid}); bitmesini bekle`);
      if (attempt > 0) throw new Error(`auto kilidi alınamadı: ${lock}`);
      try { unlinkSync(lock); } catch { /* başka süreç sildi */ }
    }
  }
  try { return fn(); } finally { try { unlinkSync(lock); } catch { /* yok */ } }
}

// Bekleme durumunun kullanıcıya söylenen hâli: ne bekleniyor ve hangi komutla devam edilir.
export function waitingText(waiting) {
  if (!waiting) return 'hazır — auto run ile sürdür';
  if (waiting.type === 'approval') {
    return `onay bekliyor: ${waiting.stage} (docs/spec/${waiting.stage}.md'yi oku; onay için: auto approve ${waiting.stage}, düzeltme için: auto revise ${waiting.stage} -- "<not>")`;
  }
  if (waiting.type === 'answer') return `cevap bekliyor: ${waiting.question} (cevap için: auto answer -- "<cevap>")`;
  if (waiting.type === 'error') return `hata: ${waiting.message}`;
  return String(waiting.type);
}

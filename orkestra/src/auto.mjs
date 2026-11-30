// auto: orkestranın kendi yönettiği beyin. Durum <proje>/.orkestra/brain.json dosyasındadır.
// Beyin seçilen bir işçi CLI'ıdır ve hep salt okunur çağrılır; kararlarını yapısal eylemlerle bildirir,
// dosyaları ve planı orkestra yazar. Tasarım: docs/spec/auto-beyin/.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPrompt, parseBrainReply } from './brain-prompt.mjs';
import { STATUS_TEXT } from './classify.mjs';
import { NEEDS } from './effort.mjs';
import { applyExecuteActions, checkExecuteStart, EXECUTE_ACTIONS, performDispatches, cleanAfterDone, LOCAL_URL, performMerge, performProbe, recoverInterrupted, suggestTestCmd, validateExecuteActions } from './auto-exec.mjs';
import { addTask, initPlan, parseSpecCriteria, planPath, readPlan, setTask, updatePlan } from './plan.mjs';

export { suggestTestCmd };

// requirements → design → tasks → execute → accept; ilk üç aşama ve kabul kullanıcı onayı ister.
export const STAGES = ['requirements', 'design', 'tasks', 'execute', 'accept'];

// Aşamada beynin verebileceği eylemler. Listede olmayan aşama henüz desteklenmiyor demektir.
const STAGE_ACTIONS = { requirements: ['write_spec', 'ask_user'], design: ['write_spec', 'ask_user'], tasks: ['write_spec', 'plan_add'], execute: EXECUTE_ACTIONS };
// Onaylanınca geçilen sonraki aşama. Onaylı aşamaya geri dönülmez.
const NEXT_STAGE = { requirements: 'design', design: 'tasks', tasks: 'execute' };

export const brainPath = (dir) => join(dir, '.orkestra', 'brain.json');
const lockPath = (dir) => join(dir, '.orkestra', 'brain.lock');
const specPath = (dir, stage) => join(dir, 'docs', 'spec', `${stage}.md`);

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

export function startAuto(dir, { goal, worker, need, maxSteps, testCmd, now = new Date() }) {
  if (!goal?.trim()) throw new Error('hedef boş. Kullanım: orkestra auto start --dir <proje> --brain <işçi> -- "<hedef>"');
  if (!Object.keys(NEEDS).includes(need)) throw new Error(`geçersiz ihtiyaç: ${need} (${Object.keys(NEEDS).join('|')})`);
  if (!Number.isInteger(maxSteps) || maxSteps < 1) throw new Error(`geçersiz adım sınırı: ${maxSteps} (1 ya da daha büyük tam sayı)`);
  if (existsSync(brainPath(dir))) throw new Error(`auto zaten var: ${brainPath(dir)}`);
  if (!existsSync(planPath(dir))) initPlan(dir, goal.trim(), { now });
  const state = {
    version: 1, goal: goal.trim(), brain: { worker, need }, testCmd: typeof testCmd === 'string' ? testCmd.trim() : null, stage: 'requirements', waiting: null,
    approvals: {}, pending: { revise: null }, qa: [], specs: {}, steps: 0, maxSteps, log: [],
    createdAt: now.toISOString(), updatedAt: now.toISOString(),
  };
  writeBrain(dir, state);
  return state;
}

// Aynı projede iki auto run çalışmasın: kilit dosyasında süreç kimliği tutulur; süreç yoksa kilit bayattır.
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
};

// fn eşzamanlı ya da söz (promise) döndürebilir; kilit iş bitince (hata olsa da) bırakılır.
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
  const release = () => { try { unlinkSync(lock); } catch { /* yok */ } };
  let result;
  try { result = fn(); } catch (err) { release(); throw err; }
  if (result && typeof result.then === 'function') return result.finally(release);
  release();
  return result;
}

// Bekleme durumunun kullanıcıya söylenen hâli: ne bekleniyor ve hangi komutla devam edilir.
export function waitingText(waiting) {
  if (!waiting) return 'hazır — auto run ile sürdür';
  if (waiting.type === 'approval' && waiting.stage === 'accept') {
    return 'kabul bekliyor: tüm görevler bitti (plan show ve docs/spec ile kontrol et; kabul için: auto approve accept)';
  }
  if (waiting.type === 'approval') {
    return `onay bekliyor: ${waiting.stage} (docs/spec/${waiting.stage}.md'yi oku; onay için: auto approve ${waiting.stage}, düzeltme için: auto revise ${waiting.stage} -- "<not>")`;
  }
  if (waiting.type === 'answer') return `cevap bekliyor: ${waiting.question} (cevap için: auto answer -- "<cevap>")`;
  if (waiting.type === 'confirm') {
    return `doğrulama bekliyor: ${waiting.task} — ${waiting.items.map((i) => `${i.criterion}: ${i.how}`).join('; ')} (doğruladıysan: auto confirm ${waiting.task}; olmadıysa: auto reject ${waiting.task} -- "<neden>")`;
  }
  if (waiting.type === 'error') return `hata: ${waiting.message}`;
  if (waiting.type === 'handoff' || waiting.type === 'finished') return waiting.message;
  return String(waiting.type);
}

// Kullanıcının beyne sorduğu soruya cevabı: soru-cevap geçmişine yazılır, bekleme kalkar.
export function answerAuto(dir, text) {
  return updateBrain(dir, (state) => {
    if (state.waiting?.type !== 'answer') throw new Error('cevap beklenmiyor (auto status ile durumu gör)');
    if (!String(text ?? '').trim()) throw new Error('cevap boş. Kullanım: orkestra auto answer --dir <proje> -- "<cevap>"');
    const open = state.qa.findLast((e) => e.a === null);
    open.a = String(text).trim();
    state.waiting = null;
    return state;
  });
}

// Onay komutları, bir auto run sürerken durumu değiştirmesin.
function assertNoRun(dir) {
  const lock = lockPath(dir);
  if (!existsSync(lock)) return;
  const pid = Number.parseInt(readFileSync(lock, 'utf8'), 10);
  if (Number.isInteger(pid) && alive(pid)) throw new Error(`auto run çalışıyor (süreç ${pid}); bitmesini bekle`);
}

// approve/revise yalnızca "onay bekliyor" durumundaki aşama için geçerlidir.
function assertAwaitingApproval(state, stage) {
  if (!STAGES.includes(stage)) throw new Error(`bilinmeyen aşama: ${stage} (${STAGES.join(' | ')})`);
  if (state.waiting?.type !== 'approval') throw new Error('onay beklenmiyor (auto status ile durumu gör)');
  if (state.waiting.stage !== stage) throw new Error(`${state.waiting.stage} için onay bekleniyor (${stage} değil)`);
}

// Kullanıcı aşama belgesini onaylar: kaydedilir ve sonraki aşamaya geçilir.
export function approveAuto(dir, stage, { note = null } = {}) {
  assertNoRun(dir);
  return updateBrain(dir, (state) => {
    assertAwaitingApproval(state, stage);
    state.approvals[stage] = { at: new Date().toISOString(), note: note?.trim() || null };
    state.stage = NEXT_STAGE[stage] ?? stage;
    state.waiting = stage === 'accept'
      ? { type: 'finished', message: "iş kabul edildi; çalışma dalını main'e birleştirmek ve push etmek senin kararın" }
      : null;
    return state;
  });
}

// confirm/reject yalnızca "doğrulama bekliyor" durumundaki görev için geçerlidir.
function assertAwaitingConfirm(state, task) {
  if (state.waiting?.type !== 'confirm') throw new Error('doğrulama beklenmiyor (auto status ile durumu gör)');
  if (state.waiting.task !== task) throw new Error(`${state.waiting.task} için doğrulama bekleniyor (${task} değil)`);
}

// Kullanıcı, `user` türündeki ölçütleri kendisi doğruladı: görev done olur, döngü sürdürülebilir.
export function confirmAuto(dir, task, { note = null } = {}) {
  assertNoRun(dir);
  return updateBrain(dir, (state) => {
    assertAwaitingConfirm(state, task);
    const items = state.waiting.items.map((i) => i.criterion).join(', ');
    updatePlan(dir, (plan) => setTask(plan, task, { status: 'done', note: `kullanıcı doğruladı: ${items}${note?.trim() ? ` — ${note.trim()}` : ''}` }));
    delete state.execute.userChecks[task];
    cleanAfterDone(dir, state, task);
    state.log.push({ at: new Date().toISOString(), stage: 'execute', run: null, summary: `kullanıcı doğruladı ${task}: ${items}`, actions: ['confirm'] });
    state.waiting = null;
    return state;
  });
}

// Kullanıcı doğrulaması başarısız: görev todo'ya döner, neden notlanır ve beyne gösterilir.
export function rejectAuto(dir, task, reason) {
  assertNoRun(dir);
  return updateBrain(dir, (state) => {
    if (!String(reason ?? '').trim()) throw new Error('neden boş. Kullanım: orkestra auto reject <görev> --dir <proje> -- "<neden>"');
    assertAwaitingConfirm(state, task);
    updatePlan(dir, (plan) => setTask(plan, task, { status: 'todo', note: `kullanıcı reddetti: ${String(reason).trim()}` }));
    delete state.execute.userChecks[task];
    state.log.push({ at: new Date().toISOString(), stage: 'execute', run: null, summary: `kullanıcı reddetti ${task}: ${String(reason).trim()}`, actions: ['reject'] });
    state.waiting = null;
    return state;
  });
}

// Kullanıcı belgeyi beğenmez: notu beyne verilir, aynı aşama yeniden yazılır (onay sayılmaz).
export function reviseAuto(dir, stage, note) {
  assertNoRun(dir);
  if (stage === 'accept') throw new Error('accept için düzeltme notu yok; eksik varsa kullanıcı yeni görev ekletir ya da kabul etmez');
  return updateBrain(dir, (state) => {
    assertAwaitingApproval(state, stage);
    if (!String(note ?? '').trim()) throw new Error('düzeltme notu boş. Kullanım: orkestra auto revise <aşama> --dir <proje> -- "<not>"');
    state.pending.revise = String(note).trim();
    state.waiting = null;
    // tasks yeniden yazılırken auto'nun önceki turda eklediği (hâlâ yapılacak) görevler silinir; görevler ikilenmesin.
    if (stage === 'tasks') {
      updatePlan(dir, (plan) => { plan.tasks = plan.tasks.filter((t) => !(t.source === 'auto' && t.status === 'todo')); });
    }
    return state;
  });
}

// Test komutunu (sonradan) ayarlar: boş dize "testsiz" demektir.
export function configAuto(dir, { testCmd, cleanBranches, serveCmd, serveUrl, parallel } = {}) {
  const given = [testCmd, serveCmd, serveUrl].some((v) => typeof v === 'string') || typeof cleanBranches === 'boolean' || parallel !== undefined;
  if (!given) {
    throw new Error('ayar ver: --test-cmd "npm test" (boş dize testsiz demektir), --clean-branches | --no-clean-branches, --serve-cmd "<komut>" --serve-url "http://localhost:<port>", --parallel <1-3>');
  }
  if (parallel !== undefined && !(Number.isInteger(parallel) && parallel >= 1 && parallel <= 3)) throw new Error(`--parallel (eşzamanlı işçi) 1 ile 3 arasında tam sayı olmalı (verilen: ${parallel})`);
  if (typeof serveCmd === 'string' && !serveCmd.trim()) throw new Error('--serve-cmd boş olamaz (örn. --serve-cmd "npm start")');
  if (typeof serveUrl === 'string' && !LOCAL_URL.test(serveUrl.trim())) {
    throw new Error('--serve-url yalnızca yerel http adresi olabilir (http://localhost:<port> ya da http://127.0.0.1:<port>)');
  }
  assertNoRun(dir);
  return updateBrain(dir, (state) => {
    if (typeof testCmd === 'string') state.testCmd = testCmd.trim();
    if (typeof cleanBranches === 'boolean') state.cleanBranches = cleanBranches;
    if (typeof serveCmd === 'string') state.serveCmd = serveCmd.trim();
    if (typeof serveUrl === 'string') state.serveUrl = serveUrl.trim();
    if (parallel !== undefined) state.parallel = parallel;
    return state;
  });
}

// Beynin eylemlerini aşamanın kurallarına göre doğrular; hatalıysa nedenini söyleyen bir hata verir.
function validateActions(stage, actions, { dir, workers = null, writable = null, state = null } = {}) {
  const allowed = STAGE_ACTIONS[stage];
  if (!actions.length) throw new Error('eylem yok (actions boş)');
  for (const a of actions) {
    if (!allowed.includes(a.type)) throw new Error(`izinsiz eylem: ${a.type} (bu aşamada: ${allowed.join(', ')})`);
  }
  if (actions.some((a) => a.type === 'ask_user')) {
    if (actions.length !== 1) throw new Error('ask_user tek başına verilmeli (başka eylemle birlikte değil)');
    if (typeof actions[0].question !== 'string' || !actions[0].question.trim()) throw new Error('soru boş');
    return;
  }
  if (stage === 'execute') return validateExecuteActions(actions, { dir, state, workers, writable });
  const writes = actions.filter((a) => a.type === 'write_spec');
  if (writes.length !== 1) throw new Error('tam olarak bir write_spec ver');
  const [w] = writes;
  if (w.stage !== stage) throw new Error(`write_spec aşaması ${stage} olmalı (verilen: ${w.stage})`);
  if (typeof w.content !== 'string' || !w.content.trim()) throw new Error('write_spec içeriği yok: belgeyi dört ters tırnaklı ````markdown bloğuna yaz');
  if (stage === 'requirements' && !Object.keys(parseSpecCriteria(w.content)).length) {
    throw new Error('belgede satır başında "G-1.1: …" biçiminde kabul ölçütü yok');
  }
  if (stage === 'tasks') validatePlanAdds(actions.filter((a) => a.type === 'plan_add'), { dir, workers });
}

// tasks aşaması: her görev geçerli olmalı ve gereksinimdeki hiçbir ölçüt kapsanmadan kalmamalı.
function validatePlanAdds(adds, { dir, workers }) {
  if (!adds.length) throw new Error('en az bir plan_add ver (her görev için bir eylem)');
  const file = join(dir, 'docs', 'spec', 'requirements.md');
  if (!existsSync(file)) throw new Error('docs/spec/requirements.md yok; ölçütler doğrulanamıyor');
  const specIds = Object.keys(parseSpecCriteria(readFileSync(file, 'utf8')));
  const covered = new Set(readPlan(dir).tasks.flatMap((t) => t.criteria ?? []));
  adds.forEach((a, i) => {
    const name = `plan_add ${i + 1}`;
    if (typeof a.title !== 'string' || !a.title.trim()) throw new Error(`${name}: başlık gerekli`);
    if (!Array.isArray(a.criteria) || !a.criteria.length) throw new Error(`${name} (${a.title}): ölçüt listesi boş`);
    for (const id of a.criteria) {
      if (!specIds.includes(id)) throw new Error(`${name} (${a.title}): spec'te olmayan ölçüt: ${id}`);
      covered.add(id);
    }
    for (const n of a.depends ?? []) {
      if (!Number.isInteger(n) || n < 1 || n > i) {
        throw new Error(`${name} (${a.title}): depends: ${n} geçersiz (aynı cevaptaki önceki plan_add'in sıra numarası olmalı, 1..${i})`);
      }
    }
    if (a.worker != null && workers && !workers.includes(a.worker)) {
      throw new Error(`bilinmeyen işçi: ${a.worker} (kullanılabilir: ${workers.join(', ')})`);
    }
  });
  const uncovered = specIds.filter((id) => !covered.has(id));
  if (uncovered.length) throw new Error(`kapsanmayan ölçüt: ${uncovered.join(', ')} (her ölçüt en az bir görevde olmalı)`);
}

// Doğrulanmış eylemleri uygular: belgeyi yazar ya da soruyu bekletir.
function applyActions(dir, state, stage, actions) {
  const ask = actions.find((a) => a.type === 'ask_user');
  if (ask) {
    state.qa.push({ q: ask.question.trim(), a: null });
    state.waiting = { type: 'answer', question: ask.question.trim() };
    return;
  }
  if (stage === 'execute') { applyExecuteActions(dir, state, actions); return; }
  const { content } = actions.find((a) => a.type === 'write_spec');
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(specPath(dir, stage), content.endsWith('\n') ? content : `${content}\n`);
  const adds = actions.filter((a) => a.type === 'plan_add');
  if (adds.length) {
    // depends: aynı cevaptaki önceki plan_add'lerin sıra numaraları → gerçek görev kimlikleri.
    updatePlan(dir, (plan) => {
      const ids = [];
      for (const a of adds) {
        const task = addTask(plan, {
          title: a.title, worker: a.worker ?? null, note: a.note ?? null,
          criteria: [...new Set(a.criteria)], depends: (a.depends ?? []).map((n) => ids[n - 1]),
        });
        task.source = 'auto'; // revise'ta yalnızca auto'nun eklediği görevler silinir
        ids.push(task.id);
      }
    });
  }
  state.specs[stage] = { at: new Date().toISOString() };
  state.pending.revise = null;
  state.waiting = { type: 'approval', stage };
}

const setWaiting = (dir, waiting) => updateBrain(dir, (state) => { state.waiting = waiting; return state; });
const fail = (dir, message) => setWaiting(dir, { type: 'error', message });

// Beklenen bir şey (onay, cevap, hata) çıkana kadar beyni adım adım çalıştırır. Kilit tüm süre boyunca tutulur.
// call({ prompt, state }) → { status, output, runId }: beyin işçisini çağıran işlev (testlerde sahtesi verilir).
// run({ worker, prompt, task, continueId, onStart }) → { result }: işçiyi yazma modunda worktree'de çalıştıran işlev (dispatch için).
// writable: yazabilen ve hazır işçi kimlikleri.
export async function runAuto(dir, { call, onStep = () => {}, workers = null, run = null, writable = null }) {
  return withBrainLock(dir, async () => {
    for (;;) {
      const state = readBrain(dir);
      if (state.waiting) return state;
      const stage = state.stage;
      if (!STAGE_ACTIONS[stage]) return fail(dir, `${stage} aşaması henüz desteklenmiyor`);
      if (stage === 'execute') {
        const check = checkExecuteStart(dir, state);
        if (check.error) return fail(dir, check.error);
        updateBrain(dir, (s) => {
          s.execute ??= { workBranch: null, current: null, attempts: {}, tests: null, userChecks: {} };
          s.execute.workBranch ??= check.head;
        });
        const recovered = recoverInterrupted(dir, readBrain(dir), (fn) => updateBrain(dir, fn));
        if (recovered) return fail(dir, recovered.error);
      } else if (existsSync(specPath(dir, stage)) && !state.specs[stage]) {
        return fail(dir, `docs/spec/${stage}.md zaten var ve auto'ya ait değil; taşı ya da sil, sonra auto run`);
      }

      // Bir beyin cevabı kabul edilene kadar en fazla iki deneme: ikincisi hatayı gösteren tek düzeltme adımıdır.
      let error = null;
      let accepted = false;
      for (let attempt = 0; attempt < 2 && !accepted; attempt++) {
        const current = readBrain(dir);
        if (current.steps >= current.maxSteps) return fail(dir, `adım sınırı (${current.maxSteps}) aşıldı`);
        const result = await call({ prompt: buildPrompt(current, { dir, error, workers: stage === 'execute' ? writable ?? workers : workers }), state: current });
        updateBrain(dir, (s) => { s.steps += 1; });
        if (result.status !== 'ok') return fail(dir, `beyin işçisi başarısız: ${STATUS_TEXT[result.status] ?? result.status}`);
        let reply;
        try {
          reply = parseBrainReply(result.output);
          validateActions(stage, reply.actions, { dir, workers, writable, state: current });
        } catch (err) {
          error = err.message;
          const after = updateBrain(dir, (s) => {
            s.log.push({ at: new Date().toISOString(), stage, run: result.runId ?? null, summary: `geçersiz cevap: ${error}`, actions: [] });
            return s;
          });
          onStep({ step: after.steps, stage, summary: `geçersiz cevap: ${error}` });
          continue;
        }
        const after = updateBrain(dir, (s) => {
          applyActions(dir, s, stage, reply.actions);
          s.log.push({ at: new Date().toISOString(), stage, run: result.runId ?? null, summary: reply.summary, actions: reply.actions.map((a) => a.type) });
          return s;
        });
        onStep({ step: after.steps, stage, summary: reply.summary });
        accepted = true;
        const dispatches = reply.actions.filter((a) => a.type === 'dispatch');
        if (dispatches.length) {
          if (!run) return fail(dir, 'dispatch için işçi çalıştırıcı verilmedi');
          const results = await performDispatches(dir, dispatches, { run, update: (fn) => updateBrain(dir, fn) });
          for (const last of results) onStep({ step: readBrain(dir).steps, stage, summary: `dispatch ${last.task} → ${last.worker}: ${last.statusText}` });
        }
        const merge = reply.actions.find((a) => a.type === 'merge');
        if (merge) {
          const merged = performMerge(dir, merge, { update: (fn) => updateBrain(dir, fn), testCmd: readBrain(dir).testCmd });
          if (merged.error) return fail(dir, merged.error);
          onStep({ step: readBrain(dir).steps, stage, summary: merged.summary });
        }
        const probe = reply.actions.find((a) => a.type === 'probe');
        if (probe) {
          const { serveCmd, serveUrl } = readBrain(dir);
          const probed = await performProbe(dir, probe, { update: (fn) => updateBrain(dir, fn), serveCmd, serveUrl });
          onStep({ step: readBrain(dir).steps, stage, summary: probed.summary });
        }
      }
      if (!accepted) return fail(dir, `beyin cevabı geçersiz: ${error}`);
    }
  });
}

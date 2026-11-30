// auto Faz 2 — execute aşaması: başlangıç koşulları, eylem doğrulama ve uygulama.
// Saf işlevler: durumu (brain.json) kendileri yazmaz; auto.mjs kilit ve yazmayı yönetir.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATUS_TEXT } from './classify.mjs';
import { readPlan, readyTasks, setTask, specCriterionTexts, updatePlan } from './plan.mjs';
import { readRun } from './runlog.mjs';
import { killTree } from './runner.mjs';

export const WORK_BRANCH_PREFIX = 'orkestra-hedef/';
export const EXECUTE_ACTIONS = ['ask_user', 'plan_set', 'dispatch', 'merge', 'verify_result', 'probe', 'done'];
export const TEST_TIMEOUT_MS = 300_000;
const TEST_TAIL_LINES = 80;
export const MAX_ATTEMPTS = 3;
const OPERATIONS = ['dispatch', 'merge', 'verify_result', 'probe'];
const RESULT_KINDS = ['test', 'probe', 'user'];
const RESULT_STATUSES = ['pass', 'fail'];
const DECISIONS = ['done', 'rework', 'failed'];
const PLAN_SET_STATUSES = ['todo', 'failed', 'blocked'];

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// package.json'da gerçek bir test betiği varsa `npm test` önerilir (kullanıcı onaylamadan çalıştırılmaz).
export function suggestTestCmd(dir) {
  const file = join(dir, 'package.json');
  if (!existsSync(file)) return null;
  try {
    const test = JSON.parse(readFileSync(file, 'utf8'))?.scripts?.test;
    return typeof test === 'string' && test.trim() && !/no test specified/i.test(test) ? 'npm test' : null;
  } catch { return null; }
}

// Uygulamaya başlamadan önce ortam sağlam mı? { head } ya da kullanıcıya söylenecek { error }.
export function checkExecuteStart(dir, state) {
  let head;
  try {
    git(dir, 'rev-parse', '--verify', 'HEAD');
    head = git(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
  } catch {
    return { error: 'proje git deposu değil ya da hiç commit yok; SKILL.md "Git ve çalışma dalı" adımını uygula, spec belgelerini commit et, sonra auto run' };
  }
  const expected = state.execute?.workBranch;
  if (expected && head !== expected) {
    return { error: `çalışma dalı ${expected} olmalı ama HEAD ${head}; geri dön: git -C "${dir}" switch ${expected}` };
  }
  if (!head.startsWith(WORK_BRANCH_PREFIX)) {
    return { error: `çalışma dalında değilsin (şu an: ${head}); ${WORK_BRANCH_PREFIX}<ad> dalı aç ve ona geç: git -C "${dir}" switch -c ${WORK_BRANCH_PREFIX}<ad>` };
  }
  const dirty = git(dir, 'status', '--porcelain', '--', '.', ':(exclude).orkestra').split(/\r?\n/).filter(Boolean);
  if (dirty.length) {
    return { error: `çalışma ağacı temiz değil (spec belgelerini de commit et): ${dirty.slice(0, 5).map((l) => l.slice(3)).join(', ')}${dirty.length > 5 ? ' …' : ''}` };
  }
  if (state.testCmd === null || state.testCmd === undefined) {
    const sug = suggestTestCmd(dir);
    return { error: `test komutu tanımlı değil: auto config --dir "${dir}" --test-cmd "${sug ?? '<komut>'}" (testsiz sürmek için --test-cmd "")` };
  }
  return { head };
}

// execute aşamasında beynin eylemlerini doğrular (izinli tür kontrolü çağıranda yapılmıştır).
export function validateExecuteActions(actions, { dir, state = null, workers = null, writable = null }) {
  const plan = readPlan(dir);
  if (actions.some((a) => a.type === 'done')) {
    if (actions.length !== 1) throw new Error('done tek başına verilmeli (başka eylemle birlikte değil)');
    const open = plan.tasks.filter((t) => t.status !== 'done').map((t) => t.id);
    if (!plan.tasks.length) throw new Error('done verilemez: planda görev yok');
    if (open.length) throw new Error(`done verilemez: bitmemiş görevler: ${open.join(', ')} (done yalnızca tüm görevler bitince)`);
    return;
  }
  // dispatch, merge ve verify_result "işlem eylemi"dir: adım başına en çok bir tane, cevabın son eylemi (sıralı yürür).
  // --parallel N (varsayılan 1): aynı cevapta en çok N dispatch (farklı işçi CLI'larıyla) verilebilir.
  const ops = actions.filter((a) => OPERATIONS.includes(a.type));
  const dispatches = ops.filter((a) => a.type === 'dispatch');
  const limit = Math.max(1, state?.parallel ?? 1);
  if (dispatches.length > limit) throw new Error(limit === 1 ? 'bir adımda en fazla bir dispatch ver (işler sıralı yürür)' : `bir adımda en fazla ${limit} dispatch ver (eşzamanlı işçi sınırı: ${limit})`);
  for (const type of OPERATIONS.filter((t) => t !== 'dispatch')) {
    if (ops.filter((a) => a.type === type).length > 1) throw new Error(`bir adımda en fazla bir ${type} ver (işler sıralı yürür)`);
  }
  if (ops.length > 1 && dispatches.length !== ops.length) throw new Error(`bir adımda dispatch, merge, verify_result ve probe birlikte olmaz (${ops.map((a) => a.type).join(' + ')}); dispatch'ler kendi arasında paralel olabilir`);
  const op = ops[0];
  if (op && !actions.slice(-ops.length).every((a) => ops.includes(a))) throw new Error(`${op.type} cevabın son eylemi olmalı (arkasına eylem gelmez)`);
  if (dispatches.length) {
    const seenTasks = new Set();
    const seenWorkers = new Set();
    for (const d of dispatches) {
      if (seenTasks.has(d.task)) throw new Error(`dispatch: ${d.task} iki kez verildi (aynı görev bir adımda bir işçiye verilir)`);
      if (seenWorkers.has(d.worker)) throw new Error(`dispatch: aynı işçi (${d.worker}) iki dispatch'te; paralel işler farklı işçi CLI'larıyla olur (aynı CLI'dan iki süreç çalışmaz)`);
      seenTasks.add(d.task);
      seenWorkers.add(d.worker);
      validateDispatch(d, { plan, state, workers, writable });
    }
  }
  if (op?.type === 'merge') validateMerge(op, { dir, plan });
  if (op?.type === 'verify_result') validateVerify(op, { dir, plan, state });
  if (op?.type === 'probe') validateProbe(op, { dir, plan, state });
  actions.filter((a) => a.type === 'plan_set').forEach((a, i) => {
    const name = `plan_set ${i + 1}`;
    if (!plan.tasks.some((t) => t.id === a.task)) throw new Error(`${name}: bilinmeyen görev: ${a.task}`);
    if (a.status === 'done') throw new Error(`${name}: plan_set ile done yapılamaz (yasak; yalnızca verify_result ya da kullanıcı onayıyla)`);
    if (a.status !== undefined && !PLAN_SET_STATUSES.includes(a.status)) {
      throw new Error(`${name}: geçersiz durum: ${a.status} (${PLAN_SET_STATUSES.join('|')})`);
    }
    if (a.note !== undefined && typeof a.note !== 'string') throw new Error(`${name}: not metin olmalı`);
    if (a.status === undefined && !String(a.note ?? '').trim()) throw new Error(`${name}: status ya da note gerekli`);
  });
}

// Doğrulanmış execute eylemlerini uygular. plan_set planı değiştirir; done kabul aşamasına geçirir.
export function applyExecuteActions(dir, state, actions) {
  const verify = actions.find((a) => a.type === 'verify_result');
  if (verify) { applyVerify(dir, state, verify); return; }
  actions = actions.filter((a) => a.type !== 'dispatch' && a.type !== 'merge'); // uzun sürerler; auto.mjs ayrıca çalıştırır
  if (actions.some((a) => a.type === 'done')) {
    state.stage = 'accept';
    state.waiting = { type: 'approval', stage: 'accept' };
    return;
  }
  updatePlan(dir, (plan) => {
    for (const a of actions) setTask(plan, a.task, { status: a.status, note: a.note?.trim() || undefined });
  });
}

// dispatch: görev hazır olmalı, işçi bilinen ve yazabilen olmalı, deneme sınırı aşılmamalı.
function validateDispatch(a, { plan, state, workers, writable }) {
  const task = plan.tasks.find((t) => t.id === a.task);
  if (!task) throw new Error(`dispatch: bilinmeyen görev: ${a.task}`);
  const ready = readyTasks(plan).some((t) => t.id === task.id) || (task.status === 'failed' && task.depends.every((d) => plan.tasks.find((x) => x.id === d)?.status === 'done'));
  if (!ready) throw new Error(`dispatch: ${task.id} hazır değil (durum: ${task.status}; bağımlılık: ${task.depends.join(', ') || '—'}; yalnızca bağımlılıkları bitmiş yapılacak/başarısız görev verilir)`);
  if (typeof a.worker !== 'string' || (workers && !workers.includes(a.worker))) {
    throw new Error(`dispatch: bilinmeyen işçi: ${a.worker} (kullanılabilir: ${(writable ?? workers ?? []).join(', ')})`);
  }
  if (writable && !writable.includes(a.worker)) throw new Error(`dispatch: ${a.worker} yazamaz ya da hazır değil (yazabilen işçiler: ${writable.join(', ')})`);
  if (typeof a.prompt !== 'string' || !a.prompt.trim()) throw new Error('dispatch: prompt boş (işçiye ne yapacağını yaz)');
  if (a.continue !== undefined && !task.runs.includes(a.continue)) {
    throw new Error(`dispatch: continue ${a.continue} ${task.id}'in çalışması değil (çalışmalar: ${task.runs.join(', ') || 'yok'})`);
  }
  if ((state?.execute?.attempts?.[task.id] ?? 0) >= MAX_ATTEMPTS) {
    throw new Error(`dispatch: ${task.id} için deneme sınırı (${MAX_ATTEMPTS}) aşıldı; görevi plan_set ile failed/blocked yap ya da kullanıcıya sor`);
  }
}

// merge: görev review olmalı, işçi dalı (orkestra/*) kayıtlı ve depoda var olmalı.
function validateMerge(a, { dir, plan }) {
  const task = plan.tasks.find((t) => t.id === a.task);
  if (!task) throw new Error(`merge: bilinmeyen görev: ${a.task}`);
  if (task.status !== 'review') throw new Error(`merge: ${task.id} review değil (durum: ${task.status}); yalnızca işçisi bitirmiş görev birleştirilir`);
  if (!task.branch) throw new Error(`merge: ${task.id} için dal kayıtlı değil (işçi dal bırakmadı)`);
  if (!task.branch.startsWith('orkestra/')) throw new Error(`merge: ${task.branch} bir orkestra/ işçi dalı değil; yalnızca işçi dalları birleştirilir`);
  try { git(dir, 'rev-parse', '--verify', `refs/heads/${task.branch}`); } catch { throw new Error(`merge: ${task.branch} dalı bulunamadı (silinmiş olabilir); görevi yeniden ver`); }
}

// verify_result: her ölçüt kapsanmalı; test türü pass için dal birleşmiş ve birleşmeden sonraki test yeşil olmalı.
function validateVerify(a, { dir, plan, state }) {
  const task = plan.tasks.find((t) => t.id === a.task);
  if (!task) throw new Error(`verify_result: bilinmeyen görev: ${a.task}`);
  if (task.status !== 'review') throw new Error(`verify_result: ${task.id} review değil (durum: ${task.status}); yalnızca işçisi bitirmiş görev doğrulanır`);
  if (!DECISIONS.includes(a.decision)) throw new Error(`verify_result: geçersiz karar: ${a.decision} (${DECISIONS.join('|')})`);
  if (!Array.isArray(a.results) || !a.results.length) throw new Error('verify_result: results boş (her ölçüt için bir sonuç ver)');
  const seen = new Set();
  a.results.forEach((r, i) => {
    const name = `results ${i + 1}`;
    if (!task.criteria.includes(r?.criterion)) throw new Error(`${name}: ${task.id}'in ölçütü değil: ${r?.criterion} (ölçütler: ${task.criteria.join(', ')})`);
    if (!RESULT_KINDS.includes(r.kind)) throw new Error(`${name} (${r.criterion}): geçersiz tür (kind): ${r.kind} (${RESULT_KINDS.join('|')})`);
    if (!RESULT_STATUSES.includes(r.status)) throw new Error(`${name} (${r.criterion}): geçersiz durum (status): ${r.status} (${RESULT_STATUSES.join('|')})`);
    if (typeof r.evidence !== 'string' || !r.evidence.trim()) throw new Error(`${name} (${r.criterion}): kanıt (evidence) boş`);
    seen.add(r.criterion);
  });
  const uncovered = task.criteria.filter((c) => !seen.has(c));
  if (uncovered.length) throw new Error(`verify_result: kapsanmayan ölçüt: ${uncovered.join(', ')} (görevin tüm ölçütleri için sonuç ver)`);
  const failed = a.results.filter((r) => r.status === 'fail');
  if (a.decision === 'done' && failed.length) throw new Error(`verify_result: done verilemez, fail sonucu var: ${failed.map((r) => r.criterion).join(', ')} (rework ya da failed ver)`);
  if (a.decision !== 'done' && !failed.length) throw new Error(`verify_result: ${a.decision} için en az bir fail sonucu gerekli (gerekçe olarak)`);
  if (a.decision === 'done' && a.results.some((r) => r.kind === 'test' && r.status === 'pass')) assertTestsGreen(dir, task, state);
  if (a.decision === 'done' && a.results.some((r) => r.kind === 'probe' && r.status === 'pass')) assertProbeGreen(dir, task, state);
}

// probe türü pass kanıtı: aynı görev için, birleşmeden sonra çalışmış ve tüm kontrolleri geçmiş bir probe olmalı.
function assertProbeGreen(dir, task, state) {
  const p = state?.execute?.probe;
  if (!p || p.task !== task.id) throw new Error(`verify_result: ${task.id} için probe çalıştırılmadı (probe sonucu yok; önce probe eylemi ver)`);
  const failed = p.error ? [p.error] : p.results.filter((r) => !r.pass).map((r) => r.path);
  if (failed.length) throw new Error(`verify_result: son probe geçmedi (${failed.join(', ')}); probe türü pass kabul edilmez`);
  try { git(dir, 'merge-base', '--is-ancestor', task.branch, p.head); } catch { throw new Error('verify_result: son probe bu dalın birleşmesinden önce çalışmış; yeniden probe ver'); }
}

export const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/;

// probe: sunucu ayarı olmalı, görev review ve dalı birleşmiş olmalı, kontroller geçerli olmalı.
function validateProbe(a, { dir, plan, state }) {
  if (!state?.serveCmd || !state?.serveUrl) throw new Error('probe: sunucu ayarı yok (kullanıcı verir: auto config --serve-cmd "<komut>" --serve-url "http://localhost:<port>")');
  const task = plan.tasks.find((t) => t.id === a.task);
  if (!task) throw new Error(`probe: bilinmeyen görev: ${a.task}`);
  if (task.status !== 'review') throw new Error(`probe: ${task.id} review değil (durum: ${task.status})`);
  if (!task.branch) throw new Error(`probe: ${task.id} için dal kayıtlı değil`);
  try { git(dir, 'merge-base', '--is-ancestor', task.branch, 'HEAD'); } catch { throw new Error(`probe: ${task.branch} çalışma dalına birleşmemiş (önce merge ver)`); }
  if (!Array.isArray(a.checks) || !a.checks.length || a.checks.length > 10) throw new Error('probe: checks boş ya da 10\'dan fazla (en çok 10 kontrol)');
  a.checks.forEach((c, i) => {
    if (typeof c?.path !== 'string' || !c.path.startsWith('/')) throw new Error(`probe checks ${i + 1}: path / ile başlamalı`);
    if (c.contains !== undefined && typeof c.contains !== 'string') throw new Error(`probe checks ${i + 1}: contains metin olmalı`);
    if (c.status !== undefined && !(Number.isInteger(c.status) && c.status >= 100 && c.status <= 599)) throw new Error(`probe checks ${i + 1}: status 100-599 arası tam sayı olmalı (beklenen HTTP kodu)`);
  });
}

// Sunucu çıktısı: hata mesajı genelde ilk satırlardadır, yığın izi sonda; ikisinin de kısa özeti.
function probeOutput(out) {
  const lines = out.trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return '(yok)';
  return (lines.length > 6 ? [...lines.slice(0, 4), '…', ...lines.slice(-2)] : lines).join(' | ');
}

async function waitUp(url, timeoutMs, exited) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && !exited()) {
    try { await fetch(url, { signal: AbortSignal.timeout(1000) }); return true; } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  return false;
}

// probe: sunucuyu başlatır, kontrolleri GET ile yapar, sunucuyu kapatır; sonuç execute.probe'a yazılır.
export async function performProbe(dir, action, { update, serveCmd, serveUrl }) {
  const startMs = Number(process.env.ORKESTRA_SERVE_TIMEOUT_MS) || 30_000;
  const head = git(dir, 'rev-parse', 'HEAD');
  const child = spawn(serveCmd, { cwd: dir, shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  let exited = false;
  const keep = (d) => { out = (out + d).slice(-4000); };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  child.on('exit', () => { exited = true; });
  child.on('error', (e) => { exited = true; out += String(e.message); });
  const probe = { at: new Date().toISOString(), task: action.task, head, url: serveUrl, results: [], error: null };
  try {
    if (!(await waitUp(serveUrl, startMs, () => exited))) {
      probe.error = `sunucu ${exited ? 'erken çıktı' : `${Math.round(startMs / 1000)} sn içinde`} yanıt vermedi (${serveUrl}); çıktı: ${probeOutput(out)}`;
    } else {
      for (const c of action.checks) {
        const r = { path: c.path, status: null, expect: c.status ?? null, contains: c.contains ?? null, found: null, pass: false, excerpt: '' };
        try {
          const res = await fetch(new URL(c.path, serveUrl), { signal: AbortSignal.timeout(10_000) });
          const text = await res.text();
          r.status = res.status;
          r.excerpt = text.slice(0, 2000);
          r.found = c.contains === undefined ? null : text.includes(c.contains);
          r.pass = (c.status === undefined ? res.status < 400 : res.status === c.status) && r.found !== false;
        } catch (err) { r.excerpt = `istek hatası: ${err.message}`; }
        probe.results.push(r);
      }
    }
  } finally { killTree(child); }
  const passed = probe.results.filter((r) => r.pass).length;
  const summary = `probe ${action.task}: ${probe.error ? 'sunucu yanıt vermedi' : `${probe.results.length} kontrolden ${passed} geçti`}`;
  update((s) => {
    s.execute.probe = probe;
    s.log.push({ at: new Date().toISOString(), stage: 'execute', run: null, summary, actions: ['probe'] });
  });
  return { probe, summary };
}

// test türü pass kanıtı: dal çalışma dalına birleşmiş olmalı ve birleşmeden sonra çalışan son test yeşil olmalı.
function assertTestsGreen(dir, task, state) {
  const isAncestor = (a, b) => { try { git(dir, 'merge-base', '--is-ancestor', a, b); return true; } catch { return false; } };
  if (!isAncestor(task.branch, 'HEAD')) throw new Error(`verify_result: ${task.branch} çalışma dalına birleşmemiş (test türü pass için önce merge ver)`);
  const tests = state?.execute?.tests;
  if (!tests) throw new Error('verify_result: test çalıştırılmadı (birleşmeden sonra test sonucu yok; testsiz projede ölçütü user olarak işaretle)');
  if (tests.exit !== 0) throw new Error(`verify_result: son test kırmızı (çıkış ${tests.exit}); test türü pass kabul edilmez, düzeltmeyi dispatch ile ver`);
  if (!isAncestor(task.branch, tests.head)) throw new Error('verify_result: son test bu dalın birleşmesinden önce çalışmış; yeniden merge/test gerekir');
}

// Birleşmiş işçi dalını `git branch -d` ile siler (yalnızca orkestra/*; -d birleşmemiş dalı reddeder). Dönüş: günlük metni.
export function cleanMergedBranch(dir, branch) {
  if (typeof branch !== 'string' || !branch.startsWith('orkestra/')) return `dal silme atlandı: ${branch} bir orkestra/ işçi dalı değil`;
  try { git(dir, 'branch', '-d', branch); return `dal silindi: ${branch}`; } catch (err) {
    return `dal silme atlandı: ${branch} (${String(err.stderr ?? err.message).trim().split(/\r?\n/)[0]})`;
  }
}

// --clean-branches açıksa görev done olunca dalı temizler ve günlüğe yazar.
export function cleanAfterDone(dir, state, taskId) {
  if (!state.cleanBranches) return;
  const task = readPlan(dir).tasks.find((t) => t.id === taskId);
  if (!task?.branch) return;
  state.log.push({ at: new Date().toISOString(), stage: 'execute', run: null, summary: `${taskId}: ${cleanMergedBranch(dir, task.branch)}`, actions: ['clean'] });
}

// verify_result'ı uygular: done (user ölçüt varsa kullanıcı doğrulamasını bekler), rework → todo, failed → failed.
function applyVerify(dir, state, a) {
  const line = (r) => `${r.criterion} (${r.kind}) ${r.status}: ${r.evidence.trim()}`;
  const users = a.results.filter((r) => r.kind === 'user');
  if (a.decision === 'done' && users.length) {
    const items = users.map((r) => ({ criterion: r.criterion, how: String(a.how ?? '').trim() || r.evidence.trim() }));
    state.execute.userChecks[a.task] = items;
    state.waiting = { type: 'confirm', task: a.task, items };
    updatePlan(dir, (plan) => setTask(plan, a.task, { note: `doğrulama kullanıcıda: ${a.results.map(line).join('; ')}` }));
    return;
  }
  const failNotes = a.results.filter((r) => r.status === 'fail').map(line).join('; ');
  const patch = a.decision === 'done' ? { status: 'done', note: `doğrulandı: ${a.results.map(line).join('; ')}` }
    : a.decision === 'rework' ? { status: 'todo', note: `yeniden yapılacak: ${failNotes}` }
      : { status: 'failed', note: `başarısız: ${failNotes}` };
  updatePlan(dir, (plan) => setTask(plan, a.task, patch));
  if (patch.status === 'done') cleanAfterDone(dir, state, a.task);
}

// İşçiye giden prompt: orkestra görevin ölçütlerinin tam metnini ve spec yollarını beynin prompt'unun önüne koyar.
export function composeDispatchPrompt(dir, taskId, brainPrompt) {
  const task = readPlan(dir).tasks.find((t) => t.id === taskId);
  const texts = specCriterionTexts(dir);
  const criteria = (task.criteria ?? []).map((id) => `- ${id}: ${texts?.[id] ?? '(spec metni bulunamadı)'}`);
  return [
    `Görev ${task.id}: ${task.title}`,
    'Karşılaman gereken kabul ölçütleri (tam metin):',
    criteria.join('\n') || '- (ölçüt bağlı değil)',
    'Okuman gereken spec belgeleri: docs/spec/requirements.md, docs/spec/design.md, docs/spec/tasks.md',
    'Kural: her kabul ölçütü için önce testini yaz, sonra kodu yaz. Yalnızca bu görevin işini yap; başka görevlerin dosyalarına dokunma.',
    '',
    brainPrompt.trim(),
  ].join('\n');
}

// Süreç dispatch sırasında öldüyse: kayıt temizlenir, görev failed olur, kullanıcıya nedeni söylenir.
// İşçi hâlâ çalışıyorsa dokunulmaz. Dönüş: durma nedeni ({ error }) ya da null.
export function recoverInterrupted(dir, state, update) {
  // current tek kayıt (eski) ya da liste (paralel dispatch) olabilir.
  const entries = [state.execute?.current].flat().filter(Boolean);
  if (!entries.length) return null;
  const running = [];
  const lost = [];
  for (const cur of entries) {
    let run = null;
    try { run = cur.run ? readRun(cur.run) : null; } catch { run = null; }
    if (run?.state === 'running') { running.push(cur); continue; }
    if (run && !['lost', 'running'].includes(run.state)) continue; // işçi bitmiş, sonucu işlenmiş sayılır
    updatePlan(dir, (plan) => {
      const task = plan.tasks.find((t) => t.id === cur.task);
      if (task && ['doing', 'todo'].includes(task.status)) setTask(plan, cur.task, { status: 'failed', note: `yarıda kaldı (süreç öldü; çalışma ${cur.run ?? 'başlamadı'}); işçi dalı varsa: branches` });
    });
    lost.push(cur);
  }
  update((s) => { s.execute.current = running.length ? running : null; });
  if (running.length) return { error: `işçi hâlâ çalışıyor (${running.map((r) => `${r.task}: ${r.worker}, çalışma ${r.run}`).join('; ')}); bitmesini bekle, sonra auto run` };
  return lost.length ? { error: `${lost.map((l) => l.task).join(', ')} için işçi çalışması yarıda kaldı (süreç öldü); görevler başarısız işaretlendi. Dalı incelemek için: branches; sonra auto run` } : null;
}

// Birden çok dispatch (farklı CLI'lar) aynı anda çalışır; hepsi bitince sonuçlar lastRuns'a yazılır. Dönüş: sonuçlar listesi.
export async function performDispatches(dir, actions, { run, update }) {
  const startedAt = new Date().toISOString();
  update((s) => {
    for (const a of actions) s.execute.attempts[a.task] = (s.execute.attempts[a.task] ?? 0) + 1;
    s.execute.current = actions.map((a) => ({ task: a.task, run: null, worker: a.worker, startedAt }));
  });
  const results = await Promise.all(actions.map((a) => dispatchOne(dir, a, { run, update })));
  update((s) => {
    s.execute.current = null;
    s.execute.lastRuns = results;
    s.execute.lastRun = results.at(-1);
    for (const last of results) s.log.push({ at: last.at, stage: 'execute', run: last.run, summary: `dispatch ${last.task} → ${last.worker}: ${last.statusText}`, actions: ['dispatch'] });
  });
  return results;
}

// Tek dispatch: işçiyi çalıştırır, sonucu döner; run hata fırlatırsa döngü çökmez.
async function dispatchOne(dir, action, { run, update, brainPrompt = action.prompt }) {
  const prompt = composeDispatchPrompt(dir, action.task, brainPrompt);
  let last;
  try {
    const { result } = await run({
      worker: action.worker, prompt, task: action.task, continueId: action.continue,
      onStart: (log) => update((s) => { const e = [s.execute.current].flat().find((c) => c?.task === action.task); if (e) e.run = log.id; }),
    });
    last = {
      task: action.task, worker: action.worker, run: result.runId ?? null, status: result.status,
      statusText: result.status === 'ok' ? 'işi bitirdi' : STATUS_TEXT[result.status] ?? result.status, branch: result.worktree?.branch ?? null,
      report: String(result.output ?? '').slice(0, 2000),
    };
  } catch (err) {
    last = { task: action.task, worker: action.worker, run: null, status: 'error', statusText: `hata: ${err.message}`, branch: null, report: err.message };
  }
  last.at = new Date().toISOString();
  return last;
}

// Test komutunu proje klasöründe çalıştırır; yalnızca çıktının son satırları saklanır.
function runTests(dir, testCmd) {
  const r = spawnSync(testCmd, { cwd: dir, shell: true, encoding: 'utf8', timeout: TEST_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  const lines = `${r.stdout ?? ''}${r.stderr ?? ''}`.split(/\r?\n/);
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  if (r.error?.code === 'ETIMEDOUT') lines.push(`(test komutu ${TEST_TIMEOUT_MS / 1000} sn içinde bitmedi, durduruldu)`);
  else if (r.error) lines.push(`(test komutu çalıştırılamadı: ${r.error.message})`);
  return { exit: r.status ?? -1, tail: lines.slice(-TEST_TAIL_LINES).join('\n') };
}

// merge: işçi dalını yalnızca çalışma dalına --no-ff ile birleştirir; çakışırsa geri alır. Temiz birleşmede testCmd çalışır.
// Dönüş: { tests, summary } ya da { error }.
export function performMerge(dir, action, { update, testCmd }) {
  const task = readPlan(dir).tasks.find((t) => t.id === action.task);
  const branch = task.branch;
  let identity = [];
  try { if (!git(dir, 'config', 'user.email')) throw new Error('yok'); } catch { identity = ['-c', 'user.name=orkestra', '-c', 'user.email=orkestra@localhost']; }
  try {
    git(dir, ...identity, 'merge', '--no-ff', '--no-verify', '-m', `orkestra: ${task.id} birleştirildi (${branch})`, branch);
  } catch (err) {
    let files = [];
    try { files = git(dir, 'diff', '--name-only', '--diff-filter=U').split(/\r?\n/).filter(Boolean); } catch { /* yok say */ }
    try { git(dir, 'merge', '--abort'); } catch { /* birleşme hiç başlamamış olabilir */ }
    const why = files.length ? `çakışan dosyalar: ${files.join(', ')}` : String(err.stderr ?? err.message).trim().split(/\r?\n/).slice(-3).join(' ');
    return { error: `${task.id} (${branch}) çalışma dalına birleştirilemedi, çakışma; birleşme geri alındı. ${why}. Çözüm kullanıcıda: dalı elle birleştir ya da görevi yeniden ver, sonra auto run` };
  }
  const head = git(dir, 'rev-parse', 'HEAD');
  const workBranch = git(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
  const tests = testCmd ? { at: new Date().toISOString(), branch: workBranch, head, ...runTests(dir, testCmd), afterMerge: task.id } : null;
  const summary = `merge ${task.id} → ${workBranch}: ${tests ? `test çıkış ${tests.exit}` : 'testsiz proje'}`;
  update((s) => {
    s.execute.tests = tests;
    s.log.push({ at: new Date().toISOString(), stage: 'execute', run: null, summary, actions: ['merge'] });
  });
  return { tests, summary };
}

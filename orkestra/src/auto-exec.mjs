// auto Faz 2 — execute aşaması: başlangıç koşulları, eylem doğrulama ve uygulama.
// Saf işlevler: durumu (brain.json) kendileri yazmaz; auto.mjs kilit ve yazmayı yönetir.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATUS_TEXT } from './classify.mjs';
import { readPlan, readyTasks, setTask, specCriterionTexts, updatePlan } from './plan.mjs';
import { readRun } from './runlog.mjs';

export const WORK_BRANCH_PREFIX = 'orkestra-hedef/';
export const EXECUTE_ACTIONS = ['ask_user', 'plan_set', 'dispatch', 'merge', 'verify_result', 'done'];
export const TEST_TIMEOUT_MS = 300_000;
const TEST_TAIL_LINES = 80;
export const MAX_ATTEMPTS = 3;
const OPERATIONS = ['dispatch', 'merge', 'verify_result'];
const RESULT_KINDS = ['test', 'user'];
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
  const ops = actions.filter((a) => OPERATIONS.includes(a.type));
  for (const type of OPERATIONS) {
    if (ops.filter((a) => a.type === type).length > 1) throw new Error(`bir adımda en fazla bir ${type} ver (işler sıralı yürür)`);
  }
  if (ops.length > 1) throw new Error(`bir adımda en fazla bir dispatch, merge ya da verify_result ver (${ops.map((a) => a.type).join(' + ')} birlikte olmaz)`);
  const [op] = ops;
  if (op && actions.at(-1) !== op) throw new Error(`${op.type} cevabın son eylemi olmalı (arkasına eylem gelmez)`);
  if (op?.type === 'dispatch') validateDispatch(op, { plan, state, workers, writable });
  if (op?.type === 'merge') validateMerge(op, { dir, plan });
  if (op?.type === 'verify_result') validateVerify(op, { dir, plan, state });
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
  const cur = state.execute?.current;
  if (!cur) return null;
  let run = null;
  try { run = cur.run ? readRun(cur.run) : null; } catch { run = null; }
  if (run?.state === 'running') return { error: `işçi hâlâ çalışıyor (${cur.worker}, çalışma ${cur.run}); bitmesini bekle, sonra auto run` };
  const finished = run && !['lost', 'running'].includes(run.state);
  if (!finished) {
    updatePlan(dir, (plan) => {
      const task = plan.tasks.find((t) => t.id === cur.task);
      if (task && ['doing', 'todo'].includes(task.status)) setTask(plan, cur.task, { status: 'failed', note: `yarıda kaldı (süreç öldü; çalışma ${cur.run ?? 'başlamadı'}); işçi dalı varsa: branches` });
    });
  }
  update((s) => { s.execute.current = null; });
  return finished ? null : { error: `${cur.task} için işçi çalışması yarıda kaldı (süreç öldü); görev başarısız işaretlendi. Dalı incelemek için: branches; sonra auto run` };
}

// dispatch'i çalıştırır: deneme sayılır, işçi sıralı çalışır, sonuç lastRun'a yazılır. run hata fırlatırsa döngü çökmez.
export async function performDispatch(dir, action, { run, update, brainPrompt = action.prompt }) {
  update((s) => {
    s.execute.attempts[action.task] = (s.execute.attempts[action.task] ?? 0) + 1;
    s.execute.current = { task: action.task, run: null, worker: action.worker, startedAt: new Date().toISOString() };
  });
  const prompt = composeDispatchPrompt(dir, action.task, brainPrompt);
  let last;
  try {
    const { result } = await run({
      worker: action.worker, prompt, task: action.task, continueId: action.continue,
      onStart: (log) => update((s) => { s.execute.current.run = log.id; }),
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
  update((s) => {
    s.execute.current = null;
    s.execute.lastRun = last;
    s.log.push({ at: last.at, stage: 'execute', run: last.run, summary: `dispatch ${action.task} → ${action.worker}: ${last.statusText}`, actions: ['dispatch'] });
  });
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

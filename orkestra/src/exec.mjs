// Bir işçiyi çalıştırmanın çekirdeği: `orkestra run` ve (Faz 2) `auto dispatch` aynı kodu kullanır.
// Konsola yazmaz: kullanıcıya gidecek satırlar notify ile bildirilir.
import { STATUS_TEXT } from './classify.mjs';
import { readPlan, setTask, updatePlan } from './plan.mjs';
import { assertCanWrite, resolveProjectDir, runWorker, selectModelAndEffort } from './runner.mjs';
import { createRun, readRun } from './runlog.mjs';
import { createWorktree, finalizeWorktree, reopenWorktree, rewriteWorktreePaths } from './worktree.mjs';

export const TASK_TEXT = { todo: 'yapılacak', doing: 'çalışıyor', review: 'doğrulanacak', done: 'bitti', failed: 'başarısız', blocked: 'engelli' };

// opts: prompt, dir, write, worktree, continueId, task, model, effort, need, timeoutMs, stream, onOutput(chunk), notify(satır),
//       onStart(log) (çalışma kaydı açılınca), env/resolve (testlerde sahte CLI için). Dönüş: { result, log, pathsRewritten }.
export async function executeRun(worker, opts) {
  const { prompt, write = false, worktree = false, task: taskId = null, timeoutMs, onOutput, env, resolve } = opts;
  const notify = opts.notify ?? (() => {});
  if (!prompt) throw new Error('Prompt boş. Kullanım: orkestra run <işçi> [seçenekler] -- <prompt>');
  // --continue <çalışma kimliği>: aynı işçinin önceki oturumunda, aynı proje klasöründe devam eder.
  let prev = null;
  if (typeof opts.continueId === 'string') {
    prev = readRun(opts.continueId);
    if (prev.worker !== worker.id) throw new Error(`${prev.id} farklı bir işçiye ait (${prev.worker}); devam için aynı işçiyi seç`);
    if (!prev.sessionId) throw new Error(`${prev.id} için kayıtlı oturum kimliği yok; devam edilemiyor`);
  }
  // --continue + --worktree: oturum işçinin önceki dalında ve aynı geçici yolda sürer.
  const prevBranch = prev?.worktree ? prev.worktree.name ?? prev.worktree.branch : null;
  if (prev && worktree && !prev.worktree) throw new Error(`${prev.id} worktree'de değildi; devamı --worktree olmadan ana klasörde yap`);
  if (prev && worktree && !prevBranch) throw new Error(`${prev.id} için dal adı kayıtlı değil; --worktree ile devam edilemiyor`);
  // Yazma, yanlış klasörde dosya değiştirmemek için yalnızca açıkça verilen (ya da devam edilen) proje klasöründe yapılır.
  if (write && typeof opts.dir !== 'string' && !prev) throw new Error('--write için --dir ile proje klasörünü açıkça ver');
  if (worktree && !write) throw new Error('--worktree yalnızca --write ile kullanılır (salt okunur işçi zaten bir şey değiştirmez)');
  if (write) assertCanWrite(worker); // worktree ve çalışma kaydı açılmadan önce
  const projectDir = resolveProjectDir(typeof opts.dir === 'string' ? opts.dir : prev?.dir ?? undefined);
  // --task <görev>: çalışma projedeki plana bağlanır; plan ve görev, işçi başlamadan doğrulanır.
  if (taskId && !readPlan(projectDir).tasks.some((t) => t.id === taskId)) throw new Error(`bilinmeyen görev: ${taskId}`);
  // --worktree: işçi ana klasörde değil, kendi dalındaki ayrı bir kopyada çalışır; paralel işçiler birbirini ezmez.
  const wt = !worktree ? null : prev ? reopenWorktree(projectDir, prevBranch) : createWorktree(projectDir, worker.id);
  const choice = { model: opts.model, effort: opts.effort, need: opts.need };
  // İzleme: çalışma kaydı açılır, kimlik hemen bildirilir; çıktı geldikçe günlüğe yazılır.
  const chosen = selectModelAndEffort(worker, choice);
  const log = createRun({ worker: worker.id, ...chosen, dir: projectDir, access: write ? 'yazma' : 'okuma', prompt });
  notify(`[izleme] kimlik: ${log.id} · günlük: ${log.log}`);
  opts.onStart?.(log);
  const markTask = (patch) => {
    if (!taskId) return;
    updatePlan(projectDir, (p) => setTask(p, taskId, patch));
    if (patch.status) notify(`[plan] ${taskId} → ${TASK_TEXT[patch.status]}`);
  };
  markTask({ status: 'doing', worker: worker.id, run: log.id });
  let result;
  let pathsRewritten = false;
  try {
    result = await runWorker(worker, {
      prompt,
      cwd: wt ? wt.path : projectDir,
      write,
      ...choice,
      timeoutMs,
      session: prev?.sessionId,
      onOutput: (chunk) => { log.append(chunk); onOutput?.(chunk); },
      ...(env ? { env } : {}),
      ...(resolve ? { resolve } : {}),
    });
  } catch (err) {
    if (wt) finalizeWorktree(wt, { message: `orkestra: ${worker.id} (yarım kaldı)` }); // kopya açıkta kalmasın
    log.finish({ status: 'error' });
    markTask({ status: 'failed', note: err.message });
    throw err;
  }
  if (wt) {
    const fin = finalizeWorktree(wt, { message: `orkestra: ${worker.id} (${result.model ?? 'varsayılan'})\n\n${prompt}` });
    result.dir = projectDir;
    // name: dal silinse de adı kalır; --continue --worktree aynı adla yeniden açar.
    result.worktree = { ...fin, name: wt.branch, base: wt.base, uncommittedInMain: wt.dirty };
    // Kopya silindi: raporda geçen kopya yolları proje klasörüne çevrilir (günlük ham kalır).
    const rewritten = rewriteWorktreePaths(result.output, wt.path, projectDir);
    result.output = rewritten.text;
    pathsRewritten = rewritten.changed;
  }
  result.runId = log.id;
  log.finish(result);
  // İşçinin "tamam" demesi kanıt değil: başarılı iş "review" olur, beyin doğrulayınca "done" yapar.
  // Dal başarısız işte de kaydedilir: işçi hatayla düşse de (ör. bağlantı koptu) iş tamamlanmış olabilir.
  const branch = result.worktree?.branch ? { branch: result.worktree.branch } : {};
  markTask(result.status === 'ok'
    ? { status: 'review', ...branch }
    : { status: 'failed', note: STATUS_TEXT[result.status] ?? result.status, ...branch });
  if (result.sessionId) notify(`[izleme] oturum: ${result.sessionId} · devam için: --continue ${log.id}`);
  return { result, log, pathsRewritten };
}

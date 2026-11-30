#!/usr/bin/env node
// orkestra status [--probe] [--only a,b] [--json]
// orkestra models <işçi>
// orkestra branches [clean [--yes]] [--dir proje]
// orkestra run <işçi> [--dir proje-yolu [--write [--worktree]]] [--continue çalışma-kimliği] [--model m] [--effort e] [--need hizli|normal|derin] [--timeout sn] [--json] -- <prompt>
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATUS_TEXT } from '../src/classify.mjs';
import { DEFAULT_EFFORT, DEFAULT_NEED, EFFORTS, NEEDS } from '../src/effort.mjs';
import { resolveProjectDir, runWorker, selectModelAndEffort } from '../src/runner.mjs';
import { addTask, criteriaCoverage, initPlan, parseCriteria, planPath, readPlan, readyTasks, setTask, specCriteria, specCriterionTexts, updatePlan, verifyList } from '../src/plan.mjs';
import { createRun, listRuns, readRun } from '../src/runlog.mjs';
import { buildProfiles, verdictStats, workerStats } from '../src/profile.mjs';
import { collectStatus, loadContext } from '../src/status.mjs';
import { BRANCH_STATE_TEXT, cleanBranches, listBranches } from '../src/branches.mjs';
import { answerAuto, approveAuto, configAuto, confirmAuto, rejectAuto, readBrain, reviseAuto, runAuto, startAuto, suggestTestCmd, waitingText } from '../src/auto.mjs';
import { resolveCommand } from '../src/resolve.mjs';
import { executeRun, TASK_TEXT } from '../src/exec.mjs';

// Değer almayan bayraklar; diğerleri sonraki argümanı "--" ile başlasa bile değer olarak alır ("--note '--force kullanma'").
const BOOLEAN_FLAGS = new Set(['write', 'worktree', 'stream', 'json', 'probe', 'yes', 'clean-branches', 'no-clean-branches']);

function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { rest.push(argv.slice(i + 1).join(' ')); break; }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (BOOLEAN_FLAGS.has(key) || next === undefined || next === '--') flags[key] = true;
      else { flags[key] = next; i++; }
    } else rest.push(a);
  }
  return { flags, rest };
}

// İsteğe bağlı makineye özel ayar (git'e girmez):
// { "models": { "<işçi>": { "fast": "...", "normal": "...", "deep": "..." } }, "disabled": ["<işçi>", …] }
// Varsayılan konum araç klasörü; hangi proje klasöründen çağrılırsa çağrılsın aynı ayar kullanılır.
const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
function loadConfig() {
  const path = resolvePath(process.env.ORKESTRA_CONFIG ?? join(SKILL_DIR, 'orkestra.config.json'));
  const config = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  return { overrides: config.models ?? {}, disabled: config.disabled ?? [] };
}

const credText = (c) => {
  if (!c) return 'CLI yönetir';
  if (!c.configured) return '—';
  return `${c.source} (${c.type})${c.tokenExpired ? ' ⚠ token süresi geçmiş' : ''}`;
};

function printTable(head, lines) {
  const widths = head.map((h, i) => Math.max(h.length, ...lines.map((l) => String(l[i]).length)));
  const fmt = (cols) => cols.map((c, i) => String(c).padEnd(widths[i])).join('  ');
  console.log(fmt(head));
  for (const l of lines) console.log(fmt(l));
}

function printStatus(rows) {
  printTable(['İŞÇİ', 'FATURALAMA', 'KİMLİK', 'DURUM', 'MODELLER (hızlı | normal | derin)'], rows.map((r) => [
    r.id, r.billing ?? '', credText(r.credential),
    r.state === 'unknown' ? 'test edilmedi' : (STATUS_TEXT[r.state] ?? r.state),
    [r.models.fast, r.models.normal, r.models.deep].map((m) => m ?? 'varsayılan').join(' | '),
  ]));
}

// Çalışma listesinde "ok" bir işçinin aktif olduğunu değil, işin bittiğini anlatır.
const stateText = (state) => ({ running: 'çalışıyor', lost: 'kayıp (süreç yok)', ok: 'bitti (başarılı)' }[state] ?? STATUS_TEXT[state] ?? state);

function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} sn`;
  if (s < 3600) return `${Math.floor(s / 60)} dk ${s % 60} sn`;
  return `${Math.floor(s / 3600)} sa ${Math.floor((s % 3600) / 60)} dk`;
}

async function main() {
  const [command, ...argv] = process.argv.slice(2);
  const { flags, rest } = parseArgs(argv);
  const context = loadContext(loadConfig());
  for (const id of context.disabled) {
    if (!context.workers[id]) console.error(`[ayar] uyarı: "disabled" listesinde bilinmeyen işçi: ${id}`);
  }

  if (command === 'status') {
    const rows = await collectStatus({
      probe: Boolean(flags.probe), only: typeof flags.only === 'string' ? flags.only.split(',') : undefined,
      timeoutMs: flags.timeout ? Number(flags.timeout) * 1000 : undefined, context,
    });
    if (flags.json) console.log(JSON.stringify(rows, null, 2));
    else printStatus(rows);
    return;
  }

  if (command === 'models') {
    const worker = context.workers[rest[0]];
    if (!worker) throw new Error(`Bilinmeyen işçi: ${rest[0]}`);
    console.log(JSON.stringify({ id: worker.id, katmanlar: worker.models, modeller: worker.availableModels ?? 'CLI kendi listesini yönetir' }, null, 2));
    return;
  }

  if (command === 'run') {
    const [workerId, ...promptParts] = rest;
    const worker = context.workers[workerId];
    if (!worker) throw new Error(`Bilinmeyen işçi: ${workerId}. Liste için: orkestra status`);
    if (context.disabled.has(workerId)) throw new Error(`${workerId} pasif (orkestra.config.json → "disabled"); açmak için listeden çıkar`);
    const prompt = promptParts.join(' ');
    if (!prompt) throw new Error('Prompt boş. Kullanım: orkestra run <işçi> [seçenekler] -- <prompt>');
    const str = (v) => (typeof v === 'string' ? v : undefined);
    const stream = flags.stream === true && !flags.json;
    const { result, pathsRewritten } = await executeRun(worker, {
      prompt, dir: str(flags.dir), write: flags.write === true, worktree: flags.worktree === true,
      continueId: str(flags.continue), task: str(flags.task),
      model: str(flags.model), effort: str(flags.effort), need: str(flags.need),
      timeoutMs: flags.timeout ? Number(flags.timeout) * 1000 : undefined,
      onOutput: (chunk) => { if (stream) process.stdout.write(chunk); },
      notify: (line) => console.error(line),
    });
    const wt = result.worktree ?? null;
    const projectDir = result.dir;
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.error(`[${result.worker} · ${result.model ?? 'varsayılan'} · efor=${result.effort} · ${STATUS_TEXT[result.status] ?? result.status} · ${(result.durationMs / 1000).toFixed(1)} sn · ${result.access} · ${result.dir}]`);
      if (!stream) console.log(result.output); // akış açıksa çıktı zaten basıldı
      if (wt) {
        const w = result.worktree;
        console.error(w.commit
          ? `[worktree] dal: ${w.branch} · commit: ${w.commit.slice(0, 7)} · dosyalar: ${w.files.join(', ')}\n[worktree] birleştirmek için: git -C "${projectDir}" merge --no-ff ${w.branch}`
          : w.branch ? `[worktree] işçi hiçbir dosyayı değiştirmedi; dal korundu: ${w.branch}` : '[worktree] işçi hiçbir dosyayı değiştirmedi; dal silindi');
        if (w.uncommittedInMain) console.error('[worktree] uyarı: ana klasördeki commit edilmemiş değişiklikler işçinin kopyasına dahil değildi');
        if (pathsRewritten) console.error(`[worktree] rapordaki kopya yolları proje klasörüne çevrildi; ${w.branch ? `değişen dosyalar ${w.branch} dalı birleştirilene kadar orada bulunmaz` : 'işçi dosya değiştirmedi, dosyalar projede zaten var'}`);
      }
    }
    process.exitCode = result.status === 'ok' ? 0 : 1;
    return;
  }

  if (command === 'plan') {
    const [sub, ...args] = rest;
    const dir = resolveProjectDir(typeof flags.dir === 'string' ? flags.dir : undefined);
    if (sub === 'init') {
      const goal = args.join(' ').trim();
      if (!goal) throw new Error('Hedef boş. Kullanım: orkestra plan init --dir <proje> -- "<hedef>"');
      initPlan(dir, goal);
      console.log(`plan oluşturuldu: ${planPath(dir)}`);
      return;
    }
    // Spec'te (docs/spec/requirements.md) olmayan ölçüt kimliği uyarı verir ama kaydedilir.
    const warnUnknownCriteria = (criteria) => {
      const spec = specCriteria(dir);
      const unknown = spec ? criteria.filter((id) => !spec.includes(id)) : [];
      if (unknown.length) console.error(`[uyarı] spec'te olmayan ölçüt: ${unknown.join(', ')}`);
    };
    if (sub === 'add') {
      const criteria = typeof flags.criteria === 'string' ? parseCriteria(flags.criteria) : [];
      const task = updatePlan(dir, (p) => addTask(p, {
        title: args.join(' '),
        worker: typeof flags.worker === 'string' ? flags.worker : null,
        depends: typeof flags.depends === 'string' ? flags.depends.split(',').map((s) => s.trim()).filter(Boolean) : [],
        note: typeof flags.note === 'string' ? flags.note : null,
        criteria,
      }));
      warnUnknownCriteria(criteria);
      console.log(`${task.id} eklendi: ${task.title}`);
      return;
    }
    if (sub === 'set') {
      const criteria = typeof flags.criteria === 'string' ? parseCriteria(flags.criteria) : undefined;
      const task = updatePlan(dir, (p) => setTask(p, args[0], {
        status: typeof flags.status === 'string' ? flags.status : undefined,
        worker: typeof flags.worker === 'string' ? flags.worker : undefined,
        note: typeof flags.note === 'string' ? flags.note : undefined,
        criteria,
      }));
      if (criteria) warnUnknownCriteria(criteria);
      console.log(`${task.id} → ${TASK_TEXT[task.status]}`);
      return;
    }
    if (sub === 'verify') {
      // Salt okunur: doğrulanacak görevlerin ölçüt kontrol listesi.
      const list = verifyList(readPlan(dir), specCriterionTexts(dir), { task: typeof flags.task === 'string' ? flags.task : undefined });
      if (flags.json) { console.log(JSON.stringify({ tasks: list }, null, 2)); return; }
      if (!list.length) { console.log('doğrulanacak görev yok'); return; }
      for (const t of list) {
        console.log(`${t.id} · ${t.title} · ${TASK_TEXT[t.status]} · işçi: ${t.worker ?? '—'} · son çalışma: ${t.run ?? '—'}${t.branch ? ` · dal: ${t.branch}` : ''}`);
        for (const n of t.notes) console.log(`  not: ${n}`);
        if (!t.criteria.length) console.log("  ölçüt bağlı değil: görevi elle doğrula ya da 'plan set " + t.id + " --criteria …' ile bağla");
        for (const c of t.criteria) console.log(`  [ ] ${c.id}${c.text ? `: ${c.text}` : ''}${c.inSpec ? '' : " (spec'te yok)"}`);
        console.log('');
      }
      return;
    }
    if (sub === 'show' || sub === undefined) {
      const plan = readPlan(dir);
      const ready = readyTasks(plan);
      const spec = specCriteria(dir);
      const coverage = spec ? criteriaCoverage(plan, spec) : null; // spec yoksa kapsama hesaplanmaz
      if (flags.json) { console.log(JSON.stringify({ plan, ready, coverage }, null, 2)); return; }
      console.log(`hedef: ${plan.goal}`);
      if (!plan.tasks.length) { console.log('henüz görev yok'); return; }
      printTable(['GÖREV', 'DURUM', 'İŞÇİ', 'BAĞIMLI', 'ÖLÇÜT', 'SON ÇALIŞMA', 'DAL', 'BAŞLIK'], plan.tasks.map((t) => [
        t.id, TASK_TEXT[t.status], t.worker ?? '—', t.depends.join(',') || '—', (t.criteria ?? []).join(',') || '—',
        t.runs.at(-1) ?? '—', t.branch ?? '—', t.title,
      ]));
      const count = (s) => plan.tasks.filter((t) => t.status === s).length;
      console.log(`\nhazır: ${ready.map((t) => t.id).join(', ') || 'yok'} · doğrulanacak: ${count('review')} · bitti: ${count('done')}/${plan.tasks.length}`);
      if (coverage) {
        console.log(`kapsanmayan ölçüt: ${coverage.uncovered.join(', ') || 'yok'}`);
        console.log(`bilinmeyen ölçüt: ${coverage.unknown.join(', ') || 'yok'}`);
        console.log(`ölçüt kanıtlanan: ${coverage.proven.length}/${coverage.total}`);
      }
      return;
    }
    throw new Error(`Bilinmeyen plan komutu: ${sub} (init | add | set | show | verify)`);
  }

  if (command === 'profile') {
    // Beyin için: yetenek, maliyet, durum ve geçmiş performans (canlı test yapılmaz, kredi harcanmaz).
    const rows = await collectStatus({ only: typeof flags.only === 'string' ? flags.only.split(',') : undefined, context });
    const runs = listRuns({ limit: Infinity });
    // Beynin kararları, çalışmaların yapıldığı projelerdeki planlarda.
    const plans = [...new Set(runs.map((r) => r.dir).filter(Boolean))]
      .filter((dir) => existsSync(planPath(dir))).map((dir) => { try { return readPlan(dir); } catch { return null; } }).filter(Boolean);
    const profiles = buildProfiles({ rows, workers: context.workers, stats: workerStats(runs), verdicts: verdictStats({ plans, runs }) });
    if (flags.json) { console.log(JSON.stringify(profiles, null, 2)); return; }
    printTable(['İŞÇİ', 'DURUM', 'YAZMA', 'OTURUM', 'FATURALAMA', 'DOĞRULANAN (bitti/kapanan)', 'ÇIKIŞ (başarılı/toplam · ort.)', 'NOT'], profiles.map((p) => [
      p.id, p.state === 'unknown' ? 'hazır (test edilmedi)' : (STATUS_TEXT[p.state] ?? p.state),
      p.canWrite ? 'evet' : 'hayır', p.session ? 'evet' : 'hayır', p.billing ?? '',
      p.verdicts ? `${p.verdicts.verified}/${p.verdicts.closed}` : '—',
      p.stats ? `${p.stats.ok}/${p.stats.runs}${p.stats.avgOkMs ? ` · ${ago(p.stats.avgOkMs)}` : ''}` : '—',
      p.notes,
    ]));
    return;
  }

  if (command === 'runs') {
    const runs = listRuns({ limit: flags.limit ? Number(flags.limit) : 20 });
    if (flags.json) { console.log(JSON.stringify(runs, null, 2)); return; }
    if (!runs.length) { console.log('Kayıtlı çalışma yok.'); return; }
    const now = Date.now();
    const rows = runs.map((r) => [
      r.id, r.worker, stateText(r.state),
      ago(now - Date.parse(r.startedAt)),
      r.state === 'running' ? (r.lastOutputAt ? ago(now - Date.parse(r.lastOutputAt)) : 'henüz yok') : '—',
      r.dir ?? '',
    ]);
    printTable(['KİMLİK', 'İŞÇİ', 'DURUM', 'BAŞLAYALI', 'SON ÇIKTIDAN BERİ', 'KLASÖR'], rows);
    return;
  }

  if (command === 'auto') {
    const [sub, ...args] = rest;
    const dir = resolveProjectDir(typeof flags.dir === 'string' ? flags.dir : undefined);
    if (sub === 'start') {
      // Beyin, kurulu ve açık bir işçi CLI'ı olmalı; hiçbir şey yazılmadan önce doğrulanır.
      if (typeof flags.brain !== 'string') throw new Error('--brain ile beyin işçisini ver (örn. --brain claude)');
      const worker = context.workers[flags.brain];
      if (!worker) throw new Error(`Bilinmeyen işçi: ${flags.brain}. Liste için: orkestra status`);
      if (context.disabled.has(worker.id)) throw new Error(`${worker.id} pasif (orkestra.config.json → "disabled"); beyin olarak kullanılamaz`);
      if (!resolveCommand(worker.cli)) throw new Error(`${worker.id} kurulu değil (${worker.cli} bulunamadı); beyin olarak kullanılamaz`);
      const state = startAuto(dir, {
        goal: args.join(' '), worker: worker.id,
        need: typeof flags.need === 'string' ? flags.need : 'derin',
        maxSteps: flags['max-steps'] === undefined ? 40 : Number(flags['max-steps']),
        testCmd: typeof flags['test-cmd'] === 'string' ? flags['test-cmd'] : undefined,
      });
      console.log(`auto başlatıldı: ${state.goal}\nbeyin: ${state.brain.worker} (${state.brain.need}) · aşama: ${state.stage}\nsürdürmek için: orkestra auto run --dir "${dir}"`);
      if (state.testCmd === null) {
        const sug = suggestTestCmd(dir);
        console.log(`test komutu tanımlı değil (uygulama aşamasında gerekir): orkestra auto config --dir "${dir}" --test-cmd "${sug ?? '<komut>'}"`);
      }
      return;
    }
    if (sub === 'config') {
      const cleanBranches = flags['clean-branches'] ? true : flags['no-clean-branches'] ? false : undefined;
      const str = (v) => (typeof v === 'string' ? v : undefined);
      const state = configAuto(dir, { testCmd: str(flags['test-cmd']), cleanBranches, serveCmd: str(flags['serve-cmd']), serveUrl: str(flags['serve-url']), parallel: flags.parallel === undefined ? undefined : Number(flags.parallel) });
      console.log(`test komutu: ${state.testCmd === null ? 'tanımlı değil' : state.testCmd === '' ? 'yok (testsiz)' : state.testCmd} · dal temizliği: ${state.cleanBranches ? 'açık' : 'kapalı'} · eşzamanlı işçi: ${state.parallel ?? 1} · sunucu: ${state.serveCmd ? `${state.serveCmd} → ${state.serveUrl ?? '(adres yok)'}` : 'tanımlı değil'}`);
      return;
    }
    if (sub === 'run') {
      const brain = readBrain(dir).brain;
      const worker = context.workers[brain.worker];
      if (!worker) throw new Error(`Bilinmeyen beyin işçisi: ${brain.worker}`);
      if (context.disabled.has(worker.id)) throw new Error(`${worker.id} pasif (orkestra.config.json → "disabled"); beyin olarak kullanılamaz`);
      // Beyin her adımda salt okunur çağrılır ve çalışması `runs`'a düşer; spec yazmak uzun sürebildiği için varsayılan 10 dk.
      const timeoutMs = (flags.timeout ? Number(flags.timeout) : 600) * 1000;
      const call = async ({ prompt }) => {
        const chosen = selectModelAndEffort(worker, { need: brain.need });
        const log = createRun({ worker: worker.id, ...chosen, dir, access: 'okuma', prompt });
        console.error(`[auto] beyin çağrılıyor: ${worker.id} (${brain.need}) · kimlik: ${log.id}`);
        const result = await runWorker(worker, { prompt, cwd: dir, write: false, need: brain.need, timeoutMs, onOutput: (chunk) => log.append(chunk) });
        log.finish(result);
        return { status: result.status, output: result.output, runId: log.id };
      };
      // Beynin görev ataması yalnızca açık (pasif olmayan) işçilerden olabilir.
      const workers = Object.keys(context.workers).filter((id) => !context.disabled.has(id));
      // dispatch: yalnızca kurulu, açık ve yazabilen işçiler; işçi yazma modunda kendi worktree dalında çalışır (varsayılan zaman aşımı 15 dk).
      const writable = workers.filter((id) => context.workers[id].access?.write && resolveCommand(context.workers[id].cli));
      const workerTimeoutMs = (flags['worker-timeout'] ? Number(flags['worker-timeout']) : 900) * 1000;
      const run = ({ worker: id, prompt, task, continueId, onStart }) => executeRun(context.workers[id], {
        prompt, dir, write: true, worktree: true, task, continueId, onStart, timeoutMs: workerTimeoutMs, notify: (l) => console.error(`[auto] ${l}`),
      });
      const state = await runAuto(dir, { call, workers, writable, run, onStep: (e) => console.error(`[auto] adım ${e.step} (${e.stage}): ${e.summary}`) });
      console.log(waitingText(state.waiting));
      process.exitCode = state.waiting?.type === 'error' ? 1 : 0;
      return;
    }
    if (sub === 'approve') {
      if (!args[0]) throw new Error('aşama ver. Kullanım: orkestra auto approve <aşama> --dir <proje> [--note "<not>"]');
      const state = approveAuto(dir, args[0], { note: typeof flags.note === 'string' ? flags.note : null });
      console.log(`${args[0]} onaylandı · aşama: ${state.stage}\n${args[0] === 'accept' ? waitingText(state.waiting) : `sürdürmek için: orkestra auto run --dir "${dir}"`}`);
      return;
    }
    if (sub === 'confirm') {
      if (!args[0]) throw new Error('görev ver. Kullanım: orkestra auto confirm <görev> --dir <proje> [--note "<not>"]');
      confirmAuto(dir, args[0], { note: typeof flags.note === 'string' ? flags.note : null });
      console.log(`${args[0]} doğrulandı (done); sürdürmek için: orkestra auto run --dir "${dir}"`);
      return;
    }
    if (sub === 'reject') {
      if (!args[0]) throw new Error('görev ver. Kullanım: orkestra auto reject <görev> --dir <proje> -- "<neden>"');
      rejectAuto(dir, args[0], args.slice(1).join(' '));
      console.log(`${args[0]} reddedildi (yapılacak'a döndü, neden notlandı); sürdürmek için: orkestra auto run --dir "${dir}"`);
      return;
    }
    if (sub === 'revise') {
      if (!args[0]) throw new Error('aşama ver. Kullanım: orkestra auto revise <aşama> --dir <proje> -- "<not>"');
      const state = reviseAuto(dir, args[0], args.slice(1).join(' '));
      console.log(`${args[0]} için düzeltme notu kaydedildi · aşama: ${state.stage}\nyeniden yazdırmak için: orkestra auto run --dir "${dir}"`);
      return;
    }
    if (sub === 'answer') {
      answerAuto(dir, args.join(' '));
      console.log(`cevap kaydedildi; sürdürmek için: orkestra auto run --dir "${dir}"`);
      return;
    }
    if (sub === 'status') {
      const state = readBrain(dir);
      if (flags.json) { console.log(JSON.stringify(state, null, 2)); return; }
      console.log(`hedef: ${state.goal}\nbeyin: ${state.brain.worker} (${state.brain.need})\naşama: ${state.stage}\nadım: ${state.steps}/${state.maxSteps}\ndurum: ${waitingText(state.waiting)}`);
      if (['execute', 'accept'].includes(state.stage) || state.execute) {
        if (state.execute?.workBranch) console.log(`çalışma dalı: ${state.execute.workBranch}`);
        console.log(`dal temizliği: ${state.cleanBranches ? 'açık' : 'kapalı'}`);
        console.log(`eşzamanlı işçi: ${state.parallel ?? 1}`);
        console.log(`sunucu: ${state.serveCmd ? `${state.serveCmd} → ${state.serveUrl ?? '(adres yok)'}` : 'tanımlı değil'}`);
        console.log(`test komutu: ${state.testCmd === null ? 'tanımlı değil' : state.testCmd === '' ? 'yok (testsiz)' : state.testCmd}`);
        const counts = {};
        for (const t of readPlan(dir).tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
        console.log(`görevler: ${Object.entries(counts).map(([s, n]) => `${TASK_TEXT[s]} ${n}`).join(', ') || 'yok'}`);
      }
      const approved = Object.keys(state.approvals);
      if (approved.length) console.log(`onaylanan: ${approved.join(', ')}`);
      if (state.log.length) {
        console.log('son kararlar:');
        for (const e of state.log.slice(-5)) console.log(`  - [${e.stage}] ${e.summary}`);
      }
      return;
    }
    throw new Error(`Bilinmeyen auto komutu: ${sub ?? '(yok)'} (start | run | config | approve | revise | answer | confirm | reject | status)`);
  }

  if (command === 'branches') {
    const dir = resolveProjectDir(typeof flags.dir === 'string' ? flags.dir : undefined);
    if (rest[0] === 'clean') {
      // Varsayılan kuru çalıştırma: yalnızca birleşmiş dallar silinir ve yalnızca --yes ile.
      const r = cleanBranches(dir, { yes: flags.yes === true });
      if (flags.json) { console.log(JSON.stringify(r, null, 2)); return; }
      if (!r.candidates.length) console.log('silinecek birleşmiş dal yok');
      else if (flags.yes === true) {
        if (r.deleted.length) console.log(`silindi: ${r.deleted.join(', ')}`);
        for (const s of r.skipped) console.log(`atlandı: ${s.name} (${s.reason})`);
      } else {
        console.log(`silinecek birleşmiş dallar: ${r.candidates.join(', ')}`);
        console.log(`silmek için: orkestra branches clean --dir "${dir}" --yes`);
      }
      for (const k of r.kept) console.log(`kalır: ${k.name} (${BRANCH_STATE_TEXT[k.state]})`);
      return;
    }
    if (rest[0] !== undefined) throw new Error(`Bilinmeyen branches komutu: ${rest[0]} (clean)`);
    const { current, rows } = listBranches(dir);
    if (flags.json) { console.log(JSON.stringify({ current, branches: rows }, null, 2)); return; }
    if (!rows.length) { console.log('işçi dalı yok'); return; }
    console.log(`geçerli dal: ${current ?? '(dal yok)'}`);
    printTable(['DAL', 'DURUM', 'ÖNDE', 'GÖREV', 'SON COMMIT'], rows.map((r) => [
      r.name, BRANCH_STATE_TEXT[r.state], String(r.ahead), r.task ?? '—', r.date,
    ]));
    return;
  }

  if (command === 'watch') {
    const r = readRun(rest[0] ?? '', { lines: flags.lines ? Number(flags.lines) : 20 });
    if (flags.json) { console.log(JSON.stringify(r, null, 2)); return; }
    const now = Date.now();
    console.log(`${r.id} · ${r.worker} · ${r.model ?? 'varsayılan'} · efor=${r.effort} · ${r.access} · ${stateText(r.state)}`);
    console.log(`klasör: ${r.dir}`);
    console.log(r.finishedAt
      ? `süre: ${ago(Date.parse(r.finishedAt) - Date.parse(r.startedAt))} · bitiş: ${ago(now - Date.parse(r.finishedAt))} önce`
      : `başlayalı: ${ago(now - Date.parse(r.startedAt))} · son çıktıdan beri: ${r.lastOutputAt ? ago(now - Date.parse(r.lastOutputAt)) : 'henüz çıktı yok'}`);
    if (r.worktree?.branch) console.log(`worktree dalı: ${r.worktree.branch}`);
    if (r.sessionId) console.log(`oturum: ${r.sessionId} · devam için: --continue ${r.id}`);
    console.log(`günlük: ${r.log}\n--- son ${r.tail.length} satır ---`);
    console.log(r.tail.join('\n'));
    return;
  }

  console.log(`Kullanım:
  orkestra status [--probe] [--only işçi1,işçi2] [--timeout sn] [--json]
  orkestra models <işçi>
  orkestra run <işçi> [--dir proje-yolu [--write [--worktree]]] [--continue çalışma-kimliği] [--model m] [--effort ${EFFORTS.join('|')}] [--need ${Object.keys(NEEDS).join('|')}] [--timeout sn] [--stream] [--json] -- <prompt>
  orkestra runs [--limit n] [--json]          # son çalışmalar: durum, süre, son çıktıdan beri
  orkestra watch <kimlik> [--lines n] [--json] # bir çalışmanın durumu ve günlüğün son satırları
  orkestra branches [--dir proje] [--json]    # işçi dalları: birleşmiş / birleşmemiş / kullanımda
  orkestra branches clean --dir proje [--yes] # birleşmiş işçi dallarını siler (--yes olmadan yalnızca listeler)
  orkestra auto start --dir proje --brain işçi [--need hizli|normal|derin] [--max-steps n] -- <hedef>   # kendi yönettiği beyin (Faz 1: requirements, design, tasks)
  orkestra auto run --dir proje [--timeout sn]    # beyni aşama bekleyene (onay, cevap, hata) kadar çalıştırır
  orkestra auto approve <aşama> --dir proje [--note n]   # bekleyen aşama belgesini onaylar, sonrakine geçer
  orkestra auto revise <aşama> --dir proje -- <not>      # belgeyi notla yeniden yazdırır
  orkestra auto answer --dir proje -- <cevap>     # beynin sorusunu cevaplar
  orkestra auto confirm <görev> --dir proje [--note n]   # kendi doğruladığın (user) ölçütler tamamsa görevi bitirir
  orkestra auto reject <görev> --dir proje -- <neden>    # doğrulama başarısız: görev yapılacak'a döner
  orkestra auto status --dir proje [--json]   # aşama, bekleme nedeni, adım sayısı, son kararlar
Varsayılan: ihtiyaç=${DEFAULT_NEED}, efor=${DEFAULT_EFFORT} (normal)`);
}

main().catch((err) => { console.error(`Hata: ${err.message}`); process.exitCode = 2; });

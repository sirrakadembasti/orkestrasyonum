// auto Faz 2 — execute aşaması: başlangıç koşulları, eylem doğrulama ve uygulama.
// Saf işlevler: durumu (brain.json) kendileri yazmaz; auto.mjs kilit ve yazmayı yönetir.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPlan, setTask, updatePlan } from './plan.mjs';

export const WORK_BRANCH_PREFIX = 'orkestra-hedef/';
export const EXECUTE_ACTIONS = ['ask_user', 'plan_set', 'done'];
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
export function validateExecuteActions(actions, { dir }) {
  const plan = readPlan(dir);
  if (actions.some((a) => a.type === 'done')) {
    if (actions.length !== 1) throw new Error('done tek başına verilmeli (başka eylemle birlikte değil)');
    const open = plan.tasks.filter((t) => t.status !== 'done').map((t) => t.id);
    if (!plan.tasks.length) throw new Error('done verilemez: planda görev yok');
    if (open.length) throw new Error(`done verilemez: bitmemiş görevler: ${open.join(', ')} (done yalnızca tüm görevler bitince)`);
    return;
  }
  actions.forEach((a, i) => {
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
  if (actions.some((a) => a.type === 'done')) {
    state.stage = 'accept';
    state.waiting = { type: 'approval', stage: 'accept' };
    return;
  }
  updatePlan(dir, (plan) => {
    for (const a of actions) setTask(plan, a.task, { status: a.status, note: a.note?.trim() || undefined });
  });
}

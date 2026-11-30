// Faz 3 testlerinin ortak düzeneği: execute aşamasında, t1 işçi dalında bitmiş (review) bir proje.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAuto, updateBrain } from '../src/auto.mjs';
import { addTask, setTask, updatePlan } from '../src/plan.mjs';

process.env.ORKESTRA_HOME ??= mkdtempSync(join(tmpdir(), 'orkestra-home-'));
export const FENCE = '```';
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
export const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', msg); };
export const reply = (summary, actions) => `Tamam.\n${FENCE}json\n${JSON.stringify({ summary, actions })}\n${FENCE}\n`;
export const REQ = '# Gereksinim\n\nG-1.1: Kullanıcı kayıt olabilir\nG-1.2: Kayıt formu tarayıcıda görünür\nG-2.1: Not eklenir\n';
export const ASK = reply('soru', [{ type: 'ask_user', question: '?' }]);
export const merge = (task = 't1') => ({ type: 'merge', task });
export const res = (criterion, kind = 'test', status = 'pass', evidence = 'testi geçti') => ({ criterion, kind, status, evidence });
export const verify = (o = {}) => ({ type: 'verify_result', task: 't1', decision: 'done', results: [res('G-1.1'), res('G-1.2')], ...o });
export const OPTS = { workers: ['codex', 'claude'], writable: ['codex', 'claude'] };
export const GREEN = 'node -e "console.log(\'yesil\')"';

export function fakeBrain(replies) {
  const calls = [];
  const call = async ({ prompt }) => { calls.push(prompt); return { status: 'ok', output: replies[calls.length - 1], runId: `run-${calls.length}` }; };
  return { call, calls };
}

// t1 (G-1.1, G-1.2) review'da ve dalı orkestra/codex-1; t2 (G-2.1) t1'e bağlı. Çalışma dalı orkestra-hedef/deneme.
export function atReview({ testCmd = GREEN, extra = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'orkestra-f3-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.gitignore'), '.orkestra/\n');
  mkdirSync(join(dir, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'spec', 'requirements.md'), REQ);
  startAuto(dir, { goal: 'Not uygulaması', worker: 'claude', need: 'derin', maxSteps: 40, testCmd, ...extra });
  updatePlan(dir, (p) => {
    addTask(p, { title: 'Kayıt olma', criteria: ['G-1.1', 'G-1.2'] });
    addTask(p, { title: 'Not ekleme', criteria: ['G-2.1'], depends: ['t1'] });
  });
  updateBrain(dir, (s) => { s.stage = 'execute'; s.approvals = { requirements: {}, design: {}, tasks: {} }; });
  commit(dir, 'spec');
  git(dir, 'switch', '-q', '-c', 'orkestra-hedef/deneme');
  git(dir, 'switch', '-q', '-c', 'orkestra/codex-1');
  writeFileSync(join(dir, 'kayit.txt'), 'işçi işi\n');
  commit(dir, 'orkestra: codex');
  git(dir, 'switch', '-q', 'orkestra-hedef/deneme');
  updatePlan(dir, (p) => setTask(p, 't1', { status: 'review', worker: 'codex', branch: 'orkestra/codex-1' }));
  return dir;
}

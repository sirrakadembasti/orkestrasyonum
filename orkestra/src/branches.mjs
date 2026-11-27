// İşçi dalları (orkestra/<işçi>-<zaman>) için listeleme ve temizlik.
// Yalnızca bu biçime uyan dallar işlenir; orkestra-hedef/* çalışma dallarına ve kullanıcının dallarına dokunulmaz.
// Silme her zaman `git branch -d` ile yapılır (git birleşmemiş saydığı dalı silmez); -D kullanılmaz.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { planPath, readPlan } from './plan.mjs';

const WORKER_BRANCH = /^orkestra\/.+-\d{8}-\d{6}-[0-9a-f]{4}$/;

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const succeeds = (cwd, args) => { try { git(cwd, args); return true; } catch { return false; } };

export const BRANCH_STATE_TEXT = { merged: 'birleşmiş', unmerged: 'birleşmemiş', inuse: 'kullanımda' };

// Durum: kullanımda (bir kopyada checkout, işçi çalışıyor olabilir) > birleşmiş (ucu geçerli dalda) > birleşmemiş.
export function listBranches(dir) {
  let repo;
  try { repo = git(dir, ['rev-parse', '--show-toplevel']); } catch { throw new Error(`${dir} git deposu değil`); }
  const current = (() => { try { return git(repo, ['symbolic-ref', '--short', 'HEAD']); } catch { return null; } })();
  const inUse = new Set(git(repo, ['worktree', 'list', '--porcelain']).split(/\r?\n/)
    .filter((l) => l.startsWith('branch refs/heads/')).map((l) => l.slice('branch refs/heads/'.length)));
  const tasks = new Map();
  if (existsSync(planPath(repo))) {
    try { for (const t of readPlan(repo).tasks) if (t.branch) tasks.set(t.branch, t.id); } catch { /* bozuk plan listelemeyi engellemez */ }
  }
  const refs = git(repo, ['for-each-ref', 'refs/heads/orkestra/', '--format=%(refname:short)%09%(committerdate:short)']);
  const rows = refs.split(/\r?\n/).filter(Boolean).map((line) => {
    const [name, date] = line.split('\t');
    return { name, date };
  }).filter((r) => WORKER_BRANCH.test(r.name)).map((r) => {
    const merged = succeeds(repo, ['merge-base', '--is-ancestor', r.name, 'HEAD']);
    return {
      ...r,
      state: inUse.has(r.name) ? 'inuse' : merged ? 'merged' : 'unmerged',
      ahead: Number(git(repo, ['rev-list', '--count', `HEAD..${r.name}`])),
      task: tasks.get(r.name) ?? null,
    };
  });
  return { repo, current, rows };
}

// yes: false → yalnızca silinecekleri bildirir (kuru çalıştırma). Silinecekler yalnızca "birleşmiş" dallardır.
export function cleanBranches(dir, { yes = false } = {}) {
  const { repo, rows } = listBranches(dir);
  const candidates = rows.filter((r) => r.state === 'merged').map((r) => r.name);
  const kept = rows.filter((r) => r.state !== 'merged').map((r) => ({ name: r.name, state: r.state }));
  const deleted = [];
  const skipped = [];
  if (yes) {
    for (const name of candidates) {
      try { git(repo, ['branch', '-d', name]); deleted.push(name); } catch (err) {
        skipped.push({ name, reason: String(err.stderr ?? err.message).trim().split(/\r?\n/)[0] });
      }
    }
  }
  return { candidates, deleted, kept, skipped };
}

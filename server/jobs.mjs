import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
export const JOBS_DIR = path.join(DATA_DIR, 'jobs');
fs.mkdirSync(JOBS_DIR, { recursive: true });

const mem = new Map();
const MAX_JOBS = Number(process.env.MAX_JOBS || 24);

function removeDir(dir) {
  try {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      try {
        if (fs.statSync(p).isDirectory()) removeDir(p);
        else fs.unlinkSync(p);
      } catch { /* ignore */ }
    }
    try { fs.rmdirSync(dir); } catch { /* ignore */ }
  } catch { /* ignore */ }
}

// 只保留最近 MAX_JOBS 个任务目录，避免磁盘无限增长（正在执行的任务不会被删）
export function pruneOldJobs() {
  try {
    const dirs = fs.readdirSync(JOBS_DIR)
      .map((name) => {
        const p = path.join(JOBS_DIR, name);
        try { return { name, p, mtime: fs.statSync(p).mtimeMs }; } catch { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);
    for (const d of dirs.slice(MAX_JOBS)) {
      const j = mem.get(d.name);
      if (j && j.status === 'running') continue;
      removeDir(d.p);
      mem.delete(d.name);
    }
  } catch { /* ignore */ }
}

export function createJob(url) {
  const id = crypto.randomBytes(6).toString('hex');
  const job = {
    id, url, status: 'queued', stage: 'queued', progress: 0,
    message: 'Waiting in queue', createdAt: Date.now(), updatedAt: Date.now(),
    result: null, error: null,
  };
  mem.set(id, job);
  save(job);
  pruneOldJobs();
  return job;
}

export function getJob(id) {
  if (mem.has(id)) return mem.get(id);
  const f = path.join(JOBS_DIR, id, 'job.json');
  if (fs.existsSync(f)) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      mem.set(id, j);
      return j;
    } catch { /* ignore */ }
  }
  return null;
}

export function updateJob(job, patch) {
  Object.assign(job, patch, { updatedAt: Date.now() });
  save(job);
  return job;
}

function save(job) {
  try {
    fs.mkdirSync(path.join(JOBS_DIR, job.id), { recursive: true });
    fs.writeFileSync(path.join(JOBS_DIR, job.id, 'job.json'), JSON.stringify(job));
  } catch { /* ignore */ }
}

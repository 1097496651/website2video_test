import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
export const JOBS_DIR = path.join(DATA_DIR, 'jobs');
fs.mkdirSync(JOBS_DIR, { recursive: true });

const mem = new Map();

export function createJob(url) {
  const id = crypto.randomBytes(6).toString('hex');
  const job = {
    id, url, status: 'queued', stage: 'queued', progress: 0,
    message: 'Waiting in queue', createdAt: Date.now(), updatedAt: Date.now(),
    result: null, error: null,
  };
  mem.set(id, job);
  save(job);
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

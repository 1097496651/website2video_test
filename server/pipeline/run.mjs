import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { JOBS_DIR, getJob, updateJob } from '../jobs.mjs';
import { scrapeSite } from './scrape.mjs';
import { buildBrief, briefToMarkdown } from './brief.mjs';
import { renderVideo } from './render.mjs';

const queue = [];
let busy = false;

export function enqueue(jobId) {
  queue.push(jobId);
  pump();
}

export function queueSize() { return queue.length + (busy ? 1 : 0); }

async function pump() {
  if (busy) return;
  const id = queue.shift();
  if (!id) return;
  busy = true;
  try {
    await runJob(id);
  } catch (e) {
    const job = getJob(id);
    if (job) updateJob(job, { status: 'error', stage: 'error', error: String(e && e.message || e).slice(0, 400), message: 'Generation failed' });
  } finally {
    busy = false;
    pump();
  }
}

function ensureHero(jobDir) {
  const hero = path.join(jobDir, 'hero.jpg');
  if (fs.existsSync(hero) && fs.statSync(hero).size > 2000) return;
  try {
    execFileSync(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'gradients=s=1440x900:c0=0x1F1F2E:c1=0x3B3B52:x0=0:y0=0:x1=1440:y1=900',
      '-frames:v', '1', '-q:v', '3', hero,
    ], { stdio: 'ignore' });
  } catch { /* ignore */ }
}

export async function runJob(id) {
  const job = getJob(id);
  if (!job) return;
  const jobDir = path.join(JOBS_DIR, id);
  fs.mkdirSync(jobDir, { recursive: true });
  const t0 = Date.now();
  updateJob(job, { status: 'running', stage: 'scrape', progress: 0.04, message: 'Reading the site…', error: null });

  const profile = await scrapeSite(job.url, { jobDir });
  ensureHero(jobDir);
  updateJob(job, { stage: 'brief', progress: 0.16, message: 'Writing the campaign plan…' });

  const shotUrl = pathToFileURL(path.join(jobDir, 'hero.jpg')).href;
  const brief = await buildBrief(profile, { jobDir, shotUrl });

  updateJob(job, { stage: 'render', progress: 0.34, message: 'Rendering frames…' });
  const res = await renderVideo({
    brief, jobDir, outDir: jobDir,
    onProgress: (p, msg) => updateJob(job, { progress: 0.34 + 0.6 * p, message: msg }),
  });

  fs.writeFileSync(path.join(jobDir, 'caption.txt'), brief.caption + '\n');
  fs.writeFileSync(path.join(jobDir, 'brief.md'), briefToMarkdown(brief));

  const elapsedSec = Math.round((Date.now() - t0) / 1000);
  updateJob(job, {
    status: 'done', stage: 'done', progress: 1, message: `Done in ${elapsedSec}s`,
    result: {
      video: `/files/${id}/video.mp4`,
      poster: `/files/${id}/poster.png`,
      caption: `/files/${id}/caption.txt`,
      brief: `/files/${id}/brief.md`,
      captionText: brief.caption,
      plan: brief.strategy,
      brand: brief.brand,
      theme: brief.theme,
      scenes: brief.scenes.map((s) => ({
        template: s.template, duration: s.duration,
        text: s.headline ? (Array.isArray(s.headline) ? s.headline.join(' / ') : s.headline) : (s.items || []).map((x) => x.title || `${x.value}${x.unit}`).join(' · '),
      })),
      source: brief.meta?.source || 'fallback',
      llmModel: brief.meta?.model || null,
      fps: res.fps, durationSec: res.totalSec, frames: res.frames,
      renderMs: res.renderMs, encodeMs: res.encodeMs, elapsedSec,
    },
  });
}

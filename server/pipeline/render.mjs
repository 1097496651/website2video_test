import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { launchOptions } from './scrape.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLAYER = pathToFileURL(path.join(HERE, 'player.html')).href;

export function renderConfig() {
  const lowmem = process.env.LOWMEM === '1';
  return { lowmem, fps: lowmem ? 24 : 30, workers: lowmem ? 1 : 4 };
}

export async function renderVideo({ brief, jobDir, outDir, onProgress = () => {} }) {
  const { lowmem, fps, workers } = renderConfig();
  const totalSec = brief.scenes.reduce((a, s) => a + s.duration, 0);
  const totalFrames = Math.round(totalSec * fps);
  const framesDir = path.join(os.tmpdir(), `w2v-frames-${path.basename(outDir)}`);
  fs.rmSync(framesDir, { recursive: true, force: true });
  fs.mkdirSync(framesDir, { recursive: true });

  const browser = await chromium.launch(launchOptions());
  const t0 = Date.now();
  try {
    async function openPage(query = '') {
      const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      await page.addInitScript((b) => { window.__BRIEF__ = b; }, brief);
      await page.goto(PLAYER + query);
      await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; }))));
        if (window.__fit) window.__fit();
      });
      return page;
    }

    // 1) 逐帧截图
    const pages = [];
    for (let w = 0; w < workers; w++) pages.push(await openPage());
    let done = 0;
    await Promise.all(pages.map(async (page, w) => {
      for (let i = w; i < totalFrames; i += workers) {
        await page.evaluate((sec) => window.__seek(sec), i / fps);
        const file = path.join(framesDir, `f_${String(i).padStart(5, '0')}.jpg`);
        await page.screenshot({ path: file, type: 'jpeg', quality: lowmem ? 90 : 93 });
        done++;
        if (done % 24 === 0 || done === totalFrames) onProgress(0.4 + 0.45 * (done / totalFrames), `Rendering frames ${done}/${totalFrames}`);
      }
    }));
    onProgress(0.86, 'Rendering poster');
    for (const p of pages) await p.context().close();

    // 2) 封面
    const ppage = await openPage('?poster=1');
    await ppage.screenshot({ path: path.join(outDir, 'poster.png'), type: 'png' });
    await ppage.context().close();
  } finally {
    await browser.close().catch(() => {});
  }
  const renderMs = Date.now() - t0;
  onProgress(0.9, 'Encoding video');

  // 3) 编码
  const music = path.join(process.cwd(), 'assets', 'music', `${brief.theme.music}.wav`);
  const video = path.join(outDir, 'video.mp4');
  const fadeOut = Math.max(0, totalSec - 1.6);
  const t1 = Date.now();
  if (lowmem) {
    const normWav = path.join(framesDir, 'audio_norm.wav');
    execFileSync(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-stream_loop', '-1', '-i', music,
      '-af', `atrim=0:${totalSec},afade=t=in:st=0:d=0.6,afade=t=out:st=${fadeOut}:d=1.6,loudnorm=I=-15:TP=-1.5:LRA=11`,
      '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', '-t', String(totalSec),
      normWav,
    ], { stdio: 'inherit' });
    execFileSync(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-threads', '1', '-framerate', String(fps), '-i', path.join(framesDir, 'f_%05d.jpg'),
      '-i', normWav,
      '-map', '0:v', '-map', '1:a',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', String(fps),
      '-threads', '2', '-filter_threads', '1',
      '-c:a', 'aac', '-b:a', '192k', '-t', String(totalSec), '-movflags', '+faststart',
      video,
    ], { stdio: 'inherit' });
  } else {
    execFileSync(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-framerate', String(fps), '-i', path.join(framesDir, 'f_%05d.jpg'),
      '-stream_loop', '-1', '-i', music,
      '-filter_complex', `[1:a]atrim=0:${totalSec},afade=t=in:st=0:d=0.6,afade=t=out:st=${fadeOut}:d=1.6,loudnorm=I=-15:TP=-1.5:LRA=11[a]`,
      '-map', '0:v', '-map', '[a]',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', String(fps),
      '-threads', '4', '-filter_threads', '1',
      '-c:a', 'aac', '-b:a', '192k', '-t', String(totalSec), '-movflags', '+faststart',
      video,
    ], { stdio: 'inherit' });
  }
  const encodeMs = Date.now() - t1;
  fs.rmSync(framesDir, { recursive: true, force: true });
  onProgress(1, 'Done');
  return { totalSec, fps, frames: totalFrames, renderMs, encodeMs };
}

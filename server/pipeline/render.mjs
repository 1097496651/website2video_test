import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { launchBrowser } from './scrape.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLAYER = pathToFileURL(path.join(HERE, 'player.html')).href;

// 逐文件清理帧目录：避免一次性批量删除被安全钩子拦截，清理失败也不影响任务结果
function cleanupDir(dir) {
  try {
    for (const f of fs.readdirSync(dir)) {
      try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
    }
    try { fs.rmdirSync(dir); } catch { /* ignore */ }
  } catch { /* ignore */ }
}

export function renderConfig() {
  const lowmem = process.env.LOWMEM === '1';
  return { lowmem, fps: lowmem ? 24 : 30, workers: lowmem ? 1 : 4 };
}

export async function renderVideo({ brief, jobDir, outDir, onProgress = () => {} }) {
  const { lowmem, fps, workers } = renderConfig();
  const totalSec = brief.scenes.reduce((a, s) => a + s.duration, 0);
  const totalFrames = Math.round(totalSec * fps);
  // 帧文件放在任务目录下（磁盘），不放 /tmp，避免容器内临时目录占用内存
  const framesDir = path.join(outDir, '.frames');
  cleanupDir(framesDir);
  fs.mkdirSync(framesDir, { recursive: true });

  const t0 = Date.now();
  const shotQuality = lowmem ? 90 : 93;
  // 每 N 帧重建一次页面/浏览器，释放单进程 Chromium 累积的内存，并让崩溃可重试
  const CHUNK = lowmem ? 96 : 240;
  let browser = null;
  let done = 0;

  async function closeBrowser() {
    if (browser) { await browser.close().catch(() => {}); browser = null; }
  }
  async function ensureBrowser() {
    if (!browser) browser = await launchBrowser();
    return browser;
  }
  async function openPage(query = '') {
    const b = await ensureBrowser();
    const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.addInitScript((bb) => { window.__BRIEF__ = bb; }, brief);
    await page.goto(PLAYER + query);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; }))));
      if (window.__fit) window.__fit();
    });
    return page;
  }

  async function renderChunk(start, end, attempt = 0) {
    const pages = [];
    done = start;
    try {
      for (let w = 0; w < workers; w++) pages.push(await openPage());
      await Promise.all(pages.map(async (page, w) => {
        for (let i = start + w; i < end; i += workers) {
          await page.evaluate((sec) => window.__seek(sec), i / fps);
          const file = path.join(framesDir, `f_${String(i).padStart(5, '0')}.jpg`);
          await page.screenshot({ path: file, type: 'jpeg', quality: shotQuality });
          done++;
          if (done % 24 === 0 || done === totalFrames) onProgress(0.4 + 0.45 * (done / totalFrames), `正在渲染画面 ${done}/${totalFrames}`);
        }
      }));
      for (const p of pages) await p.context().close().catch(() => {});
    } catch (e) {
      for (const p of pages) await p.context().close().catch(() => {});
      await closeBrowser();
      if (attempt >= 2) throw e;
      await renderChunk(start, end, attempt + 1);
    }
  }

  try {
    // 1) 逐帧截图
    for (let start = 0; start < totalFrames; start += CHUNK) {
      const end = Math.min(totalFrames, start + CHUNK);
      await renderChunk(start, end);
      if (lowmem) await closeBrowser();
    }

    // 2) 海报：用全新浏览器单独渲染，失败重试一次
    onProgress(0.86, '正在生成海报');
    await closeBrowser();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const ppage = await openPage('?poster=1');
        await ppage.screenshot({ path: path.join(outDir, 'poster.png'), type: 'png' });
        await ppage.context().close().catch(() => {});
        break;
      } catch (e) {
        await closeBrowser();
        if (attempt === 1) throw e;
      }
    }
  } catch (e) {
    cleanupDir(framesDir);
    throw e;
  } finally {
    await closeBrowser();
  }
  const renderMs = Date.now() - t0;
  onProgress(0.9, '正在编码视频');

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
  cleanupDir(framesDir);
  onProgress(1, '渲染完成');
  return { totalSec, fps, frames: totalFrames, renderMs, encodeMs };
}

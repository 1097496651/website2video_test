import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';

const LOWMEM = process.env.LOWMEM === '1';
const FPS = LOWMEM ? 24 : 30;
const WORKERS = LOWMEM ? 1 : 4;
const ROOT = process.cwd();
const OUT = path.join(ROOT, 'out');
const FRAMES = LOWMEM ? path.join(process.env.FRAMES_DIR || path.join(ROOT, 'out', 'frames_lowmem')) : path.join(OUT, 'frames');
const brief = JSON.parse(fs.readFileSync(path.join(ROOT, 'demo', 'storyboard.json'), 'utf8'));
const totalSec = brief.scenes.reduce((a, s) => a + s.duration, 0);
const totalFrames = Math.round(totalSec * FPS);

fs.rmSync(FRAMES, { recursive: true, force: true });
fs.mkdirSync(FRAMES, { recursive: true });

const playerUrl = pathToFileURL(path.join(ROOT, 'demo', 'player.html')).href;

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--force-color-profile=srgb',
    ...(LOWMEM ? ['--disable-gpu', '--disable-extensions', '--renderer-process-limit=1'] : []),
    ...(process.env.SINGLE ? ['--single-process'] : [])],
});

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.addInitScript((b) => { window.__BRIEF__ = b; }, brief);
  await page.goto(playerUrl);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; }))));
  });
  return page;
}

const t0 = Date.now();
const pages = await Promise.all(Array.from({ length: WORKERS }, () => newPage()));

let done = 0;
await Promise.all(pages.map(async (page, w) => {
  for (let i = w; i < totalFrames; i += WORKERS) {
    const t = i / FPS;
    await page.evaluate((sec) => window.__seek(sec), t);
    const file = path.join(FRAMES, `f_${String(i).padStart(5, '0')}.jpg`);
    await page.screenshot({ path: file, type: 'jpeg', quality: 93 });
    done++;
    if (done % 60 === 0) console.log(`frames ${done}/${totalFrames} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }
}));
console.log(`render done: ${totalFrames} frames in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// poster
const ppage = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 }).then((c) => c.newPage());
await ppage.addInitScript((b) => { window.__BRIEF__ = b; }, brief);
await ppage.goto(playerUrl + '?poster=1');
await ppage.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
await ppage.evaluate(async () => {
  await document.fonts.ready;
  await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; }))));
});
await ppage.screenshot({ path: path.join(OUT, 'poster.png'), type: 'png' });
console.log('poster done');

await browser.close();

// encode
const music = path.join(ROOT, 'assets', 'music', `${brief.theme.music}.wav`);
const video = path.join(OUT, 'video.mp4');
const fadeOutStart = Math.max(0, totalSec - 1.6);
const t1 = Date.now();

if (LOWMEM) {
  // 两段式：先单独把音频裁好/淡入淡出/响度归一（音频-only，内存低），
  // 再只做视频编码 + aac 封装，避免 loudnorm 与 x264 同时驻留
  const normWav = path.join(FRAMES, '..', 'audio_norm.wav');
  execFileSync(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-stream_loop', '-1', '-i', music,
    '-af', `atrim=0:${totalSec},afade=t=in:st=0:d=0.6,afade=t=out:st=${fadeOutStart}:d=1.6,loudnorm=I=-15:TP=-1.5:LRA=11`,
    '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', '-t', String(totalSec),
    normWav,
  ], { stdio: 'inherit' });
  execFileSync(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-threads', '1', '-framerate', String(FPS), '-i', path.join(FRAMES, 'f_%05d.jpg'),
    '-i', normWav,
    '-map', '0:v', '-map', '1:a',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', String(FPS),
    '-threads', '2', '-filter_threads', '1',
    '-c:a', 'aac', '-b:a', '192k', '-t', String(totalSec), '-movflags', '+faststart',
    video,
  ], { stdio: 'inherit' });
  fs.rmSync(normWav, { force: true });
} else {
  const filter = `[1:a]atrim=0:${totalSec},afade=t=in:st=0:d=0.6,afade=t=out:st=${fadeOutStart}:d=1.6,loudnorm=I=-15:TP=-1.5:LRA=11[a]`;
  execFileSync(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-framerate', String(FPS), '-i', path.join(FRAMES, 'f_%05d.jpg'),
    '-stream_loop', '-1', '-i', music,
    '-filter_complex', filter,
    '-map', '0:v', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', String(FPS),
    '-threads', '4', '-filter_threads', '1',
    '-c:a', 'aac', '-b:a', '192k', '-t', String(totalSec), '-movflags', '+faststart',
    video,
  ], { stdio: 'inherit' });
}
console.log(`encode done in ${((Date.now() - t1) / 1000).toFixed(1)}s -> ${video}`);

fs.writeFileSync(path.join(OUT, 'caption.txt'), brief.caption + '\n');

// verify
const { spawnSync } = await import('node:child_process');
const probe = spawnSync(ffmpegPath, ['-hide_banner', '-i', video], { encoding: 'utf8' });
const info = probe.stderr.split('\n').filter((l) => /Duration|Stream|Video:|Audio:/.test(l)).join('\n');
console.log(info);
console.log('total', ((Date.now() - t0) / 1000).toFixed(1) + 's');

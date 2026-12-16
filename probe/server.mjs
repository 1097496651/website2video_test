import express from 'express';
import { chromium } from 'playwright';
import ffmpegPath from 'ffmpeg-static';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const app = express();
const PORT = process.env.PORT || 8080;
const TMP = path.join(os.tmpdir(), 'probe');
fs.mkdirSync(TMP, { recursive: true });

const rssMB = () => Math.round(process.memoryUsage().rss / 1048576);

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, uptimeSec: Math.round(process.uptime()), rssMB: rssMB() });
});

// 探针：一次 Chromium 1080p 截图 + 一次 ffmpeg 1080p 编码，验证运行时能力与耗时
app.get('/probe', async (_req, res) => {
  const out = { startedAt: new Date().toISOString(), rssBeforeMB: rssMB() };
  try {
    const t0 = Date.now();
    const launchOpts = {
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-extensions', '--renderer-process-limit=1'],
    };
    if (process.env.PW_CHANNEL) launchOpts.channel = process.env.PW_CHANNEL;
    const browser = await chromium.launch(launchOpts);
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.setContent(`<body style="margin:0;background:#E8322E;color:#fff;font:800 160px 'Microsoft YaHei',sans-serif;display:flex;align-items:center;justify-content:center;width:1920px;height:1080px">163 probe</body>`);
    await page.screenshot({ path: path.join(TMP, 'probe.jpg'), type: 'jpeg', quality: 90 });
    await browser.close();
    out.chromium = { ms: Date.now() - t0, ok: true };

    const t1 = Date.now();
    const ver = spawnSync(ffmpegPath, ['-version'], { encoding: 'utf8' });
    const enc = spawnSync(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=1920x1080:rate=30',
      '-t', '2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      path.join(TMP, 'probe.mp4'),
    ], { encoding: 'utf8' });
    out.ffmpeg = {
      ok: enc.status === 0,
      ms: Date.now() - t1,
      version: (ver.stdout || '').split('\n')[0],
      stderr: enc.status === 0 ? undefined : (enc.stderr || '').slice(0, 300),
    };
    out.rssAfterMB = rssMB();
    out.totalMs = Date.now() - t0;
    res.json(out);
  } catch (e) {
    res.status(500).json({ ...out, error: String(e && e.message || e), rssAfterMB: rssMB() });
  }
});

app.listen(PORT, () => console.log(`probe listening on ${PORT}`));

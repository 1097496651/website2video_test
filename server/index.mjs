import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import dns from 'node:dns/promises';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import ffmpegPath from 'ffmpeg-static';
import { createJob, getJob, JOBS_DIR } from './jobs.mjs';
import { enqueue, queueSize } from './pipeline/run.mjs';
import { launchOptions } from './pipeline/scrape.mjs';

// 本地开发：自动加载仓库根目录的 .env（Node 22+ 内置）
try { process.loadEnvFile(new URL('../.env', import.meta.url)); } catch { /* 无 .env 或已由平台注入环境变量 */ }

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, '..', 'public');
const PORT = process.env.PORT || 8080;
const LOWMEM = process.env.LOWMEM === '1';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

const ALLOWED_FILES = new Set(['video.mp4', 'poster.png', 'caption.txt', 'brief.md', 'hero.jpg']);
const ID_RE = /^[a-f0-9]{12}$/;

/* ---------------- 登录与会话（固定账号，不开放注册） ---------------- */
const APP_USER = process.env.APP_USER || '1097496651';
const APP_PASS = process.env.APP_PASS || 'admin123456';
const SESSION_TTL_MS = 12 * 3600 * 1000;
const sessions = new Map();   // token -> 过期时间戳
const loginFails = new Map(); // ip -> { count, reset }

const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore */ }
    }
  }
  return out;
}

function sessionOf(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const exp = sessions.get(token);
  if (!exp) return null;
  if (Date.now() > exp) { sessions.delete(token); return null; }
  return token;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function loginBlocked(ip) {
  const rec = loginFails.get(ip);
  if (!rec || Date.now() > rec.reset) return false;
  return rec.count >= 10;
}
function noteLoginFail(ip) {
  const now = Date.now();
  const rec = loginFails.get(ip);
  if (!rec || now > rec.reset) loginFails.set(ip, { count: 1, reset: now + 10 * 60_000 });
  else rec.count++;
}

function isHttps(req) {
  return req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}
function setSessionCookie(req, res, token) {
  const parts = [`sid=${token}`, 'HttpOnly', 'Path=/', `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`, 'SameSite=Lax'];
  if (isHttps(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
function clearSessionCookie(req, res) {
  const parts = ['sid=', 'HttpOnly', 'Path=/', 'Max-Age=0', 'SameSite=Lax'];
  if (isHttps(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

// 登录接口（公开）
app.post('/api/login', (req, res) => {
  const ip = clientIp(req);
  if (loginBlocked(ip)) return res.status(429).json({ error: '尝试次数过多，请 10 分钟后再试。' });
  const { username, password } = req.body || {};
  if (!safeEqual(username || '', APP_USER) || !safeEqual(password || '', APP_PASS)) {
    noteLoginFail(ip);
    return res.status(401).json({ error: '账号或密码不正确。' });
  }
  loginFails.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  setSessionCookie(req, res, token);
  res.json({ ok: true, user: APP_USER });
});

// 未登录拦截：/healthz 与 /api/login 公开，其余接口返回 401，页面重定向到 /login
app.use((req, res, next) => {
  if (req.path === '/healthz' || req.path === '/api/login') return next();
  const token = sessionOf(req);
  if (token) {
    req.sessionToken = token;
    if (req.path === '/login') return res.redirect(302, '/');
    return next();
  }
  if (req.path === '/login') return next();
  if (req.path.startsWith('/api/') || req.path.startsWith('/files/') || req.path === '/probe') {
    return res.status(401).json({ error: '请先登录。' });
  }
  return res.redirect(302, '/login');
});

app.get('/login', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'login.html')));

app.post('/api/logout', (req, res) => {
  if (req.sessionToken) sessions.delete(req.sessionToken);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/me', (_req, res) => res.json({ user: APP_USER }));

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    return false;
  }
  const low = ip.toLowerCase();
  if (low === '::1' || low === '::') return true;
  if (low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe8') || low.startsWith('fe9') || low.startsWith('fea') || low.startsWith('feb')) return true;
  const m = low.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (m) return isPrivateIp(m[1]);
  return false;
}

async function normalizeAndCheck(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('请先输入一个网站地址。');
  if (s.length > 500) throw new Error('网址太长了。');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { throw new Error('这看起来不是一个有效的网址。'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('仅支持 http/https 协议的网址。');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) throw new Error('该域名不被允许访问。');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('该域名不被允许访问。');
  } else {
    const addrs = await dns.lookup(host, { all: true }).catch(() => []);
    if (!addrs.length) throw new Error('无法解析该域名。');
    if (addrs.some((a) => isPrivateIp(a.address))) throw new Error('该域名不被允许访问。');
  }
  u.hash = '';
  return u.href;
}

// 简单限流：每 IP 每小时 40 次
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const rec = hits.get(ip);
  if (!rec || now > rec.reset) { hits.set(ip, { count: 1, reset: now + 3600_000 }); return false; }
  rec.count++;
  return rec.count > 40;
}

// 部署链路自检：一次 1080p Chromium 截图 + 一次 ffmpeg 1080p 编码
app.get('/probe', async (_req, res) => {
  const out = { lowmem: LOWMEM, rssBeforeMB: Math.round(process.memoryUsage().rss / 1048576) };
  try {
    const t0 = Date.now();
    const browser = await chromium.launch(launchOptions());
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.setContent('<body style="margin:0;background:#E8322E;color:#fff;font:800 160px sans-serif;display:flex;align-items:center;justify-content:center;width:1920px;height:1080px">probe</body>');
    await page.screenshot({ path: path.join(os.tmpdir(), 'probe.jpg'), type: 'jpeg', quality: 85 });
    await browser.close();
    out.chromium = { ms: Date.now() - t0, ok: true };

    const t1 = Date.now();
    const ver = spawnSync(ffmpegPath, ['-version'], { encoding: 'utf8' });
    const enc = spawnSync(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=1920x1080:rate=30', '-t', '2',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      path.join(os.tmpdir(), 'probe.mp4'),
    ], { encoding: 'utf8' });
    out.ffmpeg = {
      ok: enc.status === 0, ms: Date.now() - t1,
      version: (ver.stdout || '').split('\n')[0],
      err: enc.status === 0 ? undefined : (enc.stderr || '').slice(0, 200),
    };
    out.rssAfterMB = Math.round(process.memoryUsage().rss / 1048576);
    out.totalMs = Date.now() - t0;
    res.json(out);
  } catch (e) {
    res.status(500).json({ ...out, error: String(e && e.message || e) });
  }
});

// 磁盘与任务目录概况：用于观察是否有帧文件残留、磁盘是否够用
function storageStats() {
  const out = { jobs: 0, leftoverFrames: 0, diskFreeMB: null, diskTotalMB: null };
  try {
    for (const name of fs.readdirSync(JOBS_DIR)) {
      const p = path.join(JOBS_DIR, name);
      try { if (!fs.statSync(p).isDirectory()) continue; } catch { continue; }
      out.jobs++;
      if (fs.existsSync(path.join(p, '.frames'))) out.leftoverFrames++;
    }
  } catch { /* ignore */ }
  try {
    const s = fs.statfsSync(JOBS_DIR);
    out.diskFreeMB = Math.round((s.bavail * s.bsize) / 1048576);
    out.diskTotalMB = Math.round((s.blocks * s.bsize) / 1048576);
  } catch { /* ignore */ }
  return out;
}

app.get('/healthz', (_req, res) => {
  res.json({
    ok: true, uptimeSec: Math.round(process.uptime()),
    rssMB: Math.round(process.memoryUsage().rss / 1048576),
    lowmem: LOWMEM, queue: queueSize(),
    llm: !!process.env.OPENROUTER_API_KEY,
    ...storageStats(),
  });
});

app.get('/api/config', (_req, res) => {
  res.json({
    llm: !!process.env.OPENROUTER_API_KEY,
    model: process.env.LLM_MODEL || null,
    lowmem: LOWMEM,
    maxSeconds: 10 * 60,
  });
});

app.post('/api/jobs', async (req, res) => {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
  if (rateLimited(ip)) return res.status(429).json({ error: '请求过于频繁，请稍后再试。' });
  let url;
  try {
    url = await normalizeAndCheck(req.body && req.body.url);
  } catch (e) {
    return res.status(400).json({ error: String(e.message || e) });
  }
  const job = createJob(url);
  enqueue(job.id);
  res.json({ id: job.id });
});

app.get('/api/jobs/:id', (req, res) => {
  const { id } = req.params;
  if (!ID_RE.test(id)) return res.status(400).json({ error: '任务 ID 不合法' });
  const job = getJob(id);
  if (!job) return res.status(404).json({ error: '任务不存在' });
  const { id: jid, url, status, stage, progress, message, result, error, createdAt, updatedAt } = job;
  res.json({ id: jid, url, status, stage, progress, message, result, error, createdAt, updatedAt });
});

app.get('/files/:id/:name', (req, res) => {
  const { id, name } = req.params;
  if (!ID_RE.test(id) || !ALLOWED_FILES.has(name)) return res.status(404).end();
  const file = path.join(JOBS_DIR, id, name);
  if (!fs.existsSync(file)) return res.status(404).end();
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  }
  res.sendFile(file);
});

app.get('/', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

app.get('/j/:id', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: '接口不存在' });
  res.status(404).type('text/plain; charset=utf-8').send('页面不存在');
});

app.listen(PORT, () => {
  console.log(`website2video listening on ${PORT} (lowmem=${LOWMEM}, llm=${!!process.env.OPENROUTER_API_KEY})`);
});

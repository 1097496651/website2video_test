import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

export function launchOptions(extraArgs = []) {
  const lowmem = process.env.LOWMEM === '1';
  const args = [
    '--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--force-color-profile=srgb',
    ...extraArgs,
  ];
  if (lowmem) args.push('--disable-gpu', '--disable-extensions', '--renderer-process-limit=1');
  if (lowmem || process.env.SINGLE === '1') args.push('--single-process');
  const opts = { headless: true, args };
  if (process.env.PW_CHANNEL) opts.channel = process.env.PW_CHANNEL;
  return opts;
}

// 启动浏览器：默认用 Playwright 自带 Chromium（容器内）；本机缺少浏览器二进制时回退到系统 Chrome / Edge
export async function launchBrowser(extraArgs = []) {
  const base = launchOptions(extraArgs);
  try {
    return await chromium.launch(base);
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (process.env.PW_CHANNEL || !/Executable doesn't exist/i.test(msg)) throw e;
    for (const channel of ['chrome', 'msedge']) {
      try { return await chromium.launch({ ...base, channel }); } catch { /* try next */ }
    }
    throw e;
  }
}

const EMPTY_PROFILE = (url) => ({
  url, title: '', description: '', keywords: '', lang: 'en', siteName: '',
  ogTitle: '', ogDesc: '', ogImage: '', themeColor: '', favicon: '',
  h1: [], h2: [], h3: [], buttons: [], li: [], bodyText: '',
  topBg: [], accents: [], bodyBg: '', bodyColor: '', bodyFont: '',
});

// 轻量兜底：Playwright 失败时用 fetch + 正则抓 meta
async function fetchFallback(url) {
  const prof = EMPTY_PROFILE(url);
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15000);
    const res = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'accept-language': 'en,zh;q=0.9' },
    });
    clearTimeout(timer);
    const html = (await res.text()).slice(0, 400000);
    const pick = (re) => (html.match(re) || [])[1] || '';
    const dec = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
    prof.title = dec(pick(/<title[^>]*>([\s\S]*?)<\/title>/i)).trim();
    prof.description = dec(pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) || pick(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i)).trim();
    prof.ogTitle = dec(pick(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i)).trim();
    prof.ogDesc = dec(pick(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i)).trim();
    prof.lang = (html.match(/<html[^>]+lang=["']([^"']+)["']/i) || [])[1] || 'en';
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    prof.bodyText = dec(text).slice(0, 4000);
    prof.h1 = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => dec(m[1].replace(/<[^>]+>/g, '')).trim()).filter(Boolean).slice(0, 3);
    prof.h2 = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => dec(m[1].replace(/<[^>]+>/g, '')).trim()).filter(Boolean).slice(0, 8);
  } catch (e) {
    prof.fetchError = String(e.message || e);
  }
  return prof;
}

export async function scrapeSite(url, { jobDir }) {
  const prof = EMPTY_PROFILE(url);
  let browser;
  try {
    browser = await launchBrowser();
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1.5,
      locale: 'en-US',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
    await page.waitForTimeout(2200);

    const data = await page.evaluate(() => {
      const txt = (el) => (el?.innerText || '').trim().replace(/\s+/g, ' ');
      const meta = (sel) => document.querySelector(sel)?.getAttribute('content') || '';
      const styles = (el) => (el ? getComputedStyle(el) : null);
      const collect = (sel, n = 20) => [...document.querySelectorAll(sel)].map(txt).filter(Boolean).slice(0, n);
      const colorCount = {};
      const bump = (c) => { if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') colorCount[c] = (colorCount[c] || 0) + 1; };
      for (const el of document.querySelectorAll('body *')) {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (r.width * r.height < 400) continue;
        bump(s.backgroundColor);
      }
      const topBg = Object.entries(colorCount).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c]) => c);
      const accents = [];
      for (const el of document.querySelectorAll('button, [role=button], input[type=submit], a[class*=btn], .btn, [class*=button], a[href]')) {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (r.width < 30 || r.height < 16) continue;
        if (s.backgroundColor && s.backgroundColor !== 'rgba(0, 0, 0, 0)') accents.push(s.backgroundColor);
        if (s.color) accents.push(s.color);
        if (accents.length > 200) break;
      }
      return {
        url: location.href,
        title: document.title,
        description: meta('meta[name=description]'),
        keywords: meta('meta[name=keywords]'),
        lang: document.documentElement.lang || 'en',
        siteName: meta('meta[property="og:site_name"]'),
        ogTitle: meta('meta[property="og:title"]'),
        ogDesc: meta('meta[property="og:description"]'),
        ogImage: meta('meta[property="og:image"]'),
        themeColor: meta('meta[name=theme-color]'),
        favicon: document.querySelector('link[rel~="icon"]')?.href || '',
        h1: collect('h1'),
        h2: collect('h2', 10),
        h3: collect('h3', 10),
        buttons: collect('button, [role=button], input[type=submit]', 12),
        li: collect('li', 20),
        bodyText: txt(document.body).slice(0, 4000),
        topBg,
        accents: [...new Set(accents)].slice(0, 60),
        bodyBg: styles(document.body)?.backgroundColor || '',
        bodyColor: styles(document.body)?.color || '',
        bodyFont: styles(document.body)?.fontFamily || '',
      };
    });
    Object.assign(prof, data);
    await page.screenshot({ path: path.join(jobDir, 'hero.jpg'), type: 'jpeg', quality: 92 });
    prof.hero = 'hero.jpg';
  } catch (e) {
    prof.scrapeError = String(e.message || e).slice(0, 300);
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
  if (!prof.title && !prof.bodyText) {
    const fb = await fetchFallback(url);
    Object.assign(prof, { ...fb, scrapeError: prof.scrapeError || fb.fetchError });
  }
  fs.writeFileSync(path.join(jobDir, 'site.json'), JSON.stringify(prof, null, 2));
  return prof;
}

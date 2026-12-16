import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const url = process.argv[2];
if (!url) throw new Error('usage: node scrape.mjs <url>');

const outDir = path.resolve('out', 'site');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars'],
});
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  locale: 'zh-CN',
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
});
const page = await ctx.newPage();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e) => console.log('goto warn:', e.message));
await page.waitForTimeout(2500);

const data = await page.evaluate(() => {
  const txt = (el) => (el?.innerText || '').trim().replace(/\s+/g, ' ');
  const meta = (sel) => document.querySelector(sel)?.getAttribute('content') || '';
  const styles = (el) => (el ? getComputedStyle(el) : null);
  const collect = (sel, n = 20) => [...document.querySelectorAll(sel)].map(txt).filter(Boolean).slice(0, n);

  const colorCount = {};
  const bump = (c) => {
    if (!c || c === 'rgba(0, 0, 0, 0)' || c === 'transparent') return;
    colorCount[c] = (colorCount[c] || 0) + 1;
  };
  for (const el of document.querySelectorAll('body *')) {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (r.width * r.height < 400) continue;
    bump(s.backgroundColor);
  }
  const topBg = Object.entries(colorCount).sort((a, b) => b[1] - a[1]).slice(0, 8);

  const links = [...document.querySelectorAll('a')].map((a) => ({
    text: txt(a),
    href: a.href,
  })).filter((x) => x.text).slice(0, 40);

  const imgs = [...document.querySelectorAll('img')].map((i) => ({
    src: i.currentSrc || i.src,
    alt: i.alt,
    w: i.naturalWidth,
    h: i.naturalHeight,
  })).filter((i) => i.src && i.w > 40).slice(0, 15);

  return {
    url: location.href,
    title: document.title,
    description: meta('meta[name=description]'),
    keywords: meta('meta[name=keywords]'),
    ogTitle: meta('meta[property="og:title"]'),
    ogDesc: meta('meta[property="og:description"]'),
    ogImage: meta('meta[property="og:image"]'),
    themeColor: meta('meta[name=theme-color]'),
    lang: document.documentElement.lang,
    h1: collect('h1'),
    h2: collect('h2', 12),
    h3: collect('h3', 12),
    buttons: collect('button, [role=button], input[type=submit], a.btn, .btn', 15),
    li: collect('li', 25),
    bodyText: txt(document.body).slice(0, 2500),
    topBg,
    bodyBg: styles(document.body)?.backgroundColor,
    bodyColor: styles(document.body)?.color,
    bodyFont: styles(document.body)?.fontFamily,
    h1Font: styles(document.querySelector('h1'))?.fontFamily,
    favicon: document.querySelector('link[rel~="icon"]')?.href || '',
  };
});

// 首屏截图
await page.screenshot({ path: path.join(outDir, 'hero.png') });
// 滚动一屏再截一张
await page.mouse.wheel(0, 700);
await page.waitForTimeout(800);
await page.screenshot({ path: path.join(outDir, 'body.png') });

fs.writeFileSync(path.join(outDir, 'site.json'), JSON.stringify(data, null, 2));
console.log(JSON.stringify({ ...data, bodyText: data.bodyText.slice(0, 600) + '…' }, null, 2));
await browser.close();

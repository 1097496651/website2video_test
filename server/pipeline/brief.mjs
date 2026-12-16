import fs from 'node:fs';
import path from 'node:path';

export const MUSIC = { upbeat: 'upbeat-120bpm', driving: 'driving-128bpm', chill: 'chill-96bpm' };
const TRACK_SEC = { 'upbeat-120bpm': 24.0, 'driving-128bpm': 24.38, 'chill-96bpm': 25.0 };
const TARGET_SEC = 24.0;
const TEMPLATES = ['title', 'statement', 'screenshot', 'features', 'stats', 'cta'];

/* ---------------- color utils ---------------- */
function parseColor(s) {
  if (!s) return null;
  s = String(s).trim();
  let m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) {
    let h = m[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
  }
  m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (m) return { r: +m[1], g: +m[2], b: +m[3] };
  return null;
}
const toHex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
const mix = (a, b, t) => ({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t });
const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
const contrast = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
const sat = (c) => (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) / 255;
const WHITE = { r: 255, g: 255, b: 255 };
const INK = { r: 22, g: 22, b: 26 };
const DARK = { r: 23, g: 23, b: 27 };

function fixAccent(acc) {
  let c = { ...acc };
  for (let i = 0; i < 30 && contrast(c, WHITE) < 3.0; i++) c = { r: c.r * 0.94, g: c.g * 0.94, b: c.b * 0.94 };
  for (let i = 0; i < 30 && contrast(c, WHITE) > 9; i++) c = mix(c, WHITE, 0.06);
  return c;
}
function pickAccent(profile) {
  const counts = new Map();
  for (const raw of profile.accents || []) {
    const c = parseColor(raw);
    if (!c) continue;
    if (sat(c) < 0.28 || lum(c) > 0.86 || lum(c) < 0.06) continue;
    const key = toHex(c);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let best = null, bestN = 0;
  for (const [k, n] of counts) if (n > bestN) { best = parseColor(k); bestN = n; }
  if (!best) {
    const tc = parseColor(profile.themeColor);
    if (tc && sat(tc) > 0.2) best = tc;
  }
  if (!best) best = { r: 232, g: 50, b: 46 };
  return toHex(fixAccent(best));
}
function pickMusic(accentHex) {
  const c = parseColor(accentHex);
  const max = Math.max(c.r, c.g, c.b), min = Math.min(c.r, c.g, c.b);
  if (c.g >= c.r && c.g >= c.b) return MUSIC.chill;
  if (c.b >= c.r && c.b >= c.g) return MUSIC.driving;
  return MUSIC.upbeat;
}

/* ---------------- helpers ---------------- */
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const firstSentence = (s, n) => {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  const m = s.match(/^(.{6,}?[。.!?！？])(\s|$)/);
  const t = m ? m[1] : s;
  return cut(t, n);
};
function splitHeadline(text, maxLen = 14) {
  text = String(text || '').replace(/\s+/g, ' ').trim();
  if (!text) return ['—'];
  if (text.length <= maxLen) return [text];
  const zh = /[\u4e00-\u9fff]/.test(text);
  if (zh) {
    const mid = Math.ceil(text.length / 2);
    const punct = [...text.matchAll(/[，,。.、：:；;！!？?]/g)].map((m) => m.index);
    let cutAt = punct.find((i) => i >= mid - 4) ?? mid;
    const a = text.slice(0, cutAt + (punct.includes(cutAt) ? 1 : 0)).trim();
    const b = text.slice(cutAt + (punct.includes(cutAt) ? 1 : 0)).trim();
    return [a, b].filter(Boolean);
  }
  const words = text.split(' ');
  let a = '', b = '';
  for (const w of words) { if (a.length + w.length <= maxLen || !a) a += (a ? ' ' : '') + w; else b += (b ? ' ' : '') + w; }
  return [a, b].filter(Boolean);
}
function extractStats(profile, zh) {
  const corpus = [profile.description, profile.h1.join(' '), profile.h2.join(' '), profile.li.join(' '), profile.bodyText].filter(Boolean).join(' ');
  const re = /(\d[\d,.]*\s*(?:亿|万|%|年|倍|k|K|M|B|\+))/g;
  const out = [], seen = new Set();
  let m;
  while ((m = re.exec(corpus)) && out.length < 3) {
    const val = m[1].replace(/\s+/g, '');
    if (seen.has(val)) continue;
    seen.add(val);
    const before = corpus.slice(Math.max(0, m.index - 12), m.index).replace(/[，,。.\s]+$/g, '').trim();
    const label = before.split(/[，,。.\s]/).pop().slice(-8) || (zh ? '来自官网' : 'from the site');
    out.push({ value: val, label });
  }
  return out;
}

/* ---------------- fallback builder (no LLM / LLM failed) ---------------- */
export function buildFallback(profile, shotUrl) {
  const zh = /^zh/i.test(profile.lang || '');
  const url = profile.url;
  const host = hostOf(url);
  const rawName = (profile.siteName || profile.ogTitle || profile.title || host).trim();
  const name = cut((rawName.split(/\s*[-–—|·]\s*/)[0] || rawName).trim(), 28);
  const ascii = name.match(/^[A-Za-z0-9]+/);
  const mark = ascii ? ascii[0].slice(0, 6) : name.slice(0, 2);
  const tagline = cut(profile.description || profile.ogDesc || profile.h1[0] || (zh ? `${name}，让事情更简单。` : `${name}, made simple.`), 60);

  const accent = pickAccent(profile);
  const bg = toHex(mix(WHITE, parseColor(accent), 0.05));
  const theme = {
    bg, soft: toHex(mix(WHITE, INK, 0.06)), ink: toHex(INK), muted: toHex(mix(INK, WHITE, 0.55)),
    accent, accent2: '#1F6FF5', dark: toHex(DARK), music: pickMusic(accent),
  };

  const cand = [...profile.h2, ...profile.h3, ...profile.buttons, ...profile.li]
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 3 && s.length <= 22 && !/^(登录|注册|sign in|log in|sign up|learn more|了解更多|立即下载|menu|菜单)$/i.test(s));
  const uniq = [...new Set(cand)];
  const generic = zh
    ? [{ title: '一步上手', desc: '打开即用，不需要学习成本。' }, { title: '多端可用', desc: '电脑、平板、手机随时接着用。' }, { title: '稳定可靠', desc: '把基本功做扎实，日常使用更省心。' }]
    : [{ title: 'Easy to start', desc: 'Open it and go, no learning curve.' }, { title: 'Works everywhere', desc: 'Pick up where you left off on any device.' }, { title: 'Built to last', desc: 'The fundamentals done right.' }];
  const genericDesc = zh
    ? ['打开即用，不需要学习成本。', '电脑、平板、手机随时接着用。', '把基本功做扎实，日常使用更省心。']
    : ['Open it and go, no learning curve.', 'Pick up where you left off on any device.', 'The fundamentals done right.'];
  const items = uniq.slice(0, 3).map((t, i) => ({ title: cut(t, 20), desc: genericDesc[i] }));
  while (items.length < 3) { const g = generic[items.length]; items.push({ title: g.title, desc: g.desc }); }

  const stats = extractStats(profile, zh);
  const scenes = [];
  scenes.push({
    id: 'hook', template: 'title', duration: 3.2,
    eyebrow: zh ? `${name} · ${host}` : `${name} · ${host}`,
    headline: [name], sub: tagline, url: host,
  });
  scenes.push({
    id: 'statement', template: 'statement', duration: 3.8,
    eyebrow: zh ? '一句话说清楚' : 'In one line',
    headline: splitHeadline(tagline, zh ? 12 : 16),
    highlightLine: 1, sub: cut(profile.bodyText.replace(tagline, '').trim() || tagline, 90),
    mark: host.toUpperCase(),
  });
  scenes.push({
    id: 'reveal', template: 'screenshot', duration: 6.6,
    eyebrow: host, headline: zh ? '打开，就是它' : 'See it for yourself',
    shot: shotUrl, url: host,
    callouts: [
      { title: zh ? '一眼看懂' : 'At a glance', text: zh ? '首屏就把价值讲明白' : 'The value, above the fold', x: 1300, y: 424, delay: 1.9 },
      { title: zh ? '马上开始' : 'Get started', text: zh ? '核心入口就在手边' : 'The main action is right there', x: 196, y: 800, delay: 3.1 },
    ],
  });
  scenes.push({
    id: 'features', template: 'features', duration: 5.6,
    eyebrow: zh ? '核心亮点' : 'Highlights',
    headline: zh ? '为什么值得一试' : 'Why it stands out',
    items, foot: zh ? '简单 · 好用 · 可靠' : 'Simple · Useful · Reliable',
  });
  if (stats.length >= 2) {
    const nums = stats.map((s) => { const mm = s.value.match(/^(\d[\d,.]*)\s*(.*)$/); return { value: Math.round(parseFloat((mm?.[1] || '0').replace(/,/g, ''))), unit: mm?.[2] || '+', label: s.label }; });
    scenes.push({ id: 'proof', template: 'stats', duration: 3.2, eyebrow: zh ? '一些数字' : 'By the numbers', headline: zh ? '用数字说话' : 'Proof in numbers', note: host.toUpperCase(), items: nums });
  }
  scenes.push({
    id: 'cta', template: 'cta', duration: 3.6, brand: name,
    headline: zh ? `现在，开始使用 ${name}` : `Start with ${name} today`,
    sub: zh ? '免费开始 · 立即体验' : 'Free to get started',
    url: host, foot: zh ? `访问 ${host}` : `Visit ${host}`,
  });
  // 总时长对齐 24s
  scaleDurations(scenes);

  const caption = (zh
    ? `${name}：${tagline}。${items.map((i) => i.title).join('、')}。现在就来 ${host} 体验。`
    : `${name}: ${tagline}. ${items.map((i) => i.title).join(', ')}. Try it at ${host}.`);
  return {
    site: { name, url, language: zh ? 'zh' : 'en' },
    brand: { mark, name },
    strategy: {
      positioning: tagline,
      audience: zh ? '想快速了解这款产品的访客' : 'Visitors who want the short version',
      keyMessage: tagline,
      tone: 'confident',
      talkingPoints: items.map((i) => i.title),
      channelNote: zh ? '适合官网首屏、社媒信息流与产品发布帖' : 'Works for a landing hero, social feed or launch post',
    },
    theme,
    scenes,
    poster: { headline: [name], sub: tagline, url: host, shot: shotUrl },
    caption: cut(caption, 560),
  };
}

function scaleDurations(scenes) {
  const sum = scenes.reduce((a, s) => a + (+s.duration || 3), 0);
  const k = TARGET_SEC / sum;
  let acc = 0;
  scenes.forEach((s, i) => {
    let d = Math.round((+s.duration || 3) * k * 10) / 10;
    if (i === scenes.length - 1) d = Math.round((TARGET_SEC - acc) * 10) / 10;
    s.duration = Math.max(1.5, d);
    acc += s.duration;
  });
  const diff = Math.round((TARGET_SEC - acc) * 10) / 10;
  scenes[scenes.length - 1].duration = Math.round((scenes[scenes.length - 1].duration + diff) * 10) / 10;
}

/* ---------------- LLM ---------------- */
const SYSTEM = `You are a senior brand strategist, motion-design director and copywriter.
You turn a website profile into a 24-second launch video storyboard plus a short campaign plan.
Reply with ONE JSON object only, no markdown, no commentary.
Rules:
- Write all copy in the SAME language as the site (zh for Chinese sites, en otherwise).
- 5 or 6 scenes, templates in this order: title, statement, screenshot, features, [stats], cta.
- title.headline: array of 1-2 very short lines (<= 10 CJK chars / <= 5 words each); sub: one sentence <= 40 chars.
- statement.headline: array of 2 short lines, highlightLine: 1; sub: one sentence <= 60 chars.
- screenshot.headline: one short line <= 18 chars; callouts: exactly 2 items {title <= 6 chars, text <= 16 chars}, based on real page content.
- features.headline: one short line; items: exactly 3 {title <= 8 chars, desc <= 26 chars}.
- stats (optional, only if the site states real numbers): items 2-3 {value: integer, unit: short string like 亿+ / % / 年 / k, label <= 14 chars}. NEVER invent numbers.
- cta.headline: one line <= 20 chars including brand name; sub <= 20 chars; foot <= 24 chars.
- theme: 6-digit hex colors derived from the site's brand look: bg (very light), soft (light neutral), ink (dark text), muted (secondary text), accent (brand color, readable on white), accent2, dark. accent must have >= 3:1 contrast with white.
- music: one of "upbeat-120bpm", "driving-128bpm", "chill-96bpm".
- strategy: positioning, audience, keyMessage, tone, talkingPoints (3 short strings), channelNote.
- caption: 2-4 sentences, <= 500 chars, includes the product name and the domain.`;

function userPrompt(profile, host) {
  const compact = {
    url: profile.url, domain: host, lang: profile.lang,
    title: profile.title, description: profile.description, keywords: profile.keywords,
    siteName: profile.siteName, ogTitle: profile.ogTitle, ogDesc: profile.ogDesc,
    h1: profile.h1, h2: profile.h2.slice(0, 8), h3: profile.h3.slice(0, 6),
    buttons: profile.buttons.slice(0, 8), li: profile.li.slice(0, 12),
    bodyText: (profile.bodyText || '').slice(0, 2400),
    brandColors: [profile.themeColor, profile.bodyBg, profile.bodyColor, ...(profile.accents || []).slice(0, 14)].filter(Boolean),
  };
  return `Site profile:\n${JSON.stringify(compact)}\n\nReturn the JSON storyboard now.`;
}

async function callLLM(profile, host) {
  const key = process.env.OPENROUTER_API_KEY;
  const model = process.env.LLM_MODEL || 'anthropic/claude-sonnet-4.5';
  if (!key) throw new Error('no OPENROUTER_API_KEY');
  const rawBase = (process.env.LLM_BASE_URL || 'https://openrouter.ai/api/v1').trim().replace(/\/+$/, '');
  const endpoint = /\/chat\/completions$/.test(rawBase) ? rawBase : `${rawBase}/chat/completions`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST', signal: ctl.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'website2video' },
      body: JSON.stringify({
        model, temperature: 0.7, max_tokens: 2400,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: userPrompt(profile, host) }],
      }),
    });
    if (!res.ok) throw new Error(`openrouter ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content || '';
    const json = JSON.parse(content.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, ''));
    return { json, usage: data.usage };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- normalize LLM output on top of fallback ---------------- */
function normalizeLLM(raw, fallback, profile, shotUrl, host) {
  const out = JSON.parse(JSON.stringify(fallback));
  const hex = (v, alt) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toUpperCase() : alt);
  if (raw.theme && typeof raw.theme === 'object') {
    out.theme = {
      bg: hex(raw.theme.bg, out.theme.bg), soft: hex(raw.theme.soft, out.theme.soft),
      ink: hex(raw.theme.ink, out.theme.ink), muted: hex(raw.theme.muted, out.theme.muted),
      accent: hex(raw.theme.accent, out.theme.accent), accent2: hex(raw.theme.accent2, out.theme.accent2),
      dark: hex(raw.theme.dark, out.theme.dark),
      music: Object.values(MUSIC).includes(raw.theme.music) ? raw.theme.music : out.theme.music,
    };
    // 保证 accent 与白字对比度
    const a = fixAccent(parseColor(out.theme.accent));
    out.theme.accent = toHex(a);
    if (contrast(parseColor(out.theme.ink), parseColor(out.theme.bg)) < 7) out.theme.ink = toHex(INK);
  }
  if (raw.strategy && typeof raw.strategy === 'object') {
    out.strategy = {
      positioning: cut(raw.strategy.positioning || out.strategy.positioning, 80),
      audience: cut(raw.strategy.audience || out.strategy.audience, 60),
      keyMessage: cut(raw.strategy.keyMessage || out.strategy.keyMessage, 80),
      tone: cut(raw.strategy.tone || 'confident', 20),
      talkingPoints: Array.isArray(raw.strategy.talkingPoints) ? raw.strategy.talkingPoints.slice(0, 4).map((s) => cut(s, 40)) : out.strategy.talkingPoints,
      channelNote: cut(raw.strategy.channelNote || out.strategy.channelNote, 80),
    };
  }
  if (Array.isArray(raw.scenes) && raw.scenes.length >= 4) {
    const scenes = [];
    for (const s of raw.scenes.slice(0, 7)) {
      const tpl = TEMPLATES.includes(s.template) ? s.template : null;
      if (!tpl) continue;
      const dur = Math.max(2, Math.min(9, +s.duration || 4));
      const sc = { id: s.id || tpl, template: tpl, duration: dur };
      if (tpl === 'title') {
        sc.eyebrow = cut(s.eyebrow || host, 30);
        sc.headline = Array.isArray(s.headline) && s.headline.length ? s.headline.slice(0, 2).map((l) => cut(l, 16)) : fallback.scenes[0].headline;
        sc.sub = cut(s.sub || '', 46); sc.url = host;
      } else if (tpl === 'statement') {
        sc.eyebrow = cut(s.eyebrow || '', 26);
        sc.headline = Array.isArray(s.headline) && s.headline.length ? s.headline.slice(0, 2).map((l) => cut(l, 18)) : fallback.scenes[1].headline;
        sc.highlightLine = s.highlightLine === 0 ? 0 : (sc.headline.length > 1 ? 1 : 0);
        sc.sub = cut(s.sub || '', 70); sc.mark = cut(s.mark || host.toUpperCase(), 24);
      } else if (tpl === 'screenshot') {
        sc.eyebrow = cut(s.eyebrow || host, 30); sc.headline = cut(s.headline || 'See it in action', 24);
        sc.shot = shotUrl; sc.url = host;
        const cs = Array.isArray(s.callouts) ? s.callouts.slice(0, 2) : [];
        sc.callouts = [0, 1].map((i) => ({
          title: cut(cs[i]?.title || (i === 0 ? 'At a glance' : 'Get started'), 8),
          text: cut(cs[i]?.text || '', 20),
          x: i === 0 ? 1300 : 196, y: i === 0 ? 424 : 800, delay: i === 0 ? 1.9 : 3.1,
        }));
      } else if (tpl === 'features') {
        sc.eyebrow = cut(s.eyebrow || '', 26); sc.headline = cut(s.headline || '', 24);
        const items = Array.isArray(s.items) ? s.items.slice(0, 3) : [];
        const fb = fallback.scenes.find((x) => x.template === 'features').items;
        sc.items = [0, 1, 2].map((i) => ({ title: cut(items[i]?.title || fb[i].title, 12), desc: cut(items[i]?.desc || fb[i].desc, 32) }));
        sc.foot = cut(s.foot || '', 30);
      } else if (tpl === 'stats') {
        sc.eyebrow = cut(s.eyebrow || '', 26); sc.headline = cut(s.headline || '', 24); sc.note = cut(s.note || host.toUpperCase(), 24);
        const items = Array.isArray(s.items) ? s.items.slice(0, 3) : [];
        sc.items = items.map((it) => ({ value: Math.max(0, Math.round(+it.value || 0)), unit: cut(it.unit || '+', 4), label: cut(it.label || '', 18) }));
        if (!sc.items.length) continue;
      } else if (tpl === 'cta') {
        sc.brand = cut(s.brand || fallback.brand.name, 24);
        sc.headline = cut(s.headline || fallback.scenes[fallback.scenes.length - 1].headline, 28);
        sc.sub = cut(s.sub || '', 26); sc.url = host; sc.foot = cut(s.foot || '', 30);
      }
      scenes.push(sc);
    }
    if (scenes.length >= 4 && scenes[0].template === 'title' && scenes[scenes.length - 1].template === 'cta') {
      scaleDurations(scenes);
      out.scenes = scenes;
    }
  }
  if (typeof raw.caption === 'string' && raw.caption.trim().length > 10) out.caption = cut(raw.caption, 560);
  const hook = out.scenes[0];
  out.poster = { headline: hook.headline.slice(0, 2), sub: cut(hook.sub || fallback.poster.sub, 46), url: host, shot: shotUrl };
  return out;
}

/* ---------------- entry ---------------- */
export async function buildBrief(profile, { jobDir, shotUrl }) {
  const host = hostOf(profile.url);
  const fallback = buildFallback(profile, shotUrl);
  let brief = fallback;
  let meta = { source: 'fallback' };
  if (process.env.OPENROUTER_API_KEY) {
    try {
      const t0 = Date.now();
      const { json, usage } = await callLLM(profile, host);
      brief = normalizeLLM(json, fallback, profile, shotUrl, host);
      meta = { source: 'llm', model: process.env.LLM_MODEL || 'anthropic/claude-sonnet-4.5', ms: Date.now() - t0, usage };
    } catch (e) {
      meta = { source: 'fallback', error: String(e.message || e).slice(0, 200) };
    }
  }
  brief.meta = meta;
  brief.musicSeconds = TRACK_SEC[brief.theme.music] || 24;
  fs.writeFileSync(path.join(jobDir, 'brief.json'), JSON.stringify(brief, null, 2));
  return brief;
}

export function briefToMarkdown(brief) {
  const s = brief.strategy;
  const lines = [];
  lines.push(`# Campaign plan — ${brief.brand.name}`, '');
  lines.push(`**Site:** ${brief.site.url}  `);
  lines.push(`**Positioning:** ${s.positioning}  `);
  lines.push(`**Audience:** ${s.audience}  `);
  lines.push(`**Key message:** ${s.keyMessage}  `);
  lines.push(`**Tone:** ${s.tone}  `);
  lines.push(`**Channel note:** ${s.channelNote}  `);
  lines.push(`**Music:** ${brief.theme.music}`, '');
  lines.push('## Talking points', ...s.talkingPoints.map((t) => `- ${t}`), '');
  lines.push('## Storyboard', '| # | Template | Duration | Copy |', '|---|---|---|---|');
  let acc = 0;
  brief.scenes.forEach((sc, i) => {
    const text = sc.headline ? (Array.isArray(sc.headline) ? sc.headline.join(' / ') : sc.headline) : (sc.items || []).map((x) => x.title || `${x.value}${x.unit}`).join(' · ');
    lines.push(`| ${i + 1} | ${sc.template} | ${sc.duration.toFixed(1)}s (${acc.toFixed(1)}–${(acc + sc.duration).toFixed(1)}s) | ${text} |`);
    acc += sc.duration;
  });
  lines.push('', '## Caption', '', brief.caption, '');
  lines.push(`_Theme:_ ${JSON.stringify(brief.theme)}`);
  return lines.join('\n');
}

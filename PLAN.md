# 开发方案：URL → 发布视频（Launch Video）

> 对应面试题 `README.md`。目标：约 1.5 小时内交付一个**线上可访问**的 Web 应用：输入一个网站 URL → 输出 `video.mp4` / `poster.png` / `caption.txt`，外加一份可展示的"宣传方案"。

---

## 0. 一句话方案

**Playwright 抓取站点 → 一次 LLM 结构化调用产出「宣传方案 + 分镜脚本 JSON」→ 自研的确定性 HTML/CSS 动画运行时逐帧截图 → ffmpeg 合成 H.264 + 音乐 → 同一套渲染器出封面。** 整套跑在一个 Docker 容器里，部署到带持久卷的托管平台（Railway；Zeabur 已于 2026-12-31 停服，不要用）。

核心取舍：**不调用视频生成模型，也不调用图片生成模型。** 视频由"LLM 写脚本 + 代码渲染动效"完成。三个理由（详见 §2.1）：文字清晰可读、品牌还原准确、成本≈0 且 10 分钟内稳定出片。

---

## 1. 架构与数据流

```
浏览器 (React SPA)
   │  POST /api/jobs {url}        ← 返回 jobId
   │  GET  /api/jobs/:id/events   ← SSE 实时进度
   ▼
Node 22 单进程（Express，长驻）
   ├─ Stage 1  scrape.ts   Playwright 访问目标站：正文/标题/配色/字体/截图/语言
   ├─ Stage 2  brief.ts    OpenRouter LLM：站点画像 → 宣传方案 + 分镜 JSON（zod 校验）
   ├─ Stage 3  render.ts   本地 player.html + window.__seek(t) 逐帧截图（N 个页面并行）
   ├─ Stage 4  encode.ts   ffmpeg：帧序列 + 音乐 → video.mp4；poster.png
   └─ Stage 5  caption     写入 caption.txt / brief.md
   ▼
/data/jobs/<jobId>/  (持久卷)   → 静态路由 /files/<jobId>/video.mp4 等
```

| 阶段 | 做什么 | 技术 | 超时 | 典型耗时 |
|---|---|---|---|---|
| 1 抓取 | 渲染页面、提取文案/配色/字体/截图 | Playwright Chromium | 25s | 5–12s |
| 2 策划 | 生成宣传方案 + 分镜 + 文案 | OpenRouter LLM | 60s | 10–25s |
| 3 渲染 | 720–840 帧 1920×1080 截图 | Playwright + 自研 seek 运行时 | 300s | 40–120s |
| 4 封装 | H.264 + AAC + 封面 | ffmpeg | 90s | 15–40s |
| 合计 | | | 总闸 8 min | **约 1.5–3.5 min** |

> 时间预算是硬约束：题目要求**单次生成 < 10 分钟**，且要测两个 URL。上面的典型值留了 3 倍余量。

---

## 2. 三个关键决策

### 2.1 视频：代码渲染，而不是视频生成模型

| 维度 | 代码渲染（选它） | 视频生成模型（Kling / Runway 等） |
|---|---|---|
| 文字 | 100% 清晰、拼写正确 | 画面里的文字经常乱码/变形 |
| 品牌还原 | 直接用站点的真实配色、字体、文案、截图 | 只能"感觉像"，无法精确 |
| 可控性 | 精确到帧：时长、节奏、20–30s 硬约束 | 抽卡，时长/内容难控 |
| 稳定性 | 确定性输出，可复现、可回归测试 | 排队 + 失败重试，可能超 10 分钟 |
| 成本 | ≈ 0（只有一次 LLM 调用） | 单条几元到几十元，200 元预算很快见底 |
| "为这个站而做" | 截图+原文案+站点配色，天然贴站 | 容易变成通用氛围片 |

**这是本题"判断力"的核心叙事**：发布视频的信息传达 > 奇观；20–30 秒里观众要读到产品名、价值主张、3 个卖点、CTA，这些必须可读、准确、按站点品牌来。所以选择"动效设计（motion graphics）"路线。

- **Remotion** 也考虑过（React 写视频），但需要额外打包/渲染管线、版本 API 变动大，且帧级 seek 控制不如自研 150 行运行时直接；不采用。
- 何时才考虑视频模型：如果时间富余，可给"背景氛围层"加一段 AI 生成的抽象底纹（不承载文字）。**默认不做**，避免引入第二个付费 API 与不确定性。
- 规则合规：只用了通用工具（Playwright、ffmpeg、sharp、Express、React），没有用任何"URL→视频"的产品/模板/技能/提示词包，符合 `AGENTS.md`。

### 2.2 策划/文案/分镜：一次 LLM 结构化调用

- 不做多轮 agent、不做"批评-修改"循环——**一次调用出完整 JSON**，延迟低、成本低、可复现。
- 模型只负责它擅长的：**理解站点、选故事、写文案、定配色/字体/音乐气质、排场景顺序**。
- 视觉实现交给代码里的 6 个场景模板（§4），保证下限与一致性。
- 输出用 **JSON Schema 约束 + zod 校验**；失败自动重试 1 次（附错误信息），再失败用内置兜底分镜（从站点标题/描述拼一个 4 场景版本），保证流程永不空转。

### 2.3 部署：单容器长驻进程 + 持久卷

- 不能用 Vercel / Netlify / Cloudflare Workers：没有 ffmpeg 和 Chromium，函数超时 10s–300s，无法跑后台任务。
- 需要一个 **常驻 Node 进程 + 2 vCPU / 2–4GB 内存 + 10GB 持久盘 + 公网 HTTPS**。Railway（Hobby/Trial）或自有 VPS 的 Docker 部署满足；1GB 内存也能跑，见 §6.6。
- 任务队列用**进程内串行队列**（`MAX_CONCURRENT_JOBS=1`）：渲染吃 CPU，两个任务并行只会互相拖慢、逼近 10 分钟红线；第二个任务排队并在 UI 显示排队位置。
- **Day-0 先部署骨架**（hello world 容器上线），再往里填功能——部署是本题最大不确定性，必须最早消除。

---

## 3. 模块设计

### 3.1 抓取 `server/pipeline/scrape.ts`

1. **URL 校验与 SSRF 防护**：只允许 `http/https`；解析 DNS 后拒绝私有网段（10/8、172.16/12、192.168/16、127/8、169.254/16、::1、fc00::/7）；限制重定向次数与响应体大小。
2. Playwright 打开页面：viewport 1440×900，`waitUntil: 'networkidle'` 兜底 `domcontentloaded` + 等待 1.5s；设置真实 UA、`locale`、`Accept-Language`。
3. **提取站点画像 `SiteProfile`**：
   - `title / description / og:title / og:description / og:image / theme-color / lang`
   - `h1/h2/h3` 全部、正文段落（去重、截断到 ~5000 字符）、导航项、按钮/CTA 文案、`<li>` 列表
   - **配色**：`body` 的背景/前景色 + 按钮/链接/主视觉的 computed color，聚类出 `bg / ink / accent` 候选；再和 `theme-color` 合并
   - **字体**：标题与正文的 `font-family`（映射到我们内置的字体家族）
   - **截图**：首屏 `hero.jpg`（1440×900，JPEG q90）；滚动一屏后的 `body.jpg`（可选）
   - **logo**：`header img` / `link[rel=icon]` / og:image 的候选 URL，下载后由前端选择展示
4. **降级**：Playwright 超时/被反爬拦截 → 用 `fetch` + 正则/解析 meta 与正文；再失败返回明确错误（"无法访问该网址"），不抛 500。
5. 所有抓取结果存 `site.json`，便于调试与复现。

### 3.2 策划 `server/pipeline/brief.ts`

输入：`SiteProfile`（文本截断、去掉脚本噪声）+ 规则清单。输出 `Storyboard`：

```jsonc
{
  "site": { "name": "Acme", "url": "https://acme.com", "language": "en" },
  "strategy": {                       // ← 这就是"宣传方案"，直接渲染在 UI 面板
    "positioning": "一句话定位",
    "audience": "目标人群",
    "keyMessage": "核心信息",
    "tone": "confident | warm | playful | technical",
    "talkingPoints": ["卖点1", "卖点2", "卖点3"],
    "channelNote": "适合投放的渠道与一句话理由"
  },
  "theme": {
    "bg": "#0B0B0F", "surface": "#14141A", "ink": "#F5F5F7", "muted": "#A1A1AA",
    "accent": "#6366F1", "accent2": "#22D3EE",
    "fontDisplay": "Space Grotesk", "fontBody": "Inter",
    "music": "driving-128bpm"
  },
  "scenes": [
    { "id": "hook",     "template": "title",      "duration": 3.0, "eyebrow": "LAUNCH",
      "headline": "Ship faster", "sub": "…", "visual": "logo" },
    { "id": "problem",  "template": "statement",  "duration": 3.5, "headline": "…", "sub": "…",
      "stat": { "value": "10×", "label": "faster releases" } },
    { "id": "reveal",   "template": "screenshot", "duration": 6.5, "headline": "…", "sub": "…",
      "shot": "hero", "focus": "top", "callouts": [{ "text": "…", "x": 0.72, "y": 0.28 }] },
    { "id": "features", "template": "features",   "duration": 5.5, "headline": "…",
      "items": [{ "title": "…", "desc": "…" }, { "title": "…", "desc": "…" }, { "title": "…", "desc": "…" }] },
    { "id": "proof",    "template": "stats",      "duration": 4.0, "items": [{ "value": "…", "label": "…" }] },
    { "id": "cta",      "template": "cta",        "duration": 4.0, "headline": "…", "sub": "…", "url": "acme.com" }
  ],
  "poster": { "sceneId": "reveal", "t": 3.0 },
  "caption": "2–4 句社交文案"
}
```

服务端校验（zod）并做**后处理**，不信任模型：
- 场景数 5–6，`duration` 总和钳制到 22–28s；
- 标题字数上限（英文 ≤ 8 词 / 中文 ≤ 14 字），超了截断或让模型重写；
- `music` 必须是三首内置曲目之一；
- 颜色必须是合法 hex，并做**对比度自动修复**（`ink` vs `bg`、`accent` vs `bg` 计算 WCAG 对比度，不足 4.5 就调亮度）；
- `template` 必须是已知的 6 种之一，否则映射到 `statement`；
- 所有数字类断言（stats）只允许来自站点原文，prompt 里明令"不得编造数据"。

### 3.3 渲染 `server/pipeline/render/`

**确定性是关键**：不使用 CSS `animation/transition`（依赖真实时钟，截图会漂移），而是纯 JS 计算。

`player.html` 暴露：

```js
window.__duration = 26000;            // ms
window.__seek = (t) => { /* 根据 t 找到当前场景与本地进度，
                           计算每个元素的 transform/opacity/clip-path 并直接写 style */ };
```

所有动效 = `t` 的纯函数（入场缓动、错峰 stagger、Ken Burns 缩放、数字滚动）。同一 `t` 永远得到同一画面。

**截图编排**：

```ts
// 1 个浏览器，N=3~4 个 page 并行，各负责一段连续帧区间
const fps = 30;
for (const t of myFrames) {
  await page.evaluate((ms) => window.__seek(ms), t);
  await page.screenshot({ path: `frames/${idx}.jpg`, type: 'jpeg', quality: 92 });
}
```

- 输出 JPEG 中间帧（比 PNG 快 2–3 倍，H.264 编码前无损性足够）；`poster` 单独用 PNG。
- 避免 `backdrop-filter / blur / 大面积 box-shadow`（截图极慢）；用预生成的渐变 PNG/径向光斑代替。
- 容器内 Chromium 启动参数：`--no-sandbox --disable-dev-shm-usage --font-render-hinting=none`。
- 内置字体随镜像打包（不依赖外网）：`Inter`、`Space Grotesk`、`Playfair Display`、`Noto Sans SC`、`Noto Serif SC`（中文站点用）。
- 若渲染超时，自动降级到 24fps 重跑（时长规格不受 fps 约束）。
- **转场实现**（demo 已验证）：不用跨场景叠化。每个场景开头放一块与自身背景同色的全屏 `.wipe` 遮罩，进场 0.55s 内滑出（`translateY/X -100%`）；场景切换发生在"新场景遮罩完全盖住屏幕"的瞬间，观众看不到硬切。
- **实测性能**（本机 Chrome + 4 page 并行）：720 帧 / 24s 视频，截图 12.7s + 编码 4.3s，全流程 18.5s；本地开发可用 `channel: 'chrome'` + `ffmpeg-static`，不必装 Docker。
- **screenshot 模板的构图坑**：推近用 `transform-origin: 0 0`（居中/右下 origin 会裁掉左侧 logo）；浏览器框高度要留足，框宽 1680 时高度 ≥ 772（bar 52 + shot 720），否则页面底部登录按钮会被切半。

### 3.4 音频与封装 `server/pipeline/encode.ts`

```bash
# 注意：三首素材实际只有 24.0 / 24.38 / 25.0 秒，视频必须 ≤ 曲长，或循环音乐
ffmpeg -y -framerate 30 -i frames/%05d.jpg \
  -stream_loop -1 -i assets/music/<track>.wav \
  -filter_complex "[1:a]atrim=0:24,afade=t=in:st=0:d=0.6,afade=t=out:st=22.4:d=1.6,loudnorm=I=-15:TP=-1.5:LRA=11[a]" \
  -map 0:v -map "[a]" \
  -c:v libx264 -preset medium -crf 18 -pix_fmt yuv420p -profile:v high -r 30 \
  -c:a aac -b:a 192k -t 24 -movflags +faststart video.mp4
```

- **不要用 `-shortest`**：demo 实测它会把视频截到音频长度（24s），直接砍掉结尾 CTA。改用 `-stream_loop -1` + `-t <总时长>`，视频长度由分镜决定。
- 音乐选择由 LLM 按站点气质从三首里挑（`upbeat-120` / `driving-128` / `chill-96`），按视频实际时长裁剪 + 首尾淡入淡出 + 响度归一。demo 用 `upbeat-120`（24.0s），分镜总长对齐到 24.0s 整。
- 封装后立刻 `ffprobe` 自检：分辨率 1920×1080、`h264`、时长 20–30s、存在 audio stream。不通过则任务标记失败并给出原因（也是最好的自动化验证）。
- 可选加分（时间富余才做）：用 TTS 加一句 6–10 秒的旁白，压在音乐下；**默认不做**，避免中英文音色/对不上节奏的风险。

### 3.5 封面 `poster.png`

- 不走"截一帧"：用同一个主题/组件、专门的 `poster` 布局渲染**静止的完成态**（标题 + 站点截图 + 品牌色块 + logo），保证构图是设计过的，且与视频同风格。
- 1920×1080 PNG，单次截图。
- **截图容器要接近原图 16:10 比例**（demo 用 940×586 + `object-fit: cover; object-position: center top`）：容器比原图更宽会把登录框/右侧内容裁掉，比原图更窄会把顶部导航裁掉。

### 3.6 文案 `caption.txt` + 方案 `brief.md`

- `caption.txt`：2–4 句，含产品名、核心价值、URL；总长 ≤ 600 字符；不做 hashtag 堆砌（最多 2–3 个）。
- 额外产出 `brief.md`（宣传方案：定位/受众/核心信息/3 个卖点/分镜表/音乐选择理由），UI 面板展示 + 可下载。题目只要求 3 个文件，第 4 个是加分项，不抢主位。

---

## 4. 视觉与动效规范（"品味"分的主要来源）

**6 个场景模板**（参数化，LLM 只填内容）：

| 模板 | 用途 | 画面 | 动效 |
|---|---|---|---|
| `title` | 开场钩子 | 品牌色场 + 大标题 + logo/eyebrow | 逐词上浮揭示，遮罩裁切，logo 延迟淡入 |
| `statement` | 痛点/主张 | 极简文字 + 可选大数字 | 行内高亮扫过，数字从 0 滚动 |
| `screenshot` | 产品亮相 | 站点真实截图放在浏览器/设备框里，缓慢推近 + 标注气泡 | Ken Burns 缩放，气泡按点位依次弹出 |
| `features` | 3 个卖点 | 三栏卡片，站点色点缀 | 卡片错峰上移 + 数字/图标计数 |
| `stats` | 证据/数据 | 2–3 个大数字 | 数字滚动 + 分隔线展开 |
| `cta` | 收尾 | logo + 口号 + URL + 品牌色底 | 色块擦除进入，URL 打字机/下划线 |

**统一规范（写进 `player.html` 的常量）**：
- 动效只用 `transform` 与 `opacity`；缓动统一 `cubic-bezier(.16,1,.3,1)`（入场）与 `.7,0,.84,0`（退场）；入场 400–600ms，错峰 80ms。
- 8pt 栅格；安全边距 96px；标题字号 clamp 到 64–132px；正文 ≥ 28px（1080p 下手机也看得清）。
- 每场景 1 个视觉焦点；同屏文字不超过 3 层（eyebrow / 标题 / 副文）。
- 转场：色块擦除 / 硬切 / 同色系叠化，**不用**旋转翻页、百叶窗等廉价特效。
- 浅色站点走"纸白 + 墨黑 + 站点强调色"，深色站点走"深底 + 高亮强调色"；所有颜色来自 `theme`，模板内不写死色值。
- 节奏：钩子 2.5–3s，产品亮相最长 6–7s，总长 24–28s；最后 1s 留 CTA 阅读时间。

---

## 5. 模型 API 方案

| 项 | 方案 |
|---|---|
| 供应商 | **OpenRouter**（一个 key 通吃主流模型，OpenAI 兼容 `/chat/completions`，方便随时换模型） |
| 模型 | 选当前列表里第一梯队的通用模型（Claude Sonnet / Gemini Pro / GPT 级别，按 OpenRouter 当下模型 ID 填写）；通过 `LLM_MODEL` 环境变量配置，不写死在代码里 |
| 调用方式 | 单次调用，`temperature: 0.7`，`max_tokens: 2500`，`response_format: json_schema`（模型支持则用，否则 `json_object` + zod 校验） |
| 提示词 | system：资深品牌策略 + 动效导演 + 文案；user：`SiteProfile` JSON + 硬性规则（时长/字数/禁止编造数据/模板枚举/配色对比度/语言跟随站点） |
| 失败处理 | 60s 超时；JSON 解析失败或 zod 失败 → 把错误回传给模型重试 1 次；再失败 → 兜底分镜（4 场景：title/screenshot/statement/cta，用站点标题与描述填充） |
| 成本 | 单任务约 4–8k 输入 + 1.5k 输出 token，≈ ¥0.1–0.4；两个测试 URL 总成本远低于 200 元报销额度 |
| 其他模型 | **不需要**图像生成（封面来自渲染器）、**不需要**视频生成（§2.1）、**不需要** TTS（音乐足够） |
| 密钥管理 | 只放平台环境变量，`.env` 进 `.gitignore`，不提交、不打印到日志 |
| 观测 | 每个 job 记录：各阶段耗时、模型名、token 用量、估算成本、是否走了降级路径，写入 `job.json` 并在 UI 折叠展示 |

---

## 6. 部署方案

### 6.1 平台选型（2026-12 复核）

| 平台 | 结论 | 说明 |
|---|---|---|
| **Railway Hobby** | ✅ 首选（要稳） | $5/月含 $5 用量；**不休眠**；48GB RAM / 5GB Volume / 镜像上限 100GB；需要绑卡（post-paid） |
| **Railway Trial** | ⚠️ 过渡（30 天） | 新账号默认 30 天 Trial：**1GB RAM / 共享 vCPU / 不休眠**、$5 一次性额度、不用绑卡；**必须连 GitHub 完成验证**，否则是 Limited Trial（出站网络受限，抓取和调 LLM 会失败） |
| **Railway Free** | ⚠️ 可作零成本提交方案 | $0、无卡、每月 $5 额度（够用）；每服务 **0.5GB RAM / 1 vCPU**、0.5GB 卷 + **10GB bucket**、镜像≤4GB；**5–10 分钟无出站流量休眠、下次请求自动唤醒**（休眠不计费，冷启动几秒）；需按 §6.6 做 512MB 适配并探针实测 |
| Fly.io | 备选 | 按量计费、可 scale-to-zero、支持 volume；需绑卡 + 装 flyctl，首次配置多 10 分钟 |
| 自有 VPS + Docker + Caddy | 备选（最稳） | 固定月费、完全可控、不会休眠；需要一台服务器 + 域名（Caddy 自动 HTTPS） |
| Oracle Cloud Always Free (ARM) | 备选（免费永久） | 2 OCPU / 12GB RAM / 200GB 盘（2026-06 配额从 4C24G 减半）；Docker + Caddy；需信用卡验证、ARM 容量可能缺货；约 30 分钟 |
| 腾讯云/阿里云香港轻量 | 备选（国内最稳） | ¥30–60/月，2C2G，无需备案；Docker + Caddy + DuckDNS 子域；约 20 分钟 |
| Hugging Face Spaces (Docker) | ❌ 不推荐 | 2026-12 复核：创建 Docker Space 需 PRO（$9/月）；CPU Basic（2 vCPU/16GB）空闲仍会休眠，要常驻得再买 CPU Upgrade（$0.03/h≈$22/月）；50GB 盘非持久；不如 Railway Hobby $5 或 Oracle ARM |
| 本机/家里电脑 + cloudflared 隧道 | ❌ 仅演示 | 违反 README「runs independently of your computer」；电脑休眠/断网即挂 |
| **Zeabur** | ❌ **已停服** | 官方公告 2026-12-31 全面停服、数据删除（2026-10 宣布）。不要再选 |
| Render 免费版 | ❌ | 15 分钟无访问休眠、512MB，违背"持续可测"；付费 2GB 档要 $25/月 |
| Vercel / Netlify / Workers | ❌ | 无 ffmpeg/Chromium、函数超时短、不能跑长任务 |

### 6.2 Dockerfile（用 Playwright 官方镜像，构建最快）

```dockerfile
# 版本必须与 package.json 里的 playwright 一致（当前 1.66.0）；tag 不存在就换 -jammy
FROM mcr.microsoft.com/playwright:v1.66.0-noble
WORKDIR /app
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 NODE_OPTIONS=--max-old-space-size=640
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev
EXPOSE 8080
CMD ["node", "dist/server.js"]
```

- **为什么不用 `npx playwright install`**：官方镜像已带 Chromium 与系统依赖，构建省掉下载 150MB 浏览器 + apt 装依赖的 1–2 分钟；`ffmpeg` 用 npm 的 `ffmpeg-static`，连 `apt-get install ffmpeg` 都省了。实测本地同款二进制工作正常（x264 + aac）。
- 构建时间约 1–2 分钟；镜像约 1.5–2GB（Trial/Free 的 4GB 镜像上限内）。
- 容器内启动 Chromium 用 `chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] })`，不要用 `channel: 'chrome'`（那是本地开发用系统 Chrome 的写法）。

### 6.3 环境变量

```
OPENROUTER_API_KEY=sk-or-...
LLM_MODEL=<openrouter-model-id>
PORT=8080
DATA_DIR=/data
MAX_CONCURRENT_JOBS=1
JOB_TTL_HOURS=24
PUBLIC_BASE_URL=https://<your-app>.up.railway.app
```

### 6.4 存储与任务模型

- `POST /api/jobs` → 校验 URL → 建 `jobs/<uuid>/` → 入队 → 返回 `{ jobId }`。
- `GET /api/jobs/:id/events`（SSE）推送 `{stage, progress, message, partial}`；前端同时可轮询 `GET /api/jobs/:id` 兜底。
- 产物固定路径：`/files/<jobId>/video.mp4`、`poster.png`、`caption.txt`、`brief.md`，`Content-Disposition: attachment` 供下载，`?inline=1` 供预览。
- `DATA_DIR` 挂持久卷；启动时清理超过 TTL 的旧任务目录；磁盘用量超阈值时拒绝新任务并提示。
- 无登录（题目允许，凭据留空即可）；简单 IP 限流（如 10 次/小时）防止被刷。

### 6.5 上线前检查清单

- [ ] 公网 `/healthz` 200，首页能打开
- [ ] 容器内 `ffmpeg -version`、`chromium --version` 正常
- [ ] 从**外部网络**（手机热点）完整跑通一次生成
- [ ] 服务器重启/重新部署后，旧任务文件仍可下载（验证持久卷）
- [ ] 两个新 URL 各自 < 10 分钟出片
- [ ] 未用 AI 干预，端到端无人值守

---

### 6.6 1GB 内存（Railway Trial）适配

- `MAX_CONCURRENT_JOBS=1`，渲染时 **2 个 page 并行**（不是 4 个），任务结束 `browser.close()` 并清掉 `frames/` 临时帧。
- `NODE_OPTIONS=--max-old-space-size=640`；上传/抓取的文本截断（正文 ≤ 5000 字符）。
- 1080p 30fps 720 帧：1 个 page 约 50s，2 个 page 约 25–30s；编码 ~5s。内存峰值预计 700MB–1GB。若 OOM：降 24fps + 1 个 page。
- 切 Hobby 后内存充裕，可改回 4 page 并行。

### 6.7 Railway Free（512MB）生存指南（已实测）

**本地实测（Windows / 20 核 / `LOWMEM=1`：单 page、24fps、576 帧、JPEG q90）**：

| 阶段 | 峰值私有内存 | 备注 |
|---|---|---|
| Node（Express + playwright 已加载） | 130–134 MB | 基线 |
| Chromium 截图阶段 | **434 MB**（chrome 300 + node 134） | 9 个 chrome 进程 |
| Chromium + `--single-process` | **391 MB**（chrome 261 + node 130） | 6 个进程，576 帧全部正常，推荐 |
| ffmpeg 编码（默认线程） | **956 MB** ⚠️ | 本机 20 核，x264 自动开线程 → 512MB 必 OOM |
| ffmpeg 编码（`-threads 2`） | 255 MB | 单段测试，无 loudnorm |
| ffmpeg 编码（`loudnorm` + 滤镜） | 427–554 MB | loudnorm 单独就多吃 ~100–170MB |
| **两段式编码**（先音频归一 → 再视频+aac，`-threads 2`） | **392 MB**（ffmpeg ~258 + node 134） | 推荐 |

**结论**：按 `--single-process` + 两段式编码，全流程峰值 **~392 MB / 512 MB（77%，余量约 120MB）**；耗时 26s（截图 20.6s + 编码 4.2s，24fps 单 page）。512MB 可跑但余量不算宽，Linux 容器数值可能有 ±10% 浮动。

**必须做的 5 件事**（缺一个就可能 OOM）：
1. **渲染和编码不同时驻留**：先 `browser.close()` 再起 ffmpeg。
2. **ffmpeg 必须限线程**：`-threads 1`（输入/解码）+ `-threads 2`（编码）+ `-filter_threads 1`；不限制在 20 核机器上是 956MB。
3. **两段式编码**：先 `-af atrim,afade,loudnorm` 单独导出 `audio_norm.wav`，再 `-i frames -i audio_norm.wav -c:v libx264 -c:a aac`，避开 loudnorm 与 x264 同时驻留（省 ~160MB）。
4. Chromium 参数：`--no-sandbox --disable-dev-shm-usage --disable-gpu --disable-extensions --renderer-process-limit=1 --single-process`；单 page、24fps、`-preset veryfast -crf 20`。
5. 帧写 `/tmp/frames`（1GB 临时盘），产物写 `/data`（0.5GB 卷），编码完立即删帧；`NODE_OPTIONS=--max-old-space-size=384`。

**兜底**：仍 OOM（容器 exit 137 / Railway 显示 Out of memory）→ 渲染 1280×720（`deviceScaleFactor: 2/3`）再 `-vf scale=1920:1080:flags=lanczos` 输出，或直接换 Trial/Hobby。

**休眠**：5–10 分钟无出站流量才睡；生成过程有抓取/LLM/轮询出站，不会中途睡。冷启动几秒到十几秒，可接受。

**已确认**：MCR 上 `mcr.microsoft.com/playwright:v1.66.0-noble` 标签存在；本地探针 `/probe` 结果：Chromium 启动+1080p 截图 689ms，ffmpeg 版本+2s 1080p 编码 418ms，Node RSS 193MB。探针代码 `probe/server.mjs` + 根目录 `Dockerfile`。

## 7. 前端与交互

**界面语言用英文**（题目与评委都是英文环境；生成的文案语言跟随目标站点语言）。

单页布局：
1. 顶部：产品名 + 一句话说明（"Turn any website into a 25-second launch video."）
2. 输入区：大输入框（placeholder `https://yourproduct.com`）+ 示例站点快捷芯片 + `Generate` 按钮
3. 进度区：5 个阶段的竖向时间线（Scrape → Strategy → Storyboard → Render → Package），当前阶段高亮、显示已用时间与帧进度（`120/780 frames`）
4. 结果区（生成完成后）：
   - 左：视频播放器（自动循环、静音可开）+ 三个下载按钮
   - 右：`poster.png` 预览、`caption.txt`（一键复制）
   - 下方："Campaign plan" 折叠面板：定位 / 受众 / 核心信息 / 3 个卖点 / 分镜表（场景、时长、文案）/ 音乐选择理由
5. 任务可分享：`/j/<jobId>` 直接打开结果页，刷新不丢
6. 错误态：明确说明失败阶段与原因 + `Retry`；`无法访问该网址` 给出提示

技术：React + Vite + Tailwind（或纯 CSS），零后端状态库；SSE 用 `EventSource`。

---

## 8. 90 分钟时间表

| 时间 | 任务 | 验收标准 |
|---|---|---|
| 0–10 | `git init`；Express 骨架 + Dockerfile；**先部署上线**；curl 验证 OpenRouter key 可用 | 公网 `/healthz` 可访问；模型能返回一段 JSON |
| 10–25 | `scrape.ts` + `brief.ts`；`npm run cli -- <url>` 跑通 | 终端打印出合法 `Storyboard` JSON（试 2 个站） |
| 25–50 | 渲染运行时 `player.html` + `__seek`；先做 `title / screenshot / cta` 三个模板；出第一版 mp4（可无声） | `ffprobe` 通过 1080p / H.264 / 20–30s |
| 50–65 | 补齐 `statement / features / stats`；音乐混流；`poster.png`；`caption.txt`；规范校验 | 三个文件齐全、规格全部达标 |
| 65–80 | 前端：输入、SSE 进度、结果页、方案面板、下载 | 浏览器里能完整走一遍 |
| 80–88 | 重新部署；用 3 个真实 URL 端到端压测；修 bug、调模板 | 每次 < 10 分钟；看片后至少改 2 处视觉问题 |
| 88–90 | 写 `NOTES.md`；整理 commit 历史；导出全部 AI 会话 | 提交清单齐全 |

> 现实提醒：90 分钟很紧。**先保证一条最小闭环（title → screenshot → cta）上线，再加模板**；宁可 4 个精致场景，不要 6 个粗糙场景。

---

## 9. 验证与测试矩阵

**真实测试**（每个都下载并看片，用 ffmpeg 抽帧拼 3×3 联系表快速审片）：

| 类型 | 示例 | 验证点 |
|---|---|---|
| 浅色 SaaS 首页 | linear.app / vercel.com | 配色提取、截图框、文案是否抓住卖点 |
| 深色开发者工具 | 任一深色站点 | 对比度、亮色强调色 |
| 中文站点 | 任一中文产品页 | 中文字体、换行、字数上限 |
| 重 JS / SPA | 需等渲染的站点 | `networkidle` 与降级路径 |
| 纯内容/博客 | 无产品截图 | `screenshot` 模板降级为文字+图形 |
| 反爬/超时站 | 故意给一个慢站 | 错误提示与降级，不 500 |
| 无 og:image | 轻量页 | logo/视觉兜底 |
| 非法输入 | `ftp://`、内网 IP、乱码 | 拒绝且提示清楚 |

**自动化断言**（封装进 `verify.ts`，每个 job 结束自动跑）：
- `ffprobe`：`width=1920, height=1080, codec=h264, duration∈[20,30], 存在 audio stream`
- `poster.png`：尺寸 1920×1080
- `caption.txt`：非空、≤ 600 字符、包含站点名或 URL
- 渲染完整性：帧数 = round(duration×fps)，无缺帧
- 对比度：主题主色对 ≥ 4.5

**看完片要回答的三个问题**（写进 NOTES）：哪一帧最抓人？哪段信息没人看得懂？如果只改一处，改哪里？

---

## 10. 风险与对策

| 风险 | 概率 | 对策 |
|---|---|---|
| 容器里 Chromium 起不来 / 截图极慢 | 中 | Day-0 部署时就验证；`--no-sandbox`；去掉 blur/大阴影；JPEG 中间帧；4 页面并行 |
| 目标站反爬 / 需要登录 | 中 | 真实 UA + 语言；失败降级 fetch+meta；再失败明确报错 |
| 渲染超 10 分钟 | 低 | 总闸 8 分钟；超时降 24fps；串行队列；3 个模板起步 |
| LLM 输出 JSON 不合法 / 超字数 | 中 | `json_schema` + zod + 重试 1 次 + 兜底分镜；字数服务端截断 |
| 配色对比度差（浅站/深站都可能） | 中 | 服务端 WCAG 自动调亮度；模板不写死颜色 |
| 中文字体缺失/方块 | 中 | 镜像内置 Noto Sans SC / Noto Serif SC；`lang` 检测切换 |
| 平台休眠/试用额度耗尽 | 中 | Railway Free 休眠但可自动唤醒、$5/月额度够用；求稳选 Hobby（$5/月，不休眠）或自有 VPS；不用 Render 免费版；截图留存部署证据 |
| 部署平台构建太慢/失败 | 中 | 提前构建；必要时用 Playwright 官方基础镜像；本地 `docker build` 先验证（需装 Docker） |
| 提交后应用不可用 | 低 | 提交前最后再跑一次；保留日志；`NOTES.md` 写明访问方式与测试步骤 |
| 违反"唯一规则" | 低 | 只用通用库；不用任何现成 URL→视频 服务/模板/技能；保留 `AGENTS.md`/`CLAUDE.md` |

---

## 11. 提交清单（对照评分项）

- [ ] **可用 URL** + 浏览器测试步骤（无登录则注明"No login required"）+ 提交后保持在线
- [ ] **源码 + 完整 Git 历史**：小步提交（骨架 → 抓取 → 策划 → 渲染 → 模板 → 部署 → 修复），每次 commit 信息写清"做了什么/为什么"
- [ ] `NOTES.md`：关键决策（§2）、局限（如不编造数据、无旁白）、如何验证（§9 的测试矩阵与抽帧审片）、据此做的修改（具体到"改了哪一帧/哪个模板"）、**总耗时**
- [ ] **完整 AI 协作会话导出**（本会话 + 其它用过的工具，含 prompt/回复/动作，原生导出优先，摘要不算）
- [ ] 提交前最后自检：两个新 URL、各 < 10 分钟、三个文件都能下载并打开

---

## 12. 现在就能开始的第一步

```bash
cd /d/project/website2video/website2video
git init && git add -A && git commit -m "chore: initial interview package"
# 1) 建最小服务
mkdir -p server web && npm init -y
npm i express zod dotenv && npm i -D typescript tsx @types/express @types/node
# 2) 写 Dockerfile（§6.2），推到 Railway（或自有 VPS），确认公网可访问
# 3) 验证模型 key
curl -s https://openrouter.ai/api/v1/chat/completions \
  -H "Authorization: Bearer $OPENROUTER_API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"'"$LLM_MODEL"'","messages":[{"role":"user","content":"Reply with JSON {\"ok\":true}"}],"response_format":{"type":"json_object"}}'
```

> 顺序铁律：**先让空容器上线 → 再让 CLI 出 JSON → 再让 CLI 出 mp4 → 最后套 UI**。任何时候仓库里都有一个能跑的版本。

---

## 13. Demo 实测记录（已跑通，方案已验证）

**输入**：`https://mail.163.com/`（登录页 + 会员推广页，无 h1、无 og:image，靠 meta 描述 + 正文 + 首屏截图）
**产物**：`out/video.mp4`（24.00s / 1920×1080 / H.264 High / 30fps / AAC 192k / 4.0MB）、`out/poster.png`、`out/caption.txt`
**代码**：`demo/scrape.mjs`、`demo/storyboard.json`、`demo/player.html`、`demo/render.mjs`（共约 700 行，未用 TypeScript/框架）

**分镜与时长**（总长 24.0s，对齐 `upbeat-120bpm.wav` 的 24.0s）：

| 场景 | 模板 | 时长 | 内容 |
|---|---|---|---|
| hook | title | 3.0s | 红底「你的专业 / 电子邮局」+ `mail.163.com` 胶囊 + 163 水印 |
| statement | statement | 3.4s | 纸白底「让每一封邮件，/ 都准时抵达。」第二行红色 + 下划线 |
| reveal | screenshot | 5.8s | 真实首屏截图入浏览器框，推近 1.0→1.06，两个标注气泡 |
| features | features | 5.0s | 超大附件 / 多端协同 / 专业稳定安全 三卡错峰上浮 |
| proof | stats | 3.2s | 深色底 10 亿+ / 29 年 / 3 端，数字滚动 |
| cta | cta | 3.6s | 红底居中 logo + 「现在，注册你的 163 邮箱」+ URL 胶囊 |

**实测指标**：抓取 ~8s；720 帧截图 12.7s（4 个 Chrome page 并行，JPEG q93）；x264 medium crf18 编码 4.3s；全流程 18.5s。音轨 loudnorm 后 mean -15.5dB / max -0.4dB。

**审片发现并已修复的问题**（抽 6 帧联系表 + 全分辨率关键帧）：
1. `-shortest` 把 26.6s 的片子截成 24.0s，CTA 被砍 → 分镜总长对齐 24.0s，音频加 `-stream_loop -1` + `-t`。
2. `screenshot` 场景推近用 `transform-origin: 60% 32%`，左侧 163 logo 被裁、底部登录按钮切半 → 改 `0 0`、缩放降到 1.06、浏览器框加高到 772。
3. 海报截图容器 860×740 用 `cover` 裁掉右侧登录框 → 改为 940×586（≈16:10）+ `object-position: center top`。
4. 特性卡 520 高底部留白过多 → 收到 460。

**尚未做的部分**：分镜与文案是人工手写（未接 OpenRouter）；无 Web UI / 无部署 / 无持久化；无旁白。


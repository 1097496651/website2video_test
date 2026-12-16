# Launch Reel — 网站一键生成宣传视频

输入一个网站 URL，自动读取站点内容与视觉风格，生成一支 **20–30 秒、1920×1080、带配乐和动效的宣传视频**，同时产出配套海报和社媒文案。全流程在服务端自动完成，浏览器里即可预览与下载。

---

## 1. 能做什么

| 输入 | 输出 | 规格 |
|---|---|---|
| 任意 `http/https` 网站地址 | `video.mp4` | 1920×1080，24 秒左右（20–30 秒内），H.264 + AAC 音轨，30fps（低内存模式 24fps） |
| | `poster.png` | 1920×1080 静帧海报 |
| | `caption.txt` | 几句话的社媒发布文案 |
| | `brief.md` | 宣传方案：定位、人群、核心信息、调性、传播要点、分镜脚本 |

- 单次生成实测 **25–45 秒**（含大模型调用），远低于 10 分钟上限。
- 视频内容来自站点本身：标题、描述、按钮文案、配色（主色/背景/按钮色）、真实首屏截图，而不是套模板换站名。
- 没有大模型 Key 时自动降级为内置规则策划，功能不中断。
- 需登录后使用（固定账号，不开放注册，详见 5.4 节）；任务进度实时可见，生成后可预览、下载。

### 生成的视频长什么样

每支视频由 6 个镜头组成，镜头之间用同色遮罩擦除转场（切换发生在遮罩完全盖住画面时）：

| 模板 | 作用 | 典型内容 |
|---|---|---|
| `title` | 开场标题 | 品牌名 + 一句话定位 |
| `statement` | 观点陈述 | 两行大字，强调核心价值 |
| `screenshot` | 页面实拍 | 真实站点截图 + 2 个标注气泡 |
| `features` | 功能亮点 | 3 张特性卡片依次入场 |
| `stats` | 数据证明 | 3 组数字/关键词 |
| `cta` | 行动号召 | 品牌名 + 网址 + 引导语 |

---

## 2. 系统说明

### 2.1 处理流程

```
浏览器 (public/index.html)
   │  POST /api/jobs {url}
   ▼
server/index.mjs  ── 校验 URL / 防 SSRF / 限流 ──►  jobs.mjs 建任务（内存 + job.json）
   │
   ▼  串行队列（run.mjs）
1. scrape.mjs   Playwright 打开站点 → 提取文案/配色/结构 → 截首屏 hero.jpg
2. brief.mjs    组装站点画像 → DeepSeek/OpenRouter 生成分镜 JSON → 校验归一化 → brief.json
                （无 Key 时用内置规则 buildFallback）
3. render.mjs   player.html + window.__seek(t) 逐帧截图 → poster.png
4. render.mjs   ffmpeg 编码 H.264 + 配乐循环/淡入淡出/loudnorm → video.mp4
5. run.mjs      写 caption.txt / brief.md → 任务完成，返回结果给前端
   │
   ▼
浏览器轮询 GET /api/jobs/:id → 展示视频/海报/文案/方案 → 下载四个文件
```

### 2.2 关键设计决策

1. **不调用视频/生图模型**：视频由代码渲染——每帧都是浏览器里确定性的 HTML/CSS 动画（`window.__seek(t)` 把动画定位到任意时间点），Playwright 截图后交给 ffmpeg 合成。好处是结果可复现、文字清晰无错字、风格统一、成本几乎为零、无第三方视频工具依赖。
2. **一次 LLM 调用**：只调用一次大模型输出完整分镜 + 策划 JSON，而不是多轮对话；调用失败或超时（60s）自动回退到规则版。
3. **视觉跟随站点**：抓取页面主色、按钮色、背景色，按对比度自动修正强调色，保证白字可读；截取真实首屏做 `screenshot` 场景素材。
4. **配乐适配任意时长**：音乐素材约 24 秒，用 `-stream_loop -1` 循环 + `-t 总时长` 截断（不用 `-shortest`，避免砍掉 CTA 镜头），并做 0.6s 淡入、1.6s 淡出、响度归一化。
5. **512 MB 内存也能跑**：`LOWMEM=1` 时单页渲染、24fps、JPEG q90、Chromium `--single-process`、先关浏览器再起 ffmpeg、限制 ffmpeg 线程，并把音频 loudnorm 拆成两段式编码。实测全流程峰值约 392 MB。
6. **中文字体自带**：`assets/fonts/NotoSansSC.ttf` 随项目分发，容器/无中文字体的机器也能正确渲染中文。

---

## 3. 目录结构

```
.
├── Dockerfile                  # 线上部署文件（构建容器镜像）
├── package.json                # 依赖与脚本（npm start / npm run probe）
├── .env.example                # 本地模型配置模板（复制为 .env 使用）
├── public/
│   └── index.html              # 前端单页：提交 URL、进度、预览、下载、方案展示
├── server/
│   ├── index.mjs               # Express 入口：路由、SSRF 校验、限流、静态文件
│   ├── jobs.mjs                # 任务存储（内存 Map + data/jobs/<id>/job.json）
│   └── pipeline/
│       ├── run.mjs             # 串行任务队列与流程编排
│       ├── scrape.mjs          # 站点抓取与浏览器启动策略
│       ├── brief.mjs           # 宣传方案/分镜生成（LLM + 规则兜底）
│       ├── render.mjs          # 逐帧渲染、海报、ffmpeg 编码
│       └── player.html         # 视频"播放器"：6 个场景模板 + window.__seek
├── probe/
│   └── server.mjs              # 环境探针：/healthz 与 /probe（实测浏览器+ffmpeg）
├── assets/
│   ├── fonts/NotoSansSC.ttf    # 中文字体
│   └── music/*.wav             # 3 首配乐（chill-96bpm / driving-128bpm / upbeat-120bpm）
├── demo/                       # 早期效果验证脚本（163 邮箱样例，非线上流程）
└── data/                       # 运行时产物（已 gitignore）
    └── jobs/<id>/              # video.mp4 / poster.png / caption.txt / brief.md / ...
```

---

## 4. 代码模块详细说明

### 4.1 `server/index.mjs` — HTTP 入口

Express 应用，负责所有对外接口与安全边界。

| 路由 | 方法 | 说明 |
|---|---|---|
| `/` | GET | 前端页面（`public/index.html`） |
| `/j/:id` | GET | 结果直达链接，返回同一页面，前端按路径恢复任务 |
| `POST /api/jobs` | POST | 提交生成任务，body `{"url":"https://..."}`，返回 `{"id":"..."}` |
| `GET /api/jobs/:id` | GET | 查询任务状态、进度、结果（前端每秒轮询） |
| `GET /api/config` | GET | 当前运行配置：是否启用 LLM、模型名、是否低内存 |
| `GET /files/:id/:name` | GET | 下载/查看产物，文件名白名单：`video.mp4` `poster.png` `caption.txt` `brief.md` `hero.jpg`；带 `?download=1` 以附件下载 |
| `GET /healthz` | GET | 健康检查：`ok`、运行时长、内存、是否低内存、队列长度、是否启用 LLM |
| `GET /probe` | GET | 环境探针：真实执行一次 Chromium 1080p 截图 + ffmpeg 1080p 2 秒编码，返回耗时与内存 |

安全措施：
- **URL 校验**：仅允许 `http/https`，限制长度 500，拒绝 `localhost`、`.local`、`.internal`、私有/回环/保留 IP（含 DNS 解析后检查），防止 SSRF；
- **限流**：按 IP 每小时 40 次；
- **任务 ID**：12 位十六进制，正则校验后才访问磁盘；
- **文件访问白名单**：`/files` 仅允许固定文件名，杜绝路径穿越；
- 请求体限制 32KB。

### 4.2 `server/jobs.mjs` — 任务存储

- `DATA_DIR`（默认 `./data`）、`JOBS_DIR = data/jobs`。
- `createJob(url)`：生成 12 位随机 ID，初始状态 `queued`，写入 `job.json`。
- `getJob(id)`：先查内存 Map，未命中再读 `job.json`（进程重启后仍能查询已完成任务）。
- `updateJob(job, patch)`：合并字段并落盘。

### 4.3 `server/pipeline/run.mjs` — 队列与流程编排

- `enqueue(id)` / `pump()`：**串行**执行任务（避免多个任务同时抢内存/CPU），`queueSize()` 供健康检查使用。
- `ensureHero(jobDir)`：抓取失败或截图过小时，用 ffmpeg `gradients` 生成一张 1440×900 渐变占位图。
- `runJob(id)`：按 `scrape → brief → render` 顺序执行，每步更新进度与中文提示；完成后写 `caption.txt`、`brief.md`，把结果（产物地址、文案、方案、分镜摘要、模型来源、耗时等）写回任务；任意阶段异常统一落到 `status: error` 并记录 `error`。

### 4.4 `server/pipeline/scrape.mjs` — 站点抓取

- `launchOptions(extraArgs)`：组装 Chromium 启动参数（`--no-sandbox` 等；低内存时追加 `--disable-gpu`、`--renderer-process-limit=1`、`--single-process`）；支持 `PW_CHANNEL` 指定浏览器通道。
- `launchBrowser(extraArgs)`：默认启动 Playwright 自带 Chromium；若本机缺少浏览器二进制（`Executable doesn't exist`），自动依次回退系统 `chrome` → `msedge`。
- `scrapeSite(url, {jobDir})`：以 1440×900、DPR 1.5 打开页面，等待 2.2 秒后提取：标题、description、keywords、lang、og 信息、theme-color、favicon、h1/h2/h3、按钮文案、列表项、正文前 4000 字、出现频率最高的背景色、按钮/链接颜色集合、body 背景/文字色/字体，并截首屏 `hero.jpg`。
- `fetchFallback(url)`：Playwright 失败或页面无内容时，用 `fetch` + 正则提取 meta/h1/h2/正文兜底，保证任务还能继续。

### 4.5 `server/pipeline/brief.mjs` — 宣传方案与分镜

- **颜色工具**：`parseColor/toHex/mix/lum/contrast/sat`，`fixAccent` 保证强调色与白字对比度 ≥ 3，`pickAccent` 从站点配色里挑主色。
- **`buildFallback(profile)`**：不依赖模型，按站点标题/描述/按钮/数字生成 6 个场景与策划文案；中英文站点自动选择输出语言。
- **`scaleDurations`**：把各镜头时长按比例缩放到总长约 24 秒。
- **`callLLM(profile, host)`**：调用 OpenAI 兼容 `/chat/completions`（`response_format: json_object`，60 秒超时，温度 0.7）。地址取 `LLM_BASE_URL`（默认 `https://openrouter.ai/api/v1`，若以 `/chat/completions` 结尾则直接用），模型取 `LLM_MODEL`，Key 取 `OPENROUTER_API_KEY`。
- **`normalizeLLM`**：以规则版为底，逐字段合并模型输出并做长度裁剪、颜色校验、场景字段校正，避免模型输出格式偏差导致渲染失败。
- **`buildBrief`**：有 Key 走 LLM，失败自动回退规则版；写 `brief.json` 并记录来源（`llm`/`fallback`）、模型名、耗时与用量。
- **`briefToMarkdown`**：生成 `brief.md`。

### 4.6 `server/pipeline/render.mjs` — 渲染与编码

- `renderConfig()`：普通模式 30fps、4 页并行；`LOWMEM=1` 时 24fps、1 页。
- `renderVideo({brief, jobDir, outDir, onProgress})`：
  1. 启动浏览器，打开 `player.html`，注入 `window.__BRIEF__`，等字体与图片加载完成并调用 `window.__fit()` 自适应字号；
  2. 多页并行按帧号调用 `window.__seek(i / fps)`，截图 JPEG 到系统临时目录（`w2v-frames-*`）；
  3. 打开 `?poster=1` 截 `poster.png`；
  4. 关闭浏览器后调用 ffmpeg：
     - 普通模式：`-framerate fps -i f_%05d.jpg` + 循环音乐，`filter_complex` 做 `atrim` + 淡入淡出 + `loudnorm=I=-15:TP=-1.5:LRA=11`，`libx264 -preset medium -crf 18`，`+faststart`；
     - 低内存模式：先单独导出归一化音频 `audio_norm.wav`，再二次编码视频（`-threads 1/2`、`-filter_threads 1`、`veryfast`、`crf 20`），把峰值内存从 ~950MB 压到 ~392MB；
  5. 清理帧目录，返回总时长、fps、帧数、渲染耗时、编码耗时。

### 4.7 `server/pipeline/player.html` — 视频场景与动画

- 6 个场景模板（`title` / `statement` / `screenshot` / `features` / `stats` / `cta`），每个场景的入场动画是 `t` 的纯函数；
- `window.__seek(t)`：把全局时间定位到 `t` 秒，计算当前场景、场景内进度、遮罩转场状态并设置样式——同一 `t` 永远得到同一画面，这是逐帧截图可并行、可复现的前提；
- `window.__fit` / `SCENE_FIT`：按文本长度自动缩放字号，避免中英文长文案溢出；
- `?poster=1` 时进入 `buildPoster()`，用 `brief.poster` 渲染 1920×1080 海报；
- 通过 `@font-face` 加载本地 Noto Sans SC。

### 4.8 `public/index.html` — 前端

单文件 SPA（无框架、无构建步骤）：
- 输入框 + 示例站点（mail.163.com / linear.app / stripe.com）；
- 提交后显示 5 步进度条（读取网站 → 撰写方案 → 渲染画面 → 编码视频 → 打包产物）与耗时计时，每秒轮询任务状态；
- 完成后展示视频播放器、海报、可复制文案、四个下载按钮（video.mp4 / poster.png / caption.txt / brief.md）；
- 宣传方案面板：定位、目标人群、核心信息、调性、配乐、投放建议、传播要点标签、分镜表；
- 支持 `/j/<id>` 直达恢复任务；所有界面文案为中文。

### 4.9 `probe/server.mjs` — 环境探针

独立的轻量 Express 服务（`npm run probe`，默认 8080），提供 `/healthz` 与 `/probe`，用于在没有部署完整业务前验证运行环境是否具备 Chromium 截图与 ffmpeg 编码能力。

### 4.10 `assets/` 与 `demo/`

- `assets/fonts/NotoSansSC.ttf`：中文字体（可变字重）。
- `assets/music/*.wav`：3 首配乐，`brief.mjs` 按调性选择。
- `demo/`：早期用来验证"抓取 → 分镜 → 逐帧渲染 → 编码"可行性的脚本与 163 邮箱样例分镜，不参与线上流程，保留作过程记录。

---

## 5. 部署说明

### 5.1 部署文件说明

| 文件 | 作用 |
|---|---|
| `Dockerfile` | **线上部署文件**：基于 `mcr.microsoft.com/playwright:v1.66.0-noble`（自带 Chromium 与系统依赖），安装依赖后执行 `node server/index.mjs`，内置 `LOWMEM=1`、`PORT=8080`、`DATA_DIR=/data` |
| `package.json` | `npm start` 启动服务，`npm run probe` 启动探针 |
| `.env.example` | 本地模型配置模板 |

### 5.2 环境要求（本地）

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 10/11、macOS、Linux（开发实测 Windows） |
| Node.js | ≥ 20，推荐 22 LTS（实测 v22.23.4；`process.loadEnvFile` 需 20.12+） |
| npm | 随 Node 自带（实测 10.9.9） |
| ffmpeg | **无需单独安装**，由 `ffmpeg-static` 提供二进制 |
| 浏览器 | Playwright Chromium，或系统 Chrome / Edge（自动回退） |
| 内存 / 磁盘 | 建议 ≥ 4GB 可用内存、≥ 1GB 磁盘；512MB 机器设 `LOWMEM=1` |
| 网络 | 可访问 npm 源、目标站点、模型 API |

### 5.3 本地部署步骤

```bash
# 1. 获取代码
git clone https://github.com/1097496651/website2video_test.git
cd website2video_test

# 2. 安装 Node 22（任选其一）
#   官网 https://nodejs.org/ ；或 winget install OpenJS.NodeJS.LTS ；或 brew install node@22 ；或 nvm install 22
node -v && npm -v

# 3. 安装项目依赖（含 ffmpeg 二进制）
npm ci

# 4. 准备浏览器（二选一）
npx playwright install chromium          # A. 装 Playwright Chromium（约 150MB，与线上一致）
# 下载慢可先设镜像：$env:PLAYWRIGHT_DOWNLOAD_HOST="https://npmmirror.com/mirrors/playwright"
# B. 不装，直接用系统 Chrome/Edge（程序会自动回退；也可显式指定 PW_CHANNEL=chrome）

# 5. 配置模型（可选；不配则走规则兜底）
cp .env.example .env                     # Windows PowerShell: Copy-Item .env.example .env
# 编辑 .env：
#   OPENROUTER_API_KEY=sk-xxxx
#   LLM_MODEL=deepseek-flash
#   LLM_BASE_URL=https://api.deepseek.com/v1

# 6. 启动
npm start                                # 看到 website2video listening on 8080 (lowmem=false, llm=true)
```

打开 <http://localhost:8080>，输入网址（如 `https://mail.163.com/`），约 25–45 秒后即可预览并下载。

各终端设置环境变量：

```powershell
# Windows PowerShell
$env:PORT="8081"; $env:LOWMEM="1"; $env:PW_CHANNEL="chrome"; npm start
```

```bash
# macOS / Linux / Git Bash
PORT=8081 LOWMEM=1 PW_CHANNEL=chrome npm start
```

### 5.4 环境变量

| 变量 | 默认值 | 作用 |
|---|---|---|
| `PORT` | `8080` | 监听端口 |
| `LOWMEM` | 未设置 | `1` 进入 512MB 低内存模式（24fps、单页、单进程 Chromium、两段式编码） |
| `PW_CHANNEL` | 未设置 | 浏览器通道：`chrome` / `msedge`；不设则优先 Playwright Chromium，缺失时自动回退 |
| `DATA_DIR` | `./data` | 任务与产物目录 |
| `APP_USER` / `APP_PASS` | `1097496651` / `admin123456` | 登录账号与密码（固定账号，未开放注册） |
| `MAX_JOBS` | `24` | 最多保留的任务目录数量，超出自动清理最旧的 |
| `OPENROUTER_API_KEY` | 空 | 模型 API Key（变量名沿用历史命名，供应商由 `LLM_BASE_URL` 决定） |
| `LLM_MODEL` | `anthropic/claude-sonnet-4.5` | 模型名；DeepSeek 填 `deepseek-flash`（即 DeepSeek-V4.1-Flash） |
| `LLM_BASE_URL` | `https://openrouter.ai/api/v1` | OpenAI 兼容接口地址 |

`.env` 在启动时自动读取（仓库根目录），系统环境变量优先；`.env` 已被 git 忽略，不会提交。

### 5.5 登录说明

应用已加登录保护：访问任意页面未登录会重定向到 `/login`，接口与文件下载未登录返回 `401`。默认账号 **`1097496651`**，密码 **`admin123456`**（可用环境变量 `APP_USER` / `APP_PASS` 覆盖），不提供注册入口。会话保存在服务端内存中（容器重启后需重新登录）。

### 5.6 部署后验证

```bash
curl http://localhost:8080/healthz
# {"ok":true,"uptimeSec":12,"rssMB":185,"lowmem":false,"queue":0,"llm":true}

curl http://localhost:8080/probe
# 实测 Chromium 1080p 截图 + ffmpeg 1080p 2s 编码的耗时与内存

# 命令行提交任务
curl -X POST http://localhost:8080/api/jobs -H "Content-Type: application/json" -d "{\"url\":\"https://mail.163.com/\"}"
curl http://localhost:8080/api/jobs/<id>
```

产物位置：`data/jobs/<任务id>/`，包含 `video.mp4`、`poster.png`、`caption.txt`、`brief.md`、`brief.json`、`site.json`、`hero.jpg`、`job.json`（含报错信息）。

### 5.7 线上部署（Railway Free）

1. 把仓库推到 GitHub（已完成：`1097496651/website2video_test`，`main` 分支）；
2. 登录 <https://railway.com>，`New Project → Deploy from GitHub repo`，选择该仓库（Railway 会自动识别根目录 `Dockerfile` 构建）；
3. 在服务 `Variables` 中配置：`OPENROUTER_API_KEY`、`LLM_MODEL=deepseek-flash`、`LLM_BASE_URL=https://api.deepseek.com/v1`（`PORT`、`LOWMEM=1`、`DATA_DIR=/data` 已在 Dockerfile 内置）；
4. `Settings → Networking → Generate Domain` 得到公网地址；
5. 访问 `https://<域名>/healthz` 应返回 `"ok":true,"lowmem":true,"llm":true`，再访问 `https://<域名>/probe` 确认浏览器与 ffmpeg 可用，最后在页面完整生成一次。

注意：Railway Free 规格为 0.5GB 内存 / 1 vCPU，`Dockerfile` 已默认 `LOWMEM=1`；无持久化卷（容器重启后 `data/` 清空），空闲 5–10 分钟会休眠，首次访问有冷启动延迟。

### 5.8 用 Docker 在本地运行（可选，与线上一致）

```bash
docker build -t website2video .
docker run --rm -p 8080:8080 \
  -e OPENROUTER_API_KEY=sk-xxx -e LLM_MODEL=deepseek-flash -e LLM_BASE_URL=https://api.deepseek.com/v1 \
  website2video
```

### 5.9 常见问题排查

| 现象 | 原因 | 处理 |
|---|---|---|
| `Executable doesn't exist ... chrome-headless-shell` | 本机无 Playwright 浏览器且未找到系统 Chrome/Edge | `npx playwright install chromium`，或装 Chrome/Edge，或设 `PW_CHANNEL=chrome` |
| 启动报 `EADDRINUSE` | 端口被占用 | `PORT=8081 npm start` |
| `/healthz` 中 `"llm": false` | 未读到 API Key | 确认根目录 `.env` 存在且 Key 非空，重启服务 |
| 任务报 `401` / `invalid api key` | Key 与 `LLM_BASE_URL` 不匹配 | 使用同一供应商的 Key 与地址（DeepSeek 为 `https://api.deepseek.com/v1`） |
| 任务报 `402` / 余额不足 | 模型账户余额不足 | 充值或更换模型/Key |
| 抓取阶段报错但任务继续 | 目标站反爬或超时 | 自动降级 `fetch` 抓取 meta 并生成渐变占位首屏，属预期降级 |
| 生成失败 | 任意阶段异常 | 查看 `data/jobs/<id>/job.json` 的 `error` 字段与终端日志 |
| 内存不足 / 进程被杀 | 机器内存小 | 设 `LOWMEM=1` |
| 中文显示为方块（Linux） | 系统缺中文字体 | 项目自带 `assets/fonts/NotoSansSC.ttf`，正常不会出现；检查字体文件是否完整 |

---

## 6. API 一览

| 接口 | 方法 | 返回 |
|---|---|---|
| `/api/jobs` | POST | `{"id":"aed25f065da0"}`；错误时 `{"error":"中文提示"}` |
| `/api/jobs/:id` | GET | `{id,url,status,stage,progress,message,result,error,createdAt,updatedAt}`；`status` 为 `queued` / `running` / `done` / `error`；`result` 含 `video`/`poster`/`caption`/`brief` 地址、`captionText`、`plan`、`theme`、`scenes`、`source`、`llmModel`、`durationSec`、`fps`、`frames`、`elapsedSec`、`renderMs`、`encodeMs` |
| `/api/config` | GET | `{llm, model, lowmem, maxSeconds}` |
| `/files/:id/:name` | GET | 产物文件；`?download=1` 附件下载 |
| `/login` | GET | 登录页（已登录访问会跳回首页） |
| `/api/login` | POST | 登录，body `{username,password}`，成功后下发 HttpOnly 会话 Cookie（12 小时有效，同一 IP 连续失败 10 次锁 10 分钟） |
| `/api/logout` | POST | 退出登录，清除会话 |
| `/api/me` | GET | 当前登录账号 |
| `/healthz` | GET | 健康检查（公开，无需登录） |
| `/probe` | GET | 运行环境探针 |

---

## 7. 已知限制

- 线上演示环境为 0.5GB 内存，默认 24fps（本机默认 30fps）；
- 任务产物存本地磁盘，Free 实例无持久化卷，重启后历史任务不可访问；
- 任务串行执行，高并发会排队；
- 强反爬 / 需登录 / 纯 JS 渲染很慢的站点，抓取会降级为 meta 信息 + 渐变占位图；
- 模型只输出一次 JSON，极端情况下可能字段缺失，已通过归一化与规则兜底兜住，但创意质量仍取决于模型与站点信息量。

# 本地部署与运行指南

本文档说明如何在本机从零搭建环境、启动本应用并验证完整流程（输入网址 → 生成视频 / 海报 / 文案 → 预览与下载）。

> 线上容器部署见仓库根目录 `Dockerfile` 与 `PLAN.md` 第 6 节；本地默认使用 Playwright 自带的 Chromium，缺少时会自动回退到系统 Chrome / Edge。

---

## 1. 环境要求

| 项目 | 要求 | 说明 |
|---|---|---|
| 操作系统 | Windows 10/11、macOS、Linux | 开发与实测环境为 Windows |
| Node.js | **≥ 20，推荐 22 LTS** | 依赖 `process.loadEnvFile`（Node 20.12+ 内置），实测 v22.23.4 |
| npm | 随 Node 自带 | 实测 10.9.9 |
| ffmpeg | **无需单独安装** | 由 npm 依赖 `ffmpeg-static` 提供二进制 |
| 浏览器 | Playwright Chromium 或系统 Chrome / Edge | 见第 3 步，二者满足其一即可 |
| 内存 | 建议 ≥ 4 GB 可用 | 默认模式约 400–700 MB；512 MB 机器请设 `LOWMEM=1` |
| 磁盘 | ≥ 1 GB 空闲 | 浏览器约 150–300 MB，单次任务产物约 5–10 MB |
| 网络 | 可访问 npm 源、目标网站、模型 API | 国内访问模型/浏览器下载可能需要代理 |

---

## 2. 下载并安装运行环境

### 2.1 安装 Node.js（含 npm）

任选一种方式：

- **官网安装包**：<https://nodejs.org/> 下载 LTS（v22.x）一路下一步；
- **Windows 包管理器**：
  ```powershell
  winget install OpenJS.NodeJS.LTS
  ```
- **macOS（Homebrew）**：
  ```bash
  brew install node@22
  ```
- **版本管理器（推荐开发用）**：安装 nvm / fnm 后 `nvm install 22 && nvm use 22`。

安装完成后新开一个终端验证：

```bash
node -v   # 应输出 v20.x 或 v22.x（实测 v22.23.4）
npm -v    # 应输出 10.x（实测 10.9.9）
```

### 2.2 准备浏览器（二选一即可）

**方式 A（推荐，与线上容器一致）**：安装 Playwright 自带 Chromium（约 150 MB）：

```bash
npx playwright install chromium
```

> 若下载慢/失败，可设置镜像后再执行：
> ```bash
> # Windows PowerShell
> $env:PLAYWRIGHT_DOWNLOAD_HOST="https://npmmirror.com/mirrors/playwright"
> npx playwright install chromium
> ```

**方式 B（省下载）**：不装 Playwright 浏览器，直接用系统已有的 Chrome 或 Edge。程序检测到 Playwright 浏览器缺失时会**自动回退**到 `chrome` → `msedge`，无需额外配置；也可以显式指定：

```bash
# Windows PowerShell
$env:PW_CHANNEL="chrome"   # 或 "msedge"
```

### 2.3 获取源码

```bash
git clone https://github.com/1097496651/website2video_test.git
cd website2video_test
```

（没有 Git 也可直接下载仓库 ZIP 解压后进入目录。）

### 2.4 安装项目依赖

```bash
npm ci
```

首次安装会下载 express、playwright、ffmpeg-static（含 ffmpeg 二进制）。若 `npm ci` 提示 lock 文件不匹配，改用 `npm install`。

---

## 3. 配置模型（可选）

不配置也能运行：未检测到 API Key 时会使用内置规则兜底生成策划与分镜（`/healthz` 返回 `"llm": false`）。要启用大模型：

```bash
# Windows PowerShell
Copy-Item .env.example .env
# macOS / Linux / Git Bash
cp .env.example .env
```

编辑 `.env`（该文件已在 `.gitignore` 中，不会被提交）：

```dotenv
# 模型 API Key
OPENROUTER_API_KEY=sk-xxxxxxxxxxxxxxxx
# 模型名；DeepSeek 官方为 deepseek-flash（即 DeepSeek-V4.1-Flash）
LLM_MODEL=deepseek-flash
# OpenAI 兼容网关地址；留空则默认 https://openrouter.ai/api/v1
LLM_BASE_URL=https://api.deepseek.com/v1
```

说明：

- 任何 **OpenAI 兼容**的 `/chat/completions` 网关都可用，把 `LLM_BASE_URL` 填成对应地址（如 `https://openrouter.ai/api/v1`）即可；
- 变量名 `OPENROUTER_API_KEY` 沿用历史命名，实际指向哪个供应商由 `LLM_BASE_URL` 决定；
- 启动时自动读取仓库根目录 `.env`；已存在的系统环境变量优先于 `.env`。

---

## 4. 启动服务

```bash
npm start
```

看到如下输出即启动成功：

```
website2video listening on 8080 (lowmem=false, llm=true)
```

浏览器打开：<http://localhost:8080>

### 可选环境变量

| 变量 | 默认值 | 作用 |
|---|---|---|
| `PORT` | `8080` | 监听端口 |
| `LOWMEM` | 未设置 | 设为 `1` 进入 512 MB 低内存模式：24fps、单页渲染、单进程 Chromium、两段式编码 |
| `PW_CHANNEL` | 未设置 | 指定浏览器通道：`chrome` / `msedge`；不设则优先 Playwright Chromium，缺失时自动回退 |
| `DATA_DIR` | `./data` | 任务与产物存储目录 |
| `OPENROUTER_API_KEY` | 空 | 模型 API Key |
| `LLM_MODEL` | `anthropic/claude-sonnet-4.5` | 模型名（使用 DeepSeek 时填 `deepseek-flash`） |
| `LLM_BASE_URL` | `https://openrouter.ai/api/v1` | OpenAI 兼容接口地址 |

各终端设置示例：

```powershell
# Windows PowerShell
$env:PORT="8081"; $env:LOWMEM="1"; npm start
```

```bash
# macOS / Linux / Git Bash
PORT=8081 LOWMEM=1 npm start
```

---

## 5. 验证部署是否正常

### 5.1 健康检查

```bash
curl http://localhost:8080/healthz
```

预期返回：

```json
{"ok":true,"uptimeSec":12,"rssMB":185,"lowmem":false,"queue":0,"llm":true}
```

其中 `llm` 为 `true` 表示模型配置已生效，`lowmem` 反映低内存模式，`queue` 为排队任务数。

### 5.2 环境探针（实测浏览器 + ffmpeg）

```bash
curl http://localhost:8080/probe
```

会真实执行一次 Chromium 1080p 截图与一次 ffmpeg 1080p 2 秒编码，返回各阶段耗时与内存占用，用于确认运行时能力与耗时是否正常。

### 5.3 走一遍完整生成

1. 打开 <http://localhost:8080>；
2. 输入网址（如 `https://mail.163.com/`，或点示例按钮）；
3. 页面依次显示 5 个步骤：读取网站 → 撰写方案 → 渲染画面 → 编码视频 → 打包产物；
4. 约 25–45 秒后出现视频、海报、文案和下载按钮；
5. 下载 `video.mp4`、`poster.png`、`caption.txt`（另附 `brief.md` 策划案），检查视频为 1920×1080、20–30 秒、有声音。

也可用命令行提交任务：

```bash
# 提交任务，返回 {"id":"..."}
curl -X POST http://localhost:8080/api/jobs -H "Content-Type: application/json" -d "{\"url\":\"https://mail.163.com/\"}"

# 查询进度 / 结果
curl http://localhost:8080/api/jobs/<id>
```

### 5.4 产物位置

```
data/jobs/<任务id>/
├── video.mp4      # 1920×1080 H.264 + AAC
├── poster.png     # 1920×1080 海报
├── caption.txt    # 社媒文案
├── brief.md       # 宣传方案（Markdown）
├── brief.json     # 分镜与主题数据
├── site.json      # 抓取到的站点信息
├── hero.jpg       # 站点首屏截图
└── job.json       # 任务状态与报错
```

---

## 6. 停止服务

在运行 `npm start` 的终端按 `Ctrl + C`。

---

## 7. 常见问题排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 页面报错 `Executable doesn't exist ... chrome-headless-shell` | 本机没有 Playwright 浏览器，且未找到系统 Chrome/Edge | 执行 `npx playwright install chromium`，或安装 Chrome/Edge，或设 `PW_CHANNEL=chrome` |
| 启动报 `EADDRINUSE` | 端口被占用 | 换端口：`PORT=8081 npm start`（PowerShell：`$env:PORT="8081"; npm start`） |
| `/healthz` 中 `"llm": false` | 未读到 API Key | 确认仓库根目录存在 `.env` 且 `OPENROUTER_API_KEY` 非空，然后重启服务 |
| 任务报 `401` / `invalid api key` | Key 与 `LLM_BASE_URL` 不匹配 | 检查是否同一供应商的 key 与地址，例如 DeepSeek 用 `https://api.deepseek.com/v1` |
| 任务报 `openrouter 402` / 余额不足 | 模型账户余额不足 | 充值或更换模型 / key |
| 抓取阶段报错但任务继续 | 目标站点反爬或超时 | 会自动降级为 `fetch` 抓取 meta 信息并生成占位首屏，属于预期降级 |
| 生成失败 | 任意阶段异常 | 打开 `data/jobs/<id>/job.json` 查看 `error` 字段，并查看终端日志 |
| 内存不足 / 进程被杀 | 机器内存小 | 启动时设 `LOWMEM=1`（24fps、单页、单进程、两段式编码） |
| 中文显示为方块（Linux） | 系统缺中文字体 | 项目已自带 `assets/fonts/NotoSansSC.ttf`；容器镜像内同样可用 |

---

## 8. 可选：用 Docker 在本地运行

若本机已安装 Docker，可用与线上一致的镜像方式运行（此段未在本地实测，因开发机无 Docker）：

```bash
docker build -t website2video .
docker run --rm -p 8080:8080 -e OPENROUTER_API_KEY=sk-xxx -e LLM_MODEL=deepseek-flash -e LLM_BASE_URL=https://api.deepseek.com/v1 website2video
```

然后访问 <http://localhost:8080>。

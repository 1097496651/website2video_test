# 单容器：Playwright 官方镜像已带 Chromium 与系统依赖（版本须与 package.json 的 playwright 一致）
FROM mcr.microsoft.com/playwright:v1.66.0-noble
WORKDIR /app
# LOWMEM=1：Railway Free 512MB 模式（单 page / 24fps / --single-process / 两段式编码）
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data LOWMEM=1 \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 NODE_OPTIONS=--max-old-space-size=384
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
EXPOSE 8080
CMD ["node", "server/index.mjs"]

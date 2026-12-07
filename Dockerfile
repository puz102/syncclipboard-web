# ── 构建阶段 ─────────────────────────────────────────
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json vite.config.ts vitest.config.ts index.html ./
COPY src ./src
COPY public ./public
RUN npm run build

# ── 运行阶段 ─────────────────────────────────────────
FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/dist

COPY --from=build /app/dist ./dist
COPY --from=build /app/bff ./bff
COPY --from=build /app/package.json ./package.json

# 只用 node 内置模块，不需要 node_modules
USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "bff/server.mjs"]

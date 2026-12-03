# syntax=docker/dockerfile:1.7
# منشی — تصویر اجرایی خودمیزبان.
# build  →  vite فایل‌های پنل را می‌سازد
# runtime →  فقط سرور Node و dist؛ بدون devDependencies (~۶۰MB)

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
WORKDIR /app
COPY vite.config.js ./
COPY index.html admin.html customer.html ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
LABEL org.opencontainers.image.title="monchi" \
      org.opencontainers.image.description="Telegram secretary panel (self-hosted runtime)" \
      org.opencontainers.image.source="https://github.com/OWNER/monchi"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=45001 \
    DATA_DIR=/data \
    TRUST_PROXY=1

WORKDIR /app
RUN addgroup -S -g 10001 app \
 && adduser -S -u 10001 -G app app \
 && mkdir -p /data \
 && chown -R app:app /data

# bot.js has no runtime dependencies; the server only needs Node's stdlib.
COPY package.json ./
COPY bot.js ./
COPY scripts ./scripts
COPY --from=build /app/dist ./dist

USER 10001:10001
VOLUME ["/data"]
EXPOSE 45001

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||45001)+'/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--experimental-sqlite", "scripts/preview-server.mjs"]

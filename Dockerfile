# us-stocks — Model C 保守防御型美股分析工具
# Node 20, zero npm dependencies (only built-in fetch/http).
FROM node:20-alpine

ENV NODE_ENV=production \
    TZ=Australia/Sydney \
    PORT=3000

WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
COPY data ./data
# Fallback seed: if a persistent volume is mounted over /app/data (Coolify),
# the baked-in snapshot above is hidden — the server falls back to this copy.
COPY data/snapshots/2026-12-04.json ./seed/latest.json

# Non-root user; /app/data must stay writable for snapshots.
RUN chown -R node:node /app
USER node

EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server/server.js"]

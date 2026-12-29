FROM node:22-bookworm-slim@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --cache=/tmp/npm-cache && npm cache clean --force --cache=/tmp/npm-cache
COPY .build ./.build/
COPY scan.mjs scan-child.mjs run.mjs worker.test.mjs smoke.mjs ./
ENV NODE_ENV=production
USER node
HEALTHCHECK --interval=60s --timeout=10s --start-period=3m --retries=3 CMD ["node","-e","process.exit(Date.now() - require('node:fs').statSync('/tmp/bill-alive').mtimeMs < 840000 ? 0 : 1)"]
CMD ["node", "run.mjs"]

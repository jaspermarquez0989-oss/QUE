# Production image for the pharmacy queue. Built and run by compose.prod.yaml.

# --- dependencies: bcrypt is a native module; build tools are here in case no prebuilt binary fits ---
FROM node:24-bookworm-slim AS deps

WORKDIR /app

ENV NPM_CONFIG_UPDATE_NOTIFIER=false

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./

# runtime dependencies only (no nodemon)
RUN npm ci --omit=dev && npm cache clean --force

# --- runtime: no compilers in the final image ---
FROM node:24-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false

COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node . .

USER node

EXPOSE 3000

# migrate.js is idempotent (creates missing tables and columns, never drops), so it runs on every start.
CMD ["sh", "-c", "node migrate.js && exec node index.js"]

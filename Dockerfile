# --- frontend build ---
FROM node:24-alpine AS frontend-build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# --- backend build ---
FROM node:24-alpine AS backend-build
WORKDIR /app/backend
RUN apk add --no-cache openssl
COPY backend/package*.json ./
RUN npm ci
COPY backend/ ./
COPY --from=frontend-build /app/backend/public ./public
RUN npx prisma generate && npm run build

# --- runtime ---
FROM node:24-alpine AS runtime
ARG GIT_SHA=dev
ENV NODE_ENV=production
ENV GIT_SHA=$GIT_SHA
RUN apk add --no-cache openssl

WORKDIR /app/backend
COPY --from=backend-build /app/backend/package*.json ./
COPY --from=backend-build /app/backend/node_modules ./node_modules
COPY --from=backend-build /app/backend/dist ./dist
COPY --from=backend-build /app/backend/public ./public
COPY --from=backend-build /app/backend/prisma ./prisma
COPY --from=backend-build /app/backend/prisma.config.ts ./prisma.config.ts
RUN mkdir -p /app/backend/data && chown -R node:node /app/backend

# Not needed at runtime since the CMD below calls the local prisma binary
# directly (see its own comment). Removes the npm CLI's bundled
# vulnerable-at-rest transitive deps (tar/ip-address/brace-expansion) from
# the shipped image entirely, not just from the execution path — the
# files themselves were still flagged by the Trivy scan in
# docker-publish.yml even after CMD stopped invoking them.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
  /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

USER node

VOLUME ["/app/backend/data"]
EXPOSE 7431

# The app always serves HTTPS with its own self-signed certificate, which is
# why wget must not verify it: the check never leaves the container.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -q -Y off --no-check-certificate -O /dev/null "https://127.0.0.1:${PORT:-7431}/health" || exit 1

# node node_modules/prisma/build/index.js directly, not "npx prisma": npx
# invokes the npm CLI to resolve the binary, and npm bundles its own
# vulnerable-at-rest transitive deps (tar/ip-address/brace-expansion —
# flagged by the Trivy scan in docker-publish.yml) that then sit inside
# the shipped image and get loaded at every container start for no
# reason — the local prisma binary is already right here, no resolution
# needed. Same invocation style linux/racktemp.service already uses.
#
# exec: the app replaces the shell, so "docker stop" reaches it and it can
# close the database instead of being killed after 10 seconds.
CMD ["sh", "-c", "node node_modules/prisma/build/index.js db push && exec node dist/index.js"]

# --- headless edition: no web pages, used through the "racktemp" command ---
#   docker build --target headless .
FROM runtime AS headless
USER root
RUN rm -rf /app/backend/public \
  && printf '#!/bin/sh\nexec node /app/backend/dist/cli/index.js "$@"\n' > /usr/local/bin/racktemp \
  && chmod 755 /usr/local/bin/racktemp
USER node

# --- the normal image, last because it's the default ---
FROM runtime AS full

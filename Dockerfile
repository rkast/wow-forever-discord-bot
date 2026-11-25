# Stage 1: Build the TypeScript code
FROM node:24-slim AS builder
WORKDIR /app

# Install native build tools required by better-sqlite3
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm

# Copy package files and install all dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* .npmrc* ./
RUN pnpm install --frozen-lockfile --dangerously-allow-all-builds

# Copy source code and compile TypeScript
COPY tsconfig.json ./
COPY src ./src
RUN pnpm run build

# Create a clean production-only folder with pruned node_modules
RUN pnpm --filter . deploy --prod --legacy --dangerously-allow-all-builds /prod

# Stage 2: Production runtime
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /prod/node_modules ./node_modules
COPY --from=builder /prod/package.json ./package.json
COPY --from=builder /app/dist ./dist

RUN mkdir -p /app/data && chown -R node:node /app

USER node
CMD ["node", "dist/index.js"]
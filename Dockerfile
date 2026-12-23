# One image, three roles: API (default), `node dist/worker.js`, `node migrate.mjs`.
FROM node:24-alpine AS base
WORKDIR /app
RUN npm install -g pnpm@9.15.9
COPY package.json pnpm-lock.yaml ./

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
# Type-check runs in CI (.github/workflows/ci.yml), not in the image build.
RUN pnpm build

FROM base AS deps
RUN pnpm install --frozen-lockfile --prod

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
# The worker prints documents to PDF with it.
RUN apk add --no-cache chromium ttf-dejavu
# Signs Apple Wallet passes.
RUN apk add --no-cache openssl
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json migrate.mjs ./
COPY drizzle ./drizzle
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]

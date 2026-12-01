FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.6.0 --activate
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY packages packages
COPY services services
COPY apps apps
RUN pnpm install --frozen-lockfile \
 && find packages services apps -name '*.tsbuildinfo' -delete \
 && pnpm --filter @justconnect/protocol build \
 && pnpm --filter @justconnect/relay build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production
# Keep the full pnpm workspace so workspace package links resolve at runtime.
COPY --from=build /app /app
EXPOSE 8787
CMD ["node", "services/relay/dist/index.js", "--host", "0.0.0.0"]

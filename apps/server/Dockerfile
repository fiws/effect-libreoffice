FROM node:24-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

FROM base AS builder
WORKDIR /app
COPY . .
ARG FETCH_WASM=0
ARG WASM_RELEASE_TAG=wasm-latest
RUN pnpm install --frozen-lockfile
RUN if [ "$FETCH_WASM" = "1" ] && [ ! -f packages/wasm/artifacts/manifest.json ]; then \
      WASM_RELEASE_TAG="$WASM_RELEASE_TAG" pnpm --filter @effect-libreoffice/wasm fetch:wasm; \
    fi
RUN pnpm build
RUN pnpm deploy --filter @effect-libreoffice/server --prod --legacy /app/out

FROM gcr.io/distroless/nodejs24-debian13:nonroot AS runner
WORKDIR /app
COPY --from=builder /app/out/ .

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

CMD ["src/server.ts"]

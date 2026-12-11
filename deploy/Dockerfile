FROM node:22-bookworm-slim
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && chown node:node /app
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY --chown=node:node apps ./apps
COPY --chown=node:node packages ./packages
USER node
RUN pnpm install --frozen-lockfile
ARG SALESNERGY_MARKETING_URL
ARG SALESNERGY_COMPANY_URL
ARG SALESNERGY_SUPPORT_EMAIL
ENV SALESNERGY_MARKETING_URL=$SALESNERGY_MARKETING_URL \
    SALESNERGY_COMPANY_URL=$SALESNERGY_COMPANY_URL \
    SALESNERGY_SUPPORT_EMAIL=$SALESNERGY_SUPPORT_EMAIL
RUN pnpm build --filter=@salesnergy/web --filter=@salesnergy/admin --filter=@salesnergy/website

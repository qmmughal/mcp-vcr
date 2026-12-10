FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsup.config.ts ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
LABEL org.opencontainers.image.source="https://github.com/qmmughal/mcp-vcr"
LABEL org.opencontainers.image.description="VCR / Polly.js for Model Context Protocol (MCP) servers — stdio & HTTP record-and-replay proxy and CI drift testing harness."
LABEL org.opencontainers.image.licenses="MIT"

WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=builder /app/dist ./dist
COPY examples ./examples
COPY README.md LICENSE llms.txt ./

USER node
ENTRYPOINT ["node", "/app/dist/cli.js"]
CMD ["--help"]

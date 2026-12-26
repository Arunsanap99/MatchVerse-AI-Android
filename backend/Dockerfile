FROM node:24-bookworm-slim AS builder
WORKDIR /app
ENV NODE_OPTIONS="--max-old-space-size=384"
COPY package*.json tsconfig.json render-browser.mjs ./
RUN npm ci --no-audit --no-fund
COPY src ./src
RUN npm run build && npm prune --omit=dev
FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=5000 NODE_OPTIONS="--max-old-space-size=384"
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
ARG WITH_CHROMIUM=true
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/mv-browsers
RUN if [ "$WITH_CHROMIUM" = "true" ]; then ./node_modules/.bin/playwright install --with-deps --only-shell chromium && chmod -R a+rX /opt/mv-browsers; fi
USER node
EXPOSE 5000
HEALTHCHECK --interval=30s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","dist/server.js"]

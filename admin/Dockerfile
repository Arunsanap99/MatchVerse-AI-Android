FROM node:24-bookworm-slim AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY src ./src
COPY index.html vite.config.ts tsconfig.json ./
ARG VITE_API_BASE_URL
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLISHABLE_KEY
RUN test -n "$VITE_SUPABASE_PUBLISHABLE_KEY" && node -e "for(const k of ['VITE_API_BASE_URL','VITE_SUPABASE_URL'])if(new URL(process.env[k]).protocol!=='https:')process.exit(1)" && npm run build
FROM nginxinc/nginx-unprivileged:stable-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 8080

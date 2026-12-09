# the app as static files, served by nginx on plain http. https and passing /api and /_
# on to pocketbase are the job of the reverse proxy in front, traefik in compose.yaml
FROM node:22-alpine AS build

ARG PNPM_VERSION=12.23.0
RUN npm install --global pnpm@${PNPM_VERSION}

WORKDIR /app
# the dependencies first, so a change to the code does not install them again
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM nginx:stable-alpine
COPY docker/web.nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/build /usr/share/nginx/html
EXPOSE 80

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1

# the app as static files, served by caddy. caddy also passes /api and /_ on to
# pocketbase, so app and sync server share one address and cors never comes up
FROM node:22-alpine AS build

ARG PNPM_VERSION=12.23.0
RUN npm install --global pnpm@${PNPM_VERSION}

WORKDIR /app
# the dependencies first, so a change to the code does not install them again
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM caddy:2-alpine
COPY --from=build /app/build /srv
COPY docker/web.Caddyfile /etc/caddy/Caddyfile
EXPOSE 80

# the brainotes sync server: pocketbase with the migrations and hooks of this folder
# pocketbase moved off github, the releases are at https://ganigeorgiev.com/pocketbase/pocketbase/releases
FROM alpine:3.22

ARG PB_VERSION=0.43.1
# set by buildx for the platform being built, amd64 or arm64
ARG TARGETARCH=amd64

RUN apk add --no-cache ca-certificates unzip wget \
  && wget -q "https://ganigeorgiev.com/meta/pocketbase/pocketbase/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_${TARGETARCH}.zip" -O /tmp/pb.zip \
  && unzip /tmp/pb.zip pocketbase -d /usr/local/bin \
  && rm /tmp/pb.zip \
  && apk del unzip

WORKDIR /pb
COPY pb_migrations /pb/pb_migrations
COPY pb_hooks /pb/pb_hooks
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# everything that has to survive a restart is in here
VOLUME /pb/pb_data
EXPOSE 8090

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8090/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]

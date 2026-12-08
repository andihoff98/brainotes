#!/bin/sh
# runs the migrations, makes the superuser when one is given, then serves
set -e

DIR=/pb/pb_data
ARGS="--dir=$DIR --migrationsDir=/pb/pb_migrations --hooksDir=/pb/pb_hooks"

pocketbase migrate up $ARGS

if [ -n "$PB_ADMIN_EMAIL" ] && [ -n "$PB_ADMIN_PASSWORD" ]; then
  pocketbase superuser upsert "$PB_ADMIN_EMAIL" "$PB_ADMIN_PASSWORD" $ARGS
fi

# PB_ORIGINS limits which sites may call the api, a comma separated list. empty allows all
ORIGINS=""
if [ -n "$PB_ORIGINS" ]; then
  ORIGINS="--origins=$PB_ORIGINS"
fi

# development only, compose.dev.yaml sets these: accounts that are there from the start,
# NAME@brainotes.test for every name in PB_DEV_ACCOUNTS, all with PB_DEV_PASSWORD. an
# account that is there already stays as it is
if [ -n "$PB_DEV_ACCOUNTS" ] && [ -n "$PB_DEV_PASSWORD" ]; then
  (
    API=http://127.0.0.1:8090/api
    for _ in $(seq 1 100); do
      wget -qO- "$API/health" >/dev/null 2>&1 && break
      sleep 0.2
    done
    TOKEN=$(wget -qO- --header 'Content-Type: application/json' \
      --post-data "{\"identity\":\"$PB_ADMIN_EMAIL\",\"password\":\"$PB_ADMIN_PASSWORD\"}" \
      "$API/collections/_superusers/auth-with-password" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
    for name in $PB_DEV_ACCOUNTS; do
      email="$name@brainotes.test"
      if wget -qO- --header "Authorization: $TOKEN" --header 'Content-Type: application/json' \
        --post-data "{\"email\":\"$email\",\"password\":\"$PB_DEV_PASSWORD\",\"passwordConfirm\":\"$PB_DEV_PASSWORD\",\"verified\":true}" \
        "$API/collections/users/records" >/dev/null 2>&1; then
        echo "dev account $email made"
      else
        echo "dev account $email is there"
      fi
    done
  ) &
fi

exec pocketbase serve --http=0.0.0.0:8090 $ARGS $ORIGINS "$@"

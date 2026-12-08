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

exec pocketbase serve --http=0.0.0.0:8090 $ARGS $ORIGINS "$@"

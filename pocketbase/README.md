# brainotes sync server

brainotes keeps everything in the browser and works without any server. Deployed
together with this [PocketBase](https://pocketbase.io) server under the same address,
the library follows you from one device to the next. Each person signs in with an email
and a password and only ever sees their own notebooks.

## Run it

Use Docker, see [docs/DEPLOY.md](../docs/DEPLOY.md): `compose.dev.yaml` for development,
`compose.yaml` for production. The image pins PocketBase 0.43.1, which the tests run
against.

The app looks for the server under its own address, at `/api/`. Whatever serves the app
has to pass `/api/` (and `/_/` for the dashboard) on to PocketBase. Traefik in
`compose.yaml` and `compose.dev.yaml` does that, and so does `pnpm dev`.

On its first start PocketBase applies the migrations in `pb_migrations/`, which add
the collections, and loads the hooks in `pb_hooks/`.

## Accounts

Nobody signs up: `pb_migrations/1765300000_users_no_signup.js` lets only superusers
create users. Make each account in the dashboard (`/_/`, collection `users`, New record).
The person then signs in with it in brainotes, under Preferences, Account. The first
sync uploads the whole library of that browser. A second device downloads it after
signing in there.

## What it stores

| Collection | One record per | Files |
|---|---|---|
| `notebooks` | notebook: name, kind, page list, references, texbrain link | none |
| `pages` | page with ink on it | `items` (json) and `pts` (float32 points) |
| `assets` | pdf or image in a notebook | the original file |

Every record has `rev`. A device that changes a record sends the next rev, and
`pb_hooks/rev.pb.js` refuses the change with 409 when another device got there
first. The app then fetches the newer record and merges. For a page that both devices
changed, the server's version stays and the other one is added as a new page right
after it.

A deleted notebook, page or file stays as a record with `deleted` set, so every device
learns about it. Such records can be removed from the dashboard after a while, once
every device has synced.

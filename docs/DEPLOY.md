# Deploying brainotes with sync

braiNOTES works without any server: everything stays in the browser. Deployed together
with a [PocketBase](https://pocketbase.io) server under the same address, it also syncs
the library across devices. Each person signs in with an email and a password and sees
only their own notebooks. Accounts are made by whoever runs the server, nobody signs up
through the app. This page sets it up with Docker. `pocketbase/README.md` explains what
the server stores and how conflicts are handled.

The app always syncs with the server under its own address: it asks `/api/` of the
address it was loaded from. A copy without a server there, like a plain static deploy,
says so in Preferences, Account and keeps everything in the browser.

You need Docker with the compose plugin (`docker compose version` prints a version).

## The files

| File | What it is |
|---|---|
| `pocketbase/Dockerfile` | PocketBase (version pinned in `PB_VERSION`) with the migrations and hooks of this repo |
| `pocketbase/docker-entrypoint.sh` | runs the migrations, makes the superuser, starts the server |
| `docker/web.Dockerfile` | builds the app and serves its static files with nginx, plain http on port 80 |
| `docker/web.nginx.conf` | the nginx setup of that image: the files, gzip, caching of the hashed assets. No https and no `/api/` |
| `compose.dev.yaml` | development: Traefik puts the app and the server together on `localhost:8080`, the server alone is on `localhost:8090` |
| `compose.test.yaml` | a throwaway server for `pnpm test:server`, data in memory only |
| `compose.yaml` | production: Traefik with https from Let's Encrypt sends `/api/` and `/_/` to PocketBase and everything else to the app, from the released images |
| `.github/workflows/release.yml` | releases from `main` and pushes the images `ghcr.io/andihoff98/brainotes-web` and `ghcr.io/andihoff98/brainotes-pocketbase` |

## Accounts

Nobody can sign up, so every account is made in the PocketBase dashboard at `/_/`:
1. Sign in as the superuser from `PB_ADMIN_EMAIL` and `PB_ADMIN_PASSWORD`.
2. Open the `users` collection and click New record.
3. Enter an email and a password (8 characters or more), then save.

The person then signs in with them in Preferences, Account. To lock someone out, delete
their record, or change the password. Deleting a user also deletes their notebooks on
the server.

## Development

For working on the app, run only the sync server in Docker and the app with Vite:

```bash
docker compose -f compose.dev.yaml up --build pocketbase
pnpm dev
```

- Open `http://localhost:5173`. The app reloads on every change.
- Other devices on the network reach it too, at the Network address `pnpm dev` prints,
  for example a tablet with a pen. Over plain http on such an address the browser does
  not count the page as secure. So there is no service worker, no clipboard reading and
  no Web Locks, which means every tab of that device syncs on its own. That is fine for
  trying the pen, but use `localhost` or https for anything about tabs or offline.
- `pnpm dev` passes `/api/` and `/_/` on to the sync server at `http://127.0.0.1:8090`, so
  the app finds the server under its own address. `pnpm preview` does the same. If the
  server runs somewhere else, start the app with `SYNC_DEV_SERVER=http://host:port pnpm dev`.
- The dev server starts with two accounts, `alice@brainotes.test` and
  `bob@brainotes.test`, both with the password `brainotes-dev`. The entrypoint creates
  them because `compose.dev.yaml` sets `PB_DEV_ACCOUNTS`. Production sets no such thing.
- `pnpm dev` signs in by itself: a tab that is not signed in signs in as alice.
  - `?as=bob` in the address signs in as bob, for a second account.
  - `?as=none` stays signed out, for trying the sign in or a new device.
  - A tab that is signed in already keeps its account, because signing in as another one
    would send this browser's notebooks to it. Sign out first, then reload with `?as=...`.
  - The code is in `src/lib/sync/dev-login.ts` and loads only under `import.meta.env.DEV`,
    so `pnpm build` leaves it out.
- To try two devices on one account, open `http://localhost:5173` in a normal window and
  in a private one. To try two accounts, use the private one with `?as=bob`.
- The dashboard is at `http://localhost:5173/_/`. Sign in there as `admin@brainotes.test`
  with the password `brainotes-dev`.

To check the app as it is deployed, start both containers:

```bash
docker compose -f compose.dev.yaml up --build
```

- **`traefik`, at `http://localhost:8080`.** The built app with its service worker, as it
  runs in production. Traefik sends `/api/` and `/_/` to PocketBase and the rest to `web`,
  the app in nginx.
- **`pocketbase`, at `http://localhost:8090`.** The sync server on its own.

Notes:
- A sign in belongs to the address the app is open at. Moving between 5173 and 8080 means
  signing in again. The server and its data are the same.
- The `web` image holds the app as it was when it was built. After changing the code,
  build it again with `docker compose -f compose.dev.yaml up --build -d web`.
- `pocketbase/pb_hooks` and `pocketbase/pb_migrations` are mounted into the container.
  A changed hook is picked up by itself. A new migration needs a restart:
  `docker compose -f compose.dev.yaml restart pocketbase`.
- The data stays in the volume `brainotes-dev_pb_dev_data` between runs.
  `docker compose -f compose.dev.yaml down --volumes` starts it over.

On 8080 nothing signs in by itself, because it is a production build. Sign in there as
alice or bob by hand.

## Tests against the real server

```bash
pnpm test:server
```

This builds the image, starts `compose.test.yaml` on `127.0.0.1:8091` and runs
`src/lib/sync/server.test.ts` against it. The server only runs while the tests do, and
the container is removed again afterwards. As the superuser, the tests make two accounts,
then use two simulated browsers to check:
- that nobody can sign up through the api
- uploads and downloads of ink and pdfs
- that one account sees nothing of another
- that the server refuses an outdated change (409)
- conflicting pages, merged page lists and deletes

A plain `pnpm test` skips these tests, because `PB_TEST_URL` is not set there.

## Production

You need:
- a machine with Docker and ports 80 and 443 open
- a domain name that points to it, for example `notes.example.com`

1. Copy `compose.yaml` to the server. Nothing is built there: it pulls the released
   images from ghcr.io.
2. Make a `.env` file next to it:

   ```bash
   DOMAIN=notes.example.com
   # let's encrypt writes here when a certificate runs into trouble
   ACME_EMAIL=you@example.com
   PB_ADMIN_EMAIL=you@example.com
   PB_ADMIN_PASSWORD=a-long-random-password
   # optional: stay on one release instead of the latest
   BRAINOTES_VERSION=1.2.3
   ```

3. Start it:

   ```bash
   docker compose up -d
   ```

   Traefik gets a certificate from Let's Encrypt on the first start and keeps it in the
   volume `brainotes_letsencrypt`. Port 80 only redirects to https.
   - The app is at `https://notes.example.com`.
   - Its sync server is at `https://notes.example.com/api/`.
   - The dashboard is at `https://notes.example.com/_/`.
4. Make the accounts in the dashboard, as in [Accounts](#accounts) above.

Only Traefik is published, on 80 and 443. Neither `web` nor PocketBase has a port of
its own. Traefik reads the routes from the labels in `compose.yaml` and needs the Docker
socket for that, mounted read only. It only routes containers labelled
`traefik.enable=true`.

### Updating

```bash
docker compose pull
docker compose up -d
```

This fetches the newest release, or the one `BRAINOTES_VERSION` names, and new
migrations run when the server starts. Open tabs pick up the new build on their next
navigation. A new major version (`2.0.0` after `1.x`) has breaking changes, read its
release notes on GitHub first. To move to a newer PocketBase, raise `PB_VERSION` in
`pocketbase/Dockerfile`. Read its changelog first, then run `pnpm test:server` before
merging.

### Releases

Every push to `main` runs `.github/workflows/release.yml`. After the tests,
semantic-release reads the commit messages since the last tag:
- `fix:` and `perf:` make a patch release, `1.2.3` → `1.2.4`
- `feat:` makes a minor release, `1.2.3` → `1.3.0`
- `feat!:`, `fix!:` or a `BREAKING CHANGE:` footer make a major release, `1.2.3` → `2.0.0`
- anything else (`chore:`, `docs:`, `refactor:`, `test:`) makes no release

A release gets the tag `vX.Y.Z` and a GitHub release with the notes. Both images are then
pushed tagged `X.Y.Z`, `X.Y`, `X` and `latest`. The images are public packages on
ghcr.io; if they are private, run `docker login ghcr.io` on the server first.

### Backups

Everything is in the volume `brainotes_pb_data`: the SQLite database and the uploaded
pdfs, pictures and pages. Either of these makes a backup:
- The dashboard has Settings, Backups, which writes a zip into the same volume and can
  copy it to S3.
- Copy the volume while the server is stopped:

  ```bash
  docker compose stop pocketbase
  docker run --rm -v brainotes_pb_data:/data -v "$PWD":/backup alpine tar czf /backup/pb_data.tgz -C /data .
  docker compose start pocketbase
  ```

### Behind another reverse proxy

If the machine already runs a reverse proxy that handles https, leave out the `traefik`
service and let that proxy do its job:
- `/api/` and `/_/` go to `pocketbase` on port 8090, everything else to `web` on port 80.
  Publish both on local ports only, for example `127.0.0.1:8090:8090` and
  `127.0.0.1:8080:80`, or put the proxy into the same Docker network.
- Allow request bodies of a few hundred MB, for pdfs.
- Do not buffer `/api/realtime`, which is a long-lived event stream.

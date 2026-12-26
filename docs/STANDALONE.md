# Running Murmur on its own

Murmur ships as an umbrelOS app, but it is plain MIT software. It runs anywhere Node 22 or Docker runs. It can come with its own Hermes, or use the Hermes Agent dashboard you already have on this computer or elsewhere on your network.

Murmur is a small server plus a web app. The server serves the app and talks to Hermes for it. It signs in to Hermes itself, so Hermes passwords and tokens never reach the browser.

## Quick start

### Docker Compose, with Hermes built in (recommended)

[`docker-compose.yml`](../docker-compose.yml) runs Murmur and a Hermes of its own, side by side:

```sh
git clone https://github.com/getumbrel/murmur && cd murmur
cp .env.example .env    # set MURMUR_HERMES_PASSWORD, e.g. to the output of: openssl rand -hex 32
docker compose up -d
```

Open http://localhost:3000. On first run Murmur asks where your agents should live: **Start fresh** uses the Hermes that came with it, with nothing else to set up. If Murmur finds a Hermes you already run on this computer, it offers that too.

- **Private.** The built-in Hermes isn't published on any port. Only Murmur can reach it, and it signs in with `MURMUR_HERMES_PASSWORD`, which Hermes and Murmur both read from `.env`.
- **Staying signed in.** Set `MURMUR_HERMES_SECRET` (at least 16 characters) too, so Hermes keeps Murmur's sign-in across restarts. Without it, Murmur just signs in again.
- **Your data.** Murmur's settings are in the `murmur-data` volume, and Hermes's agents, chats and API keys in `hermes-data`.
- **Resources.** The first start of Hermes takes from about 15 seconds to a few minutes, and Murmur shows its progress. Hermes uses about 600 MB of memory while idle, and its image is about 1.1 GB to download.

### Docker, Murmur alone

To use a Hermes you already run, without the built-in one:

```sh
docker build -t murmur .
docker run -d --name murmur -p 3000:3000 -v murmur-data:/data murmur
```

Open http://localhost:3000. Murmur asks for the address of your Hermes dashboard, checks it, and remembers it in `/data/murmur.json`.

To pin the address instead of choosing it in the app:

```sh
docker run -d --name murmur -p 3000:3000 -v murmur-data:/data \
  -e HERMES_URL=http://192.168.1.20:9119 \
  -e HERMES_USERNAME=me -e HERMES_PASSWORD='…' \
  murmur
```

### Node

```sh
npm ci && npm run build
HERMES_URL=http://localhost:9119 node server/index.ts   # or leave HERMES_URL out and choose in the app
```

Open http://localhost:3000. The Node server listens on all interfaces by default. Anyone who can reach it can use your agents unless you [protect Murmur](#protecting-murmur-itself).

## Connecting to Hermes

Murmur needs **Hermes Agent 1.0 or newer**. If yours is older, update it in place, keeping its data folder, then choose **Check again** in Murmur.

Murmur works out how to sign in by reading Hermes's public `/api/status`.

| How Hermes is running | What Murmur does |
|---|---|
| `hermes dashboard` on the **same computer** | Run both under the same user account. In Murmur Desktop or standalone Node, choose the dashboard Murmur finds or enter `http://localhost:9119`. |
| A dashboard or Webapp on **another computer** (`--host 0.0.0.0`) | Hermes requires a sign-in for this. Turn on its built-in [password sign-in](#password-sign-in), then enter the same username and password in Murmur. |
| A dashboard behind **single sign-on** (Authentik, Keycloak, Zitadel, Authelia…) | Murmur offers **Continue with SSO** and signs in the way Hermes Desktop does. See [Single sign-on](#single-sign-on). |
| You manage the dashboard's key yourself | Set `HERMES_DASHBOARD_SESSION_TOKEN` on Hermes to a long random key. Set `HERMES_URL` and the same key as `HERMES_TOKEN` on Murmur. Keep the key private. |

**Names are looked up where Murmur runs.** Murmur's server opens the address, not your browser. A name that works on your laptop or phone, such as a Tailscale MagicDNS name or `studio.local`, may mean nothing there, above all inside a container. When Murmur says it couldn't find a name, enter an IP address instead. Where only the name will do, as with HTTPS, tell Murmur's container about it with `--add-host hermes.example.ts.net:100.64.0.7`, or point it at a DNS server that knows it with `--dns`.

### Local dashboards

From Hermes 1.0.1, the link printed by `hermes dashboard` opens a browser tab once. Give Murmur the plain address. It checks the private record Hermes publishes for your account and picks up a new key when Hermes restarts. Older dashboards can still supply their key in the page.

If you set `HERMES_GATEWAY_LOCK_DIR` or `XDG_STATE_HOME` for Hermes, give Murmur the same absolute path.

**Docker or a different user account.** The container's `localhost` is the container itself. Use a reachable dashboard with password sign-in or an explicitly configured key. Sharing the host network alone doesn't grant access to the host account's private dashboard.

### Password sign-in

To turn on Hermes's password sign-in (bundled with Hermes, no extra service needed):

```sh
HERMES_DASHBOARD_BASIC_AUTH_USERNAME=me \
HERMES_DASHBOARD_BASIC_AUTH_PASSWORD='a long password' \
hermes dashboard --host 0.0.0.0 --port 9119
```

The Hermes Docker image does the same with `HERMES_DASHBOARD=1` plus those two variables.

Hermes's Webapp takes the same password. Its gateway serves the Webapp, on port 9120:

```sh
hermes webapp password --username me    # asks for the password
hermes webapp --host 0.0.0.0
```

With a password, Murmur signs in once, with Hermes's sign-in for apps, and keeps the short-lived access token in memory. It renews the token the way Hermes Desktop does (`/auth/native/refresh`) and asks for a new single-use ticket for every live connection. If Hermes restarts and forgets its sessions, Murmur signs in again on its own. You don't need to, but setting `HERMES_DASHBOARD_BASIC_AUTH_SECRET` on Hermes keeps its sessions alive across restarts.

### Single sign-on

Hermes can put its dashboard behind your own OpenID Connect provider. Murmur signs in to it with Hermes's sign-in for apps (the one Hermes Desktop uses: OAuth with PKCE, RFC 8252), so the provider's page opens in a browser tab and Murmur's server keeps what comes back. Set Hermes up like this (Authentik shown; any OIDC provider works):

```sh
HERMES_DASHBOARD_OIDC_ISSUER=https://auth.example.com/application/o/hermes/ \
HERMES_DASHBOARD_OIDC_CLIENT_ID=hermes \
HERMES_DASHBOARD_OIDC_SCOPES='openid profile email offline_access' \
HERMES_DASHBOARD_PUBLIC_URL=https://hermes.example.com \
hermes dashboard --host 0.0.0.0 --port 9119
```

- In the provider, give the application the redirect URI `https://hermes.example.com/auth/callback` (Hermes's own address, not Murmur's). A confidential client also needs `HERMES_DASHBOARD_OIDC_CLIENT_SECRET`.
- `offline_access` is what makes Authentik hand out a refresh token, so Murmur can keep you signed in (in Authentik, the provider also needs the `offline_access` scope mapping). Without one Hermes's sign-in only lasts minutes, and Murmur says to add it. Keycloak hands one out without it.
- The issuer must be HTTPS (or `http://127.0.0.1`). Set `HERMES_DASHBOARD_PUBLIC_URL` to the address your browser opens Hermes at. Murmur opens the sign-in there, even when it reaches Hermes some other way (a container's name, say).

Then type Hermes's address in Murmur and choose **Continue with SSO**. Hermes only ever sends an app's sign-in back to the computer the browser runs on (`http://127.0.0.1`), so how it finishes depends on where you are:

- **On the computer Murmur runs on** (the desktop app, or Murmur at `localhost`): it comes straight back, and Murmur carries on by itself.
- **Anywhere else** (a phone, Murmur on a server or on umbrelOS): the sign-in ends on a page that can't load, at an address starting with `http://127.0.0.1/murmur/sign-in/return?code=…`. Copy that address and paste it into Murmur within two minutes. The code in it is useless to anyone else: it only works with a secret that never leaves Murmur's server, and only once.

Murmur keeps the refresh token on its server (`murmur.json`) and the short-lived access token in memory, renewing it as it does with a password. When the provider ends the session (you signed out everywhere, or an admin revoked it), Murmur asks you to sign in again, from the same screen.

**Hermes's gateway.** Routines, Telegram and WhatsApp run in Hermes's gateway, which `hermes dashboard` doesn't start, and a Hermes whose gateway has never run has nowhere to keep chats yet. When Murmur finds it off, it asks Hermes to start it. Where Hermes can't (Hermes 0.22.5's Docker images can't yet), Murmur shows the command to run on the computer running Hermes, or in its container: `hermes gateway start`. Hermes's Docker image runs both when started with `gateway run` and `HERMES_DASHBOARD=1`.

## More than one Hermes

Murmur can be connected to several Hermes, say one on your Umbrel and one on a VPS, and uses them all at once: every server's agents sit in one list, and each chat goes to the server its agent lives on. Add them in **Settings → Server → Add another server**. Each one is checked first, then saved with its own address, sign-in and name (rename it from its ⓘ details).

- **All at once.** The app keeps a live connection to each Hermes. Which ones there are comes with the page in a `murmur_servers` cookie (their ids, first one first; ids, not credentials; `SameSite=Lax`, readable by the page so it knows them before it loads anything). Every request names the Hermes it's for, in an `x-murmur-hermes` header or a `?hermes=` parameter; one that names none goes to the first.
- **Nothing mixes.** An agent's id says where it lives: its plain name on the first Hermes, `<id>~<name>` on any other, so two agents with one name never cross. Unread marks, drafts and the other things Murmur keeps in the browser stay filed per Hermes. A new agent asks which server it should live on, and a group's agents all live on one.
- **One away doesn't stop the rest.** When a Hermes can't be reached, only its agents say so, where they are in the list, and the others carry on. One that's too old for Murmur, or whose sign-in stopped working, waits the same way until it's fixed in Settings → Server.
- **Added and removed where you are.** A Hermes added or removed, here or in another tab, joins or leaves the list without a reload. Only the first one changing starts the app over, since its agents are the ones that go by their plain names.
- **`HERMES_URL` stays put.** A Hermes set by the environment is always first and can't be removed or edited here, only renamed. You can still add others beside it.
- **The built-in stays too.** Once used, Murmur's built-in Hermes ("Built-in") is one of the list for good: it can be renamed, but not removed or pointed elsewhere. Until then, Settings → Server offers it, and any Hermes Murmur found, as suggestions.
- Removing a Hermes only makes Murmur forget it. Its agents and chats stay in that Hermes.

## Protecting Murmur itself

Anyone who can open Murmur can talk to your agents, and through them, to whatever your agents can do. On umbrelOS, umbrelOS signs people in before they reach Murmur. Running on your own, set a password:

```sh
-e MURMUR_PASSWORD='something long'
```

With it set, Murmur shows a sign-in screen. Hermes, the live connection and Murmur's settings API all need a signed, HttpOnly, SameSite=Lax cookie, which lasts 30 days. Changing the password signs everyone out. Sign-in attempts are limited to 10 every 10 minutes per address. The web app's static files stay public: they hold no secrets and are needed to draw the sign-in screen. So does one Hermes address, `GET /hermes/api/mcp/oauth/callback/<app>`, where an app (Notion, Linear…) sends the browser back after someone signs in to it for an agent: that often happens in another browser, without Murmur's cookie. Hermes keeps it public too and accepts only the one-time state it issued, and Murmur passes on nothing but the address. Murmur's own `GET /murmur/sign-in/return` is public for the same reason: it's where a [single sign-on](#single-sign-on) to Hermes comes back, and it only finishes a sign-in Murmur started, named by its one-time state.

More protections are always on:

- **No cross-site use.** Requests to Hermes and settings changes must come from Murmur's own page. A browser's `Origin` has to match the host it reached, or `X-Forwarded-Host`, or both have to be loopback. Without this, any website you visit could open Murmur's WebSocket. If a reverse proxy rewrites `Host`, list the public origin in `MURMUR_ALLOWED_ORIGINS`.
- **Only names you trust.** Murmur answers only to IP addresses, `localhost`, single-label names like `nas`, `*.local`, Tailscale `*.ts.net` names, and the names you list. This stops DNS rebinding, where a website points its own name at your computer to get around the check above. If you reach Murmur at a domain of your own (`murmur.example.com`), add it to `MURMUR_ALLOWED_HOSTS` or `MURMUR_ALLOWED_ORIGINS`. Otherwise Murmur answers `403` and says so.
- **Credentials stay server-side.** Murmur signs requests to Hermes's API (`/hermes/api/*`) on the server. It keeps the dashboard's pages and sign-in tickets private and strips cookies, `Authorization` and forwarding headers from browser requests before passing them to Hermes.
- **No framing.** Murmur's pages can't be put inside another site's frame, so nobody can trick a click onto an approval.

For access from outside your home network from Murmur's iPhone app, there's nothing to set up: see [Anywhere](ANYWHERE.md). For a browser, put Murmur behind HTTPS (Caddy, Tailscale Serve, a Cloudflare tunnel) rather than exposing port 3000. Murmur marks its cookie `Secure` when the request arrived over HTTPS (`X-Forwarded-Proto: https`).

### What's stored where

`DATA_DIR/murmur.json` (mode 0600, in a 0700 directory) holds:

- each Hermes added in the app: an id, its name, its address and, if it has one, its username and password, or for single sign-on the provider's name and refresh token. Murmur keeps the password so it can sign in again after Hermes restarts, and the refresh token so a single sign-on outlives Murmur's. (A file from before multiple Hermes, with a single `hermes` entry, is moved into this list the first time Murmur reads it.)
- the built-in Hermes, once chosen or added: its place in the list and its name. Its address and password always come from the environment.
- a new name for the `HERMES_URL` Hermes, if you renamed it.
- the secret that signs Murmur's own cookie, unless you set `MURMUR_SECRET`.
- `setupSeen`, written on the first start, so an update can be told apart from a new install (see `GET /murmur/setup` below).

Beside it, `DATA_DIR/browser-frames/` holds the last picture of an agent's browser from each reply that browsed (one small JPEG, filed by Hermes and chat, readable by Murmur alone), so a chat still shows the page after a reload and on another device. A picture goes when its chat is deleted in Murmur or its Hermes is removed, and the oldest go first once they pass 100 MB.

`DATA_DIR/ask-again.json` (mode 0600) holds the questions Murmur is keeping to ask again when a model that reached its limit is back: for each, the Hermes, the agent, the chat, the message's row and the time. A question leaves the file when it's asked, cancelled, or let go because the chat moved on.

`DATA_DIR/made/` holds what each Hermes's agents made, one file per Hermes (mode 0600): for each picture, page or file an agent handed over in a chat, where it is on the Hermes host, the chat and reply it came from, and the first words of the message that asked for it. It's read from Hermes's own chats, so nothing is lost without it: it's read again. A thing goes when its chat is deleted or its file is gone from the host, and the whole file goes when its Hermes is removed.

`DATA_DIR/said/` holds one file per Hermes (mode 0600). It keeps a short line for each chat it has read, when it was said and by whom. Murmur can read these again from Hermes. Removing a Hermes or changing its saved address clears its file. Deleting a chat or agent in Murmur asks the server to drop those lines immediately. If that request never arrives, the same rule applies as for a deletion made elsewhere. The lines remain until a successful listing covers the change, or a roster check confirms an agent has gone. These checks depend on demand. With Murmur closed the lines can remain indefinitely.

`DATA_DIR/anywhere.json` (mode 0600) is there once Anywhere has been turned on: the server's own secret key for it, whether it's on, and the phones it lets in, each by its id and name ([`ANYWHERE.md`](ANYWHERE.md)).

A file beside these with `.unreadable-` and a time after its name is one Murmur couldn't read when it had something to keep there: damaged, or no longer Murmur's to read after a restored backup. It's put aside whole, with everything that was in it, and a new one takes its place.

Keep the data volume private. If you'd rather not keep the Hermes password on disk, pass it as `HERMES_PASSWORD` from your secret manager instead. Settings that come from the environment are never written to the file.

## Environment

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | Port to listen on. |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where `murmur.json` lives. |
| `HERMES_URL` | unset | A Hermes set by the server: always listed first, read-only, never removed, and the app never asks where agents live. Others can still be added in the app. Without it, the app asks on first run and uses the Hermes chosen or added there. |
| `HERMES_NAME` | "Hermes Agent", "This computer", or the host | What the app calls the `HERMES_URL` Hermes (until it's renamed there). |
| `HERMES_USERNAME`, `HERMES_PASSWORD` | unset | Sign-in for a password-protected Hermes. Used with `HERMES_URL`. |
| `HERMES_TOKEN` | unset | A fixed dashboard session key. Used with `HERMES_URL`. |
| `MURMUR_BUILTIN_HERMES_URL` | unset | The Hermes that comes with Murmur, e.g. `http://hermes:9119` in `docker-compose.yml`. Unset: no built-in, and no "Start fresh". |
| `MURMUR_BUILTIN_HERMES_USERNAME`, `MURMUR_BUILTIN_HERMES_PASSWORD` | `murmur`, unset | The built-in's dashboard sign-in: the same values as its `HERMES_DASHBOARD_BASIC_AUTH_USERNAME` and `_PASSWORD`. |
| `MURMUR_FIND_HERMES` | the Hermes Agent app on umbrelOS, and `localhost:9119`, `127.0.0.1:9119`, `localhost:18789` | Where to look for a Hermes you already have, as `Name=url` pairs or bare addresses, comma-separated. What answers is offered on first run, and in Settings → Server. A password-protected one is sent nothing until someone signs in. |
| `MURMUR_PASSWORD` | unset | Requires this password to use Murmur. |
| `MURMUR_SECRET` | generated, saved in `DATA_DIR` | Key that signs Murmur's sign-in cookie. |
| `MURMUR_ALLOWED_ORIGINS` | unset | Extra browser origins allowed to use Murmur, comma-separated (`https://murmur.example.com`). Their hosts are allowed too. `*` turns the origin check off. |
| `MURMUR_ALLOWED_HOSTS` | unset | Extra host names Murmur answers to, comma-separated. A leading dot (`.example.com`) allows subdomains, and `*` turns the check off (only safe behind a proxy that signs people in, as on umbrelOS). |
| `MURMUR_LOCAL_MODEL_URLS` | Ollama and LocalAI on umbrelOS | `Name=url` pairs to look for local model servers. |
| `MURMUR_UMBREL_VERSION` | unset | Set by the umbrelOS package from `APP_VERSION` so Murmur can tell when the App Store has a newer package. |
| `MURMUR_ANYWHERE_RELAYS` | the library's own public relays | Relay servers for Anywhere to use instead, as URLs, comma-separated ([`ANYWHERE.md`](ANYWHERE.md)). |
| `STATIC_DIR` | `dist` | The built web app. |

## Server API

Every response is JSON with `cache-control: no-store`. Changes need a same-origin request (and, with `MURMUR_PASSWORD`, the sign-in cookie).

**Which Hermes a request is for:** the `X-Murmur-Hermes: <id>` header (REST), or `?hermes=<id>` on the WebSocket, or else the first Hermes. A header or parameter naming a Hermes that no longer exists gets `409 {"error":"hermes_gone"}` rather than another Hermes's data. The `murmur_servers` cookie, sent with every answer until the browser has it right, lists their ids, first one first.

| Endpoint | Body | Answer |
|---|---|---|
| `GET /murmur/setup` | `?again=1` to look afresh | `Setup`: whether a Hermes is chosen yet, the built-in's state, and the Hermes Murmur found that it doesn't have. What it found is reused for a few seconds unless `again` is set ("Check again"). |
| `POST /murmur/setup` | `{use: 'builtin'}` or `{use: 'found', id, username?, password?}` or `{use: 'found', id, signIn}` | Makes it this Murmur's Hermes: `{connection, connections}`. `422` with the `Connection` if it can't be used, `404` for an unknown `id`, `409 {error: 'decided', connections}` once a Hermes is chosen. |
| `GET /murmur/connections` | | `{connections: Connection[]}`: each Hermes with its status (checked, or from the last 10 seconds), first one first. |
| `POST /murmur/connections` | `{url, username?, password?, name?}`, or `{url, signIn, name?}`, or `{found: id, username?, password?}` or `{found: id, signIn}`, or `{builtin: true}` | Tests, then saves: `{connection, connections}`. `422` with the `Connection` if it can't connect, `409 {error}` if it's already added. A found Hermes is named by its id from `GET /murmur/setup`, so the address a sign-in goes to is always the server's. |
| `PATCH /murmur/connections/:id` | `{name}` or `{url, username?, password?}` or `{url, signIn}` | Renames, or tests and then saves a new address or sign-in (its live sockets close and reconnect). A blank password keeps the saved one for the same address and username, and no sign-in at all keeps a saved single sign-on for the same address. The `HERMES_URL` one can only be renamed (`409`). |
| `DELETE /murmur/connections/:id` | | Forgets it and closes its sockets: `{connections}`. Its agents leave the list. `409` for the `HERMES_URL` one and the built-in. |
| `GET /murmur/connection` | | The `Connection` for this request's Hermes. |
| `POST /murmur/connection/test` | `{url, username?, password?}` | A `Connection` for that address. Nothing is saved. |
| `PUT /murmur/connection` | `{url, username?, password?}` or `{url, signIn}` | Tests, then saves this request's Hermes (on a first run, adds one). `422` with the `Connection` if it can't connect; `409` for the `HERMES_URL` one. |
| `DELETE /murmur/connection` | | Forgets this request's Hermes and returns the first one's `Connection`. |
| `POST /murmur/sign-in` | `{url}` or `{found: id}` | Starts a single sign-on to that Hermes: `{id, address, returns}`. The browser opens `address`. `returns` is `'here'` when it will come back to this server by itself, `'paste'` when the address it ends on is to be pasted. `422 {error}` when that Hermes doesn't sign in that way. |
| `POST /murmur/sign-in/:id` | `{address}` | Finishes it with the pasted address: `{status: 'ready'}`, or `422 {status: 'waiting', error}` when that isn't this sign-in's end, or `422 {status: 'failed', error}` when it can't finish (start again). |
| `GET /murmur/sign-in/:id` | | `{status: 'waiting' \| 'ready' \| 'failed', error?}`. Once `ready`, a connection call takes the id as `signIn`, once, within ten minutes of the start. |
| `GET /murmur/sign-in/return` | `?code&state` | Public: where Hermes sends the browser back on this computer. A page that says it worked, and closes itself. |
| `GET /murmur/session` | | `{required, signedIn}` |
| `POST /murmur/login` | `{password}` | `200 {ok}` and sets the cookie, `401 {error}`, or `429 {error}` with `Retry-After` |
| `POST /murmur/logout` | | Clears the cookie and closes the live connections it opened. |
| `GET /murmur/ask-again` | | `{held: [{profile, chat, at}]}`: the questions kept on this request's Hermes, each to be asked again a minute after `at` (ms), when its model's limit has lifted. |
| `POST /murmur/ask-again` | `{profile, chat, at}` | Keeps that chat's last message, to ask again in its place once the limit lifts at `at`: `{ok}`. `422 {error}` when the chat doesn't end on a message whose reply stopped (or the message has a picture or a file), or `at` isn't ahead. The server asks it even with no browser open, and the usual notification says when the reply is in. It lets go without asking if the chat has moved on, and after one more try that meets the limit again. |
| `POST /murmur/ask-again/cancel` | `{chat}` | Lets that chat's question go: `{ok}`. |
| `POST /murmur/side-chats` | `{agent, project, name, folder, mates, model?: {model, provider}, chat, asks?: {title, brief, agent?}[], find?: true}` | `{chats: ({agent, id} \| null)[]}`: the chats an agent asked for in a project's chat, started by this unless they have been (up to three; `null` for one deleted since). With `find` nothing is started: it says which chats were, `null` for none, and needs only `agent`, `chat` and `asks`. An ask naming one of `mates` is that agent's chat, on their own model; the rest are `agent`'s, on `model` if given. Without `asks`, `{ok}`: the server waits for the reply under way and starts what it asks for. `400` for an ask without a title or a brief, or more than three, `409` when this request's Hermes is gone, `503` when it can't be reached |
| `GET /murmur/made` | `?agent=<profile>` | `{made: Made[], reading}`: what that agent on this request's Hermes handed over in its chats, newest first, at most 3,000 (`Made` is in `shared/made.ts`: the file's path on the Hermes host, its chat, the reply's row and time, the message that asked for it, the chat's title, and `routine: true` when a routine's run made it). It answers with what it knows and looks for chats that changed since, no sooner than 4 seconds after its last look ended; `reading` says it's still looking, so ask again shortly. A file handed over in more than one chat is listed once, where it was last, and a very long chat is read as far back as its newest 10,000 messages. The first time, it waits up to 1.5 seconds for that look. `400` for a malformed `agent`, `409 {error: 'hermes_gone'}` when the request's Hermes was removed. |
| `GET /murmur/said` | `?agent=<profile>`, `&have=<tag>`, `&poll=1` | `{said: {<chat id>: Said}, reading, tag}`: the last thing said in each of that agent's chats on this request's Hermes (`Said` is in `shared/said.ts`: `text`, one plain line of at most about 140 characters; `at`, when it was said by Hermes's clock, in ms; `by`, `'you'` or `'agent'`; `v`, a short mark of the reading of the chat the line came from, which changes when the server reads the chat again and finds its count of messages, or Hermes's counts of rewrites and take-backs, moved: not for showing). A chat nothing's been said in has no entry, and a name that matches no agent gets `{said: {}, reading: false, tag}` without Hermes's chats being looked at. The server looks at up to 100 recent chats, pins, up to 100 archived chats and the main chat. Each transcript read starts with six rows and stops by 254. Home requests 60 recent conversations, plus pins and the main chat. The first answer can wait up to 1.5 seconds for a read, later answers up to 400 ms. Most reads check the newest dozen, pins and main chat. A changed short list can trigger a full listing sooner. Otherwise the next read after a minute checks both windows again. An active list asks again about a minute after a change. `reading` means a read is under way or scheduled and some lines may be missing. Ask again with `poll=1` to avoid scheduling another read during a read or the 2.5-second cooldown. A poll after cooldown can start a read. `tag` changes when any line or its `v` does: sent back as `have`, an unchanged answer is `{same: true, reading, tag}`. `400` for a malformed `agent`, `409 {error: 'hermes_gone'}` when the request's Hermes was removed, `405 {error: 'method_not_allowed'}` for anything but `GET` and `DELETE`. |
| `DELETE /murmur/said` | `?agent=<profile>`, `&chat=<id>` | Drops what's kept of that chat's line, or without `chat` every line of that agent's, and writes the file again before it answers `{ok: true}`: the app calls it as it deletes a chat or an agent. If the server cannot save the change or has already stopped writing, it returns `500 {error: 'save_failed'}`. While running it retries a failed write, backing off to a minute between attempts. Repeating the same deletion retries immediately. Like every change, it's refused from another origin (`403 {error: 'cross_origin'}`) and, where Murmur has a password, from anyone not signed in (`401 {error: 'signed_out'}`). `400` for a malformed `agent` or `chat`, `409 {error: 'hermes_gone'}` when the request's Hermes was removed. |

```ts
type Connection = {
  id: string                  // 'env' for HERMES_URL, 'builtin' for the built-in, 'default' before any is set up
  name: string                // "Built-in", "Hermes Agent", "VPS", …
  url: string                 // normalized: http(s)://host[:port][/prefix]
  managed: boolean            // true when HERMES_URL sets it, or it's the built-in
  source: 'env' | 'saved' | 'default' | 'builtin'
  mode: 'token' | 'password' | 'sso' | 'unknown'
  signIns?: Array<'password' | 'sso'>  // what a Hermes that needs a sign-in takes, once asked
  status: 'connected' | 'unreachable' | 'needs-login' | 'bad-login'
  hermesVersion?: string
  outdated?: boolean          // update before use, even when signed in
  minVersion?: string         // with outdated
  fromImage?: boolean         // update the Docker image
  username?: string
  nameNotFound?: true         // with 'unreachable': the name in its address can't be looked up where Murmur runs
  error?: string              // ready to show: "Couldn’t reach that address. …"
}

type Setup = {
  decided: boolean            // a Hermes is chosen (or pinned by HERMES_URL): the app doesn't ask
  umbrel: boolean             // running on umbrelOS
  builtin: null | {           // null: this Murmur has no built-in Hermes
    state: 'starting' | 'ready' | 'unreachable' | 'outdated'
    version?: string
    minVersion?: string       // with 'outdated'
    hasModel?: boolean        // a model is set up
    agents?: number
    added: boolean            // it's in the list of connections
  }
  found: Array<{              // every Hermes found, minus those Murmur has (by address or by install)
    id: string                // stable per address; send it back to choose or add it
    name: string              // "Hermes Agent", "Hermes on this computer", "Hermes on studio.local"
    where: 'umbrel' | 'computer' | 'network'
    url: string
    host: string              // "studio.local:9119"
    version?: string
    outdated?: boolean
    minVersion?: string
    needsSignIn?: boolean     // behind a sign-in: Murmur sent it nothing
    signIns?: Array<'password' | 'sso'>  // with needsSignIn: how it takes one
    hasModel?: boolean
    agents?: Array<{ id: string; name: string; hue?: number; color?: string; isDefault?: boolean }>
    agentCount?: number
    chats?: number
  }>
}
```

`builtin.state` is `starting` from when Murmur starts until the built-in answers and takes Murmur's sign-in (for up to five minutes), and again for a minute if it goes quiet after that, as on a restart. Then it's `unreachable`.

An update from a Murmur that was pinned to the Hermes Agent app on umbrelOS is decided on its first start when it can be told apart from a new install (a `murmur.json` from before, without `setupSeen`, and no Hermes saved): the Hermes Agent app is saved as the chosen Hermes when it answers, so nobody who used it is asked again. Otherwise the app asks, with the Hermes Agent app first.

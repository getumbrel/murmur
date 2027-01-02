# Developing Murmur

Murmur is a React app and a small Node server that relays to [Hermes Agent](https://github.com/NousResearch/hermes-agent). This page covers running it locally, how it's built, and how it ships. For what Murmur is, see the [README](../README.md).

## Develop

You need Node 22.18+ (it runs the server's TypeScript directly) and Docker.

```sh
npm install

# 1. A local Hermes, the same image and settings as the Umbrel store app
docker compose -f dev/docker-compose.yml up -d        # its Webapp, http://localhost:9120

# 2. In one terminal, the Murmur server (proxies Hermes)
HERMES_URL=http://localhost:9120 HERMES_TOKEN=murmur-dev-webapp-key npm run dev:server   # :3000

# 3. In another, the web app with HMR
npm run dev:web                                        # http://localhost:5173
```

The dev Hermes container is named `hermes-agent_web_1`, just like on Umbrel, and keeps its data in `dev/hermes-data/` (gitignored). Its Webapp lets Murmur in with the key from `dev/docker-compose.yml`, as the Hermes Agent app does on Umbrel, and signs in any browser on this computer. The first time you open Murmur it walks you through connecting a model. Vite forwards `/hermes` and `/murmur` to the server. To point it at a server on another port, set `MURMUR_SERVER=http://localhost:3001`.

`HERMES_URL` pins the server to that Hermes, so Murmur never asks where agents live. To work on that first-run choice, start the built-in Hermes too, and run the server without `HERMES_URL` and with a fresh data folder:

```sh
docker compose -f dev/docker-compose.yml --profile builtin up -d builtin   # Murmur's built-in Hermes, on 127.0.0.1:9119
DATA_DIR=/tmp/murmur-first-run \
MURMUR_BUILTIN_HERMES_URL=http://localhost:9119 MURMUR_BUILTIN_HERMES_PASSWORD=murmur-dev-password \
MURMUR_FIND_HERMES='Hermes Agent=http://localhost:9120' \
MURMUR_HERMES_KEY_URL=http://localhost:9120 MURMUR_HERMES_KEY=murmur-dev-webapp-key \
  npm run dev:server
```

`GET /murmur/setup` then offers the built-in and the dev Hermes. Delete the data folder to be asked again.

| Command | |
|---|---|
| `npm run typecheck` | `tsc -b` for the app and the server |
| `npm run build` | Typecheck, then build the app into `dist/` |
| `npm test` | The unit tests (Vitest). Those that open a page in a real browser are skipped until `npx playwright install chromium` has fetched one |
| `npm run test:contract` | The Hermes contract suite, against a real Hermes in Docker (below) |
| `node dev/devices/ask.ts iphone android` | See a change on phones, tablets, a watch, the Mac app or umbrelOS, on GitHub's machines ([`DEVICES.md`](DEVICES.md)) |
| `npm start` | Serve `dist/` and proxy Hermes, the same way production does |
| `node scripts/shot.mjs <url> <out.png> [w] [h] [dark\|light]` | Take a screenshot with Playwright |
| `node dev/devices/run.ts browser browser-phone --before` | Go through Murmur on a Hermes of its own, with and without your change, and put pictures of both side by side: at a computer's size and a phone's, in light and dark. Your own script says where to go ([`DEVICES.md`](DEVICES.md#a-script)) |

### Server environment

| Variable | Default | |
|---|---|---|
| `PORT` | `3000` | |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where `murmur.json` lives |
| `HERMES_URL` | unset: the app asks where agents live, then uses the Hermes chosen or added there | Pins the Hermes dashboard address, with no choice to make |
| `HERMES_NAME` | "Hermes Agent", "This computer" or the host | What the app calls the `HERMES_URL` Hermes |
| `HERMES_TOKEN` | unset | A fixed Hermes session token for `HERMES_URL` |
| `HERMES_USERNAME`, `HERMES_PASSWORD` | unset | Sign-in for a password-protected Hermes |
| `MURMUR_BUILTIN_HERMES_URL` | unset | The Hermes that comes with Murmur (`http://murmur_hermes_1:9119` on umbrelOS, `http://hermes:9119` in `docker-compose.yml`). Unset: no built-in |
| `MURMUR_BUILTIN_HERMES_USERNAME`, `MURMUR_BUILTIN_HERMES_PASSWORD` | `murmur`, unset | The built-in's dashboard sign-in (its `HERMES_DASHBOARD_BASIC_AUTH_*`) |
| `MURMUR_FIND_HERMES` | the Hermes Agent app's container address, `localhost:9119`, `127.0.0.1:9119`, `localhost:18789` | Where to look for a Hermes people already have, as `Name=url,…` |
| `MURMUR_PASSWORD` | unset | Puts Murmur behind its own password |
| `MURMUR_SECRET` | generated, kept in `DATA_DIR` | Signs Murmur's sign-in cookie |
| `MURMUR_ALLOWED_HOSTS` | unset | Extra host names Murmur answers to, beyond IPs, `localhost`, `*.local`, `*.ts.net` and single-label names |
| `MURMUR_ALLOWED_ORIGINS` | unset | Extra browser origins allowed to use Murmur (their hosts are allowed too) |
| `STATIC_DIR` | `dist` | |
| `MURMUR_LOCAL_MODEL_URLS` | `Ollama=http://ollama_ollama_1:11434,LocalAI=http://localai_api_1:8080` | Local model servers to offer during setup |
| `MURMUR_ANYWHERE_RELAYS` | the library's own public relays | Relay servers for Anywhere to use instead ([`ANYWHERE.md`](ANYWHERE.md)) |

[`STANDALONE.md`](STANDALONE.md) explains each one, and the server's own API.

## Architecture

- **`server/`** is a small, dependency-free Node server (`index.ts` is the entry). It serves the built app with an SPA fallback and authenticates calls to Hermes over REST and WebSocket on the server. For [local dashboards](STANDALONE.md#local-dashboards), `server/local-dashboard.ts` checks Hermes's per-user `host-serve.json`, token fingerprint and `/api/host/identity`. It checks again on reconnect, even if a socket opens before the next REST call. Older dashboards that put the token in their page still work.
- **A sign-in in front of Murmur can run out while it's open.** umbrelOS puts its login there, and others use a proxy of their own. Murmur's server answers `GET /murmur/session` to anyone and never redirects it, so a redirect or a `401` there means just that (`whatsAway` in `src/state/reach.ts`). It's looked at when the connection drops, and when a request gets no answer while the connection stands (umbrelOS before 2.0 never closes it). The login is a page of its own, so signing in reloads this one: `src/state/carry.ts` puts by what was on its way, in IndexedDB, and each part of the app says what that is (`carries`). The phone and desktop apps never pass such a login.
- **Murmur opens without its server.** `public/sw.js` keeps the built app on the device (the build writes the list of its files into the worker, `keepApp` in `vite.config.ts`) and hands it over when a page gets no answer within three seconds; Hermes and `/murmur` are never answered from it. The app then knows it's on its own (`src/lib/keep-app.ts`), says what's out of reach (`src/state/reach.ts`) and shows what the device kept: the roster and the last connection in local storage, chat lists and recently opened conversations in IndexedDB (`src/state/kept.ts`). Browsers only run a service worker on a secure page, so this needs HTTPS with a certificate the device trusts, or localhost, like notifications do. Nothing is kept in development, and the desktop app, which carries its own server, doesn't use the worker. To try it: `npm run build && npm start`, open `http://localhost:3000`, open a chat or two, then stop the server (or go offline in the browser's developer tools) and reload.
- **One part that fails doesn't take the page with it.** React empties the whole page when anything throws as it's drawn, or a part that's loaded when it's needed can't be had. So `lazy` (`src/lib/lazy.tsx`) asks for a part until it comes, and `Contained` (`src/lib/contained.tsx`) goes around whatever can fail on its own: each message in a chat, a part with something to show in its place, and the app itself (`src/screens/broken.tsx`). When Murmur answers and a part still can't be had, the page is most likely from before an update, so it's loaded anew, once in ten minutes at most (`src/lib/anew.ts`). A script in `index.html` does the same for the page's own code and styles, before there's any app to do it.
- **Murmur opens in browsers from the spring of 2023 on.** An Android's web view can be as old as the phone, and an iPhone X stops at iOS 16. The oldest ones are `build.target` in `vite.config.ts`: the build writes newer syntax and most newer styles the way they know, and `src/lib/older.ts` fills in the functions and options they lack before anything asks for one. So the rest is written as if every browser were new, and `older.test.ts` fails when it calls something they don't have, or gives an option they'd skip. How a page looks in one is for you to see: `CHROME=<path> node dev/devices/run.ts browser browser-phone` goes through Murmur in any Chrome, such as 113 from [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/), the one Android 14 came with.
- **`/murmur/setup`** (`server/setup.ts`, `server/discovery.ts`) is the first-run question of where agents live: the Hermes built into Murmur, or one it found (the Hermes Agent app on umbrelOS, or a Hermes nearby, read briefly and in parallel; a password-protected one is sent nothing). The app's side is `src/state/setup.ts`.
- **App sign-ins come back through the server.** Before an app's OAuth sign-in, Murmur points its `redirect_uri` at `/hermes/api/mcp/oauth/callback/<app>`. `server/oauth-return.ts` lets that one GET through without Murmur's password cookie or the desktop app's header, since it often lands in the person's own browser; Hermes checks the one-time state, and Murmur shows its own page. See [`hermes/apps-messaging-insights.md`](hermes/apps-messaging-insights.md).
- **`/murmur/local`** looks for model servers such as Ollama on the Umbrel network, because the browser can't reach other containers. One that answers with no models is still listed, so the app can say it's there but empty.
- **`/murmur/anywhere`** (`server/anywhere.ts`) lets Murmur's iPhone and Android apps reach this server from away from home, with nothing to set up on a router. It runs on the one library the server may load and never needs (`server/anywhere-iroh.ts`, in `optionalDependencies`), and passes each of a phone's requests to the server's own port. The app's side is `src/state/anywhere.ts` and `src/features/anywhere/`. See [`ANYWHERE.md`](ANYWHERE.md).
- **`/murmur/made` and `/murmur/said`** (`server/made.ts`, `server/said.ts`) keep what each agent handed over and what was last said, per Hermes in `DATA_DIR/made/` and `DATA_DIR/said/`. They answer from what's known, with `reading` while there's work under way or scheduled. A first answer can wait 1.5 seconds. Said waits up to 400 ms on a later read. A plain ask during its 2.5-second cooldown can schedule a follow-up. A `poll` collects the answer without scheduling one, but starts a read if idle and due.
  - Made reads a changed chat whole. Said asks for the latest six rows, with tool output shortened. It can reach past steps with two more pages of 48 and 200 rows, 254 in all. A smaller message count or changed rewrite or rewind count rules out carrying the previous line over an unread tail. The hidden main chat can lack rewrite counts, so a full listing checks it again.
  - Said's full listing covers up to 100 recent chats, pins, up to 100 archived and the main chat. Home itself asks for 60 recent chats, pins and the main chat. Most looks ask only for the newest dozen and pins, using Hermes's list tag when available, and check the main chat separately. A change of membership or movement of the whole short page can bring a full listing forward. Otherwise the first look a minute after the last full listing began includes both windows again. There is no repeating minute timer on the server. After a change, `src/state/sync.ts` asks once more for affected lists still active after about a minute. Two agents can be read at once per Hermes and up to 32 wait, with a ten-second wait renewed by another ask.
  - A confirmed deletion tells the server to remove the line immediately. It returns `500 save_failed` if the write fails and retries with a delay up to one minute while running. Removing a Hermes or replacing its saved address clears its Said file. A malformed list answer drops nothing.
  - Both the app and server read lines through `shared/said.ts`. Fresh words here can lead the server. A first partial answer can contain an earlier line. The device keeps its own until the answer is complete. The line's `v` identifies the reading that produced it. A familiar older line from a new reading starts a fifteen-second grace before the device asks again and accepts a complete answer. See “Which line stands” in `src/state/said.ts`.
- **Projects** are Hermes's own (`projects.*`, from 1.0.8): it keeps each one's name, look, folder and agents, and which chats are in it (by the folder they work in, too: [`hermes/chat-protocol.md`](hermes/chat-protocol.md#which-project-a-chat-is-in-checked-on-108-111-112-and-113)). `projects.list` and the calls that change one answer for one agent at a time, so Murmur asks as each. What a project knows is `PROJECT-NOTES.md` in its folder, which holds nothing but notes and which an agent edits like any file; `shared/projects.ts` is its shape and everything the agent is told. `src/state/projects.ts` sends what a chat hasn't been told (the notes with its first message and once their file is newer, what the project's other chats came to) along with your next message in it. (A new name, or a change to what the project's about, writes the file again, so its chats hear of that too.) That ends with a line saying how far it went, which is all that's kept about it. (Not a file Hermes reads by itself: it drops the whole of one that looks like it's giving orders, and an ordinary note can.) An agent asks for a project or for chats with a line in its reply (`::project`, `::chat`, `shared/message.ts`). `POST /murmur/side-chats` (`server/side-chats.ts`) starts those chats from the server, so they run with the app closed, and keeps which it started for what was asked in `DATA_DIR/side-chats/`, so asking twice makes them once. Only a reply ending starts them: read again later, `find` says which chats they were. An ask can name another agent in the project, whose chat it then is, on their own model; the asker's go on the project's model for them, if it has one (kept with the chat it opens on, in `.murmur.json` in its folder).
- **Running a model on Hermes's own machine** uses Hermes's local runtime (`/api/local-models`, through the usual `/hermes` proxy). `src/state/local-tiers.ts` is the table of models Murmur offers, priced the way Hermes's estimator prices a launch; `src/state/local-runtime.ts` installs the runtime if needed, downloads, switches the main agent, picks a setup up again from Hermes's jobs after a reload, and removes a model with all that came with it (`src/state/local-extras.ts`). The onboarding playground shows every state (`onboarding.html?screen=connect&open=device&device=downloading`).
- **`src/hermes/`** talks to Hermes over the same JSON-RPC socket that Hermes Desktop uses:
  - `gateway.ts` owns one connection per Hermes and redials each, and exposes `rpc()`. As the page comes back into view it asks each for a sign of life, since a phone's sleep or a new network can leave one that looks open and leads nowhere.
  - `rest.ts` wraps the dashboard REST API.
  - `instance.ts`, `route.ts` and `kept.ts` are what makes several Hermes one app: an agent's id says which Hermes it lives on (its plain name on the first, `<hermes>~<name>` on any other), every call is sent to the Hermes of the agent, chat or group it names, and what the browser keeps stays filed per Hermes. [`STANDALONE.md`](STANDALONE.md#more-than-one-hermes) has the rules.
  - `vendor/` holds Hermes's own typed client and the generated wire contract.
- **`src/state/`** has these stores:
  - `chats.ts` is a zustand store that folds streamed events into chat items.
  - `agents.ts` and `readiness.ts` are React Query hooks. Agents are Hermes profiles, and readiness reports whether a model is set up.
  - `sync.ts` keeps chat lists fresh when they change anywhere, and asks again for what couldn't be read once Hermes is back.
  - `apps.ts` (MCP apps and their sign-ins), `mail.ts` and `mail-chat.ts` (an agent's email, through the `murmur-mail` plugin), `hosted-apps.ts`, `hosted-apps-consent.ts` and `hosted-apps-chat.ts` (apps through Nous Research, asked once), `vault.ts` (an agent's saved logins, cards and addresses), `whatsapp.ts` (linking, run from the tab), `access.ts` (who can message an agent), `limits.ts` and `insights.ts` (plan gauges, a chat's room and spend, the week), `backups.ts` (export and import an agent), `toolsets.ts` (keeps desktop-only tools off every agent, and Nous's `connections` until the person agrees) and `long-chats.ts` (every agent summarizes a long chat sooner and trims old tool output, which `toolsets.ts` writes with the rest).
  - The live moments inside a turn (plan, helpers, reactions, previews) are pure reducers in `src/features/chat/live.ts`, which `chats.ts` routes events to.
- **`src/features/`** holds the pieces each screen is built from: `chat/` (thread, composer, tool and approval cards), `group/`, `agents/` (the agent editor and new-group sheets), `agent-page/` with its `routines/`, `memory/`, `telegram/`, `whatsapp/`, `apps/`, `vault/` and `access/` sections, `voice/` (dictation and read aloud), `talk/` (calls with an agent, on Hermes's voice API: [`hermes/voice.md`](hermes/voice.md)), `umbrel/` (what agents find on the Umbrel), `media/`, `settings/`, `connection/` and `onboarding/`. **`src/screens/`** assembles them into routes (wouter, with screen transitions in `src/lib/transitions.ts`), and **`src/ui/`** has the primitives (Button, Sheet, ListRow, Buddy and others).
- **Dev-only pages** (`playground.html`, `onboarding.html`, `connection.html`, `ui.html`, `buddy.html`) work under `npm run dev:web` and are never part of `vite build`. `native.html` is the shared native app page for both iPhone and Android: under `npm run dev:web` it runs against a made-up relay (`?mock=…`), and `npm run ios:shell` / `npm run android:shell` build it into each app (`vite.native.config.ts`, [`IOS.md`](IOS.md), [`ANDROID.md`](ANDROID.md)).
- The design rules are in [`DESIGN.md`](DESIGN.md). Notes on what Murmur uses of Hermes, and how it answers, are in [`hermes/`](hermes).

## Hermes contract tests

Murmur depends on a lot of Hermes behaviour that no type can describe, such as how a routine's run is named, that a quiet run ends in `[SILENT]`, or which fields a chat's rows carry. `npm run test:contract` checks that behaviour against a real Hermes. It needs Docker and nothing else, and takes about eight minutes once the images are pulled. Name a file to run it alone: `npm run test:contract -- groups`.

- **What runs.** `test/contract/setup.ts` starts the Hermes image that `umbrel/murmur/docker-compose.yml` pins, set up like Murmur's built-in Hermes (password sign-in, the gateway running), with its Webapp on and without its [look back on every chat](hermes/workarounds.md#a-stop-left-behind), whose stop could end a later test's command. It also starts a scripted fake model (`test/contract/fake-model.ts`) and connects it the way onboarding does, then starts Murmur's own server pinned to that Hermes. Each run starts from a fresh Hermes with no saved data, and leaves the Hermes and Murmur logs in `test-results/contract/`.
- **Four files at once.** Some files change what all of a Hermes's agents share, such as the model, so a file has a Hermes, a fake model and a Murmur of its own while it runs: a lane (`test/contract/lane.ts`). The next file takes the lane that comes free. A test that fails says which lane's logs are its own. Each Hermes takes 1 to 2 GB of memory, so on a smaller machine run fewer at once: `npm run test:contract -- --maxWorkers=1`.
- **Oldest supported Hermes.** `HERMES_IMAGE=minimum npm run test:contract` runs the stock `nousresearch/hermes-agent:v1.0.0` image. The tag comes from `MIN_HERMES_VERSION` in `server/hermes.ts`.
- **Where the chats are.** Hermes keeps its chats in its messaging gateway, unless its settings leave them with the dashboard, as Hermes Cloud's do. Murmur works with either (`shared/chat-wire.ts`). `HERMES_SESSIONS=legacy HERMES_IMAGE=stock npm run test:contract` tests the second, on Hermes's own build of the version Murmur ships.
- **How tests talk to it.** Tests go through Murmur's server, so the proxy, the sign-in and the socket ticket are covered too. They also call Murmur's own data layer, such as `createAgent`, `connectLocal`, `isQuiet` and `fetchAgentChats`, through a small browser stand-in (`test/contract/browser.ts`).
- **Steering the model.** A test steers the fake model with tags in its message: `[[say: text]]`, `[[silent]]`, `[[tool: terminal {"command":"…"}]]`, several tools in one turn with `toolsTag(…)`, `[[think: text]]` (what it thinks first), `[[aside: text]]` (what it writes beside each tool it calls), `[[slow: 200]]`, `[[fail]]` (or `failTag(…)`, a refusal that says why) and `[[limit: 61]]` (a usage limit that lifts in that many seconds; Hermes waits it out twice before giving up; `[[limit: 61 x3 name]]` turns the message away three times, then answers). `[[again: {…}]]` is the routine it names when Hermes 1.1.2 asks, after the reply, whether to do that again. Anything else gets "pong".
- **Apps through Nous.** `hosted-apps.contract.ts` never makes a Nous account: it calls nothing that could, except where Hermes refuses it first, and checks on disk afterwards that there's still none. `connect-cards.contract.ts`, where an agent asks about servers of its own, doesn't either: its agent isn't allowed one, and it checks the same. One test reads Nous Research's public app catalog over the internet; offline, it checks that Hermes answers "unavailable" the way Murmur expects and skips the rest. On a Hermes bump, read what changed in `tui_gateway/methods_connectors.py` before running it: a refusal that moved after the account is made would make one.
- **Email.** `mail.contract.ts` runs Murmur's own `connectMail`, `checkMail`, `changeMailPassword`, `setMailEnabled` and `disconnectMail`, and chats that search, read, draft and send, against the `murmur-mail` plugin in Umbrel's Hermes image and a fake mail server: GreenMail (`greenmail/standalone:2.1.5`, `test/contract/greenmail.ts`) with made-up accounts, on a Docker network of its own that the Hermes container joins as `mail`. The sending tests hold the approval the way the card does and check the mail server has nothing until the person says yes, and nothing at all when they say no or nobody is asked. The test reads what landed through GreenMail's REST API.
- **A Hermes without the plugin.** The stock image skips email unless you supply `murmur-mail`. An Umbrel build or a run with a plugin supplied fails if the plugin is missing. To test a build of [getumbrel/hermes-agent-umbrel](https://github.com/getumbrel/hermes-agent-umbrel) before it's released and pinned, build it and point the suite at it:
  ```sh
  # in a hermes-agent-umbrel checkout
  docker build -t murmur-local/hermes-agent-umbrel:v1.1.1-mail .
  # here
  HERMES_IMAGE=murmur-local/hermes-agent-umbrel:v1.1.1-mail npm run test:contract
  ```
  Or put the plugin into any image as it starts: `MURMUR_MAIL_PLUGIN=<hermes-agent-umbrel>/umbrel-context/plugins/murmur-mail` tests a working copy without building (into the pinned image, say), and `MURMUR_MAIL_PLUGIN=pinned` takes the one in the pinned Umbrel image. `MURMUR_MAIL_PLUGIN=add` puts nothing in: the email tests have Murmur add it from GitHub, the way it does for a Hermes of someone's own (`addMailPlugin`), so Hermes needs to reach github.com. The plugin's own unit tests live with it, in that repo's `tests/`.
- **Another Hermes.** Set `HERMES_IMAGE` to test against a different image, for example `HERMES_IMAGE=nousresearch/hermes-agent:latest npm run test:contract`.
- **In CI.** `ci.yml` runs the suite on every push to master and every pull request against the pinned Hermes, and twice with the chats left with the dashboard: against Hermes's own build of that version, and against the oldest supported one. (That one is older than some of what Murmur offers, such as projects.) `hermes-nightly.yml` runs it every night against Hermes's newest release, three times: with the pinned image's `murmur-mail` put into it (`MURMUR_MAIL_PLUGIN=pinned`), so the email tests check that plugin against Hermes's next release too, the same with the chats left with the dashboard, and with Murmur adding the plugin (`MURMUR_MAIL_PLUGIN=add`), as it does for anyone running that release themselves. Hermes's own image doesn't have what Umbrel's adds (local voices, the ChatGPT voice), so those tests are skipped there (`UMBREL_IMAGE` in `test/contract/client.ts`); an Umbrel image without them fails. It can also be started by hand with any image, such as an Umbrel build you're about to pin.
- **When Hermes gets better.** Some tests hold Hermes to a problem we work around, and fail once it's gone, so the nightly run says when ours can go too ([`hermes/workarounds.md`](hermes/workarounds.md)).

When you find something new about Hermes, add a test for it here.

## Updating the vendored Hermes client

`src/hermes/vendor/` is an exact copy of `apps/shared/src/` from `NousResearch/hermes-agent`. Its tag must match the Hermes that Murmur bundles. To bump it:

1. Find the new tag, and the digest of `ghcr.io/getumbrel/hermes-agent-umbrel` at that tag (the image the Hermes Agent app on umbrelOS uses, [`hermes-agent/docker-compose.yml`](https://github.com/getumbrel/umbrel-apps/blob/master/hermes-agent/docker-compose.yml) in umbrel-apps).
2. Copy the files in, with Hermes's MIT license (its notice has to ship with the copy; the Docker image carries it as `licenses/hermes-agent.LICENSE`):
   ```sh
   TAG=v1.1.1
   for f in gateway-contract.generated.ts gateway-events.ts gateway-failure.ts gateway-liveness-policy.ts json-rpc-channel.ts json-rpc-gateway.ts user-device.ts websocket-url.ts; do
     curl -fsSL "https://raw.githubusercontent.com/NousResearch/hermes-agent/$TAG/apps/shared/src/$f" -o "src/hermes/vendor/$f"
   done
   curl -fsSL "https://raw.githubusercontent.com/NousResearch/hermes-agent/$TAG/LICENSE" -o src/hermes/vendor/LICENSE
   ```
3. Update the tag in `src/hermes/vendor/README.md`, and the image in `umbrel/murmur/docker-compose.yml`, `docker-compose.yml` and `dev/docker-compose.yml` (which upgrades `dev/hermes-data` in place on its next start). If the new image's `murmur-mail` changed, move `MAIL_PLUGIN_SOURCE.ref` in `src/state/mail.ts` to the hermes-agent-umbrel commit it was built from, so a Hermes of someone's own gets the same plugin. For `murmur-screen` it's `SCREEN_PLUGIN_SOURCE` in `src/state/screen.ts`, with the version in its `plugin.yaml` too: that's how Murmur knows to update the copies it added before.
4. Run `npm run typecheck`. Contract drift shows up as type errors.
5. Run `npm run test:contract`. It tests the image you just pinned, and any behaviour Murmur relies on that changed fails there, the `murmur-mail` plugin's included (the Umbrel image must bundle it; see above).
6. Go through [`hermes/workarounds.md`](hermes/workarounds.md), the list of what we make up for in Hermes, and drop what the new version has fixed.

## Desktop

Murmur also runs as a desktop app for macOS, Windows and Linux. It's an Electron window onto the same web app, with Murmur's server running inside the app. See [`DESKTOP.md`](DESKTOP.md) for signing, releases and updates.

```sh
npm run desktop:dev                          # the app in Electron, with Vite's hot reload
npm run desktop:dist                         # installers for this computer, in desktop/release/
npm run desktop:dist -- --mac --x64 --arm64  # or name the platforms and architectures
```

`.github/workflows/desktop.yml` builds and smoke-tests all three platforms on every pull request that touches the app. On a version tag, it attaches the installers to the release.

## iPhone, iPad and Android

Murmur's iOS app (`ios/`) is a small native app around this same web app: it shows the person's own Murmur, served by their own server, through a relay inside the app that puts it on a local address. Its own first screens are built from `src/features/native/`. See [`IOS.md`](IOS.md) for how it works and how to run it.

Murmur's Android app (`android/`) is the same arrangement in Kotlin, with a relay of its own (`android/relay`) and the same first screens (`npm run android:shell`). See [`ANDROID.md`](ANDROID.md).

```sh
npm run ios:shell                      # the app's own page, into ios/Shell/
npm run android:shell                  # the app's own page, into android/app/src/main/assets/shell/
open ios/Murmur.xcodeproj              # then Run, on a simulator
(cd ios/MurmurKit && swift test)       # the relay's tests, on this Mac
```

To see a change in either app without Xcode or the Android SDK, ask GitHub's machines for a run: [`DEVICES.md`](DEVICES.md).

## Deploy

- **Image.** The `Dockerfile` builds the app with `node:22-alpine` and ships `server/`, `dist/` and the license notices on plain Alpine with just the `node` binary copied in (no npm, npx, corepack or yarn), which is about 56 MB compressed. Both base images are pinned by digest. The runtime stage only copies files, except while it raises an Alpine package that has a fix its base image doesn't have yet, which `release.yml` runs under QEMU for arm64. The image runs as user 1000:1000, keeps `/data` at mode 0700, listens on `:3000`, and has a health check at `/healthz`.
  ```sh
  docker build -t murmur .
  docker run --init -p 3000:3000 -e HERMES_URL=http://<hermes-host>:18789 murmur
  ```
  `docker-compose.yml` runs the same image beside its own Hermes, as on umbrelOS ([`STANDALONE.md`](STANDALONE.md)).
- **Release.** Pushing a `v*` tag runs `.github/workflows/release.yml`. It first checks that the tag matches `version` in both `package.json` and `umbrel/murmur/umbrel-app.yml`, then builds `linux/amd64` and `linux/arm64` images and pushes them to `ghcr.io/getumbrel/murmur`. The run summary prints the digest to pin. `.github/workflows/desktop.yml` attaches the desktop apps to the same release.
- **CI.** `.github/workflows/ci.yml` runs the typecheck, the unit tests (with a browser there for those that need one), the build and a Docker build on every push to `main` (or `master`) and every pull request. It then starts the image and checks `/healthz`, the app, the manifest and the `/data` permissions, and runs the Hermes contract suite. `hermes-nightly.yml` runs that suite against Hermes's newest release. Workflow actions are pinned to commit SHAs.
- **Security.** `npm run security` checks whether anything Murmur ships is missing a published fix: Node in the image, on each platform it's published for; the npm packages that ship, Electron included; and whether Electron's major still gets fixes. `.github/workflows/security.yml` runs it with a Trivy scan of the image's Alpine packages on every push to master, and `release.yml` and `desktop.yml` run that workflow before they publish, so a release can't go out without a fix that's already out. Nothing bumps a version by itself: base images, actions and packages are pinned and moved by hand when the check says one is due. An Alpine fix that no `alpine:3.24` digest has yet is raised in the `Dockerfile`'s runtime stage until one does.
- **umbrelOS.** The store app lives in [`umbrel/murmur/`](../umbrel/murmur), and its icon and App Store gallery in [`umbrel/gallery/murmur/`](../umbrel/gallery/murmur), mirrored in getumbrel/umbrel-apps-gallery. It runs Murmur beside its own Hermes and offers the Hermes Agent app when it's installed. See [`umbrel/README.md`](../umbrel/README.md) for how to submit it.

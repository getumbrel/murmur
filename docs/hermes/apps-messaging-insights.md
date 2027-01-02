# Murmur ↔ Hermes: apps, email, WhatsApp, who can message, usage, moving agents, passwords, Umbrel finds and Matrix

Routes are in Hermes's `hermes_cli/web_routers/*.py`, RPCs in `tui_gateway/methods*.py`; the `murmur-mail` plugin
comes with Umbrel's image. Everything here is per agent (a Hermes profile, passed as `?profile=` or `profile` in
the body) unless it says otherwise. Each part was checked against a throwaway Hermes, most before Hermes 1.0;
what couldn't be (a real app sign-in, a linked phone, a live model) is said. The contract tests
(`test/contract/`) say how Hermes behaves now.

---

## 1. Apps (MCP servers from Murmur's catalog)

**Where:** the Apps tile on the agent page (`src/features/apps/`, state in `src/state/apps.ts`). Connected
apps first, each with an on/off switch and a quiet status; below, an icon wall with search, everyday apps
first and "For developers" after. Umbrel opens Settings → Umbrel instead. The same sheet holds the agent's
email (§7) and the apps that connect through Nous Research (§8): `apps-sheet.tsx` is a router, with a file per
kind of app (`home.tsx` the list and wall, `direct.tsx` these, `email.tsx`, `hosted.tsx`). Anything else is
`other.tsx`: no Hermes call, only a login saved in Passwords (§6), which Hermes fills in for the agent's browser.

| Step | Hermes |
|---|---|
| The agent's apps | `GET /api/mcp/servers` (plugin-owned ones are hidden) |
| Add | `POST /api/mcp/servers {name, url, auth, profile}` |
| Point the sign-in back at Murmur | `PUT /api/config {config:{mcp_servers:{<app>:{oauth:{redirect_uri}}}}}` |
| Sign in | `POST /api/mcp/servers/{name}/auth` → `{flow_id, authorization_url}`, then poll `GET /api/mcp/oauth/flows/{id}` until `approved`, which also gives its `tools`; cancel with `DELETE` |
| Pick up the change in open chats | RPC `reload.mcp {confirm:true, profile}`, then again for each chat, with its `session_id` ([workarounds](workarounds.md#in-murmur)) |
| Manage | `PUT /api/mcp/servers/{name}/enabled`, `DELETE /api/mcp/servers/{name}` |
| Health | `POST /api/mcp/servers/{name}/test`, one at a time, and none while a sign-in is open: as each ends, so does everything else Hermes has open with an app ([workarounds](workarounds.md)). With the chats in Hermes's dashboard, it answers from memory while one of them is connected to the app, so a sign-in that has ended can still look fine |

**The OAuth return goes through Murmur.** Hermes would send the app back to its own address, which the
browser can't reach, and it ignores the scheme in forwarded headers. So before each sign-in Murmur sets that
server's `oauth.redirect_uri` to `<Murmur's origin>/hermes/api/mcp/oauth/callback/<app>` (it stays in the
agent's config). `server/oauth-return.ts` lets exactly that GET through without Murmur's password cookie or
the desktop app's header, because it often arrives in the person's own browser. Hermes treats the route as
public and checks the one-time `state`; Murmur passes the query on with no credentials and shows its own
"You're signed in" page (which closes itself), never Hermes's.

**A sign-in is the agent's own.** Ask about it, or cancel it, with the agent's `?profile=`. Without it Hermes looks
among the main agent's: `GET` answers 404, and `DELETE` says ok and cancels nothing.

**Servers added by their address** (`src/features/mcp/`, state in `src/state/mcp-servers.ts`) are signed in to the same
way. Hermes adds any address without asking it anything, so Murmur tests it next. A 401 with no key given means it may
have a sign-in: Murmur starts one, and Hermes asks the server. It has a link within a second or so, or an error that says
which it is: no sign-in (so a key), or a return address the server won't take. Murmur never adds one as `auth: "oauth"`
itself. Hermes writes that once it's approved, so `auth` in the list says what each one has: `oauth` a sign-in, `header`
a key, `null` neither yet.

**Caveats**
- Most apps (Notion, Linear, Todoist, Gamma…) only accept an https or loopback return address. Over plain
  `http://umbrel.local` connecting fails at once with "Open Murmur over https to connect it". It works over
  https, on localhost, and in the desktop app. Hermes's own dashboard has the same limit.
- Hermes has no catalog of apps from 1.0, so Murmur keeps its own (`apps-catalog.ts`), without those that can't
  start a sign-in through Hermes (Algolia, Asana, Dropbox, Hugging Face, Indeed, Semgrep, Strava).
- Sign-ins are per agent: "Also for" adds the app to another agent, which then signs in on its own.
- Removing an app leaves its saved token on Hermes's disk (no API to delete it), so adding it back is quick.
- An abandoned sign-in blocks that app for up to 5 minutes. Retrying from the same browser releases it, after a reload
  too: a second or two later, or once Hermes has tried the app three more times, which takes eight seconds, and longer
  with a slow one. In the Hermes Agent app, whose dashboard runs in the gateway, a test of that app waits for it as well.
- Every app shows its real icon. Full-colour ones are bundled SVGs (`features/apps/icons/`, from the maker's own logo). The rest are
  Simple Icons glyphs on the brand's colour (`features/apps/marks.ts`). `app-icon.test.ts` fails if any app Murmur names, or any app
  in Nous's catalog, would fall back to a coloured initial.

## 2. WhatsApp

**Where:** WhatsApp's page in Messaging, on the agent page (`src/features/whatsapp/`,
state in `src/state/whatsapp.ts`). Two modes: **Your WhatsApp** (`self-chat`: talk in "Message yourself")
or **A spare number** (`bot`: anyone can write; new people wait for your OK, §3).

| Step | Hermes |
|---|---|
| Start, get a QR | `POST /api/messaging/whatsapp/onboarding/start {mode, profile}` → `{pairing_id, status, qr_payload, expires_at}` |
| Follow it | `GET …/onboarding/{id}`: `installing` → `starting` → `waiting` (QR) → `connected` (scanned) / `expired` / `error` |
| Save it, turn WhatsApp on | `POST …/onboarding/{id}/apply?profile=`; Murmur restarts messaging itself if Hermes's restart didn't start (`POST /api/gateway/restart`) |
| Stop the bridge | `DELETE …/onboarding/{id}` (also on sheet close and `pagehide`) |
| Status | `POST /api/messaging/platforms/whatsapp/test?profile=` → `{state, message}`: all it does is look, and it's the quick way to ([workarounds](workarounds.md#in-murmur)) |
| Which mode it's in | `GET /api/messaging/platforms`, on WhatsApp's own page alone. Chats wait on it |
| Disconnect | `PUT /api/messaging/platforms/whatsapp {enabled:false, clear_env:[…]}` |
| The linked name and number | RPC `profiles.configure {ui_meta:{'murmur-whatsapp':{name, phone, mode}}}` (Hermes doesn't keep them where Murmur can read) |

Unlike Telegram (driven by Murmur's server), the setup runs in the tab. That's safe because Hermes saves the
link the moment the phone scans and a fresh start reports it as already linked: a tab that sleeps, or a
Hermes that forgets the setup (`404`), just starts again and finishes. `410` means the code expired.

One setup runs at a time. A start while an earlier one still holds on (put away while its
bridge was downloading, or open in another tab) gets `409` "Another WhatsApp QR setup is still active…", so
Murmur keeps showing "Getting a code" and asks again every 1.5 s, for as long as Hermes keeps a setup (10
minutes).

**Caveats**
- Hermes links WhatsApp the way WhatsApp Web does, through an **unofficial bridge** (Baileys, in
  `scripts/whatsapp-bridge/`). WhatsApp doesn't officially support this, so the sheet says a spare number is
  the safest bet. The first start installs the bridge, so it can take a minute.
- Disconnect can't unlink the device (no API): it stays under Linked devices on the phone, and the confirm
  says so. Removing it there and then setting up again is untested: Hermes keeps the old link and reports it
  as linked. `reset_session: true` on start puts the old link aside and pairs afresh (WhatsApp
  must be off first); Murmur doesn't use it yet.
- A phone can't scan its own screen, so in "Your WhatsApp" mode on a phone the sheet suggests a computer.

## 3. Who can message an agent ("Needs you")

**Where:** request cards under "Needs you" on Home and in the wide sidebar ("Sam wants to message Atlas",
Allow / Not now), and a people list inside the WhatsApp and Telegram sheets (`src/features/access/`,
state in `src/state/access.ts`).

- `GET /api/pairing` → `{pending, approved}`; `POST /api/pairing/approve {platform, request_id, profile}`;
  `POST /api/pairing/revoke {platform, user_id, profile}`. The `pairing.changed` event refetches every agent's
  list; a 60 s poll catches a missed one.
- **Not now** only hides a request in this browser (localStorage, an hour). Hermes can't decline one; it
  expires on its own after an hour.
- WhatsApp user ids aren't always phone numbers, so they're never shown as names.
- Telegram set up through Murmur allows only the owner, so it rarely produces requests.

## 4. Usage

- **Plan limits and resting models:** see [models-and-onboarding.md](models-and-onboarding.md), §5.1.
- **This chat** (`src/state/insights.ts`, `chat-screen/chat-info.tsx`): Chat info in the chat menu opens a
  sheet that says what the agent remembers ("remembers every message", or "summarized earlier messages"
  once Hermes has compacted the chat), what it's keeping in mind (folded from `session.context_breakdown`'s
  eight categories into five) and the spend. There is no gauge of how full the context is: Hermes compacts
  well before it fills (by 128K at the latest, below), so a gauge never reaches its end and only drops back
  afterwards, and there is nothing for the person to do about it. Summarized comes from
  `compacted` or a summary in the chat's history, not `session.usage`'s `compressions`, which also counts a
  summary Hermes then refuses. Spend comes from `GET /api/sessions/{id}` (`actual_cost_usd`, else `estimated_cost_usd`).
  Hidden when a plan covers the chat (`cost_status:
  included`) or nothing was spent.
- **Summarizing a chat** (`src/features/chat/compaction.ts`, `state/chats.ts`): while Hermes compacts mid-reply
  (`status.update` kind `compacting`, ended by `compacted`), the reply's live line says "Summarizing earlier
  messages"; afterwards a line of its own says "Summarized earlier messages · 14s". Without `compacted` nothing
  was summarized (Hermes refuses a summary that wouldn't shorten the chat, and carries on), so no line stays.
  History is read with
  `include_compacted=true`, as Hermes's own clients read it, so the summarized messages stay in the chat. The
  summary row (its content opens `[CONTEXT COMPACTION — REFERENCE ONLY]`, or is folded into a message after
  `[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]`, which Hermes then shows as `display_content`) reads back
  as the same step, without a time. A summary you ask for with Tidy up (`/compress`) has its own command card.
- **Keeping long chats light** (`src/state/long-chats.ts`, written with the rest of an agent's settings by
  `state/toolsets.ts`): every step of a reply sends the whole chat again. On its own Hermes compacts late (50%
  of the window, at least 75% under 512K, 85% for the ChatGPT plan's 272K models through
  `compression.codex_gpt55_autoraise`), and sends old tool output word for word until the provider's cache
  has gone cold. So Murmur sets, on every agent where they're unset or off (null or 0):
  - `compression.threshold_tokens: 128000`: compact by 128K at the latest. Clamped to the window, and a
    lower ratio trigger (a small window's) still wins.
  - `compression.proactive_prune_tokens: 48000`: past 48K, at the agent's next tool round, a tool result
    over 8,000 characters outside the last 20 messages is sent as a one-line stub naming its original,
    archived under `cache/pruned/` for the agent to `read_file` again. The turn under way is never touched.
    A prune commits only when it frees 4,096 tokens or more, then waits for 48K of growth, so it breaks the
    prompt cache rarely. It sends no event. (Without it, Hermes prunes only at the start of a turn
    whose provider cache has gone cold, so a busy chat never is.)

  A value someone set stays. An agent without one takes its main agent's, so a new agent starts out the way
  the main one works (Murmur creates agents without `clone_config`, which would copy far more). Both keys
  refresh the gateway's cached agents (`_CACHE_BUSTING_CONFIG_KEYS`), and a new chat picks them up.
  `test/contract/long-chats.contract.ts` checks that Hermes acts on them.
- **This week** (agent page, between the tiles and Chats; `agent-page/week.tsx`): `GET /api/analytics/usage?days=31`
  → seven day bars, this month's spend and the three most-used kinds of tool. Hidden until there's been a chat
  that week.
- **Costs are estimates.** Hermes prices tokens from its own table unless the provider reports a billed
  amount. Murmur prefers billed, and marks estimates with "≈".

## 5. Moving an agent

| What | Where in Murmur | Hermes |
|---|---|---|
| Export one agent | Edit sheet → Export | `POST /api/profiles/{name}/export {extra_files:{'murmur.json': look}}`, then `GET /api/fs/download?path=` |
| Import an agent | Settings → Agents, and the New agent sheet | `GET /api/files` (home), `POST /api/files/upload-stream`, `POST /api/profiles/import {archive, name}`, `DELETE /api/files` (the staged upload), `GET /api/fs/read-text` (the look) |

Files stream to disk through Murmur's relay (`fs/download` is the one Hermes path allowed to be markup); nothing
is held in memory. Hermes names them (`scout-<date>-<time>.tar.gz`). An imported agent
gets a fresh id and name if taken ("Scout 2"), its name, colour and role back from `murmur.json`, and is
settled in like any new agent (timezone, toolsets, Umbrel).

**Caveats**
- **An agent export leaves keys and sign-ins behind** (`.env`, `auth.json`, and its passwords in `vault/`); an
  imported agent thinks with the main agent's keys. Whether it includes chats is Hermes's call: named agents' do, the main agent's don't.
- **No "back up everything".** Backing up is umbrelOS's job (its backups include Murmur and its Hermes) or
  the Hermes host's; a second backup button would only make people wonder which one counts.
- Exported archives stay on Hermes's disk after download; nothing cleans them up yet.

## 6. Passwords (the vault)

**Where:** the Passwords tile on the agent page (`src/features/vault/`, state in `src/state/vault.ts`).
`test/contract/vault.contract.ts` checks all of this, including a login and a card saved from Murmur being
filled into real pages by the agent's browser.

Each agent has its own encrypted vault (`<profile home>/vault/`, Fernet, 0600). Hermes fills its items into
pages for the agent through `browser_vault` (deferred behind `tool_search`); the agent sees handles and a
login's identifier, never a password, card or address.

| RPC | Params | Result |
|---|---|---|
| `vault.list` | `{profile}` | `{items:[{id, kind, label, origin, created_at, identifier?, identifier_type?, has_otp?, backend}]}`. Metadata only. Unlocked password managers' items come too (`backend` other than `local`); Murmur shows only `local` |
| `vault.add` | `{profile, kind: login\|payment\|address, label, origin, secret}` | `{id}` |
| `vault.update` | `{profile, id, label?, origin?, secret?}` | `{item}`. Murmur only moves an item to another site with it. An `origin` of `""` takes the site away |
| `vault.remove` | `{profile, id}` | `{removed}` (`false` if already gone) |

**`secret`, by kind** (Hermes's field names are what checkout pages are filled from):
- `login`: `identifier_type` (`email`, `phone`, `username`), `identifier`, `password`, and optionally `otp_secret`
  (a base32 seed or an `otpauth://totp` link: Hermes then makes the sign-in codes). The identifier moves into the
  item's metadata.
- `payment`: `card_number`, `exp_month`, `exp_year` (Murmur sends four digits; Hermes derives `MM/YY` for a
  combined field), `cvc`, and optionally `cardholder_name` and `billing_postal_code`.
- `address`: `address_line1`, `city`, `postal_code`, `country`, and optionally `address_line2` and `state`.

**Caveats**
- **No way back to a secret.** A change to what's in an item is a new one and the old one removed (Murmur adds
  first, then removes). Its id changes, which is harmless: the agent lists handles each time. Only where an item
  is used changes in place.
- **One exact site per item.** Fills are refused on any other origin (`origin_mismatch`), and a card or address
  without one is never filled (`no_origin`). `github.com` and `www.github.com` are different sites, so a login
  saved from chat (`vault.save_login`, which takes the page's own origin) is the surest kind. For the rest,
  Murmur's server asks the site which of the two its pages are at (`/murmur/site-home`), and that one is saved.
- **On Umbrel's image a card can be for any website** (`any-site-cards` in [`workarounds.md`](workarounds.md)).
  `vault.list` then has `features: ["any_site"]`, which is what Murmur goes by; `vault.add` and `vault.update` take
  `any_site: true` in place of an `origin`, and an `origin` binds the card to that site again. Hermes fills such a
  card in on any https page, and any card in a payment company's frames there, after asking each time. The question
  carries `payment: {card, origin, site, any_site, first_time}`, where the gateway keeps the chats too. (On a site a
  card was saved for before, it isn't known whether one was used there, so `first_time` is left out.) An item's
  `used_on` is the last 20 sites it went to.
- **Errors** are code 5095 with a readable message ("payment items require cvc", "authenticator key must be a
  base32 secret or an otpauth:// URI"); Murmur retells them.
- **A card is filled only after an OK**: an `approval` with `pattern_keys: ["mcp_elicitation"]` ("Fill payment
  card 'Visa •••• 4242' on …"), which Murmur's approval card already shows.
- **What it filled in is blanked out from then on**, until Hermes restarts: in all the agent reads (a page, a file,
  what a command prints) and in its replies as Hermes keeps them, such a value reads as `«redacted-vault-secret»`.
  Since 1.1.3 also in what its steps hand to apps and in the cards that ask you. Of a card that's every value, down to
  its `12` expiry month. On Umbrel's image it's the number and the code alone
  (`card-values` in [`workarounds.md`](workarounds.md)).
- 1Password and Bitwarden (`vault.sources`, `vault.unlock`, `vault.lock`, `vault.source.set`) need their CLIs
  inside Hermes's container, which Umbrel doesn't have; Murmur leaves them out.

## 7. Email (`murmur-mail`)

**Where:** Email leads the Apps wall; once connected it's a row (provider mark, address, switch) with a Manage
page (`src/features/apps/email.tsx`, state in `src/state/mail.ts` and, for chats, `src/state/mail-chat.ts`).
`test/contract/mail.contract.ts` checks all of this against a fake mail server (GreenMail).

Email isn't Hermes's own: it's the `murmur-mail` plugin that Umbrel's image bundles
([getumbrel/hermes-agent-umbrel](https://github.com/getumbrel/hermes-agent-umbrel), `umbrel-context/plugins/murmur-mail`).
One account per agent, from Gmail, iCloud Mail, Fastmail, Yahoo Mail or anywhere else, signed in with an app
password over IMAP and SMTP. Mail goes straight between the provider and Hermes. The agent can search, read and
draft; every send waits for the person to approve that exact message. A Hermes without the plugin (Nous's own
image, one installed with pip) answers `404` to its status route. Email still leads the wall there, and its first
tap adds the plugin with Hermes's own installer (`addMailPlugin`), from GitHub at the commit of the Umbrel image
Murmur pins, for that agent, without a restart. Hermes keeps installed plugins per agent, so each agent gets its own.

| Step | Hermes |
|---|---|
| Is there email, and whose | `GET /api/plugins/murmur-mail/status?profile=` → `{plugin, version, enabled, configured, account, missing, inherited}`. `account` is everything but the password; `404` means no plugin |
| On or off (the row's switch) | `GET /api/config?profile=&include_defaults=false` → `agent.disabled_toolsets`; `PUT /api/config {config:{agent:{disabled_toolsets}}}` adds or removes `email` |
| Sign in, before saving anything | `POST /api/plugins/murmur-mail/check?profile=` with the whole account (`address`, `password`, `imap_host`/`_port`/`_security`, `smtp_…`, `provider`, `save_sent`) → `{ok:true, account, newest}` (the three newest messages, the proof) or `{ok:false, error:{kind, where, detail}}` |
| Save | `PUT /api/env {key, value, profile}` for each `MURMUR_MAIL_*` key: `AGENT` first, `PASSWORD` last; an earlier account's extras are `DELETE /api/env {key, profile}` |
| Switch the plugin on for an agent made since Hermes started | RPC `plugins.manage {action:'toggle', key:'murmur-mail', enable:true, profile}` |
| Add it to a Hermes without it | RPC `plugins.manage {action:'list', profile}`, then `{action:'install', identifier:'getumbrel/hermes-agent-umbrel/umbrel-context/plugins/murmur-mail', ref, enable:true, profile}`: Hermes clones it into the agent's `plugins/`, switches it on and reloads, and its routes answer from the next request. A copy that's there but off gets `toggle` instead. By hand, `hermes [-p agent] plugins install … --enable` needs a Hermes restart before the tools load |
| Bring the tools to the agent's next chat | `PUT /api/config {config:{plugins:{entries:{'murmur-mail':{settings:{account}}}}}}` |
| A new password | `POST …/check {password}` (laid over the saved account), then `PUT /api/env` `MURMUR_MAIL_PASSWORD` |
| Remove | `DELETE /api/env` for every `MURMUR_MAIL_*` key, then `account: ''` in the plugin's settings |
| A new agent | `GET …/status` → `inherited: true` (or `404`, on a Hermes that adds the plugin per agent) → delete the copied keys (`createAgent` calls `forgetInheritedMail`) |

**In a chat.** The tools are `email_search`, `email_read`, `email_draft` and `email_send` (toolset `email`).
Hermes loads plugin tools on demand, so the model reaches them through `tool_search` and `tool_call`, but
`tool.start` and `tool.complete` carry the real `email_*` name and arguments (Hermes unwraps a single call).
Search and read results arrive inside `<untrusted_tool_result source="email_…">`, the boundary Hermes puts around
web pages; `readMailResult` takes the JSON out. `tool-labels.ts` turns them into "Searched your email · unread,
last 2 days", "Reading ‘Re: Thursday’s offsite plan’", "Drafting a reply", "Sending an email to Priya Raman".

**Sending.** The plugin's `pre_tool_call` hook returns `{action:'approve', message, rule_key}` for every
`email_send`, so Hermes asks through its usual `approval` request:
`command: '<email_send> (plugin approval rule)'`, `pattern_keys: ['plugin_rule:murmur-mail-send:<32 hex>']`,
and a `description` that is the whole message (`Send an email from …`, then `To:`, `Cc:`, `Bcc:`, `Subject:`, a
blank line and every word). `approval-text.ts` reads it back (`readSendApproval`), and the card shows it with
**Send** (`once`) and **Don't send** (`deny`) only: `session` and `always` would write allowlist entries for one
message into config.yaml, and each message needs its own yes anyway. The plugin's `post_approval_response`
hook records a person's yes for that exact message (a digest of from, to, cc, bcc, subject, body and reply), and
`email_send` only sends a message it holds a yes for.

**Caveats**
- **Nothing goes out without a person's yes.** Where Hermes would let a call through unasked (approvals switched
  off, `/yolo`, a routine with nobody to answer, a smart-approvals yes), there's no person's yes to spend: the tool answers
  `kind: not_approved` and tells the agent to save a draft. A denied or invalid send never runs at all (no
  `tool.start`); the model only sees the refusal.
- **Switching off is the agent's `email` toolset, not the plugin's switch.** Hermes refuses a plugin's
  `/api/plugins/<name>/…` routes for an agent that has it in `plugins.disabled`, so status would answer `404` and
  Murmur would read it as "no email on this Hermes".
- **Hermes keeps an agent's tool list until its config.yaml changes**, so `.env` writes alone don't add or remove
  tools; the account setting above is what refreshes it. Chats already open keep the tools they started with.
- **The account is read from the agent's own `.env`** through Hermes's profile secret scope
  (`agent.secret_scope.build_profile_secret_scope`), not `get_secret`: with several agents, Hermes's frozen launch
  environment keeps returning deleted keys for the main agent until a restart.
- **`profiles.create` copies the main agent's `.env`** (its mail password included) into every new agent.
  `MURMUR_MAIL_AGENT` names the owner, so the plugin ignores a copy and reports it as `inherited`, and Murmur
  deletes it.
- **Agents made while Hermes runs have no `plugins.enabled`.** Umbrel's image enables the plugin for every agent
  at start; `connectMail` switches it on for the rest.
- **Failures** come back as `kind`: `wrong_password`, `app_password` (the provider said it wants one),
  `unreachable`, `tls`, `incomplete` or `unknown`, with `where` (`imap`/`smtp`, shown as incoming/outgoing).
  Telling `app_password` from `wrong_password` relies on the provider's wording; iCloud, Fastmail and Yahoo
  usually just say "authentication failed", so their wrong-password copy says to use an app password.
- **A health check is a real sign-in**, so it runs at most every ten minutes, only while the sheet is open, and
  never retries: providers lock out bursts of failed sign-ins.
- **A copy in Sent:** Gmail and Yahoo file sent mail themselves; for the rest the plugin appends a copy (it makes
  a Sent folder if there's none). A reply marks the original `\Answered`. Drafts go to the `\Drafts` folder.
- **Not yet:** attachments (listed, never fetched or sent), HTML mail, moving or deleting mail, and a name for
  sent mail (`MURMUR_MAIL_NAME`; the sheet doesn't ask). Opening the account's mail on the web opens Gmail's
  Drafts or the provider's inbox, not the draft itself.
- **Untested against the real providers** (no real accounts in tests): the four providers' servers, app-password
  pages and steps come from their help pages.

## 8. Apps through Nous

**Where:** among the everyday apps on the Apps wall (Slack, Asana, Box, Shopify, Granola, Discord and the rest of
Nous's catalog that Hermes can't connect itself), connected rows with "· via Nous", and a card above the composer
when an agent asks to connect one mid-chat (`src/features/apps/hosted.tsx`, `src/features/chat/connect-card.tsx`;
state in `src/state/hosted-apps.ts`, `hosted-apps-consent.ts`, `hosted-apps-chat.ts`).
`test/contract/hosted-apps.contract.ts` checks what can be checked without making a Nous account, and
`connect-cards.contract.ts` what an agent asks about servers of its own.

These are Hermes's built-in hosted connectors: Nous Research runs each app's sign-in and calls the app for the
agent (Composio behind it), so the app's data passes through their servers. An app Hermes's own catalog has
(§1) keeps connecting directly, and shows once; Jira and Confluence count as Atlassian. Gmail, Calendar and
Drive will appear here by themselves when Nous carries them.

| Step | Hermes |
|---|---|
| Catalog | RPC `connectors.catalog {profile:'default'}` → `{connectors:[{slug, name, description, …}]}`. With no Nous identity it's Nous's public catalog; offline, `5034 CATALOG_UNAVAILABLE` |
| Connected accounts | `connectors.accounts {profile:'default'}` → `{accounts:[{connection_id, connector, status, label, …}]}` (empty, without asking Nous, when there's no identity) |
| Asked yet? | `profiles.list` → the main agent's `ui_meta['murmur-nous'] = {since}`; or `free_tier.status {profile:'default'}` → `has_guest` (an identity made before Murmur asked) |
| Agree (once per Hermes) | `profiles.configure {name:'default', ui_meta:{'murmur-nous':{since}}}`, which must answer `applied.ui_meta: true`; then every agent's `agent.disabled_toolsets` loses `connections` |
| Connect | `connectors.connect {profile:'default', owner:{type:'account'}, connectors:[slug]}` → `{op_id, seq, deadline_at, settled, targets:[{name, state, connect_url, connection_id}]}`. The link opens in the tab opened in the tap |
| Follow it | `connection.update` events (owner `account`, without the link), `connectors.operation.status {owner, op_id}` for the whole snapshot, `connectors.operation.wake` when the person comes back. States: `initiated` → `connected`, `failed`, `expired`; Hermes gives up after 300 s |
| Cancel | `connection.respond {owner, op_id, result:{settled_by:'continue'}}`, then `connectors.accounts.remove` of the half-made account |
| Sign in again | `connectors.connect {…, reconnect:true, connection_id}` |
| Disconnect | `connectors.accounts.remove {profile:'default', connection_id}` (`CONNECTION_NOT_FOUND` counts as done) |
| An agent asks in a chat | `connection.request` / `connection.update` with owner `{type:'session'}` → the card; `connectors.connect {owner:{type:'session', session_id}, connectors:[name]}` for a fresh link, `connection.respond {owner, op_id, result:{targets:[{name, status, env}], settled_by}}` for a yes (`approved`), Not now (`skipped`) and Done (`continue`); `session.resume` → `pending_connection` |
| In chat steps | `manage_connections` ("Asking to connect Slack", and "Connected Slack" only once its result says so; "Checking your apps"); a Nous app's own tools arrive as `tool_call` with `args.calls[].name = connectors__<slug>__<ACTION>` ("Using Slack", with its mark) |

**The first connect makes an account at Nous** (a guest identity for this Hermes, made without a sign-in), so
Murmur asks first: the path (the app → Nous Research → the agent), one sentence, "How Nous handles your data"
(`portal.nousresearch.com/privacy`), **Continue** and **Not now**. Not now calls nothing. The answer is kept on the
main agent, so every browser and device sees it, and it's asked once per Hermes.

**What makes one.** `connectors.connect`, `connectors.tools`, `connectors.accounts.rename`,
`connectors.accounts.remove`, `connectors.policy.set`, and every action of the agent's `manage_connections` tool
(its `status` included). Never `connectors.list`, `connectors.catalog`, `connectors.accounts`,
`connectors.operation.*`, `connection.respond` or `free_tier.status`. So until the person agrees, every agent has
the `connections` toolset switched off: the app does it (`src/state/toolsets.ts`, on load, for new agents and
imports), and so does Murmur's server for the built-in Hermes's agents when it comes up (`server/discovery.ts`),
so an agent reached over Telegram or a routine first can't make one either.

**Caveats**
- **Per Hermes, not per agent.** The identity lives in the main agent's `auth.json` (and `<root>/shared/nous_auth.json`),
  and agents Murmur makes share it (`share_auth`), so every call names `profile: 'default'`. A connected app
  serves every agent, and Disconnect removes it for all of them and at Nous. Hermes has no per-agent or
  per-app switch, so a Nous app's row has a chevron, not a toggle.
- **Agreeing turns `connections` back on for every agent**, because Hermes only lets an agent reach Nous's apps
  (through `tool_search` and `tool_call`) while `manage_connections` is among its tools. A Hermes that already has
  an identity counts as agreed for the toolset; the question still shows on the first connect from Murmur.
- **In a desktop-source chat Hermes holds the turn up to 600 s for an answer** to what an agent asks: the card
  above the composer answers it. A message sent meanwhile waits behind it, so sending one settles it (`continue`).
- **A server of the agent's own** (`kind: 'mcp'`) comes on the same card: `action` is `install` (with `update: true`
  for one it has by that name), `enable`, `disable`, `remove` or `authorize`; 1.0.0 has only `enable` and
  `authorize`. Hermes runs, reaches and saves nothing before `approved`. `launch` is what that's a yes to: the whole
  command or address, each secret in it as `***`, and the names of what it sets. `required_env` is the keys to send
  as `env`. An address has to be https, or on Hermes's own computer. That one takes a sign-in (`auth: 'oauth'`) is
  only in the agent's call, where a Hermes whose dashboard keeps the chats shows it as `[REDACTED]`.
- **Hermes's own sign-in to a server comes back to the computer it's on**, unless the server is saved with an
  `oauth.redirect_uri`. From 1.1.2 `connection.sign_in {owner, op_id, name}` makes a new link on the card's
  operation, which goes by that. How Murmur gets by is in [`workarounds.md`](workarounds.md).
- **Unverified without a Nous account** (making one is off limits in tests): the real sign-in, what an account's
  `label` holds, and Nous's finished page, which may try to open `hermes-desktop://` because Hermes marks these
  requests as from a desktop app (Murmur closes the tab as soon as Hermes sees the account).
- **A sign-in left half-way** (the tab or Murmur closed) isn't cleaned up: Nous lets it expire, and it lists as
  "Sign in again".
- Murmur never loads Nous's `logo_url` at runtime; the icons ship with Murmur (`features/apps/icons/`, `features/apps/marks.ts`).

## 9. What agents find on the Umbrel

**Other Umbrels.** Settings › Umbrel › Connect another Umbrel adds one at an address you give (a Tailscale IP,
`name.local`, a URL), as a server of its own named for it (`umbrel_office`, at `http://<address>/mcp`). Hermes
connects from where it runs, so the address must be one Hermes can reach (inside a container `.local` names
usually don't resolve). The key is checked under a trial name first (an unreachable address and a refused key say
different things), then added to every agent; agents made later get every Umbrel the main agent has. Cards
treat `umbrel_*` servers as Umbrels, photos come through the same route (it reads each server's own address),
and links go to that Umbrel's address instead of the one serving Murmur.

Agents reach umbrelOS through its MCP server (connected as `umbrel` by `src/state/umbrel-mcp.ts`). What its
tools turn up is shown, not described: `src/features/umbrel/finds.ts` reads the results and
`src/features/umbrel/cards.tsx` draws them, under the step in the chat and on a call's stage.
`test/contract/umbrel.contract.ts` pins how Hermes hands them over.

| Tool (umbrelOS 2.0, plus its newer Search and Photos tools) | Shown as |
|---|---|
| `search` | A Photos card: the agent's query as its title, umbrelOS's filters (place, date) under it, the photos as a mosaic, and the files that matched with the words that matched (a page, or a moment in a recording) |
| `list_photos` | The same mosaic |
| `get_photo` | The photo it looked at leads the mosaic (or makes its own card) |
| `list_directory` | A folder of files |
| `list_apps`, `search_app_store` | The apps, with their icons from the App Store gallery |
| `install_app` and the other app operations, `get_app_status`, `get_app_details` | One card per app that follows it: installing with progress, then ready with Open |
| `get_system_resources`, `get_system_info` | Storage, memory and processor rings |

**How Hermes reports them**
- **MCP tools are deferred.** The model calls them through tool search (`tool_call` with
  `{calls: [{name: "mcp__umbrel__search", arguments}]}`); `tool.start`/`tool.complete` name the real tool, with
  its own arguments.
- **The result** is `{"result": "<the tool's text>"}`, where umbrelOS's text is its JSON. A picture a tool hands
  back (`get_photo`, a machine's screenshot) is cached under `/opt/data/cache/images/` and named on a `MEDIA:` line
  after the JSON.
- **A picture handed to the model to look at** (`get_photo` with `image: true`, on a model that sees) makes the
  result several parts. Live it's `{_multimodal: true, content: [{text}, {text: "The image(s) from this call are
  attached…"}, {image_url}], text_summary}`; stored, each text part is its own untrusted block, then
  `[screenshot]`. The tool's own text is the first part (`unwrap`). Before Murmur read this, a photo the agent
  "opened" on a call never showed.
- **Stored for history** (`/api/sessions/{id}/messages`), a server the agent asks about first has its results
  wrapped as `<untrusted_tool_result source="…">…\n\n{"result": …}</untrusted_tool_result>`.
- **A turn's cards settle** (`gather`): the newest search, each app once (an install that started before your
  OK finishes in the run after it), and each card under the run of steps that last changed it (`placeFinds`).
- **On a call, cards come first** (`pendingIn`): `tool.start` already has the arguments, so a search's card
  appears, titled with its query and shimmering, the moment it starts; a photo it opens shows from its ID before
  Hermes has it; an install's card starts at 0%. Another look keeps what's on screen while it looks, and a search
  that finds nothing says so ("Nothing in your photos or files") only when there's nothing else to show. The chat
  shows neither.

**Pictures.** `search` and `list_photos` give Photos IDs, not pictures. Murmur's server fetches each one with
`GET /murmur/umbrel/photo?agent=&server=&id=` (`server/umbrel.ts`): it reads the agent's own server address
(`GET /api/mcp/servers`) and key (`POST /api/env/reveal`, `MCP_UMBREL_API_KEY`), calls umbrelOS's `get_photo`
(512 px on the short side, what Photos shows in its grid) four at a time, and keeps 400 in memory. It names
itself in `_meta["io.modelcontextprotocol/clientInfo"]`, so umbrelOS's list of agents shows Murmur. umbrelOS's
server is stateless (SDK 2.0 `legacy: 'stateless'`): a bare `tools/call` works, answered in one server-sent event.

**On a call** Murmur adds a line to `voice_context` saying the call has a screen: Umbrel results show on it by
themselves, and anything else worth seeing (`MEDIA:`, `::preview` charts, tables, maps, pages) appears while it
speaks. Hermes's own live-voice note otherwise asks for plain spoken sentences only.

**Links.** On an Umbrel, cards open umbrelOS at the same address: Photos (`/photos?q=`), a file's folder in Files
(`/files/Home/…`; umbrelOS opens a single file only from inside Files) and the App Store (`/app-store/<id>`).

## 10. Matrix

**Where:** Matrix's page in Messaging, on the agent page (`src/features/matrix/`, state in
`src/state/matrix.ts`). Murmur's server does the Matrix side (`server/matrix.ts`, `/murmur/matrix/*`). Checked
against Hermes 0.23.5 (whose image, like the one Murmur ships, bakes in
`mautrix[encryption]`), Synapse and Element Web, not on an Umbrel.

The agent signs in to a Matrix account of its own, on any server, and only its owner can message it, end to end
encrypted. Three things Hermes doesn't do by itself, which is why Murmur's server sees setup through:

1. **Encryption is off unless asked for.** Element's direct chats are encrypted, so Hermes couldn't read them.
   Murmur sets `MATRIX_E2EE_MODE=required` (`PUT /api/env`).
2. **Matrix apps hide devices nobody vouched for.** Element warns about them, and from April 2026 leaves them out
   of encrypted messages by default. Hermes vouches for its own device (cross-signing) only if it has the
   account's recovery key (`MATRIX_RECOVERY_KEY`) or, for an account with no keys yet, if
   `MATRIX_RECOVERY_KEY_OUTPUT_FILE` names a file that doesn't exist, where it writes the new key once. Murmur
   names `<agent home>/matrix/recovery-key-<device>`, reads it back (`GET /api/fs/read-text`) into
   `MATRIX_RECOVERY_KEY`, and drops the file setting. That key stays when Matrix is turned off, so the same account
   can be set up again without asking; an account a Matrix app set up asks the owner for its key, checked against
   the account's secret storage before anything is saved.
3. **No home chat means jargon.** Without `MATRIX_HOME_ROOM`, Hermes's first answer tells the owner to type a
   command to set one. Murmur opens the chat itself and sets it, so routines can report there too.

| Step | Where |
|---|---|
| Find the server | `https://<domain>/.well-known/matrix/client`, then the domain itself; otherwise the sheet asks |
| Sign in once | `POST /_matrix/client/v3/login` (password, never kept); a device for the agent, signed out again if it isn't saved within 20 minutes |
| Keys already? | `POST /keys/query` → `master_keys`; a recovery key is checked against `m.secret_storage.key.*` (the spec's MAC of 32 zero bytes) |
| The owner exists? | `GET /profile/<owner>` (a `404` goes back to the form; anything else carries on) |
| The chat | `POST /createRoom {preset: trusted_private_chat, is_direct, m.room.encryption}`, no invite yet |
| Save to Hermes | `PUT /api/env` (`MATRIX_E2EE_MODE`, `MATRIX_HOME_ROOM`, the output file), then `PUT /api/messaging/platforms/matrix {env: {HOMESERVER, ACCESS_TOKEN, USER_ID, DEVICE_ID, ALLOWED_USERS: owner}, enabled: true}`; a restart only if `hot_served` is false |
| Wait for it | `POST /api/messaging/platforms/matrix/test` until `connected`, then `/keys/query` until the device carries the account's self-signing signature |
| Invite the owner | `PUT /rooms/<id>/state/m.room.member/<owner> {membership: invite, is_direct: true}` (plain `/invite` if a server refuses), plus `m.direct` |
| Who it is | RPC `profiles.configure {ui_meta: {'murmur-matrix': {userId, owner, room}}}` (Hermes's REST profile list leaves ui_meta out; the socket's has it) |
| Joined? | `GET /rooms/<id>/state/m.room.member/<owner>` with the agent's sign-in, held in memory until they join |
| Disconnect | `POST /api/env/reveal` for the server and sign-in, `PUT …/platforms/matrix {enabled: false, clear_env}` (all but the recovery key), `DELETE /api/env` for the rest, then the agent leaves its chat and signs out |

The owner is invited only once Hermes is listening and vouched for, so their first message is encrypted to a device
that can read it. Signing in again (after a password change) goes back to the same chat when the agent is still in
it. Anything that fails partway is undone: Hermes forgets the account and the new device signs out.

**Caveats**
- Hermes only joins rooms it's invited to by an allowed user, so the owner's address must be in
  `MATRIX_ALLOWED_USERS`; approving strangers (§3) doesn't apply to Matrix.
- Servers that only sign in through their own website (no `m.login.password`) can't be used yet; the sheet says so.
  matrix.org, which moved to Matrix Authentication Service in 2025, still offers password sign-in.
- The sign-up link goes to matrix.org's own page (`account.matrix.org/register`), not a Matrix app's, so the account
  starts with no keys for the agent to take over.
- Murmur and Hermes both need to reach the Matrix server: Murmur checks it from where Murmur runs, Hermes uses the
  same address from where Hermes runs.

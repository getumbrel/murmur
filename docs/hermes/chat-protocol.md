# Hermes chat protocol (`/api/ws` JSON-RPC): integration spec for Murmur

Written against **Hermes Agent v0.21.5** (`ghcr.io/getumbrel/hermes-agent-umbrel:v2026.9.24`, dashboard on
`:18789`), with later findings marked by version. Murmur now needs Hermes 1.0, and the contract tests
(`test/contract/`) say how that one behaves: where they and this file differ, the tests are right.

This is how a Hermes whose dashboard runs the chats speaks. Most now leave them with the messaging gateway,
whose own words `shared/chat-wire.ts` translates into these, so the rest of Murmur reads as this file does.

Verification legend:
- **[live]**: observed on a running instance on 2026‑10‑13, with provider `openai-codex` and models
  `gpt-6.1-sol`, `gpt-6-luna`, `gpt-6-sol` and `gpt-5.6-sol`.
- **[source]**: read from the tagged source only and not exercised live.

Every JSON frame quoted below is a real one. Some are trimmed with `…`.

---

## 0. Mental model

- `/api/ws` is a **JSON‑RPC 2.0 peer‑to‑peer** channel. Each WebSocket text message is one JSON object.
- Message kinds:
  1. **Client → server request**: `{"jsonrpc":"2.0","id":<string|number>,"method":"…","params":{…}}`. You get
     exactly one response, `{"jsonrpc":"2.0","id":…,"result":{…}}` or `{"jsonrpc":"2.0","id":…,"error":{"code":…,"message":…,"data"?:…}}`.
  2. **Server → client notifications (events)**: always `{"jsonrpc":"2.0","method":"event","params":{"type":"<event>","session_id":"<runtime sid or \"\">","payload":{…},"seq":<int>}}`.
     These have no `id` and need no reply.
  3. **Server → client requests**: approval, clarify, sudo, secret and others. They look like
     `{"jsonrpc":"2.0","id":"srq-<12hex>","method":"approval","params":{"session_id":…,…}}`. **You must reply**
     with `{"jsonrpc":"2.0","id":"srq-…","result":{…}}` or with an `error`.
- **Two session ids.** Do not confuse them:
  - `session_id` is the **runtime id**: 8 hex characters, e.g. `"057c7e14"`. It names a live, in‑memory session
    in this process. Every session‑scoped RPC and every event's `params.session_id` uses it.
  - `stored_session_id` (also called `session_key`) is the **database id**, e.g. `"20261013_121632_c3e926"`.
    `session.list`, `session.resume`, `session.delete`, REST `/api/sessions/*` and the `session.title`
    *event payload* use it.
  - A runtime id is ephemeral. The server reaps it about 20 s after the last socket leaves (see [§1.7](#17-disconnect-orphan-reaping)).
    To reopen the same chat, call `session.resume(stored_id)`, which returns a runtime id, possibly a new one.
- One gateway process serves **all profiles**. You pick the profile per session with the `profile` param.
  There is no per‑profile socket (see [§7](#7-multiple-concurrent-sessions-on-one-socket)).

---

## 1. Connecting

### 1.1 URL and auth  [live]

This is how the Hermes Agent app on umbrelOS let clients in up to Hermes 1.0.0. From 1.0.1 no page carries the
token, and Murmur signs in with a password or a key instead (`server/hermes.ts`, `umbrel/README.md`).

```
ws(s)://<dashboard-host>/api/ws?token=<SESSION_TOKEN>
```

- The token is the dashboard session token embedded in the SPA HTML as `window.__HERMES_SESSION_TOKEN__="…"`
  (`curl -s localhost:18789/ | grep -oE '__HERMES_SESSION_TOKEN__="[^"]+' | cut -d'"' -f2`). REST uses the same
  value in the `X-Hermes-Session-Token` header. **The WebSocket accepts the token only as the `?token=` query
  parameter.** The header alone is rejected.
- The token is generated per dashboard process, so it **changes when the container restarts**. The proxy must
  re‑scrape it, for example after a WS `HTTP 403` or a REST `401`, and retry.
- No subprotocol is needed. **Do not send `Sec-WebSocket-Protocol: hermes-gateway-v1`** in this mode: the
  server accepts the upgrade without echoing a protocol, and clients that require the echo (the `ws` lib,
  browsers) then fail with "Server sent no subprotocol".
- Rejected upgrades are refused **before** the WebSocket is accepted, so the client sees a plain
  **HTTP 403**, not a 4401 or 4403 close code.

Upgrade gate matrix, as observed:

| Attempt | Result |
|---|---|
| no credential | HTTP 403 |
| `?token=nope` | HTTP 403 |
| `?token=<good>` | OPEN, first frame `gateway.ready` |
| `X-Hermes-Session-Token: <good>` header, no query | HTTP 403 |
| good token + `Host: localhost:5173` | OPEN |
| good token + `Origin: http://localhost:5173` | OPEN |
| good token + `Host`/`Origin: evil.example.com` | OPEN |
| good token + subprotocol `hermes-gateway-v1` | server accepts, but the client errors ("Server sent no subprotocol") |
| `?ticket=bogus` | HTTP 403 (tickets only apply in gated mode) |

**Why Host and Origin are not checked here.** On this deployment the dashboard runs as
`hermes dashboard --host 0.0.0.0` with `HERMES_UMBREL_APP_PROXY_AUTH=1`. That combination puts it in "insecure"
(non‑gated) mode, so:
- any Host or Origin is accepted, because a `0.0.0.0` bind skips the Host and Origin checks;
- any peer IP is accepted;
- auth is only the legacy `?token=`.

**[source] Other deployments behave differently.** `hermes_cli/web_server_chat.py::_ws_host_origin_reason`
and `_ws_auth_reason` apply:
- **Loopback bind (the default `hermes dashboard`).** `Host` must be a loopback name. `Origin`, when present
  and `http(s)`, must also point at loopback. The peer IP must be loopback.
- **Gated mode** (a non‑loopback bind without the Umbrel flag). `?token=` is refused. You need a single‑use,
  30‑second `?ticket=` minted by the dashboard's OAuth login, or the subprotocol pair
  `hermes-gateway-v1, hermes-gateway-ticket.<ticket>`.

**Proxy recommendation.** Proxy `/hermes/api/ws` to `ws://hermes:18789/api/ws?token=<token>`, appending the
token server‑side. Optionally rewrite `Host`/`Origin` to the upstream host so the same proxy also works
against a loopback‑bound Hermes. Never expose the token to the browser.

### 1.2 First frame: `gateway.ready`  [live]

The server sends this immediately after accept. You may send requests before it arrives.

```json
{"jsonrpc":"2.0","method":"event","params":{"type":"gateway.ready","payload":{
  "skin":{"name":"default","colors":{…},"light_colors":{…},"dark_colors":{},"branding":{"agent_name":"Hermes Agent",…},…},
  "change_events":true,"heartbeat":true,"replay_epoch":"1d7f3018ca674cf68378c70c7629c863"}}}
```

- `heartbeat: true` means the server answers `gateway.ping`.
- `replay_epoch` identifies the server process. If it changes between connections, the backend restarted:
  drop all `seq` watermarks (see [§1.6](#16-reconnect-and-replay)).
- `change_events: true` means the server broadcasts `sessions.changed` and `platforms.changed`, among others.

### 1.3 Capability handshake: send `client.capabilities` first  [live]

```json
-> {"jsonrpc":"2.0","id":"c-1","method":"client.capabilities","params":{"server_requests":true}}
<- {"jsonrpc":"2.0","id":"c-1","result":{"server_requests":["approval","clarify","display.install.sudo","preview.act","preview.read","secret","sudo","terminal.read","tour","vault.code","vault.save_login","vault.unlock_prompt","window.read"]}}
```

**This is mandatory.** A socket that never advertises `server_requests:true` is treated as a legacy client:
every approval is **withdrawn immediately** and the command is blocked:

```json
"result":{"output":"","exit_code":-1,"error":"BLOCKED: Command approval was withdrawn before the user answered (the attached client cannot answer approval requests (update the Hermes app)). …","status":"blocked","user_summary":"The approval prompt was withdrawn or never reached you — the command did not run."}
```

Send `client.capabilities` again on every new socket. The advertisement is per transport.

The official client also calls `gateway.capabilities`, which returned `{"per_session_exclusive_submit":true}`.

### 1.4 Heartbeat  [live]

- Client → server: `{"jsonrpc":"2.0","id":"heartbeat-1","method":"gateway.ping","params":{}}`, answered with
  `{"jsonrpc":"2.0","result":{"ok":true},"id":"heartbeat-1"}`. The server answers this on the read loop, so it
  never queues behind a slow RPC.
- The server does **not** ping the client.
- The official client (`apps/shared/src/json-rpc-channel.ts`) pings **every 15 s** and drops the socket if
  **45 s** pass with no inbound frame of any kind. Streamed deltas count as liveness. Do the same: it keeps
  proxy idle timeouts from firing.
- Server side [source]: a socket send that blocks for 30 s causes the server to close with code 1011. TCP
  keepalive is enabled.

### 1.5 RPC timing  [live + source]

- Most RPCs answer within milliseconds.
- `session.create` returns in about 30 ms. The agent is built *after* the reply, and the first
  `session.info` event arrives when the build finishes, about 2 s later.
- `prompt.submit` returns `{"status":"streaming"}` immediately. Everything after that arrives as events.
- Long handlers run on a pool. Their responses can arrive **out of order** relative to other responses, so
  always correlate by `id`.
- The official client's default request timeout is 120 s.
- `session.usage` can take about 1 s: it fetches account limits.

### 1.6 Reconnect and replay  [live]

Every session‑scoped event carries `seq`, a per‑runtime‑session monotonic integer starting at 1. Session‑less
broadcasts (`session_id: ""`) carry no `seq`. The server keeps a replay ring per session with these limits
(`tui_gateway/event_replay.py`):
- the last **512** events per session;
- at most **4 MiB** per session;
- at most **64** sessions;
- at most **64 MiB** for the whole process.

Reconnect procedure:
1. Open a new socket, wait for `gateway.ready`, then send `client.capabilities`.
2. If `replay_epoch` changed, the backend restarted. Clear the watermarks and refetch state through
   `session.resume` or REST history.
3. For each session you had open, call
   `session.events.since {"session_id":"<runtime sid>","last_seen":<last seq you processed>}`.
   - It returns `{"events":[<event params objects>…],"latest_seq":8,"truncated":false,"count":1,"epoch":"1d7f…","open_requests":[]}`.
   - If `truncated:true`, the gap was evicted: refetch history.
   - Dispatch only events whose `seq` is greater than your watermark, so nothing is applied twice.
   - `open_requests` lists server→client requests that are still unanswered (see step 5).
4. **Re‑attach**, or you will not get live events. A new socket receives **no live events** for an existing
   session until it calls `session.resume` (or `session.activate`). Observed: 0 live frames in 5 s on the new
   socket while the turn was still running. `session.resume {"session_id":"<stored_id>"}` re‑binds the
   session's emits to your socket. For a live session it returns the **same runtime id**, plus:

```json
{"session_id":"0a86d8e1","session_key":"20261013_122118_282901","resumed":"20261013_122118_282901","running":true,
 "status":"working","turn_started_at":…,"inflight":{"assistant":"","streaming":true,"user":"Use the terminal tool to run `sleep 6; …"},
 "message_count":…,"messages":[…],"messages_omitted":…,"info":{…SessionLiveInfo…},"open_requests":[…]?,"pending_approval":{…}?}
```

5. Re‑deliver `open_requests` to your request handler and mark them `replayed`. Answer with the same `id`.
   Verified live: an approval opened on socket 1 was answered from socket 2
   after `session.resume`, and the command ran.

`session.events.since(sid, 0)` after a finished turn returned all 176 events of that session, with types
`session.info`, `message.start`, `thinking.delta`, `status.update`, `session.title`, `tool.start`,
`session.usage`, `tool.complete`, `message.delta`, `reasoning.available` and `message.complete`.

Recommended order on reconnect: `events.since` first (it fills the gap), then `session.resume` (it re‑attaches).
The official client parks live frames for a session while its replay is in flight and seq‑gates them
afterwards (`json-rpc-gateway.ts`).

Live events start before the answer to `session.resume` is here. With a gateway, Murmur also asks two more things
before it takes that answer (`shared/chat-wire.ts`), and in those two round trips a reply can end, with `running:true`
still in the answer, or the next one begin. So what comes meanwhile is kept, from the first turn that starts or ends,
and heard after the answer (`heardEarly` in `src/state/chats.ts`).

### 1.7 Disconnect and orphan reaping  [live]

- When a socket closes, its sessions are **detached**, not killed. A running turn **keeps running**: events go
  to the replay ring, and a turn is interrupted only if it has been idle for 600 s.
- If no socket re‑attaches within **20 s** (`ws_orphan_reap_grace_s`), an idle session is reaped and every
  socket receives:
  `{"type":"session.reclaimed","session_id":"","payload":{"session_id":"febb0330","stored_session_id":"20261013_121946_50289e","reason":"ws_orphan_reap"}}`.
  The stored row stays, so `session.resume(stored_id)` brings it back.
- `session.create {close_on_disconnect:true}` reaps the session immediately on disconnect instead.

---

## 2. Sessions

### 2.1 `session.create`  [live]

Params (`SessionCreateParams`). All are optional.

| param | type | notes |
|---|---|---|
| `profile` | string | Profile name, e.g. `"murmur-test-a"`. Omit it for the default (launch) profile. It is stored on the session; every build and turn rebinds that profile's `HERMES_HOME` (config, auth, DB). |
| `title` | string | Applied when the DB row is created on the first prompt. Auto‑titling does **not** overwrite it [live]. |
| `model` | string | Per‑session model override. |
| `provider` | string | Per‑session provider. If the pair is incoherent you get error `-32602` (below). |
| `reasoning_effort` | string | `none` \| `minimal` \| `low` \| `medium` \| `high` \| `xhigh` \| `max` \| `ultra`. Session‑scoped. |
| `fast` | bool | Omit to inherit. `true` pins `service_tier=priority`, `false` pins normal. |
| `source` | string | Stored as the row's `source`. The default is `"tui"`. `"murmur"` works and still appears in `session.list` [live]. |
| `cwd` | string | Workspace directory. It persists only if it exists. The default is the profile home (`/opt/data`). |
| `messages` | array | Seed transcript `[{role, content}]`. If present, the row is persisted immediately. |
| `parent_session_id` | string | For branches. |
| `close_on_disconnect` | bool | Default `false`. |
| `hidden` | bool | Hides the session from the default `session.list`. |
| `cols` | int | Terminal width for server rendering. Irrelevant for a web UI. |

```json
-> {"jsonrpc":"2.0","id":"c-2","method":"session.create","params":{"model":"gpt-6-luna","provider":"openai-codex","reasoning_effort":"low","title":"murmur model test"}}
<- {"jsonrpc":"2.0","id":"c-2","result":{"session_id":"78776f79","stored_session_id":"20261013_122615_133b4c","message_count":0,"messages":[],
    "info":{"model":"gpt-6-luna","provider":"openai-codex","tools":{},"skills":{},"cwd":"/opt/data","branch":"","project":null,"lazy":true,"desktop_contract":8,"profile_name":"default"}}}
```

An incoherent model and provider pair:

```json
<- {"jsonrpc":"2.0","id":"c-2","error":{"code":-32602,"message":"Model `claude-opus-4.6` is not served by provider `openai-codex` (ChatGPT or Codex Subscription). Closest …","data":{"model":"claude-opus-4.6","provider":"openai-codex","suggestions":["gpt-6-sol","gpt-6-sol-900k","gpt-6-luna","gpt-6-luna-900k","gpt-5.6-sol"]}}}
```

**No DB row exists until the first `prompt.submit`.** Drafts that are never used therefore leave no "Untitled"
rows behind. Until then, `session.list` does not show the session and `session.resume(stored_id)` cannot find it.

The full `info` (`SessionLiveInfo`) arrives later as a `session.info` event, after the agent build and again
after each turn, model switch and similar change. Fields:
- model and reasoning: `model`, `provider`, `reasoning_effort`, `reasoning_effort_wire`, `service_tier`, `fast`;
- approvals: `yolo`, `approval_mode` (`manual` \| `smart` \| `off`);
- capabilities: `tools` (toolset → names), `skills` (category → names), `mcp_servers`;
- workspace: `cwd`, `branch`, `project`;
- session state: `running`, `turn_started_at`, `title`, `stored_session_id`, `usage`, `profile_name`;
- build info: `version` (`"0.21.5"`), `release_date` (`"2026.9.24"`), `system_prompt`;
- `credential_warning`, present when the profile has no usable provider.

**`session.info` can be about 20 KB**, because it lists tools and skills. Keep only what the UI needs.

To list the available models, call `model.options {}`:

```json
{"providers":[{"slug":"openai-codex","name":"ChatGPT or Codex Subscription","is_current":true,"models":["gpt-6.1-sol","gpt-6-astra",…],
  "capabilities":{"gpt-6.1-sol":{"fast":true,"reasoning":true},…},"authenticated":true,…},{"slug":"moa",…}],"model":"gpt-6.1-sol","provider":"openai-codex"}
```

Pass `profile` to get that profile's options [source].

### 2.2 `session.resume`  [live]

Params: `session_id` (**the stored id**, or an exact title), `profile` (**required for a non‑default profile's
session**), and these optional flags:
- `lazy`: defer the agent build;
- `defer_history`: defer loading history;
- `omit_messages`: do not include the transcript in the reply. Use this if you load history over REST;
- `eager_build`: build the agent immediately;
- `close_on_disconnect`.

Result (`LiveSessionSnapshot`): `session_id` (runtime), `session_key`, `resumed`, `message_count`, `messages`
(TranscriptMessage[], see [§2.6](#26-history-for-rendering)), `info`, `running`, `status`
(`idle|starting|waiting|working|streaming|resuming`), `inflight`, `queued`, `pending_approval`,
`open_requests`, `todo_state` and others.

- If the session is live, you get the same runtime id. The socket is attached in addition to any existing
  ones, so events fan out to every attached socket [live].
- If it is not live, a new runtime id is minted and the stored model, provider, reasoning effort and fast flag
  are restored. Observed: a session switched to `gpt-6-sol` + fast came back as `gpt-6-sol`, `fast:true`.
- `session.activate {session_id:<runtime id>}` attaches to a session that is already live without the
  stored‑id lookup [source].

### 2.3 `session.list`  [live]

```json
-> {"method":"session.list","params":{"profile":"murmur-test-a","limit":5}}
<- {"result":{"sessions":[{"id":"20261013_122721_01b712","title":"Count from 1 to 15 in words, comma separated…","preview":"Count from 1 to 15 in words, comma separated. Nothing else.","started_at":1791894441.21,"message_count":4,"source":"tui"},…]}}
```

- Sessions are ordered most recent first. `limit` defaults to 200.
- **Filtering is per profile.** Each call reads that profile's `state.db`, so a single call cannot merge all
  profiles: call it once per profile. Omitting `profile` gives the default profile.
- `{"title":"<exact title>"}` does an exact‑title lookup and adds `resolved_id` (the compression tip).
- `include_hidden:true` includes hidden sessions.
- `session.most_recent {profile}` returns `{session_id,title,started_at,source}`.
- REST alternative [source]: `GET /api/sessions?limit=20&offset=0&order=recent&profile=<p>` supports paging,
  plus `GET /api/sessions/search`.

### 2.4 `session.title`, `session.delete`, `session.close`, `session.active_list`  [live]

- **Read the title:** `session.title {session_id:<runtime>}` returns `{"title":"…","session_key":"20261013_…"}`.
- **Set the title:** `session.title {session_id:<runtime>, title:"Murmur renamed chat"}` returns
  `{"pending":false,"title":"Murmur renamed chat"}`. `pending:true` means no row exists yet; the title is
  applied on the first turn.
- **Delete:** `session.delete {session_id:<STORED id>, profile}` returns `{"deleted":"20261013_122721_01b712"}`.
  - While the session is live: `{"code":4023,"message":"cannot delete an active session"}`. Call
    `session.close` first.
  - Without the right `profile`: `{"code":4007,"message":"session not found"}`.
- **Close:** `session.close {session_id:<runtime>}` returns `{"closed":true}`. It tears down the live session;
  the stored row stays resumable.
- **Active list:** `session.active_list {current_session_id?}` returns the **live sessions in the whole process**:
  `[{id, session_key, title, preview, status, model, message_count, started_at, last_active, current}]`.
  - It is **not filtered by profile**. Passing `profile` still returned sessions from other profiles [live].
  - The items carry no profile field, so track profiles client‑side.
- **Usage:** `session.usage {session_id}` returns the `Usage` object plus `account_lines`:

```json
{"model":"gpt-6.1-sol","input":13242,"output":54,"reasoning":0,"prompt":33594,"completion":54,"total":33648,"calls":2,"context_used":16830,"context_max":500000,"context_percent":3,"context_source":"provider_usage","context_estimated":false,"compressions":0,"cache_hit_pct":61,"avg_latency_s":4.2,"avg_tps":6.4,"active_subagents":0,
 "account_lines":["📈 Account limits","Provider: openai-codex (Pro)","Weekly: 98% remaining (2% used) • resets in 6d 16h (2026-10-20 05:01 UTC)","You have 3 resets banked - use /usage reset to activate"]}
```

### 2.5 Global broadcasts you will see  [live]

These events have `session_id:""` and no `seq`:
- `sessions.changed {}`: refetch the session list. Debounce it; it fires several times per turn.
- `platforms.changed {}`.
- `session.reclaimed {session_id, stored_session_id, reason}`.
- `skin.changed`.
- `cron.changed`.

**They reach every socket, including events about other clients' sessions**, so filter them.

### 2.6 History for rendering

There are two sources.

**A. `session.history {session_id:<runtime>}`, or `messages` in `session.resume`.** This is the display
projection (`TranscriptMessage[]`) [live]:

```json
{"count":4,"messages":[
 {"role":"user","text":"Use your terminal tool to run `echo hello-from-murmur && date -u +%Y` and then tell me …","timestamp":1791893792.945,"row_id":1},
 {"role":"tool","name":"terminal","context":"echo hello-from-murmur + 1 command","tool_call_id":"call_LNgegFwOINK21IiDaUTwqZBJ","timestamp":1791893800.68,"args":{"command":"echo hello-from-murmur && date -u +%Y"}},
 {"role":"assistant","text":"It printed `hello-from-murmur` followed by `2026` on the next line.","timestamp":1791893804.29,"row_id":4,
  "codex_message_items":[{"type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"…"}],"id":"msg_…","phase":"final_answer"}]}]}
```

- Assistant rows that only issued tool calls (empty text) are dropped. Tool rows carry `name`, `context` (an
  80‑character preview), `args` and `tool_call_id`.
- **Tool output is omitted.** The exceptions are `write_file`, `patch` and `skill_manage`, which keep
  `content`.
- Assistant rows may carry reasoning sidecars: `reasoning`, `reasoning_content`, `reasoning_details`,
  `codex_reasoning_items` (**can be many KB of `encrypted_content`**; ignore it) and `codex_message_items`.
  Observed on `gpt-5.6-sol`: `"reasoning":"**Calculating XOR result using counts**"`.
- **Reasoning is here even when the agent doesn't show it** [live]. Hermes only stops streaming it (§4.2).
  Murmur leaves it out where a chat is drawn (`src/state/thinking.ts`).
- `display_kind` marks special rows:
  - `steer`: a user correction made mid‑turn;
  - `failed_turn`: the assistant row added after an interrupted or failed turn, e.g. "This turn did not
    complete. Some actions may already have run; …";
  - `process_complete`: a synthetic user row when a background process finishes;
  - `skill_invocation`;
  - `hidden`: such rows are never sent here. REST (B) has them.
- `count` counts DB rows, so it can exceed `messages.length`.

**B. REST `GET /api/sessions/{stored_id}/messages?profile=<p>[&limit=&offset=&order=latest|oldest]`** gives
the raw DB rows, paged, with the latest 500 by default [live]. Each row carries the full tool data:
- the assistant row has `tool_calls:[{id,call_id,type:"function",function:{name,arguments:"<json string>"}}]`
  and `finish_reason:"tool_calls"`;
- the tool row has `role:"tool"`, `tool_call_id`, `tool_name` and `content:"{\"output\": \"hello-from-murmur\\n2026\", \"exit_code\": 0, \"error\": null}"`;
- other columns: `reasoning`, `codex_message_items` (a **JSON string** here, but a decoded list over RPC),
  `display_kind` and `api_content`, which is the model‑facing text with the injected Umbrel runtime context, and with
  what Murmur added to your message ([§3.1](#31-promptsubmit--live)).

**Hidden rows** come too, words and all, and what they mean depends on why Hermes hid them [live, 1.1.1]:

| Why | Hidden rows | What showed live |
|---|---|---|
| A plugin goes over each reply first (`transform_llm_output` with `hold_stream`) | Assistant rows with words beside their calls. The tool rows aren't hidden, nor is the reply, saved as the plugin left it | What it thinks (if the agent shows that) and the steps, then the reply. Never the words beside a step |
| A wake may leave the agent with nothing to say (since 1.0.7, in chats the gateway keeps) | Every assistant row of the turn, marked `display_metadata.pending_silence_turn` while it runs. They're unhidden at its end, unless the agent answered `[SILENT]` or nothing (`settled_silence_turn`) | The same, with no reply if it had nothing to say |
| The turn is about a warning of Hermes's own, such as one helper failing ahead of the rest, and `display.suppress_warning_notifications` is on | Every row, tool rows too, marked `display_metadata.notification_category:"diagnostic"` | No step and no word, only the turn's start and end |
| It was sent with `display_kind:"hidden"` ([§3.1](#31-promptsubmit--live)) | The user row | Its reply |

So a chat read back keeps the steps of the first two, and what was thought before them, without the words,
and nothing of the third (`rowsToItems` in `src/state/chats.ts`).

**Notes to the model** in the middle of a reply come as user rows too, and some with no mark at all [live, 1.0.0
to 1.1.3]: the agent's task list, once Hermes has summarized the chat (where the dashboard keeps the chat, also on
the end of a message of yours), and that it's out of steps. Murmur knows them by their words (`shared/wake.ts`).

**A routine's run** opens with a user row that Hermes wrote [live]: what it tells the agent ("You are running as a
scheduled cron job…"), then what the routine asks. Since 1.1.3 both sources show only what it asks, as if you'd just said
it, and have that in `display_metadata.job_prompt` too. So Murmur goes by either (`isRunBrief` in `shared/routines.ts`).

What's sent into a run isn't answered there, in chats the gateway keeps, so Murmur carries the run on in a chat of its
own first (`copyChat` in `src/state/chats.ts`). `message.complete` and a row each say so [live]: a `failed_turn` with
`error_surface.code:"cron_session_read_only"` or, since 1.1.3, which answers it in a new chat, an `internal_notification`
with that chat's `continued_session_id`.

**What helpers came back with** is a user row (`async_delegation_complete`), with a line over each one's words [live]:
`--- ✓ TASK 1/2: <goal>  (status=completed, api_calls=3, 39.5s) ---`. Since 1.1.3 the words are in a frame,
`<subagent_result>` to `</subagent_result>`, under a line telling the agent they're a report and no orders. And where the
line could say `TRUNCATED`, it can also say `INCOMPLETE` or `SCHEMA INVALID` (`src/features/chat/wake.ts`).

**Once Hermes has summarized the chat**, it saves the messages it keeps again, under new ids but the same
`message_uid`, and sets the rows before them aside (`active:0`, `compacted:1`). `include_compacted=true` gives
each message once, at its newest id (before 1.1, an older copy can come too) [live, 1.0.0 to 1.1.3]. So:

- Undoing or asking again at an id from before is refused: `data.field` is `target_message_id` (the dashboard
  says code 4018), and `data.detail` opens with `compacted:` if only the summary still has that message. Murmur
  looks for where your message is now, and tries that (`placeNow` in `src/state/chats.ts`).
- Before 1.1.3, Undo takes back no row that's set aside, so a reply Hermes summarized the chat in the middle of leaves
  its first steps (`shared/undone.ts`).
- The summary can be saved into the agent's last reply, with `role:"user"` so it stands where your message was, and
  that reply again after it. `finish_reason` says it's the agent's (`roleOf` in `shared/wake.ts`), and
  `absorbed_message_uids` has your message's `message_uid`.

**A reply that says nothing** is a marker (`[SILENT]`, `NO_REPLY` and a few more, in `gateway/response_filters.py`),
as the whole reply or alone on its last line. The row always keeps it as written, and what Hermes makes of it
otherwise depends on who was waiting [live, 1.0.0 and 1.1.1]:

| Who was waiting | In chats the gateway keeps | In chats the dashboard keeps |
|---|---|---|
| You, on a message of yours | It streams, then `message.complete` has a warning in its place, in Hermes's language: "⚠️ The model returned only a silence marker for a message that needed a reply. Try again or rephrase." After an answer, `message.complete` has the answer alone | It streams, and completes, as written |
| You, in a group | The same, on the agent's own copy of the room. The room's log has the marker | As the gateway does, which runs the groups there too |
| Nobody, on a wake (a task that finished, another agent) | The turn is hidden, as in the table before. Until 1.0.7 it wasn't | It streams, and completes, as written |

A few of the markers are also answers ("Did Sam write back?" "No reply."), and get the same warning. So Murmur goes
by what was written, and leaves out only the ones nobody writes as words (`shared/silence.ts`), the same in a chat,
on Home, on a call and in a notification (`test/contract/silence.contract.ts`). Hermes's search finds the marker as
it finds words, and rates it high for being so short, so a search looks in the chat for something that was said.
Routines have a looser rule of Hermes's own (`isQuiet`), as nobody waits on a run.

**Recommendation:** render from REST (B) to get full tool results and paging. Use RPC history only for a quick
first paint.

**User rows with attachments store the expanded text** [live], from both sources:

```
"One word: what colour?\n\n[Image attached at: /opt/data/images/upload_20261013_122855_1.png]\n[screenshot]\nUmbrel Runtime Context:\n…"
"@file:attachments/notes.txt\n\nIn one line each: …\n\n--- Attached Context ---\n\n📄 @file:attachments/notes.txt (8 tokens)\n```\nThe secret word is MANGO-42.\n…"
```

Plain prompts are stored clean. To display the user text:
- cut at the first `\n--- Attached Context ---`, as Desktop's `ATTACHED_CONTEXT_MARKER_RE` does;
- cut at the first `\n\n[Image attached at:`;
- turn `@file:<path>` refs into chips.

---

## 3. A turn

### 3.1 `prompt.submit`  [live]

```json
-> {"jsonrpc":"2.0","id":"c-3","method":"prompt.submit","params":{"session_id":"057c7e14","text":"Use your terminal tool to run `echo hello-from-murmur && date -u +%Y` …"}}
<- {"jsonrpc":"2.0","id":"c-3","result":{"status":"streaming","user_row_id":1}}
```

Params:
- `session_id`, `text`, and `profile`, which is harmless and recommended for non‑default profiles.
- `queued:true`: for a drain from a client‑side queue, see [§4](#4-interrupt-steer-queueing-and-per-session-model-or-effort).
- `display_kind:"hidden"`: a model‑only turn.
- `api_text`: what the agent reads in place of `text`, which is then only what you typed. For a gateway that keeps the
  chats alone; a dashboard refuses it. [live, 1.0.0 to 1.1.3]
  - Hermes goes by `text` where it matters what you said, such as whether you asked for
    [a routine](#51-approval--live). So Murmur's notes to the agent go in `api_text`: `toSend` in `shared/projects.ts`,
    and `words` in `shared/chat-wire.ts`. What an agent starts a chat with isn't yours at all, so that goes as one.
  - The row has your words in `content` and all of it in `api_content`. `asItWent` in `shared/routines.ts` puts them
    together again.
  - It's sent instead of what Hermes made of `text`, so what it wrote of a picture for a model that can't see is lost.
    A message with a picture goes as one ([`workarounds.md`](workarounds.md)).
- `title_preview`.
- Edit and regenerate: `truncate_before_row_id` + `confirm_truncate:true`. Hermes forgets everything from that row
  on, whichever device it was said on, so Murmur first makes sure it has all of it (`upToDate` in
  `src/state/chats.ts`). The same goes for undoing.

Result `status`:
- `streaming`: the turn started.
- `queued` / `redirected` / `steered`: the session was busy (see [§4](#4-interrupt-steer-queueing-and-per-session-model-or-effort)).

`user_row_id` is the DB row id of your message. It is absent when the message was queued, steered or redirected.

### 3.2 Event sequence, one turn with a tool call  [live, `gpt-6.1-sol`]

Time in ms since connect. `…` marks trimmed payloads. Session‑less broadcasts are interleaved.

```
  202 <- result {"status":"streaming","user_row_id":1}
  397 <- event sessions.changed  session_id:""  {}
 2537 <- event session.info      seq:1  {model,provider,reasoning_effort:"medium",approval_mode:"smart",tools:{…},…}   (agent build done)
 2542 <- event message.start     seq:2  (no payload)
 2789 <- event session.title     seq:3  {"session_id":"20261013_121632_c3e926","title":"Use your terminal tool to run `echo…"}
 2831 <- event thinking.delta    seq:4  {"text":"(¬_¬) mulling..."}
 3783 <- event status.update     seq:5  {"kind":"warn","text":"⚠ Auxiliary title generation failed: Unsupported value: 'none' …"}
 7651 <- event thinking.delta    seq:6  {"text":""}
 7651 <- event tool.start        seq:7  {"tool_id":"call_LNgegFwOINK21IiDaUTwqZBJ","name":"terminal","context":"echo hello-from-murmur + 1 command","args":{"command":"echo hello-from-murmur && date -u +%Y"}}
 7933 <- event tool.complete     seq:8  {"tool_id":"call_LNge…","name":"terminal","args":{…},"duration_s":0.283,"result":{"output":"hello-from-murmur\n2026","exit_code":0,"error":null}}
 7970 <- event thinking.delta    seq:9  {"text":"ಠ_ಠ pondering..."}
 8586 <- event session.usage     seq:10 {"usage":{"model":"gpt-6.1-sol","input":13052,"output":30,…,"context_used":16764,"context_max":500000,"context_percent":3,…}}
10705 <- event thinking.delta    seq:11 {"text":""}
10706 <- event message.delta     seq:12 {"text":"\n\nIt"}
10706 <- event message.delta     seq:13 {"text":" printed"}
 …       message.delta ×20 total, seq 12‥31
11536 <- event thinking.delta    seq:32 {"text":""}
11536 <- event reasoning.available seq:33 {"text":"It printed `hello-from-murmur` followed by `2026` on the next line."}
11550 <- event message.complete  seq:34 {"text":"It printed `hello-from-murmur` followed by `2026` on the next line.",
                                        "usage":{…"calls":2…},"status":"complete",
                                        "persisted_turn":{"row_ids":[1,2,3,4],"complete":true,"user_row_id":1,"final_assistant_row_id":4}}
11766 <- event sessions.changed  session_id:""
11802 <- event session.info      seq:35 {…post-turn refresh…}
```

Multiple tool calls repeat the `thinking.delta` → `tool.start` → `tool.complete` → `session.usage` cycle, one
cycle per model call.

### 3.3 Event payloads  (contract: `tui_gateway/contracts/events.py`)

| event | payload | notes |
|---|---|---|
| `message.start` | `{turn_id, user_text?, user_submission_id?}` | A turn (or a queued turn) began. Since 1.1 it says what it answers ([§4.1](#41-while-a-turn-is-running--live)). [live, 1.0.0 to 1.1.3] |
| `message.delta` | `{text, rendered?}` | Append `text`. The first delta of a segment often starts with `"\n\n"`. The server coalesces deltas into batches every 33 ms, so you may get several frames in the same tick. [live] |
| `message.complete` | `{text, usage, status:"complete"\|"error"\|"interrupted", reasoning?, persisted_turn?, error?, recoverable?, error_surface?, warning?, partial?, billing?}` | **Authoritative final text, trimmed.** Replace the streamed buffer with it. In 2 of 2 checks it equalled the concatenated deltas, trimmed. [live] |
| `message.interim` | `{text, already_streamed}` | Interim commentary sealed as its own segment, next to tool calls. [source; not observed] |
| `thinking.delta` | `{text}` | **Not model reasoning.** It is the agent's spinner or status line ("(¬_¬) mulling...", "ಠ_ಠ pondering..."). `""` clears it. Show it as a transient "working" indicator only; never put it in the transcript. [live] |
| `reasoning.delta` | `{text, verbose?}` | Streamed reasoning or summary. Seen on `gpt-5.6-sol` (`"**Calculating XOR result using counts**"`). **Never seen on `gpt-6.1-sol`**. [live] |
| `reasoning.available` | `{text, verbose?}` | A completed reasoning block for non‑streaming providers. **Quirk:** on openai‑codex it consistently carried a copy of the **final answer text**, emitted right before `message.complete`. Do not render it as reasoning when it equals `message.complete.text`. [live] |
| `tool.generating` | `{name}` | The model is writing tool arguments. Gated by the tool‑progress setting. [source; not observed] |
| `tool.start` | `{tool_id, name, context?, args?, args_text?, preview?, labels?}` | `tool_id` is the stable id; it equals `tool_call_id` in history. [live] |
| `tool.complete` | `{tool_id, name, args?, duration_s?, result, summary?, result_text?, inline_diff?, todos?, revision?, labels?}` | `result` is parsed JSON when possible. Blocked commands produce `result:{exit_code:-1,error:"BLOCKED: …",status:"blocked",user_summary:"…"}`. Approved ones produce `result.approval:"Command required approval (delete in root path) and was approved by the user."`. [live] |
| `tool.output_risk` | `{tool_id,name,risk,findings[],redacted}` | [source] |
| `todo.updated` | `{todos[], revision}` | [source] |
| `status.update` | `{kind, text}` | Kinds include `status`, `warn`, `lifecycle`, `compacting`, `goal`, `loop` and `process`. Show it as a toast or status line. [live] |
| `session.usage` | `{usage: Usage}` | A mid‑turn tick after each model call. [live] |
| `session.title` | `{session_id:<STORED id>, title}` | Note that `payload.session_id` is the **stored** id, while `params.session_id` is the runtime id. It fires early, right after `message.start`, with a truncated first‑prompt title, and may fire again (see the gotchas). [live] |
| `session.info` | `SessionLiveInfo` | See [§2.1](#21-sessioncreate). [live] |
| `error` | `{message}` | A session‑level failure, e.g. the agent failed to initialise. It is followed by `message.complete{status:"error"}`. [live] |
| `notification.show` / `notification.clear` | `{text,level,kind,ttl_ms,key,id}` / `{key}` | Credits and notices. [source] |
| `request.cancel` | `{id, method, reason}` | Withdraws a server→client request. Tear down its card. [live] |
| `agent.terminal.output` | | Background process output. Seen after an interrupt. [live, payload not inspected] |
| `subagent.*`, `moa.*`, `background.complete`, `btw.complete` | | [source] |

**Error turn** [live, a session on provider `openrouter` with no key]:

```json
{"type":"error","session_id":"9ecd8723","payload":{"message":"Hermes could not start the assistant for this session. Details: No LLM provider configured. …"},"seq":1}
{"type":"message.complete","session_id":"9ecd8723","payload":{"text":"The request failed. Your message was not answered.\nDetails: No LLM provider configured. …\nSend /retry, or switch with /model.","usage":{},"status":"error","error":"No LLM provider configured. …","recoverable":true,"error_surface":{"layer":"runtime","code":"agent_init_failed","retryable":true}},"seq":2}
```

`prompt.submit` still returned `{"status":"streaming"}`. The failure arrives only as events.

A reply turned away at a limit carries when it lifts, if the service said: `error_surface.resets_at` (epoch seconds, from Retry-After and the like), or `error_surface.usage_limit.resets_at_ms` on a plan's own window. The saved `failed_turn` row keeps the same `error_surface` in its `display_metadata`. Murmur reads both (`limitLiftsAt`); the "Limit resets at HH:mm" line Hermes adds to the text is in the server's timezone, so Murmur never shows it. Before that, Hermes holds the turn and retries by itself: it waits the service's Retry-After, capped at 600 s, up to three tries (`agent/turn_recovery.py`), so a limit an hour away takes about 20 minutes to fail. While it waits it sends one `thinking.delta` a try, e.g. `⏳ rate limited — resets in ~1h 4m, retrying in 600s (attempt 1/3)`, and nothing structured; Murmur reads the wait from that line (`limitWait`) and shows it as a step. [live, 0.23.1]

**RPC error codes seen:**

| code | meaning |
|---|---|
| `4001` | session not found (unknown runtime id) |
| `4002` | invalid value, e.g. `unknown reasoning value: turbo` |
| `4007` | stored session not found (wrong profile) |
| `4009` | session busy (only for truncating submits) |
| `4023` | cannot delete an active session |
| `5028` | pdf.attach failed (`pdftoppm not installed`) |
| `-32602` | bad params / model and provider conflict |
| `-32601` | unknown method |
| `5035` | backend retiring, reconnect [source] |

### 3.4 Live extras Murmur draws  [source + live; reducers in `src/features/chat/live.ts`]

| event / call | Murmur | notes |
|---|---|---|
| `todo.updated` `{todos[], revision}` | **Plan** card in the turn (`chat/plan.tsx`): ring, "1 of 4", folds to "Plan · All 4 done" when the turn ends. | One card per turn, ticked off in place; an older `revision` never undoes a newer one, an empty list removes it. After a reload it comes back from the stored `todo_list` result, and `session.resume`'s `todo_state` while a turn is running. `todo` is the tool’s name in older chats. |
| `subagent.start` / `progress` / `tool` / `thinking` / `complete` | **Helper** cards (`chat/helpers.tsx`) with a live status line; stop calls `subagent.interrupt {subagent_id}`. | Keyed by `subagent_id`. A finished helper ignores stragglers; any still running when the turn ends are settled. **Not stored**: a reloaded chat shows the plain "Asked a helper" step. |
| `message.react {row_id \| newest_role, emoji, author}` → `{row_id, reactions}` | **Tapbacks** (`chat/reactions.tsx`): ❤️ 👍 👎 😂 ‼️ ❓, one per author, the same again takes it back. | A message not saved yet is named by `newest_role`, so it's only offered on the newest one. Saved reactions come back in each history row's `display_metadata.reactions`. |
| `message.reaction {row_id, role, reactions}` | The agent's reaction, on the corner of your bubble. | Needs the agent's `display.message_reactions: true`. |
| `reaction {kind}` | Hearts float from the header buddy, which hops (`chat-screen/hearts.tsx`). | Hermes's affection detector ("thanks", "<3", "good bot"). |
| `notification.show` / `notification.clear` | A sonner toast at Hermes's level (`chat/notices.ts`). | Every chat in the tab hears it, so each key shows once a minute; a changed text under the same key replaces it; `kind: sticky` stays until cleared. |
| `preview.open {url}` | The page (as a link card) or file (as itself) under the step that opened it. | Hermes Desktop's preview pane; Murmur has none. |

Murmur's chats are desktop‑surface sessions, so Hermes gives them its `desktop_ui` tools. `src/state/toolsets.ts` sets every agent's `display.in_app_tips` and `display.in_app_tours` to `false` (and `message_reactions` to `true` unless the agent was set not to react), so those tools aren't offered. Theme, terminal, window and tour requests are answered "not supported" at once. **Gap:** `focus_pane` and closing a terminal tab can't be switched off, and report success when nothing happened. Group chats don't draw any of the above yet.

---

## 4. Interrupt, steer, queueing, and per‑session model or effort

### 4.1 While a turn is running  [live]

| Call while busy | Result | Effect |
|---|---|---|
| `session.steer {session_id, text}` | `{"status":"queued","text":"…"}` | Injected into the next tool result; does not stop the turn. Shows in history as a `display_kind:"steer"` user row. |
| `prompt.submit {session_id, text}` (no flag) | `{"status":"redirected"}` | Default `display.busy_input_mode = interrupt`: the text **redirects the live turn** (folded in as a correction). It is not a new turn. |
| `prompt.submit {session_id, text, queued:true}` | `{"status":"queued"}` | Server FIFO. It **runs automatically after the current turn**: a new `message.start` … `message.complete(SECOND-OK)` followed. |
| `session.interrupt {session_id}` | `{"status":"interrupted"}` | The turn ends with `message.complete {"text":"","status":"interrupted","persisted_turn":{…,"complete":false}}`, and history gets a `failed_turn` assistant row. |

What `session.interrupt` does to a prompt queued with `queued:true` depends on who keeps the chat [live, 1.1.1]:
- **The dashboard** drops it. It **stays saved** all the same, never answered, between the message the stopped
  reply answered and that reply. (A background‑process follow‑up still triggers a new turn.)
- **The gateway** goes on to answer it, or with `hold_queue:true` on the interrupt keeps it waiting until
  `prompt.resume_queue {session_id, profile}` or your next message.

A Stop that was cut off with the connection goes again once the chat is back on, if its reply is still going (`stop` in
`src/state/chats.ts`). Hermes takes a second one for the same reply without complaint.

Murmur gives the words back on a Stop, so it keeps its own "send next" queue client‑side (Ask next, `sendNext` in
`src/state/chats.ts`): each item goes with `prompt.submit {queued:true}` only after `message.complete`.

`session.active_list[].preview` shows the queued text while it waits.

**Several messages can wait for the same reply to end**, from two devices, say. Hermes then answers them as one and
saves them as one, with a blank line between. (1.0's gateway gives each a turn of its own.) How it says so depends on
who keeps the chat [live, 1.0.0 to 1.1.3]:

| | The dashboard | The gateway |
|---|---|---|
| The answer to `prompt.submit` | `{"status":"streaming","user_row_id":243}` if its turn starts, `{"status":"queued"}` if it waits | `{"status":"queued","submission_id":"…","admission_id":"…"}` either way |
| What waits | Only in the rows: one row for all of it, among the steps of the reply under way, with `display_metadata._queued_prompt:true` | In `session.info`, sent again at every change, and in the answer to `session.resume`: `pending:[{input_id,status:"queued",steering,text}]`. `input_id` is the message's `submission_id` |
| What a turn answers | `message.start {user_text}`, since 1.1, with the words of them all | Everything with `status:"started"` in the `session.info` right after `message.start` |
| The saved row | No sign of how many it holds | `display_metadata.submission_ids`, or `submission_id` for one |

News for the agent (a finished command, a helper back) that waited along is in the same message, and then each part has
a label over it: `[User message]` or `[Internal notification, not user input]`. The pictures of them all are under the
last one, where the gateway says whose they are: `[Attached to this message: image 2]`.

The dashboard's row for what waits takes some care (`inTurn` in `src/state/chats.ts`):

- As its turn starts, another row is saved for it, and only then does this one go. A read in between has both.
- Sent at the same moment as what it waits for, it can be saved just ahead of that.
- A Stop empties the queue, but the row stays, never answered.

What's added to a reply under way (`session.steer`) from two devices at once is one `steer` row, a line each. Nothing
tells the other devices of it: they have it once they read the chat again.

So a device that only counts what it hears goes wrong when another writes at the same moment: the turn that starts may
not be for the message sent from there. Murmur goes by the above (`taking` and `hearQueue` in `src/state/chats.ts`), and
where a turn isn't only its own, reads the chat as it starts and once it's over. It closes what it tells the agent under
your words (`END` in `shared/routines.ts`), as another message can come right after it.

### 4.2 Model, reasoning effort and fast mode per session  [live]

| Action | Request | Response |
|---|---|---|
| Set effort | `config.set {session_id, key:"reasoning", value:"high"}` | `{"key":"reasoning","value":"high"}` |
| Switch model | `config.set {session_id, key:"model", value:"gpt-6-sol"}` | `{"key":"model","value":"gpt-6-sol","warning":"","confirm_required":false,"confirm_message":"","scope":"session"}` |
| Fast mode | `config.set {session_id, key:"fast", value:"fast"\|"normal"}` | `{"key":"fast","value":"fast"}`; `session.info` then shows `fast:true, service_tier:"priority"` |
| Read effort | `config.get {key:"reasoning", session_id}` | `{"value":"high","display":"show"}` |

Details:
- `value` for `reasoning` is one of `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`. With a
  `session_id` and no `scope`, the change is **session‑scoped**.
- **`scope:"global"` writes the profile's `config.yaml`. Avoid it.**
- **`value` words `show`/`hide`/`full`/`clamp` do not set effort.** They change the reasoning *display* config,
  and **write config.yaml** for the profile.
- `display` in the answer to `config.get` says whether the agent shows its reasoning:
  `display.platforms.cli.show_reasoning`, which `/reasoning hide` in a chat writes, else
  `display.show_reasoning`, else `show`. Nothing is sent when it changes, and a chat made before the change
  streams as it did. A dashboard that keeps the chats knows only the second, and streams every agent's
  reasoning by the main agent's [live].
- A model switch is session‑scoped. To name a provider, use `"<model> --provider <slug>"`, the `/model`
  syntax [source]. If `confirm_required:true`, re‑send with `confirm_expensive_model:true`. A switch made
  while a turn runs is stashed and applies at the next turn (`deferred:true`).
- **Gotcha: before 1.1.3, a dashboard that keeps the chats drops a model or an effort set while it's building the chat's agent**
  (from 50 ms after `session.create` to the first `session.info`, [§1.5](#15-rpc-timing--live--source)), and
  answers as if it took it. Name them in `session.create`, or set them once `process.list {session_id}` answers:
  it waits for the agent, up to 30 s. A chat opened with `lazy:true` has none until it's needed, so there they
  can be set at once [live].
- `config.set model` **without** `session_id` fails with error `4001` by design.
- **Gotcha: a model switch resets reasoning effort to the profile default.** Observed: `high` → `medium`
  after switching `gpt-6-luna` → `gpt-6-sol`. Set the model first, then the effort.

**Persistence.** The session's runtime overrides (model, provider, effort, fast) are written to the stored
row. After `session.close` + `session.resume` the session came back as `gpt-6-sol`, `medium`, `fast:true`.
The profile's `config.yaml` was not touched: verified by its mtime.

**[source] Approval mode.** `config.set {key:"approvals.mode", value:"manual|smart|off"}` writes the
**profile's config**, not the session's. `config.set {key:"yolo", value:"on|off", session_id}` is
session‑scoped auto‑approve.

---

## 5. Server → client requests

Every one of these arrives as `{"jsonrpc":"2.0","id":"srq-<12hex>","method":<m>,"params":{"session_id":<runtime sid>,…}}`.

- Answer with `{"jsonrpc":"2.0","id":"srq-…","result":{…}}`.
- To decline the request type, answer `{"jsonrpc":"2.0","id":"srq-…","error":{"code":-32601,"message":"…"}}`.
  The server treats that as "no answer" and withdraws the request at once, instead of waiting out the timeout.
  It does so for every socket on the chat, whoever else could have answered [source]. Only `4404` ("no window here
  shows this chat") leaves it to the others. So a page stays off a chat it couldn't show the request in.
- If the request times out, or is cancelled by an interrupt, the server sends the event
  `request.cancel {id, method, reason}` with `reason` `timeout` or `interrupted`. Remove the card.
  A late answer is silently dropped.
- **Every client attached to the session gets the request, under the same `id`. The first answer closes it, and
  the others aren't told.** Only an answer through `approval.respond` sends every client a `request.cancel`, with
  `reason` `resolved`. (Where the gateway keeps the chat, it tells them all of any answer: `approval.settled` for an
  approval, `request.cancel` with `resolved` for the rest.) [live]
- Unanswered requests come back in `open_requests` from `session.resume`, `session.activate` and
  `session.events.since`. When there are none, `session.resume` leaves it out and `session.events.since` says `[]`.
- **Nothing says an answer got there.** One that goes down with the connection is lost without a word, and Hermes goes
  on waiting. As the chat is resumed it asks again, under the same `id` and in the same words. So Murmur holds what
  you answered until the reply is over, and gives it again when it's asked again (`told` in `src/state/chats.ts`,
  `approveInGroup` in `src/state/groups.ts`). Only the first answer counts, so one too many does no harm. [live]

### 5.1 `approval`  [live]

```json
<- {"jsonrpc":"2.0","id":"srq-7a9a46c65ad9","method":"approval","params":{"session_id":"febb0330","command":"rm -rf /tmp/murmur-approval-test",
    "pattern_key":"delete in root path","pattern_keys":["delete in root path"],"description":"delete in root path",
    "allow_permanent":true,"allow_session":true,"request_id":"8d0561b34bb246149192a09b20a0790e","choices":["once","session","always","deny"]}}
-> {"jsonrpc":"2.0","id":"srq-7a9a46c65ad9","result":{"choice":"once"}}
```

- `choice` is one of `once`, `session`, `always` or `deny`. Add `"all":true` to resolve every queued approval
  in the session.
- `params.command` is redacted server‑side. Other keys are open, so render `description` and `command`.
- The request arrives *after* `tool.start` for that tool call. `tool.complete` follows once it resolves.

Outcomes, all observed live:

| Answer | `tool.complete.result` |
|---|---|
| `once` | `{"output":"","exit_code":0,"error":null,"approval":"Command required approval (delete in root path) and was approved by the user."}` |
| `deny` | `{"exit_code":-1,"error":"BLOCKED: Command denied by user. …","status":"blocked","user_summary":"You denied this command — it did not run."}` |
| no answer | After `approvals.timeout` (default **300 s**; 25 s in the test profile): event `request.cancel {"id":"srq-0b122c27d989","method":"approval","reason":"timeout"}`, then `tool.complete.result` `{"exit_code":-1,"error":"BLOCKED: Command timed out without user response. …","status":"blocked","user_summary":"No answer within 25 seconds — the command did not run."}` |

The agent then continues the turn and explains the outcome.

**A step in the browser** asks for its whole script, where a command would be [live, 1.1.1]:

```json
"command":"browser_exec <<'PY'\nnew_tab(\"https://www.example.com/\")\nPY","pattern_key":"browser_exec","pattern_keys":["browser_exec"],
"description":"browser_exec script execution. The script runs as Python on this host (never inside the terminal sandbox) …"
```

- The script is all there, with what it types: `shared/browser-approval.ts` reads the sites from it and hides the rest.
  Files of the agent's own that run with it follow, each under `# --- <path> (imported before the code) ---`.
- `session` and `always` are for every later step in the browser, on any site.
- A gateway that keeps the chats doesn't ask in a turn you sent while you still have the chat open, and when it asks
  it sends no keys. A group's request has none on either kind. Hermes 1.0 never asks.

**A change to a guarded file** (SSH's, a shell's startup files, what an agent goes by) asks with the change in it [live, 1.1.2 and 1.1.3]:

```json
"command":"patch (replace) /opt/data/home/.ssh/config\n@@ -3 +3 @@\n-  User sam\n+  User admin","pattern_key":"ssh_config_write","pattern_keys":["ssh_config_write"],
"description":"Write to SSH client config file(s): ~/.ssh/config. The SSH config can carry ProxyCommand / Match exec directives …",
"file_diff":{"path":"/opt/data/home/.ssh/config","partial":false,"diff":"@@ -3 +3 @@\n-  User sam\n+  User admin"}
```

- Before 1.1.2 there's only `"command":"<write to ~/.ssh/config>"`, and no `file_diff`.
- The other two ask with `shell_rc_write` and `protected_instruction_file` (`once` or `deny` only). A gateway that keeps the
  chats sends no keys, and only the start of `description` tells them apart: it's the same in every version.
- `command` begins with what the agent does: `write_file`, `write_file (new file)`, `patch (replace)`,
  `patch (replace all occurrences)`, or `patch`, whose diff is the patch itself. That one can be for several files: their
  paths are joined with `, `, and the patch's own `*** Update File:` lines say which part is whose.
- The change under it is cut to 1,500 characters. `file_diff` holds up to 40,000, and is `partial` past that.
- With nothing to compare (the file can't be read, holds a private key or is very large), there's no `file_diff`: the new
  text follows a line that says why. `(no change)` comes without one too.
- `approval.pending` leaves `file_diff` out. The request itself, `session.resume`'s `prompts` and a group's request have it.
- `shared/write-approval.ts` reads all of it.

**A question that isn't about a command** comes as one all the same, with something else in `command`. Since 1.1.3 a
gateway that keeps the chats sends a `title` with it, and `approval_kind:"spend"` where a yes costs money [source]: a
paid video asks with `"command":"<video_generate> (start a paid video)"` and its price in `description`, and takes `once`
or `deny` alone. For anything in `<` and `>` like that, `shared/approval-text.ts` says the agent needs your OK, and shows
the `description`.

**A routine** the agent wants to keep, since 1.1, and one Hermes offers by itself, since 1.1.2 [live]:

```json
"command":"<cronjob_manage> (schedule \"Morning news\")","optional":true,"timeout_s":300,
"description":"Schedule \"Morning news\" (every weekday at 8am, first run Mon Dec 28 08:00 UTC, runs until you stop it): Sum up the news.; only looks things up, never acts; runs on your main model, …; results go to inbox\nWhy: you just had this done once; Hermes can repeat it for you"
```

- **One you asked for has no card**, if all it does is message you, with nothing but what it can look up: the step's
  result has `saved_without_card`. For that your message has to ask for it by itself. Hermes looks through all of `text`
  for a word that takes it back or leaves it open ("not", "unless", "might"), and then has a model quote where you asked
  (`tools/cronjob_consent.py`, `approval/smart.py`). It only knows how that's asked in English.
- That's why nothing of Murmur's may be in `text` ([§3.1](#31-promptsubmit--live)): its notes have such words, and what
  a routine found can ask for anything. A dashboard that keeps the chats takes only the whole, so there the card comes.
- When it runs is a cron line, `every 30m`, or days and a time as the agent put them. `shared/routine-approval.ts` reads them all.
- An offer (`cron/routine_offer.py`) comes after a reply you asked for that used a tool, once that's saved. Hermes asks the
  chat's model a question of its own, which the chat never shows. Only its `Why:` tells it from one the agent suggests.
- It asks at most three times in a chat, offers once, and never what it has offered before. Never in a group, nor with a
  model at an address on your own network.
- So far it's a test of theirs: only where `experiments.json`, in Hermes's own folder, says `{"routine_offer":"on"}`.
- The turn stays open while the card waits. A yes says so in `status.update` with `kind` `schedule_outcome`, and nothing of
  the card is kept in the chat.
- A card left alone goes with `request.cancel` and `timeout`, like any other, and Hermes lets go of what it was for: with
  your next message the agent reads `[Schedule] Nothing you proposed was saved ("Morning news"): …`. The chat still has
  what the step was given, so that's what Murmur sets it up from after that: `readSuggestion` in
  `shared/routine-approval.ts`, and `setUpSuggested` in `src/state/routines.ts`. It names the tools Hermes would have
  given it, since one made over REST without `enabled_toolsets` gets every tool a routine can have. And it says so to the
  agent beside Hermes's own word on it (`along` in `shared/routines.ts`). Only one that reports here, and asks for nothing
  Murmur couldn't give it the same way, can be: any other is left to the agent.

**How to trigger an approval in testing.** The default profile here uses `approval_mode:"smart"`. In that
mode an auxiliary LLM **auto‑approved** `rm -rf /tmp/x`, and `tool.complete.result.approval` read
`"Command was flagged (delete in root path) and auto-approved by smart approval."`. You need a profile with:

```yaml
approvals:
  mode: manual
  timeout: 25
```

The test profile `murmur-test-a` was set up this way. Then prompt: *"Run exactly this shell command with your
terminal tool, nothing else: rm -rf /tmp/murmur-approval-test"*.

### 5.2 `clarify`  [live]

This version sends the **batch form** even for a single question:

```json
<- {"jsonrpc":"2.0","id":"srq-9e224ebdaa9d","method":"clarify","params":{"session_id":"640814df","questions":[{"qid":"q0","question":"Which colour do you prefer?","choices":["red (Recommended)","blue"],"multi_select":false}]}}
-> {"jsonrpc":"2.0","id":"srq-9e224ebdaa9d","result":{"answers":{"q0":"red (Recommended)"}}}
```

- The tool result normalised the answer to `"user_response":"red"`.
- The single‑question form, with `question`, `choices` and `multi_select` at the top level, is answered with
  `{"answer":"…"}`. An empty string `""` means skip [source].
- For batches you may lock answers early with the RPC `clarify.lock {request_id, question_id, answer}`. A
  response with neither `answer` nor `answers` means cancel‑all [source].
- Free text is allowed: `choices` may be null [source].
- Timeout: `clarify.timeout`, default **3600 s** [source].

### 5.3 `sudo` and `secret`  [source, not triggered live]

| Method | Params | Answer | Notes |
|---|---|---|---|
| `sudo` | `{session_id, command}` (redacted) | `{"value":"<password>"}`, or `{"value":""}` to decline | Timeout 120 s. Render a masked input. |
| `secret` | `{session_id, env_var, prompt, metadata?}` | `{"value":"…"}`, or `""` to skip | Used by skill and setup flows. Masked input. |

`vault.save_login` (`{session_id, origin, site}`, answered with `{"value":"{\"identifier\":…,\"password\":…}"}`)
and `vault.code` (`{session_id, site?, hint?}`, answered with the code) are masked asks too; Murmur's secret card
answers both. Saved logins, cards and addresses are managed with `vault.*` RPCs
([apps-messaging-insights.md](apps-messaging-insights.md) § 6).

The other server requests in the capability list (`vault.unlock_prompt`, `terminal.read`, `preview.*`,
`window.read`, `tour`, `display.install.sudo`) are Desktop‑GUI bridges. Answer them with `-32601`.

---

## 6. Attachments  [live]

You stage attachments on the session **before** `prompt.submit`. Images are consumed by the next submit.

| Method | Request | Response |
|---|---|---|
| Image from bytes | `image.attach_bytes {session_id, content_base64, filename}` (`data` is an alias of `content_base64`; magic bytes decide the type) | `{"attached":true,"path":"/opt/data/images/upload_20261013_122755_1.png","count":1,"remainder":"","text":"[User attached image: upload_20261013_122755_1.png]","bytes":178,"name":"upload_…png","width":64,"height":64,"token_estimate":85}` |
| Remove an image | `image.detach {session_id, path}` | `{"detached":true,"count":1}` |
| Image already on the host | `image.attach {session_id, path}` | [source] |
| File | `file.attach {session_id, name, data_url:"data:text/plain;base64,…"}`, or `{path}` if the file is already on the gateway host | `{"attached":true,"name":"notes.txt","path":"/opt/data/attachments/notes.txt","ref_path":"attachments/notes.txt","ref_text":"@file:attachments/notes.txt","uploaded":true}` |
| PDF | `pdf.attach {session_id, content_base64, filename, first_page?, last_page?}` | **Fails on this image:** `{"code":5028,"message":"pdftoppm not installed (poppler-utils package required)"}` |

Notes:
- `count` from `image.attach_bytes` is the number of images queued.
- **`file.attach` only stages the file.** You must put `ref_text` (`@file:attachments/notes.txt`) into the
  prompt text yourself; the server then inlines the file content. Desktop does the same.
- On success, `pdf.attach` renders the pages to PNGs and queues them as images. Fallback: send the PDF with
  `file.attach` and an `@file:` ref.

Observed: with the image and `@file:` attached, `gpt-6.1-sol` answered "Image colour: red. Secret word:
MANGO-42." The image went natively into the user message. The model also called `vision_analyze`, which
replied `already_in_context:true`.

For history rendering of attachment turns, see [§2.6](#26-history-for-rendering).

---

## 7. Multiple concurrent sessions on one socket  [live]

**This works.** One socket can drive sessions in **different profiles at the same time**:

```
session.create {profile:"murmur-test-a"} -> session_id fd33dee4 (info.profile_name "murmur-test-a")
session.create {profile:"murmur-test-b"} -> session_id 3ebbc46b (info.profile_name "murmur-test-b")
prompt.submit to both concurrently       -> both complete in 12.2 s total, events interleaved:
A:2:message.start A:3:session.title B:2:message.start A:5:status.update B:3:session.title B:5:status.update … B:39:message.complete A:38:message.complete
```

- Route events strictly by `params.session_id`. Each session has its own `seq` space.
- The streamed text equalled the `message.complete` text in both sessions, with no cross‑talk.
- `session.list {profile}` showed each session only in its own profile.
- **Two sockets on one session** (two tabs): after `session.resume(stored_id)` on socket 2, both sockets
  received every event of the next turn. Either socket can submit [live].
- The replay ring keeps the 64 most recent sessions per process. The live‑session cap is enforced by
  `_schedule_session_cap_enforcement`, which trims detached idle sessions [source].

---

## 8. Gotchas (all observed live unless marked)

1. **Send `client.capabilities {server_requests:true}` on every socket.** Without it, approvals are
   auto‑withdrawn and dangerous commands are blocked.
2. **Runtime id vs stored id.** Events and session RPCs use the runtime id. List, resume, delete, REST and the
   `session.title` payload use the stored id. The runtime id dies about 20 s after the last socket leaves:
   always persist the **stored** id in the UI.
3. **A new socket gets no live events for a session until `session.resume` or `session.activate`.**
   `session.events.since` only replays; it does not attach.
4. **`thinking.delta` is a spinner string (kaomoji + verb), not reasoning.** Real reasoning is
   `reasoning.delta`, and `message.complete.reasoning` / history `reasoning`. Codex `gpt-6.1-sol` emitted
   none; `gpt-5.6-sol` emitted a short summary.
5. **`reasoning.available` on openai‑codex duplicates the final answer.** Suppress it when it equals
   `message.complete.text`.
6. **`message.delta` text begins with `"\n\n"`, while `message.complete.text` is trimmed.** Trim the leading
   whitespace, or replace the streamed text with the final text on complete.
7. **The first title is a truncated first prompt** ("Use your terminal tool to run `echo…"). It arrives as
   `session.title` right after `message.start`. A generated title, such as "Identify colour in image" or
   "Count integers divisible exclusively", replaces it **only when the auxiliary title LLM succeeds**. On this
   instance it usually failed, emitting a `status.update` of kind `warn`: "Auxiliary title generation failed:
   Unsupported value: 'none' is not supported with the 'gpt-6.1-sol' model…". That is a Hermes/Codex config
   issue, not a protocol one.
   - Set `title` in `session.create`, or call `session.title` yourself. Consider hiding `warn` statuses that
     start with "Auxiliary".
   - Duplicate titles in one profile get a ` #2` suffix.
   - `session.title` can fire twice in a turn.
8. **The default `smart` approval mode auto‑approves many "dangerous" commands**, so an approval UI may rarely
   fire on the default profile.
9. **History user rows of attachment turns contain injected text**: the `--- Attached Context ---` block,
   `[Image attached at: …]` and the Umbrel Runtime Context. Strip it before display.
10. **`session.history` omits tool output**, except for edit tools. Use REST `/api/sessions/{id}/messages` for
    full tool results. Assistant rows can carry large `codex_reasoning_items` blobs: prefer
    `session.resume {omit_messages:true}` and paged REST history.
11. **`pdf.attach` is unavailable** in this Umbrel image (no poppler).
12. **A model switch resets reasoning effort.** Re‑apply the effort after `config.set model`.
13. **`config.set reasoning show|hide|full|clamp` and `approvals.mode` write the profile's `config.yaml`.**
    Effort words are session‑scoped only when a `session_id` is given and there is no `scope:"global"`.
14. **Busy semantics.** A plain second `prompt.submit` *redirects* the running turn. Use `queued:true` for
    "send after". `session.interrupt` can drop server‑queued prompts (§4.1), so keep the queue client‑side.
15. **Broadcasts are process‑wide.** `sessions.changed`, `session.reclaimed` and `session.active_list` include
    other clients' and other profiles' sessions. Here they included group‑chat sessions from other test
    profiles.
16. **`session.delete` needs the stored id, the right `profile`, and a non‑live session.** Call
    `session.close` first; otherwise you get `4023` or `4007`.
17. **No DB row exists until the first prompt.** `session.resume(stored_id)` on a never‑prompted session
    fails. Keep the runtime id until then.
18. **Rejected upgrades are HTTP 403, not close codes.** The token rotates on container restart, so re‑scrape
    it in the proxy.
19. **Responses can arrive out of order** (pool handlers). Correlate by `id`. Server request ids are strings
    `srq-…`; use string ids of your own that cannot collide, e.g. a `"m-<n>"` prefix.
20. **`session.info` payloads are about 20 KB**, and the event is emitted after every turn and every config
    change.

---

## 9. Minimal client algorithm (pseudo‑code)

```ts
ws = new WebSocket(`${proxyBase}/hermes/api/ws`)          // proxy appends ?token=
on gateway.ready: if epoch changed → clear seq marks; send client.capabilities {server_requests:true};
                  start ping every 15s (gateway.ping), drop socket if 45s silence
                  for each open chat: events.since(runtimeId, lastSeq) → apply seq>lastSeq; session.resume(storedId, profile, omit_messages:true)
                  → map runtime id; deliver open_requests
new chat:  session.create {profile, title?, model?, provider?, reasoning_effort?} → keep {runtimeId, storedId, profile}
send:      prompt.submit {session_id: runtimeId, text}   (busy → client queue, drain on message.complete with queued:true)
events:    route by params.session_id; track seq; message.start → new bubble; message.delta → append;
           tool.start/complete → tool card by tool_id; message.complete → finalize (status complete|error|interrupted);
           thinking.delta → spinner text; reasoning.delta → reasoning panel; session.title → rename (payload.session_id = storedId)
requests:  approval → {choice}; clarify → {answers:{qid:…}}; sudo/secret → {value}; others → error -32601;
           request.cancel → remove card
stop:      session.interrupt {session_id}
history:   GET /hermes/api/sessions/{storedId}/messages?profile=…&order=latest&limit=…
```

---

## What a reply can have drawn in it (checked on 1.0.0, 1.1.1, 1.1.2 and 1.1.3)

A reply can ask for something to be drawn in it: `::name{key="value"}`, wherever a word can start, outside code.
Hermes tells the agent about its own, `::preview{file="…"}` (a page as a live widget), and that plugins can add more,
since a chat of Murmur's is a desktop one. A plugin draws its own in the half of it that runs in Hermes's desktop app
(`transcript.directives`), so nothing else can. Hermes keeps the reply as it was written, live and in history.
[source: `apps/desktop/src/lib/transcript-directives.ts`]

`splitMessage` in `shared/message.ts` reads them for all of Murmur: the thread, Home, notifications, Copy, Find, search
and calls. It draws `::preview` and Murmur's own (`::project`, `::chat`). Any other is a plugin's card:

- **Its words**, where the step that made it gives them. A tool that makes a card hands the agent the line for the
  reply, and some say beside it what's on the card: hermes-rich-ui's `rich_present` returns
  `{ok, card_id, directive: "::richui{id=\"…\"}", summary, warnings}`. Murmur goes by the shape, not the plugin: a line
  that is only a directive, beside a `summary` or a `text` (`cardOf` in `src/features/chat/plugin-card.ts`).
- **"Can’t show this part of the reply."** where nothing says what's on it.
- **A note to the agent** with your next message (`CARD_NOTE` in `shared/routines.ts`): what it can use here in place of
  a card. It goes after each reply that had one, so an agent that keeps to it hears it once.

A plugin whose card is a page already needs none of this: placed with `::preview{file="…"}`, it's drawn in Murmur too.
`test/contract/plugin-cards.contract.ts` checks that the line, the words and the note all come through.

---

## Which project a chat is in (checked on 1.0.8, 1.1.1, 1.1.2 and 1.1.3)

A chat's row has a `project_id` and a `cwd`, and `projects.tree` goes by both. It's in the project it was put in, or in
none if it was taken out of one (`project_id: ""`). A chat that never was either (`null`) is in the innermost project
whose folder it works in. Only a project its agent is in counts: putting it in another is refused.

| | In chats the gateway keeps | In chats the dashboard keeps |
|---|---|---|
| A new chat in a project | `session.create` `{project_id, cwd}` | `session.create` `{cwd, cwd_explicit: true}`. It refuses `project_id`, so the folder is what puts the chat there. Without `cwd_explicit`, an agent with a folder of their own (`terminal.cwd`) works in that instead |
| Moving one | `session.mutate` `operation: "workspace"`, `payload: {cwd}`, then `"sidebar"`, `{project_membership: {state: "assigned", project_id}}` (or `{state: "detached"}`) | The folder first, then `PATCH /api/sessions/{id}` with the same `project_membership`. The folder of a chat that's open somewhere is `session.cwd.set` `{session_id: <runtime>, cwd}`, from any socket, attached to it or not. One that isn't open takes `session.workspace.move` `{session_key, profile, cwd}` |
| In the middle of a reply | Refused (`4009`) | `session.cwd.set` is refused (`4009`). `session.workspace.move` isn't, and ends the terminal the reply is using [source] |
| Asking for the same new chat again | `request_id` gives back the chat it made | `idempotency_key` does, for five minutes and while the chat is open [source]. So `server/side-chats.ts` keeps which it started |

Murmur's own words for these are the gateway's: `forDashboard` in `shared/chat-wire.ts` and `placeChat` in
`src/state/chats.ts` put them as the dashboard takes them.

---

## Copying a chat (checked on 0.23.1)

What each way of copying a chat keeps, for a chat whose second turn ran a tool (`test/contract/chat.contract.ts`, "carrying a chat on in a new one"):

| Call | Cuts at a point | Keeps tool calls and results |
|---|---|---|
| `session.mutate` `operation: "branch"`, `payload.through_message_id` | yes | yes, but it lives on Hermes's session authority: the dashboard's `/api/ws` answers `-32601 unknown method` |
| `session.branch` `{session_id, count}` | yes (`count` user/assistant rows with text) | no: only role, content, reasoning and display fields are copied, and the model is no longer sent the tool's result |
| `session.branch_stored` `{parent_session_id}` | no (whole chat) | no, the same |
| `GET /api/sessions/{id}/export`, then `POST /api/sessions/import` under a new id | yes (the client cuts the rows) | yes: every row as stored |

Murmur's "Continue in a new chat" uses the last (`copyChat` in `src/state/chats.ts`). Notes:

- The import body is `{profile, request_id, expected_revision, sessions:[{id, …, messages}]}`; `expected_revision` is the new id's `runtime_revision` from `mutation-snapshot` (0, `exists:false`). An id that exists is skipped.
- Kept from the session: `model`, `model_config`, `system_prompt`, `cwd`, the git and billing fields, `user_id`, `title`, the flags. `title_source` and `parent_session_id` aren't (the parent comes back detached); `model_config._branched_from` is, and Hermes keeps it through later turns.
- A `title` another chat has fails the whole import with `503 storage_unavailable`. Imported with `title: null`, the chat is named by its first turn, like any unnamed chat. A title set afterwards by `PATCH` reads as the user's and is never replaced; `PATCH {title: ""}` clears it.
- Limits: 5 MB a chat, 10,000 messages.
- Message timestamps are kept, so rows copied are older than the copy's `started_at`.


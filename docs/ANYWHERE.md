# Anywhere

Anywhere lets a person's phone reach their own Murmur from wherever they are, with nothing to set up on a router. At home, Murmur's iPhone app opens Murmur at its address on the home network. Away from home there's no such address, so Murmur's server and the phone each hold a key, and a library that connects two keys carries the phone's requests between them.

- **Nothing to set up.** The first time the iPhone app opens Murmur at home it tells the server "this phone is one to let in", and that turns Anywhere on. From then on the phone finds Murmur wherever it is. Most people never open the page.
- **Encrypted from the phone to Murmur's server.** The two connect directly where their networks allow, and through a relay server where they don't. A relay passes bytes it can't read.
- **Only phones this Murmur knows.** A phone is known by its key, and gets in by being added at home or by a one-time code from Settings.
- **Optional, all the way down.** The server still has no dependencies it needs. The one library Anywhere uses is loaded the first time it's wanted, and where it can't be, Settings has no row for it and nothing else changes.

On screen it's **Anywhere**, a phone is "a phone" or its name, and what's scanned or pasted is "a code". Nobody using Murmur sees the library's name or any of its words.

The code lives in `server/` and `src/`:

| | |
|---|---|
| `server/anywhere.ts` | The feature: the code, who may come in, passing a phone's requests on, what's kept, the API |
| `server/anywhere-iroh.ts` | The library ([iroh](https://www.iroh.computer), `@number0/iroh`), as Anywhere uses it. The only file that touches it |
| `src/state/anywhere.ts` | The web app's calls |
| `src/features/anywhere/` | Settings › Anywhere, the Add a phone sheet, and their words |
| `ios/` | The phone's half (`docs/IOS.md`, "Away from home") |

## How a request travels

```
iPhone app ── a stream ──▶ Anywhere (server/anywhere.ts) ──▶ http://127.0.0.1:<Murmur's port>
              one per request,                                Murmur's own listener,
              encrypted end to end                            as if the phone were at home
```

The server opens one endpoint, with a secret key it makes once and keeps. The phone connects to it by the server's id (the key's public half) and says it speaks `murmur/1`. After that, **each stream carries exactly one HTTP/1.1 exchange**: the request one way and the response the other, byte for byte what the phone would have sent to Murmur's port at home. A WebSocket upgrade keeps its stream open both ways until either side is done. Anywhere passes each stream to Murmur's own listener and back, so everything Murmur does (pages, the API, Hermes, the live connection) works with nothing written twice.

Anywhere reads only the request's head, and changes only this:

| | |
|---|---|
| `X-Forwarded-*`, `Forwarded` | Taken out. They're a proxy's to say (`server/http.ts` reads them for the cross-site check and for `Secure` cookies), and a phone isn't one |
| `Connection`, `Keep-Alive` | `Connection: close`, or `Connection: Upgrade` for an upgrade: a stream is one exchange, so Murmur hangs up when it has answered |

Everything else is the phone's: it already sends `Host: localhost:<port>` and an `Origin` to match, which Murmur's own checks accept as they stand. Murmur's optional password (`MURMUR_PASSWORD`) applies as it does to any request.

Ends and errors carry across:

- Murmur finishing its answer finishes the stream. The phone finishing a WebSocket's side is passed on to Murmur.
- **The phone finishing a plain request is held until Murmur has answered.** A phone is right to finish as soon as it has asked, but Node's HTTP server drops a request whose sender has hung up, so the hang-up is only passed on for an upgrade.
- A stream that breaks drops Murmur's side, and the phone no longer listening does too. Murmur's side breaking, or hanging up without a word, resets the stream.
- Each side waits for the other: Murmur isn't read faster than the phone takes it, nor the phone faster than Murmur.

## Who may come in

The library vouches for who's calling: a connection's id is the caller's public key, and they've shown they hold the secret one.

- **A phone Murmur knows** has every stream passed on.
- **Anyone else gets one stream, for one thing:** `POST /murmur/anywhere/pair` with `{"code": "…", "name": "…"}`. Anywhere answers it itself; it's never passed on, and Murmur's listener doesn't serve it. A code that's good, in time and unused makes that id a known phone and answers `200 {"ok":true,"port":<Murmur's port>}`, and the same connection is a known phone's from its next stream.
- **Anything else is `403` and the connection is closed**: `{"error":"unknown"}` for any other request, `{"error":"code"}` for a pair whose code didn't work. Someone who says nothing is hung up on after ten seconds.
- **Wrong codes are counted.** Five in a minute, from anyone, and for the next minute everyone Murmur doesn't know is hung up on before they're read. One count for everybody is also the count for each id, since no id can fail more often than everyone together. Known phones come and go as usual.
- **Removing a phone hangs up on it at once**, and turning Anywhere off hangs up on everyone.

When it hangs up, the server gives a word for the other side's logs: `refused`, `busy` (the door is shut), `forgotten`, `off`.

### The code

A phone that can't find Murmur by itself (it's away, or has never opened Murmur at home) scans or pastes a code from Settings › Anywhere › Add a phone:

```
murmur://anywhere/<base32>[?r=<relay URL, percent-encoded>]
```

The base32 (RFC 4648's alphabet, lowercase, no padding: 69 letters) is one version byte (`0x01`), the server's id (32 bytes) and a secret (10 random bytes). `r` is where to start looking for the server, when it knows. The phone calls that id and sends the base32 back as `code`; the server takes the whole code too. A code works once, for ten minutes, and making a new one cancels the last. Secrets are compared in constant time, as digests, whatever is wrong with what was sent.

## On by itself

Anywhere never starts just because the server did, and until it's wanted the library isn't loaded at all.

- The first phone added, or the first code asked for, turns it on.
- Once on, it's on across restarts.
- Turned off in Settings, it stays off until it's turned on there: adding a phone or asking for a code then answers `409 {"error":"off"}`. The phones are kept for when it's back.

## Said once

A phone that adds itself at home was let in without anyone being asked, which is what makes it nothing to set up. So somebody is told. Such a phone is kept with `told: false`, and the web app says so once to whoever has Murmur open next, often on that very phone a moment later ("This iPhone can use Murmur away from home now", with the way to Settings, where a phone is removed), then marks it told so no other device repeats it (`src/features/anywhere/notice.ts`). A phone added with a code isn't announced: the person watched it arrive. It matters most for a Murmur with nothing in front of it, where anyone on the home network could add a phone of their own: there the note, and the list in Settings, are how the person who owns the Murmur finds out.

## The API

Same-origin, behind the same checks as the rest of `/murmur/*`. For the web app, and for the iPhone app on the home network.

| | |
|---|---|
| `GET /murmur/anywhere` | `{"available": true, "on": true, "id": "<64 hex>", "relay": "<URL or null>", "port": 3000, "phones": [{"id": "<64 hex>", "name": "Craig’s iPhone", "added": <ms>, "seen": <ms or null>, "here": true}]}`. `id` is there only while it's on. `here` is true while the phone has a connection open; `seen` is when it last came or went. `{"available": false}` where the library can't be loaded |
| `PUT /murmur/anywhere` `{"on": true\|false}` | Turns it on or off. Off closes every connection and keeps the phones. `500 {"error":"failed"}` when it couldn't start |
| `POST /murmur/anywhere/phones` `{"id": "<64 hex>", "name": "…"}` | Makes that phone known, and turns Anywhere on if it has never been turned off. Again for a known phone, it changes the name. The iPhone app calls this by itself |
| `DELETE /murmur/anywhere/phones/<id>` | Forgets a phone and hangs up on it |
| `POST /murmur/anywhere/phones/<id>/told` | It's been said that this phone added itself (below): it isn't said again |
| `POST /murmur/anywhere/code` | `{"code": "murmur://anywhere/…", "expires": <ms>}`. Turns Anywhere on, as adding a phone does. Waits up to four seconds for the server to find its relay, so the code can say where to start |

All but the code answer what `GET` answers. `409 {"error":"unavailable"}` is anything but `GET` where there's no library.

## What's kept

`DATA_DIR/anywhere.json` (mode 0600), written whole and swapped in:

- `key`: the server's secret key. Made the first time Anywhere is turned on, never changed, never logged. Without the file a server is a new one, and every phone has to be added again.
- `on`: `true` once it's on, `false` once it's turned off by hand, missing until either.
- `phones`: each one's id, name, when it was added and when it last came or went.

A code is never written down or logged, and is gone on a restart.

## Relays and finding the server

By default the endpoint uses the library's own setup: its makers' public relay servers, and the lookup that lets a phone find a server by its id alone. `MURMUR_ANYWHERE_RELAYS` (comma-separated URLs) uses relays of your own in their place and keeps the lookup. A relay sees who's talking to whom, and how much, but never what's said.

## Where it isn't

- **The desktop app** keeps its server to its own window (`requireHeader`, `server/app.ts`) and doesn't carry the library, so there Anywhere says `available: false`.
- **A machine the library has no build for** (it ships binaries for Linux, macOS on Apple silicon, and Windows; `@number0/iroh`'s `optionalDependencies` names each) says the same. A library that's installed and won't load leaves one line in the log.
- **Docker**: the library's binary is built per platform, so the `Dockerfile` fetches it in the stage that runs as the target (`npm ci`, by `package-lock.json`'s hashes) and copies only `node_modules/@number0` into the image.

`@number0/iroh` is pinned exactly in `optionalDependencies`. Its byte arrays are plain arrays of numbers, turned to and from Buffers in `anywhere-iroh.ts`, which is also where to look when moving to a new version.

## Develop and test

```sh
npx vitest run server/anywhere.test.ts src/features/anywhere
```

- **The server's tests** run everything on a stand-in for the library (`Library`, `Endpoint`, `Connection` and `Stream` in `anywhere.ts`: a connection with an id that yields streams), against a small HTTP server standing in for Murmur: the code, on and off, the phones, who may come in, the passing on, and the API.
- **Three more use the library itself** where it's installed, and are skipped where it isn't: two endpoints on this machine with no relays, a pair, requests through to the HTTP server, a socket held open, a megabyte each way, and a stranger refused.
- **In the app**, turn it on in Settings › Anywhere. To be a phone without one, use the library from Node: bind an endpoint with a key of its own, connect to the server's id with the ALPN `murmur/1`, open a stream, write `POST /murmur/anywhere/pair` with a code from `POST /murmur/anywhere/code`, then a `GET` on another stream. The real-library tests at the foot of `server/anywhere.test.ts` do exactly this.

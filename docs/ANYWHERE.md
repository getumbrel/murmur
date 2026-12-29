# Anywhere

Anywhere is how Murmur's own app on a phone reaches a person's Murmur: at home, away, wherever they are, with nothing to set up on a router. Murmur's server and the phone each hold a key, and a library that connects two keys carries the phone's requests between them. It's the app's only way to Murmur, so there's no address to type, no network to look over, and nothing that works at home and stops at the door.

- **One code, once.** Settings › Devices › Add a device shows a code. The phone scans it (or opens it, when Murmur is open on that same phone), and from then on it finds Murmur wherever either of them is.
- **Encrypted from the phone to Murmur's server.** The two connect directly where their networks allow (on the same Wi-Fi, straight across it), and through a relay server where they don't. A relay passes bytes it can't read.
- **Only phones this Murmur knows.** A phone is known by its key, and comes to be known only by a one-time code from Settings. Nothing on the network can add itself.
- **Optional, all the way down.** The server needs only a small hashing package. The one library Anywhere uses is loaded the first time it's wanted, and where it can't be, Settings has no row for it and nothing else changes.

On screen it's **Devices** (Settings › Devices): the phones and tablets Murmur's app runs on, each "a device" or its name, and what's scanned or pasted is "a code". "Anywhere" is the name in the code and in this document, for what it does. Nobody using Murmur sees the library's name or any of its words.

The code lives in `server/` and `src/`:

| | |
|---|---|
| `server/anywhere.ts` | The feature: the code, who may come in, passing a phone's requests on, what's kept, the API |
| `server/anywhere-iroh.ts` | The library ([iroh](https://www.iroh.computer), `@number0/iroh`), as Anywhere uses it. The only file that touches it |
| `server/anywhere-fallback.ts` | The public relays as a last resort, while none of Umbrel's can be reached |
| `src/state/anywhere.ts` | The web app's calls |
| `src/features/anywhere/` | Settings › Devices, the Add a device sheet, and their words |
| `ios/`, `android/` | The phone's half (`docs/IOS.md`, "How it reaches Murmur"; `docs/ANDROID.md`) |

## How a request travels

```
The app    ── a stream ──▶ Anywhere (server/anywhere.ts) ──▶ http://127.0.0.1:<Murmur's port>
              one per request,                                Murmur's own listener,
              encrypted end to end                            as a browser on that machine would
```

The server opens one endpoint, with a secret key it makes once and keeps. The phone connects to it by the server's id (the key's public half) and says it speaks `murmur/1`. After that, **each stream carries exactly one HTTP/1.1 exchange**: the request one way and the response the other, byte for byte what a browser on that machine would send to Murmur's port. A WebSocket upgrade keeps its stream open both ways until either side is done. Anywhere passes each stream to Murmur's own listener and back, so everything Murmur does (pages, the API, Hermes, the live connection) works with nothing written twice.

When the app comes back on screen or the phone changes networks, the phone sees to it that it has a connection to the open Murmur, and the first request shares that work. Off screen, it only does so during a call. What becomes of the connection it had depends on the phone:

- **An iPhone** leaves a live one alone, so iroh can move it between networks, and makes a new one if there's none or iroh says it's closed. (iroh follows the network there, and the app lets its connections go soon after it leaves the screen.)
- **On Android** iroh hears nothing of a new network, nor of a phone that slept: it goes on using the way it had for 15 seconds before it tries another, and a sleep stops its clock. So as the app comes back on screen, and on another network, it asks Murmur for an answer over the connection it has (`GET /murmur/session`) and waits two seconds. Coming back on screen with a file on its way up, it waits five, since the file would have to begin again. If none comes, or the phone was offline or off the screen for more than 30 seconds, it lets every connection go and makes a new one on a new endpoint (`Away.preconnect`, `Ways.preconnect`). On the old endpoint a new connection would be sent the old way too. A call keeps the connection it's going over, since it can end with it.

The page asks too: as it comes back into view, it asks Hermes for a sign of life over its live connection, and dials again if none comes within five seconds (`check` in `src/hermes/gateway.ts`). Its heartbeat alone takes up to a minute to notice. A photo or a file that was cut off with its connection goes up again over the next (`untilThere`). So does what you tap as the phone wakes, before anyone knows the connection has gone: an OK, an answer, a Stop. While one is on its way over the live connection, the heartbeat rests: any question would wait behind it, and a slow connection would pass for a dead one. Hermes's own pings wait behind it too, and it hangs up after 40 to 60 seconds. (One that listens only on its own computer doesn't ping.)

After a missed connection the phone spares the rest of a page's requests the same wait for up to 1.5 seconds. A new network, a fresh handshake or an answer from that Murmur ends the wait at once, even if an earlier request is still on its way to failing. The first answer after a page was asked also has the phone look for a newer app to [keep](IOS.md#the-kept-copy).

Anywhere reads only the request's head, and changes only this:

| | |
|---|---|
| `X-Forwarded-*`, `Forwarded` | Taken out. They're a proxy's to say (`server/http.ts` reads them for the cross-site check and for `Secure` cookies), and a phone isn't one |
| `Connection`, `Keep-Alive` | `Connection: close`, or `Connection: Upgrade` for an upgrade: a stream is one exchange, so Murmur hangs up when it has answered |
| The desktop app's header | Taken out if the phone sends one, and the app's own put in (see below) |

Everything else is the phone's: it already sends `Host: localhost:<port>` and an `Origin` to match, which Murmur's own checks accept as they stand. Murmur's optional password (`MURMUR_PASSWORD`) applies as it does to any request.

A head with a lone carriage return or line feed in it (anything but `\r\n` ending a line) is refused and the stream reset, never passed on: Node reads a bare `\n` as a line end, so one could carry a header that Anywhere never saw as one.

**In the desktop app** the server answers only its own window: every request must carry a header whose name and value the app makes up at each launch (`requireHeader`, `server/app.ts`, `desktop/main.ts`), so another program on the same computer gets a `403`. A phone can't know that value and is never told it. Anywhere runs inside the app, in the same process as the server, so it's handed the header with the port (`startAnywhere({ access })`) and puts it on each request it passes on from a phone that has paired, after taking out any copy the phone sent, whatever its case or spacing. A stranger's request is refused before it gets that far, as everywhere. The header is never in an answer, so a phone can't learn it from one; Murmur's server takes it off the request before anything else reads it.

Ends and errors carry across:

- Murmur finishing its answer finishes the stream. The phone finishing a WebSocket's side is passed on to Murmur.
- **The phone finishing a plain request is held until Murmur has answered.** A phone is right to finish as soon as it has asked, but Node's HTTP server drops a request whose sender has hung up, so the hang-up is only passed on for an upgrade.
- A stream that breaks drops Murmur's side, and the phone no longer listening does too. Murmur's side breaking, or hanging up without a word, resets the stream.
- Each side waits for the other: Murmur isn't read faster than the phone takes it, nor the phone faster than Murmur.

## Who may come in

The library vouches for who's calling: a connection's id is the caller's public key, and they've shown they hold the secret one.

- **A phone Murmur knows** has every stream passed on.
- **Anyone else gets one stream, for one thing:** `POST /murmur/anywhere/pair` with `{"code": "…", "name": "…"}`. Anywhere answers it itself; it's never passed on, and Murmur's listener doesn't serve it. A code that's good, in time and unused makes that id a known phone and answers `200 {"ok":true,"port":<Murmur's port>,"address":"<where Murmur is opened in a browser, when it knows>"}`, and the same connection is a known phone's from its next stream.
- **Anything else is `403` and the connection is closed**: `{"error":"unknown"}` for any other request, `{"error":"code"}` for a pair whose code didn't work. Someone who says nothing is hung up on after ten seconds.
- **Wrong codes are counted.** Five in a minute, from anyone, and for the next minute everyone Murmur doesn't know is answered `429 {"error":"busy"}` and hung up on, whatever they sent, so the app can say to wait a minute instead of that the code was wrong. One count for everybody is also the count for each id, since no id can fail more often than everyone together. Known phones come and go as usual.
- **Removing a phone hangs up on it at once**, and turning Anywhere off hangs up on everyone.

When it hangs up, the server gives a word for the other side's logs: `refused`, `busy` (the door is shut), `forgotten`, `off`.

**Anywhere marks every answer it gives itself** with a `murmur-anywhere` header, so an app can tell them from Murmur's own (which never carry it, whatever their status): `paired` on a good pair, `code` on a code that didn't work, `busy` while the door is shut, and `unknown` on the `403` a stranger gets. A phone that was removed is a stranger from its next connection, so `403` with `murmur-anywhere: unknown`, on any request, is how the apps learn they were removed. They let go of that Murmur as forgetting does, without telling it (it already knows), and say so on the app's own page (IOS.md, ANDROID.md). A plain `403` from Murmur or Hermes is passed on as it is, and `busy` is only "can't reach it for now", never a reason to let go. A server from before the mark answers `403 {"error":"unknown"}` with no header: the apps can't tell that from Murmur's own and pass it on, so the person sees that raw answer until their Murmur is updated.

Removal reaches a phone only where it can get to Murmur and be told. Over Umbrel's relays, the gate is told the new list when a phone is removed and stops letting the removed phone through (gate/README.md), so away from home a removed phone usually can't get far enough to hear the `403` and shows "can't reach" instead; it sees the removal once it reaches Murmur directly (on the same network) or the relay's list lags.

### The code

A phone scans or pastes a code from Settings › Devices › Add a device. On a phone that has Murmur open in its browser, the sheet has a button that hands the code straight to Murmur's app:

```
MURMUR://ANYWHERE/<BASE32>[/FRA|/NYC|/SGP]
murmur://anywhere/<base32>?r=<relay URL, percent-encoded>
```

The base32 (RFC 4648's alphabet, no padding: 69 letters) is one version byte (`0x01`), the server's id (32 bytes) and a secret (10 random bytes). After it, where to start looking for the server, when it knows: one of the three built-in relays by its short name (`FRA` `https://murmur-relay-fra.umbrel.com/`, `NYC` `…-nyc…`, `SGP` `…-sgp…`), or any other relay as `?r=`. A code with a built-in relay, or none, is written all in capitals, so the whole of it fits a QR code's alphanumeric mode: 91 characters, version 7 (45 modules across) at the highest error correction, where the old lowercase form with `?r=` needed version 11 (61). One with any other relay keeps the lowercase form, since a URL's case matters. Every reader (the server, the web app's `features/native/flow.ts`, MurmurKit's `Code`, the Android relay's `Code`) takes either form in any case, and hashes the letters lowercased; the Android app takes `MURMUR://ANYWHERE/…` links as well as lowercase ones. Copied, or opened by the sheet's button, the code is lowercase. `address` in the answer is the origin of the page that asked for the code (kept in `anywhere.json`), which is how the app has a name to show for this Murmur ("umbrel.local") and somewhere to send links it opens in a browser; an origin no other device could use (`localhost`) isn't told, and with none kept it's the machine's own name, unless that's a container's. The phone calls that id and sends the base32 back as `code`; the server takes the whole code too. A code works once, for ten minutes, and making a new one cancels the last. Secrets are compared in constant time, as digests, whatever is wrong with what was sent.

## On by itself

Anywhere never starts just because the server did, and until it's wanted the library isn't loaded at all.

- The first code asked for turns it on.
- Once on, it's on across restarts.
- Turned off (`PUT {"on": false}`; Settings has no switch for it), it stays off until it's turned on again: asking for a code then answers `409 {"error":"off"}`, and Add a device in Settings turns it on by the same tap. The phones are kept for when it's back, and can't open Murmur until then.

## The API

Same-origin, behind the same checks as the rest of `/murmur/*`. For the web app only: a phone asks for nothing here before it's known.

| | |
|---|---|
| `GET /murmur/anywhere` | `{"available": true, "on": true, "id": "<64 hex>", "relay": "<URL or null>", "port": 3000, "phones": [{"id": "<64 hex>", "name": "Craig’s iPhone", "added": <ms>, "seen": <ms or null>, "here": true}]}`. `id` is there only while it's on. `here` is true while the phone has a connection open; `seen` is when it last came or went. `{"available": false}` where the library can't be loaded |
| `PUT /murmur/anywhere` `{"on": true\|false}` | Turns it on or off. Off closes every connection and keeps the phones. `500 {"error":"failed"}` when it couldn't start |
| `DELETE /murmur/anywhere/phones/<id>` | Forgets a phone and hangs up on it. The app sends this for itself when the person forgets a Murmur there |
| `POST /murmur/anywhere/code` | `{"code": "murmur://anywhere/…", "expires": <ms>}`. Turns Anywhere on if it has never been turned off. Waits up to four seconds for the server to find its relay, so the code can say where to start |

All but the code answer what `GET` answers. `409 {"error":"unavailable"}` is anything but `GET` where there's no library.

## What's kept

`DATA_DIR/anywhere.json` (mode 0600), written whole and swapped in:

- `key`: the server's secret key. Made the first time Anywhere is turned on, never changed, never logged. Without the file a server is a new one, and every phone has to be added again.
- `on`: `true` once it's on, `false` once it's turned off by hand, missing until either.
- `phones`: each one's id, name, when it was added and when it last came or went.
- `address`: where this Murmur was last open in a browser when a code was asked for.

A code is never written down or logged, and is gone on a restart.

## Relays and finding the server

By default the endpoint uses the three relays Umbrel runs for Murmur (Frankfurt, New York and Singapore; the library picks the quickest to answer), with the library's makers' lookup, which lets a phone find a server by its id alone. Those relays carry only for Murmur: each asks a gate about whoever connects, and the gate knows who a Murmur has vouched for. So before it calls a relay, when a device is added or removed, when it makes a code, and twice a day, the server signs a short note with its key saying who's its own and sends it to the gate. A phone with a new code shows the gate a scramble of it, and is let in for the fifteen minutes it takes to become known. The gate never sees a code, a name, or anything that's said, and it holds ids only scrambled. If it can't be reached, everyone already let in carries on; only a new device waits. All of it is in [gate/README.md](../gate/README.md).

`MURMUR_ANYWHERE_RELAYS` (comma-separated URLs) uses relays of your own in their place and keeps the lookup; `MURMUR_ANYWHERE_RELAYS=iroh` uses the library's makers' public relays. Either way the server tells the gate nothing, and a phone with one of its codes shows the gate nothing (the code names the relay). `MURMUR_GATE` points at another gate, for someone running Murmur's relays and gate themselves. A relay sees who's talking to whom, and how much, but never what's said.

### When Murmur's relays are out of reach

The library moves between Umbrel's three relays by itself, so one of them failing needs nothing. All three failing at once (a lapsed account, a name that no longer resolves, a bad config) does, and for that the library's makers' public relays are a last resort. They're never simply in the list: the library picks the quickest relay, so every Murmur and phone would be on them every day, and they're for hobby use, with a limit on what each one carries. The rule, the same on the server (`server/anywhere-fallback.ts`) and in both apps (`Fallback` in MurmurKit and the relay library, kept to by each app's `Away`):

- **Falling back.** When none of Umbrel's relays has been the endpoint's home for two minutes, it asks first: each of Umbrel's relays and each public one, on its own probe (`/ping`). The public relays are added to the ones it may use only when a public one answers and either none of Umbrel's does, or Umbrel's have answered at every look for two minutes and still none has become home: they're up, but turning this Murmur away (the gate's list is down, say, so a new Murmur, or one whose word has lapsed, can't be vouched for). If nothing answers, it's the network that's down (aeroplane mode, a home connection out, a laptop asleep), and it asks again at the next look, half a minute later, so it falls back promptly once the network is back and Umbrel's still don't answer, and never for an outage of its own. The library moves its home within seconds; the endpoint isn't rebuilt, so its key, its id and every connection stay as they are.
- **Going back.** While on them, Umbrel's relays are asked every half minute whether they answer (the same probe, which the library asks too). Once they've answered every time for three minutes, the public relays are taken away again, and the library moves home to one of Umbrel's.
- **No flapping.** If none of Umbrel's becomes home after going back, it falls back again by the same rule (two minutes later if they've stopped answering, four if they answer but still turn it away) and waits twice as long before trying again, up to an hour. Ten minutes back on Umbrel's own and it's three minutes again.
- **Only Umbrel's own.** `MURMUR_ANYWHERE_RELAYS` naming relays of your own (anything but exactly Umbrel's three) never falls back: they're yours to keep up. `MURMUR_ANYWHERE_RELAYS=iroh` is the public relays already.

The server is what matters. A phone finds a Murmur on any relay through the lookup by its id, whatever relays the phone itself uses and whatever relay its saved code named (a hint the library looks past when it leads nowhere), so a phone reaches a Murmur that has fallen back even before it falls back itself. The apps keep to the rule anyway, so both sides behave alike and a phone has a relay of its own to be at home on too; they ask nothing while the app is in the background. On the public relays there's no gate: nothing is shown to one, and none is needed. A code made while on them names a public relay, which isn't Umbrel's, so the phone shows the gate nothing for it either; the pair itself is the server's to answer, as always. The server says once in its log when it falls back and when it goes back, naming no relay.

## Getting the apps

Where Devices is supported, Settings always shows it. Phone browsers link directly to [the App Store](https://link.umbrel.com/murmur-ios-app) or [Google Play](https://link.umbrel.com/murmur-android-app). The sidebar offers a choice of codes until a device is added. Both use `APP_STORE_LINKS` in `shared/native-app.ts`. The server makes no store requests.

The apps are announced through the regular What's new slides on upgrade, once per Murmur. Settings › About › What's new replays the slides.

## Where it isn't

- **A machine the library has no build for** (it ships binaries for Linux, macOS, Windows and FreeBSD; `@number0/iroh`'s `optionalDependencies` names each) says `available: false`, and Settings has no Devices row. That includes **the desktop app on an Intel Mac**: the library's `darwin-x64` binary is best-effort, by its makers' word, so Murmur's x64 build carries none, and a universal build run on Intel finds only the arm64 one, which the library's loader passes over. A library that's installed and won't load leaves one line in the log.
- **The desktop app while it's closed or asleep.** It carries the library (`desktop/scripts/after-pack.cjs`, DESKTOP.md) and runs Anywhere like any other Murmur, but only while it's open and the computer is awake, which the line under Devices says there. Quitting hangs up on every phone at once; a phone that had paired comes back by itself within about half a minute of the app opening again, or of the computer waking (35 to 40 seconds when tried), with no new code (the key and the phones are kept in the app's data folder like any server's).
- **Docker**: the library's binary is built per platform, so the `Dockerfile` fetches it in the stage that runs as the target (`npm ci`, by `package-lock.json`'s hashes) and copies only `node_modules/@number0` into the image.

`@number0/iroh` is pinned exactly in `optionalDependencies`. Its bytes are Uint8Arrays, so Buffers pass as they are, both ways, in `anywhere-iroh.ts`, which is also where to look when moving to a new version.

## Develop and test

```sh
npx vitest run server/anywhere.test.ts src/features/anywhere
```

- **The server's tests** run everything on a stand-in for the library (`Library`, `Endpoint`, `Connection` and `Stream` in `anywhere.ts`: a connection with an id that yields streams), against a small HTTP server standing in for Murmur: the code, on and off, the phones, who may come in, the passing on, and the API.
- **Three more use the library itself** where it's installed, and are skipped where it isn't: two endpoints on this machine with no relays, a pair, requests through to the HTTP server, a socket held open, a megabyte each way, and a stranger refused.
- **In the app**, Settings › Devices › Add a device gives a code. To be a phone without one, use the library from Node: bind an endpoint with a key of its own, connect to the server's id with the ALPN `murmur/1`, open a stream, write `POST /murmur/anywhere/pair` with a code from `POST /murmur/anywhere/code`, then a `GET` on another stream. The real-library tests at the foot of `server/anywhere.test.ts` do exactly this.

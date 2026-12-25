# Murmur's gate

Murmur's app and a Murmur's server meet through a relay server when their networks won't let them connect directly (docs/ANYWHERE.md). Umbrel runs three relays for Murmur (Frankfurt, New York, Singapore). They're for Murmur, so they let in only who a Murmur has vouched for. The gate is what they ask.

Nothing here can read what's said. A relay passes bytes it can't read, and the gate never sees those bytes at all. It decides one thing: whether a relay should carry for whoever is at its door.

## How it works

Everyone the relays see has an id: the public half of a key only they hold. A relay knows for certain who's connecting, because connecting takes the key.

- **A Murmur vouches for itself and its devices.** When it's switched on, when a device is added or removed, and twice a day, a Murmur's server sends the gate a short note: its own id, the ids of its devices, and the time. It signs the note with its key, so the gate knows the note came from that id and nobody else. The newest note is the whole truth about that Murmur; an older one sent again is ignored. A Murmur that stops sending is forgotten after 35 days, and its devices with it.
- **A device with a new code is let in for fifteen minutes.** A device that isn't known yet can't reach its Murmur to become known, so the code vouches for it. When a Murmur makes a code, its note carries a scramble of a scramble of the code. The device shows the gate the inner scramble. The gate checks it, lets that one device in for fifteen minutes, and the scramble can't be used again. By then the Murmur knows the device and vouches for it properly. The gate can't work the code out from what it holds, and what it holds isn't what a device has to show.
- **Each relay has a door.** The relay asks a small program beside it, on the same machine, about each caller. The door asks the gate's list, remembers a yes for an hour, and keeps what it knows on disk. If the list can't be reached, everyone already let in keeps working, for as long as a Murmur's own word lasts. Only someone new waits.

The list holds scrambled ids only (`SHA-256`), never an id as it is, never a name, an address or a code.

## What we count

The list also keeps a few numbers a day, so Umbrel can see how much the relays are used and whether they're big enough. Each door tells the list once a minute how much its relay carried, how many it had connected, how many packets it was given and couldn't pass on, and how many it let in and turned away. The list counts, each day by UTC: how many Murmurs are vouched for, how many of them for a device, how many devices, how many Murmurs are new, how many codes were used or turned away, and the most connected at once across every relay (what each last said, if it said so in the last three minutes, added up). For each relay: what it carried, the most it had connected at once, how many packets it was given and how many it couldn't pass on, and how many it let in and turned away. It keeps 400 days of this. A day kept before a number was counted simply hasn't got it, and the dashboard shows nothing for it rather than a zero.

Two things the relay can't say. It doesn't know how many different devices came in a day: its `unique_client_keys` counter rises with every connection, the same as `accepts`, because each connection keeps its own tally. So what the dashboard shows per device is the day's data divided by the most connected at once, and it says so: more come and go in a day than are on at once. And a Murmur's server is connected too, so "connected" means Murmurs and devices; one connected to two relays counts on both.

It never keeps an id, not even scrambled, an address, or anything about one Murmur or one device. There's no row for anyone: only totals by day. A device connected directly to its Murmur sends almost nothing through a relay, so these numbers are mostly about the ones that can't connect directly.

The dashboard shows them on a page of its own. Nobody is asked for a secret there, so it has its own listener, apart from the list's, on `127.0.0.1` unless it's told another private address. It's never on the internet: reach it with an SSH tunnel (`ssh -L 8091:127.0.0.1:8091 …`) or over a private network.

## What it isn't

It isn't a secret. Murmur is open source, so anyone can run a Murmur, and a Murmur can vouch. What the gate stops is the relays being used as free relays by software that has nothing to do with Murmur, and it puts a ceiling on what one Murmur can bring: 32 devices, and so many new Murmurs a day from one address. The relay's own per-caller rate limit does the rest.

A Murmur that uses other relays (`MURMUR_ANYWHERE_RELAYS`) tells the gate nothing, and its devices show it nothing.

## The pieces

| | |
| --- | --- |
| `server/vouch.ts` | The note a Murmur signs, the scrambles, and how each is checked. Shared by Murmur's server and the gate |
| `gate/registry.ts` | The list: `POST /vouch`, `POST /claim`, and `GET /allowed/<scrambled id>` for the doors, which show a secret |
| `gate/door.ts` | A relay's door: answers the relay's own question (`access.http` in its config: a `POST` naming the caller in `X-Iroh-Endpoint-Id`, answered `true`), and tells the list how much its relay is used (`POST /report`, with the secret) |
| `gate/stats.ts` | The numbers a day: what doors report, and what the list sees |
| `gate/dash.ts` | The dashboard: one page, and `/stats.json` |
| `gate/index.ts` | Runs either, by what's set |
| `server/anywhere.ts` | Murmur's side: `vouch()` |
| `ios/MurmurKit … Anywhere.swift`, `android/relay … Anywhere.kt` | A device's side: `Gate` |

## Running it

`npm run gate` runs it from the source. `npm run gate:bundle` writes `dist-gate/gate.mjs`, one plain file for a machine whose Node doesn't run TypeScript.

| Setting | |
| --- | --- |
| `PORT` | Where it listens. 8090 |
| `GATE_SECRET`, or `GATE_SECRET_FILE` | What a door shows the list. The same on both, 32 characters or more |
| `GATE_FILE` | Set to keep **the list**: where it's saved. If it's there and can't be read, the list doesn't start rather than start empty, and the doors go by what they know |
| `GATE_PROXIED` | The list: set to `1`, `true`, or `yes` when a proxy on the same machine is in front (HTTPS), so the caller's address is the one it reports. Listens on 127.0.0.1 only |
| `GATE_REGISTRY` | Set to be **a door**: the list's `https` address (`http` is accepted only for `127.0.0.1`/`localhost`). Listens on 127.0.0.1 only |
| `GATE_DOOR_FILE` | A door: where it keeps what it was told |
| `GATE_STATS_FILE` | The list: where the day's numbers are kept. Without it they're only in memory |
| `GATE_DASH_PORT` | The list: where the dashboard listens. Without it there's no dashboard |
| `GATE_DASH_HOST` | The list: the private address the dashboard listens on. 127.0.0.1 |
| `GATE_RELAY_NAME` | A door: its relay's short name (`fra`). Set, it reports to the list once a minute |
| `GATE_RELAY_METRICS` | A door: where its relay shows its counters, `http://127.0.0.1:9090/metrics`. Without it, a door reports only its own answers |

The relay's part is a few lines in its config:

```toml
# iroh-relay serves its counters by itself, on every address at port 9090 unless told otherwise. Keep them on this machine.
enable_metrics = true
metrics_bind_addr = "127.0.0.1:9090"

[access.http]
url = "http://127.0.0.1:8090/"
```

## Tests

`npx vitest run gate` covers the note (signed, tampered, out of its time), the list (who's in, the newest word, lapsing, codes that work once, limits, the file), the HTTP surface, and the door (what it remembers, what it does with the list out of reach). `gate/stats.test.ts` covers the numbers: the relay's own names for them, a relay restarting, a new day, the most connected at once across relays, packets counted only once a relay says so, the file (and one kept before the newer numbers), and the dashboard on its own listener and not the list's. `server/anywhere.test.ts` covers a Murmur telling the gate, against the list itself. The apps' own tests pin the same code and scramble as `gate.test.ts`, so the three can't drift apart.

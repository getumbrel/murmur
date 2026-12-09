# Murmur's notification forwarder

Murmur's server already tells a person's devices when an agent finishes, needs them, or has news from a routine (`server/notifications.ts`). A browser gets them through its maker's push service. Murmur's iPhone app shows the same web app in a web view, which has no push of its own, and iOS only wakes a closed app for a notification from Apple's push service (APNs), which only the app's own developer can send through.

This is the piece in between: a small Node server, with no dependencies, that Umbrel runs once for everyone. To Murmur's server it's just another push service. The app signs up with an address here that names the device, and Murmur sends each note to it exactly as it would to a browser's push service. The forwarder hands it on to Apple, and the app's notification extension reads it and shows it.

```
Murmur's server ──Web Push──▶ the forwarder ──APNs──▶ iPhone ──▶ the app's extension decrypts and shows it
```

Murmur's server needs no setting for any of this: the address comes from the app.

It also moves the app's Live Activity, "an agent at work", once the app is off the screen: see [A Live Activity](#a-live-activity).

## What it sees, and what it doesn't

- **It sees** a device's Apple token (in the address), which of that device's keys a note is for, and the note encrypted for that device alone (RFC 8291). It can't read it: only the device has the key.
- **Apple sees** the same, plus one line every notification carries ("Something new from your agents."), which the device replaces with the note itself once it has read it. If it can't, that line is what shows.
- **It keeps nothing.** No database, nothing on disk. In memory it counts each device's notes for the last minute (at most 120 a minute go through).
- **It logs nothing of anyone's**: no token, key id or note. Only what happened, such as Apple turning one away and why.
- **A Live Activity is the one exception to the encryption**, as iOS reads its updates itself and no code of the app's runs. So it passes one word and nothing else: `working`, `asking` or `done`.

Each request must be a well-formed Web Push one: `Content-Encoding: aes128gcm`, a `TTL`, at most 2,800 bytes (Apple takes 4 KB, and the note travels as base64), and a VAPID signature (RFC 8292) made for the forwarder's own address, current, and good for no more than a day. That proves little about who's asking, since anyone can make a key, but it's what a push service checks and it keeps junk out. The device's token is the secret.

## The address

```
POST https://<forwarder>/apns/<device token>/<key id>
```

`<device token>` is the token Apple gave the app (64 to 200 hex characters), and `<key id>` names the key pair the app made for one Murmur (1 to 32 of `A-Z a-z 0-9 _ -`). It answers as a push service does: `201` sent; `410` the device is gone (Murmur forgets it); `429` too many, with `Retry-After`; `502` Apple turned it away; `503` Apple couldn't be reached; `400`, `404` or `413` for a request that isn't right. `GET /` says what it is.

What Apple gets:

```json
{
  "aps": { "alert": { "title": "Murmur", "body": "Something new from your agents." }, "mutable-content": 1, "sound": "default" },
  "m": "<the note, still encrypted, base64url>",
  "k": "<key id>"
}
```

with `apns-push-type: alert`, `apns-priority: 10`, `apns-expiration` from the request's `TTL`, and `apns-collapse-id` from its `Topic`, if it has one.

## A Live Activity

While an agent works for the person, the app shows it in the Dynamic Island and on the Lock Screen. Once the app is off the screen, only Apple can change that, addressed to a token that belongs to that one activity. The app gives Murmur's server an address here for it (`POST /murmur/notifications/activities`, in `server/notifications.ts`), and the server sends it one word each time the agent asks before acting, goes on after the answer, or finishes.

```
POST https://<forwarder>/apns-live/<activity token>
{"state": "asking"}
```

`<activity token>` is 64 to 400 hex characters. The request is checked as on the other route (a current VAPID signature for the forwarder's own address, a `TTL`, the same limit per token), and answered the same way. The body must be JSON of at most 64 bytes, and exactly an object with the one key `state` holding `working`, `asking` or `done`: anything else is `400`. That is the promise that nothing but the word goes through.

What Apple gets, with `apns-push-type: liveactivity`, `apns-topic: <APNS_TOPIC>.push-type.liveactivity`, `apns-priority: 10` and `apns-expiration` from the `TTL`:

```json
{ "aps": { "timestamp": 1796734295, "event": "update", "content-state": { "state": "asking" }, "stale-date": 1796735195 } }
```

and for `done`, which ends it (it leaves the island, and stays on the Lock Screen for a quarter of an hour):

```json
{ "aps": { "timestamp": 1796734295, "event": "end", "content-state": { "state": "done" }, "dismissal-date": 1796735195 } }
```

A simulator can't be sent one: `xcrun simctl push` takes only an app's own notifications. With `MURMUR_PUSH_SIMULATOR` set, the forwarder answers `201` and logs one line saying it let the update go.

## Running it

It needs Node 22.18 or later, which runs its TypeScript as it is:

```sh
APNS_KEY_FILE=AuthKey_ABC123DEFG.p8 APNS_KEY_ID=ABC123DEFG APNS_TEAM_ID=XYZ987TEAM \
PUBLIC_ORIGIN=https://push.example.com npm run push
```

Murmur only sends to an `https` address, so put it behind HTTPS: a reverse proxy where it's hosted, or a tunnel while developing. It listens on plain HTTP.

| Setting | |
|---|---|
| `PORT` | Where it listens. `8080` by default. |
| `PUBLIC_ORIGIN` | The `https` address Murmur reaches it at, which Murmur's signature must be for. Without it, each request's `Host`, over https. Set it whenever a proxy or tunnel changes the `Host`. |
| `APNS_KEY` or `APNS_KEY_FILE` | The key from Apple's developer account (Certificates, Identifiers & Profiles › Keys, with Apple Push Notifications service), as the `.p8`'s text or the path to it. |
| `APNS_KEY_ID` | That key's id. |
| `APNS_TEAM_ID` | The developer team's id. |
| `APNS_TOPIC` | The app's bundle id. `com.umbrel.murmur` by default. |
| `APNS_HOST` | `api.push.apple.com` by default, for the App Store and TestFlight. Development builds of the app get their tokens from `api.sandbox.push.apple.com`. |
| `MURMUR_PUSH_SIMULATOR` | A simulator's UDID, for developing on a Mac: see below. Instead of Apple, never beside it. |

### With Docker

```sh
docker build -t murmur-push push
docker run -d --name murmur-push -p 8080:8080 \
  -e APNS_KEY="$(cat AuthKey_ABC123DEFG.p8)" -e APNS_KEY_ID=ABC123DEFG -e APNS_TEAM_ID=XYZ987TEAM \
  -e PUBLIC_ORIGIN=https://push.example.com murmur-push
```

The image is the same base as Murmur's own, with only Node and the forwarder's three files in it.

### For a simulator

The Simulator can't get a token from Apple, but `xcrun simctl push` hands a simulator a notification just as Apple would deliver it. With `MURMUR_PUSH_SIMULATOR` set, the forwarder does that with every note instead of sending it to Apple, and the device token in the address goes nowhere (the app makes one up there):

```sh
xcrun simctl list devices booted     # the UDID
MURMUR_PUSH_SIMULATOR=<UDID> PUBLIC_ORIGIN=https://<your tunnel> npm run push
```

Then give the app the forwarder's `https` address (in a debug build, the `MURMUR_PUSH` environment variable).

## Tests

`push/*.test.ts` run with the rest (`npm test`). They check what the forwarder takes and turns away (on the Live Activity route, anything but the one word), the signature, the limit, what Apple is sent and how its answers are passed back (against a stand-in Apple), the simulator (against a stand-in `xcrun`), and, end to end, a note from Murmur's own server code reaching a stand-in Apple and being read back with the device's keys.

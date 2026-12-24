# Murmur's notification forwarder

Murmur's server already tells a person's devices when an agent finishes, needs them, or has news from a routine (`server/notifications.ts`). A browser gets them through its maker's push service. Murmur's iPhone and Android apps show the same web app in a web view, which has no push of its own, and a phone only wakes a closed app for a notification from its maker's push service: Apple's (APNs) on an iPhone, Google's (Firebase Cloud Messaging, FCM) on Android, which only the app's own developer can send through.

This is the piece in between: a small Node server, with no dependencies, that Umbrel runs once for everyone. To Murmur's server it's just another push service. The app signs up with an address here that names the device, and Murmur sends each note to it exactly as it would to a browser's push service. The forwarder hands it on to Apple or Google, and the app reads it and shows it.

```
Murmur's server ──Web Push──▶ the forwarder ──APNs──▶ iPhone ──▶ the app's extension decrypts and shows it
                                            └──FCM───▶ Android phone ──▶ the app decrypts and shows it
```

Murmur's server needs no setting for any of this: the address comes from the app.

It also moves the app's Live Activity, "an agent at work", once the app is off the screen: see [A Live Activity](#a-live-activity).

## What it sees, and what it doesn't

- **It sees** a device's Apple token (in the address), which of that device's keys a note is for, and the note encrypted for that device alone (RFC 8291). It can't read it: only the device has the key.
- **Apple sees** the same, plus one line every notification carries ("Something new from your agents."), which the device replaces with the note itself once it has read it. If it can't, that line is what shows.
- **Google sees** the same as Apple, without even that line: a phone's Google token, the key id and the ciphertext, as a data message that only the app's own code reads (it has no `notification` part for Android to show by itself). The app opens it with the device's keys and shows it; if it can't, it shows that same general line.
- **It keeps nothing.** No database, nothing on disk. In memory it keeps a bounded count of hashed tokens for the last minute (at most 120 a minute per device, and 60 per key so one Murmur can't crowd out another), and the last 10,000 addresses that apps have [left](#leaving), hashed too.
- **It logs nothing of anyone's**: no token, key id or note. Only what happened, such as Apple turning one away and why.
- **iOS reads a Live Activity’s state itself.** The public fields are the state, revision, question digest and any wait time. The widget can open the rest.

Each request must be a well-formed Web Push one: `Content-Encoding: aes128gcm`, a `TTL`, at most 2,800 bytes (Apple and Google take 4 KB, and the note travels as base64), and a VAPID signature (RFC 8292) made for the forwarder's own address, current, and good for no more than a day. That proves little about who's asking, since anyone can make a key, but it's what a push service checks and it keeps junk out. The device's token is the secret.

## The address

```
POST https://<forwarder>/apns/<device token>/<key id>
```

`<device token>` is the token Apple gave the app (64 to 200 hex characters), and `<key id>` names the key pair the app made for one Murmur (1 to 32 of `A-Z a-z 0-9 _ -`). It answers as a push service does: `201` sent; `410` the device is gone (Murmur forgets it); `429` too many, with `Retry-After`; `502` Apple turned it away; `503` Apple couldn't be reached; `400`, `404` or `413` for a request that isn't right; `501` on a forwarder that wasn't given Apple's key (not `404` or `410`, which would make Murmur forget every phone that signed up here, for a forwarder that's only set up wrong). `GET /` says what it is.

What Apple gets:

```json
{
  "aps": { "alert": { "title": "Murmur", "body": "Something new from your agents." }, "mutable-content": 1, "sound": "murmur.caf" },
  "m": "<the note, still encrypted, base64url>",
  "k": "<key id>"
}
```

with `apns-push-type: alert`, `apns-priority: 10`, `apns-expiration` from the request's `TTL`, and `apns-collapse-id` from its `Topic`, if it has one.

### Leaving

```
DELETE https://<forwarder>/apns/<device token>/<key id>
```

A phone that forgets a Murmur drops the keys it made for it, and leaves the address, as a browser unsubscribes from its push service (`204`; an Android phone's `/fcm/` address is left the same way). That Murmur may never hear of it: it can be off, or out of reach. Whatever it still sends is answered `410`, so it forgets the device, and the phone never has to show "Something new from your agents." for a note it can't read. No signature is asked for: only that phone and that Murmur know the address. After a restart the forwarder has forgotten; a note that then reaches the phone has the app, once it's opened, leave again.

## For an Android phone

```
POST https://<forwarder>/fcm/<registration token>/<key id>
```

`<registration token>` is the token Google gave the app (64 to 1,024 of `A-Z a-z 0-9 _ - :`), and `<key id>` is as above. The request is checked exactly as on the Apple route, and counted against the same limit. What Google gets, on its HTTP v1 API (`POST https://fcm.googleapis.com/v1/projects/<project>/messages:send`):

```json
{ "message": { "token": "<registration token>", "data": { "m": "<the note, still encrypted, base64url>", "k": "<key id>" },
  "android": { "priority": "HIGH", "ttl": "86400s", "collapse_key": "<Topic, if it had one>" } } }
```

`priority` is `HIGH` for a push whose `Urgency` is `high` (every note Murmur sends: worth waking a dozing phone), `NORMAL` otherwise; `ttl` is the push's `TTL`. A data message carries at most 4 KB, which the 2,800-byte limit keeps well inside; anything longer would be `413`.

Google's answers become a push service's: `UNREGISTERED`, `SENDER_ID_MISMATCH` (a token of another Firebase project's), and `INVALID_ARGUMENT` about the token itself are `410`, so Murmur forgets the device; `429` and `5xx` are passed on as Google said them, with its `Retry-After` (`60` for a `429` without one); anything else, the forwarder's own sign-in turned away included, is `502`, and Google not answering at all is `503`.

The forwarder signs in to Google as a service account: a JWT the account's key signs (RS256, for the `firebase.messaging` scope), traded at `https://oauth2.googleapis.com/token` for an access token, which is kept until five minutes before it runs out, and got again at once if Google says it no longer takes it. However many notes are waiting, only one is asked for at a time. If Google refuses sign-in permanently (`400 invalid_grant`, say), the log says so in a word — nothing of the key — and the forwarder pauses briefly before asking again. Neither the token nor Google's own message about a failure (which can quote the token) is ever logged.

## A Live Activity

While an agent works for the person, the app shows it in the Dynamic Island and on the Lock Screen. Once the app is off the screen, only Apple can change that, addressed to a token that belongs to that one activity. The app gives Murmur's server an address here for it (`POST /murmur/notifications/activities`, in `server/notifications.ts`), and the server updates it each time the agent asks before acting, goes on after the answer, or finishes.

```
POST https://<forwarder>/apns-live/<activity token>
{"state": "asking"}
```

`<activity token>` is 64 to 400 hex characters. The request is checked as on the other route (a current VAPID signature for the forwarder's own address, a `TTL`, the same limit per token), and answered the same way. The body is a JSON object of at most 1400 bytes. Besides `state` (`working`, `asking`, `waiting`, `done` or `gone`), it takes only:

- `sealed`, one to 1024 base64url characters, without padding. The phone gave its own Murmur a key for this activity. The forwarder never sees that key or opens the seal.
- `rev`, a positive safe integer giving the order, and on `asking` only, `q`, the unpadded base64url of a 16-byte digest. The decision key stays sealed.
- Required for `waiting` and only then, `until`, the time to ask again in whole Unix seconds, at most a day ahead. A wait goes stale a quarter of an hour after that time.

A wait's id and whether it can be tried early stay inside the seal. A wait that ends without another try sends `gone` with no time or seal. Apple gets an end with the dismissal date set to now.

The whole object goes through as `content-state`. The forwarder remembers the last timestamp for each of the 10,000 most recent activity tokens in memory. Two updates in one second get increasing timestamps so the later one wins. After eviction or a restart, two updates within one second can tie. The sender keeps the original turn’s end queued while it finds out whether a forwarder accepts a wait. If refused, only the original updates reach the activity. Nothing starts an activity here. Too long is `413`, the wrong shape is `400`. A Murmur turned away either way keeps to the original updates. It remembers for an hour only after a one-word update succeeds.

What Apple gets, with `apns-push-type: liveactivity`, `apns-topic: <APNS_TOPIC>.push-type.liveactivity`, `apns-priority: 10` (5 for `Urgency: low`) and `apns-expiration` from the `TTL`:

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
FCM_KEY_FILE=murmur-firebase-adminsdk.json PUBLIC_ORIGIN=https://push.example.com npm run push
```

Either service can be left out, but not both: one without Apple's key answers `501` on the Apple routes, and one without Google's on `/fcm/`.

Murmur only sends to an `https` address, so put it behind HTTPS: a reverse proxy where it's hosted, or a tunnel while developing. It listens on plain HTTP.

| Setting | |
|---|---|
| `PORT` | Where it listens (`1`–`65535`). `8080` by default. |
| `HOST` | The one address it listens on. Every address by default, which a container needs; `127.0.0.1` when a proxy on the same machine is in front. |
| `PUBLIC_ORIGIN` | The `https` address Murmur reaches it at, which Murmur's signature must be for (must be `https://`). Without it, each request's `Host`, normalized over https. Set it whenever a proxy or tunnel changes the `Host`. |
| `APNS_KEY` or `APNS_KEY_FILE` | The key from Apple's developer account (Certificates, Identifiers & Profiles › Keys, with Apple Push Notifications service), as the `.p8`'s text or the path to it. |
| `APNS_KEY_ID` | That key's id. |
| `APNS_TEAM_ID` | The developer team's id. |
| `APNS_TOPIC` | The app's bundle id. `com.umbrel.murmur` by default. |
| `APNS_HOST` | `api.push.apple.com` by default, for the App Store and TestFlight. |
| `APNS_OTHER_HOST` | Apple's other address, asked when the first says a token isn't a device's: `api.sandbox.push.apple.com` by default, where a build from Xcode gets its tokens, so one forwarder serves both. `none` for neither (and it is none when `APNS_HOST` is set). |
| `MURMUR_PUSH_SIMULATOR` | A simulator's UDID, for developing on a Mac: see below. Instead of Apple, never beside it. |
| `FCM_KEY` or `FCM_KEY_FILE` | A service account key for the Firebase project the Android app is built for, as the JSON's text or the path to it (Firebase console › Project settings › Service accounts › Generate new private key). The account needs only the **Firebase Cloud Messaging API Admin** role (`roles/firebasecloudmessaging.admin`), and the project the **Firebase Cloud Messaging API** turned on. The project is the key's `project_id`. |
| `FCM_HOST` | `fcm.googleapis.com` by default. A whole address is a stand-in's, for trying it out. |

Under systemd, the keys can come as credentials instead of variables, so they're never in the environment and only root reads them on disk: `LoadCredential=apns:/etc/murmur-push/apns.p8` and `LoadCredential=fcm:/etc/murmur-push/fcm.json` put them in `$CREDENTIALS_DIRECTORY` as `apns` and `fcm`, which the forwarder reads when `APNS_KEY`/`APNS_KEY_FILE` or `FCM_KEY`/`FCM_KEY_FILE` don't say otherwise. (`APNS_KEY_ID` and `APNS_TEAM_ID` still come from the environment.)

### With Docker

```sh
docker build -t murmur-push push
docker run -d --name murmur-push -p 8080:8080 \
  -e APNS_KEY="$(cat AuthKey_ABC123DEFG.p8)" -e APNS_KEY_ID=ABC123DEFG -e APNS_TEAM_ID=XYZ987TEAM \
  -e FCM_KEY="$(cat murmur-firebase-adminsdk.json)" -e PUBLIC_ORIGIN=https://push.example.com murmur-push
```

The image is the same base as Murmur's own, with only Node and the forwarder's four files in it.

### For a simulator

The Simulator can't get a token from Apple, but `xcrun simctl push` hands a simulator a notification just as Apple would deliver it. With `MURMUR_PUSH_SIMULATOR` set, the forwarder does that with every note instead of sending it to Apple, and the device token in the address goes nowhere (the app makes one up there):

```sh
xcrun simctl list devices booted     # the UDID
MURMUR_PUSH_SIMULATOR=<UDID> PUBLIC_ORIGIN=https://<your tunnel> npm run push
```

Then give the app the forwarder's `https` address (in a debug build, the `MURMUR_PUSH` environment variable).

## Tests

`push/*.test.ts` run with the rest (`npm test`). They check what the forwarder takes and turns away (on the Live Activity route, anything outside the state, seal and time), the signature, the limit, what Apple and Google are sent and how their answers are passed back (against a stand-in Apple, and a stand-in Google with its token endpoint: signing in, the token kept and renewed, one sign-in for many notes), the simulator (against a stand-in `xcrun`), and, end to end, a note from Murmur's own server code reaching a stand-in Apple and a stand-in Google and being read back with the device's keys.

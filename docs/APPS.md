# Murmur's apps: where they stand

Murmur has an app for iPhone and iPad with an [Apple Watch companion](IOS.md#apple-watch) (`ios/`) and one for Android (`android/`). This page is the map: the one idea behind both, why each big decision went the way it did, what has and hasn't been tried, and what's left before either reaches a store. How each piece works is in [`IOS.md`](IOS.md), [`ANDROID.md`](ANDROID.md), [`ANYWHERE.md`](ANYWHERE.md) and [`../push/README.md`](../push/README.md); this page doesn't repeat them.

**Neither app has been released, and neither has run on a physical device.** Everything below was built and checked in simulators and emulators.

## The one idea

The app is a window onto the person's own Murmur. It shows the same web app their server serves to a browser, at the version their server runs, so nothing of Murmur's interface is written twice and a Murmur update reaches every phone the moment the server has it. The app and the server update on separate schedules, so the bridge between them (`window.murmurNative`, `src/lib/native.ts`) only ever grows, and the page checks for each part before using it.

A small relay inside the app puts that Murmur on an address of the device's own, `http://127.0.0.1:28687`, and the web view opens that. It's the arrangement the desktop app has, with the server at the far end of the network.

## Why it's built this way

| Decision | Why |
|---|---|
| A web view on a relay inside the app | Measured, three ways. A plain-http address on the home network isn't a secure context: no microphone, clipboard, share or crypto, so no calls or dictation. A custom URL scheme is secure, but uploads arrive empty, `document.cookie` is missing and WebSockets carry no cookies. An address on the device itself is secure and everything works as it does in a browser |
| The relay has no dependencies and builds for the Mac (`ios/MurmurKit`) | The hardest code is unit-tested with `swift test`, no simulator. The library Anywhere uses stays in the app, behind a `Carrier` protocol |
| A native watchOS companion over WatchConnectivity | The watch asks the paired iPhone for the main agent and recent replies, to start or continue a chat or to carry a call a turn at a time. The watch listens and plays the reply. Murmur’s server asks the agent to hear, answer and speak. The phone already knows how to reach the right Murmur while its page sleeps. Only the phone signs in and subscribes to notifications. A mirrored reply can open its chat on the watch. A circular complication opens the app |
| Android's relay is a plain Kotlin twin (`android/relay`) | Tested the same way, with `./gradlew -p relay test`. Writing it twice found three real faults in the first one |
| Android uses Views: no Compose, AppCompat or Material | The app is one web view and a cover. Fewer things to keep current |
| The first-run screens and the code scanner are web pages (`src/features/native/`) | One design on both platforms, in Murmur's own language, and they can be worked on in a browser at `/native.html` |
| Fades on those pages are CSS, never the motion library | In WebKit a library fade can start a frame late and blink |
| One code reader everywhere (`qr`) | A web view's own `BarcodeDetector` claims to read these codes on some devices and reads nothing |
| Each permission is asked when its reason is on screen | Notifications once Home is showing, the camera when the scanner opens, the microphone at the first call, and on Android 17 the local network once after notifications (on iOS it is triggered passively when direct Wi-Fi is tried) |
| One way to connect, at home and away | A one-time code from Settings › Devices › Add a device (scanned, pasted, or opened as a link), encrypted end to end over iroh everywhere — no LAN discovery or separate home setup |
| A code's link never silently swaps a chosen Murmur or dials an unknown relay | Any page or message can open such a link, so the app asks first whenever it targets another Murmur or carries a custom relay, with keeping as the main button |
| iPhone and Android notifications go through a forwarder (`push/`) | Apple (APNs) and Google (FCM) only take an app's notifications from its developer. The forwarder passes on RFC 8291 encrypted notes it can't read. It keeps rate limits, Apple delivery routes, Live Activity timestamps and hashes of addresses that were left in memory |
| iOS reads a state, revision, question digest and any wait time | The widget's other words travel sealed for that activity. On Android the whole update travels sealed for the device like a note |
| A phone answers the particular request it showed | The signed-in server asks Hermes what's open again. An old press can never approve the next thing |
| The forwarder answers a bad signature with 400, not 401 | Murmur's server forgets a device after three 401s or 403s, and one misconfigured forwarder must not make every Murmur forget every phone |
| The two-pane layout starts at 840 px | An unfolded phone gets it |
| On a folded-out phone, screens that take over (a call, a photo) put their controls in the strip beside the camera | The strip is otherwise wasted there |

<a id="call-presses"></a>

**Presses during a call.** The page sends `murmurNative.call({agent, state, since, muted, tag?, hermes?, rev?, q?, doing?, saying?, ask?})` and later `call(null)`. Only the phone sees the optional caption (`saying`). It never goes back with a press. As soon as the page knows them it sends the same `murmur:chat:<id>` tag and stable Hermes id as work, including the first Hermes. Match both within this signed-in Murmur. Use the matching conversation's question card. The same key arriving through work and the call makes one question. Without the pair, wait for another snapshot before combining cards.

Dispatch `new CustomEvent('murmur:call', {detail})` on the page's window. Send the call's original `since` (Unix milliseconds) and a fresh string `attempt` with every press. Match the echoed attempt exactly. An absent or different id settles nothing. A mismatched time cannot affect a new call. Older presses without a time refer to the current call. The optional bridge method `murmurNative.callResult(reply)` takes one object.

| detail | reply |
| --- | --- |
| `{action: 'allow' or 'deny', since, key, attempt}` | `{action, since, key, attempt, result, live?}` with `accepted`, `stale` or `unreachable`. The page forwards the server’s `live` unchanged |
| `{action: 'end', since, attempt}` | `{action: 'end', since, attempt, result: 'released'}` after the microphone tracks have stopped. Neither `stale` nor `unreachable` confirms release |
| `{action: 'mute' or 'unmute', since, attempt}` | `{action, since, attempt, result}` with `accepted` or `stale`. See `muted` in the next call snapshot |

**The server's selection.** The signed-in page uses `POST /murmur/notifications/live` with `{tag, hermes}` and gets `{tag, hermes, live?, card?}`. The page uses `card` only to match a local request. The server takes the oldest approval the phone can answer, otherwise the first question. The page passes on the same destination, revision, digest and private ask or wait in its work and call reports. Without a matching numbered read it sends state alone, with no decision key or wait id. Never borrow controls from another report.

`POST /murmur/notifications/answers` takes `{tag, hermes, key, choice}`, where choice is `once` or `deny`. It and both wait presses below return `{result, live?}`. Read `live` as `{state, rev, q?, until?, detail?}` through the same ordering check as a push, including after a stale press. Private `detail` is the opened object `{v: 1, ask?, doing?, wait?}` over the signed-in connection. A wait always includes `until` in Unix seconds and `detail.wait.id`, with `now: false` when it cannot be tried early. An idle conversation returns `{state: "gone", rev}`. If Murmur cannot tell, it omits `live`. This includes an idle reading while the server is still checking an unexpired wait after a restart. A verified active turn takes precedence straight away.

**Which decision.** A key is the unpadded base64url SHA-256 of the decision, including its Hermes, conversation, both ids, generation, full arguments, choices, runtime and turn. The server uses the turn start when supplied. Otherwise it reads the dashboard’s `message.start` turn id or the gateway’s admission id on the request. Without evidence of the turn the server withholds answers. Compare it as one string. A correction replaces the old card. The dashboard names its terminal rule in both `pattern_key` and a single `pattern_keys` entry. On the 1.0.3 gateway the server checks the exact rule text and choices against Hermes’s saved step. Exactly one call must still be open, a terminal command matching byte for byte, with its own start in the same turn’s events. An installed plug-in that copies both command and rule text runs inside Hermes and already has Hermes’s powers. A remote MCP server has no such authority. Its calls and questions open Murmur. So do unknown rules, files with accented names and commands outside one line of printable ASCII with single spaces, at most 90 characters and at most 40 between spaces. Leave off the answers if the device itself would clip the line.

When supporting another Hermes, read that release’s `detect_dangerous_command`, including findings outside `DANGEROUS_PATTERNS` (see `shared/terminal-rules.ts`). Compare the exact descriptions and flag spellings, check the request on both transports, then add the release and its named expectations to the table and tests. Keep file guards, plug-in rules and MCP consent out. Until the version is listed its questions open Murmur.

Offer both answers only for `ask.answers` equal to `["once", "deny"]` and authenticate the person first. Echo the opaque `ask.key`. Allow means once. The page checks its pending card and sends the signed-in answer itself. Never send a second answer. Match the reply to the same page, call, action and key, even if a new card has arrived. Only `accepted` confirms the choice. Retire stale controls. On `unreachable` or silence, open the conversation to check. The request can take seven seconds.

On Android, `call(null)` during a call releases that capture owner immediately. On iPhone, keep listening for the end reply after `call(null)`. A late microphone grant can delay it. On silence use the app's own check and stop capture for that call if needed. A removed card alone says nothing about the microphone.

**Which question.** `q` is the first 16 bytes of SHA-256 over UTF-8 `murmur-live-q-1 ` (including the space) followed by the exact decision key, encoded as 22 unpadded base64url characters. Look beside `rev` on a live update or in an ordinary note’s data. The encrypted note also carries `agent`, the owner’s name for that Hermes. A match keeps the card quiet. A different or missing digest clears the answers immediately. Offer them again only from matching private detail.

**Which update wins.** A device registered with `knows: 2` can get a live update and an ordinary note on one subscription. The server takes one decision at a time for each Hermes and conversation. The watcher, timer, registrations, signed reads and button replies use the same queue. Inside it the sender reads the current turn and checks any wait against the last saved question before numbering either update. A late request that no longer agrees gets no number. A held note keeps its number. The number is `live.rev` or `notification.data.rev`, inside the encryption. Compare it only within one Murmur, Hermes and tag. It starts at the server's wall clock in milliseconds. In the same millisecond or after a clock step back it advances by one until the clock catches up. Gaps are normal. Only the highest number is saved in `notifications.json` as a floor after a restart. The numbers tell order, never how long something took.

Keep the greatest accepted number on the phone, even after removal or a restart. An equal or older delivery cannot replace the selection. Matching private detail can still complete the same question without changing the number or sounding again. A reply has a greater number than its accompanying `done` or `gone`. If the end arrives first it clears the live card and the reply can still appear. If the reply arrives first, the end is already old. An end clears only live work. Apple also orders Live Activity updates by the forwarder’s timestamp. The forwarder remembers 10,000 activity tokens in memory. After eviction or a restart, a second update in the same second can have the same timestamp.

A replacement runtime speaks for its own turn. A change without a name can mean a quick answer replaced a failure between looks, with the same number of rows. The watcher checks recent replies and tells each once. The first inventory fixes the row count and time. The watcher can remember an answer by row, time, words and kind only if the first history fits that inventory and no change arrived during the read. A change elsewhere cannot announce that answer. A replacement can use the same row and time. If the first history is unavailable, the watcher keeps the original count and time. A replacement with the same count and no later timestamp can then be indistinguishable from the original. A runtime missing for a look keeps its place for the three-second clock margin. The watcher compares open requests before ending an old one and checks for current work again after reading the reply. Settlements name the Hermes, conversation, outer request and decision. Only acceptance by the sender counts as told. After reading the details, Murmur checks the first open request again, including its method and decision key. If it changed, the old question gets no words, buttons or number. A new turn can change the live card but the ordinary note for a saved answer is still due once, including when Ask next starts immediately. The watcher retries a lost inventory or request lookup once straight away. If it still cannot tell, it checks again on the next look, keeping the original time window. A question that opens and closes between two good readings can pass unseen. This also applies when a question closes, a wait changes or a tab leaves with a note still due elsewhere. A change under the same outer id replaces private detail. A different digest alerts even while the earlier question is open. The original watcher end stays queued until the sender knows whether a forwarder accepted a wait. A modern card follows the retry to its own end. An older one finishes with the original turn.

**Overlapping turns and restarts.** The watcher and answer route compare all runtimes by start time, including idle rows. Ties, missing starts among competitors and incomplete lists cannot authorize an answer. An earlier wait can only retire its own update. Until the saved wait checks out, a signed read can still show an active turn. It omits `live` on idle even if the sender remembers a previous wait that has already ended. The first complete list after restart reconciles saved Android destinations with open turns and verified waits. Only a repeat of a question already delivered to that recipient gets `silent: true`. Each good read checks again for every unconfirmed destination, including a refused wait or withdrawal. It sends what belongs there now until delivery succeeds or the destination is gone. A subscription explicitly closed still owes just its withdrawal, even after a restart.

For a delivered Apple wait, Murmur saves a SHA-256 digest of the Hermes id, tag and update address together, and the expiry. It keeps up to 64 such records. The address and key stay in memory. If the same activity registers again after a restart and the wait has been cancelled, it gets `gone` even if cancellation beat restoration of the wait. A later successful delivery clears the record.

Settled approvals stay closed in the page for that Hermes, conversation, request and generation even after the card disappears. A settlement without generation closes the open occurrence or the first one replayed. The stage and voice stay plain until the local choice and the signed read agree on a card. If a newer revision then disagrees, the stage drops the card and the voice stops using it. A cue already heard cannot be recalled. A late read for an earlier set of cards cannot put it back. Clarifications and masked requests participate in the same order as commands.

<a id="kept-questions"></a>

**Kept questions.** Each wait has an opaque `id` (16 random bytes in unpadded base64url). It lasts across restarts. Even another wait for the same question at the same time has a new id. Keeping one returns `{ok, id, now?: false}`. A signed-in `GET /murmur/ask-again` lists `{held: [{profile, chat, row, at, id, now?: false}]}`, with `at` in milliseconds.

A phone sends `{chat, id}` from the card on both requests, signed in through the relay with `x-murmur-hermes` set to the card's Hermes. `chat` is everything after `murmur:chat:` in the tag. `POST /murmur/ask-again/now` asks early through the same checks as the timer. An `accepted` result means Hermes took the question. A changed or missing wait is `stale`, and `unreachable` means to check GET again. The same body at `/murmur/ask-again/cancel` also retains `ok` for older pages. Only `cancelled` succeeds. A claimed wait is `tooLate` and a missing or changed one is `stale`. Pages can still send `{chat, at}` or cancel with `{chat}`. A supplied id always takes precedence.

On either connection Murmur keeps the row and a hash of its words and reads the end again after resuming. A wait saved before the update gets its hash on the first read that finds its row still last. On both a new wait and a restart, that first look only identifies the question. The sender checks the row and words again and requires an idle turn before installing the timer. The id order must agree with the timestamps. The gateway must resume the held conversation and match its revision and generation before rewinding. On the gateway, Try now takes two extra reads to check the same wait before and after resume so the rewind cannot cut a newer question. A history read gets the same ten seconds as on the timer. Only an unavailable read is tried again, up to three attempts in all on each side of resume. It never repeats the rewind. A missing session id is retried. Every completion must agree with the id sent, the receipt and any saved row we can read. Completions that beat the receipt are checked together before any can release the words. The server pages back to the named row. A matching row or a later completion never overrides disputed words or an explicit id mismatch. A refused rewind leaves the original question alone. For a dashboard without either identifier, the reported row must match the first saved question after the cut. On the dashboard a second writer can still add a message between that last read and the submit and have it cut away. A dashboard wait has `now: false`, carried in `wait: {id, now: false}` on the bridge and in the private detail. A phone offers Cancel alone for it. Asking early through the server there returns `stale` and leaves the timer in place. On the page Try now is available on either transport. It cancels the dashboard wait and asks from the page, or starts the gateway turn while the server claims the wait. Cancel takes effect on the page immediately, even before the hold returns its id. The page keeps waits by Hermes, profile and conversation.

**A lost reply to Hold, Cancel or Try now.** The page sends a fresh `Murmur-Operation` header for each tap. It asks for `Prefer: return=minimal` so Cancel and Try now can return the receipt without waiting for a live reading the page does not use. Without that preference the phone still gets the current selection when it can be verified. A GET of the kept questions with that header waits for the operation and returns its `outcome` alongside `held`. If the request was lost and that read finds no outcome and no change to the wait, the page repeats the POST once with the same id and body. After eight seconds with no answer, it reads the list without the operation header so that it can show the current wait or the original note while the write continues. Its own receipt still counts when it arrives. A slow connection can take a hold past the reset time before the server can keep it. The server retains up to 1,024 recent outcomes for five minutes. A verified hold also keeps its operation on disk. A replacement wait gets a new id. A pending Cancel follows only the original receipt. On the dashboard the page waits for confirmed cancellation before sending. On the gateway it retries a failed resume without submitting again. If the submit receipt goes missing, a completed turn with the same submission id and words can confirm the press. A conflicting receipt or completion rules this out. If the outcome remains uncertain the page checks the kept questions and reads the conversation again when the wait has gone. If that brings back the saved answer, the page shows it without a failure notice. A reply can arrive before the press returns. A complete history replaces the old question even when the page already has the new reply. Dashboard Try now can still show the earlier error after Hermes saved the answer and the submit response was lost. The dashboard supplies no submission id to check.

Before a rewind, Murmur moves the question to `recovery` in the owner-only `DATA_DIR/ask-again.json`. If the new row cannot be confirmed, a signed-in page looking at that conversation asks for the words with `POST /murmur/ask-again/recover` and `{profile, chat}` on the same Hermes. Murmur waits for Hermes to be idle and checks the history back to the cut. A question already there is forgotten. Otherwise the page gets `{question: {key, row, text, submission?}}`. It writes the words and a receipt to a separate outbox slot and verifies the write before acknowledging (with no space the copy stays on the server). It adds `key`, `row`, the SHA-256 `hash` of the words and its own `receipt` to the request at `/murmur/ask-again/taken`. Only the winning receipt gets `{ok: true}`, even if the answer was lost and the page has to check again. The server forgets the words and keeps a scoped receipt hash, row, text hash and submission id if known. A repeat checks saved history again (503 means keep the receipt and retry). Without a submission id, the first user message at or after the cut is the best evidence available. Independent identical words there cannot be distinguished. Showing the draft leaves it in the separate slot. Before an edit or a regenerate the page gives the send an id and tries to save the words and id together. A full store leaves them on the open page. A plain retry keeps that id. With or without a saved copy, Try again uses any receipt already in hand and otherwise sends immediately under the same id, without a second rewind. Closing the page after a successful cut and failed send, before tapping Try again, can lose those words if storage was full. On losing the receipt the page looks for the id and the full saved words in the background. Each page of history gets the usual 30 seconds. Only automatic checks share a lock across tabs. A tap can go ahead during a check. The check leaves the send alone. A match brings the saved turn and its answer onto the page together before the copy is released. An unavailable history leaves automatic recovery for later. Other turns come in ahead of it. Once the page sees the saved turn or Hermes accepts the plain send, the page removes the draft and repeats the acknowledgement with `shown: true` to remove the record. If that last request never arrives the record remains so an interrupted handoff never expires. The page shows the same unsent message and Try again as after an edit that didn't go. Murmur never resends it on its own.

**Limits of a late read.** Clock skew at startup can make an old answer look new, and a replacement at the inventory cutoff can pass unseen. The delivery tests allow specific changes of order and omissions when a read spans two steps, including a question already closed or a missed idle poll between replies.

A delayed completion crossing an idle resume can briefly put the previous reply under Ask next until history catches up. A tap can beat proof of a previous send and repeat the submit with the same id. If both confirmation and the page’s catch-up fail after a lost receipt, the old error can remain until the next successful read.

On screen, the feature is **Devices** (Settings › Devices), a connected phone or tablet is **a device** (or "this iPhone", "this phone", "this tablet"), and what's scanned or pasted is **a code**. ("Anywhere" is used internally in code and docs; the name of the library underneath is never shown.)

## What's been tried

Automated, with no simulator:

```sh
npx tsc -b && npx vitest run && npm run build     # the web app, the server, the forwarder
npm run ios:shell && npm run android:shell        # the app's own page, built into each app
cd ios/MurmurKit && swift test                    # the iPhone relay
cd android && ./gradlew -p relay test             # the Android relay (needs JDK 21)
cd android && ./gradlew :app:testDebugUnitTest :app:lintDebug   # needs the Android SDK, platform 37
```

By hand, in iOS 27 simulators (iPhone, iPad, a folding iPhone) and Android 17 emulators (phone, Fold, tablet, 16 KB pages), light and dark, with and without reduced motion:

- The first run from a fresh install to Home, on every one of them.
- Chat with streamed replies, calls, dictation's permission, downloads, share, photo upload.
- Pairing by one-time code (scanned by the Android emulator's camera, pasted, and opened by link), reconnecting across network changes, and being removed from Settings › Devices.
- Notifications on the iPhone simulator through the forwarder's simulator mode, both Live Activities, and Android notifications via debug adb delivery (`DebugNotes`).
- Opening with no blank frame, on slow servers too.

In paired iPhone and Apple Watch simulators, the watch showed the main agent, opened recent replies and sent a question through the phone. The answer came back in the new chat. The unsigned test build used a local sample agent and the direct carrier in MurmurKit. The watch also showed what to do without a connection or an agent.

For [watch calls](IOS.md#a-call-on-the-watch), a paired watchOS 27.2 and iOS 27.2 simulator ran the native audio session, live messages, phone relay, Murmur server and watch player. An unsigned test copy used the direct carrier. Two recorded samples stood in for a person at the microphone. A local sample agent matched the received sound to the two known questions and returned prerecorded speech. It kept both turns in one chat. From the end of capture to starting playback took 2.91 s and 1.81 s respectively, including a 100 ms sample answer. With another app in front on the iPhone, a second run took 4.63 s and 4.04 s. This measures the simulator path. Speech recognition, an actual agent and the radio will change it. Also tried the tap to finish, the current step, mute, a long answer, a question for the phone, the red button, the agent’s goodbye and shutting the phone down mid-call.

Separately, a request through the watch route reached the packaged Hermes 1.0.2 with its local voice enabled. Hermes transcribed a spoken Spanish question, queued the turn, saved the chat and returned spoken audio. Only the answer itself was scripted in that check.

## What hasn't

Each list of what only a device shows is in [`IOS.md`](IOS.md#what-only-a-device-shows) and [`ANDROID.md`](ANDROID.md#what-only-a-device-shows). The ones that matter most:

- Anything at all on a physical phone or tablet.
- iOS's Local Network prompt and Android 17's `ACCESS_LOCAL_NETWORK` prompt for direct Wi-Fi connections on a real LAN.
- Apple Watch dictation, calls with the wrist down, speaker and headphone routing, waking a sleeping iPhone, Bluetooth timing, opening from the watch face and notification mirroring on a real pair.
- A call with the iPhone app off the screen. The mechanism is in place; the Simulator can't show it.
- Real Apple APNs and Google FCM notifications: decryption on the device, a tap opening the right chat, and an iOS Live Activity updated by a push.
- Anywhere over mobile data and through relays, from a real phone.
- Android 10 to 16 (only 17 was run), and a release build on a retail phone.
- Store builds, signing and review.

## Before either ships

- [ ] Run both on real devices and work through the lists above.
- [ ] Signing: an Apple developer team, the identifiers `com.umbrel.murmur`, `.notifications`, `.live`, `.watch` and `.watch.widgets`, the app group `group.com.umbrel.murmur`, and the push and Live Activity capabilities. An Android signing key, and a last look at the application id.
- [x] The forwarder runs at `https://murmur-push.umbrel.com` with an Apple push key, and `ios/Murmur/Info.plist` (`MurmurPushURL`) points at it. Still to do: configure the Firebase project values for Android builds (`MURMUR_PUSH_URL`, `MURMUR_FCM_*`) and the forwarder's FCM service account (`FCM_KEY`), and confirm delivery on real iPhone and Android devices.
- [x] Relay servers: Umbrel's own three, which carry only for Murmur (gate/README.md). Before release, pair a real phone away from home through each.
- [ ] Store listings, review notes (background audio is for voice calls with an agent on both the phone and [the watch](IOS.md#a-call-on-the-watch)) and a last check of `ios/Murmur/PrivacyInfo.xcprivacy` against what shipped.

Built, with gaps:

- [ ] Android notifications are built through Firebase Cloud Messaging (`firebase-messaging`, `Notifications.kt`, `push/fcm.ts`), waiting on Firebase project build values and real-device testing.
- [ ] iPhone notifications don't yet catch up on notes missed while the phone was off.
- [ ] The iPhone app doesn't yet give Anywhere the device's own name (Android does).
- [ ] An Android phone's own camera app opening a `murmur://` code was never confirmed. The scanner inside the app works.
- [ ] Android: the page reloading itself isn't seen by the app (the page guards against the stale clock itself).

Both apps offer **Call my agent** when you hold the icon. On iPhone the same call is in [Shortcuts](IOS.md#call-my-agent). On Android you can [pin it to the Home screen](ANDROID.md#call-my-agent).

Sharing into Murmur from other apps and Home Screen widgets are still to come.

## Working on them

`IOS.md` and `ANDROID.md` each have a Develop section, and [`DEVICES.md`](DEVICES.md) has how to see a change on every device without any of it here. What they don't say:

- **Tools.** The iPhone app requires Xcode 27.1+ (built with Xcode 27.2 against iOS 27) for its folding-phone window-shape SDK calls, so an older Xcode won't build it. Android wants JDK 21 and the SDK's platform 37 (Gradle 9.9, Kotlin 2.5, both through the wrapper).
- **Build the app's own page first**: `npm run ios:shell`, `npm run android:shell`. Both outputs are ignored by git.
- **Use builds, not the Vite dev server,** behind the app's relay: dev hangs on the loading mark there.
- **One port.** Two simulators, or a simulator and `murmur-relay`, both want 28687. The second takes the next port, where its page has other storage.
- **Two emulators at once** need `adb -s`.
- **Edit `Info.plist` as text.** `PlistBuddy` rewrites it and drops its comments.
- **The Xcode project is written by hand** (`project.pbxproj`, synchronized folders). There's no generator to run.
- **The Simulator** never shows the Local Network question, ends a web view's microphone when the app leaves the screen, can't be sent a Live Activity push, starts no notification extension for `simctl push`, and remembers the notifications answer across an uninstall.

Switches, in debug builds only:

| | |
|---|---|
| `MURMUR_PUSH=https://…` | iOS: the forwarder's address, without editing `Info.plist` |
| `MURMUR_HOLD` | iOS: keeps the relay up with the app away, as a call does |
| `MURMUR_LOOPBACK_OPEN` | iOS: lets the web view open the device's other ports during local debugging |
| `--es fold vertical\|horizontal\|none` | Android: a fold, on a device without one |
| `?native=ios\|android` | In a browser: Murmur with a made-up bridge |
| `/native.html?mock=…` | In a browser: the app's own page against made-up answers |

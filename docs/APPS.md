# Murmur's apps: where they stand

Murmur has an app for iPhone and iPad (`ios/`) and one for Android (`android/`). This page is the map: the one idea behind both, why each big decision went the way it did, what has and hasn't been tried, and what's left before either reaches a store. How each piece works is in [`IOS.md`](IOS.md), [`ANDROID.md`](ANDROID.md), [`ANYWHERE.md`](ANYWHERE.md) and [`../push/README.md`](../push/README.md); this page doesn't repeat them.

**Neither app has been released, and neither has run on a physical device.** Everything below was built and checked in simulators and emulators.

## The one idea

The app is a window onto the person's own Murmur. It shows the same web app their server serves to a browser, at the version their server runs, so nothing of Murmur's interface is written twice and a Murmur update reaches every phone the moment the server has it. The app and the server update on separate schedules, so the bridge between them (`window.murmurNative`, `src/lib/native.ts`) only ever grows, and the page checks for each part before using it.

A small relay inside the app puts that Murmur on an address of the device's own, `http://127.0.0.1:28687`, and the web view opens that. It's the arrangement the desktop app has, with the server at the far end of the network.

## Why it's built this way

| Decision | Why |
|---|---|
| A web view on a relay inside the app | Measured, three ways. A plain-http address on the home network isn't a secure context: no microphone, clipboard, share or crypto, so no calls or dictation. A custom URL scheme is secure, but uploads arrive empty, `document.cookie` is missing and WebSockets carry no cookies. An address on the device itself is secure and everything works as it does in a browser |
| The relay has no dependencies and builds for the Mac (`ios/MurmurKit`) | The hardest code is unit-tested with `swift test`, no simulator. The library Anywhere uses stays in the app, behind a `Carrier` protocol |
| Android's relay is a plain Kotlin twin (`android/relay`) | Tested the same way, with `./gradlew -p relay test`. Writing it twice found three real faults in the first one |
| Android uses Views: no Compose, AppCompat or Material | The app is one web view and a cover. Fewer things to keep current |
| The first-run screens and the code scanner are web pages (`src/features/native/`) | One design on both platforms, in Murmur's own language, and they can be worked on in a browser at `/native.html` |
| Fades on those pages are CSS, never the motion library | In WebKit a library fade can start a frame late and blink |
| One code reader everywhere (`qr`) | A web view's own `BarcodeDetector` claims to read these codes on some devices and reads nothing |
| Each permission is asked when its reason is on screen | Notifications once Home is showing, the camera when the scanner opens, the microphone at the first call, and on Android 17 the local network once after notifications (on iOS it is triggered passively when direct Wi-Fi is tried) |
| One way to connect, at home and away | A one-time code from Settings › Devices › Add a device (scanned, pasted, or opened as a link), encrypted end to end over iroh everywhere — no LAN discovery or separate home setup |
| A code's link never silently swaps a chosen Murmur or dials an unknown relay | Any page or message can open such a link, so the app asks first whenever it targets another Murmur or carries a custom relay, with keeping as the main button |
| iPhone and Android notifications go through a forwarder (`push/`) | Apple (APNs) and Google (FCM) only take an app's notifications from its developer. The forwarder passes on RFC 8291 encrypted notes it can't read and keeps nothing |
| A Live Activity update carries one word | iOS reads that update itself, so it can't be encrypted for the app. Nothing of a chat travels in it |
| The forwarder answers a bad signature with 400, not 401 | Murmur's server forgets a device after three 401s or 403s, and one misconfigured forwarder must not make every Murmur forget every phone |
| The two-pane layout starts at 840 px | An unfolded phone gets it |
| On a folded-out phone, screens that take over (a call, a photo) put their controls in the strip beside the camera | The strip is otherwise wasted there |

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

## What hasn't

Each list of what only a device shows is in [`IOS.md`](IOS.md#what-only-a-device-shows) and [`ANDROID.md`](ANDROID.md#what-only-a-device-shows). The ones that matter most:

- Anything at all on a physical phone or tablet.
- iOS's Local Network prompt and Android 17's `ACCESS_LOCAL_NETWORK` prompt for direct Wi-Fi connections on a real LAN.
- A call with the iPhone app off the screen. The mechanism is in place; the Simulator can't show it.
- Real Apple APNs and Google FCM notifications: decryption on the device, a tap opening the right chat, and an iOS Live Activity updated by a push.
- Anywhere over mobile data and through relays, from a real phone.
- Android 10 to 16 (only 17 was run), and a release build on a retail phone.
- Store builds, signing and review.

## Before either ships

- [ ] Run both on real devices and work through the lists above.
- [ ] Signing: an Apple developer team, the identifiers `com.umbrel.murmur`, `.notifications` and `.live`, the app group `group.com.umbrel.murmur`, and the push and Live Activity capabilities. An Android signing key, and a last look at the application id.
- [x] The forwarder runs at `https://murmur-push.umbrel.com` with an Apple push key, and `ios/Murmur/Info.plist` (`MurmurPushURL`) points at it. Still to do: configure the Firebase project values for Android builds (`MURMUR_PUSH_URL`, `MURMUR_FCM_*`) and the forwarder's FCM service account (`FCM_KEY`), and confirm delivery on real iPhone and Android devices.
- [x] Relay servers: Umbrel's own three, which carry only for Murmur (gate/README.md). Before release, pair a real phone away from home through each.
- [ ] Store listings, review notes (background audio is for voice calls with an agent) and a last check of `ios/Murmur/PrivacyInfo.xcprivacy` against what shipped.

Built, with gaps:

- [ ] Android notifications are built through Firebase Cloud Messaging (`firebase-messaging`, `Notifications.kt`, `push/fcm.ts`), waiting on Firebase project build values and real-device testing.
- [ ] iPhone notifications don't yet catch up on notes missed while the phone was off.
- [ ] The iPhone app doesn't yet give Anywhere the device's own name (Android does).
- [ ] An Android phone's own camera app opening a `murmur://` code was never confirmed. The scanner inside the app works.
- [ ] Android: the page reloading itself isn't seen by the app (the page guards against the stale clock itself).

Not started: sharing into Murmur from other apps, Siri and Shortcuts, widgets.

## Working on them

`IOS.md` and `ANDROID.md` each have a Develop section. What they don't say:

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

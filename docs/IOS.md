# Murmur for iPhone and iPad

Murmur's iOS app is a small native app that shows the person's own Murmur: the same web app their server serves in a browser, in a web view, with the few things only a native app can do around it. Nothing of Murmur's interface is written twice, and the app always shows exactly the version its server runs.

- **The page comes from the person's Murmur**, on their Umbrel or wherever it runs, never from the App Store build. A Murmur update reaches iPhones the moment the server has it.
- **A relay inside the app puts that Murmur on a local address**, `http://127.0.0.1:28687`. A web view only gives a page the microphone, the clipboard and the share sheet in a secure context. At home a Murmur is plain http, or on an Umbrel HTTPS with a certificate from the Umbrel's own authority, which no phone trusts by itself. A page from the device itself is always secure, so Calls, dictation, Copy and Share work on a home network with nothing to set up. It's the desktop app's arrangement, with the server at the other end of the network instead of inside the app.
- **To an Umbrel, the relay speaks HTTPS**, trusting that Umbrel's own authority and nothing else, so a sign-in and the chats don't cross the Wi-Fi in the clear.
- **Murmur always opens.** The relay keeps the app itself on the device and opens it when the server doesn't answer, as the service worker does in a browser, and Murmur's own "out of reach" takes over from there.
- **The app's own first screens** (the welcome, finding a Murmur, scanning its code, entering an address, "can't reach") are built from the web app's components and bundled with the app.

The code lives in `ios/` and `src/`:

| | |
|---|---|
| `ios/MurmurKit/` | A Swift package with no dependencies: the relay, the kept copy of the app, and finding a Murmur. It builds for macOS too, so its tests run with `swift test` |
| `ios/Murmur/` | The app: the window, the web view, the bridge, links, downloads, sign-in |
| `ios/Murmur.xcodeproj` | The Xcode project. Its folders are synchronized, so adding a file to `ios/Murmur/` adds it to the app |
| `ios/MurmurNotifications/` | The extension that opens a notification on the phone (Notifications) |
| `ios/MurmurLive/`, `ios/Shared/` | The Dynamic Island and the Lock Screen: a call, and an agent at work |
| `ios/Shell/` | The app's own page, built by `npm run ios:shell` (generated, gitignored) |
| `src/features/native/`, `native.html` | That page's source |
| `src/lib/native.ts` | The web app's side of the bridge |
| `dev/fake-gateway.ts` | A pretend umbrelOS sign-in in front of a Murmur, for working on sign-in without an Umbrel |

## How a request travels

```
web view ── http://127.0.0.1:28687/… ──▶ relay ──▶ http://umbrel.local:18793/… (the person's Murmur)
                                           │
                                           ├─ /__app/…        the app's own page and its API (Shell.swift)
                                           └─ the app's files, kept on the device (Kept.swift)
```

The relay (`Relay.swift`, `Exchange.swift`) passes bytes along and never parses a body, so uploads, streamed replies and the live connection behave as they do in a browser. It changes only what names an address:

| Going to Murmur | |
|---|---|
| `Host` | Murmur's own |
| `Origin`, `Referer` | The local address becomes Murmur's, so Murmur's own cross-site check (`server/http.ts`) sees its own page. Any other origin is left as it is, and Murmur refuses it |
| `Cookie` | The app's own cookie is taken off. Sign-in cookies the relay holds are added |
| `Connection` | `close`, except for an upgrade: one request to a connection |

| Coming back | |
|---|---|
| `Set-Cookie` | `Domain` and `Secure` are dropped, since the page is at a plain local address. A `__Host-` or `__Secure-` cookie, which only a secure origin may hold, is held by the relay instead and sent back with every request |
| `Location` | A redirect to Murmur's own address stays on the local one. Any other goes where it says |
| `Strict-Transport-Security`, `Alt-Svc` | Dropped: promises about Murmur's address that mean nothing at this one |

Everything is Network.framework. App Transport Security doesn't sit in front of it, so a Murmur on plain http needs no exception for the relay. The exceptions in `Info.plist` are for the one page the web view loads from elsewhere: a sign-in page in front of someone's Murmur.

### An Umbrel's own HTTPS

umbrelOS answers on every app's port over HTTPS as well as plain http, with a certificate from an authority each Umbrel makes for itself, and says what that authority is at `GET /trpc/system.localHttpsIdentity` on its own page's port. When the app finds a Murmur on an Umbrel (`Probe.look` in `Find.swift`), it asks for the authority once, checks that Murmur answers over HTTPS under it, and remembers it for that Umbrel alone (`Trust.swift`). From then on:

- The relay dials `https://`, and accepts only certificates that authority issued, at whatever address the Umbrel is reached by. The authority is never installed for the rest of the device.
- The sign-in page, which the web view loads from the Umbrel itself, is trusted the same way and for that host only (`WebScreen.swift`).
- umbrelOS's HTTPS sign-in cookie is `__Host-`, which a page at a plain local address can't hold, so the relay holds it.

The first asking is on trust: it's over plain http, at the moment the person chooses that Umbrel on their own network. After it, something answering at the Umbrel's address with any other certificate gets nothing. An Umbrel whose certificate was reset (umbrelOS's Reset certificate) is told apart from one that isn't answering: the app's own page says it can't confirm this is their Umbrel, and **Connect again** asks for the authority afresh, which is how the person says the new one is theirs.

A Murmur that isn't on an Umbrel is reached as its address says: plain http, or HTTPS with a certificate the device already trusts.

### Only the app's own web view

Another app, or a page in Safari, can reach a local port while Murmur is open. So every request must carry a cookie that only the app's web view has (`murmur_app`), made new each launch, and must have been asked for by a local name (`127.0.0.1` or `localhost`, which stops another site pointing its own name at the device). It's what the desktop app's server does with its header (`requireHeader` in `server/app.ts`).

Two addresses are let through without the cookie, because Murmur's server keeps them public for the same reason (`server/oauth-return.ts`, `server/sso.ts`): where an app's sign-in comes back (`GET /hermes/api/mcp/oauth/callback/<app>`) and where a single sign-on to Hermes comes back (`GET /murmur/sign-in/return`). They often arrive in Safari's own view. The relay matches them exactly as the server does, takes no body with them, and refuses anything deeper, so the sign-in it holds for the person is never lent to another address.

### The kept copy

`Kept.swift` reads what a build is made of from the same place the service worker does (`const SHELL = {…}` in `/sw.js`, written by `vite.config.ts`), fetches every file, then the page, and only then makes that build the kept one. After that:

- A file of the kept build is answered from the device.
- A screen is asked of Murmur first. If no answer comes within three seconds, or something in front of Murmur answers 502, 503 or 504, the kept page opens, marked `Server-Timing: murmur-kept` so the page knows from its first moment that it's on its own (`src/lib/keep-app.ts`).
- Hermes and Murmur's server (`/hermes`, `/murmur`) are never answered from the device. When Murmur is away those requests get no answer at all, as from a server that's down, which is what the page's own "out of reach" listens for (`src/state/reach.ts`).

Keep `public/sw.js` and `Kept.swift` in step: they are the same promise on two platforms.

### Signing in

Murmur's own password (`MURMUR_PASSWORD`) is Murmur's own screen, through the relay like everything else.

A sign-in in front of Murmur, which is umbrelOS's on an Umbrel, happens on its own page:

1. The page asks for Murmur and umbrelOS answers with a redirect to its sign-in page, at another address. The web view goes there, and the app shows whose page it is in a bar above it, with Cancel.
2. After signing in, umbrelOS sends the web view back to Murmur's own address with its cookie set.
3. The app catches that navigation (`WebScreen.swift`), hands the cookies for that host to the relay (`Relay.adopt`), and opens Murmur at the local address instead. The relay sends them with every request from then on, and keeps them in the app's own storage.

When that session runs out, Murmur's calls start being redirected to the sign-in page. The relay notices the first one (`onSignedOut`) and the app loads the page again, which leads through the sign-in.

Nothing here is umbrelOS's API: it works the same for any sign-in page that ends back at Murmur's address.

### One Murmur, its own storage

The app opens one Murmur. Each Murmur, and the app's own page, has a web view storage of its own (`WKWebsiteDataStore(forIdentifier:)`, named from the Murmur's address), so chats kept on the device, drafts and sign-ins never meet another's. Forgetting a Murmur removes its storage.

Going to `/__app/` from Murmur (Settings does) brings the app's own page up over it, in a web view of its own, and leaving it takes it back down: Murmur underneath is as it was. Connecting to a different Murmur there is the one thing that replaces it. That is all the "navigation" the app has.

### Never a blank moment

A web view takes a moment to start and a page a moment to draw, and neither is ever shown empty (`AppModel`, `Cover` in `MurmurApp.swift`).

- **The first frame is Murmur's colour**, and a page comes in over it once it has drawn. A quick load shows nothing else; a slow one sees the mark rise in, 0.35 seconds in.
- **Drawn means painted.** Something in `#root` isn't yet something on the screen: WebKit holds a new page back until it has enough to show, and a loading screen that's one small mark isn't enough for a while. So the bridge waits for the page's first paint of anything real (`first-contentful-paint`), and the colour lifts onto a page that's there. A page that never paints is shown anyway a moment after it has loaded.
- **The app's mark and the page's are one mark.** Murmur's own splash draws the same mark in the same place while it finds out where things stand (`src/ui/splash.tsx`). The app tells the page when the wait began (`coveredSince` on the bridge, set again each time Murmur's page is about to load), and both rise on that clock by the same numbers (`.splash-mark` in `src/styles.css`, `Cover` in `MurmurApp.swift`), so whenever the colour lifts the mark is exactly where it was. On a folding iPhone part open, both stand on one page, never across the fold: the right page like a book, the half that stands like a laptop. A Murmur from before this starts its own rise afresh.
- **A Murmur chosen on the app's own page starts loading under it at once**, while the button turns to a check and the lockup hops. By the time that page is done with, Murmur has usually drawn and the page gives way to it; if it hasn't, the colour covers the rest of the wait, on the clock of that loading.
- **The app's own page, opened over Murmur, rises once it has drawn.** Until then Murmur stays as it is. With Reduce Motion it fades in and out instead.
- A page that never says it has drawn (it couldn't load) is shown anyway after a moment, so the colour is never stuck.

### Links, new windows and downloads

- A link someone taps to another site opens over the app, in Safari's own view. A page that sends the web view on by itself stays in it: that's a sign-in on its way through.
- A window the page opens (`window.open`, `target="_blank"`) has nowhere to be. The page is handed a web view nobody sees, so the window it holds is real (a sign-in is often opened empty at the tap, sent on a moment later, and asked after), and wherever that window is sent opens in Safari's view. Closing the view closes the windows.
- A file to save goes to the share sheet. Murmur's own Save and Download already use `navigator.share` there, which a secure page has.
- An alert or a confirm from the page is the system's.

## The bridge

`window.murmurNative` is all the page can ask of the app, and `<html data-native="ios">` is set before the first paint. `src/lib/native.ts` is the page's side.

```ts
window.murmurNative = {
  platform: 'ios',
  version: '0.1.0',                           // the app's
  haptic(kind: 'tick' | 'success' | 'warning'): void,
  openSettings(): void,                       // iOS Settings on Murmur's page (to allow Local Network)
  address: 'http://umbrel.local:18793',       // where the person's Murmur is, as a browser would open it
  coveredSince: 1796700000000,                // when the wait for this page began: the clock its splash keeps (Never a blank moment)
  whole(): void,                              // "I lay myself out by the shape of the window": see below
  settled(): void,                            // "Murmur itself is on screen": the app's moment to ask about notifications
  camera: true,                               // on the app's own page only: it may use the camera, to scan a code
  anywhere: { id: '9eb8…5cd7' },              // this device's own id, as a Murmur's Settings › Anywhere lists it
  notifications: {                            // only in a build that has a forwarder to use: see Notifications
    permission(): Promise<'default' | 'granted' | 'denied'>,
    request(): Promise<'default' | 'granted' | 'denied'>,
    subscribe(key: string): Promise<{ endpoint: string; keys: { p256dh: string; auth: string } } | null>,
  },
  call(now: NativeCall | null): void,         // the call that's on, for the Dynamic Island: see below
  working(now: NativeWork[]): void,           // the chats with an agent at work, there too; only with a forwarder
}
```

`address` is for whatever the page works out from where Murmur lives, since its own address is the phone's: which Umbrel a card's arrow opens, whether a Hermes is "on this computer" (`home()` in `src/lib/native.ts`). It's the plain address even when the relay speaks HTTPS to an Umbrel, because the links it's used for open in Safari, which doesn't trust the Umbrel's authority. The app's own page doesn't have it.

The app and a person's Murmur update on their own schedules, so:

- **The bridge only grows.** Nothing is ever removed or changed in meaning.
- **The page feature-detects every part**, as it does with the desktop bridge, and behaves as in a browser without it.
- **The app asks nothing of the page.** It follows the page's theme and text size (it watches `data-theme` and `data-text-size`, and sets them on its own page, which has storage of its own), knows the page has drawn (it watches `#root`), and tells an older Murmur that it's an installed app (`navigator.standalone`). A Murmur from before the iPhone app existed works in it as it does from the Home Screen, plus the microphone, Copy, Share and opening offline.

One more thing is handed over as style rather than script: the device's text size (Settings › Display & Brightness › Text Size) is set on `<html>` as `--device-text-scale`, which `src/styles.css` multiplies into the root font size, under Murmur's own Text size. It's what iOS's own body text does at each size (17 points being the usual), up to the largest of the everyday sizes. When it changes while the app is open, the app sets it again and sends the page a `resize`, so whatever was measured at the old size is measured again. A Murmur that doesn't read it stays at its own size.

The app's own page talks to the relay over plain same-origin requests rather than the bridge, so it can be worked on in any browser:

| | |
|---|---|
| `GET /__app/api/state` | `{app, server, reach}`: this device's Murmur, and why the app's page is standing in for it (`unreachable`, `local-network-denied`, `identity-changed`, or null) |
| `POST /__app/api/find` | `{found, denied}`: Murmurs on this network (every Umbrel that advertises `_umbrel._tcp`, and `umbrel.local`, on Murmur's umbrelOS port), with whatever answered inside about three seconds |
| `POST /__app/api/probe` `{address}` | `{found}`, or `422 {error}`: `invalid`, `unreachable`, `not-murmur`, `hermes`, `local-network-denied` |
| `POST /__app/api/connect` `{origin}` | `{ok}`: this device's Murmur from now on |
| `POST /__app/api/forget` | `{ok}` |

## The shape of the window

A page knows its width, its height and the safe areas. On an iPhone that folds (iPhone Duo) a window has more to it, and the app passes the rest on so the page can lay itself out as Apple's own apps do there. `ios/Murmur/Shape.swift` reads it from UIKit (`UIView.reservedRegions`, `UITraitCollection.verticalBarEdge`) each time the web view is laid out, and sets it on `<html>`, before the first paint and again on every change, with a `resize` so whatever was measured is measured again. UIKit doesn't always lay the view out when a region comes or goes (an iPad window's buttons turn up a moment after the window is snapped to a half, and come and go as it's parked at the side of the screen), so the shape is read again a moment after each layout and whenever the window's scene starts or stops being the active one. `src/styles.css` ("The shape of the window") is the page's side.

| On `<html>` | |
|---|---|
| `data-rail="right"` or `"left"` | That side of the screen is where the device stands its camera and clock, and where an app's bar buttons go: the closed phone, and the open one held wide. The safe area on that side (`--edge-right`, `--edge-left`, which the page reads from `env()`) is the room for them |
| `--rail-top` | How far down that side the device's own things come. The page's buttons start below |
| `data-fold="vertical"` or `"horizontal"`, `--fold-start`, `--fold-size` | The fold, while the phone is part open: down the middle held like a book, across it stood like a laptop. Its room iOS asks for either side is included |
| `--corner-left`, `--corner-right`, `--corner-height` | Something over a top corner that the safe area doesn't speak for: a window's own buttons, on an iPad whose apps sit in windows. Only a region inside the window and clear of its top edge counts. UIKit also reports the status bar as one, sometimes where it used to be (across a window that has moved off it, or down the left of a landscape one), and the top safe area already speaks for that |

What the page does with it:

- **Every screen keeps to the column beside the camera's side** (`safe-x`), its colour still edge to edge, and **stands its bar's buttons down that side** under the clock (`Rail` in `src/ui/rail.tsx`): the way back first, then the rest, with Settings at the foot on Home. Buttons that are words stay in the row, as iOS keeps them. A sheet's own buttons stay on the sheet and the sidebar's over its list.
- **What takes over the whole screen** (a call, a photo, an agent's screen) isn't a page, and its controls are the strip's. A call's three buttons stand at the strip's foot with End last; a viewer's stand under the clock. A picture is fitted beside the device's corner or below it, whichever is bigger (`fitPicture` in `src/lib/shape.ts`), so a landscape photo runs the screen's width under the clock; an agent's screen is fitted clear of the strip's buttons too, since it's tapped on.
- **Part open like a book**, the list takes the left page and what's open the right, meeting at the fold; a sheet rises on the right page as it does on a phone, and a call puts the agent's face on one page and the words on the other. **Like a laptop**, a sheet rises as far as the fold, and a call's face has the half that stands up.
- **Open and held tall**, nothing is at the sides and bars are ordinary rows, under a tall top safe area.

The measurements behind it, from the iPhone Duo simulator (iOS 27.2): closed, 466×678 points with 84 at the right and the camera and clock reaching 174 down; open and wide, 951×669 with 84 at the right, 124 down; open and tall, 669×951 with 82 at the top and nothing at the sides; the fold 40 points across the middle (455.5 to 495.5) in either direction.

**A Murmur that doesn't know any of this is still safe.** The page says it lays itself out by the shape (`murmurNative.whole()`, called once as it starts), and only then is it given the whole window. Until it has, the app keeps the web view between the safe area's sides, so an older Murmur sits beside the camera and clock as a page in Safari does, with nothing under them. The app remembers which Murmurs say so, so the next launch starts in the right frame.

On an iPhone that doesn't fold, and on an iPad that fills its screen, none of it is set and nothing changes. In an iPad window, the bars leave the window's buttons their corner (`WindowControlsGap` in `src/ui/titlebar.tsx`), as they do in the desktop app. Without a device, `--edge-right`, `--rail-top`, `data-rail` and the rest can be set by hand on `<html>` in any browser to see a screen as a Duo would show it.

## Away from home

At home the relay dials Murmur at its address on the home network. Away from home there's no such address, so the app and Murmur's server each hold a key, and a library that connects two keys (iroh) carries the relay's requests between them: directly where the two networks allow, through one of its makers' relay servers where they don't, encrypted from the phone to Murmur's server either way. `docs/ANYWHERE.md` has the whole feature and the server's half; this is the app's.

- **The library is the app's, not the relay's.** MurmurKit has no dependencies and builds for the Mac's tests as it is. It knows only a `Carrier` that opens a stream of bytes to a Murmur by its id (`Anywhere.swift`), and its `Wire` is a connection on the network or one of those streams. The app brings the carrier (`ios/Murmur/Away.swift`, on the `IrohLib` package, which sets the app's minimum at iOS 17.5). One stream carries one request and its answer, exactly as a connection does at home, so everything above it (cookies, uploads, streamed replies, the live connection, the kept copy) is unchanged.
- **Nothing to set up.** The first time Murmur answers at home, the relay tells its server this device is one to let in and keeps what the server says of itself (`POST /murmur/anywhere/phones`, `Relay.learn`). A Murmur from before it could do this says nothing, and nothing changes.
- **Home first.** With both ways known, a request goes to Murmur's address at home and gets a second and a half to be picked up, which on the home Wi-Fi takes a few milliseconds. When it isn't, the other way takes the request and every one after it at once, and home is tried again quietly every twenty seconds and whenever the network changes, so walking back in the door moves the phone back onto the Wi-Fi unnoticed (`Relay.dial`). Reached the other way, Murmur is named as it knows itself (`Host: localhost:<its port>`), which its own checks of a request's address accept as they stand.
- **A code, for a Murmur the app can't find.** Murmur's Settings › Anywhere › Add a phone shows a code (`murmur://anywhere/…`: the server's id and a secret that works once, for ten minutes). The app scans it itself (below), "Enter an address" takes it in an address's place, and the Camera opens it in the app (the `murmur` link type in `Info.plist`). The app shows the code to that Murmur, which lets the device in, and from then on it's this device's Murmur with no address on any network (`Where.anywhere`, `Relay.introduce`).
- **This device's key** is made once and kept in the app's own folder, unreadable while the phone has never been unlocked. Only its public half, the id, is ever told.

In the Simulator both ends are on the Mac, so the connection is direct and quick. To see the other way take over, put something between the app and a Murmur's address that can be taken away while the Murmur stays up (a port forwarded to it), connect the app through that, and take it away.

### Scanning a code

The scanner is a screen of the app's own page, not a native one, so it is Murmur's on both platforms (`src/features/native/scanner.tsx`). The page uses the camera as any page does (`getUserMedia`) and reads the picture itself, with a small reader in a worker that loads only when the screen opens (`decode.ts`, `read-worker.ts`): the same one on every device, since a web view's own reader can claim to read these codes and read nothing. Nothing is recorded, and the camera is let go the moment the screen is left or the app leaves the front.

The app's part is to let that page, and only that page, have the camera: its own page at the relay's own address, in the main frame. Murmur's page gets the microphone and never the camera; the app's own page gets the camera and never the microphone (`WebScreen.swift`). The bridge says `camera: true` there, which is how the page knows to offer scanning; iOS puts its own question the first time. While the scanner is up the page marks itself dark whatever the theme (`<html data-chrome="dark">`), and the app shows the clock and battery light over it.

## A call goes on when the app leaves the screen

A call with an agent is a phone call: it carries on from the Home Screen, from another app and with the phone locked, and iOS shows its own mark that the microphone is in use. Three things make that so.

- **`UIBackgroundModes: audio`** in `Info.plist`. iOS keeps an app running in the background only while it's listening or speaking, and WebKit reads this same key to decide whether a page's microphone survives its page being hidden (`RealtimeMediaSourceCenter::shouldInterruptAudioOnPageVisibilityChange`): without it the microphone is cut the moment the app leaves the screen. Nothing else is asked of the page: an agent's voice is an `<audio>` element, which WebKit lets start and play with the app away (only video and Web Audio are held back there), and iOS allows it because the microphone already has the audio session going.
- **The relay stays up while the page has the microphone.** Otherwise it comes down a moment after the app leaves the screen, since iOS takes a sleeping app's listening socket back without saying so. The app watches the web view's own `microphoneCaptureState`, so this needs nothing from the page and holds for a Murmur of any age. When the call ends with the app still away, the relay gets the usual moment and then stops (`AppModel.listeningIn`).
- **The page picks the microphone up again** if iOS did take it (another call came in), as it already does in a browser (`revive` in `src/features/talk/recorder-mic.ts`).

App Review allows the audio mode for exactly this, and a submission should say so: voice calls with an agent, which continue in the background.

The Simulator can't show the microphone staying on: its WebKit isn't allowed the status bar mark that a real iPhone shows for a web view recording in the background, and ends the recording instead (`MediaCaptureStatusBarManager` logs "not properly entitled"). What it can show is the rest: launch with `SIMCTL_CHILD_MURMUR_HOLD=1` and the relay stays up with the app away as it does on a call, so the page's connections can be watched outliving the half minute iOS otherwise gives (`lsof -nP -iTCP:28687`), and the call is there, picking the microphone up again, on the way back.

## In the Dynamic Island and on the Lock Screen

Two things of Murmur's go on while the phone is doing something else, and each is a Live Activity (`ios/MurmurLive`, a widget extension; what an activity is made of is in `ios/Shared`, compiled into both). Both are the agent's Buddy, in its colour, doing what the agent is doing: the same poses as the web app's, ported to SwiftUI number for number (`Buddy.swift`, `BuddyPose.swift`). `docs/DESIGN.md` has what each shows.

**A call.** The page says what its call is doing (`murmurNative.call(now)`, `src/features/talk/native-call.ts`: the agent, the state, when it began, whether it's muted, or null once it's over), and the app starts, updates and ends the activity (`Live.swift`). Mute and End there are App Intents; a press comes back to the page as `murmur:call` on `window`, and the page does it, so the page stays the one place a call is run from. A call left over from an app that was quit ends at launch.

**An agent at work.** The page says which chats have an agent working for the person, or waiting on them (`murmurNative.working(now)`, `src/state/native-working.ts`, read as the lists read it). A turn that has been going eight seconds with the app in front gets an activity (iOS lets an app start one only while it's in front, and a quick reply never flashes one), the newest two at most (`Working.swift`). In front, the page's word keeps it right. Off the screen the app is asleep and only a push can change an activity, so:

```
the app ── where this activity is ──▶ Murmur's server ── one word ──▶ the forwarder ──▶ Apple ──▶ the activity
```

- The app tells Murmur's server the activity's push address, through the relay (`POST /murmur/notifications/activities {address, tag}`, `Relay.activity`), and that it's gone when it ends, whatever ended it (`DELETE`). The server keeps these in memory only.
- When the agent asks first, carries on, or finishes, the server posts one word to that address, signed as a notification is: `working`, `asking` or `done` (`sendState` in `server/notifications.ts`). The forwarder turns it into Apple's update (`push/`, `POST /apns-live/<token>`), and accepts nothing else. No name, title or word of a chat ever leaves the home: the activity already has its agent and its chat's title from when it started.
- "Done" stays on the Lock Screen a quarter of an hour unless the person watched it finish. An activity that hears nothing for a quarter of an hour says so ("Open Murmur to see how Scout is doing.") rather than show what may be over.
- A tap opens the chat (`murmur://open?to=…`, a path inside Murmur and nothing else).
- Like notifications, this needs a forwarder: a build without one has no `working` on the bridge and starts nothing. A call needs none.

The Simulator can't be sent a Live Activity push. In a debug build, `notifyutil -p com.umbrel.murmur.debug.live` applies the update in `tmp/live.json` in the app's folder to an activity, decoded exactly as iOS decodes a push (`DebugLive` in `Working.swift`), which is how the pushed states are seen there.

## Notifications

Murmur's server already tells a person's devices what their agents did, with every tab closed (`server/notifications.ts`): each note is encrypted for one device and posted to that device's push address, which a browser gets from its maker's push service. A web view in an app gets no such address, and Apple takes a notification for an app only from whoever holds that app's developer key. So one small shared service stands between, the forwarder (`push/`), and the app signs up exactly as a browser does:

```
Murmur's server ── the note, encrypted for this phone ──▶ the forwarder ──▶ Apple ──▶ the phone, where the app's extension opens it
```

- **The app makes what a browser's subscription has** for each Murmur: a key pair and a secret (`Push.swift` in MurmurKit), kept in a folder the app shares with its notification extension. Its push address is the forwarder's, naming this device's Apple token and which keys to use. The page hands that to Murmur's server as it would a browser's (`subscribe` on the bridge, `src/features/notifications/notifications.ts`), so the server needed no change, and who is told what, and when, is still the server's.
- **The forwarder reads nothing.** It passes the ciphertext to Apple under a notification that says only "Something new from your agents", keeps nothing and logs nothing of anyone's (`push/README.md`).
- **On the phone, the extension opens the note** (`ios/MurmurNotifications`, RFC 8291 in `Push.swift`) and puts its own title and words in place of the general ones. If it can't, the general ones stand. A tap opens the app at the chat the note is about.
- **The question is asked once, when Murmur itself is first on screen**: not on the app's own page, not over the loading mark, not during a first run or while the agents gather. The page says when (`settled` on the bridge, `src/features/onboarding/first-open.ts`), and the app holds the question while the page is anywhere under `/welcome`. A Murmur from before it could say is asked a few seconds after its page has drawn. Allowed, the page signs the device up by itself and Settings › Notifications shows it on; refused, that row says so and leads to iOS's Settings. The app never asks again.
- **A build with no forwarder has none of this.** The forwarder's address is `MurmurPushURL` in `Info.plist`, empty in the repo, or `MURMUR_PUSH` in the environment of a debug build. Without one the bridge has no `notifications`, nothing is asked, and Murmur's Settings has no row.

To work on it in the Simulator, run the forwarder with `MURMUR_PUSH_SIMULATOR=<the simulator's id>`, which hands each note to `xcrun simctl push` in Apple's place. Murmur's server only posts to `https:` addresses, so put https in front of it with a certificate the server is told to trust (`NODE_EXTRA_CA_CERTS`), and launch the app with `SIMCTL_CHILD_MURMUR_PUSH=https://localhost:<port>`. Build without `CODE_SIGNING_ALLOWED=NO`: the app group and the extension need the entitlements Xcode signs in for the Simulator, which it does with no developer team.

## Develop

You need Xcode 16 or newer (the project uses synchronized folders) and Node, as for the rest of Murmur.

```sh
npm run ios:shell                 # builds the app's own page into ios/Shell/
open ios/Murmur.xcodeproj         # then Run, on a simulator
```

Or from the command line:

```sh
xcodebuild -project ios/Murmur.xcodeproj -scheme Murmur -destination 'platform=iOS Simulator,name=iPhone 17' build
```

A simulator shares the Mac's network, so a Murmur you're running with `npm start` is at `localhost:3000` there. Launch with `MURMUR_FIND=localhost:3000` (in the scheme's environment, or `SIMCTL_CHILD_MURMUR_FIND=localhost:3000 xcrun simctl launch …`) and the first screen finds it.

To work on sign-in the way it happens on an Umbrel:

```sh
node dev/fake-gateway.ts --murmur http://localhost:3000    # Murmur behind a pretend umbrelOS sign-in, on :18793
```

Then enter the Mac's address on the network as the address in the app (not `localhost`: the sign-in page would be at another of the device's own ports, which the app's web views never open; a debug build launched with `MURMUR_LOOPBACK_OPEN=1` leaves that off). `GET http://localhost:2000/forget` ends everyone's session, to see the app lead back through signing in. Add `--https` and it answers HTTPS too, with an authority of its own, as an Umbrel does.

To check finding and trusting against a real Umbrel on your network, without signing in to it:

```sh
cd ios/MurmurKit && MURMUR_LIVE_UMBREL=umbrel.local swift test --filter Live
```

### Without a simulator

The relay runs on a Mac, where a browser stands in for the web view:

```sh
cd ios/MurmurKit
swift test                                                     # the relay, the kept copy, finding, the API
MURMUR_FIND=localhost:3000 swift run murmur-relay --shell ../Shell   # then open http://127.0.0.1:28687
```

`murmur-relay` asks for no cookie, so it's for development only. Stop it before running the app in a simulator: they would both want the same port, and the app would take the next one, where its page has other storage.

The app's own page also runs under `npm run dev:web` at `/native.html`, against a pretend relay (`?mock=…`).

## What only a device shows

The simulator can't show these, so they are checked on a phone before a release:

- **A call with the app off the screen** (below): that the agent still hears you and is heard from the Home Screen, another app and the Lock Screen. The Simulator ends a web view's microphone the moment the app leaves the screen.

- Scanning a code with the real camera: iOS's question with its reason, a code read from a screen at arm's length and at an angle, in a dim room, and what the app says after Don't Allow.
- A notification arriving with the app closed: the extension putting the note's own words on it, a tap opening that chat, and Apple's real service in place of the Simulator's stand-in (the Simulator shows the general words, since it starts no extension for a handed-over note).
- An agent at work reaching the Dynamic Island with the app away: Apple delivering "asking" and "done" to a real activity, the island's smallest form beside another app's, and a tap on the Lock Screen's card.
- iOS's Local Network permission: the alert on the first look, the notifications question following it and never over it, and what the app says when either is refused.
- Finding an Umbrel over mDNS on a real network.
- Launch time, and scrolling and keyboard feel at 120 Hz.
- Haptics.

## Not yet

- **Notifications, switched on.** Everything is built (above), and waits on two things only someone with the developer account can give: the forwarder running somewhere with an Apple push key, and its address in the build. A device that was off when several notes came is told the latest only (Apple keeps one), and the app doesn't yet ask Murmur for the ones it missed, as a browser does.
- **An agent at work in the Dynamic Island, switched on.** Built (above), and waiting on the same forwarder and push key.
- **Sharing into Murmur** from other apps (a share extension), Siri and Shortcuts.
- **A Hermes with no Murmur.** The app opens a Murmur. Someone with only a bare Hermes is told so, and how to get Murmur.
- **Signing and the App Store.** The project builds unsigned for the simulator. A release needs a development team, the bundle identifier registered, and a Murmur that App Review can reach.

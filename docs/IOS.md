# Murmur for iPhone, iPad and Apple Watch

Murmur's iOS app is a small native app that shows the person's own Murmur: the same web app their server serves in a browser, in a web view, with the few things only a native app can do around it. Nothing of Murmur's interface is written twice, and the app always shows exactly the version its server runs.

- **The page comes from the person's Murmur**, on their Umbrel or wherever it runs, never from the App Store build. A Murmur update reaches iPhones the moment the server has it.
- **A relay inside the app puts that Murmur on a local address**, `http://127.0.0.1:28687`. A web view needs an address to open, and a Murmur is reached by a key, not at an address (How it reaches Murmur). A web view also only gives a page the microphone, the clipboard and the share sheet in a secure context. A page from the device itself is always secure, so Calls, dictation, Copy and Share work with nothing to set up. It's the desktop app's arrangement, with the server at the other end of a connection instead of inside the app.
- **One way to Murmur, at home and away.** Murmur's server and the app each hold a key, and every request goes between them through a library that connects two keys, encrypted from the phone to Murmur's server. A Murmur comes to be this device's by a code it shows in its Settings.
- **Murmur always opens.** The relay keeps the app itself on the device and opens it when the server doesn't answer, as the service worker does in a browser, and Murmur's own "out of reach" takes over from there.
- **The app's own first screens** (the welcome, where the code is, scanning it, entering it, "can't reach", and the ones that ask for an update) are built from the web app's components and bundled with the app.

The code lives in `ios/` and `src/`:

| | |
|---|---|
| `ios/MurmurKit/` | A Swift package with no dependencies: the relay, the kept copy of the app, and the Murmurs this device knows. It builds for macOS too, so its tests run with `swift test` |
| `ios/Murmur/` | The app: the window, the web view, the bridge, links, downloads, and the way to Murmur (`Away.swift`) |
| `ios/Murmur.xcodeproj` | The Xcode project. Its folders are synchronized, so adding a file to `ios/Murmur/` adds it to the app |
| `ios/MurmurNotifications/` | The extension that opens a notification on the phone (Notifications) |
| `ios/MurmurLive/`, `ios/Shared/` | The Dynamic Island and the Lock Screen: a call, and an agent at work |
| `ios/MurmurWatch/`, `ios/MurmurComplication/` | The Apple Watch app and its circular shortcut |
| `ios/Murmur.icon` | The app icon in layers, one file for iPhone, iPad and Apple Watch. Edit it in Icon Composer (`docs/BRAND.md` says how its layers work); Xcode makes every appearance from it, and flat ones for iOS 17 and 18 |
| `ios/Shell/` | The app's own page, built by `npm run ios:shell` (generated, gitignored) |
| `src/features/native/`, `native.html` | That page's source |
| `src/lib/native.ts` | The web app's side of the bridge |
| `shared/native-app.ts` | How far the app and a Murmur may drift apart (Staying in sync) |

## How a request travels

```
web view ── http://127.0.0.1:28687/… ──▶ relay ── a stream, by key ──▶ Murmur's server ──▶ http://127.0.0.1:<Murmur's port>/…
                                           │      (Away.swift)           (server/anywhere.ts)
                                           ├─ /__app/…        the app's own page and its API (Shell.swift)
                                           └─ the app's files, kept on the device (Kept.swift)
```

The relay (`Relay.swift`, `Exchange.swift`) passes bytes along and never parses a body, so uploads, streamed replies and the live connection behave as they do in a browser. It changes only what names an address:

| Going to Murmur | |
|---|---|
| `Host` | `localhost:<Murmur's port>`, the name Murmur knows itself by on its own machine |
| `Origin`, `Referer` | The local address becomes Murmur's, so Murmur's own cross-site check (`server/http.ts`) sees its own page. Any other origin is left as it is, and Murmur refuses it |
| `Cookie` | The app's own cookie is taken off |
| `Connection` | `close`, except for an upgrade: one request to a stream |

| Coming back | |
|---|---|
| `Set-Cookie` | `Domain` and `Secure` are dropped, since the page is at a plain local address. A `__Host-` or `__Secure-` cookie, which only a secure origin may hold, is dropped: Murmur sets none, and the page couldn't use one |
| `Location` | A redirect to Murmur's own address stays on the local one. Any other goes where it says |
| `Strict-Transport-Security`, `Alt-Svc` | Dropped: promises about Murmur's address that mean nothing at this one |

Everything is Network.framework and the carrier's streams, so App Transport Security doesn't sit in front of the relay.

### Only the app's own web view

Another app, or a page in Safari, can reach a local port while Murmur is open. So every request must carry a cookie that only the app's web view has (`murmur_app`), made new each launch, and must have been asked for by a local name (`127.0.0.1` or `localhost`, which stops another site pointing its own name at the device). It's what the desktop app's server does with its header (`requireHeader` in `server/app.ts`).

Two addresses are let through without the cookie, because Murmur's server keeps them public for the same reason (`server/oauth-return.ts`, `server/sso.ts`): where an app's sign-in comes back (`GET /hermes/api/mcp/oauth/callback/<app>`) and where a single sign-on to Hermes comes back (`GET /murmur/sign-in/return`). They often arrive in Safari's own view. The relay matches them exactly as the server does, takes no body with them, and refuses anything deeper, so the way in to the person's Murmur that this device holds is never lent to another address.

### The kept copy

`Kept.swift` reads what a build is made of from Murmur's shell manifest (`/murmur/shell.json`, falling back to `const SHELL = {…}` in `/sw.js` for older Murmurs, both written by `vite.config.ts`), gets the files six at a time and the page last, and only then makes that build the kept one. It looks two seconds after Murmur's first answer since a page was asked, to that page or to whatever the kept one went on to ask (`Relay.answered`). A phone whose Murmur is always a little late never opens Murmur's own page, and this way it's still only one opening behind an update.

For text files the keeper asks for gzip and takes an uncompressed answer too. Each file is limited to 48 MiB both on the wire and unpacked, and the unpacked build to 100 MiB. It checks the unpacked bytes against the SHA-256 in the manifest. A file already here from the previous build or an interrupted update gets the same check. A match saves a download. Without digests only an interrupted copy of that same build can be resumed. After that:

- A file of the kept build is answered from the device. So is one of the build before it until the next page opens, since the page on screen may be from that one, with parts it hasn't asked for yet.
- A screen is asked of Murmur first. If no answer comes within three seconds (one, when Murmur didn't answer within three the last time), or something in front of Murmur answers 502, 503 or 504, the kept page opens, marked `Server-Timing: murmur-kept` so the page knows from its first moment that it's on its own (`src/lib/keep-app.ts`).
- Hermes and Murmur's server (`/hermes`, `/murmur`) are never answered from the device. When Murmur is away those requests get no answer at all, as from a server that's down, which is what the page's own "out of reach" listens for (`src/state/reach.ts`).

Keep `public/sw.js` and `Kept.swift` in step: they are the same promise on two platforms.

### Signing in

Murmur's own password (`MURMUR_PASSWORD`) is Murmur's own screen, through the relay like everything else. Its cookie lives in the web view, as it would in a browser.

Nothing else stands in front of Murmur on the way. Murmur's server hands each request to its own listener on its own machine (`docs/ANYWHERE.md`), so a sign-in in front of Murmur in a browser, such as umbrelOS's, is never on the app's path.

### Several Murmurs, each its own storage

A device can know several Murmurs, and opens one at a time. The relay keeps them in `murmurs.json` in the app's own folder, by each one's id (its key's public half), with which it opens and where each said it's opened in a browser (`Relay.swift`). Each Murmur, and the app's own page, has a web view storage of its own (`WKWebsiteDataStore(forIdentifier:)`, named from the Murmur's id) and a kept copy of its own (`kept/<id>/`), so chats kept on the device, drafts and sign-ins never meet another's.

- **Opening another** (on the app's own page) takes nothing from the one that was open: going back to it later finds it as it was.
- **A notification** opens the Murmur it came from, when this device knows it: the note says which it was for.
- **Forgetting one** removes its storage, its kept copy, and the keys its notifications are opened with. That Murmur is told this device is no longer one to let in (`DELETE /murmur/anywhere/phones/<this device's id>`), if it can be reached to hear it; forgetting doesn't wait on that. Another the device knows, if there is one, is opened in its place, and with none left the app's own page asks for a code.
- **Removed by that Murmur** (Settings › Devices › Remove, there or on another device), this device finds out on its next request to it, whatever asked: the page loading at launch, a request while it's open, or the first one after coming back to the front. Murmur answers it `403` with `murmur-anywhere: unknown` (ANYWHERE.md, "Who may come in"), never Murmur's own answer, so nothing from it is ever painted. The relay lets go of that Murmur exactly as forgetting does (storage, kept copy, notification keys) but doesn't tell it, since it already knows (`Relay.wasRemoved`, the check in `Exchange.readAnswer`). The request that found out gets the app's own page if it was a page, or no answer at all. The app's own page then says so once, by that Murmur's name: "This iPhone was removed. To open umbrel.local here again, add this iPhone with a new code." With no other Murmur, **Add this iPhone again** goes to Connect to your Murmur. With another, that one is already open underneath, and the page offers **Open studio.local** first, with "Add this iPhone again" quietly under it. The notice is held by the relay alone, so it lasts until a Murmur is opened, added or forgotten, or the app is closed. A plain `403` from Murmur or Hermes is passed on as it is, and `429 busy` only means can't reach for now. Away from home, over Umbrel's relays, a removed device usually can't get through to hear this (the gate stops letting it in) and shows "Can't reach your Murmur" instead; it hears it the next time it reaches its Murmur directly.

Going to `/__app/` from Murmur (Settings does) brings the app's own page up over it, in a web view of its own, and leaving it takes it back down: Murmur underneath is as it was. Opening a different Murmur there, adding one with its code, or forgetting this one is the one thing that replaces it. That is all the "navigation" the app has.

### Never a blank moment

A web view takes a moment to start and a page a moment to draw, and neither is ever shown empty (`AppModel`, `Cover` in `MurmurApp.swift`).

- **The first frame is Murmur's colour**, and a page comes in over it once it has drawn. A quick load shows nothing else; a slow one sees the mark rise in, 0.35 seconds in.
- **Drawn means painted.** Something in `#root` isn't yet something on the screen: WebKit holds a new page back until it has enough to show, and a loading screen that's one small mark isn't enough for a while. So the bridge waits for the page's first paint of anything real (`first-contentful-paint`), and the colour lifts onto a page that's there. A page that never paints is shown anyway a moment after it has loaded.
- **The app's mark and the page's are one mark.** Murmur's own splash draws the same mark in the same place while it finds out where things stand (`src/ui/splash.tsx`). The app tells the page when the wait began (`coveredSince` on the bridge, set again each time Murmur's page is about to load), and both rise on that clock by the same numbers (`.splash-mark` in `src/styles.css`, `Cover` in `MurmurApp.swift`), so whenever the colour lifts the mark is exactly where it was. On a folding iPhone part open, both stand on one page, never across the fold: the right page like a book, the half that stands like a laptop. A Murmur from before this starts its own rise afresh.
- **A Murmur chosen on the app's own page starts loading under it at once**, while the button turns to a check and the lockup hops. By the time that page is done with, Murmur has usually drawn and the page gives way to it; if it hasn't, the colour covers the rest of the wait, on the clock of that loading.
- **The app's own page, opened over Murmur, rises once it has drawn.** Until then Murmur stays as it is. Its first screen comes up with it, all there from the start (`data-brought`, `src/features/native/shell.css`), and only the ones after it have a rise of their own. All the way there and back it's laid out for its place on the screen (`Down` in `MurmurApp.swift`, `PageView.safeAreaInsets` in `Shape.swift`): laid out by how much of it is on the screen so far, everything on it jumped as it came to rest. With Reduce Motion it fades in and out instead.
- **The page that's there goes to a chat opened from outside it** (a tapped notification, New chat on the Home Screen, an agent's activity) by itself, at once (`AppModel.open`). The app sends it `murmur:open` with the path, and the page takes the event with `preventDefault()` (`src/features/notifications/opened.ts`). One that doesn't take it is loaded anew there, under the colour: it's still loading, something lies over its screens, the chat is on a Hermes added since the page loaded, or Murmur is from before this or has been updated since.
- A page that never says it has drawn (it couldn't load) is shown anyway after a moment, so the colour is never stuck. Murmur's page that hasn't even answered is given longer (fourteen seconds), since a Murmur that isn't answering is waited on for ten before the relay answers with "Can't reach your Murmur": lifted sooner, the colour would leave an empty window until then.

### Links, new windows and downloads

- A link someone taps to another site opens over the app, in Safari's own view. A page that sends the web view on by itself stays in it: that's a sign-in on its way through.
- A window the page opens (`window.open`, `target="_blank"`) has nowhere to be. The page is handed a web view nobody sees, so the window it holds is real (a sign-in is often opened empty at the tap, sent on a moment later, and asked after), and wherever that window is sent opens in Safari's view. Closing the view closes the windows.
- A file to save goes to the share sheet. Murmur's own Save and Download already use `navigator.share` there, which a secure page has. A photo or a video has Save Image or Save Video on that sheet, which iOS offers only to an app that says why it adds to the library (`NSPhotoLibraryAddUsageDescription`); Murmur never reads the library.
- An alert or a confirm from the page is the system's.
- The keyboard comes up without WebKit's bar of arrows and a checkmark above it, which on a phone is room the chat needs. A tap outside the field puts the keyboard away (`PageView` in `Shape.swift`).

## The bridge

`window.murmurNative` is all the page can ask of the app, and `<html data-native="ios">` is set before the first paint. `src/lib/native.ts` is the page's side.

```ts
window.murmurNative = {
  platform: 'ios',
  version: '0.1.0',                           // the app's
  haptic(kind: 'tick' | 'select' | 'soft' | 'medium' | 'success' | 'warning'): void,  // a tap you can feel: see below
  openSettings?(): void,                      // iOS Settings on Murmur's page (camera, microphone, notifications)
  update(): void,                             // the App Store's page for this app: only in a build that knows it (Staying in sync)
  rate?(): void,                              // asks for a rating, the App Store's way: see Asking for a rating
  address: 'http://umbrel.local:18793',       // where the person's Murmur is, as a browser would open it
  coveredSince: 1796700000000,                // when the wait for this page began: the clock its splash keeps (Never a blank moment)
  whole(): void,                              // "I lay myself out by the shape of the window": see below
  settled(): void,                            // "Murmur itself is on screen": the app's moment to ask about notifications
  camera: true,                               // on the app's own page only: it may use the camera, to scan a code
  anywhere: { id: '9eb8…5cd7' },              // this device's own id, as a Murmur's Settings › Devices lists it
  notifications: {                            // only in a build that has a forwarder to use: see Notifications
    permission(): Promise<'default' | 'granted' | 'denied'>,
    request(): Promise<'default' | 'granted' | 'denied'>,
    subscribe(key: string): Promise<{ endpoint: string; keys: { p256dh: string; auth: string } } | null>,
  },
  call(now: NativeCall | null): void,         // the call that's on, for the Dynamic Island: see below
  callResult?(reply: NativeCallResult): void, // the outcome of a press on that call
  working(now: NativeWork[]): void,           // the chats with an agent at work, there too; only with a forwarder
}
```

`haptic` plays the phone's own, by what the page means (docs/MOTION.md, "Haptics"; `Haptics.swift`): light, soft and medium impacts, selection, and the success and warning notifications. The generators live as long as the app and are prepared again after each tap, so the next isn't late; a tap asked for while the app is in the background plays nothing; and the app lets haptics play while the microphone records, so a call's moments are felt mid-call. A kind the app doesn't know plays a light tap, which is what every build before `select`, `soft` and `medium` does with them. A debug build logs each one (`Haptic: soft`), since a simulator can't play them.

`address` is for whatever the page works out from where Murmur lives, since its own address is the phone's: which Umbrel a card's arrow opens, whether a Hermes is "on this computer" (`home()` in `src/lib/native.ts`). It's what Murmur said of itself when it let this device in (`address` in its answer to a code, `docs/ANYWHERE.md`), and the relay never calls it there. It's missing when Murmur couldn't say, and the app's own page doesn't have it.

### Asking for a rating

`rate()` puts the App Store's own question, the stars that come up over the app (`Review.swift`, `AppStore.requestReview`). Murmur never draws stars of its own to press and never asks how many: Apple's rules leave the question to the system.

- **Murmur's page decides when** (`src/features/whats-new/rate.ts`): only as the last step of What's new, when its slides were read to the end, on a phone that has had this Murmur a week. Someone who chose Rate Murmur is never asked again; anyone else not for four months.
- **The App Store decides whether.** It shows its question three times a year at most, and not to someone who has rated already. It doesn't say which it chose. So the app watches for what a question does (the app steps back as it comes up), and when nothing has happened after two seconds it opens Murmur's page in the App Store on its review (`?action=write-review`), since the person pressed a button and something has to come of it.
- **The page is told either way**, with `murmur:rate` on window, and its sheet steps out of the way.
- Only a build that knows its App Store page (`MurmurAppStoreID`) has `rate()`. A debug build always gets the question, and nothing it's given is sent; TestFlight never shows it, so there the App Store opens.

The app and a person's Murmur update on their own schedules, so:

- **The bridge only grows.** Nothing is ever removed or changed in meaning.
- **The page feature-detects every part**, as it does with the desktop bridge, and behaves as in a browser without it.
- **The app asks nothing of the page.** It follows the page's theme and text size (it watches `data-theme` and `data-text-size`, and sets them on its own page, which has storage of its own), knows the page has drawn (it watches `#root`), and tells an older Murmur that it's an installed app (`navigator.standalone`). A Murmur from before the iPhone app existed works in it as it does from the Home Screen, plus the microphone, Copy, Share and opening offline.

One more thing is handed over as style rather than script: the device's text size (Settings › Display & Brightness › Text Size) is set on `<html>` as `--device-text-scale`, which `src/styles.css` multiplies into the root font size, under Murmur's own Text size. It's what iOS's own body text does at each size (17 points being the usual), up to the largest of the everyday sizes. When it changes while the app is open, the app sets it again and sends the page a `resize`, so whatever was measured at the old size is measured again. A Murmur that doesn't read it stays at its own size.

The app's own page talks to the relay over plain same-origin requests rather than the bridge, so it can be worked on in any browser:

| | |
|---|---|
| `GET /__app/api/state` | `{app, murmur, murmurs, reach, removed}`: the Murmur this device opens, every one it knows (each `{id, name, added}`, oldest first), why the app's page is standing in for Murmur (`unreachable`, `app-too-old`, `murmur-too-old`, or null), and the Murmur that removed this device (`{name}`), until another is opened, added or forgotten, or null |
| `POST /__app/api/pair` `{code}` | `{ok, id}`: the code was shown to its Murmur, which let this device in, and it's the one this device opens from now on. Or `422 {error}`: `invalid` (not a Murmur code), `code` (its Murmur wouldn't take it), `busy` (its Murmur takes no code for a minute after too many wrong ones), `unreachable` |
| `POST /__app/api/open` `{id}` | `{ok}`: another of the Murmurs this device knows is the one it opens. `404` for one it doesn't know |
| `POST /__app/api/forget` `{id?}` | `{ok}`: forgets one, the one this device opens unless told which |

`name` is where a Murmur said it's opened in a browser, without the port ("umbrel.local"), or null. Once `pair` or `open` has answered, `/` is that Murmur.

## Staying in sync

The app and a person's Murmur update apart: Murmur where it runs, the app from the App Store. The bridge only growing covers most of that. For the rest, each side says how far apart they may drift (`shared/native-app.ts`).

- **Murmur says two things on every page**: `Murmur-App-Floor`, the oldest app it works with (`APP_FLOOR`), and `Murmur-Version`, its own version, when it was built with one (`version.json`, `server/app.ts`).
- **The app knows the oldest Murmur it works with** (`Relay.murmurFloor`).
- **Each screen Murmur answers is checked** (`Relay.apart`). An app older than Murmur's floor, or a Murmur older than the app's, gets the app's own page in Murmur's place, kept copy or not, with `reach` saying which (`app-too-old`, `murmur-too-old`): a page that would only fail in ways nobody could explain says what to update instead. Nor is such a page kept. A Murmur that says neither is taken as it is. A version that isn't numbers ("dev") is never older.
- **Update Murmur on this iPhone** has **Open the App Store** when the bridge has `update()`, and the page tries again when the person comes back. A build knows where it's updated from `MurmurAppStoreID` in `Info.plist` (the build setting `MURMUR_APP_STORE_ID`, the number in the app's App Store address). Without it there's no `update()`, and the page offers only Try again.
- **A newer app is offered quietly.** When the app's version is older than the newest one Murmur knows of in its store (`APP_LATEST`), Murmur's Settings shows an update row under This iPhone's Murmur, where the bridge has `update()`. Everything still works meanwhile.

Raise `APP_FLOOR` only when a change in Murmur would break an app that's out there, and `APP_LATEST` with each app release, once that app's store has it.

## The shape of the window

A page knows its width, its height and the safe areas. On an iPhone that folds (iPhone Duo) a window has more to it, and the app passes the rest on so the page can lay itself out as Apple's own apps do there. `ios/Murmur/Shape.swift` reads it from UIKit (`UIView.reservedRegions`, `UITraitCollection.verticalBarEdge`) each time the web view is laid out, and sets it on `<html>`, before the first paint and again on every change, with a `resize` so whatever was measured is measured again. UIKit doesn't always lay the view out when a region comes or goes (an iPad window's buttons turn up a moment after the window is snapped to a half, and come and go as it's parked at the side of the screen), so the shape is read again a moment after each layout and whenever the window's scene starts or stops being the active one. `src/styles.css` ("The shape of the window") is the page's side.

| On `<html>` | |
|---|---|
| `data-rail="right"` or `"left"` | That side of the screen is where the device stands its camera and clock, and where an app's bar buttons go: the closed phone, and the open one held wide. The safe area on that side (`--edge-right`, `--edge-left`, which the page reads from `env()`) is the room for them |
| `--rail-top` | How far down that side the device's own things come. The page's buttons start below |
| `data-fold="vertical"` or `"horizontal"`, `--fold-start`, `--fold-size` | The fold, while the phone is part open: down the middle held like a book, across it stood like a laptop. Its room iOS asks for either side is included |
| `--corner-left`, `--corner-right`, `--corner-height` | Something over a top corner that the safe area doesn't speak for: a window's own buttons, on an iPad whose apps sit in windows. Only a region inside the window and clear of its top edge counts. UIKit also reports the status bar as one, sometimes where it used to be (across a window that has moved off it, or down the left of a landscape one), and the top safe area already speaks for that |

What the page does with it:

- **Every screen keeps to the column beside the camera's side** (`safe-x`), except one that's a single composition in the middle (the welcome, the loading mark and the launch cover, the app's own page, sign-in, the first run's heroes, the scanner's words), which is centred on the screen with the far side keeping as much room as the camera's side (`safe-x-centred`): centred on the column, it sat 42 points left of the middle closed and left an empty strip under the clock. Every screen keeps its colour edge to edge, and **stands its bar's buttons down that side** under the clock (`Rail` in `src/ui/rail.tsx`): the way back first, then the rest, with Settings at the foot on Home. Buttons that are words stay in the row, as iOS keeps them. A sheet's own buttons stay on the sheet and the sidebar's over its list.
- **What takes over the whole screen** (a call, a photo, an agent's screen) isn't a page, and its controls are the strip's. A call's three buttons stand at the strip's foot with End last; a viewer's stand under the clock. A picture is fitted beside the device's corner or below it, whichever is bigger (`fitPicture` in `src/lib/shape.ts`), so a landscape photo runs the screen's width under the clock; an agent's screen is fitted clear of the strip's buttons too, since it's tapped on.
- **Part open like a book**, the list takes the left page and what's open the right, meeting at the fold; a sheet rises on the right page as it does on a phone, and a call puts the agent's face on one page and the words on the other. **Like a laptop**, a sheet rises as far as the fold, and a call's face has the half that stands up.
- **Open and held tall**, nothing is at the sides and bars are ordinary rows, under a tall top safe area.

The measurements behind it, from the iPhone Duo simulator (iOS 27.2): closed, 466×678 points with 84 at the right and the camera and clock reaching 174 down; open and wide, 951×669 with 84 at the right, 124 down; open and tall, 669×951 with 82 at the top and nothing at the sides; the fold 40 points across the middle (455.5 to 495.5) in either direction.

**A Murmur that doesn't know any of this is still safe.** The page says it lays itself out by the shape (`murmurNative.whole()`, called once as it starts), and only then is it given the whole window. Until it has, the app keeps the web view between the safe area's sides, so an older Murmur sits beside the camera and clock as a page in Safari does, with nothing under them. The app remembers which Murmurs say so, so the next launch starts in the right frame.

On an iPhone that doesn't fold, and on an iPad that fills its screen, none of it is set and nothing changes. In an iPad window, the bars leave the window's buttons their corner (`WindowControlsGap` in `src/ui/titlebar.tsx`), as they do in the desktop app. Without a device, `--edge-right`, `--rail-top`, `data-rail` and the rest can be set by hand on `<html>` in any browser to see a screen as a Duo would show it.

## How it reaches Murmur

A Murmur has no address a phone can count on: at home it's on one network, away it's on none the phone can see. So the app and Murmur's server each hold a key, and a library that connects two keys (iroh) carries the relay's requests between them: straight across the Wi-Fi when both are on it, directly across the internet where the two networks allow, through one of Umbrel's relay servers where they don't, encrypted from the phone to Murmur's server every way. It's the app's only way to Murmur, at home too. `docs/ANYWHERE.md` has the whole feature and the server's half; this is the app's.

- **The library is the app's, not the relay's.** MurmurKit has no dependencies and builds for the Mac's tests as it is. It knows only a `Carrier` that opens a stream of bytes to a Murmur by its id (`Anywhere.swift`), and its `Wire` is a connection on this device (the page's, to the relay) or one of those streams. The app brings the carrier (`ios/Murmur/Away.swift`, on the `IrohLib` package, which sets the app's minimum at iOS 17.5). It makes one connection to a Murmur, however many requests ask for it at once, and opens a stream on it for each, and lets every connection go when the relay stops. One stream carries one request and its answer, so everything above it (cookies, uploads, streamed replies, the live connection, the kept copy) behaves as it does in a browser. Murmur is named as it knows itself (`Host: localhost:<its port>`), which its own checks of a request's address accept as they stand.
- **Coming back.** The relay's `NWPathMonitor` tells the app when the network changes. On a network change or a return to the screen, the app [starts connecting](ANYWHERE.md) if it has no live connection to the open Murmur.
- **A code, once.** Murmur's Settings › Devices › Add a device shows a code (`murmur://anywhere/…`: the server's id and a secret that works once, for ten minutes). The app scans it itself (below), and **Enter the code** takes it pasted. Opened as a link it comes to the app too (the `murmur` link type in `Info.plist`): from the Camera, or from the sheet's **Open in Murmur's app** when Murmur is open in the same phone's browser. The relay shows the code to that Murmur (`POST /murmur/anywhere/pair`, `Relay.pair`), which lets the device in and says its port and where it's opened in a browser. From then on it's one of this device's Murmurs, and the one it opens.
- **A link asks first.** Any page or message can open a code's link, so one for a Murmur this device doesn't know, when it has one already, asks before it's used ("Open a different Murmur?", with Keep my Murmur as the button that stands out). A code for a Murmur it knows, or on a first run, goes straight on, as if pasted in (`codeLands` in `src/features/native/flow.ts`).
- **Wrong codes.** After too many in a minute, Murmur takes no code from anyone it doesn't know for the next minute and answers `429 busy`. The page says to wait a minute, rather than that a code that may be good was wrong.
- **The Local Network permission** is declared (`NSLocalNetworkUsageDescription` in `Info.plist`), since at home the library goes straight across the Wi-Fi, which is faster. Nothing waits on it and no screen mentions it.
- **This device's key** is made once and stored in the iOS Keychain with `ThisDeviceOnly` accessibility (unreadable before first unlock, never synced via iCloud Keychain or restored to another device), and the app's data directory is excluded from device backups (`isExcludedFromBackup = true`). Only its public half, the id, is ever told: to a Murmur as it's let in, and to the page as `anywhere.id` on the bridge.

In the Simulator both ends are on the Mac, so the connection is direct and quick.

### Scanning a code

The scanner is a screen of the app's own page, not a native one, so it is Murmur's on both platforms (`src/features/native/scanner.tsx`). The page uses the camera as any page does (`getUserMedia`) and reads the picture itself, with a small reader in a worker that loads only when the screen opens (`decode.ts`, `read-worker.ts`): the same one on every device, since a web view's own reader can claim to read these codes and read nothing. Nothing is recorded, and the camera is let go the moment the screen is left or the app leaves the front.

The app's part is to let that page, and only that page, have the camera: its own page at the relay's own address, in the main frame. Murmur's page gets the microphone and never the camera; the app's own page gets the camera and never the microphone (`WebScreen.swift`). The bridge says `camera: true` there, which is how the page knows to offer scanning; iOS puts its own question the first time. While the scanner is up the page marks itself dark whatever the theme (`<html data-chrome="dark">`), and the app shows the clock and battery light over it.

## Call my agent

**Call my agent** is in Shortcuts as soon as Murmur is installed. On an iPhone with an Action button, open **Settings → Action Button**, swipe to **Shortcut**, tap **Choose a Shortcut** and pick **Call my agent** under Murmur. You can also search for Murmur in Spotlight, hold its icon or say “Siri, call my agent in Murmur.”

`CallShortcut.swift` offers one App Shortcut. It opens Murmur in front and asks for an unlock if needed. The Home Screen action goes to the same place. A phone without a Murmur opens the usual welcome or connection screen. Connecting later won’t start a call.

The request belongs to the open Murmur and lasts only until its page is ready in front. After `settled()`, the app sends `murmur:call-agent` to that page. A page that knows the shortcut takes the event with `preventDefault()`. One that settles but doesn’t take it gets a reminder to update. The page brings back a call already on, even a muted one with someone else. Otherwise it opens a blank chat with the main agent and presses its Call button, with the usual choice of voice and first request for the microphone. The press stays out of links and history, so going back or reopening a chat never calls again.

## A call goes on when the app leaves the screen

A call with an agent is a phone call: it carries on from the Home Screen, from another app and with the phone locked, and iOS shows its own mark that the microphone is in use. Three things make that so.

- **`UIBackgroundModes: audio`** in `Info.plist`. iOS keeps an app running in the background only while it's listening or speaking, and WebKit reads this same key to decide whether a page's microphone survives its page being hidden (`RealtimeMediaSourceCenter::shouldInterruptAudioOnPageVisibilityChange`): without it the microphone is cut the moment the app leaves the screen. Nothing else is asked of the page: an agent's voice is an `<audio>` element, which WebKit lets start and play with the app away (only video and Web Audio are held back there), and iOS allows it because the microphone already has the audio session going.
- **The relay stays up while the page has the microphone.** Otherwise it comes down a moment after the app leaves the screen, since iOS takes a sleeping app's listening socket back without saying so. The app watches the web view's own `microphoneCaptureState`, so this needs nothing from the page and holds for a Murmur of any age. When the call ends with the app still away, the relay gets the usual moment and then stops (`AppModel.listeningIn`).
- **The page picks the microphone up again** if iOS did take it (another call came in), as it already does in a browser (`revive` in `src/features/talk/recorder-mic.ts`).

App Review allows the audio mode for exactly this, and a submission should say so: voice calls with an agent, which continue in the background.

The Simulator can't show the microphone staying on: its WebKit isn't allowed the status bar mark that a real iPhone shows for a web view recording in the background, and ends the recording instead (`MediaCaptureStatusBarManager` logs "not properly entitled"). What it can show is the rest: launch with `SIMCTL_CHILD_MURMUR_HOLD=1` and the relay stays up with the app away as it does on a call, so the page's connections can be watched outliving the half minute iOS otherwise gives (`lsof -nP -iTCP:28687`), and the call is there, picking the microphone up again, on the way back.

## In the Dynamic Island and on the Lock Screen

Two things of Murmur's go on while the phone is doing something else, and each is a Live Activity (`ios/MurmurLive`, a widget extension; what an activity is made of is in `ios/Shared`, compiled into both). Both show a simplified SwiftUI Buddy (`Buddy.swift`) in the agent's colour, covering the poses Live Activities need (call states and working/asking/waiting/done). From 25 December to 6 January it's dressed as on the page, on the watch too (`BuddyChristmas.swift`). `docs/DESIGN.md` has what each shows.

**Where the island stands on end.** On the Duo, both closed and open wide, the Buddy sits above the time. In a compact island with `isDynamicIslandLimitedInWidth` (iOS 27) the clock uses the system face with monospaced digits, centred in 29 points, with the muted microphone above it. The two compact regions share a centre there. The Buddy lines up by its tilted body, and the clock and symbols by their ink. The wider layout keeps its own end margins. The capture kit checks the centre in every upright compact and minimal picture. The system places the whole island, including where it opens when held.

Held open and on the Lock Screen, a long name can take all the room beside Open. When the headline won't fit, `Headline` shortens just the name so "is asking first" stays whole.

**On a wrist and in the car.** From iOS 18 both offer WidgetKit a small card (`SmallActivity.swift`, `supplementalActivityFamilies`). When the system asks for `activityFamily.small` the Buddy stands beside the name and one line, with the time while working or on a call. Asking first has the amber light. Lost touch has no time, and a call that ended has its final length. A wait counts down. Done keeps the elapsed time when the app saw the finish. A final push carries no finish time. No title or buttons there. StandBy uses the phone's Lock Screen layout, which belongs to the medium family. The Apple Watch companion below is separate from this card. `SmallPreview.swift` puts the two side by side in Xcode, including the dimmed wrist. Tap the last pair to change their state.

**A call.** The page sends the current phase, mute state, exact start in milliseconds, agent and any step or request through `murmurNative.call`. The fixed top row has the Buddy, name, time, Mute and End. Unmute requires local device authentication, as do both answers. The other controls work while locked. A press names the activity, Murmur, page lifetime and start. The app sends `{action, since, attempt, key?}` to that page as `murmur:call`. The page changes the mic and reports its observed state. A matching `callResult` echoes those fields with `result` and, when available, `live`. End waits up to two seconds for `released`. If it doesn't arrive, stop capture on that same page if it still owns this call. The app renews a live call every minute, even in silence. A question has its own deadline. Losing the decision leaves Mute and End in place. Loss of contact alone never says the call ended.

**One question.** Work and call reports include `tag` and `hermes`. A call can acquire a tag later. While it owns that destination only its card shows the question. An answer needs a positive safe integer `rev` from the server. Asking also needs `q`, the unpadded base64url of the first 16 bytes of SHA-256 of UTF-8 `murmur-live-q-1 ` followed by the exact decision key. Deliveries for a phone registered with `knows: 2` carry these fields beside the state. The key stays private. Older senders can still display a card. Missing identity leaves Open. A refresh with the same question can keep its words without sounding again. Another question loses the old controls immediately. The app reads page reports, activity content and the `live` in replies in the same revision order. A settled question or wait cannot be answered twice. On a call the page must also report that exact revision, digest and key so it can route the press. A signed read alone can restore the words and Open.

**The words on the call.** The page can send `saying?: { by: 'you' | 'agent', text: string }` with the call. It follows the phrase being spoken and keeps your newest words. With the ordinary voice yours arrive after you stop. Growing speech crosses at most once every 300 ms, changes to the call straight away. Omission clears the words. Older apps ignore them.

Under the name allow two lines for a question, otherwise for those words, then the step (`doing`), then the state. The page sends up to 44 characters without adding dots. If they won't fit, use an ellipsis at the start of your words or the end of the agent's. Show yours in the secondary colour and the agent's in the primary. Keep the spoken summary on the state. The words go straight to the local activity. Never log, persist, push or announce them. Omit them from alerts, compact, minimal and small layouts. Privacy redaction and hidden previews leave the state.

**An agent at work.** The page says which chats have an agent working for the person, or waiting on them (`murmurNative.working(now)`, `src/state/native-working.ts`, read as the lists read it), each turn from when Hermes has its message. An agent this phone leaves out (Settings › Notifications › From) isn't among them, and one left out while its activity is up is said once more, as `gone`, which takes it down. A turn that has been going eight seconds with the app in front gets an activity (iOS lets an app start one only while it's in front, and a quick reply never flashes one), the newest two at most (`Working.swift`). In front, the page's word keeps it right. A page opened after the work began (from a notification, say) can only tell when it first saw it, so an activity that's already up stays, by its own clock. Off the screen the app is asleep and only a push can change an activity, so:

```
the app ── where this activity is ──▶ Murmur's server ── state and seal ──▶ the forwarder ──▶ Apple ──▶ the activity
```

- Through the signed-in relay (`Relay.activity`), register with `POST /murmur/notifications/activities {address, tag, hermes, knows: 2, key}`. Without a key this app sends just `{address, tag, hermes}`. Keep the stable Hermes and tag together on the phone, even for the first Hermes. Send `DELETE` with `{address}` when it ends, whatever ended it.
- The app makes one random 32-byte key per Murmur (base64url without padding). The server keeps it only in memory with the address. MurmurLive reads it in the same App Group as the notification subscription. The Live folder is excluded from backup and readable after the first unlock following a restart. Forgetting that Murmur removes its key.
- Apple's update address names the activity. The forwarder advances `aps.timestamp` by at least a second per remembered address even within a second. It keeps the latest 10,000 tokens in memory. Eviction or a restart can leave two updates in the same second tied. No private id goes to Apple in the clear.
- Without `knows: 2`, the server posts just the signed state (`working`, `asking` or `done`). With it the same selection carries the same revision and question digest as Android, even if the recipient supplied no key.
- A refreshed question replaces the detail and its controls silently. A slow send keeps the wait and its end in order. If a forwarder refuses the wait, the original turn still ends as before.
- A wait that ends without another try sends `gone`. Remove the card at once. Only a finished turn gets `done`.
- The page sends `wait: {id, now?: false}` beside `until`. The same `wait` is inside the private detail on a push. Offer Cancel alone when `now` is false, otherwise Try now and Cancel. Without an id offer neither. Use the id on the card, never one looked up by time. See [the two requests](APPS.md#kept-questions).
- The step (`doing`) and an ask's `words` are private. A locked surface shows the state word instead.
- The public fields are the state, revision, question digest and, for `waiting`, the time the limit lifts (`until`, Unix seconds). The page's `working` says that same time in milliseconds, as it does `since`. The forwarder accepts times up to a day away. Beyond that, or through an older forwarder, the turn ends as before. See [A Live Activity](../push/README.md#a-live-activity).
- `sealed` is for the widget. Open the unpadded base64url bytes as a 12-byte nonce, AES-256-GCM ciphertext and 16-byte tag, authenticating the UTF-8 bytes of `murmur-live-1 ` followed by the state. Read the UTF-8 JSON as `{v: 1, ask?, doing?, wait?}` (`shared/live.ts`, examples in `shared/live-seal-vectors.json`). Ignore unfamiliar fields. With no key or a seal that doesn't open, only the state and time are known. Never keep an old request's words or answers.
- An `ask` has `key` and `words`. Only `answers: ["once", "deny"]` offers both buttons. Keep both off if the words would be cut short. A recognised terminal check can offer answers through either route. On the gateway the saved turn and its events must also confirm one open command. Even a filename with an accent needs the app. After authenticating the person, send `POST /murmur/notifications/answers` with `{tag, hermes, key, choice}` through the signed-in relay. The key is opaque. Murmur reads the open request again and replies with `result` of `accepted`, `stale` or `unreachable`.
- The key is exactly 43 base64url characters. Keep it intact. Check the server's two choices and the whole command at draw and press time. The words must be 1–90 printable ASCII characters with single internal spaces, no run longer than 40, no final question mark, placeholder, ellipsis or redaction. The whole request and both answers must fit together. Otherwise show Open. System privacy hides names, requests, titles, steps and answer controls, including in spoken labels and the small family.
- The phone checks the owner and destination against the current WebKit store. Unknown cookies mean no send. A changed sign-in invalidates queued sends, retires cards and removes keys. A press takes the controls away immediately. The eight-second deadline for “Telling…” starts at the press. On expiry or interrupted delivery the next redraw says “Open Murmur to check”. The app schedules a deadline update while running. Once suspended, the system decides when to redraw stale content. Always enforce the deadline independently at the relay. Never retry an answer. A reply's `live` carries `{state, rev, q?, until?, detail?}`. A wait needs its deadline even in a reply. A matching stale question retains its words and Open alone.
- To check a restored card, an unconfirmed registration, unreadable detail or a missing reply, remove the answers and POST `{tag, hermes}` to `/murmur/notifications/live` once the owner is known. Require both values back unchanged before reading `live`. Retry a lost read after 2, 6 and 18 more seconds, then on the next page or foreground event. Retiring the card cancels the retries. An older server may leave the card plain. A newer numbered `gone` with just the tag and Hermes retires the matching card without a link.
- A wait enters range eight hours before its deadline. Try now and Cancel each send just one POST to `/murmur/ask-again/now` or `/murmur/ask-again/cancel` with `{chat, id}` and `X-Murmur-Hermes`. The id is 16 bytes in unpadded base64url. Recheck the deadline before writing.
- Done stays on the Lock Screen until its Murmur is opened, a quarter hour at most, and not at all when seen finishing (`caughtUp` in `Working.swift` ends what has ended with an immediate dismissal, and ends no other). A quiet working card goes stale after a quarter hour. The app sets a wait's stale date to its deadline. The current forwarder adds fifteen minutes to that deadline until the separate push change lands. At the deadline, on the next redraw, show “Asking again” without controls. An expired press forces that change locally and sends nothing. Show elapsed time only with a known start.
- Order the [page reports and press replies](APPS.md#call-presses) alongside pushes, including `live` after a stale press. Only a numbered selection can give the phone controls. Give each call press a fresh `attempt` and match its receipt exactly.
- A numbered update carries `rev` and, when asking, the short digest `q` described in [APPS.md](APPS.md). Keep answers only for the same question. A missing or different digest clears the old buttons before the seal opens.
- A tap opens the chat (`murmur://open?to=…`, a path inside Murmur and nothing else).
- Like notifications, this needs a forwarder: a build without one has no `working` on the bridge and starts nothing. A call needs none.

The Simulator can't be sent a Live Activity push. In a debug build, `notifyutil -p com.umbrel.murmur.debug.live` applies the update in `tmp/live.json` in the app's folder to an activity, decoded exactly as iOS decodes a push (`DebugLive` in `Working.swift`), including sealed detail, Unix seconds and immediate dismissal. Use a JSON object with the activity's href and the complete Apple body under payload. The matching key must already be in the App Group. Simulator samples from `ios/tools/live-shots` use a separate fixed key only for their own cards. The result in tmp/live.out contains state and dates only.

## Apple Watch

Open Murmur on a paired Apple Watch (watchOS 10.5 or later), or tap its circular complication. The face shows just the Murmur mark. Connect on the iPhone as usual. There’s no code, account or destination to choose on the watch.

- The main agent is the default agent of the first connection in the Murmur open on the phone. The Buddy uses the same drawing, colour and seed as the phone’s Live Activities. Open a recent chat to read the latest reply. A question that needs your attention sends you to the iPhone.
- Tap **New message** to start a chat, or **Reply** under the agent’s last answer to keep talking in that chat. A chat from a watch call works the same way. Use the watch keyboard, Scribble or dictation, check the words and tap **Send**. The watch shows **Sent** while it waits for the next answer. Open files and read the full text on the phone.
- Reply appears only when that chat is ready. The phone can change the course of work in progress or hold a message for later. The watch does neither. While the agent works, wait for the answer. If it needs a decision, open Murmur on your iPhone.
- When a voice is ready, [call from the watch](#a-call-on-the-watch) with the round phone beside New message.
- The watch checks for recent messages while it’s in front. Only a send receipt counts as sent. If the phone can’t be reached there’s no queue. If a receipt goes missing, check recent chats before sending again. The watch keeps its reading and draft in memory only.
- Tap a mirrored notification to open the main agent’s chat and reply, even when it’s no longer among the four recent chats. Other agents and groups stay on the phone. [Which replies sound](#notifications-on-the-watch) depends on what’s open.

**How it works.** `MurmurWatch/Phone.swift` sends a live read or message with WatchConnectivity. `Murmur/Wrist.swift` answers through the same signed-in carrier as a Lock Screen press, even when the web view’s listener is stopped. `MurmurKit` checks the current Murmur, sign-in and destination before writing. A read after a switch replaces the old agent and clears the draft. Credentials stay on the phone.

On opening or raising your wrist, the last reading stays in place while the link wakes. A change in reachability can start a read straight away. The watch gives activation, reachability and failed reads five seconds to recover. A read already in flight gets up to 18 seconds for its answer. Lowering the wrist retires an unfinished read and leaves a send alone.

The signed-in `/murmur/wrist` route in `server/wrist.ts` is required. A missing route gets an update hint on the watch. GET reads the agent’s activity and up to four recent chats including the main chat when recent. It looks through the newest twelve rows of each for a visible reply, with the same plain words as Home and room for about 900 characters. It can miss a reply beneath a long run of steps. A signed-in POST with `only`, `hermes` and `profile` asks for one chat. It carries no message. The server checks the first connection and main agent. Outside that agent’s list it requires an exact saved id and explicit matching agent on the chat itself. Archived chats, groups and routine runs stay out.

Sending by POST checks the destination again. A new message creates a chat. A reply names the saved chat and the row of the answer the person saw (`replyTo` in the reading). The server checks both with the same single-chat reading, resumes the chat and sends once using its live id. It returns the saved id on acceptance and keeps the connection open for completion, at most 45 minutes. The next answer has a different row even if it says the same thing. Older phones or servers leave out `replyTo`, so the watch leaves out Reply. A reply also travels separately from a new message over both links so an older version can’t mistake one for the other.

### A call on the watch

Tap the round **Call** beside **New message**. Allow the microphone the first time. Talk when the watch shows **Listening**. Pause, or tap the Buddy to finish a thought. The face shows **Thinking**, then the current step if there is one, then **Speaking**. Wait for the answer to finish before speaking again. Mute discards what you were saying. It stays on through a reply. The red phone ends the call straight away. A goodbye from the agent plays before the call ends.

- Call appears only when the main agent can both hear and speak. A Murmur that knows only messages leaves that spot empty. For a live voice on the phone, the watch uses the pair already active for dictation and reading aloud, including the local voice when enabled. Without a working pair it leaves Call out. It never switches the person's voice or tries to open a live connection to a speech service.
- The first thing the agent understands starts a chat. All the turns from that call are ordinary messages in it. If the agent needs your approval, the watch asks you to open Murmur on the iPhone, then ends the call. The watch never answers for them. For a reply over 320 characters, it speaks the opening sentences that fit and says where to read the rest. If the voice fails, check the chat on the phone.
- Keep your iPhone nearby. The screen can dim while you talk or listen. If “Reconnecting…” appears, raise your wrist or move closer. Finish your thought as usual. It goes through when the phone answers again. End discards anything still waiting on the watch. A message already accepted may finish in the chat.

**Audio.** `MurmurWatch/CallAudio.swift` starts one [recording and playback session](https://developer.apple.com/documentation/avfaudio/avaudiosession/category-swift.struct/playandrecord) in front with the [audio background mode](https://developer.apple.com/documentation/watchkit/enabling-background-sessions). The watch chooses the output, including connected headphones. The input tap stays open across turns because [watchOS can continue recording but cannot restart it in the background](https://developer.apple.com/forums/thread/750432). Samples are discarded while muted, thinking or playing a reply. An interruption stops the call. [Turn haptics](https://developer.apple.com/documentation/watchkit/wkinterfacedevice/play(_:)) work only while the app is active. There is no workout or silent playback.

**Wrist down.** [Always On](https://developer.apple.com/documentation/watchos-apps/designing-your-app-for-the-always-on-state) can show an [inactive app in the foreground](https://developer.apple.com/documentation/watchkit/wkapplicationstate/inactive) or a running background session. The screen alone says nothing about the link. The person controls Return to Clock. [Extending frontmost time](https://developer.apple.com/documentation/watchkit/wkextension/isfrontmosttimeoutextended) stopped working in watchOS 7. [Autorotation](https://developer.apple.com/documentation/watchkit/wkapplication/isautorotating) is for showing the screen to someone else. None of the [extended runtime activities](https://developer.apple.com/documentation/watchkit/using-extended-runtime-sessions) describe a conversation.

**Across the pair.** `WristSpeech` keeps 400 ms of lead-in, needs 280 ms of speech and finishes at 760 ms of quiet or one minute. The watch sends mono 16 kHz µ-law. Murmur expands it to the same PCM WAV as a phone call. It packs mono 16-bit WAV answers with µ-law at their own rate and passes compressed answers through. All audio stays in memory. [Live messages](https://developer.apple.com/documentation/watchconnectivity/transferring-data-with-watch-connectivity) can wake a reachable iPhone. Background file delivery has no such timing guarantee. On the watchOS 27.2 simulator, 65,536 bytes went through and 65,537 failed. Each binary message carries at most 60,000 audio bytes, with a 63 KiB limit including its envelope. Only the phone-to-Murmur JSON uses base64. The phone's page, microphone and speaker play no part.

**At Murmur.** The signed-in `POST /murmur/wrist/call` takes start, numbered audio parts, reads and end. Start checks the destination and voice and issues a fresh id tied to the sign-in. Only consecutive parts of the next turn can start transcription. The server advances the turn before waiting, so retrying the final part cannot submit twice. It checks the main agent before transcription and submission. One connection carries the chat, with the same spoken turn and goodbye instructions as on a phone. A quick answer can ride back on the final upload. After 1.2 seconds the phone is free and the watch asks for progress and subsequent parts. The watch checks in every 12 seconds while listening and playing. A repeated start with the same random value and owner returns the live call’s id. End, a change of connection or sign-out clears the call. Lost contact leaves at most 55 seconds of idle time, a turn gets three minutes and a call gets 45 minutes. Only the chat lasts.

**A gap in the call.** [WatchConnectivity](https://developer.apple.com/documentation/watchconnectivity/wcsession/isreachable) needs an activated session, a phone in range and the watch running in the foreground or at high priority in the background. [Live messages can work during a long-running background session](https://developer.apple.com/videos/play/wwdc2021/10003/). Audio gives the app time to run but can’t promise that link. `WristCallLink` keeps the current upload or read in memory. A finished recording takes the place of an idle check-in. The watch keeps listening or playing through a gap, shows “Reconnecting…” after two seconds of lost contact and retries as soon as reachability returns. A missing receipt gets 14 seconds, allowing the phone its own 12. Failed attempts wait half a second, then one, two and at most four. Only an answer resets the 45-second limit, leaving ten seconds before Murmur’s idle timeout. The watch ignores superseded replies and never restarts a call after End.

**App Review.** Connect the iPhone to the review Murmur first and make sure its main agent has a voice for dictation and reading aloud. With the phone reachable, send a short watch message and read the answer. Start a call beside New message, allow the watch microphone, put the iPhone away and ask two questions. Lower your wrist during the reply. Try Mute, unmute and end with the red phone. Find both turns in one new chat on the iPhone. The watch uses background audio for this user-started conversation only. The microphone indicator can stay on during mute, when input is discarded. Dictating a new message still uses the watch keyboard. Add Murmur to a circular slot on the watch face to try the shortcut.

### Notifications on the watch

- A reply already on the wrist needs no alert. The server uses the same chat tag and connection as the page’s `/murmur/presence`, and checks the agent’s link too. The watch has no push address, so it never changes which devices get other notes. A send marks the saved chat before submission. While the watch is active it reads that chat every three seconds, including on Home while waiting for a message it just sent. Opening another chat replaces the mark. It expires seven seconds after the last read or send, even if the watch falls asleep without saying so. During a call the server uses the live call’s saved chat directly, even with the wrist down. Questions that need the phone keep their usual delivery.
- The iPhone alone subscribes. [Apple chooses where to show the alert](https://developer.apple.com/documentation/watchos-apps/taking-advantage-of-notification-forwarding), subject to mirroring, lock and preview settings. When watchOS [asks before presenting](https://developer.apple.com/documentation/watchos-apps/enabling-and-receiving-notifications), the watch silences a matching open chat or call. An alert already sent can still appear. The phone extension can change it but has no [filtering entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.usernotifications.filtering) to discard it.
- The watch installs its notification delegate at launch. A [default tap](https://developer.apple.com/documentation/watchos-apps/presenting-notifications-on-apple-watch) needs no custom category. The phone extension already puts `murmur`, `hermes` and `href` in [userInfo](https://developer.apple.com/documentation/usernotifications/unnotificationcontent/userinfo). Read the agent and saved id from `/chat/<agent>/<id>`. Check the thread when present. The thread alone can’t identify the agent or connection. If only the original `m` and `k` arrive, the paired phone tries to open them. No keys move to the watch. Wait for the signed-in reading before opening the chat. A missing or mismatched destination, unreadable reply or older version without the named read falls back to Home.

**Check on a real watch** with the matching phone, watch and server builds.

1. Lock the phone and lower your wrist while listening, thinking and speaking. Finish a sentence with the screen dim. Raise your wrist and check you hear one answer and see one saved turn. Try with Always On off too.
2. Break contact briefly and restore it. Check the delayed “Reconnecting…” and automatic return. End during a gap and check nothing plays later. On another call, stay out of reach for a minute and check the message and microphone release.
3. Send a message and wait in that chat, then try from Home after sending. Check both devices stay quiet and the answer arrives in place. Check a call through several turns. Another chat or agent should still alert. Lower the wrist for over seven seconds outside a call and check a later reply alerts again.
4. With the phone locked, tap a mirrored reply after leaving the watch app. Try a recent chat and one displaced by four newer chats. Read and reply in each. Check another agent’s note lands on Home. Repeat with previews hidden.

## Notifications

Murmur's server already tells a person's devices what their agents did, with every tab closed (`server/notifications.ts`): each note is encrypted for one device and posted to that device's push address, which a browser gets from its maker's push service. A web view in an app gets no such address, and Apple takes a notification for an app only from whoever holds that app's developer key. So one small shared service stands between, the forwarder (`push/`), and the app signs up exactly as a browser does:

```
Murmur's server ── the note, encrypted for this phone ──▶ the forwarder ──▶ Apple ──▶ the phone, where the app's extension opens it
```

- **The app makes what a browser's subscription has** for each Murmur: a key pair and a secret (`Push.swift` in MurmurKit), stored in the App Group shared with the notification extension (group.com.umbrel.murmur). Its push address is the forwarder's, naming this device's Apple token and which keys to use. The page hands that to Murmur's server as it would a browser's (`subscribe` on the bridge, `src/features/notifications/notifications.ts`), so the server needed no change, and who is told what, and when, is still the server's.
- **The forwarder can't read the note.** It passes the ciphertext to Apple under a notification that says only "Something new from your agents". It keeps rate limits, Apple delivery routes, Live Activity timestamps and hashes of addresses that were left in memory. The gate also keeps hashes of device ids for relay access (see [Anywhere](ANYWHERE.md)). The app declares Device ID for app functionality in its privacy manifest.
- **On the phone, the extension opens the note** (`ios/MurmurNotifications`, RFC 8291 in `Push.swift`) and puts its own title and words in place of the general ones. If it can't, the general ones stand. A tap opens the app at the chat the note is about.
- **With the app in front, a note is quiet and passes**: Murmur's server holds back the one about the chat on screen, so what arrives is another chat's. It slides down as a banner with no sound and no buzz, there to be tapped across, and Notification Center doesn't keep it: the chat is marked as new in Murmur, and so is the way back to it. One from another Murmur of the person's is kept there, since it isn't the one they're in.
- **Opening Murmur clears its notes** (`caughtUp` in `Notifications.swift`), however it was opened: from its icon, a note, a Live Activity or the app switcher. Those of the Murmur on screen go. Another Murmur's stay until it's the one opened. With no connection at all they stay too, since their words may be the only ones the phone has, and go once it's back.
- **One note, once.** Each push is one notification on iOS, and an extension can't hold one back, so the phone must be signed up once. The page sends an id of the phone's own with each address (`phone`), and Murmur's server keeps only the newest address for it. Keys the phone no longer has (it was forgotten or removed and added again, or the Murmur was) belong to nobody: the app tells the forwarder it has left that address ([Leaving](../push/README.md#leaving)) when they go, and again whenever a note still comes to them, so the Murmur sending it hears that the address is gone and stops. Until then such a note says only the general line and comes without a sound.
- **The question is asked once, when Murmur itself is first on screen**: not on the app's own page, not over the loading mark, not during a first run or while the agents gather. The page says when (`settled` on the bridge, `src/features/onboarding/first-open.ts`), and the app holds the question while the page is anywhere under `/welcome`. A Murmur from before it could say is asked a few seconds after its page has drawn. Allowed, the page signs the device up by itself and Settings › Notifications shows it on; refused, that row says so and leads to iOS's Settings. The app never asks again.
- **A build with no forwarder has none of this.** The forwarder's address is `MurmurPushURL` in `Info.plist` (pointed at `https://murmur-push.umbrel.com` in the repo), overridable via `MURMUR_PUSH` in the environment of a debug build. Clearing it produces a build with no `notifications` on the bridge, nothing asked, and no row in Murmur's Settings.

To work on it in the Simulator, run the forwarder with `MURMUR_PUSH_SIMULATOR=<the simulator's id>`, which hands each note to `xcrun simctl push` in Apple's place. Murmur's server only posts to an `https:` address with a public name, never to `localhost`, so put https in front of it: a tunnel, or a name that leads back to your Mac (`127-0-0-1.sslip.io`) with a certificate that both are told to trust, the server (`NODE_EXTRA_CA_CERTS`) and the simulator (`xcrun simctl keychain <its id> add-root-cert <the CA>`). Launch the app with `SIMCTL_CHILD_MURMUR_PUSH=https://<that name>:<port>`. Only a launch by `simctl` carries that: to open the app from its icon, a note or a Live Activity, set `MurmurPushURL` in the built app's `Info.plist` too and sign it again. Build without `CODE_SIGNING_ALLOWED=NO`: the app group and the extension need the entitlements Xcode signs in for the Simulator, which it does with no developer team.

## Develop

You need Xcode 27.1 or newer (the project uses synchronized folders and iOS 27 window-shape APIs for folding iPhones) and Node, as for the rest of Murmur. Without a Mac, or to leave it free, a change can be seen on all of these devices on GitHub's: [`DEVICES.md`](DEVICES.md).

```sh
npm run ios:shell                 # builds the app's own page into ios/Shell/
open ios/Murmur.xcodeproj         # then Run, on a simulator
```

Or from the command line:

```sh
xcodebuild -project ios/Murmur.xcodeproj -scheme Murmur -destination 'platform=iOS Simulator,name=iPhone 17' build
```

A simulator build for captures or smoke runs must be ad hoc signed (`CODE_SIGN_IDENTITY=- CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=NO`): with `CODE_SIGNING_ALLOWED=NO` there are no entitlements, so no app group, and the cards can’t be answered.

To give the app a Murmur, run one with `npm start` and open Settings › Devices › Add a device there (the first code asked for turns Anywhere on). Copy the code and paste it under **Enter the code**, or hand it to the app as the Camera would:

```sh
xcrun simctl openurl booted 'murmur://anywhere/…'
```

The Simulator has no camera to scan with.

For the companion, install the matching watchOS simulator runtime and pair an iPhone simulator with an Apple Watch simulator. Build the Murmur scheme for the phone and run MurmurWatch on its watch. The phone build embeds both the watch app and its complication. For the simulator tests, run `xcodebuild test -scheme MurmurKit-Package -destination 'platform=iOS Simulator,id=<phone id>' -parallel-testing-enabled NO` from `ios/MurmurKit`. The Xcode project shares the Buddy drawing and the message types by file so the watch doesn’t link the phone’s networking library.

### Pictures of the island and the Lock Screen

[`ios/tools/live-shots`](../ios/tools/live-shots/README.md) makes a phone of its own, installs the debug build and takes each picture in light and dark. It can also record a change and lay out the frames side by side. On the Duo it folds and unfolds the same phone and takes each picture from the display that's on. No connection is needed. Only on a Simulator launched with `MURMUR_SHOTS=1` does `DebugLive` also take `sample` in the file above to start a call or work locally. Without a Mac, a script can put one up on GitHub's ([`DEVICES.md`](DEVICES.md#a-script)).

### Without a simulator

The relay runs on a Mac, where a browser stands in for the web view:

```sh
cd ios/MurmurKit
swift test                                                     # the relay, the kept copy, codes, the API
MURMUR_AT=localhost:3000 swift run murmur-relay --shell ../Shell   # then open http://127.0.0.1:28687
```

`murmur-relay` reaches a Murmur at a plain address instead of by its key (`MURMUR_AT`, `localhost:3000` unless told), whatever Murmur a code names, through a stand-in carrier (`DirectCarrier` in `Direct.swift`, which the tests use too). It asks for no cookie, so it's for development only. Stop it before running the app in a simulator: they would both want the same port, and the app would take the next one, where its page has other storage.

The app's own page also runs under `npm run dev:web` at `/native.html`, against a pretend relay (`?mock=…`).

## What only a device shows

The simulator can't show these, so they are checked on a phone before a release:

- **Apple Watch.** Check dictation, the complication and a single mirrored alert with previews hidden. For calls, check a first microphone grant and refusal, the watch speaker and AirPods, soft speech and background noise, no echo into the next turn, haptics while active, mute and prompt release on End. Lower the wrist through several turns with the iPhone locked and its page asleep. Check interruption by another call, a switch of Murmur, walking out of range, battery use and the delay on Bluetooth and Wi-Fi.
- **A call with the app off the screen** (below): that the agent still hears you and is heard from the Home Screen, another app and the Lock Screen. The Simulator ends a web view's microphone the moment the app leaves the screen.

- Scanning a code with the real camera: iOS's question with its reason, a code read from a screen at arm's length and at an angle, in a dim room, and what the app says after Don't Allow.
- A notification arriving with the app closed: the extension putting the note's own words on it, a tap opening that chat, and Apple's real service in place of the Simulator's stand-in (the Simulator shows the general words, since it starts no extension for a handed-over note).
- An agent at work reaching the Dynamic Island with the app away: Apple delivering "asking" and "done" to a real activity, the island's smallest form beside another app's, and a tap on the Lock Screen's card.
- Reaching Murmur from another network, over mobile data: the Simulator shares the Mac's network, so its connection is always direct.
- Launch time, and scrolling and keyboard feel at 120 Hz.
- Haptics: each kind on a real phone (the list in docs/MOTION.md, "Haptics"), and that a call's pickup, mute and end are felt with the microphone open.
- The cards in the island and on the Lock Screen, most important first:
  1. A wait reaching its time with the app not running: the card redrawn as “Asking again” at the deadline, pushed or local, and expired answers gone.
  2. The time from releasing Allow, Don’t allow, Try now or Cancel to the card changing, from a cold app, on the Lock Screen and held open, with Face ID in the way.
  3. The answers and Unmute refused until the phone is unlocked, while Mute and End still work on a locked phone, and the microphone really let go after End.
  4. Hidden previews: the words, the command and the call's own words replaced by the state on a locked phone.
  5. One haptic for each question, the first time it can be answered.
  6. Pushes arriving in order while the app is asleep.
  7. The always-on display, StandBy, the Watch's small card and CarPlay.

## Not yet

- **Notifications, verified on a real device.** Everything is built (above) and `MurmurPushURL` in `Info.plist` already points at `https://murmur-push.umbrel.com`; it waits on developer signing/entitlements and end-to-end confirmation on a physical iPhone. A device that was off when several notes came is told the latest only (Apple keeps one), and the app doesn't yet ask Murmur for the ones it missed, as a browser does.
- **An agent at work in the Dynamic Island, verified on a real device.** Built (above) and wired to the same forwarder; waiting on signing and physical-device confirmation.
- **Sharing into Murmur** from other apps (a share extension).
- **A Hermes with no Murmur.** The app opens a Murmur. Someone with only a bare Hermes is shown how to get Murmur, under where the code is.
- **Signing and the App Store.** The project builds unsigned for the simulator. A release needs a development team, the bundle identifier registered, the app's App Store id in the build (`MURMUR_APP_STORE_ID`, for the way to an update), and a Murmur that App Review can reach.

# Murmur on every device

A change can be seen in Murmur's own apps on an iPhone, an iPad, a folding phone, an Apple Watch, an Android phone, a Mac and an umbrelOS, without having any of them, or a Mac. They run on GitHub's machines, each with the app only just installed and a Murmur of its own to connect to. What comes back is pictures in light and dark, recordings, and what went wrong.

```sh
node dev/devices/ask.ts iphone android
```

That sends what's changed in this checkout, waits, and puts it all in `test-results/devices/<run>/<device>/`. Nothing has to be committed or pushed. It needs [`gh`](https://cli.github.com), signed in as someone who can push to the repository.

| | |
|---|---|
| `ask.ts iphone android` | The tour ([`tour.ts`](../dev/devices/tour.ts)): the first page, connecting, Home, an answer coming in, and Settings |
| `ask.ts duo --script check.ts` | A script of your own (below). It can be anywhere on this computer, and is sent along |
| `ask.ts iphone --before` | Without the change too, and for each picture a sheet with before and after side by side, in light and in dark |
| `ask.ts iphone --branch new-home` | Starts from a branch on GitHub and not from master, for a change too big to send along (about 45 KB, gzipped) |
| `ask.ts ios-tests android-tests` | The apps' own unit tests, and Android's lint |
| `ask.ts 52265431279` | Waits for a run that's already been asked for, by its number |

It exits with 1 if anything failed. A file git hasn't been told of is left out, and named: `git add -N <file>` puts it in.

## The devices

| Name | | The tour takes |
|---|---|---|
| `iphone`, `duo`, `ipad` | iPhone 18 Pro, iPhone Duo and iPad Pro 11-inch, in Xcode's simulator | 4 to 8 minutes |
| `watch` | Apple Watch Series 12, with the iPhone it belongs to | 9 to 13 |
| `"iPhone 17e"` | Any other iPhone, iPad or Apple Watch, by Xcode's own name for it | |
| `android`, `android-fold`, `android-tablet` | Pixel 9, Pixel 9 Pro Fold and Pixel Tablet, in Google's emulator | 5 to 9 |
| `android-14`, `android-15`, `android-16` | A Pixel 9 that still has that Android. The three above have the newest, 17 | 5 to 9 |
| `mac` | The Mac app, in its window on a real desktop | 2 to 4 |
| `umbrelos`, `umbrelos-2.0.1` | Murmur as an app on umbrelOS, installed from its app store and opened in a browser past its login. The newest umbrelOS we know of, or the one named | 4 to 6 |
| `browser`, `browser-phone` | Chrome, at a computer's size or a phone's | 2 |

They all go at once, each on a machine of its own. A phone's app takes two of those minutes to build, and a run goes without them when GitHub still has the same app from an earlier one. Now and then a Mac is slow, and takes twice as long.

## A script

```ts
import type { Script } from './device.ts'

const check: Script = async ({ device, home }) => {
  await home.chat('Plan a quiet weekend in Lisbon', 'Saturday: the tile museum, then lunch.', 'A weekend in Lisbon')
  await device.connect(home)
  await device.tap('A weekend in Lisbon')
  await device.sees('the tile museum')
  await device.shot('chat')
}

export default check
```

It's the same for every device. It runs beside the files in `dev/devices/`, so that's where its imports are from. Try it here first, in a browser, which takes under a minute:

```sh
node dev/devices/run.ts browser-phone --script check.ts
```

In a browser it can show a change beside what was there before it, too:

```sh
node dev/devices/run.ts browser browser-phone --script check.ts --before
```

That goes through the script at a computer's size and at a phone's, with the change and without it (the last commit this checkout shares with `origin/master`). All four go at once, each with a Hermes of its own, so it takes about a minute. `test-results/devices/browser/` and `test-results/devices/browser-phone/` then have the pictures, and for each one a sheet with before and after side by side, in light and in dark. Without `--script` it's the tour.

Hermes is installed the first time, which takes a minute or two, and stays for the next. `HERMES_IMAGE=minimum` in front of the command makes it the oldest one Murmur supports, and `HERMES_IMAGE=<image>` any other, in Docker.

**`device`** starts with Murmur just installed and open.

| | |
|---|---|
| `connect(home)` | Connects it as a person does, and goes on to Home |
| `tap('Send')`, `tap({ x, y })` | Presses what says these words, once it's there and has stopped moving: a button or a field by its name, or any text, on the page or the system's own. Or a place, in parts of the screen. `{ hold: 1 }` keeps the finger there |
| `sees('…')`, `gone('…')` | Waits until these words are there, or aren't any more. After 45 seconds it gives up, as `tap` does (20 in a browser), and `sees('…', 120)` waits longer |
| `type('…')` | Types into the field that was tapped, once a phone's keyboard is up |
| `swipe('up')`, `drag(from, to)` | |
| `shot('home')` | A picture in light and in dark, once everything has come to rest. `shot('home', ['dark'])` for one |
| `film('answer', async () => { … })` | Films what happens in the meantime |
| `look('dark')` | Light or dark, from then on |
| `open()` | Opens the app afresh |
| `page((x) => …, x)` | Runs a function in the app's page, and answers what it returns. It's sent there as its source, so it can use only what it's given |

Some can do more:

| | |
|---|---|
| iPhone, iPad | `(device as Apple)` has `turn('landscapeLeft')`, `textSize('extra-large')`, `leave()` to the Home Screen, `lock()`, and `simctl(…)` for any of simctl's own commands. A Duo has `fold(90)` too: 0 is closed, 180 is flat |
| Apple Watch | `(device as Watch).phone` is its iPhone |
| Android | `turn('landscape')`, `textSize(1.3)`, `leave()` and `shell('…')` |
| Browser | `resize(width, height)` |

An iPhone goes without its wallpaper, widgets and Live Activities, which make it start about three minutes later. A script that's about them says so:

```ts
const check: Script = async ({ device }) => {
  const iphone = device as Apple
  await iphone.live({ sample: 'work', title: 'Plan the Lisbon trip' })
  await iphone.lock()
  await iphone.tap('Allow') // iOS asks, the first time
  await iphone.shot('at-work')
}
check.scenery = true
```

`live` puts up a Live Activity, or changes the one that's up, with no agent at work. [`samples.mjs`](../ios/tools/live-shots/samples.mjs) has one of each kind. A change has to come within half a minute of leaving or locking the phone, which is as long as iOS lets Murmur go on.

**`home`** is a Murmur with a Hermes that has nothing in it yet. Its model is a stand-in with scripted answers ([`fake-model.ts`](../test/contract/fake-model.ts)).

| | |
|---|---|
| `chat(ask, answer, title)` | Has a chat that's already there |
| `answers(ask, answer, title, calls)` | What the agent will answer to these words, a word at a time. `calls` are tools it uses first: `[{ name: 'terminal', args: { command: 'uptime' } }]` |
| `url` | Where a browser on that machine opens it |

`home`'s Hermes is installed from its own source, away from umbrelOS, as someone might have it on their own computer. Only `umbrelos` runs the Hermes that comes with Murmur, so between them a run covers both.

## Everything here is public

The repository is public, and so are its runs: what was sent, the logs, the pictures and the recordings, for as long as they're kept (5 days), and the run itself after that.

- Send only what could go to master today. A security fix that isn't out yet, a private note or anyone's real chats don't belong in a run, or in its name.
- The runs have no secrets, and get none. Nothing in them is signed as Umbrel's, sends a real notification or uses a real model, so there's nothing to leak and nothing to pay for.
- Only someone who can push can ask for one, and it runs only commits that are already on its branch. Don't try out a stranger's pull request this way: read it first, then send it as your own change.
- While a run is going on, whoever has its pairing code could use that Murmur. A script shouldn't print it, and the pictures of a run only come out when it's over.

GitHub's standard machines cost a public repository nothing. The larger ones do, even there, so `runs-on` in [`devices.yml`](../.github/workflows/devices.yml) stays with the standard ones. Five Macs can be on at once for the whole organization, releases included, and what's asked for beyond that waits its turn.

## What it doesn't show

A camera, a microphone, haptics, real notifications, another network, or how fast it is: a simulator on a shared Mac is many times slower than a phone. [`IOS.md`](IOS.md#what-only-a-device-shows) and [`ANDROID.md`](ANDROID.md#what-only-a-device-shows) have the whole list.

## How it's made

[`devices.yml`](../.github/workflows/devices.yml) gives each device a machine of its own, and [`run.ts`](../dev/devices/run.ts) does the rest there. What a script can do is in [`device.ts`](../dev/devices/device.ts), and how each device does it in a file of its own.

- **iPhone, iPad and Apple Watch** ([`apple.ts`](../dev/devices/apple.ts)). Xcode's `simctl` opens the app and takes the pictures. It has no way to touch the screen, so [`apple/hand.m`](../dev/devices/apple/hand.m) does that from inside the simulator, with the same events Xcode's own Device Hub sends. None of that is a public interface, and a new Xcode may need a change there. The page is asked through two hooks a debug build has (`DebugEval` in `WebScreen.swift`). What the system says, and all that a watch says, is read off the picture ([`apple/words.swift`](../dev/devices/apple/words.swift)). Most of what comes with iOS, such as Siri, Health and Spotlight, is left asleep ([`apple/asleep.ts`](../dev/devices/apple/asleep.ts)): all of it at once is more than GitHub's Macs can carry.
- **Android** ([`android.ts`](../dev/devices/android.ts)). `adb` does it all, with the page over DevTools. Its films are half as wide and half as high as the screen, for the emulator can't keep up with more.
- **Mac** ([`desktop.ts`](../dev/devices/desktop.ts)). The packaged app, unsigned, with a real mouse, and pictures of the screen, so what macOS draws around it is in them.
- **umbrelOS** ([`umbrelos.ts`](../dev/devices/umbrelos.ts)). It runs in a container, and installs the package in `umbrel/murmur` with an image built from the change.

A phone's app and an installed Hermes take minutes to make but rarely change, so GitHub keeps them for the next run, each under a key made of what it's made from ([`ready.ts`](../dev/devices/ready.ts)). Murmur's own pages come from its server and are built each time.

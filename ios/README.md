# Murmur for iPhone, iPad and Apple Watch

The iPhone and iPad app shows a person's own Murmur in a web view, at home and away from it. On Apple Watch, see the main agent, read recent replies and start a chat by typing or dictating. The paired iPhone needs to be reachable and connected to a Murmur with [Watch support](../docs/IOS.md#apple-watch). There’s nothing to connect on the watch.

**Call on Apple Watch** appears beside New message when your agent has a voice for dictation and reading aloud. Tap the phone, allow the microphone and talk when you see Listening. Pause or tap the Buddy to send. Hear the reply on your watch or connected headphones, then speak again. The red phone hangs up. You’ll find the call in one chat on your iPhone. [How calls work, what to test on a real pair and App Review notes](../docs/IOS.md#a-call-on-the-watch).

**Call my agent** is ready in Shortcuts. On an iPhone with an Action button, go to **Settings → Action Button → Shortcut → Choose a Shortcut** and pick **Call my agent** under Murmur. Or say “Siri, call my agent in Murmur.”

- [`docs/IOS.md`](../docs/IOS.md): how it works, and how to build and run it.
- [`docs/APPS.md`](../docs/APPS.md): why it's built this way, what's been tried, and what's left before it ships.
- [`docs/ANYWHERE.md`](../docs/ANYWHERE.md): how the app reaches Murmur, at home and away, by a code shown once.
- [`push/README.md`](../push/README.md): the forwarder its notifications come through.

Pairing needs Keychain access, including in the simulator. An unsigned build without that entitlement can show the first screens but cannot save its connection key.

| | |
|---|---|
| `Murmur/` | The app: its window, the web view and bridge, the window's shape, the way to Murmur (Anywhere), notifications, Live Activities |
| `MurmurKit/` | The relay and everything under it (the Murmurs this device knows, the kept copy, the app's own page's API), as a Swift package with no dependencies. `swift test` runs it on a Mac |
| `MurmurNotifications/` | The extension that reads a notification and shows its words |
| `MurmurLive/` | A call, and an agent at work, in the Dynamic Island and on the Lock Screen |
| `MurmurWatch/` | The watchOS companion. It shares the Buddy with MurmurLive and its messages with MurmurKit |
| `MurmurComplication/` | The circular shortcut on the watch face |
| `Shared/` | What the app and its extensions both use |
| `Shell/` | The app's own page, built by `npm run ios:shell` (not kept in git) |

# Murmur for iPhone and iPad

A small Swift app that shows a person's own Murmur in a web view, at home and away from it.

- [`docs/IOS.md`](../docs/IOS.md): how it works, and how to build and run it.
- [`docs/APPS.md`](../docs/APPS.md): why it's built this way, what's been tried, and what's left before it ships.
- [`docs/ANYWHERE.md`](../docs/ANYWHERE.md): reaching Murmur away from home.
- [`push/README.md`](../push/README.md): the forwarder its notifications come through.

| | |
|---|---|
| `Murmur/` | The app: its window, the web view and bridge, the window's shape, Anywhere, notifications, Live Activities |
| `MurmurKit/` | The relay and everything under it, as a Swift package with no dependencies. `swift test` runs it on a Mac |
| `MurmurNotifications/` | The extension that reads a notification and shows its words |
| `MurmurLive/` | A call, and an agent at work, in the Dynamic Island and on the Lock Screen |
| `Shared/` | What the app and its extensions both use |
| `Shell/` | The app's own page, built by `npm run ios:shell` (not kept in git) |

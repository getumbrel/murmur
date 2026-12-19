# Murmur for Android

A small Kotlin app that shows a person's own Murmur in a web view, on phones, folding phones and tablets.

Hold Murmur’s icon and tap **Call my agent**. To keep it on your Home screen, tap **+** beside the shortcut or drag it into place, depending on your phone.

- [`docs/ANDROID.md`](../docs/ANDROID.md): where it differs from the iPhone app, and how to build and run it.
- [`docs/IOS.md`](../docs/IOS.md): how the arrangement works. Android follows it.
- [`docs/APPS.md`](../docs/APPS.md): why it's built this way, what's been tried, and what's left before it ships.

| | |
|---|---|
| `relay/` | The relay, as plain Kotlin for the JVM. `./gradlew -p relay test` runs it with no Android SDK |
| `app/` | The app: its window and cover, the web views and bridge, the window's shape, the way to a Murmur, calls |
| `app/src/main/assets/shell/` | The app's own page, built by `npm run android:shell` (not kept in git) |

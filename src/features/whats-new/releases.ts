// What's new in Murmur, release by release: the few slides an updated Murmur
// shows once, the first time it's opened and idle on Home (whats-new.tsx).
//
// Adding a release's slides:
//   1. Its pictures go in public/whats-new/<version>/, a light and a dark one
//      each, WebP, 4:3 (they're drawn in a 4:3 box, so nothing moves as they
//      load), about 800×600 and well under 200 KB. Real screens of Murmur, not
//      drawings of things it doesn't do.
//   2. Add `'<version>': [...]` below: at most four slides, each one picture,
//      one short headline and one sentence.
// Only the newest release's slides are ever shown, so a release with nothing
// to say needs no entry, and someone who skipped a few sees only the latest.

export type Slide = {
  /** Its pictures' name in public/whats-new/<version>/: `<picture>-light.webp` and `<picture>-dark.webp`. */
  picture: string
  /** What the picture shows, for a screen reader. */
  alt: string
  title: string
  body: string
  /** Its own last button, in place of Next while it holds: Get the app opens the way to Murmur's app (features/get-app). */
  action?: 'get-app'
  /** About something only a browser needs to hear: left out in Murmur's own app. */
  browserOnly?: true
  /** About Devices, so left out where this Murmur can't have them, or can't say. */
  devices?: true
  /** About something an iPhone brings (the Watch app): left out in the Android app. */
  iphone?: true
  /** How the Android app shows and says it, where an Android phone does it another way. */
  android?: Pick<Slide, 'picture' | 'alt' | 'body'>
}

// The first version after 0.20.0, whether the next build is a patch or a minor release.
export const RELEASES: Record<string, Slide[]> = {
  '0.22.2': [
    {
      picture: 'stores',
      alt: 'Murmur’s Home on an iPhone and an Android phone, with the Murmur app icon.',
      title: 'Now in the App Store and Google Play',
      body: 'Murmur for iPhone and Android is out of beta.',
      action: 'get-app',
      browserOnly: true,
      devices: true,
    },
    {
      picture: 'shortcut',
      alt: 'A thumb on the iPhone’s Action button, and a call with Hermes opening.',
      title: 'Call your agent in one press',
      body: 'Put Call my agent on your iPhone’s Action button, or on your Android Home screen.',
      devices: true,
      android: {
        picture: 'shortcut-android',
        alt: 'Holding Murmur’s icon on Android shows Call my agent.',
        body: 'Hold Murmur’s icon, then drag Call my agent onto your Home screen.',
      },
    },
    {
      picture: 'watch',
      alt: 'Murmur on Apple Watch: the main agent, New message and Call.',
      title: 'Murmur on Apple Watch',
      body: 'Message or call your main agent, right from your wrist.',
      devices: true,
      iphone: true,
    },
  ],
  '0.22.0': [
    {
      picture: 'home',
      alt: 'Murmur’s new Home on a phone: the agents in a row at the top, and every chat below, by day.',
      title: 'A beautiful redesign',
      body: 'Every screen is new, with your agents in a row at the top and every chat a tap away.',
    },
    {
      picture: 'steer',
      alt: 'Holding Send shows Ask next and Change course above the message box.',
      title: 'Ask next or change course',
      body: 'Thought of something while your agent replies? Hold Send to choose.',
    },
    {
      picture: 'call',
      alt: 'A call with Hermes showing what it’s doing: reading what the rebate covers, with two finished steps.',
      title: 'Calls show each step',
      body: 'See what your agent is doing as you talk, like searching the web or reading a page.',
    },
    {
      picture: 'apps',
      alt: 'Murmur on an iPhone and an Android phone, each showing its chats.',
      title: 'Murmur for iPhone and Android',
      body: 'Your agents, in your pocket, from anywhere.',
      action: 'get-app',
      browserOnly: true,
      devices: true,
    },
  ],
  '0.20.1': [
    {
      picture: 'apps',
      alt: 'Murmur on an iPhone and an Android phone, each showing its chats.',
      title: 'Murmur for iPhone and Android',
      body: 'Your agents, in your pocket, from anywhere.',
      action: 'get-app',
      browserOnly: true,
      devices: true,
    },
    {
      picture: 'devices',
      alt: 'A phone scanning the code shown in Add a device on a computer.',
      title: 'Add a device with a code',
      body: 'In Settings › Devices, choose Add a device and scan the code with your phone.',
      browserOnly: true,
      devices: true,
    },
    {
      picture: 'private',
      alt: 'The same chat at home and away, with a lock between the two phones.',
      title: 'Works at home and away',
      body: 'Your connection stays encrypted all the way to your Murmur, wherever you are.',
      browserOnly: true,
      devices: true,
    },
  ],
}

/** A slide's picture, light or dark, from wherever the page's files are served. */
export const pictureOf = (version: string, slide: Pick<Slide, 'picture'>, dark: boolean) =>
  `${import.meta.env.BASE_URL}whats-new/${version}/${slide.picture}-${dark ? 'dark' : 'light'}.webp`

// What's new in Murmur, release by release: the few slides an updated Murmur
// shows once, the first time it's opened and idle on Home (whats-new.tsx).
//
// Adding a release's slides:
//   1. Its pictures go in public/whats-new/<version>/, a light and a dark one
//      each, WebP, 4:3 (they're drawn in a 4:3 box, so nothing moves as they
//      load), about 800×600 and well under 200 KB. Real screens of Murmur, not
//      drawings of things it doesn't do. A slide about a screen that looks
//      different on a computer can have a `wide` pair too, 16:10, 1280×800.
//   2. Add `'<version>': [...]` below: at most six slides, each one picture,
//      one short headline and one sentence.
// Only the newest release's slides are ever shown, so a release with nothing
// to say needs no entry, and someone who skipped a few sees only the latest.
// Settings shows the newest one that has something for that page, so once a
// release has a slide for everyone, the ones before it can go.

export type Slide = {
  /** Its pictures' name in public/whats-new/<version>/: `<picture>-light.webp` and `<picture>-dark.webp`. */
  picture: string
  /** What the picture shows, for a screen reader. */
  alt: string
  /** What its picture for a wide screen shows, Murmur as it is on a computer: `<picture>-wide-light.webp` and `<picture>-wide-dark.webp`. */
  wide?: string
  title: string
  body: string
  /** Its own last button, in place of Next while it holds: Get the app opens the way to Murmur's app (features/get-app). */
  action?: 'get-app'
  /** About something only a browser needs to hear: left out in Murmur's own app. */
  browserOnly?: true
  /** About Devices, so left out where this Murmur can't have them, or can't say. */
  devices?: true
  /** About projects, so left out where no Hermes here can keep them, or none has said. */
  projects?: true
  /** About a routine an agent suggests by itself, so left out where no Hermes here does that, or none has said. */
  suggests?: true
  /** About taking over an agent's browser, so left out where there's no screen to see it on. */
  hands?: true
  /** About a saved card for any website, so left out where the Hermes here can't keep one, or hasn't said. */
  cards?: true
  /** About apps for agents besides the main one, so left out where there are none, or where no app can be signed in to. */
  apps?: true
  /** About something an iPhone brings (the Watch app): left out in the Android app. */
  iphone?: true
  /** How the Android app shows and says it, where an Android phone does it another way. */
  android?: Pick<Slide, 'picture' | 'alt' | 'body'>
}

export const RELEASES: Record<string, Slide[]> = {
  '0.26.1': [
    {
      picture: 'cards',
      alt: 'A saved Visa with Use on any website switched on, and the three shops it’s been used on.',
      wide: 'Murmur on a computer: a saved Visa with Use on any website switched on, and the three shops it’s been used on.',
      title: 'One card for every shop',
      body: 'Save a card once, and your agent can use it on any website.',
      cards: true,
    },
    {
      picture: 'ask',
      alt: 'A red kettle in an online shop, and Hermes asking to pay there with your Visa.',
      wide: 'Murmur on a computer: a red kettle in an online shop, and Hermes asking to pay there with your Visa.',
      title: 'It asks you first, every time',
      body: 'Your agent shows you the website, and waits for your OK before it fills in your card.',
      cards: true,
    },
    {
      picture: 'apps',
      alt: 'An agent called Juniper can now use Notion, with two more agents to add it for.',
      wide: 'Murmur on a computer: an agent called Juniper can now use Notion, with two more agents to add it for.',
      title: 'Apps for every agent',
      body: 'Connect apps like Notion to any of your agents, not only your main one.',
      apps: true,
    },
  ],
  '0.25.0': [
    {
      picture: 'ahead',
      alt: 'You mention a flight to Lisbon, and Hermes offers to remind you to check in the day before.',
      wide: 'Murmur on a computer: you mention a flight to Lisbon, and Hermes offers to remind you to check in the day before.',
      title: 'An agent that thinks ahead',
      body: 'Mention a trip or a deadline, and your agent offers to keep an eye on it for you.',
      suggests: true,
    },
    {
      picture: 'hand',
      alt: 'A card saying Hermes needs a hand, with an airline’s sign-in page and a button to take over.',
      wide: 'Murmur on a computer: a card saying Hermes needs a hand, with an airline’s sign-in page and a button to take over.',
      title: 'It asks when it needs you',
      body: 'When a site wants a sign-in or a code, your agent shows you the page and waits.',
      hands: true,
    },
    {
      picture: 'viewer',
      alt: 'You’re in control of Hermes’s browser on a phone, on an airline’s sign-in page, with a button to hand it back.',
      wide: 'Murmur on a computer: you’re in control of Hermes’s browser, on an airline’s sign-in page, with a button to hand it back.',
      title: 'Take over its browser',
      body: 'Do that step yourself, even from your phone, then hand the page back.',
      hands: true,
    },
  ],
  '0.24.0': [
    {
      picture: 'project',
      alt: 'A project called Spring launch: two agents looking over its tile, New chat, and what they know about it.',
      wide: 'Murmur on a computer, open on a project called Spring launch: its chats on the left, and what they know about it.',
      title: 'Projects for the big things',
      body: 'Give a launch or a campaign a place of its own, with all its chats together.',
      projects: true,
    },
    {
      picture: 'offer',
      alt: 'An agent offering to make a chat about a product launch a project, with the three things it would know.',
      wide: 'Murmur on a computer: an agent offering to make a chat about a product launch a project, with the three things it would know.',
      title: 'It starts with a chat',
      body: 'When one turns into something bigger, your agent offers to make it a project.',
      projects: true,
    },
    {
      picture: 'noted',
      alt: 'What Spring launch knows: five notes, with the two just added lit up.',
      wide: 'Murmur on a computer, showing what Spring launch knows: five notes, with the two just added lit up.',
      title: 'Your agent takes notes',
      body: 'As you talk, it writes down what matters, and you can change any of it.',
      projects: true,
    },
    {
      picture: 'knows',
      alt: 'A new chat in Spring launch, showing five things Hermes already knows.',
      wide: 'Murmur on a computer: a new chat in Spring launch, showing five things Hermes already knows.',
      title: 'Never explain it twice',
      body: 'Every new chat in a project starts out knowing what’s in the notes.',
      projects: true,
    },
    {
      picture: 'side-chats',
      alt: 'A card saying Hermes started three chats, each with a line on how it’s going.',
      wide: 'Murmur on a computer: three chats Hermes started, listed on the left and on a card saying how each is going.',
      title: 'Work on several things at once',
      body: 'In a project, ask for a few things and your agent gives each a chat of its own.',
      projects: true,
    },
    {
      picture: 'stores',
      alt: 'Murmur’s Home on an iPhone and an Android phone, with the Murmur app icon.',
      title: 'Now in the App Store and Google Play',
      body: 'Murmur for iPhone and Android is out of beta.',
      action: 'get-app',
      browserOnly: true,
      devices: true,
      // It ends the news about projects: alone, it would be 0.23's again, and count as this release's.
      projects: true,
    },
  ],
  '0.23.0': [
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
  ],
}

/** The picture a slide has for this screen: its wide one where there's room for a dialog, if it has one. */
const nameOf = (slide: Pick<Slide, 'picture' | 'wide'>, wide: boolean) => (wide && slide.wide ? `${slide.picture}-wide` : slide.picture)

/** A slide's picture, light or dark, from wherever the page's files are served. */
export const pictureOf = (version: string, slide: Pick<Slide, 'picture' | 'wide'>, dark: boolean, wide: boolean) =>
  `${import.meta.env.BASE_URL}whats-new/${version}/${nameOf(slide, wide)}-${dark ? 'dark' : 'light'}.webp`

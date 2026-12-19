# Murmur motion

Motion in Murmur is how the app shows it's alive. Agents have presence, the interface responds the instant you touch it, and nothing moves without a reason. Aim for the feel of iOS and Dynamic Island, not a demo reel.

## Laws

1. **Respond within 100ms.** Every press gives immediate feedback: `scale(.97)` on `:active`, or a fill change.
2. **Entering or leaving: ease-out. Moving on screen: ease-in-out or a spring. Hover: `ease`, ≤150ms, and only for `(hover:hover) and (pointer:fine)`.** Never use ease-in, and never use linear except for spinners and shimmer.
3. **Keep UI under 300ms.** Sheets take 260–320ms (springs), content entrances 380–460ms, and exits are about 20% faster than entrances.
4. **Animate only `transform` and `opacity`.** Use the `filter: blur()` mask under 12px, and only on small elements. Never animate height on long lists. To grow a single block, use `AnimatedHeight`-style measured springs.
5. **Nothing appears from nothing.** Start from `scale(.95–.97)` with opacity 0 and a small y offset (6–12px), never from `scale(0)`. Set `transform-origin` to the element's source, such as the button that opened it or the composer for a sent bubble.
6. **Springs carry intent.** Make gestures and anything interruptible a spring:
   - Default: `{type:'spring', duration:.35, bounce:0}`.
   - Playful moments like a buddy, a creation or a success: `bounce .15–.25`.
   - Drag release: inherit velocity.
7. **Animate rare moments richly and frequent ones barely.** Onboarding, creating an agent and the first message deserve choreography. Typing, sending and scrolling must be instant and quiet.
8. **Paired elements share timing.** A sheet and its scrim, or a card and its receipt, use the same curve and duration.
9. **Reduced motion is designed, not deleted.** Under `prefers-reduced-motion`, swap movement for a short crossfade (≤150ms) or no animation. Keep state legible without motion: a buddy's state must also show through eyes, colour or label.
10. **Use the main thread sparingly.** Streaming must never re-render the whole thread. Prefer CSS keyframes for repeating loops (buddies, shimmer), and use `motion` for layout and gestures.

## Curves (`src/styles.css`)

| Token | Value | Use |
|---|---|---|
| `--ease-out` | `cubic-bezier(.16,1,.3,1)` | Entrances, reveals |
| `--ease-sheet` | `cubic-bezier(.32,.72,0,1)` | Sheets, pushes, layout morphs |
| `--ease-spring` | `cubic-bezier(.34,1.4,.64,1)` | Small overshoots: toggles, badges |

A CSS transition has to name the property that changes. Tailwind's `translate-*`, `scale-*` and `rotate-*` set `translate`, `scale` and `rotate`, not `transform`: `transition-[opacity,translate]` plays, `transition-[opacity,transform]` over the same classes plays nothing (`transition-transform` names all four).

## Signature moments

- **Murmuration (welcome).** The hero. Dots never simply become buddies: the flock *makes* them. The whole sequence runs on one clock in one rAF loop (`features/onboarding/murmuration.ts`), drawing the canvas and setting the mark's transform and opacity directly, with no React renders. It pauses with the tab, and a tap anywhere settles it. The app's own page plays the same one on a first launch, rising out of the launch colour, and then carries the landed mark on: it glides up and shrinks into the lockup as the Buddy rises where it stood (`features/native/meet.ts`), one mark all the way, never two.
  - **0–0.74s, flock.** A rippling sheet of dots turns in 3D, violet on one wing and coral on the other, and fades in over 450ms.
  - **0.74–1.56s, spiral home.** Each wing curls in on its own side, mirrored, and every bird takes a seat inside its buddy's silhouette. The leading edge goes first, the last bird 240ms later. The silhouettes are read off the live mark's own paths, so they can't drift from it. The buddies form 10% of the mark's height apart and at 86% size, and each dot warms from its wing's colour into the buddy's own gradient as it lands. For a beat they read as dotted buddies.
  - **1.48–1.78s, swell.** The dots grow from the middle out until they run together. Clipped to each silhouette, they reveal that buddy as the mark draws it, lit and with its eyes shut. The bodies plump up to full size on a spring (ζ .42), so the inflate overshoots a touch.
  - **1.66–1.9s, meet.** They lean back a hair, then fall in toward each other with a 4px hop, tipping in about 4°. They straighten as they bump, then squash into the floor together (9%, then a struck spring, ζ .3).
  - **1.92–2.08s, hand-over.** The live mark fades in over the canvas mid-wobble, squashing from the same point, the middle of their feet. The only visible change is the seam where violet melts into coral, and their shadow landing.
  - **2.16s, wake.** The eyes open from shut (scaleY .1 → 1.14 → 1, 340ms), coral 90ms after violet. Each blinks once about a second later, then they fall back into their own rhythms, and the breath starts from rest.
  - **2.26s, words.** The title, then the line, then Get started rise in.
  - **Cost.** Under 2ms of script a frame at 4× CPU throttle, with no dropped frames. Each buddy's portrait is painted to a bitmap once, so the volume filter never re-runs.
  - **Reduced motion, or coming back:** everything is in place from the first frame, still, with no blink.
- **The code (Add a device).** A flock that lands. One canvas over the window, only while something flies, on one clock in one rAF loop (`features/anywhere/flight.ts`, sharing the murmuration's helpers in `lib/flock.ts`); the still drawing and the flock read one plan (`features/anywhere/code-art.ts`), so the hand-over is the same shapes in the same places. Everything is seeded from the code's letters, so a code plays the same way every time.
  - **On its way.** A few hundred dark birds wheel inside the paper tile.
  - **Landing, 560ms.** Each dark module takes its seat, the finder patterns first, the data rippling out from them, each bird curling a little its own way; the still drawing comes up under the last of them in 100ms, and the canvas goes.
  - **Waiting.** Nothing inside the code or its quiet zone moves, to the pixel (the scan gate checks): only the Buddies in the middle blink and now and then glance about together, and a faint halo breathes outside the tile. The sheet looks for the device every 500ms while a live code is in front of someone.
  - **Run out.** The ink drains to grey and blurs, the Buddies doze, and New code's birds take the old one's seats (500ms).
  - **The device arrives.** 0–140ms the Buddies' eyes widen and a violet ring sweeps out from the middle, and the line, buttons and countdown under the code fade away (200ms); 140–600ms the joins between modules melt (100ms) and the modules lift off from the middle out, rounding into dots, the finder patterns last, while the small Buddies shrink away; 600–1300ms they turn once as a tight murmuration, violet on the left wing and coral on the right. At 570ms the paper folds into the flock: a rounded square that follows the flock's middle, shrinking and fading by 860ms (never a white flash in the dark, never a clipped corner), and only once it's gone does Done rise in under it (6px, 280ms), so nothing new ever shows behind the tile. 1300–1750ms the flock pours into the two Buddies of a larger mark (paired by angle, left birds to the violet one; spares fade), the dots swell and run together; the real happy mark comes up under them over the last 80ms, so the flock hands over to it whole, and it hops, with the tap you can feel. Then the device's name rises (8px, 320ms) and the line under it. Done skips to the end. Seen only once the page is back in front, it plays 1.7× as fast.
  - **In the sheet.** The flock keeps to the sheet: it's drawn only on the sheet's own surface (its corners too), and when the code gives way to the shorter Joined view, the sheet settles to its new height with the birds riding in it, so on a phone, where the sheet rises from the bottom, no bird is ever over the dimmed page behind.
  - **Get the app.** The code to the store is drawn the same way, on the same paper at the same size (`features/get-app/store-code.ts`), so its Next into Add a device is one tile, its code redrawn. Choosing the other phone cross-fades the ink only (the new in 120ms, the old out over 280ms): the paper and the Buddies stay, and what's dark in both never dims. No flock there; it's the arrival's.
  - **On the phone.** Nothing of this: the scanner keeps its own quiet moment (the corners close on the code, the picture holds, a check settles in the middle, then Murmur). The flock is the computer's, where the code is shown.
  - **Cost.** About 1.2ms of script a frame for the lift-off in headless Chromium (the first frame paints the Buddies' portraits once). DPR capped at 2, one path per colour.
  - **Reduced motion.** No birds and no breathing: the code fades in, and the arrival is a 200ms cross-fade to the still happy mark and the name.
- **Splash.** The bare mark rises in (breathing, blinking) when loading is slow. When the app is ready it dissolves in over it, slow and soft. In Murmur's own app the app draws the same mark in the same place before the page exists, and the page's keeps its clock, so the two are one mark (`docs/IOS.md`, "Never a blank moment").
- **Between screens.** The design aim is one familiar face from the roster to the agent's page and chat. Today the Buddy moves with the page. On phones, tapping a chat in a list always pushes it in, even if you just left that chat. The new page slides in from the right over 320ms while the old page drifts left by 25% and dims. Back reverses the move over 280ms. A swipe from the left edge does the same under your finger. In right-to-left layouts the directions mirror. On wide screens the sidebar stays put and the main pane crossfades. Reduced motion uses a 150ms crossfade and a swipe changes pages on release without sliding. Where View Transitions aren't supported the change is instant (`src/lib/transitions.ts`, `src/lib/transitions.css`).
- **The agent pays attention.** The header buddy has a `listening` state: while you type, its eyes glance down toward the composer. When you send, it blinks once and goes to `thinking`. When the reply streams, it settles back to `idle`.
- **Send.** Your bubble pops out of the composer: transform-origin bottom-right, `scale(.94)` with y 10 → 0, over 380ms. The composer clears with no motion. The thread scrolls to the bottom with a spring.
- **Streaming text.** Text fades in word by word: about 120ms opacity with y 2px, through streamdown's `animated`/`isAnimating`, or a CSS class on new spans. A soft caret in the agent's hue breathes at the end while streaming.
- **Steps.** Each new step rises in (opacity plus y 6, 240ms). The running icon shows a tiny spinner ring that morphs into a check (stroke-draw 220ms). "Worked for 12s" expands and collapses with a measured spring.
- **Approval.** The card arrives with a spring (`scale(.97)` → 1, y 8, bounce .15) and the speaker's buddy starts its warm `waiting` pulse. After Allow, the card's height springs down into a one-line receipt with a brief success tint (300ms). After Don't allow, it settles neutrally.
- **Creating an agent.** On Create, the preview buddy plays its `done` happy bounce, the sheet closes, and the new row springs into the roster (layout spring) with a one-time soft halo ring burst. The app then opens the agent's chat.
- **Home and sidebar.** Picking a Buddy turns up its own light while the others fade to 40% over 150ms. The card grows from 96% on a soft spring. Its place in the page is there from the first frame. A chat’s position glides on its own spring when a reply arrives. Only the words shimmer while it works. A warm light behind the Buddy marks a question. Buddies pause outside the visible area, including beyond the ends of the sideways row. Back shows the list and its footer together. With Reduce Motion, skip the growth and glide and use short fades of about 120ms.
- **Group chat.** The header stands the members side by side (`BuddyRow`). When an agent takes the floor, its buddy springs to 1.12 and takes `speaking`, the others relax to 0.92 and lean and look toward it, and the speaker label crossfades. When @mentions are typed, each newly mentioned buddy hops.
- **A server coming and going.** Nothing covers the app. A server that can't be reached takes only its own agents: each Buddy falls asleep where it sits, its name eases to the second ink and its line crossfades to "Can’t reach VPS" (the row's usual 280ms). When it's back they wake the same way. A server added in Settings brings its agents into the list as any newcomer arrives, with a halo; one removed takes them out.
- **Gathering ("Your agents are here").** A rare moment, choreographed richly. Each agent's buddy starts on a loose ring around the row (150–220px out, seeded from its id so it's the same every time) at `scale(.7)`, transparent and blurred 4px, and springs to its place (`duration .8, bounce .25`), others first, outermost soonest, 90ms apart; the main agent lands last, in the middle. Each takes `done` as it lands, then `idle`. With the last landing a Bloom ripples behind the row, the glow grows in, and the words rise after it. Under 1.9s; a tap anywhere settles it. Reduced motion: everyone in place, `done` eyes then `idle`. In Murmur's own app it also plays the first time a device opens a Murmur that's already in use, between the loading mark and Home.
- **Getting ready.** Arriving from the "Built into Murmur" card, its 64px buddy flies to the 104px hero (a spring, `duration .5, bounce .15`, carried across a reload when there is one); from the smaller Start fresh row the hero rises in instead. Each step's tick draws its stroke in 220ms; labels crossfade in 150ms. When Murmur is in, the buddy takes `done` over a Bloom, the title becomes "All set", and the app takes over 900ms later. The faces on a found Hermes's card hop in one by one (60ms apart) as a small preview of the Gathering; an out-of-date one's faces sleep, and wake with a hop when it's been updated.
- **The plan.** The agent's checklist arrives as one card in the turn. Each item ticks with a springy check (bounce .45) and fades under a strike; the current one shimmers. When the turn ends it folds (measured height spring, bounce 0) into "Plan · All 4 done", which opens back up.
- **Helpers.** Each helper's card rises in (y 8, `scale(.97)`, bounce .2, 60ms apart) with its own small buddy; its status line rolls up as it moves between steps. At the end they fold into "3 helpers finished".
- **Reply to a part.** The pill appears where the selection ends up, never while it's being drawn: `scale(.94)`, 4px toward the words, on the spring the thread's other floating buttons use; gone in 120ms. On touch, where Latest is already showing, the pill stays and its words change: the old ones leave upward (120ms) as the new rise 6px into place. The passage's card opens in the message box the way "Editing message" does (a measured height spring, bounce 0); a second passage opens under it the same way as the first settles to one line, and one dropped closes while the rest move up. A long stack stays with its newest card as it opens, and stays where it was when one is dropped; a card going between one line and two eases with its padding (200ms). Picking a passage that's already there adds nothing: its card takes the accent's soft wash and a hairline ring, then lets them go (0.9s). Going back to a quoted passage, the thread only moves if it's out of sight, and the words hold a wash for a moment, then fade (2.6s in all).
- **Continue in a new chat.** What came after the reply falls away (8px down, fading, 300ms) while the reply glides to where the new chat will show it, at the end above the message box (320ms, ease-out). The new chat then takes over in place with nothing moving; where its messages don't fill the screen, the "Continued from" line opens above them (380ms). If the copy can't be made, everything fades back. Reduced motion: no glide, a fade.
- **Tapbacks.** The capsule of six springs out of the reply (`scale(.8)`, y ±8, bounce .22) and each emoji pops in; the chosen one lands under the reply. Saying "thanks" or "<3" floats a few hearts out of the header buddy (1.25s, staggered) and it hops. Reduced motion: one heart fades in place.
- **Linking WhatsApp.** The QR fades up from a faint placeholder pattern while the buddy works; "Waiting for WhatsApp" pulses. Once scanned, the buddy stays put, then smiles and bounces as two soft rings ripple out (its colour, then WhatsApp's green).
- **Connecting an app.** The app and the agent sit joined by a dotted line while the sign-in is open. On success the line draws solid (spring, `duration .7`), a check pops on (bounce .45) and the words rise after it.
- **This week.** The seven day bars grow from the baseline on springs (`scaleY .2` → 1, bounce .15, 35ms apart), today's in the agent's colour.
- **Connection pill.** A Dynamic Island-style pill appears at the top, springing from a small capsule into its full width. It collapses the same way, with a brief "Connected" tick. With nothing to fix (offline, or Murmur's server out of reach) it says so for a few seconds and goes; the Buddies stay asleep until it's back.
- **Model chip.** When the model or thinking level changes, its label morphs: the old text slides up and fades while the new text slides in from below, over 200ms.
- **A reply's actions (touch).** An older reply's row fades in over 160ms when the reply is tapped and out the same way; its room is always there, so nothing moves.
- **Under a chat's header.** Nothing animates: the thread scrolls up into a still dissolve (the top of the page drawn over it), so a long thread costs nothing extra to scroll. With Find open the dissolve crossfades (300ms) to Find's strip of frost.
- **Under a page's buttons** (Home, an agent's page, All agents, Made, Settings). Two still dissolves, with nothing tied to the scroll: the short one a page has at rest, and a chat's deep one over it, which fades in (opacity, 200ms) once the page has scrolled a few px and out when it's back at its top; the browser says when, once each way (an IntersectionObserver on a mark at the top of the page). When the large title has gone under, the small one rises 4px into the row as it fades in (300ms, ease-out) and leaves the same way; on an agent's page New chat arrives beside Edit from `scale(.9)` as it fades in (200ms, ease-out) and leaves the same way. Reduced motion: nothing moves; the deep dissolve and the small title are simply there, and New chat only fades.
- **Talk.** The call grows out of the button you pressed: a circular reveal from the Talk button (or the sheet's Start talking) to the farthest corner, 600ms on `cubic-bezier(.4,0,.1,1)`, while the chat steps back behind it (`scale(.95)`, 40% opacity, a 2px blur). The buddy springs in from `scale(.7)` (bounce .18) and the controls fade up 160ms later. The agent's light swells a little with your voice while it listens. Between steps the line under the Buddy (or in the island) crossfades in place over 160ms on `--ease-out`. With reduced motion it changes at once and the shimmer stands still. Its words light up one by one on the audio's own clock (each word's moment estimated from its length and punctuation across the clip's real duration), 160ms per word. A new sentence rises 10px; yours lifts away as the answer starts. Cards arrive from a 6px blur at `scale(.96)` on a spring (bounce .1), gallery cells 60ms apart. Hanging up folds the circle back into the Talk button (440ms, fading in its last 18%), and the pill springs from 110 to 220px wide. Reduced motion: 150ms crossfades, still bars and a still light.
- **A machine's screen.** Each new picture decodes first, then fades in over the last (240ms), so the screen never blinks. Where the agent pressed, a 2px ring in its colour opens from `scale(.45)` to 1.35 and fades over 760ms, with a dot that lingers a beat longer. Only while it works; a reply from before is still. Reduced motion: a 150ms crossfade and the dot fading in place.
- **An agent's browser.** While it works, the window unfolds under its step (a measured height spring, `duration .4, bounce 0`), a loading bar sweeps along its top until the browser has drawn, and a soft ring breathes out of the Live dot. When the reply ends, nothing moves: the page it left decodes first, then settles over the last still (240ms), and the tag fades to the site's icon and name. A chat opened later has it in place already, with no entrance. Reduced motion: 150ms fades, and no unfolding.
- **Made by.** A face fades in once it's decoded, from `scale(1.03)` (420ms, ease-out) over a skeleton; a page's small copy fades in once it's drawn. A picture grows out of its tile into full screen and shrinks back into it, with the tile's own corners (14px), and swipes on through the others. Going to the reply that handed something over, the thread only moves if it's out of sight, and the thing holds a halo in Find's colour (a 6px outline, so its own ring stays) for a second, then fades it (2.6s in all). It's an animation, not a class, so a picture loading in under it doesn't put it out, and it only fades, so it stays with reduced motion.
- **Haptics.** A language of its own, below.

## Haptics

A tap you can feel says one thing: what just happened, by what it means, never how much. Murmur has six, and uses them the way an iPhone's own apps do: rarely, at the moment something lands, and never as decoration. A wall of ticks is failure. `src/lib/haptics.ts` is the page's side; the apps play the phone's own (`ios/Murmur/Haptics.swift`, `android/.../Haptics.kt`), and a browser on Android a few milliseconds of `navigator.vibrate`. iOS Safari and desktops have nothing to play.

| Kind | Means | iPhone | Android | Android browser |
|---|---|---|---|---|
| `tick` | Something you did took hold. | light impact | `CONTEXT_CLICK` | 10ms |
| `select` | Moving between choices. | selection | `SEGMENT_FREQUENT_TICK` (14+), else `CLOCK_TICK` | 4ms |
| `soft` | Something you didn't do arrived while you watched. | soft impact | `GESTURE_END` (11+), else `CONTEXT_CLICK` | 16ms |
| `medium` | A connection made, or something that wants you. | medium impact | `VIRTUAL_KEY` | 24ms |
| `success` | A setting-up moment done. | notification success | `CONFIRM` (11+), else `VIRTUAL_KEY` | 8 · 70 · 12ms |
| `warning` | Refused, or it didn't work. | notification warning | `REJECT` (11+), else `LONG_PRESS` | 14 · 90 · 14ms |

**Rules**

1. **One moment, one tap.** Two within 60ms are one: the second never plays. Where a tap and its result land together, only one is felt: the tap's when the result is the tap's own doing (Send, Stop, Mute), the result's when the tap only asked for it (Create plays `success`, not a tick and then `success`; End call plays the call's `soft`).
2. **Only for the page in front.** Nothing while the page is hidden, or the app is in the background (each app checks again).
3. **Never during streaming, scrolling or typing.** Words arriving, steps ticking by and the thread following them are silent.
4. **Arrivals (`soft`, `medium`, and `warning` for a reply that failed) keep extra rules** (`arrival()`): only for the chat or call actually on screen, never for other chats (that's what notifications are for); never while a finger is down or within 600ms of the person scrolling or typing; never within a second of a tap they felt (a reply back that fast belongs to Send). Each is felt once: a reply's tool steps, helpers and words don't count, only the turn coming to rest, and a turn that goes straight on to a queued message is felt once, at the end (`features/chat/arrivals.ts`). A stopped turn is felt by nobody: Stop was the moment. A failed one warns only when an error shows (a limit with a time on it is a rest, not a failure).
5. **A group's round is one moment.** Felt once, when the last agent is done and the room has stayed at rest for 800ms, not as each agent finishes: the round is what the person asked for, and five agents in a row would be five buzzes.
6. **Calls speak for themselves.** While a call is on, the chat behind it is silent; the call has its own moments.
7. **Older apps.** An app from before a kind plays its default for one it doesn't know (a light tap on iPhone, a clock tick on Android), close enough for every kind, so the page never maps kinds by the app's version. A new kind must stay acceptable as that default.

**Felt**

| Moment | Kind | Why |
|---|---|---|
| Send (a chat, a group) | `tick` | The one tap you make most; it took. |
| Stop a reply; stop what's still running | `tick` | It took; the stopped turn is then silent. |
| Answer an agent's question; send a secret it asked for | `tick` | An answer is a send. |
| Allow (approvals, someone asking to join) | `tick` | A yes that took. Don't allow stays silent. |
| A tapback picked | `tick` | As in Messages. |
| Hold a row or a message for its menu; hold a memory to reveal it | `tick` | The press became something else. Picking from the menu is silent. |
| A switch (`Toggle`) | `tick` | A setting changed under your finger. |
| Copy (a copy button's check) | `tick` | The only sign it worked. |
| Pin a model | `tick` | It moved. |
| Dictation starts recording | `tick` | The microphone is on: the panel covers the box as you feel it. |
| Mute or unmute on a call | `tick` | Your eyes are often off the screen on a call. |
| Agreeing to connect an app through Nous | `tick` | The sign-in is about to take over. |
| A segmented control moved (theme, text size, thinking level, repeat…) | `select` | Moving between choices, as a picker. Pressing the one you're on is silent. |
| A model, a voice, a colour, a personality, a server, a day, a mode, a chip in a question, a checkbox row | `select` | The same: a choice among choices. |
| A swipe crossing to its full action | `select` | Under the thumb as it arms; letting go is silent. |
| The agent finishes, in the chat on screen | `soft` | It came to you while you watched. |
| A group's round ends, in the group on screen | `soft` | Once a round. |
| A call ends, either side | `soft` | The line went quiet (with the chime where there is one). |
| A call picks up | `medium` | A connection made, as a phone call's. On iPhone it stands in for the chime. |
| The agent asks (approval, question, something to fill in), in the chat, group or call on screen | `medium` | Something wants you. |
| An agent made; a routine made; a skill added; an app, email, Telegram, WhatsApp or Matrix connected; a device added | `success` | Setting up, done. |
| Signed in to Murmur; connected to a Hermes; a found Hermes chosen; "Your agents are here" | `success` | The same, at the start. |
| A wrong password; a Hermes that refused or wasn't there; an app, email, MCP, Matrix or voice key that didn't connect; a code that failed | `warning` | Refused. |
| A reply that failed with an error shown, in the chat on screen | `warning` | It didn't work. |

**Silent, on purpose**

- Streaming words, steps, helpers, the plan ticking, compaction: rule 3.
- Other chats finishing or asking: notifications are for those, and the lists show it.
- Scrolling, the thread following a reply, Latest, Find.
- Sheets opening, closing or being dragged; pages pushing; the Buddy's flights. Motion already says it.
- Tapping rows, links and buttons that only go somewhere (open a chat, an agent, Settings).
- Menu items, once the menu that ticked is open: Copy, Delete, Rename, Mark unread from a menu.
- Don't allow; Skip; Cancel; Back. Saying no needs no ceremony.
- Edit, Retry, Continue in a new chat, Reply to a part: the thread's own motion shows them.
- Deleting things: the confirm is the moment, and Apple's own deletes don't buzz.
- Starting a call (the circle grows out of the button, and the pickup is felt), Type instead, and the new voice taking over mid-call (picking it was the `select`; the call carries on, with no chime and no tap).
- The connection pill, the offline banner, toasts: ambient news, not something you did or that wants you.
- Typing, @mentions, the + menu, slash commands, pasting, dropping files.
- Hearts on "thanks": your Send was the tap.
- The onboarding flock and the Gathering's individual landings (only its end is felt), the splash, the scanner's corners closing.
- The Buddy: nothing in Murmur answers its touch yet. If it ever does, a tap on it is `soft`.

## Things that must not move

- Scrolling and the composer textarea itself.
- Message text that's already rendered.
- The background.
- Anything triggered by the keyboard: shortcuts swap instantly.

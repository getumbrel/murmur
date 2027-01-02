# Workarounds for Hermes

Some of what Hermes gets wrong or leaves out would show in Murmur, so we make up for it until Hermes doesn't. This is everything we carry for that, and how to tell when each can go.

It's in two places:

- **Umbrel's Hermes image** ([getumbrel/hermes-agent-umbrel](https://github.com/getumbrel/hermes-agent-umbrel)) patches Hermes itself as it's built, for everyone on that image.
- **Murmur** does the rest, whatever Hermes it's connected to.

What Murmur does by choice isn't here, like giving every agent the keys you've connected, which Hermes keeps apart on purpose (`src/state/shared-services.ts`).

## On every Hermes update

1. **Build Umbrel's image on the new Hermes.** A patch that no longer fits stops the build. Read the code it changes: Hermes fixed the problem, and the patch goes, or moved the code, and the patch moves with it.
2. **Run the contract tests on Hermes's own image of that version**: `HERMES_IMAGE=nousresearch/hermes-agent:<tag> npm run test:contract`, and again with `HERMES_SESSIONS=legacy`, which leaves the chats with the dashboard. Where "Fixed when" says "Test", a test there holds Hermes to the problem. It fails as soon as Hermes gets it right, and names its entry here. (`hermes-nightly.yml` runs them on Hermes's newest release every night, so one can say so sooner.)
3. **Look up the rest** under "Fixed when". A patch can still fit when Hermes has fixed the problem somewhere else.
4. **Drop what's fixed.**
   - In the image, straight away, since it only runs on the Hermes it's built on: the patch, its test in `tests/`, its `COPY` and `RUN` in the `Dockerfile`, and its part of the README.
   - In Murmur, once every Hermes it supports has the fix (`MIN_HERMES_VERSION` in `server/hermes.ts`). Until then ours stays for older ones, left off from the fixed version on if the two would get in each other's way (`olderThan` in `shared/native-app.ts`), and its test runs on the older ones alone.
5. **Add to the [log](#log)** what went, and what's left to do.

Something new to work around gets an entry here, a test that fails once it's fixed (`test/contract/workarounds.contract.ts`), and an issue at Hermes.

## In Umbrel's image

Each is a `patch-umbrel-<name>.py` (or, for a long one, a `.patch`) that opens with the whole story. To try Hermes without one, leave out its `RUN` in the `Dockerfile`. A test named here is one of the contract tests.

| Patch | Without it | Fixed when |
|---|---|---|
| `group-file-names` | An agent in a group never hears what a shared file is called | [#177178](https://github.com/NousResearch/hermes-agent/issues/177178), with a fix waiting in [#177558](https://github.com/NousResearch/hermes-agent/pull/177558). Goes with [Files in a group](#files-in-a-group) |
| `openai-speech` | OpenAI's voices fall silent on 6 January 2027, when it shuts down the models Hermes speaks with | In 1.1.3, which moves on to the new ones by itself (`speech/synthesis/openai_realtime.py`). The patch then stops the build |
| `store-lock` | Very rarely, every chat stands still until Hermes restarts, once one whose first reply had failed is deleted | In 1.1.3, which has [#177822](https://github.com/NousResearch/hermes-agent/pull/177822), the fix this is |
| `search-links` | Some searches hand an agent links that lead nowhere | The `ddgs` Hermes pins can read Brave's links or leaves Brave out: see its release notes |
| `late-steer` | Something you add just as a reply ends goes unanswered until your next message | [#66704](https://github.com/NousResearch/hermes-agent/issues/66704), with a fix waiting in [#169116](https://github.com/NousResearch/hermes-agent/pull/169116). Since 1.1.3 it's rare: Hermes turns away what comes once the agent is done, but still keeps what comes as it wraps up. So without the patch, "answers a nudge as a reply wraps up" (in `chat`) has to pass on a busy machine too |
| `folded-wakes` | Summarizing a long chat makes the word that helpers are back read as a message of yours, so they never show as done, and drops the reactions on the messages it keeps | Half of it in 1.1.3: a summary made in the middle of a reply ([#162701](https://github.com/NousResearch/hermes-agent/issues/162701)), reactions too. For the other, one folded into that word, test in `chat` (reported in [#150727](https://github.com/NousResearch/hermes-agent/pull/150727), whose fix was closed without going in) |
| `thread-interrupts` | A stop meant for one step also ends a later one, in any agent's chat | In 1.1.3: [below](#a-stop-left-behind) |
| `expired-signin` | When a sign-in to Hermes's Webapp ends, its own sign-in screen shows, though umbrelOS has let you in | One that's ended goes straight through, as a first one does (`hermes_cli/dashboard_auth/middleware.py`) |
| `local-memory` | A model on the machine plans for all the memory there is, not what's free, and is killed mid-reply ([murmur#60](https://github.com/getumbrel/murmur/issues/60)) | `launch_budget()` answers for shared memory on Linux (`hermes_cli/local_runtime/hardware.py`) |
| `local-window` | Chats going at once share one model's room, one that outgrows it can't recover, and the ones set aside fill the memory | Hermes gives each the whole of it, and sizes its cache on Linux too. (It reads llama.cpp's "exceeds the available context size" since 1.1.3.) Related: [#108596](https://github.com/NousResearch/hermes-agent/issues/108596) |
| `local-reuse` | A model on the machine reads a chat again from the start after a pause, for minutes | Hermes keeps what a model has read when it unloads it (`hermes_cli/local_runtime/supervisor.py`), and knows before it loads one whether it sees pictures (`capabilities.py`) |
| `local-load` (after `local-reuse`) | A model that just fits a graphics card fails to load, over and over | Hermes keeps the vision part off a card that's full, and stops at a load that ran out of memory |
| `load-mode` | Where the disk is ZFS, as on an Umbrel Pro, a model on the machine doesn't load on AMD graphics, and on Intel's it loads with a few hundred of its words damaged | llama.cpp keeps each read inside its buffer (`load_all_data` in its `src/llama-model-loader.cpp`), or Hermes stops asking its Vulkan engine for direct I/O (`_direct_io_args` in `hermes_cli/local_runtime/supervisor.py`). Related: [#178107](https://github.com/NousResearch/hermes-agent/issues/178107) |
| `local-delete` (after `local-reuse`) | A model deleted from the machine leaves what came with it there, often about 1 GB, and what it had read of your chats | With [What came with a model](#in-murmur). Its part for what a model had read goes with `local-reuse` |
| `gpu-jobs` | A model on the machine reads a long chat in steps that take longer than a graphics driver allows. On AMD graphics no reply comes, since Linux 6.19, and on Intel's it's nonsense | Hermes or llama.cpp keeps each step short enough: under 2 seconds on AMD, and 20 on Intel's. Related: [#160345](https://github.com/NousResearch/hermes-agent/issues/160345) |
| `cuda-12` | GTX 16 and RTX 20 cards aren't used | Hermes picks a CUDA build the card's driver can load. (When it moves llama.cpp, the patch needs that build's digests) |
| `better-engine` | A machine that fell back to a slower engine stays on it | `update_available` counts a better build (`hermes_cli/web_routers/local_models.py`) |
| `export-vault-values` | An agent exported after its browser filled in a card loses that card's values everywhere: a hue of 120 comes out without its 12 | [#149596](https://github.com/NousResearch/hermes-agent/issues/149596). Since 1.0 it's only where someone has Hermes's dashboard keep the chats (`dashboard.sessions: legacy`), so the test in `vault` needs `HERMES_SESSIONS=legacy` |
| `card-values` | Once an agent has paid with a saved card, the card's month, year and name are blanked out of all it reads and says until Hermes restarts: "Dinner is at 12:30" is kept as "Dinner is at «redacted-vault-secret»:30". Since 1.1.3 also out of what its steps return and the cards that ask you, a website's address on one too | Test in `vault` ([#120655](https://github.com/NousResearch/hermes-agent/issues/120655), with fixes waiting in [#162904](https://github.com/NousResearch/hermes-agent/pull/162904) and [#171268](https://github.com/NousResearch/hermes-agent/pull/171268)). Ours does a little more than those, so before it goes, "keeps a filled card’s number and code from the agent" has to pass without it |
| `any-site-cards` (after `card-values`) | A saved card works on one website only, the exact one it was saved for ([murmur#99](https://github.com/getumbrel/murmur/issues/99)) | Hermes can keep a card for any site, as [#146282](https://github.com/NousResearch/hermes-agent/pull/146282) proposes. It names it `origin_match`, so Murmur has to learn that name (`src/state/vault.ts`), and cards kept with ours have to be moved over |

And four that aren't patches of their own:

| | Without it | Fixed when |
|---|---|---|
| `umbrel-browser-cont-init.sh` | An agent's browser won't open again once the app has restarted | [#147739](https://github.com/NousResearch/hermes-agent/issues/147739), if its fix also clears a lock left by another container |
| `umbrel-local-models-cont-init.sh` | What was left by the models deleted before there was a `local-delete` stays there | With `local-delete` |
| `murmur-screen`, `driving.py` | Websites hear that a program is driving the browser even while you are, and Google turns your sign-in down | [#137774](https://github.com/NousResearch/hermes-agent/issues/137774) |
| `webapp-page`, two parts | Hermes's Webapp says every browser is on a remote display, and to update with a command | Its notes say, at "Drop it once" |

`app-signin`, `update-message`, `wake-word` and the rest of `webapp-page` fit Hermes to umbrelOS. There's nothing in them for Hermes to fix, so they stay.

### A stop left behind

Until 1.1.3, Hermes keeps a stop under the number of the thread it's for. If that thread is just ending, the stop stays there, and the next one to get the number starts out stopped. So an app's step or a command ends as it begins, seconds or hours later. Two things leave one behind:

- A routine removed while it runs.
- Your next message, just as Hermes has looked back on the chat for what to remember, which it does every ten messages or so. Some contract tests write that many, and others then failed for it, so the Hermes they run on doesn't look back (`everyAgent` in `test/contract/harness.ts`).

Since 1.1.3, an agent lets go of its thread as its turn ends (`unbind_execution_thread` in `agent/interrupt_control.py`), so a stop that comes later has none to stay with. The test in `routines`, "a routine removed while it runs", fails on Hermes's own 1.1.1 and passes on its 1.1.3. That the second is gone too is from reading its code: aimed at, it didn't happen on either.

1. Drop `thread-interrupts` from the image as it moves to 1.1.3.
2. Take `everyAgent` out of the tests, when the oldest Hermes they run on has the fix.

## In Murmur

| | What Hermes does | Ours | Fixed when |
|---|---|---|---|
| **Files in a group** | From 1.1, never tells an agent what a shared file is called ([#177178](https://github.com/NousResearch/hermes-agent/issues/177178)) | The message says: [below](#files-in-a-group) | Test in `groups` |
| **An agent's model** | Lists agents without it, except the main one | Read from the dashboard's list: `withModels` in `src/hermes/compat.ts` | Test |
| **When a chat last moved** | Lists an agent's newest chat with the time its last turn began, not when the reply landed | Read from the chat itself: `withLastMoves` in `src/hermes/compat.ts` | Test |
| **The main chat's pin** | Doesn't say whether it's pinned | `withLastMoves` too | Test |
| **The newest chat** | Counts one with nothing said in it | The newest that has something: `placeLastChats` in `src/state/agents.ts` | Test in `agents` ("shows the newest chat something was said in") |
| **A chat waiting on you** | Moves its time on every minute, as if something were new | Keeps its place, and is no news: `settledAt` and `useActivityHeard` in `src/state/status.ts`, `server/said.ts` | Test in `questions` |
| **A card answered on another device** | Doesn't tell your others, where its dashboard keeps the chats | They ask what's still open: `checkCards` in `src/state/chats.ts` | Test in `side-by-side` (with `HERMES_SESSIONS=legacy`) |
| **A step that needs your OK** | Doesn't say which rule asked, or which of the agent's steps it's for | Told from its words: `shared/approval-text.ts`, `shared/browser-approval.ts`, `shared/write-approval.ts` | Test in `approvals` |
| **How hard an agent thinks** | Sets it only from inside one of the agent's chats | Written into the agent's settings: `setThinkingDefault` in `src/hermes/compat.ts` | Test |
| **A model for a new chat** | Where its dashboard keeps the chats, drops one picked while it's still getting the chat's agent ready, and says it took it | Picked once the agent is ready: `onModel` in `server/side-chats.ts` | In 1.1.3 |
| **Hidden thinking** | Saves it anyway, and still sends it in chats already open | Left out wherever a chat is drawn: `src/state/thinking.ts` | Test in `models` |
| **A Stop as a message goes** | Ignores it if the reply hasn't begun | Asked again as the reply begins: `message.start` in `src/state/chats.ts` | Test |
| **Words a Stop drops** | Forgets what you'd added for the reply to take in | They go back in the box: `message.complete` in `src/state/chats.ts` | Test |
| **A picture beside a note** | Told what the agent is to read apart from what you wrote, leaves out what it made of a picture for a model that can't see | A message with a picture goes as one: `apart` in `shared/chat-wire.ts`. So a routine asked for with a picture still waits for your OK | Test |
| **Helpers coming back** | In a long chat, saves the word of it as a message of yours | Known by its words: `shared/wake.ts` | With `folded-wakes` |
| **Notes to the model** | Saves what it tells the model in the middle of a reply as a message of yours: the agent's task list, once a long chat is summarized, and that it's out of steps | Known by their words too, and never shown or asked as yours: `shared/wake.ts` | Tests in `chat` and `routines`, one for each: [#130961](https://github.com/NousResearch/hermes-agent/issues/130961), with a fix waiting in [#130967](https://github.com/NousResearch/hermes-agent/pull/130967), and [#100670](https://github.com/NousResearch/hermes-agent/issues/100670) |
| **What Undo leaves behind** | Takes back only the end of a reply it summarized the chat in the middle of: the steps from before that stay | Left out, now that the message they were for is gone: `leftByUndo` in `shared/undone.ts` | In 1.1.3: [#178142](https://github.com/NousResearch/hermes-agent/issues/178142) |
| **A reply saved as yours** | Summarizing a long chat, can save the agent's last reply as a message of yours, with your own message taken into it | Known as the agent's by how it ended, and shown once: `roleOf` in `shared/wake.ts`. Undo and asking again find yours in it: `placeNow` in `src/state/chats.ts` | Test in `summarized`. [#176416](https://github.com/NousResearch/hermes-agent/issues/176416) is about the same line of its code |
| **An app's key** | Keeps it when the app is removed, and takes a new one only for a new app | Removed with it, and added again: `remove` in `src/state/umbrel-mcp.ts`, `rekeyServer` in `src/state/mcp-servers.ts` | Test |
| **A new app in open chats** | Reaches only a chat that a reload names, and not in the middle of a reply. After a slow sign-in it also says it couldn't connect, though it has | Each chat open here is named, whatever it said, and one that may have missed an app, here or on another device, looks before its next message: `takeApps` in `shared/chat-wire.ts` | Test |
| **A sign-in under way** | Ends it as it finishes checking any app, or another check that's running | Checks wait until it's over: `inLine` in `src/state/apps.ts` | In 1.1.3. [#169538](https://github.com/NousResearch/hermes-agent/issues/169538) has the cause |
| **An app's check cut short** | Answers 500 | Asked once more: `twice` in `src/state/apps.ts` | With the one above |
| **An app's sign-in, from a chat** | Has it come back to the computer Hermes is on. Until 1.1.2 it also puts the old sign-in back as it lets go of its own, over a newer one | It comes back through Murmur: before Hermes adds the app, by a link made again, or apart once Hermes has let go: `signInFromChat` in `src/state/hosted-apps-chat.ts` | Test in `connect-cards` |
| **A capital in a server's name** | Takes an answer about one on a card, and does nothing with it | The card says it couldn't: `allowChatConnect` in `src/state/hosted-apps-chat.ts` | Test in `connect-cards` |
| **After an error** | Hangs up without saying so, so whatever goes down that connection next gets no answer, done or not | Nothing more goes down it: `proxyHttp` in `server/proxy.ts`. What Murmur's server reads for itself is asked once more: `call` in `server/hermes.ts` | Test. It's the web server under Hermes that does it: [uvicorn#3153](https://github.com/Kludex/uvicorn/discussions/3153) |
| **Switching a plugin** | Refuses if its settings changed a moment before | Tried once more: `togglePlugin` in `src/hermes/plugins.ts` | It no longer answers "changed since this selection was read" (`pm/publication.py`) |
| **An agent's time zone** | Reads it once, then not again until it restarts | Restarted at a quiet moment: `src/state/timezone.ts` | Saving the settings calls `reset_cache` (`hermes_time.py`) |
| **A routine's results** | Can't bring them to the chat it was set up in | Murmur shows them there: `shared/routines.ts` | `_local_delivery_notice` is gone (`cron/job_args.py`) |
| **Turning someone down** | Can let someone message an agent, but not say no to one | Hidden until it runs out, in an hour: `src/state/access.ts` | `/api/pairing` has a way to |
| **Unlinking WhatsApp** | Has no way to | Turned off, and still listed on the phone until it's removed there: `disconnectWhatsApp` in `src/state/whatsapp.ts` | `/api/messaging/whatsapp` has one |
| **An agent's name in other apps** | Says it on Telegram, WhatsApp or Matrix only while it's set up | Kept with the agent: `noted` in `src/state/messengers.ts` | `/api/messaging/platforms` says it |
| **How a messenger is doing** | Says it in a list of them all, and goes through every add-on it could install each time. Chats stand still meanwhile ([#161369](https://github.com/NousResearch/hermes-agent/issues/161369)) | Asked about each alone, as the Test button in its dashboard does: `shared/messengers.ts`. The list is only for WhatsApp's own page, since nothing else says who can reach the agent there | Test |
| **A model on a busy machine** | Plans for all the memory there is, except in Umbrel's image | Offers only the models that fit even so: `narrows` in `src/state/local-tiers.ts` | With `local-memory` |
| **What came with a model** | Leaves it on the machine when the model is deleted, often about 1 GB: what a model from outside its catalog sees pictures through, or is quicker with | Counted with the model, and removed with it: `src/state/local-extras.ts` | Test in `models`: [#180186](https://github.com/NousResearch/hermes-agent/issues/180186) |

"Test" on its own is in `test/contract/workarounds.contract.ts`, "Test in `agents`" in `agents.contract.ts`, and so on.

### Files in a group

From Hermes 1.1, the agents in a group open a shared file at a short made-up path, like `files/point-hope-open.csv`, and nothing says what it's called. Asked to compare `budget-2025.csv` with `budget-2026.csv`, they have two files and no idea which is which. Umbrel's image tells them. On any other Hermes the message does, on a line of its own under the words: "Attached, in this order: budget-2025.csv, budget-2026.csv". The group shows the words without it (`withFileNames` and `wordsOf` in `shared/groups.ts`).

It doesn't cover a file an agent shares itself, and Hermes's own apps show the line.

Once Hermes says the name:

1. Have `leavesNamesOut` (`src/state/group-files.ts`) stop at the version that does.
2. Run the test in `groups` on the versions before it alone.
3. Drop `group-file-names` from the image.

### Kept for older chats

Some of ours outlives Hermes's fix, for what's already saved: `wordsOf` takes the names off a group's older messages, `shared/wake.ts` knows helpers coming back and Hermes's notes to the model by the words and a reply saved as yours by how it ended, `shared/undone.ts` knows what Undo left behind, and `separate` in `src/features/chat/reasoning.ts` puts back the breaks between thoughts that Hermes left out before 1.0.

## Log

**2 January 2027, Hermes 1.1.3.**

- **Dropped from Murmur:** nothing yet, since older ones still need it all. Hermes now gets four of these right itself: a model for a new chat, what Undo leaves behind, a sign-in under way, and an app's check cut short. Their tests run on the versions before it.
- **New in Murmur for it:**
  - A routine's run opens with the routine's own words instead of Hermes's instructions, so it's known by what Hermes notes on that message (`isRunBrief` in `shared/routines.ts`).
  - What a helper came back with is in a frame, and there are two more ways it can fall short (`src/features/chat/wake.ts`, `shared/wake.ts`).
  - Something typed into a run goes on in a new chat, rather than nowhere (`turnedAway` in `src/state/chats.ts`).
  - More commands a locked phone can answer for (`shared/terminal-rules.ts`).
  - An engine of its own to hear with, in Whisper's place (`ownHearing` in `shared/voice.ts`).
- **In the image**, once it moves to 1.1.3:
  - `openai-speech`, `store-lock` and `thread-interrupts` go.
  - `folded-wakes` and `local-window` lose the part Hermes has now. What's left of them has to follow code that moved.
  - So do `late-steer` (to `_buffer_steer` in `agent/interrupt_control.py`), `export-vault-values` (to `_redact_exact_values` in `agent/redact.py`) and `any-site-cards` (in eight files). The other 16 fit as they are.
  - Whisper is an extra of its own now, which the build has to ask for (`--extra whisper`). `murmur-voice` needs it: it's what hears until its own models are there, and where it gets what tells speech from noise.

**28 December 2026, Hermes 1.1.2.**

- **Dropped:** nothing. Everything here is still needed: the tests say so for what they hold, and its code for the rest.
- **New in Murmur for it:** a change to a guarded file, which it now shows (`shared/write-approval.ts`), its rules for a command a locked phone can answer, the same as 1.1.1's (`shared/terminal-rules.ts`), and the routines it offers by itself (`shared/routine-approval.ts`).
- **If it offers routines to everyone** (so far it's a test of theirs, on some new machines), two things deserve another look. It keeps nothing of an offer in the chat, so after a reload the routine a yes made is only under Routines. And while an offer waits, the app says the agent needs you.
- **In the image**, once it moves to 1.1.2: `local-window` and `folded-wakes` have to follow code that moved, as below, and so do `export-vault-values` (to `_redact_exact_values` in `agent/redact.py`) and `store-lock` (to `_title_thread` in `agent/title_generator.py`, as Hermes's own commit has it).

**27 December 2026, Hermes 1.1.1.** The first time through.

- **Dropped from Murmur:** how WhatsApp stands on an agent that isn't the main one. Hermes has it right since 1.0.
- **Hermes could take over:** a message for after the reply ("Ask next"). Murmur holds it, since a Stop made Hermes forget one it held. Its gateway has kept them since 1.0 ([`chat-protocol.md`](chat-protocol.md), 4.1), and would send one with Murmur closed.
- **Next Hermes:** on its main branch that day, two patches had to follow code that moved: `local-window` (to `stated_window` in `agent/compaction/policy.py`) and `folded-wakes` (to `agent/compaction/compaction_display.py`).
- Everything else is still needed.

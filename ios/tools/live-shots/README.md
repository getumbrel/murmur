# A picture of each Live Activity

On the Mac with Xcode 27.2 and its iOS 27.2 runtimes, from the root of the checkout. Taking pictures also needs
a helper that can send touches to a simulator and move the hinge of a folding one, named in `MURMUR_SIM_INPUT`
(`export MURMUR_SIM_INPUT=/path/to/it`). Without it the script stops before making a phone. `--remove` doesn't need it.
Use Node 22.18 or later to import the shared selection code. Give each phone your own name starting with `di-`. The Duo is a copy of the one on this Mac.
For Lock Screen and expanded stills install Tesseract with English data. The kit reads the
sample lettering locally. Set `TESSERACT` to its executable if it is outside the path.
Nothing opens Simulator or needs a Murmur to connect to.

Build once (or give the script `--app path/to/Murmur.app` for an existing Simulator Debug build).

```sh
npm ci
npm run ios:shell
uptime
xcodebuild -project ios/Murmur.xcodeproj -scheme Murmur -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath Derived \
  -jobs 3 ARCHS=arm64 CODE_SIGNING_ALLOWED=NO build
```

On the Air, check `uptime` before building. If the first load is above 400, wait five minutes and check again.
The script does that itself before each boot and recording. Movies need ffmpeg. On the Air you can keep it
in the checkout for the day with `npm install --prefix .tools @ffmpeg-installer/darwin-arm64` and
`export FFMPEG="$PWD/.tools/node_modules/@ffmpeg-installer/darwin-arm64/ffmpeg"`.

Then one command per phone. The pictures are in `shots/` unless you give it `--out`. Each command shuts down
and removes its own phone. With `--keep` it shuts it down and keeps its number in that folder for the next time.
Use the same name, kind and folder with `--remove` to let it go.

```sh
node ios/tools/live-shots/shots.mjs di-kit-pro pro
node ios/tools/live-shots/shots.mjs di-kit-duo duo
node ios/tools/live-shots/shots.mjs di-kit-plain plain
```

- `--appearance dark` or `light`, `--posture folded` or `unfolded`. Both of each unless asked.
- `--size accessibility-extra-extra-extra-large` or any `simctl ui content_size` size. The usual is `large`. With an accessibility size or a name too wide for the offer, use `--fallback` to require Open instead of both answers in the ordinary question samples. Pass the same option to `measure.mjs` when rechecking.
- `--states listening,asking` for just those two. A call has connecting, listening, thinking, speaking, muted and
  ended. Work has working, asking, done and lost. Try `--name` and `--title` with long examples.
- `--surfaces compact,expanded,minimal,lock` by default. The 16e has just `lock`.
- `--movie working,asking` instead of stills records the change and puts a sheet of frames beside it, 80 ms apart.
  For a longer sequence use `--movie hearing,heard,phrase,next,step,question,muted-question`. Use `--surfaces lock` to film the Lock Screen or `--surfaces expanded` to film the held island. Set `FFMPEG` to the path to ffmpeg if it isn't on the path.
- `node --test ios/tools/live-shots/tests.mjs` checks the examples without a simulator.

The samples live only in Simulator Debug builds launched with `MURMUR_SHOTS=1`. The script writes `tmp/live.json`,
posts `com.umbrel.murmur.debug.live` in the phone and waits for `tmp/live.out`. A sample starts locally without a
push address. Work changes through the usual push decoder. Lost touch is an update with a date in the past.
The script holds the last word of a call or work on screen for the picture. Normally iOS takes the island
away when it ends. The island normally shows just one activity per app, so for minimal the script installs another
copy under its own identifier and starts a green Buddy in it. It removes that copy when the pictures are taken.

A hold is two touches in the same place 850 ms apart. Lock, then Home wakes the Lock Screen. The first two
cards can ask to allow Live Activities. The script looks for the system's question and taps Allow on the disposable phone before the Lock Screen set, and no picture with that question still on screen passes.
On a new 16e or 17 Pro it first waits for the simulator log to say that iOS has registered both layouts. This can take minutes.
These are points measured on these phones and this runtime. Check the pictures, especially after an iOS update.
To continue a set on a kept simulator, --resume verifies existing stills before skipping them and --granted skips the two permission taps. Check existing pictures first. If the Mac is slow, repeat a state with `--states` and `--surfaces`.

The stills also check the island. At native 3× resolution the script finds the black outline and the
body inside its glow, then separates the microphone from the time. It prints signed distances from
the centre in points (positive right and down). The top and bottom gaps are for the upright compact
island. Its 6× crops in `centres/` show the centre in red, the Buddy in cyan, the microphone in gold
and the last glyph in green. A horizontal compact island keeps its two ends either side of the camera.
An upright compact element or a minimal Buddy more than half a point off the vertical centre line
fails the run, as does a missing island. Every still must settle across two captures.
On the Lock Screen and expanded the sample must also show the expected words and
actions. A wait with both buttons must say Cancel and Try now. Expanded action rows
are measured for height and their bottom arcs compared with the top ones. The script distinguishes the hand, moon, check, mic
and time by ink and colour. Held open, it measures the leading inset in the full-width region
(342 points inside the 374-point layout on this runtime, even in a wider housing). It checks Mute
and End against each other and the first live phase, relative to the panel top and left. The Lock
Screen panel can rise when it grows.
To check saved stills again, use `node ios/tools/live-shots/measure.mjs shots/*.png`.

For a call use hearing, heard, phrase, next, private-phrase, step, question, open-call,
answering and failed-call to see the new lines. Use due for a wait at its deadline. For work,
use doing, answer, open, long, telling, unreachable, waiting and cancel. The last two count down from
2:14, with and without Try now. The simulator alone knows the sample seal key. No server is contacted. Compare question, muted-question,
long-call, private-call and legacy-call. For work compare answer, long, private, legacy and legacy-wait.
The legacy samples omit the new selection fields or the wait id. They must have Open alone. Repeat the
two-state option to film several changes in one boot, for example
`--movie working,answer --movie answer,telling --movie telling,working`.


On the Pro, --presses with --surfaces lock or --surfaces expanded records five actual
intent presses with scripted replies. Each press recording waits for load below 100. The delayed reply, failure, cold start and call are
for timing and appearance only. They do not establish server delivery or audio release.

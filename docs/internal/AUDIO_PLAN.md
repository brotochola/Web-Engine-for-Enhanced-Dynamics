# DX-AUDIO — a battle that sounds like one

Filed 2026-12-11 at the owner's request. A plan: nothing is built. Each step's status is its row in the register
([`hypotheses.json`](./hypotheses.json)).

It came out of a talk about a video, [How 6,000 Soldiers Sound in My Godot Game](https://www.youtube.com/watch?v=I_e3Ce5HkS4)
(ZetBit, 2026-11-25). Its one idea: most of a battle stays silent on purpose. With every limit removed, that game played 120
sounds a second instead of 35, came out 1 dB louder, and lost half the difference between its loud and its quiet moments.

## Why

The owner, 2026-12-11: at the start of Predator, with many guns firing, the sound is one continuous buzz, like an engine.

The fight was rendered in Node through the real `SoundManager` and the real mixer, gunfire only: one recording of 0.42 s,
5 shots a second a gun (a soldier ticks every 6 frames, its gun's cooldown is 133 ms), Predator's `sfx` channel. The number
of guns is a guess, and hits, screams and explosions are not in it.

| 1 500 guns in view | Repeats itself | The frame rate's 60 Hz in the loudness (around it) | Voices at once |
| --- | --- | --- | --- |
| Today | 0.79, every 415 ms | 24 % (3 %) | 126 |
| Starts spread inside the frame | 0.82 | 4 % (3 %) | 128 |
| 24 voices in place of 128 | 0.75, every 435 ms | 22 % (4 %) | 24 |
| One shot every 45 ms | 0.15 | 21 % (3 %) | 7 |
| **One shot every 45 ms, starts spread, more varied pitch and volume** | **0.11** | **2 % (4 %)** | 8 |

"Repeats itself" is how alike the loudness is to itself one period later: 1 is an exact copy.

1. **The engine.** All 128 voices go in the first frame, every one the same recording. Shots on screen are all equally loud,
   so a new one never replaces an old one: it is dropped. The 128 end together, the next wave enters together, and so on
   every 0.4 s.
2. **The buzz.** Plays are written once a frame, so every sound starts on the same 60 Hz grid.

It is not the compressor: with gunfire alone its gain never left 1. Fewer voices alone do not fix it either.

The owner compared the first and the last row by ear: the last is "much better".

## What the owner decided (2026-12-11)

- A sound is declared once, in `static audios`, and the call is short: `play('shot', x, y, z)`. It replaces today's nine
  arguments, with no alias. The demos move with it.
- Sound is heard from the camera.
- The volume falls with the square of the distance.
- What happens to the sound when a game pauses is the developer's choice. The engine offers the calls (`pauseAll`,
  `resumeAll` or the like) and does nothing on its own.
- A low-pass that follows the camera's height, as an option of the scene.

## The API

```js
static audios = {
  shot:  { src: 'mg.mp3', channel: 'sfx', volume: 0.33, rate: [0.85, 1.18], radius: 4000, minMsBetweenPlays: 45 },
  death: { src: ['pain1.mp3', 'pain2.mp3'], channel: 'voice', radius: 3000 },   // one at random, not the last one again
  motor: { src: 'motor.mp3', channel: 'sfx', radius: 2000, loop: true },
  theme: { src: 'theme.mp3', channel: 'music', loop: true },
  click: 'click.mp3',
};

SoundManager.play('shot', x, y, z);               // in the world; z is height, 0 when left out
SoundManager.play('click');                       // no place: as loud everywhere

const voice = SoundManager.play('motor', x, y);   // a number: the voice, or -1
SoundManager.follow(voice, i);                    // goes where entity i goes
SoundManager.move(voice, x, y, z);
SoundManager.setVolume(voice, 0.5);
SoundManager.setRate(voice, 1.4);
SoundManager.stopVoice(voice, 200);               // fades out in 200 ms

SoundManager.pauseAll({ except: ['music', 'ui'] });
SoundManager.resumeAll();
SoundManager.channel('sfx').pause();              // and resume(), and .paused
SoundManager.channel('sfx').cutoffHz = 800;       // under water, or stunned by a blast

static config = {
  audio: {
    channels: {
      sfx:   { volume: 0.7, zoomedOutCutoffHz: 5000 },
      music: { volume: 0.7, quieterUnder: { channel: 'sfx', volume: 0.6 } },
      ui:    { volume: 1 },
    },
  },
};
```

Every call works from any thread, as `play` does today. The names may still change; the owner sees them before the merge.

## Steps, in order

`soundManager.js` and `audioMixerProcessor.js` are in almost every step: one writer at a time, no parallel agents on them.

### AU-0. The tool: a fight rendered to a file

A script in `tests/bench/` that plays a list of sounds through the real `SoundManager` and mixer in Node, writes a WAV and
prints the table above. No browser, no speakers. Its own commit, first. Every step one can hear ends with two files, before
and after at the same loudness, for the owner.

The measures become tests: a dense fight repeats itself less than 0.3, and the 60 Hz line stays under twice what is around it.

Built: `node tests/bench/audioFightRender.mjs --guns 1500 [--spread] [--min-gap 45] [--pitch 0.8,1.25] [--volume-jitter 0.5]
[--out f.wav --match-rms -20]` (ffmpeg decodes the recording; the options are at the top of the file). Its measures are tested on
known signals in `tests/node/audioFightRender.test.js`; the thresholds above join the tests with the steps that reach them.

### AU-1. The sound's own random numbers (bug)

`play` takes its pitch from the game's `rng()`, and only after the test that drops what is far from the camera
(`SoundManager._playIn`, `_resolveRateRange`). So where the camera looks changes every random number the game draws next. The
video's author had two computers end up in different battles this way. `SoundManager` gets a generator of its own, one word of
state a thread. Test: the game's next `rng()` is the same with and without sounds, near and far.

### AU-2. A sound declared once

The table of sounds goes in shared memory (channel, volume, pitch range, radius, minimum time, its recordings), read by every
worker. `play` looks the name up and the rest is there. `{ src: [a, b] }` uses only `a` today; here it picks one, never the
same twice in a row.

- `play` stays a short front that writes its doubles to a shared array: a double handed to a call V8 does not inline makes
  garbage (E-542). `soundPlayDoubles.test.js` keeps guarding it.
- It moves: Predator, Car and Little City, `audioStormScene`, the guide, `types/weed.d.ts`, the debug UI's audio panel and
  the tests.
- A name, a channel or a key that does not exist says so when the scene loads.

### AU-3. A minimum time between plays, and starts spread in the frame

- `minMsBetweenPlays` is one per sound for the whole game, so its word is shared by every thread.
- **The louder one gets through.** Inside the minimum time, a play more than 1.5 times as loud as the last one sounds anyway.
  Otherwise a far shot would silence a near one.
- The clock is the mixer's own count of blocks, not `performance.now()`.
- Sounds with a place start at a random moment of the next 16.7 ms (the mixer counts a negative cursor up to 0). Sounds
  without one, a button's click, start at once.
- A default for sounds with a place, about 45 ms, so that a game that declares nothing does not buzz. By ear.
- **To check here:** before the player's first click the browser keeps the audio stopped, and `play` still fills slots. From
  the code, all of them would start together at that click. With the mixer's clock stopped, only the loops should be kept.

### AU-4. Heard from the camera, with the square of the distance

Today a sound's place is its place on screen: the same volume anywhere inside it, then a straight line down to 0 one canvas
width outside. There is no height.

The ear is the camera: over the middle of the view, on the floor at zoom 1 or closer, rising as the view opens:
`h = (1 / zoom − 1) × canvasHeight / 2`. Then, on the floor's own measure (`floorScaleY`), as the lights do:

```
d²   = dx² + (dy / floorScaleY)² + (z − h)²
gain = s² / (s² + d²) × (1 − (d / radius)⁴)²        the lights' curve: 0 at the radius, and nothing plays past it
```

- `s` is where the volume has halved. The lights use a tenth of the radius. For sound that is too steep: a scream of radius
  1 500 would be 32 dB down at the edge of a 1920 px screen. The listening test used `s` = 500. Start at a fifth of the radius
  and choose by ear.
- No square root is needed. The zoom stops lowering the volume by a rule of its own: the height does it.
- Pan follows the turned camera as today, but reaches a third of its way at the screen's edge. Try 0.7.
- This also fixes which voice a full channel gives up. Today all the shots on screen tie.

Heard in Node, one near gun among 250 far ones, the minimum time already in:

| Curve | Near shots that sound | The near burst over the rest |
| --- | --- | --- |
| Today's, flat on screen | 1 of 12 | −0.5 dB |
| The distance | 10 of 12 | 2.3 dB |
| The square of the distance | 12 of 12 | 5.7 dB |

### AU-5. Living voices

Volume and pan are worked out once, when the sound starts: a motor in a loop follows neither its car nor the camera. Only
`stop(name)` and `stopSlot` exist, and both cut the sound at once, which can click.

- The voice keeps its place in the world, and the **mixer** works out AU-4's curve every block, ramped across it. The page
  writes the ear's place once a frame. The formula then lives in two files (the mixer is a script of its own), with a parity
  test.
- `follow`: the mixer reads the entity's `Transform.x`, `y` and `z` from shared memory. No logic work a frame. When the
  entity despawns (its spawn generation moved), a loop fades out and a one-shot ends where it was.
- A voice is a number: its slot and how many times the slot was used. With an old one, every call does nothing.
- A loop out of earshot keeps its slot and its place in the recording, and costs no mixing. Today `play` returns −1 for it and
  it never sounds, even if the camera arrives later.
- Every stop fades for a few ms, and so does a voice that is taken for another.
- `stopSlot` goes; `stopVoice` replaces it.

### AU-6. Pause and resume

`pauseAll({ except })`, `resumeAll()`, and `pause()` / `resume()` on a channel. A paused voice keeps its place in the
recording; the volume fades in and out in some 10 ms. A `play` on a paused channel returns −1: kept ones would burst at the
resume. `scene.pause()` and `Time.scale` touch no sound: the guide shows the line a game writes.

### AU-7. The low-pass

- One filter per channel, after its voices are added and before its compressor, not one per voice. At 20 000 Hz it is off and
  costs nothing. Per channel and not for everything: from high up, the music and the buttons must stay clear.
- `zoomedOutCutoffHz`: nothing at zoom 1 or closer, the number at zoom 0.25 and below, in equal steps to the ear between
  them. A fixed zoom, not `Camera.minZoom`, which depends on the world's size.
- `channel(name).cutoffHz` at run time. The lower of the two rules.

### AU-8. Music that makes room (optional, off unless asked for)

`quieterUnder: { channel: 'sfx', volume: 0.6 }` on a channel: while `sfx` is loud, this one goes down to 60 %, and comes back
over about a second when the fight ends. The mixer already measures each channel's peak for its compressor. The owner hears
it before it stays.

### AU-9. The demos

- **Predator** with the new declarations, and its channels set again by ear.
- **LPC Crowd**: the steps of a crowd as one loop. The demo counts who walks near the camera some ten times a second, and the
  loop's volume and place follow them. It starts after 0.3 s of walking and stops at once (the video's numbers). Demo code, on
  AU-5's calls: the engine needs nothing for it. It needs a recording of steps; `demos/audios/` has none.

## How it is judged

- **By ear first**, with AU-0's files, then in the browser. The render has no screams, hits or explosions.
- **Speed.** Logic pays for `play`: `audioStormScene` and `audioSlotMicrobench`. The minimum time drops most plays before the
  slot search, so the storm runs with it at 0 too, or the two sides would not do the same work. The mixer: `audioMixerMicrobench`
  and `SoundManager.getMetrics().processMs`. 128 voices took about 0.1 ms of the block's 2.67 (W20, October, on a path since
  deleted): measure it again before AU-5. Hygiene bar: no worker 3 % worse.
- **Predator's load changes** (fewer plays): say it in the record.
- **Memory:** no garbage a play, and none a frame for a voice that follows.
- Each step that changes what a game hears goes to [`NEXT_RELEASE.md`](./NEXT_RELEASE.md).

## Not in this plan

- The browser's `PannerNode`: one node a sound, made on the page's thread, when our plays come from the workers.
- Up and down told apart by ear: two speakers hardly can. `z` counts for the distance.
- An ear on an entity instead of the camera. Reverb. Treble lost with each voice's distance. Pitch that follows
  `Time.scale`. SIMD in the mixer.

## Done when

Predator's opening no longer sounds like an engine to the owner, a car's motor follows the car, no demo uses the old `play`,
and the guide has the sound chapter written again.

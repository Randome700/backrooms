# The Backrooms: It Remembers (mirrors the Angular project layout)

From the folder that contains both `backrooms-fix` and `backrooms-game`:

    Copy-Item "backrooms-fix\*" "backrooms-game\" -Recurse -Force

Then (re)start:  cd backrooms-game; npx ng serve --open

## The story (all the words are in src/app/core/story.ts)
You wake up on the carpet with no memory. A radio speaks. Four memory fragments (notes taped to walls, under working lights,
spread over the whole map) tell you that you have been here before. Collect all four and the exit door opens - it is
where you woke up. The ending is the one from the design document ("ATTEMPT NUMBER 7 COMPLETED.").

- Stage 1 AWAKENING   (0 fragments)  quiet, the radio, the first creature (The Forgotten = stranger)
- Stage 2 RECOGNITION (1-2)          more personal radio, The Lost (spider) joins, the watcher starts to appear
- Stage 3 MEMORIES    (3)            The Previous Self (ghost) joins
- Stage 4 THE TRUTH   (4)            exit open, creatures faster and longer-lasting, the music never goes quiet

Creatures hunt for a while, sink back into the floor, rest, and return (src/app/game/director.ts -> SLOTS), so there is
always room for silence. The door and the level are fixed; the four notes are placed at random again at the start of every round (see the fifth update).

## Tuning
- src/app/game/director.ts   -> D { MAX_CRAWLERS, BASE_SPEED, CATCH_DIST, STAGE_SPEED } and SLOTS (when / how long / how often each creature hunts)
- src/app/game/backrooms-engine.ts -> const C (lights, fog, flashlight, shadows, culling, WAKE) and buildStory() (note / door placement)
- src/app/core/story.ts      -> every fragment, radio line, whisper, the ending text
- src/app/core/game-config.ts -> characters, voices (ttsStyle / ttsRadioStyle)

Characters: stranger.glb, spider.glb, ghost.glb in public/assets/models/ (hooded.glb is no longer used). Fit them in
src/app/core/game-config.ts (height, rotY, lift, glow, anchor, clips, motion - see src/app/game/characters.ts).

## Added in the second update
- Memory sense: HUD arrow (45° steps) + FAR/NEAR/CLOSE and a ticking sound near a memory; after the 4th it points to the exit
- Light zones: C.DARK_ZONES (share of the map with no working light), SPAWN_SAFE; player speed C.WALK / C.RUN
Removed: floating dust particles, battery / almond-water pickups, the 10-minute timer.

## Added in the third update (polish pass)
- Voice: every scripted line is generated in the background BEFORE the story needs it (narrator.preload / plan / drain), cached, and silence is trimmed,
  so a voice starts within ~0.1 s of its trigger. A reaction that is not ready in time is dropped instead of spoken late. Lines carry acting
  directions in [brackets] (story.ts): they are for the voice only, subtitles never show them. Voices + default directions: game-config.ts -> voices.
- Light: lamps / flashlight / bloom / exposure reduced (C.POINT_INTENSITY, SPOT_INTENSITY, BLOOM, EXPOSURE); the real ceiling lights hang 0.45 m lower
  so the ceiling no longer burns white; the flashlight dims by itself close to a wall. The dark zones are untouched.
- Audio cleanup: removed the constant low rumble and the random thuds; the mains hum only exists near a working light (silent in the dark);
  the music fades in the dark, the thriller track only joins from stage 3; far creatures are nearly silent; voices duck the music harder.
- New scream (assets/audio/scream-far.mp3): one far scream per story stage from stage 2 (engine: farScream / updateScreams):
  stage 2 very far and cut off mid-scream, stage 3 closer with an echo, stage 4 from the exit door. It waits for a quiet moment.

## Fourth update (noise + finishability)
- Removed the constant synthetic hiss/moan that every creature carried, and the ticking near notes; the light buzz is half as loud and only
  right under a lamp; the music now plays 80 s then rests 70 s (danger brings it back). Settings: MUSIC and BUZZ OF THE LIGHTS switches.
- The HUD arrow now follows the real walking route (nav grid distance fields, engine buildRoutes/updateSense) instead of a straight line,
  with the corridor length left: MEMORY - NEAR - 80 M. Walking distance from the spawn: 50 / 57 / 77 / 106 m, exit 26 m.
- Dying keeps the memories you already found (engine.reset(true)); winning starts everything again.
- Gentler hunters: D.BASE_SPEED 3.0, unseen x1.12, lunge x1.35, longer rests between appearances, a calm half minute after a death.

## Fifth update (audio cleanup, notes, dialogue)
- Sound: kept are the player's footsteps, the voices, the radio (voice + static), the creatures' screams and footsteps, the heartbeat, the breathing and the wake-up sounds. Removed: both music
  loops (ambient.mp3 / thriller.mp3 and soundtrack.service.ts: they pulsed every 1-2 s and their pitch drifted, which is the repeating "sliding"
  sound), the light buzz, paper rustle and the flashlight click.
  The MUSIC and BUZZ settings are gone. Creature screams and the radio static are now cut when a new round starts.
- Notes: placed at random on every round (engine placeNotes): any reachable wall next to a working light, >= 28 m of walking from the spawn,
  <= 60% of the longest walk, >= 25 m from the door, >= 38 m from each other. The door stays where it was. A note cannot be picked up through a wall.
- Note text: a few small lines (state.fragment / memory.component), faded in and out in under half a second, shown as long as it takes to read.
- Dialogue: contractions and more natural wording in story.ts (same meaning); fewer mid-line voice direction changes.

- Follow-up: music is back (both tracks, MUSIC switch). Footsteps (player + creatures) are now low thuds instead of filtered noise, which sounded like a broom on the floor.

- Sixth update: the music (ambient + thriller loops) is removed for good: it was the endless weird weeping-like sound. Voice lines are now split at every [direction] tag and sentence and each piece is requested separately, so the whole line is spoken, not only the first phrase.

- Seventh update: music and the wake-up / horror sounds are back (the music no longer slides in pitch: playbackRate is fixed). The narrator uses any installed browser voice when the Groq voice is not available.

- Eighth update: music disabled again (GAME_CONFIG.musicEnabled=false), all voices female + scared, browser fallback is English-only (female first, else subtitles only), a refused Groq voice is explained on screen.

- Ninth update: footsteps are a plain low thud (the noise layer, the 'sweeping', is gone). The story is TEXT ONLY (GAME_CONFIG.useAiVoice=false, browserVoice=false) because the Groq quota is used up. Subtitles / notes use IM Fell English (italic, large, heavy outline) with a Creepster speaker label.

- Tenth update: no player footstep and no breathing sound at all; subtitles + notes are small, semi-transparent, at the right edge of the screen.

- Eleventh update: SOUND TEST panel (top-left, F3 hides) to find the unwanted sound: shows BUILD 11, lists the sounds that just played, keys 1-8 mute one family, 0 mutes everything.

- Twelfth update: music is back (ambient + thriller can be muted separately in the SOUND TEST panel, keys 8 / 9); random far screams every 35-90 s during the whole game (engine updateRandomScreams). Weird-noise suspects: music-ambient / music-thriller.

- Thirteenth update: accounts are Supabase Auth (email + password, email verification). Set SUPABASE_URL in src/app/core/supabase-config.ts. Only the publishable key is used: NEVER the secret key. Nothing else is stored (no tables, no profile); only the session tokens stay in the browser.

- Fourteenth update: SOUND TEST panel removed; subtitles + notes are on the left (above the bars), 22px, Special Elite typewriter font.

- Fifteenth update: the four notes are drawn as the best of 120 random sets (closest two >= 45 m apart, whole map up to 85% of the longest walk); music no longer rests (no 80 s on / 70 s off cycle), stays at 75% in the dark, and a watchdog restarts a paused track.

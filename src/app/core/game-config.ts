/**
 * Central config.
 * - groqApiKey: your Groq key (console.groq.com/keys). Never push this file to a public repo,
 *   and regenerate the key after your presentation.
 * - Without a working key the narrator still works (subtitles + a plain English browser voice).
 */
import type { CharacterSpec } from '../game/characters';

export const GAME_CONFIG = {
  // Voice: Groq text-to-speech (Orpheus). The model must be accepted once at console.groq.com/playground (pick it in the model list).
  groqApiKey: '',
  useAiVoice: false,      // the Groq quota is used up: the story is TEXT ONLY (set to true when you have quota again)
  browserVoice: false,    // the browser voice sounds foreign / robotic: off
  groqModel: 'canopylabs/orpheus-v1-english',
  // One voice + one vocal direction per kind of line. English voices: autumn, diana, hannah (female) | austin, daniel, troy (male). All four voices are female and scared on purpose.
  // Directions go in [brackets] in front of the text: whisper, gravelly whisper, breathy, tired, deadpan, menacing whisper, hoarse...
  voices: {
    whisper: { voice: 'diana',  direction: 'trembling whisper' },        // the place itself
    memory:  { voice: 'hannah', direction: 'scared, hushed' },           // you reading a note
    radio:   { voice: 'autumn', direction: 'frightened, breathless' },   // the radio (static and dropouts are added by the game)
    self:    { voice: 'hannah', direction: 'shaky, scared' },            // your own thoughts when you wake up
  },


  musicEnabled: true,    // background horror music (if the endless weird noise comes back, mute music-ambient / music-thriller in the SOUND TEST panel and tell me which)
  musicAmbientUrl: 'assets/audio/ambient.mp3',
  musicThrillerUrl: 'assets/audio/thriller.mp3',

  // Characters (GLB files in public/assets/models/). Missing files are skipped and the built-in creatures are used instead.
  // height = metres, the model is scaled to this | rotY = Math.PI if it walks backwards | lift = floating height | glow = visibility in the dark
  // clipSpeed = m/s its walk animation was made for | anchor/clips/motion = see src/app/game/characters.ts
  characters: {
    // pale, hunched stranger: real walk cycle (+ a slow "looking around" clip used while it stands)
    stranger: { url: 'assets/models/stranger.glb', height: 2.65, glow: 0.14, clipSpeed: 1.5, anchor: 'origin',
                clips: { walk: 'enemy_tonnel_walk', idle: 'enemy_tonnel_find' } },
    // black spider creature: the file has no walk cycle, so the legs are driven by code; the extra legs unfurl when it appears
    spider:   { url: 'assets/models/spider.glb', height: 2.35, glow: 0.45, anchor: 'origin', motion: 'spider',
                clips: { intro: 'legs' } },
    // girl in the bloodied dress: a static model, so it floats and sways; the file faces +X so it is turned to walk forwards
    ghost:    { url: 'assets/models/ghost.glb', height: 2.45, lift: 0.12, glow: 0.3, rotY: -Math.PI / 2, motion: 'float' },
  } as Record<string, CharacterSpec>,
  hunters: ['stranger', 'spider', 'ghost'],   // the monsters that hunt you in the first quarter (one per spawn, in rotation; missing files are skipped)
  watcher: 'ghost',                           // the one that only stares at you from far away (falls back to a loaded model)

  screams: {
    death: 'assets/audio/scream-death.mp3',
    a: 'assets/audio/scream-a.mp3',
    b: 'assets/audio/scream-b.mp3',
    far: 'assets/audio/scream-far.mp3',   // the long scream heard from far away (story events, see farScream() in the engine)
  },

  glbUrl: 'assets/backrooms-opt.glb',
  mapUrl: 'assets/map-data.json',
};

/**
 * THE BACKROOMS: IT REMEMBERS - every word of the story lives here.
 * {name} is replaced with the name the player typed on the menu.
 * Words in [brackets] are acting directions for the voice (one or two words, they can change mid-line). They are never shown.
 *
 * Stage 1 AWAKENING   0 memories  - isolation, the radio, the first creature (The Forgotten)
 * Stage 2 RECOGNITION 1-2         - familiar places, personal radio, The Lost joins the hunt
 * Stage 3 MEMORIES    3           - proof of earlier attempts, The Previous Self appears
 * Stage 4 THE TRUTH   4           - the exit opens, everything hunts you faster
 */
export const FRAGMENT_TOTAL = 4;
export const ATTEMPT_NUMBER = 7;

export const STAGE_NAMES = ['', 'AWAKENING', 'RECOGNITION', 'MEMORIES', 'THE TRUTH'] as const;
export const stageOf = (fragments: number): 1 | 2 | 3 | 4 => (fragments <= 0 ? 1 : fragments <= 2 ? 2 : fragments === 3 ? 3 : 4);

/** The four memory fragments. They are shown in the order the player finds them. */
export const FRAGMENTS = [
  { title: 'THE BEGINNING',   text: 'I woke up in this place too. I thought I was alone. I was wrong.',
    voice: '[shaky] I woke up in this place too. I thought I was alone. [quietly] I was wrong.' },
  { title: 'THE FAMILIARITY', text: "Sometimes I recognize them. I don't know why. One of them used to look different.",
    voice: "[uneasy] Sometimes I recognize them. I don't know why. [whisper] One of them used to look... different." },
  { title: 'THE REPETITION',  text: 'I found the exit once. I remember opening the door. Why am I still here?',
    voice: '[distant] I found the exit once. I remember opening the door. [quietly] Why am I still here?' },
  { title: 'THE TRUTH',       text: "If you're reading this, you're me. This isn't your first attempt. Don't make the same mistake again.",
    voice: "[trembling] If you're reading this... you're me. This isn't your first attempt. [urgent whisper] Don't make the same mistake again." },
] as const;

/** The mysterious voice on the radio. */
export const RADIO = {
  opening: "[hushed] If you can hear this, you're still alive. Okay. Listen to me. Don't trust the things walking around out there. [slowly] And whatever you do, don't go back to the same room twice.",
  /** played a few seconds after fragment 1, 2, 3, 4 - more and more personal */
  afterFragment: [
    '[hushed] You found one. Good. Keep looking, {name}. [softly] Somebody wanted you to read these.',
    "[calm] You're going to turn left at the next corner, {name}. [quietly] You always do.",
    "[tense] I told you not to go back to the same room twice. You did it again... didn't you?",
    "[urgent] That was the last one. The way out is where you woke up. [hushed] Hurry, {name}. It already knows.",
  ],
  /** nobody has found a note for a long while */
  hint: '[hushed] Check the walls, {name}. Someone left you messages. [slowly] Follow the arrow. It knows the way.',
  hintExit: "[urgent] The door's right where you woke up, {name}. [hushed] Don't stop now.",
  retry: "[tired] You're back, {name}. You always come back. [soft] But... look. You still remember.",
  final: "[slowly] Congratulations. [cold] You made it further than last time.",
} as const;

/** One line the first time each creature notices you: hints at who it was, never explains. Index = hunter order. */
export const SIGHTING = [
  '[ominous whisper] It was here before you. Nobody remembers its name.',     // The Forgotten
  '[sad whisper] It tried to leave once. It lost itself on the way.',          // The Lost
  '[cold whisper] Look at how it walks. You know that walk, {name}.',          // The Previous Self
] as const;

/** Rare whispers, by stage. Stage 1 has none: it is meant to be quiet. */
export const WHISPERS: Record<2 | 3 | 4, string[]> = {
  2: [
    'This hallway looks familiar. Have you been here?',
    "You recognize that carpet. You shouldn't.",
    "That handwriting looks familiar. Doesn't it?",
    'Someone was here before you. More than one.',
  ],
  3: [
    "You're starting to remember, {name}.",
    'Which of these rooms have you already walked through?',
    'How many times have you heard that radio?',
    'It walks the way you walk.',
  ],
  4: [
    'Almost. You always get this far.',
    "The door's right where you left it.",
    "Don't open it. Open it. You always do.",
    'It remembers every attempt, {name}.',
  ],
};

/** Reactive whispers (kept from the original game, reworded for the story). */
export const REACTIVE = {
  dark: ["No more light, {name}. You're not alone in here.", 'Darkness has a smell. Mildew, and patience.', 'Your heart is very loud in the dark.'],
  battery: ["Your light's fading. It knows what's coming.", "When the light dies, it'll already be there, {name}."],
  sanity: ["You're talking to yourself, {name}. Who's answering?", "This corridor was shorter a moment ago. Wasn't it?", 'Close your eyes. It changes nothing, but it helps.'],
  monster: ["It's close. Don't turn around.", "Run, {name}. It's faster in the dark.", 'It only moves when you look away.'],
} as const;

/** what you think when you wake up (shown and whispered in your own voice) */
export const WAKE_THOUGHTS = ['[groggy] My head...', '[confused] Where... is this place?', "[slowly] {name}. That's my name. I think."] as const;

export const DOOR_LOCKED = 'IT WILL NOT OPEN';
export const DOOR_OPEN = 'THE EXIT IS OPEN';
export const ENDING = `ATTEMPT NUMBER ${ATTEMPT_NUMBER} COMPLETED.`;

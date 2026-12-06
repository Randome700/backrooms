export type Difficulty = 'calm' | 'uneasy' | 'nightmare';

export interface GameSettings {
  volume: number;       // 0..1
  brightness: number;   // 0..1  (0.5 = default)
  sensitivity: number;  // 0.3..2
  subtitles: boolean;
  voice: boolean;
  music: boolean;       // the two music tracks
}

export interface Subject {
  name: string;
  difficulty: Difficulty;
}

export interface EngineStats {
  battery: number;      // 0..100
  sanity: number;       // 0..100
  seconds: number;      // time spent in the Backrooms
  distance: number;     // metres walked
  flashlight: boolean;
  inLight: boolean;     // standing near a working ceiling light
  moving: boolean;
  stamina: number;      // 0..100 (sprinting drains it)
  fragments: number;    // memory fragments found (0..4)
  stage: number;        // 1 awakening, 2 recognition, 3 memories, 4 the truth
  danger: number;       // 0..1 how close a monster is
  sense: number;        // metres to the nearest unfound memory (or to the open exit); -1 = nothing to sense
  senseRel: number;     // direction of it relative to where you look (rad, + = to your left)
  senseKind: number;    // 0 nothing, 1 memory, 2 exit
  score: number;
}

export const DEFAULT_SETTINGS: GameSettings = {
  volume: 0.8,
  brightness: 0.55,
  sensitivity: 1,
  subtitles: true,
  voice: true,
  music: true,
};

export const DEFAULT_STATS: EngineStats = {
  battery: 100, sanity: 100, seconds: 0, distance: 0,
  flashlight: true, inLight: false, moving: false, stamina: 100, fragments: 0, stage: 1, danger: 0, sense: -1, senseRel: 0, senseKind: 0, score: 0,
};

export interface RunResult {
  outcome: 'dead' | 'win';
  seconds: number;
  score: number;
  distance: number;
}

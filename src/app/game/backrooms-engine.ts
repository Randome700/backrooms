import { sfx } from '../core/sound-debug';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { DEFAULT_STATS, EngineStats, RunResult } from '../core/game-types';
import { FRAGMENT_TOTAL, stageOf } from '../core/story';
import { MonsterDirector, Entity } from './director';
import { CharacterSpec, LoadedCharacter, instantiate, loadCharacters } from './characters';
import { buildCrawler, buildWatcher } from './monsters';
import { NavData, NavGrid } from './nav';

/* ───────────────────────── TUNING (everything you may want to tweak) ───────────────────────── */
const C = {
  EYE: 1.65, RADIUS: 0.38, WALK: 3.0, RUN: 5.4,
  FIXTURE_Y: 3.5,
  RATIO_ON: 0.42,            // inside a lit zone: share of ceiling lights that work
  RATIO_FLICKER: 0.12,       // inside a lit zone: share that flicker (the rest is dead)
  DARK_ZONES: 0.33,          // share of the map that is pitch black (big connected areas with no working light at all)
  DARK_FLICKER: 0.035,       // inside the dark: share of lone lamps that still flicker
  ZONE_SIZE: 34,             // metres: rough size of a light / dark area
  SPAWN_SAFE: 18,            // metres around where you wake up that is never in the dark
  POOL: 6,                  // real point lights following the player (nearest working fixtures)
  POOL_SHADOWS: 2,          // how many of them cast shadows (set 0 on weak GPUs)
  POINT_INTENSITY: 20, POINT_DISTANCE: 15,   // ceiling lights (was 26: they washed the walls out)
  SPOT_INTENSITY: 85, SPOT_DISTANCE: 38,     // flashlight (was 150: a white blob on every close wall); it also dims by itself when you stand close to a surface
  WAKE: 9,                  // seconds of the wake-up cinematic at the start of a run (a retry only plays the last 3.5 s)
  AMBIENT: 0.62,            // raise for a brighter game, lower for a darker one
  EXPOSURE: [0.8, 0.85],    // camera exposure = first + brightness slider x second
  BLOOM: [0.2, 0.45, 1.05], // glow around the lamps: strength, radius, threshold (was 0.55 / 0.65 / 0.9 = a milky haze)
  FOG_DENSITY: 0.03, FOG_COLOR: 0x0b0906,
  BATTERY_DRAIN: 0.45,      // % per second while the flashlight is on
  BATTERY_REGEN: 0.12,      // % per second while it is off
  SEED: 1337,
  SPRINT_DRAIN: 22, STAMINA_REGEN: 15, STAMINA_REST: 25,   // sprint costs stamina; at 0 you are exhausted until 25%
  BACKFACE_CULLING: true,   // skip faces pointing away from the camera (set false to compare / debug)
  TWO_SIDED_MATERIALS: [] as string[], // material names that must stay two-sided (none today)
};
const COL_ON = new THREE.Color(1.0, 0.82, 0.5).multiplyScalar(1.7); // >1 => feeds the bloom
const COL_OFF = new THREE.Color(0.05, 0.05, 0.045);

/** Optional extras for the real game (the menu backdrop does not need them). */
export interface GameAssets {
  characters?: Record<string, CharacterSpec>;
  hunters?: string[];
  watcher?: string;
  screams?: { death: string; a: string; b: string; far?: string };
}

export interface EngineSettings { brightness: number; sensitivity: number; volume: number }
export interface EngineCallbacks {
  onStats: (s: EngineStats) => void;
  onLockChange: (locked: boolean) => void;
  onProgress: (p: number) => void;
  onDying?: () => void;                       // a monster just caught you
  onRunEnd?: (r: RunResult) => void;          // you died, or walked through the exit
  onFragment?: (order: number, total: number) => void; // a memory fragment was picked up (order = 0 for the first one found)
  onStage?: (stage: number) => void;          // the story moved on (1..4)
  onCreature?: (kind: number) => void;        // a creature noticed you for the first time (index in the hunters list)
  onExit?: (phase: 'locked' | 'sequence' | 'black') => void; // the door: tried while locked / final scene started / fade to black
  canScream?: () => boolean;                  // false while a voice is speaking (or about to): the far screams wait for silence
}
interface MapData { spawn: { x: number; z: number }; ceilingY: number; lights: [number, number][]; menu?: { x: number; z: number; yaw: number; run: number; lit: number[] }; nav?: NavData }
interface Note { mesh: THREE.Mesh; halo: THREE.Sprite; x: number; z: number; got: boolean; phase: number }
interface WallSpot { x: number; z: number; nx: number; nz: number; path: number }   // path = metres of walking from where you wake up to the spot in front of the wall
interface NoteCand { f: Fixture; path: number; wall: WallSpot; walls: WallSpot[] }
interface Door { group: THREE.Group; leaf: THREE.Group; glow: THREE.Mesh; glowMat: THREE.MeshBasicMaterial; x: number; z: number; nx: number; nz: number; unlocked: boolean; open: number }
interface Fixture { x: number; z: number; mode: 0 | 1 | 2; on: boolean; until: number }

function mulberry32(a: number): () => number {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** smooth 2D value noise (deterministic): decides which parts of the map are lit and which are black */
const hash2 = (x: number, z: number): number => { let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
const smooth = (t: number) => t * t * (3 - 2 * t);
const valueNoise = (x: number, z: number): number => {
  const ix = Math.floor(x), iz = Math.floor(z), fx = smooth(x - ix), fz = smooth(z - iz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
};
const zone = (x: number, z: number): number => 0.65 * valueNoise(x / C.ZONE_SIZE + 11, z / C.ZONE_SIZE + 5) + 0.35 * valueNoise(x / (C.ZONE_SIZE * 0.44) + 3, z / (C.ZONE_SIZE * 0.44) + 9);

const GrainVignette = {
  uniforms: { tDiffuse: { value: null }, time: { value: 0 }, insanity: { value: 0 }, danger: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float time; uniform float insanity; uniform float danger; varying vec2 vUv;
    float rnd(vec2 c){ return fract(sin(dot(c, vec2(12.9898,78.233))) * 43758.5453); }
    void main(){
      vec2 c = vUv - 0.5;
      float r = dot(c,c);
      float ca = 0.0012 + insanity * 0.006;
      vec3 col;
      col.r = texture2D(tDiffuse, vUv + c * ca * 2.0).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, vUv - c * ca * 2.0).b;
      float vig = smoothstep(0.95, 0.10, r * (1.5 + insanity * 1.6));
      col *= mix(0.42, 1.0, vig);
      col += vec3(0.38, 0.0, 0.0) * danger * smoothstep(0.08, 0.45, r) * (0.55 + 0.45 * sin(time * (6.0 + danger * 8.0)));
      float g = rnd(vUv * 900.0 + fract(time) * 71.0) - 0.5;
      col += g * (0.07 + insanity * 0.08);
      float l = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(col, vec3(l), 0.18 + insanity * 0.5);     // slight desaturation: sick, drained look
      gl_FragColor = vec4(col, 1.0);
    }`,
};

export class BackroomsEngine {
  private renderer!: THREE.WebGLRenderer;
  private composer!: EffectComposer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(72, 1, 0.05, 140);
  private grain!: ShaderPass;
  private world!: THREE.Object3D;
  private raycaster = new THREE.Raycaster();
  private collider?: THREE.Mesh;

  private spot!: THREE.SpotLight;
  private pool: THREE.PointLight[] = [];
  private slotFix: number[] = [];
  private fixCur!: Float32Array;
  private fixtures: Fixture[] = [];
  private live: number[] = [];
  private flickering: number[] = [];
  private fixMesh!: THREE.InstancedMesh;

  private keys = new Set<string>();
  private yaw = 0; private pitch = 0;
  private pos = new THREE.Vector3();
  private bobPhase = 0; private lastStepSin = 0;

  private locked = false; private raf = 0; private last = 0; private elapsed = 0;
  private reassignT = 0; private statsT = 0;
  private stats: EngineStats = { ...DEFAULT_STATS };
  private difficulty = 1;
  private settings: EngineSettings = { brightness: 0.5, sensitivity: 1, volume: 0.8 };
  private rng = mulberry32(C.SEED);
  private disposed = false;
  private menuCam?: { x: number; z: number; yaw: number; run: number };
  private attractOn = false;

  // run state
  private mapNav?: NavData;
  private spawn = { x: 0, z: 0 };
  private director?: MonsterDirector;
  private ending: 'none' | 'dying' | 'exiting' | 'dead' | 'won' = 'none';
  private dyingT = 0; private dyingMonster?: Entity; private screamed = false;
  private lightTime = 0; private danger = 0; private hbT = 0;
  private chars: Record<string, LoadedCharacter> = {};
  private hunterNames: string[] = []; private watcherName = '';
  private screamUrls?: { death: string; a: string; b: string; far?: string };
  private screams: { death?: AudioBuffer; a?: AudioBuffer; b?: AudioBuffer; far?: AudioBuffer } = {};
  private screamSrc?: AudioBufferSourceNode;
  private liveScreams = new Set<AudioBufferSourceNode>();   // every creature scream still playing: all of them are cut when a new round starts
  private nav?: NavGrid;
  private exhausted = false; private running = false; private breathT = 0; private bonus = 0;
  private lightQ = new THREE.Quaternion();
  private darkLevel = 0;

  private audio?: AudioContext; private master?: GainNode; private noiseBuf?: AudioBuffer;

  constructor(private canvas: HTMLCanvasElement, private cb: EngineCallbacks) {}

  /* ───────────────────────────── public API ───────────────────────────── */
  async load(glbUrl: string, mapUrl: string, assets?: GameAssets): Promise<void> {
    this.initRenderer();
    const [gltf, map] = await Promise.all([
      new Promise<{ scene: THREE.Group }>((res, rej) =>
        new GLTFLoader().load(glbUrl, res, (e) => e.total && this.cb.onProgress(e.loaded / e.total), rej)),
      fetch(mapUrl).then((r) => r.json() as Promise<MapData>),
    ]);
    this.world = gltf.scene;
    const aniso = this.renderer.capabilities.getMaxAnisotropy();
    let wallMesh: THREE.Mesh | undefined;
    this.world.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true; m.receiveShadow = true;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats as THREE.MeshStandardMaterial[]) {
        for (const t of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap]) if (t) t.anisotropy = aniso;
        mat.envMapIntensity = 0;
        this.applyCulling(mat);
        if (mat.name === 'walls') wallMesh = m;
        // lights always sit between floor and ceiling, so these two can never shadow anything: skip them in shadow passes
        if (mat.name === 'floor' || mat.name === 'roof') m.castShadow = false;
      }
    });
    this.scene.add(this.world);
    this.world.updateMatrixWorld(true);
    this.makeCollider(wallMesh); // after the world matrices are up to date
    this.buildLights(map);
    this.pos.set(map.spawn.x, 0, map.spawn.z);
    this.menuCam = map.menu;
    this.mapNav = map.nav;
    if (assets && map.nav) { this.nav = new NavGrid(map.nav); this.buildStory(map.spawn); }
    this.spawn = { ...map.spawn };
    if (assets) await this.loadGameAssets(assets);
    this.cb.onProgress(1);
    this.bindEvents();
    this.applySettings();
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  /** Menu backdrop: slow cinematic camera drift down a lit corridor (no player input, no sound). */
  attract(): void {
    if (!this.menuCam) return;
    this.attractOn = true;
    this.stats.flashlight = false;
    this.spot.intensity = 0;
  }

  setSettings(s: EngineSettings): void { this.settings = s; this.applySettings(); }
  setDifficulty(mul: number): void { this.difficulty = mul; }

  requestLock(): void {
    this.initAudio();
    void this.audio?.resume();
    try {
      const r = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      r?.catch?.(() => undefined);
    } catch { /* browser needs another click */ }
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.unbindEvents();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats as THREE.MeshStandardMaterial[]) {
        for (const t of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap]) t?.dispose();
        mat.dispose();
      }
    });
    this.collider?.material instanceof THREE.Material && this.collider.material.dispose();
    this.director?.dispose();
    this.composer?.dispose();
    this.renderer?.dispose();
    void this.audio?.close();
  }

  /* ───────────────────────────── setup ───────────────────────────── */
  private initRenderer(): void {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;

    this.scene.background = new THREE.Color(0x000000);
    this.scene.fog = new THREE.FogExp2(C.FOG_COLOR, C.FOG_DENSITY);
    this.scene.add(new THREE.AmbientLight(0x4d4129, C.AMBIENT));

    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    // flashlight
    this.spot = new THREE.SpotLight(0xfff1d6, C.SPOT_INTENSITY, C.SPOT_DISTANCE, Math.PI / 6.5, 0.55, 1.6);
    this.spot.castShadow = true;
    this.spot.shadow.mapSize.set(1024, 1024);
    this.spot.shadow.bias = -0.0004;
    this.spot.shadow.camera.near = 0.1; this.spot.shadow.camera.far = C.SPOT_DISTANCE;
    this.scene.add(this.spot); this.scene.add(this.spot.target);   // not a child of the camera: it follows with a little lag

    // post-processing: MSAA target + bloom + tone mapping + grain/vignette/aberration
    const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(w, h), C.BLOOM[0], C.BLOOM[1], C.BLOOM[2]));
    this.composer.addPass(new OutputPass());
    this.grain = new ShaderPass(GrainVignette);
    this.composer.addPass(this.grain);
  }

  private buildLights(map: MapData): void {
    const n = map.lights.length;
    // the zone value under which a light counts as being in the dark: the C.DARK_ZONES share of all lights
    const zs = map.lights.map((l) => zone(l[0], l[1])).sort((a, b) => a - b);
    this.darkLevel = zs[Math.floor(zs.length * C.DARK_ZONES)] ?? 0;
    for (let i = 0; i < n; i++) {
      const r = this.rng();
      const [x, z] = map.lights[i];
      const dark = zone(x, z) < this.darkLevel && Math.hypot(x - map.spawn.x, z - map.spawn.z) > C.SPAWN_SAFE;
      // big dark areas where not a single light works (only a rare lone lamp that flickers), and lit areas around them
      const mode: 0 | 1 | 2 = dark ? (r < C.DARK_FLICKER ? 2 : 0) : r < C.RATIO_ON ? 1 : r < C.RATIO_ON + C.RATIO_FLICKER ? 2 : 0;
      this.fixtures.push({ x, z, mode, on: mode !== 0, until: 0 });
    }
    // the menu viewpoint: light up the fixtures along the corridor so the backdrop looks great
    map.menu?.lit.forEach((i, k) => { const f = this.fixtures[i]; if (f) { f.mode = k % 4 === 3 ? 2 : 1; f.on = true; } });
    // make sure the spawn is not pitch black: nearest fixture flickers, 2nd one works
    const byDist = this.fixtures.map((f, i) => ({ i, d: (f.x - map.spawn.x) ** 2 + (f.z - map.spawn.z) ** 2 })).sort((a, b) => a.d - b.d);
    this.fixtures[byDist[0].i].mode = 2; this.fixtures[byDist[0].i].on = true;
    this.fixtures[byDist[1].i].mode = 1; this.fixtures[byDist[1].i].on = true;
    this.fixtures.forEach((f, i) => { if (f.mode !== 0) this.live.push(i); if (f.mode === 2) this.flickering.push(i); });

    // visible light panels (one instanced draw call)
    // only the underside of a ceiling panel is ever seen: one single-sided quad facing down (2 tris instead of 12)
    const geo = new THREE.PlaneGeometry(1.3, 0.5);
    geo.rotateX(Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, fog: false, side: THREE.FrontSide });
    this.fixMesh = new THREE.InstancedMesh(geo, mat, n);
    const m4 = new THREE.Matrix4();
    this.fixtures.forEach((f, i) => {
      m4.makeTranslation(f.x, C.FIXTURE_Y + 0.02, f.z);
      this.fixMesh.setMatrixAt(i, m4);
      this.fixMesh.setColorAt(i, f.on ? COL_ON : COL_OFF);
    });
    this.fixMesh.frustumCulled = false;
    this.scene.add(this.fixMesh);

    // pool of real lights that hop between the nearest working fixtures
    this.fixCur = new Float32Array(n);
    for (let s = 0; s < C.POOL; s++) {
      const l = new THREE.PointLight(0xffe0ae, 0, C.POINT_DISTANCE, 2);
      if (s < C.POOL_SHADOWS) {
        l.castShadow = true; l.shadow.mapSize.set(512, 512); l.shadow.bias = -0.002;
        l.shadow.camera.near = 0.2; l.shadow.camera.far = C.POINT_DISTANCE;
      }
      this.scene.add(l); this.pool.push(l); this.slotFix.push(-1);
    }
  }

  /**
   * Backface culling: solid, opaque materials render FRONT faces only (GPU skips the faces pointing away).
   * Transparent / alpha-tested / explicitly two-sided materials are left exactly as the file defines them.
   */
  private applyCulling(mat: THREE.Material): void {
    const solid = !mat.transparent && mat.opacity >= 1 && mat.alphaTest === 0 && !C.TWO_SIDED_MATERIALS.includes(mat.name);
    if (!solid) return;
    mat.side = C.BACKFACE_CULLING ? THREE.FrontSide : THREE.DoubleSide;
    mat.needsUpdate = true;
  }

  /**
   * Collision must still see BOTH sides of a wall (so you can never slip through one), but the visible mesh is
   * now single-sided. So collision rays hit an invisible, double-sided twin of the wall geometry (never rendered).
   */
  private makeCollider(wall?: THREE.Mesh): void {
    if (!wall) return;
    this.collider = new THREE.Mesh(wall.geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    this.collider.visible = false;
    this.scene.add(this.collider);
    this.collider.applyMatrix4(wall.matrixWorld);
    this.collider.updateMatrixWorld(true);
  }

  private applySettings(): void {
    if (!this.renderer) return;
    this.renderer.toneMappingExposure = C.EXPOSURE[0] + this.settings.brightness * C.EXPOSURE[1];
    if (this.master) this.master.gain.value = this.settings.volume * 0.9;
  }


  /* ───────────────────────────── story: memory fragments + the exit door ───────────────────────────── */
  private notes: Note[] = [];
  private door?: Door;
  private wakeT = 0; private wakeDrop = 0; private wakeYaw = 0; private wakeRoll = 0; private wakeClick = false; private wakeSfxDone = false;
  private exitT = 0; private doorMsgCd = 0;

  /** every axis-aligned wall within reach of (x,z) that has a free spot to stand in front of it (at most one per direction), nearest first. */
  private wallSpots(x: number, z: number, maxDist: number): { x: number; z: number; nx: number; nz: number; dist: number }[] {
    const target = this.collider ?? this.world;
    if (!target) return [];
    const o = new THREE.Vector3(x, 1.3, z), d = new THREE.Vector3();
    const out: { x: number; z: number; nx: number; nz: number; dist: number }[] = [];
    this.raycaster.near = 0; this.raycaster.far = maxDist;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      d.set(dx, 0, dz); this.raycaster.set(o, d);
      const hit = (this.collider ? this.raycaster.intersectObject(this.collider, false) : this.raycaster.intersectObject(this.world, true))[0];
      if (!hit || hit.distance < 1.2 || hit.distance > maxDist) continue;
      if (this.nav && !this.nav.isFree(this.nav.cellOf(hit.point.x - dx * 1.0, hit.point.z - dz * 1.0))) continue;
      out.push({ x: hit.point.x - dx * 0.02, z: hit.point.z - dz * 0.02, nx: -dx, nz: -dz, dist: hit.distance });
    }
    return out.sort((a, b) => a.dist - b.dist);
  }

  /** nearest axis-aligned wall within reach of (x,z), with a free spot to stand in front of it. */
  private wallSpot(x: number, z: number, maxDist: number): { x: number; z: number; nx: number; nz: number } | undefined {
    return this.wallSpots(x, z, maxDist)[0];
  }

  private haloTexture(): THREE.CanvasTexture {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const g = cv.getContext('2d')!, grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,255,255,0.9)'); grd.addColorStop(0.25, 'rgba(255,255,255,0.35)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  /** a sheet of paper covered in a handwriting nobody can read, stained, taped at the top. */
  private noteTexture(seed: number): THREE.CanvasTexture {
    const w = 128, h = 168, cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = cv.getContext('2d')!, r = mulberry32(seed);
    g.fillStyle = '#d6cdac'; g.fillRect(0, 0, w, h);
    const grd = g.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, h * 0.8);
    grd.addColorStop(0, 'rgba(255,250,220,0.25)'); grd.addColorStop(1, 'rgba(90,70,30,0.5)');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(38,26,16,0.85)'; g.lineCap = 'round';
    for (let line = 0; line < 9; line++) {
      g.lineWidth = line === 0 ? 2.4 : 1.5;
      let x = 12 + r() * 4; const y = 30 + line * 14 + r() * 3, end = x + (line === 0 ? 50 : 55 + r() * 50);
      g.beginPath(); g.moveTo(x, y);
      while (x < end) { x += 3 + r() * 5; g.lineTo(x, y + (r() - 0.5) * 5); }
      g.stroke();
    }
    g.fillStyle = 'rgba(110,16,10,0.35)'; g.beginPath(); g.ellipse(w * 0.7, h * 0.78, 12 + r() * 10, 9 + r() * 8, r() * 3, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(190,180,140,0.75)'; g.fillRect(w / 2 - 14, -2, 28, 12);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  private noteCands: NoteCand[] = [];     // every working light that has a reachable wall next to it (worked out once, when the level loads)
  private exitCand?: NoteCand;
  private doorRoute?: Int16Array;

  /**
   * Builds the exit door (a short walk from the spawn: "the way out is where you woke up") and the four notes.
   * The door always stands in the same place; the notes are placed again, at random, at the start of every round (see placeNotes).
   */
  private buildStory(spawn: { x: number; z: number }): void {
    const nav = this.nav;
    if (!nav) return;
    nav.flood(nav.nearestFree(spawn.x, spawn.z));            // path length from the spawn to everywhere (blocking, once)
    const cands: NoteCand[] = [];
    for (const f of this.fixtures) {
      if (f.mode === 0) continue;                              // dead lights: nobody would ever see it there
      const path = nav.distAt(nav.cellOf(f.x, f.z)) * nav.cell;
      if (path < 0) continue;
      const walls: WallSpot[] = [];
      for (const w of this.wallSpots(f.x, f.z, 3.4)) {
        const reach = nav.distAt(nav.cellOf(w.x + w.nx * 1.0, w.z + w.nz * 1.0)) * nav.cell;   // the spot where you stand to read it must be reachable on foot
        if (reach >= 0) walls.push({ x: w.x, z: w.z, nx: w.nx, nz: w.nz, path: reach });
      }
      if (walls.length) cands.push({ f, path, wall: walls[0], walls });
    }
    if (!cands.length) return;
    this.noteCands = cands;

    // The exit keeps the place it has always had: it is picked exactly as before (next to the original, fixed note layout, which is only
    // used for that and then thrown away: the real notes are placed at random by placeNotes()).
    const maxPath = Math.max(...cands.map((c) => c.path));
    const apart = (a: NoteCand, b: NoteCand) => Math.hypot(a.f.x - b.f.x, a.f.z - b.f.z);
    const chosen: NoteCand[] = [];
    for (const [band, minApart] of [[0.12, 38], [0.32, 38], [0.55, 38], [0.8, 38], [0.45, 14], [0.7, 14]] as const) {
      if (chosen.length >= FRAGMENT_TOTAL) break;
      let best: NoteCand | undefined, bs = 1e9;
      for (const c of cands) {
        if (c.path < 28 || chosen.some((o) => apart(o, c) < minApart)) continue;
        const sc = Math.abs(c.path - band * maxPath) + this.rng() * 10;
        if (sc < bs) { bs = sc; best = c; }
      }
      if (best) chosen.push(best);
    }
    // the exit: 14-36 m of walking from the spawn, far from every note
    let exit: NoteCand | undefined, es = 1e9;
    for (const c of cands) {
      if (c.path < 14 || c.path > 36 || chosen.some((o) => apart(o, c) < 25)) continue;
      const sc = Math.abs(c.path - 22) + this.rng() * 6;
      if (sc < es) { es = sc; exit = c; }
    }
    if (!exit) exit = cands.filter((c) => c.path > 8).sort((a, b) => a.path - b.path)[0];
    this.exitCand = exit;

    this.placeNotes();
    if (exit) this.door = this.buildDoor(exit.wall);
    this.buildRoutes();
  }

  /**
   * Puts the four notes on the map, at random, every time it is called (when the level loads and at the start of every new round).
   * Every spot is a wall next to a working light that can be reached on foot (so never inside a wall, outside the maze or behind a closed
   * room). The rules that keep it fair: at least 28 m of walking from where you wake up and not in the far corners of the maze (60% of the longest walk, about what the old fixed layout used), at least
   * 25 m from the exit door, and the four notes far from each other (never two in the same place).
   */
  private placeNotes(): void {
    const cands = this.noteCands, exit = this.exitCand;
    if (!cands.length) return;
    const rand = Math.random;
    const maxPath = Math.max(...cands.map((c) => c.path));
    const shuffled = <T>(a: T[]): T[] => { const o = a.slice(); for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; } return o; };

    const picked: { c: NoteCand; wall: WallSpot }[] = [];
    const pass = (pool: NoteCand[], minApart: number) => {
      for (const c of shuffled(pool)) {
        if (picked.length >= FRAGMENT_TOTAL) return;
        if (picked.some((o) => Math.hypot(o.c.f.x - c.f.x, o.c.f.z - c.f.z) < minApart)) continue;
        const walls = c.walls.filter((w) => w.path >= 28);
        if (walls.length) picked.push({ c, wall: walls[Math.floor(rand() * walls.length)] });
      }
    };
    const fair = cands.filter((c) => (!exit || Math.hypot(c.f.x - exit.f.x, c.f.z - exit.f.z) >= 25) && c.path <= maxPath * 0.85);
    // the notes are spread over the whole map: 120 random sets of four are drawn and the one whose closest two notes are the furthest apart wins
    // (still random every round, but never two notes near each other)
    const roomy = fair.filter((c) => c.walls.some((w) => w.path >= 28));
    let best: NoteCand[] | null = null, bestGap = -1;
    for (let t = 0; t < 120 && roomy.length >= FRAGMENT_TOTAL; t++) {
      const set = shuffled(roomy).slice(0, FRAGMENT_TOTAL);
      let gap = Infinity;
      for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) gap = Math.min(gap, Math.hypot(set[i].f.x - set[j].f.x, set[i].f.z - set[j].f.z));
      if (gap > bestGap) { bestGap = gap; best = set; }
    }
    if (best && bestGap >= 45) {
      for (const c of best) { const walls = c.walls.filter((w) => w.path >= 28); picked.push({ c, wall: walls[Math.floor(rand() * walls.length)] }); }
    }
    pass(fair, 45);                                           // (only if the draw above failed) well spread out
    if (picked.length < FRAGMENT_TOTAL) pass(fair, 30);       // a small or crowded map: allow them closer
    if (picked.length < FRAGMENT_TOTAL) pass(fair, 14);
    if (picked.length < FRAGMENT_TOTAL) pass(cands, 8);       // last resort: any reachable wall, so that the four memories can always be found
    if (picked.length < FRAGMENT_TOTAL) console.warn('[story] only', picked.length, 'reachable places found for the memory notes');

    if (!this.notes.length) {                                 // first time: create the four sheets of paper
      const haloTex = this.haloTexture();
      for (let i = 0; i < picked.length; i++) {
        const tex = this.noteTexture(1000 + i * 77);
        const mat = new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.55, roughness: 1, metalness: 0 });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.55), mat);
        this.scene.add(mesh);
        // a soft, slowly breathing halo: it is what you see from far away down a corridor (fog does not hide it)
        const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTex, color: new THREE.Color(1, 0.86, 0.55), transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false }));
        halo.scale.setScalar(3.2);
        this.scene.add(halo);
        this.notes.push({ mesh, halo, x: 0, z: 0, got: false, phase: 0 });
      }
    }
    // the first spots go to the sheets that are still waiting to be found (after a death the ones you already found stay found)
    picked.forEach(({ wall: w }, i) => {
      const n = this.notes[i]; if (!n) return;
      n.mesh.position.set(w.x, 1.35, w.z);
      n.mesh.rotation.set(0, Math.atan2(w.nx, w.nz), (rand() - 0.5) * 0.18);
      n.halo.position.set(w.x + w.nx * 0.2, 1.35, w.z + w.nz * 0.2);
      n.x = w.x; n.z = w.z; n.phase = rand() * 6;
    });
  }

  private buildDoor(w: { x: number; z: number; nx: number; nz: number }): Door {
    const wood = new THREE.MeshStandardMaterial({ color: 0x2b2118, roughness: 0.85, metalness: 0 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x4d3c28, roughness: 0.9, metalness: 0 });
    const brass = new THREE.MeshStandardMaterial({ color: 0x8a7338, roughness: 0.45, metalness: 0.15 });
    const box = (sx: number, sy: number, sz: number, m: THREE.Material, x: number, y: number, z: number) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), m); b.position.set(x, y, z); return b;
    };
    const group = new THREE.Group();
    group.add(box(0.1, 2.25, 0.14, wood, -0.58, 1.125, 0.07), box(0.1, 2.25, 0.14, wood, 0.58, 1.125, 0.07), box(1.26, 0.1, 0.14, wood, 0, 2.2, 0.07));
    const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.9, 0.7).multiplyScalar(2.2), toneMapped: false, fog: false });
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(1.08, 2.16), glowMat);
    glow.position.set(0, 1.08, 0.03); glow.visible = false;
    group.add(glow);
    const leaf = new THREE.Group(); leaf.position.set(-0.5, 0, 0.085);                  // hinged on the left
    leaf.add(box(0.98, 2.1, 0.05, leafMat, 0.5, 1.07, 0), box(0.68, 0.78, 0.012, wood, 0.5, 1.5, 0.03), box(0.68, 0.78, 0.012, wood, 0.5, 0.62, 0.03));
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.04, 12, 10), brass); knob.position.set(0.88, 1.05, 0.06); leaf.add(knob);
    group.add(leaf);
    group.position.set(w.x, 0, w.z); group.rotation.y = Math.atan2(w.nx, w.nz);
    group.traverse((o) => { o.castShadow = false; o.receiveShadow = false; });
    this.scene.add(group);
    return { group, leaf, glow, glowMat, x: w.x, z: w.z, nx: w.nx, nz: w.nz, unlocked: false, open: 0 };
  }

  private resetStory(keep?: { fragments: number; stage: number }): void {
    if (this.notes.length) { this.placeNotes(); this.buildRoutes(); }   // a new round: the notes are somewhere else
    this.notes.forEach((n) => { if (!keep) n.got = false; n.mesh.visible = !n.got; n.halo.visible = !n.got; });
    if (keep) { this.stats.fragments = keep.fragments; this.stats.stage = keep.stage; this.bonus = keep.fragments * 500; }
    const open = !!keep && keep.fragments >= FRAGMENT_TOTAL;
    if (this.door) { this.door.unlocked = open; this.door.open = 0; this.door.leaf.rotation.y = 0; this.door.glow.visible = open; this.door.glowMat.color.setRGB(1, 0.9, 0.7).multiplyScalar(2.2); }
    this.screamFired.clear(); this.screamClock = 0; this.screamDelay = 1e9;
    this.randScreamT = 0; this.randScreamNext = 30 + this.rng() * 30;
    if (keep && keep.stage >= 2) this.planScream(keep.stage);
    this.wakeT = C.WAKE - 3.5; this.wakeDrop = 0; this.wakeYaw = 0; this.wakeRoll = 0; this.wakeClick = false; this.wakeSfxDone = false; this.exitT = 0; this.doorMsgCd = 0; // a retry only plays the last 3.5 s of the wake-up
  }

  /**
   * The wake-up (9 s): dark; the eyes open, you lie on the carpet looking at the
   * flickering ceiling light, the world swims; you roll, get up and finally the flashlight clicks on in your hand.
   * The black lids, the title and the blur are drawn by the game component.
   */
  private updateWake(dt: number): void {
    const s = this.stats;
    this.wakeT += dt; this.keys.clear();
    if (!this.wakeSfxDone) { this.wakeSfxDone = true; this.wakeSfx(this.wakeT < 1); }
    const t = this.wakeT;
    const e = Math.min(1, Math.max(0, (t - 5.4) / 3.3)), k = e * e * (3 - 2 * e);           // 0 lying on the floor ... 1 standing
    this.wakeDrop = 1.25 * (1 - k);
    this.pitch = 0.95 * (1 - k) + Math.sin(t * 0.7) * 0.05 * (1 - k);                         // staring at the ceiling, head lolling
    this.wakeYaw = Math.sin(t * 0.9) * 0.1 * (1 - k) + Math.sin(t * 2.3) * 0.015;
    this.wakeRoll = Math.sin(t * 1.3) * 0.09 * (1 - k) + (k > 0 && k < 1 ? Math.sin(k * Math.PI) * 0.1 : 0);
    if (t < 8.2) s.flashlight = false;
    else if (!this.wakeClick) { this.wakeClick = true; s.flashlight = true; }
  }

  private thump(at: number, v: number): void {
    if (!this.audio || !this.master) return;
    const ctx = this.audio;
    for (const [off, f, g] of [[0, 56, v], [0.19, 46, v * 0.7]] as const) {
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(f, at + off); o.frequency.exponentialRampToValueAtTime(30, at + off + 0.18);
      const gn = ctx.createGain();
      gn.gain.setValueAtTime(0.0001, at + off); gn.gain.exponentialRampToValueAtTime(g, at + off + 0.02); gn.gain.exponentialRampToValueAtTime(0.0001, at + off + 0.28);
      o.connect(gn).connect(this.master); o.start(at + off); o.stop(at + off + 0.3);
    }
  }

  private noiseBurst(at: number, dur: number, freq: number, q: number, vol: number, type: BiquadFilterType = 'bandpass'): void {
    if (!this.audio || !this.master || !this.noiseBuf) return;
    const ctx = this.audio, src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(vol, at + dur * 0.3); g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(f).connect(g).connect(this.master); src.start(at, Math.random() * 1.2, dur + 0.05);
  }

  private wakeSfx(full: boolean): void {
    if (!this.audio || !this.master || !sfx('wake')) return;
    const ctx = this.audio, t = ctx.currentTime;
    if (full) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 5400;                  // the ringing in your ears
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.028, t + 0.9); g.gain.exponentialRampToValueAtTime(0.0001, t + 7.5);
      o.connect(g).connect(this.master); o.start(t); o.stop(t + 7.6);
      for (let i = 0; i < 7; i++) this.thump(t + 0.7 + i * 1.15, 0.6 * (1 - i * 0.08));              // slow, heavy heartbeat
      for (const at of [3.7, 5.5, 7.0]) this.noiseBurst(t + at, 0.8, 700, 0.8, 0.2);                 // shaky breaths
    }
    this.noiseBurst(t + (full ? 5.5 : 0.2), 1.6, 1100, 0.7, 0.14);                                   // cloth and carpet as you get up
    this.noiseBurst(t + (full ? 6.9 : 1.6), 0.5, 900, 1, 0.1);
  }

  private updateStory(dt: number): void {
    const t = this.elapsed;
    for (const n of this.notes) {
      if (n.got) continue;
      const pulse = Math.sin(t * 1.4 + n.phase);
      (n.mesh.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.55 + 0.12 * pulse;
      n.halo.material.opacity = 0.42 + 0.14 * pulse;
      if (Math.hypot(this.pos.x - n.x, this.pos.z - n.z) < 1.8 && this.canReach(n)) this.collectNote(n);
    }
    this.updateSense(dt);
    this.updateScreams(dt);
    this.updateRandomScreams(dt);
    const d = this.door;
    if (!d) return;
    this.doorMsgCd -= dt;
    const dx = d.x - this.pos.x, dz = d.z - this.pos.z, dist = Math.hypot(dx, dz) || 0.001;
    if (d.unlocked) {
      d.glowMat.color.setRGB(1, 0.9, 0.7).multiplyScalar(2.2 + 0.4 * Math.sin(t * 2.2));
      const facing = (-Math.sin(this.yaw) * dx - Math.cos(this.yaw) * dz) / dist > 0.35;
      if (dist < 2.4 && facing) this.startExit();
    } else if (dist < 1.9 && this.doorMsgCd <= 0) {
      this.doorMsgCd = 7; this.cb.onExit?.('locked');
    }
  }

  /**
   * The guide. A route is worked out on the walking grid from every note and from the exit, so the arrow on the HUD follows the real way
   * through the maze (in 45 degree steps) to the nearest unfound memory by walking distance, and to the exit once all four are found.
   * A straight line would point into walls for minutes. It says "FAR / NEAR / CLOSE" and roughly how many metres of corridor are left.
   */
  private routes: Int16Array[] = [];     // for each note, then the exit: steps (0.5 m) needed to reach it from every cell, -1 = not reachable
  private routeT = 0; private routeYaw = 0; private routeMeters = -1; private routeKind = 0;

  private routeField(x: number, z: number): Int16Array {
    const nav = this.nav!;
    nav.flood(nav.nearestFree(x, z));
    const out = new Int16Array(nav.n * nav.n);
    for (let i = 0; i < out.length; i++) out[i] = Math.min(32767, nav.distAt(i));
    return out;
  }

  private buildRoutes(): void {
    if (!this.nav) return;
    this.routes = this.notes.map((n) => this.routeField(n.x + Math.sin(n.mesh.rotation.y), n.z + Math.cos(n.mesh.rotation.y)));   // from the spot in front of the wall
    if (this.door) this.routes.push(this.doorRoute ??= this.routeField(this.door.x + this.door.nx * 1.2, this.door.z + this.door.nz * 1.2));   // the door never moves: worked out once
    this.routeT = 0;
  }

  private updateSense(dt: number): void {
    const s = this.stats, nav = this.nav;
    if (!nav || !this.routes.length) { s.sense = -1; s.senseKind = 0; return; }
    this.routeT -= dt;
    if (this.routeT <= 0) {
      this.routeT = 0.25;
      const here = nav.nearestFree(this.pos.x, this.pos.z, 4);
      let best = -1, bd = 1e9;
      for (let k = 0; k < this.routes.length; k++) {
        const isExit = k === this.notes.length;
        if (isExit ? !this.door?.unlocked : this.notes[k].got) continue;
        const d = here >= 0 ? this.routes[k][here] : -1;
        if (d >= 0 && d < bd) { bd = d; best = k; }
      }
      if (best < 0) { this.routeKind = 0; this.routeMeters = -1; }
      else {
        const f = this.routes[best], n = nav.n;
        const DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1];
        let cur = here;
        for (let step = 0; step < 14 && f[cur] > 0; step++) {          // walk downhill along the route for about 7 m
          const r = (cur / n) | 0, c = cur - r * n;
          let nb = cur, bv = f[cur];
          for (let k = 0; k < 8; k++) {
            const nr = r + DZ[k], nc = c + DX[k];
            if (nr < 0 || nc < 0 || nr >= n || nc >= n) continue;
            const v = f[nr * n + nc];
            if (v >= 0 && v < bv) { bv = v; nb = nr * n + nc; }
          }
          if (nb === cur) break;
          cur = nb;
        }
        const dx = nav.centerX(cur) - this.pos.x, dz = nav.centerZ(cur) - this.pos.z;
        if (Math.hypot(dx, dz) > 0.6) this.routeYaw = Math.atan2(-dx, -dz);
        this.routeMeters = bd * nav.cell; this.routeKind = best === this.notes.length ? 2 : 1;
      }
    }
    s.senseKind = this.routeKind; s.sense = this.routeMeters;
    const wrapA = (a: number) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
    s.senseRel = wrapA(this.routeYaw - this.yaw);
  }



  /**
   * The far screams: one per story stage from stage 2 on, each different, never random noise:
   *  stage 2  very far away, muffled, and it is cut off in the middle (something silenced it)
   *  stage 3  closer, longer, ending in an echo that dies away
   *  stage 4  from the exit door itself: whoever you used to be did not get through
   * They wait for quiet: no voice speaking, no creature close, not during the wake-up or the finale.
   */
  private screamFired = new Set<number>();
  private screamClock = 0;
  private screamDelay = 1e9;

  private planScream(stage: number): void {
    if (stage < 2 || this.screamFired.has(stage)) return;
    this.screamClock = 0;
    this.screamDelay = stage === 2 ? 45 + this.rng() * 30 : stage === 3 ? 30 + this.rng() * 25 : 22 + this.rng() * 14;
  }

  private updateScreams(dt: number): void {
    const stage = this.stats.stage;
    if (stage < 2 || this.screamFired.has(stage) || this.ending !== 'none' || !this.screams.far) return;
    this.screamClock += dt;
    if (this.screamClock < this.screamDelay) return;
    if (this.danger > 0.12 || this.cb.canScream?.() === false) return;      // wait for a quiet moment
    this.screamFired.add(stage);
    this.farScream(Math.min(3, stage - 1) as 1 | 2 | 3);
  }

  /** Random screams all through the game: far away in the building, from a random place, every 35-90 s, only in a quiet moment
   *  (never while a creature is close, during the wake-up or the finale). Each one is different: which scream, how far, how muffled. */
  private randScreamT = 0;
  private randScreamNext = 45;

  private updateRandomScreams(dt: number): void {
    if (this.ending !== 'none' || this.wakeT < C.WAKE) return;
    this.randScreamT += dt;
    if (this.randScreamT < this.randScreamNext) return;
    if (this.danger > 0.12 || this.cb.canScream?.() === false) return;      // wait for a quiet moment
    this.randScreamT = 0; this.randScreamNext = 35 + this.rng() * 55;
    this.randomScream();
  }

  private randomScream(): void {
    const pool = [this.screams.a, this.screams.b, this.screams.far].filter((b): b is AudioBuffer => !!b);
    if (!pool.length || !this.audio || !this.master || !sfx('far-scream')) return;
    const spot = this.farSpot(22, 55); if (!spot) return;
    const ctx = this.audio, buf = pool[Math.floor(this.rng() * pool.length)];
    const panner = new PannerNode(ctx, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 3, maxDistance: 90, rolloffFactor: 1.1, positionX: spot.x, positionY: 1.4, positionZ: spot.z });
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900 + this.rng() * 1700;   // walls muffle it, more or less
    const g = ctx.createGain(); g.gain.value = 3 + this.rng() * 2;                                          // far away: it needs the boost to be heard
    const src = ctx.createBufferSource(); src.buffer = buf;
    src.playbackRate.value = 0.9 + this.rng() * 0.2;
    src.connect(lp); lp.connect(g); g.connect(panner); panner.connect(this.master); src.start();
    this.trackScream(src);
  }

  /** a free spot on the map between min and max metres from the player, found among the lights (they are all in corridors and rooms) */
  private farSpot(min: number, max: number): { x: number; z: number } | undefined {
    for (let k = 0; k < 300; k++) {
      const f = this.fixtures[Math.floor(this.rng() * this.fixtures.length)];
      const d = Math.hypot(f.x - this.pos.x, f.z - this.pos.z);
      if (d >= min && d <= max && (!this.nav || this.nav.isFree(this.nav.cellOf(f.x, f.z)))) return { x: f.x, z: f.z };
    }
    const a = this.rng() * Math.PI * 2;
    return { x: this.pos.x + Math.cos(a) * min, z: this.pos.z + Math.sin(a) * min };
  }

  private farScream(level: 1 | 2 | 3): void {
    const buf = this.screams.far;
    if (!buf || !this.audio || !this.master || !sfx('far-scream')) return;
    const ctx = this.audio, t = ctx.currentTime;
    const spot = level === 3 && this.door ? { x: this.door.x + this.door.nx * 2.5, z: this.door.z + this.door.nz * 2.5 } : this.farSpot(...(level === 1 ? [55, 75] : [38, 62]) as [number, number]);
    if (!spot) return;
    const cfg = [
      { lp: 800,  gain: 3.4, from: 0.25, len: 4.3, cut: true },    // muffled, far, cut off
      { lp: 1500, gain: 1.9, from: 0.25, len: 7.6, cut: false },   // closer, drawn out
      { lp: 2600, gain: 2.1, from: 1.2,  len: 8.2, cut: false },   // from the door
    ][level - 1];
    const src = ctx.createBufferSource(); src.buffer = buf;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cfg.lp; lp.Q.value = 0.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(cfg.gain, t + 0.35);
    if (cfg.cut) g.gain.setTargetAtTime(0, t + cfg.len, 0.012);                 // silenced mid-scream
    else g.gain.setTargetAtTime(0, t + cfg.len - 1.2, 0.45);                    // fades into the distance
    const panner = new PannerNode(ctx, { panningModel: 'HRTF', distanceModel: 'linear', refDistance: 6, maxDistance: 115, rolloffFactor: 1, positionX: spot.x, positionY: 1.4, positionZ: spot.z });
    // a big empty building: a dark echo that outlives the scream
    const echo = ctx.createDelay(1); echo.delayTime.value = 0.34;
    const fb = ctx.createGain(); fb.gain.value = 0.42;
    const elp = ctx.createBiquadFilter(); elp.type = 'lowpass'; elp.frequency.value = 650;
    const wet = ctx.createGain(); wet.gain.value = 0.6;
    src.connect(lp); lp.connect(g); g.connect(panner);
    g.connect(echo); echo.connect(elp); elp.connect(fb); fb.connect(echo); elp.connect(wet); wet.connect(panner);
    panner.connect(this.master);
    src.start(t, cfg.from, cfg.len + 0.3);
    this.trackScream(src);
    setTimeout(() => { try { panner.disconnect(); echo.disconnect(); } catch { /* gone */ } }, (cfg.len + 6) * 1000);
  }

  /** a note can only be picked up from the side of the wall it hangs on (never through the wall from the next corridor) */
  private canReach(n: Note): boolean {
    const target = this.collider; if (!target) return true;
    const dx = n.x - this.pos.x, dz = n.z - this.pos.z, len = Math.hypot(dx, dz);
    if (len < 0.3) return true;
    this.raycaster.near = 0; this.raycaster.far = len - 0.1;
    this.raycaster.set(new THREE.Vector3(this.pos.x, 1.3, this.pos.z), new THREE.Vector3(dx / len, 0, dz / len));
    return this.raycaster.intersectObject(target, false).length === 0;
  }

  private collectNote(n: Note): void {
    n.got = true; n.mesh.visible = false; n.halo.visible = false;
    const s = this.stats;
    s.fragments++; this.bonus = s.fragments * 500;
    this.cb.onFragment?.(s.fragments - 1, FRAGMENT_TOTAL);
    const stage = stageOf(s.fragments);
    if (stage !== s.stage) { s.stage = stage; this.cb.onStage?.(stage); this.planScream(stage); }
    if (s.fragments >= FRAGMENT_TOTAL && this.door) { this.door.unlocked = true; this.door.glow.visible = true; }
  }

  /** the final scene: you walk up to the door, the radio speaks, the door opens, black. */
  private startExit(): void {
    if (this.ending !== 'none') return;
    this.ending = 'exiting'; this.exitT = 0; this.keys.clear();
    this.director?.silence(); this.director?.reset();
    this.danger = 0; this.stats.danger = 0;
    this.cb.onExit?.('sequence');
  }

  private updateExit(dt: number): void {
    const d = this.door!;
    this.exitT += dt;
    const t = this.exitT, k = Math.min(1, dt * 2.2);
    const sx = d.x + d.nx * 1.15, sz = d.z + d.nz * 1.15;
    this.pos.x += (sx - this.pos.x) * Math.min(1, dt * 1.1); this.pos.z += (sz - this.pos.z) * Math.min(1, dt * 1.1);
    const wrapA = (a: number) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
    this.yaw += wrapA(Math.atan2(d.nx, d.nz) - this.yaw) * k; this.pitch += (0.02 - this.pitch) * k;
    this.camera.position.set(this.pos.x, C.EYE, this.pos.z);
    this.stats.danger = 0; this.danger = 0;
    if (t > 8.2) {                                            // the door swings open and the light behind it grows
      d.open = Math.min(1, (t - 8.2) / 1.6);
      d.leaf.rotation.y = -1.75 * (d.open * d.open * (3 - 2 * d.open));
      d.glowMat.color.setRGB(1, 0.95, 0.85).multiplyScalar(2.2 + 9 * d.open);
    }
    if (t > 9.9 && this.exitT - dt <= 9.9) this.cb.onExit?.('black');
    if (t > 12.6) this.finish('win');
  }

  /* ───────────────────────────── events ───────────────────────────── */
  private onKeyDown = (e: KeyboardEvent) => {
    this.keys.add(e.code);
    if (e.code === 'KeyF' && this.locked && this.wakeT >= 8.2) this.stats.flashlight = !this.stats.flashlight;
  };
  private onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.code);
  private onMouse = (e: MouseEvent) => {
    if (!this.locked || this.wakeT < C.WAKE) return;
    const k = 0.0022 * this.settings.sensitivity;
    this.yaw -= e.movementX * k;
    this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - e.movementY * k));
  };
  private onLock = () => {
    this.locked = document.pointerLockElement === this.canvas;
    if (!this.locked) this.keys.clear();
    this.cb.onLockChange(this.locked);
  };
  private onResize = () => {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false); this.composer.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  };
  private bindEvents(): void {
    window.addEventListener('keydown', this.onKeyDown); window.addEventListener('keyup', this.onKeyUp);
    document.addEventListener('mousemove', this.onMouse); document.addEventListener('pointerlockchange', this.onLock);
    window.addEventListener('resize', this.onResize);
  }
  private unbindEvents(): void {
    window.removeEventListener('keydown', this.onKeyDown); window.removeEventListener('keyup', this.onKeyUp);
    document.removeEventListener('mousemove', this.onMouse); document.removeEventListener('pointerlockchange', this.onLock);
    window.removeEventListener('resize', this.onResize);
  }

  /* ───────────────────────────── main loop ───────────────────────────── */
  private frame = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.elapsed += dt;
    if (this.ending === 'dying') this.updateDying(dt);
    else if (this.ending === 'exiting') this.updateExit(dt);
    else if (this.locked && this.ending === 'none') this.update(dt);
    else if (this.attractOn && this.menuCam) this.drift();
    this.updateFixtures(dt);
    this.camera.rotation.set(this.pitch, this.yaw + this.wakeYaw, this.wakeRoll, 'YXZ');
    this.updateFlashlight(dt);
    this.grain.uniforms['time'].value = this.elapsed;
    this.grain.uniforms['insanity'].value = Math.max(Math.pow(1 - this.stats.sanity / 100, 1.5), (this.stats.stage - 1) * 0.07); // the deeper into the story, the more the image decays
    this.grain.uniforms['danger'].value = this.danger;
    this.composer.render();
  };

  // ───────────────────────────── run: monsters, death, win ─────────────────────────────
  private async loadGameAssets(a: GameAssets): Promise<void> {
    this.hunterNames = a.hunters ?? []; this.watcherName = a.watcher ?? ''; this.screamUrls = a.screams;
    if (a.characters) this.chars = await loadCharacters(a.characters);
  }

  /** decoded after the first click (audio context exists by then) */
  private async loadScreams(): Promise<void> {
    if (!this.screamUrls || !this.audio) return;
    const ctx = this.audio;
    const get = async (url: string) => { try { return await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer()); } catch { return undefined; } };
    const [death, a, b, far] = await Promise.all([get(this.screamUrls.death), get(this.screamUrls.a), get(this.screamUrls.b), this.screamUrls.far ? get(this.screamUrls.far) : Promise.resolve(undefined)]);
    this.screams = { death, a, b, far };
  }

  private availableNames(): string[] { return this.hunterNames.filter((n) => this.chars[n]); }

  private makeHunter(n: number) {
    const avail = this.availableNames();
    return avail.length ? instantiate(this.chars[avail[n % avail.length]], 'hunter') : buildCrawler();
  }

  private makeWatcher() {
    const c = this.chars[this.watcherName] ?? this.chars[this.availableNames()[0]];
    return c ? instantiate(c, 'watcher') : buildWatcher();
  }

  /** a real scream coming from where the monster is */
  private screamAt(x: number, z: number): void {
    const buf = this.rng() < 0.5 ? this.screams.a : this.screams.b;
    if (!buf || !this.audio || !this.master || !sfx('monster-scream')) return;
    const ctx = this.audio;
    const panner = new PannerNode(ctx, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 3, maxDistance: 80, rolloffFactor: 1.2, positionX: x, positionY: 1.2, positionZ: z });
    const g = ctx.createGain(); g.gain.value = 0.85;
    const src = ctx.createBufferSource(); src.buffer = buf;
    src.connect(g); g.connect(panner); panner.connect(this.master); src.start();
    this.trackScream(src);
  }

  private trackScream(src: AudioBufferSourceNode): void {
    this.liveScreams.add(src);
    src.onended = () => this.liveScreams.delete(src);
  }

  private stopScreams(): void {
    for (const s of this.liveScreams) { try { s.stop(); } catch { /* already finished */ } }
    this.liveScreams.clear();
  }

  private ensureDirector(): MonsterDirector | undefined {
    if (this.director) return this.director;
    if (!this.nav || !this.audio || !this.master || !this.noiseBuf) return undefined;
    void this.loadScreams();
    const nav = this.nav;
    const a = new THREE.Vector3(), d = new THREE.Vector3();
    this.director = new MonsterDirector({
      scene: this.scene, nav,
      fixtures: this.fixtures, live: this.live,
      fixtureOn: (i) => this.fixtures[i].on,
      rng: this.rng,
      hunter: (kind) => this.makeHunter(kind),
      onSight: (kind) => this.cb.onCreature?.(kind),
      watcher: () => this.makeWatcher(),
      screamAt: (x, z) => this.screamAt(x, z),
      stepAt: (x, z, heavy) => this.stepAt(x, z, heavy),
      audio: { ctx: this.audio, master: this.master, noise: this.noiseBuf },
      los: (ax, ay, az, bx, by, bz) => {
        a.set(ax, ay, az); d.set(bx - ax, by - ay, bz - az);
        const len = d.length(); if (len < 0.01) return true;
        this.raycaster.near = 0; this.raycaster.far = len; this.raycaster.set(a, d.divideScalar(len));
        const target = this.collider ?? this.world;
        return this.raycaster.intersectObject(target, !this.collider).length === 0;
      },
    });
    return this.director;
  }

  private computeScore(win: boolean): number {
    return Math.floor(this.stats.seconds * 10 + this.stats.distance * 0.5 + this.lightTime * 5 + this.bonus + (win ? 2000 : 0));
  }

  /** a monster caught you: it rushes the camera, the view shakes, then the run ends. */
  private die(m: Entity): void {
    this.ending = 'dying'; this.dyingT = 0; this.dyingMonster = m; this.screamed = false;
    this.keys.clear();
    this.director?.silence();
    m.creature.attack?.();
    this.cb.onDying?.();
  }

  private updateDying(dt: number): void {
    this.dyingT += dt;
    const m = this.dyingMonster!;
    const dx = this.pos.x - m.x, dz = this.pos.z - m.z, d = Math.hypot(dx, dz) || 0.001;
    if (d > 0.55) { const st = Math.min(d - 0.55, 6 * dt); m.x += (dx / d) * st; m.z += (dz / d) * st; }
    m.creature.root.position.set(m.x, 0, m.z);
    m.creature.root.rotation.y = Math.atan2(dx, dz);
    m.creature.update(performance.now() / 1000, 3, 1);

    const yawT = Math.atan2(-(m.x - this.pos.x), -(m.z - this.pos.z));
    const pitchT = Math.atan2(1.3 - C.EYE, Math.max(0.35, d));
    const wrapA = (a: number) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
    const k = Math.min(1, dt * 9);
    this.yaw += wrapA(yawT - this.yaw) * k;
    this.pitch += (pitchT - this.pitch) * k;

    const shake = Math.min(1, this.dyingT / 1.1) * 0.05;
    this.camera.position.set(
      this.pos.x + (Math.random() - 0.5) * shake, C.EYE - 0.25 * Math.min(1, this.dyingT) + (Math.random() - 0.5) * shake, this.pos.z + (Math.random() - 0.5) * shake);
    this.stats.sanity = Math.max(0, this.stats.sanity - dt * 140);
    this.danger = 1;
    if (this.dyingT > 0.3 && !this.screamed) { this.screamed = true; this.scream(); }
    if (this.dyingT > 1.9) this.finish('dead');
  }

  private finish(outcome: 'dead' | 'win'): void {
    if (this.ending === 'dead' || this.ending === 'won') return;
    this.ending = outcome === 'dead' ? 'dead' : 'won';
    this.director?.silence();
    this.stats.score = this.computeScore(outcome === 'win');
    this.cb.onStats({ ...this.stats });
    this.cb.onRunEnd?.({ outcome, seconds: this.stats.seconds, score: this.stats.score, distance: this.stats.distance });
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  /** start a fresh run (after "Retry"). */
  /** `keepMemories`: after a death you start again, but the memories you already found stay found ("the Backrooms remember") */
  reset(keepMemories = false): void {
    const keep = keepMemories ? { fragments: this.stats.fragments, stage: this.stats.stage } : undefined;
    this.director?.reset();
    try { this.screamSrc?.stop(); } catch { /* already finished */ }
    this.screamSrc = undefined;
    this.stopScreams();
    this.ending = 'none'; this.dyingT = 0; this.dyingMonster = undefined; this.screamed = false;
    this.lightTime = 0; this.danger = 0; this.hbT = 0;
    this.stats = { ...DEFAULT_STATS };
    this.exhausted = false; this.bonus = 0; this.running = false; this.breathT = 0;
    this.resetStory(keep);
    this.pos.set(this.spawn.x, 0, this.spawn.z);
    this.yaw = 0; this.pitch = 0; this.keys.clear();
    this.camera.position.set(this.spawn.x, C.EYE, this.spawn.z);
    this.cb.onStats({ ...this.stats });
  }

  private heartbeat(dt: number): void {
    if (this.danger < 0.18 || !this.audio || !this.master) return;
    this.hbT -= dt;
    if (this.hbT > 0) return;
    if (!sfx('heartbeat')) return;
    this.hbT = 1.25 - 0.75 * this.danger;
    const ctx = this.audio, t = ctx.currentTime, v = 0.25 + 0.55 * this.danger;
    for (const [off, f, g] of [[0, 56, v], [0.17, 48, v * 0.7]] as const) {
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(f, t + off); o.frequency.exponentialRampToValueAtTime(30, t + off + 0.16);
      const gn = ctx.createGain();
      gn.gain.setValueAtTime(0.0001, t + off); gn.gain.exponentialRampToValueAtTime(g, t + off + 0.015); gn.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.22);
      o.connect(gn); gn.connect(this.master); o.start(t + off); o.stop(t + off + 0.25);
    }
  }

  /** the scream when she gets you: a falling shriek plus a burst of noise. */
  private scream(): void {
    if (!this.audio || !this.master || !this.noiseBuf || !sfx('death-scream')) return;
    if (this.screams.death) {                       // the real scream (falls back to the synthetic one below)
      const g = this.audio.createGain(); g.gain.value = 1;
      const s = this.audio.createBufferSource(); s.buffer = this.screams.death;
      s.connect(g); g.connect(this.master); s.start();
      this.screamSrc = s;
      return;
    }
    const ctx = this.audio, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(900, t); o.frequency.exponentialRampToValueAtTime(220, t + 1.2);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 1.2;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.7, t + 0.04); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.5);
    o.connect(bp); bp.connect(g); g.connect(this.master); o.start(t); o.stop(t + 1.6);
    const n = ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.9, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
    n.connect(ng); ng.connect(this.master); n.start(t, 0, 0.8);
  }

  /** wet, heavy footsteps of a monster, heard from where it is */
  private stepAt(x: number, z: number, heavy: boolean): void {
    if (!this.audio || !this.master || !sfx('monster-step')) return;
    const ctx = this.audio, t = ctx.currentTime;
    const panner = new PannerNode(ctx, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 2, maxDistance: 60, rolloffFactor: 1.6, positionX: x, positionY: 0.1, positionZ: z });
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(heavy ? 70 : 85, t); o.frequency.exponentialRampToValueAtTime(34, t + 0.14);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(heavy ? 1.0 : 0.7, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    o.connect(g); g.connect(panner); panner.connect(this.master); o.start(t); o.stop(t + 0.2);
  }

  // ───────────────────────────── flashlight lag ─────────────────────────────
  private updateFlashlight(dt: number): void {
    // the beam trails the view slightly, like a torch held in a hand
    this.lightQ.slerp(this.camera.quaternion, 1 - Math.exp(-dt * 13));
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.lightQ);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.lightQ);
    this.spot.position.copy(this.camera.position).addScaledVector(right, 0.18); this.spot.position.y -= 0.12;
    this.spot.target.position.copy(this.spot.position).addScaledVector(fwd, 3);
    this.spot.target.updateMatrixWorld();
    // standing right in front of a wall the torch would burn a white hole into it: ease the beam off the closer the surface is
    if (this.collider && (this.beamT = (this.beamT + 1) % 3) === 0) {
      this.raycaster.set(this.camera.position, fwd); this.raycaster.near = 0; this.raycaster.far = 7;
      const hit = this.raycaster.intersectObject(this.collider, false)[0];
      this.beamTarget = hit ? Math.min(1, 0.4 + 0.6 * (hit.distance / 6)) : 1;
    }
    this.beamScale += (this.beamTarget - this.beamScale) * Math.min(1, dt * 6);
  }

  private beamT = 0; private beamTarget = 1; private beamScale = 1;

  private drift(): void {
    const m = this.menuCam!, t = this.elapsed;
    const dx = -Math.sin(m.yaw), dz = -Math.cos(m.yaw);
    const travel = (0.5 - 0.5 * Math.cos(t * 0.045)) * Math.min(14, m.run * 0.4); // slow dolly forward and back
    this.camera.position.set(m.x + dx * travel, C.EYE + Math.sin(t * 0.7) * 0.012, m.z + dz * travel);
    this.yaw = m.yaw + Math.sin(t * 0.11) * 0.09;
    this.pitch = Math.sin(t * 0.09) * 0.02 - 0.02;
    this.pos.set(this.camera.position.x, 0, this.camera.position.z); // keep the light pool following the camera
  }

  private update(dt: number): void {
    const s = this.stats;
    s.seconds += dt;
    if (this.wakeT < C.WAKE) this.updateWake(dt); else { this.wakeDrop = 0; this.wakeYaw = 0; this.wakeRoll = 0; }
    this.move(dt);

    // flashlight + battery
    const lit = s.flashlight && s.battery > 0;
    s.battery = Math.max(0, Math.min(100,
      s.battery + (s.flashlight ? -C.BATTERY_DRAIN * this.difficulty : C.BATTERY_REGEN) * dt));
    let power = lit ? 1 : 0;
    if (lit && s.battery < 15) power *= Math.random() < 0.12 + (15 - s.battery) * 0.02 ? 0.1 : 0.85;
    this.spot.intensity += (C.SPOT_INTENSITY * power * this.beamScale - this.spot.intensity) * Math.min(1, dt * 25);

    // sanity: drains in the dark, recovers under light
    const safe = s.inLight || lit;
    s.sanity = Math.max(0, Math.min(100, s.sanity + (safe ? 1.6 : -0.55 * this.difficulty) * dt));

    // stamina: sprinting drains it, resting restores it; at zero you are exhausted until 25%
    s.stamina = Math.max(0, Math.min(100, s.stamina + (this.running ? -C.SPRINT_DRAIN : (s.moving ? C.STAMINA_REGEN * 0.6 : C.STAMINA_REGEN)) * dt));
    if (s.stamina <= 0) this.exhausted = true; else if (this.exhausted && s.stamina >= C.STAMINA_REST) this.exhausted = false;


    // monsters
    const out = this.ensureDirector()?.update(dt, {
      px: this.pos.x, pz: this.pos.z, yaw: this.yaw, flashlightOn: lit, difficulty: this.difficulty,
      runSeconds: s.seconds, sanity: s.sanity, stage: s.stage,
    });
    if (out) {
      if (out.drain) s.sanity = Math.max(0, s.sanity - out.drain * dt);
      this.danger += (out.danger - this.danger) * Math.min(1, dt * 3);
      if (out.caught) { this.die(out.caught); return; }
    }

    this.heartbeat(dt);

    // score + win
    if (s.inLight) this.lightTime += dt;
    s.danger = this.danger;
    s.score = this.computeScore(false);
    this.updateStory(dt);

    this.statsT += dt;
    if (this.statsT > 0.2) { this.statsT = 0; this.cb.onStats({ ...s }); }
  }

  private move(dt: number): void {
    const k = this.keys;
    const fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const str = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    this.stats.moving = !!(fwd || str);
    if (!this.stats.moving) this.running = false;
    if (this.stats.moving) {
      const wantRun = k.has('ShiftLeft') || k.has('ShiftRight');
      this.running = wantRun && !this.exhausted && this.stats.stamina > 0;
      const sp = this.running ? C.RUN : C.WALK;
      let vx = -Math.sin(this.yaw) * fwd + Math.cos(this.yaw) * str;
      let vz = -Math.cos(this.yaw) * fwd - Math.sin(this.yaw) * str;
      const len = Math.hypot(vx, vz) || 1; vx /= len; vz /= len;
      const ox = this.pos.x, oz = this.pos.z;
      this.pos.x += vx * sp * dt; this.pos.z += vz * sp * dt;
      this.collide();
      this.stats.distance += Math.hypot(this.pos.x - ox, this.pos.z - oz);
      this.bobPhase += dt * sp * 2.6;
      const sn = Math.sin(this.bobPhase);
      this.lastStepSin = sn;
    }
    this.camera.position.set(this.pos.x, C.EYE - this.wakeDrop + (this.stats.moving ? Math.sin(this.bobPhase) * 0.035 : 0), this.pos.z);
  }

  /** 8 horizontal rays against the maze mesh: slide along walls, never cross them. */
  private collide(): void {
    const o = new THREE.Vector3(), d = new THREE.Vector3();
    this.raycaster.near = 0; this.raycaster.far = C.RADIUS;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        d.set(Math.cos(a), 0, Math.sin(a));
        o.set(this.pos.x, 1.0, this.pos.z);
        this.raycaster.set(o, d);
        const hit = (this.collider ? this.raycaster.intersectObject(this.collider, false) : this.raycaster.intersectObject(this.world, true))[0];
        if (hit) {
          const push = C.RADIUS - hit.distance;
          this.pos.x -= d.x * push; this.pos.z -= d.z * push;
        }
      }
    }
  }

  private updateFixtures(dt: number): void {
    const t = this.elapsed;
    // flicker state machine
    let dirty = false;
    for (const i of this.flickering) {
      const f = this.fixtures[i];
      if (t < f.until) continue;
      f.on = !f.on;
      f.until = t + (f.on ? 0.25 + this.rng() * (this.rng() < 0.3 ? 4 : 1.2) : 0.03 + this.rng() * 0.18);
      this.fixMesh.setColorAt(i, f.on ? COL_ON : COL_OFF);
      dirty = true;
    }
    if (dirty && this.fixMesh.instanceColor) this.fixMesh.instanceColor.needsUpdate = true;

    // choose nearest working fixtures every 0.25 s
    this.reassignT -= dt;
    if (this.reassignT <= 0) { this.reassignT = 0.25; this.reassign(); }

    for (let s = 0; s < C.POOL; s++) {
      const idx = this.slotFix[s];
      const l = this.pool[s];
      if (idx < 0) { l.intensity = 0; continue; }
      const target = this.fixtures[idx].on ? 1 : 0;
      this.fixCur[idx] += (target - this.fixCur[idx]) * Math.min(1, dt * 12);
      l.intensity = this.fixCur[idx] * C.POINT_INTENSITY;
    }
  }

  private reassign(): void {
    const px = this.pos.x, pz = this.pos.z, R2 = (C.POINT_DISTANCE + 4) ** 2;
    const cand: { i: number; d: number }[] = [];
    for (const i of this.live) {
      const f = this.fixtures[i];
      const d = (f.x - px) ** 2 + (f.z - pz) ** 2;
      if (d < R2) cand.push({ i, d });
    }
    cand.sort((a, b) => a.d - b.d);
    const top = cand.slice(0, C.POOL);
    const keep = new Set(top.map((c) => c.i));
    for (const idx of this.slotFix) if (idx >= 0 && !keep.has(idx)) this.fixCur[idx] = 0;
    this.stats.inLight = top.length > 0 && top[0].d < 7 * 7 && this.fixtures[top[0].i].on;
    for (let s = 0; s < C.POOL; s++) {
      const c = top[s];
      this.slotFix[s] = c ? c.i : -1;
      if (c) this.pool[s].position.set(this.fixtures[c.i].x, C.FIXTURE_Y - 0.55, this.fixtures[c.i].z); // a little below the ceiling: right against it the ceiling burned into a white blob
    }
  }

  /* ───────────────────────────── audio (free, procedural) ───────────────────────────── */
  private initAudio(): void {
    if (this.audio) return;
    const ctx = new AudioContext();
    this.audio = ctx;
    this.master = ctx.createGain(); this.master.connect(ctx.destination);
    this.applySettings();
    // (no mains hum and no other ambient loop: the only sounds in the game are footsteps, voices, the radio and the creatures' screams)
    this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const ch = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
  }

}

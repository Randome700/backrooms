import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { Creature } from './monsters';

/** How to fit one downloaded model into the game. */
export interface CharacterSpec {
  url: string;
  height: number;     // metres: the model is scaled so it is exactly this tall
  rotY?: number;      // radians: set Math.PI if the model walks backwards
  lift?: number;      // metres above the floor (floating ghost)
  glow?: number;      // 0..1 self-illumination so it stays visible in the dark (default 0.25)
  clipSpeed?: number; // m/s the run animation was made for (feet stop sliding when the monster moves at about this speed)
  anchor?: 'center' | 'origin'; // 'center' (default) re-centres the model on its bounding box; 'origin' keeps the model's own origin (use it when the pose changes the box, e.g. raised spider legs)
  clips?: { idle?: string; walk?: string; run?: string; attack?: string; intro?: string }; // exact clip names, when the file's names are not self-explanatory (intro = played once when it appears)
  motion?: 'float' | 'spider'; // extra procedural movement: 'float' = a static model glides and sways; 'spider' = leg gait + writhing legs for a rig that has no walk cycle
}
export interface LoadedCharacter { scene: THREE.Object3D; clips: THREE.AnimationClip[]; spec: CharacterSpec }

/** Loads every model that exists; missing / broken files are skipped (the game then uses the built-in creatures). */
export async function loadCharacters(specs: Record<string, CharacterSpec>, onWarn: (m: string, e?: unknown) => void = console.warn): Promise<Record<string, LoadedCharacter>> {
  const loader = new GLTFLoader();
  const out: Record<string, LoadedCharacter> = {};
  await Promise.all(Object.entries(specs).map(async ([name, spec]) => {
    try {
      const gltf = await loader.loadAsync(spec.url);
      prepare(gltf.scene, spec);
      out[name] = { scene: gltf.scene, clips: gltf.animations, spec };
    } catch (e) {
      onWarn(`[characters] "${name}" not loaded (${spec.url}) - using the built-in creature instead`, e);
    }
  }));
  return out;
}

/** shared, one-time material/mesh setup */
function prepare(root: THREE.Object3D, spec: CharacterSpec): void {
  const glow = spec.glow ?? 0.25;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = true; m.receiveShadow = false;
    m.frustumCulled = false; // skinned meshes: the bind-pose bounds are unreliable, never let them pop out of view
    for (const mat of (Array.isArray(m.material) ? m.material : [m.material]) as THREE.MeshStandardMaterial[]) {
      if (!mat.isMeshStandardMaterial) continue;
      mat.envMapIntensity = 0;
      mat.metalness = Math.min(mat.metalness, 0.15); // the game has no environment map: a fully metallic surface would render pitch black
      if (mat.emissiveIntensity > 1.5) { mat.needsUpdate = true; continue; } // already a deliberate glow (eyes): leave it alone
      mat.emissive.setScalar(glow);
      if (mat.map) mat.emissiveMap = mat.map;      // glow in the model's own colours, not flat white
      mat.needsUpdate = true;
    }
  });
}

/** One independent copy of a loaded character, as a Creature the monster director can drive. */
export function instantiate(c: LoadedCharacter, role: 'hunter' | 'watcher'): Creature {
  const obj = cloneSkinned(c.scene);
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj, true);
  const size = box.getSize(new THREE.Vector3());
  const k = size.y > 1e-6 ? c.spec.height / size.y : 1;

  const root = new THREE.Group();
  const turn = new THREE.Group(); turn.rotation.order = 'ZXY'; turn.rotation.y = c.spec.rotY ?? 0; // yaw innermost: lean (x) and sway (z) stay relative to the walking direction, whichever way the model faces
  const fit = new THREE.Group();
  fit.scale.setScalar(k);
  const origin = c.spec.anchor === 'origin';
  fit.position.set(origin ? 0 : -((box.min.x + box.max.x) / 2) * k, -box.min.y * k + (c.spec.lift ?? 0), origin ? 0 : -((box.min.z + box.max.z) / 2) * k);
  fit.add(obj); turn.add(fit); root.add(turn);

  // animation state machine: idle / walk / run / attack, found by clip name; crossfades between them
  const cl = c.spec.clips ?? {};
  const spider = c.spec.motion === 'spider';
  const pool = spider ? [] : c.clips;                       // the spider file has no walk cycle: its only clip is the leg unfurl (intro)
  const byName = (n?: string) => (n ? c.clips.find((a) => a.name === n) : undefined);
  const find = (re: RegExp) => pool.find((a) => re.test(a.name));
  const idle = byName(cl.idle) ?? find(/idle|stand|breath|wait|float/i);
  const walk = byName(cl.walk) ?? find(/walk|crawl|move|stagger|limp/i);
  const run = byName(cl.run) ?? find(/run|sprint|chase|jog|charge/i);
  const atk = byName(cl.attack) ?? find(/attack|bite|scream|jump|kill|grab|lunge|swipe|hit/i);
  const any = pool[0];
  const mixer = c.clips.length ? new THREE.AnimationMixer(obj) : undefined;
  const act = (clip?: THREE.AnimationClip) => (mixer && clip ? mixer.clipAction(clip) : undefined);
  const aIdle = act(idle ?? (role === 'watcher' ? any : undefined));
  const aWalk = act(walk ?? (role === 'hunter' ? (run ?? any) : undefined));
  const aRun = act(run ?? walk ?? (role === 'hunter' ? any : undefined));
  const aAtk = act(atk);
  if (aAtk) { aAtk.setLoop(THREE.LoopOnce, 1); aAtk.clampWhenFinished = true; }
  let current: THREE.AnimationAction | undefined;
  const play = (next?: THREE.AnimationAction) => {
    if (!next || next === current) return;
    next.reset().fadeIn(0.25).play();
    if (current) current.fadeOut(0.25);
    current = next;
  };
  play(role === 'watcher' ? (aIdle ?? aWalk) : (aWalk ?? aRun ?? aIdle));
  let attacking = false;
  const intro = byName(cl.intro);
  if (intro && mixer) { const a = mixer.clipAction(intro); a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; a.play(); }

  // ── spider: the legs have no walk cycle in the file, so the human legs are driven by hand (hip swing + knee bend)
  const bone = (re: RegExp) => { let f: THREE.Object3D | undefined; obj.traverse((o) => { if (!f && (o as THREE.Bone).isBone && re.test(o.name)) f = o; }); return f; };
  const rig = spider ? {
    hipL: bone(/^mixamorig:?LeftUpLeg/), kneeL: bone(/^mixamorig:?LeftLeg_?\d*$/),
    hipR: bone(/^mixamorig:?RightUpLeg/), kneeR: bone(/^mixamorig:?RightLeg_?\d*$/),
    spine: bone(/^mixamorig:?Spine_?\d*$/),
    claws: (() => { const l: THREE.Object3D[] = []; obj.traverse((o) => { if ((o as THREE.Bone).isBone && /^Bone(Top|\d{3})_\d+$/.test(o.name)) l.push(o); }); return l; })(),
  } : undefined;
  const rest = new Map<THREE.Object3D, THREE.Euler>();
  if (rig) for (const b of [rig.hipL, rig.kneeL, rig.hipR, rig.kneeR, rig.spine]) if (b) rest.set(b, b.rotation.clone());
  const SWING = 0.55;                                                   // hip swing (rad)
  const phasePerMetre = Math.PI / (2 * 0.47 * c.spec.height * Math.sin(SWING)); // one step = leg length x swing: feet stay planted on the floor
  let phase = 0;

  let last = -1;
  return {
    root,
    attack() { if (aAtk && !attacking) { attacking = true; aAtk.reset().fadeIn(0.1).play(); current?.fadeOut(0.1); current = aAtk; } },
    update(t, speed, aggro) {
      const dt = last < 0 ? 0 : Math.min(0.1, Math.max(0, t - last)); last = t;
      if (mixer) {
        if (!attacking) {
          if (role === 'watcher') play(aIdle ?? aWalk);
          else if (speed < 0.35) play(aIdle ?? aWalk);
          else if (speed < 2.4 || !aRun) play(aWalk ?? aRun);
          else play(aRun);
          const a = current;
          const cs = c.spec.clipSpeed ?? 3.4;
          const standing = role === 'watcher' || speed < 0.35;
          if (a) {
            if (standing && !idle) a.timeScale = 0;                       // no idle clip in the file: hold the pose instead of running on the spot
            else if (role === 'watcher') a.timeScale = 1;
            else a.timeScale = a === aRun ? THREE.MathUtils.clamp(speed / cs, 0.55, 2.6) : THREE.MathUtils.clamp(speed / 1.5, 0.6, 2.6);
          }
        }
        mixer.update(dt);
      } else if (!rig) {
        // no animation inside the file: fake it with a bob and a lean so it never just slides
        const moving = Math.min(1, speed / 1.2);
        turn.position.y = Math.abs(Math.sin(t * 7)) * 0.05 * moving;
        turn.rotation.z = Math.sin(t * 3.5) * 0.06 * moving;
      }
      const mv = Math.min(1, speed / 1.2);
      const baseYaw = c.spec.rotY ?? 0;
      if (c.spec.motion === 'float') {
        // a static model that glides: slow hover, sway, a lean into the chase and a slight twist, never a rigid slide
        turn.position.y = Math.sin(t * 1.3) * 0.045 + Math.sin(t * 5.1) * 0.012 * mv;
        turn.rotation.z = Math.sin(t * 0.9) * 0.035 + Math.sin(t * 2.3) * 0.03 * mv;
        turn.rotation.y = baseYaw + Math.sin(t * 0.7) * 0.05 + Math.sin(t * 1.7) * 0.05 * mv;
      }
      if (rig) {
        phase += dt * speed * phasePerMetre;
        const sin = Math.sin(phase), cos = Math.cos(phase), sinR = -sin, cosR = -cos;   // right leg is half a cycle behind
        const set = (b: THREE.Object3D | undefined, dx: number) => { const r = b && rest.get(b); if (b && r) b.rotation.x = r.x + dx; };
        set(rig.hipL, -SWING * sin * mv);   set(rig.kneeL, -(0.15 + 0.85 * Math.max(0, cos)) * mv);
        set(rig.hipR, -SWING * sinR * mv);  set(rig.kneeR, -(0.15 + 0.85 * Math.max(0, cosR)) * mv);
        set(rig.spine, 0.1 * mv);
        turn.position.y = (0.04 * (1 - Math.abs(sin)) - 0.02) * mv;                       // body rises as the legs pass under it
        turn.rotation.z = sin * 0.035 * mv;                                                  // weight shifts from foot to foot
        rig.claws.forEach((b, i) => {                                                        // the spider legs never stop moving
          const k = (0.5 + 0.5 * Math.min(1, aggro + mv * 0.5)) * 0.07;
          b.rotation.x += Math.sin(t * 1.7 + i * 0.9) * k;
          b.rotation.z += Math.cos(t * 1.3 + i * 1.7) * k * 0.8;
        });
      }
      const maxLean = rig ? 0.26 : c.spec.motion === 'float' ? 0.22 : 0.2, leanPerMs = rig || c.spec.motion === 'float' ? 0.07 : 0.04;
      turn.rotation.x = Math.min(maxLean, speed * leanPerMs) * (role === 'hunter' ? 1 : 0); // lean into the run
      if (role === 'watcher') turn.rotation.z = Math.sin(t * 0.5) * 0.02;                   // slow, unsettling sway
      void aggro;
    },
    dispose() {
      mixer?.stopAllAction();
      mixer?.uncacheRoot(obj);
      root.removeFromParent(); // geometry and materials are shared with the other copies: do not dispose them
    },
  };
}

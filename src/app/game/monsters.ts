import * as THREE from 'three';

/** A procedural creature: no model files needed. Forward = +Z, feet at y = 0. */
export interface Creature {
  root: THREE.Group;
  /** t = seconds, speed = m/s currently moving, aggro 0..1 (how close/angry it is). */
  update(t: number, speed: number, aggro: number): void;
  /** play the grab / attack animation once (when it catches you), if the model has one. */
  attack?(): void;
  dispose(): void;
}

function mesh(g: THREE.BufferGeometry, m: THREE.Material): THREE.Mesh {
  const o = new THREE.Mesh(g, m);
  o.castShadow = true;
  return o;
}

function disposeGroup(root: THREE.Object3D): void {
  const mats = new Set<THREE.Material>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => mats.add(x));
  });
  mats.forEach((m) => m.dispose());
}

/** hash noise in 0..1 */
const hash = (n: number) => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); };

/**
 * The haunted woman: pale body, torn nightgown, long black hair hiding her face,
 * crawling on all fours with jerky, too-long limbs.
 */
export function buildCrawler(): Creature {
  const skin = new THREE.MeshStandardMaterial({ color: 0xbdb6a6, roughness: 0.9, emissive: 0x1c1915 });
  const cloth = new THREE.MeshStandardMaterial({ color: 0x8f8a7d, roughness: 1, emissive: 0x14120e, side: THREE.DoubleSide }); // thin cloth: two-sided on purpose
  const hair = new THREE.MeshStandardMaterial({ color: 0x050404, roughness: 0.55, emissive: 0x020202 });

  const root = new THREE.Group();
  const body = new THREE.Group();            // everything that bobs
  body.position.y = 0.6;
  root.add(body);

  const torso = mesh(new THREE.CapsuleGeometry(0.15, 0.46, 4, 10), skin);
  torso.rotation.x = Math.PI / 2;
  body.add(torso);

  const gown = mesh(new THREE.CylinderGeometry(0.16, 0.23, 0.82, 12, 1, false), cloth);
  gown.rotation.x = Math.PI / 2;
  gown.position.set(0, -0.02, -0.1);
  body.add(gown);
  const tatter = mesh(new THREE.PlaneGeometry(0.42, 0.9), cloth);   // torn cloth dragging behind her
  tatter.rotation.x = -Math.PI / 2;
  tatter.position.set(0, 0.03, -0.95);
  root.add(tatter);

  // head + hair
  const head = new THREE.Group();
  head.position.set(0, 0.07, 0.5);
  body.add(head);
  head.add(mesh(new THREE.SphereGeometry(0.115, 14, 12), skin));
  const hairFall = mesh(new THREE.CylinderGeometry(0.13, 0.05, 0.62, 12, 1, true), hair);  // curtain over the face
  hairFall.material = new THREE.MeshStandardMaterial({ color: 0x050404, roughness: 0.55, side: THREE.DoubleSide });
  hairFall.position.set(0, -0.2, 0.05);
  head.add(hairFall);
  const hairBack = mesh(new THREE.ConeGeometry(0.14, 1.4, 10, 1, true), hair);               // long hair trailing down her back
  hairBack.material = new THREE.MeshStandardMaterial({ color: 0x050404, roughness: 0.55, side: THREE.DoubleSide });
  hairBack.rotation.x = -Math.PI / 2 - 0.12;
  hairBack.position.set(0, 0.03, -0.27);
  body.add(hairBack);

  // limbs: pivot at shoulder/hip, upper + lower segments
  interface Limb { pivot: THREE.Group; lower: THREE.Group; arm: boolean; phase: number }
  const limbs: Limb[] = [];
  const addLimb = (x: number, z: number, arm: boolean, phase: number) => {
    const pivot = new THREE.Group(); pivot.position.set(x, 0, z);
    const up = arm ? 0.3 : 0.32, lo = arm ? 0.3 : 0.27;
    const upper = mesh(new THREE.CapsuleGeometry(0.032, up, 3, 8), skin); upper.position.y = -up / 2;
    const lower = new THREE.Group(); lower.position.y = -up;
    const fore = mesh(new THREE.CapsuleGeometry(0.026, lo, 3, 8), skin); fore.position.y = -lo / 2;
    const hand = mesh(new THREE.SphereGeometry(0.04, 8, 6), skin); hand.position.y = -lo - 0.01; hand.scale.set(1, 0.7, 1.5);
    lower.add(fore, hand); pivot.add(upper, lower); body.add(pivot);
    limbs.push({ pivot, lower, arm, phase });
  };
  addLimb(-0.2, 0.28, true, 0);          // left arm
  addLimb(0.2, 0.28, true, Math.PI);     // right arm
  addLimb(-0.15, -0.28, false, Math.PI); // left leg
  addLimb(0.15, -0.28, false, 0);        // right leg

  return {
    root,
    update(t, speed, aggro) {
      const moving = Math.min(1, speed / 1.2);
      const ph = t * (2.6 + speed * 2.4);
      body.position.y = 0.6 + Math.sin(ph * 2) * 0.02 * moving;
      body.rotation.z = Math.sin(ph) * 0.09 * moving;
      body.rotation.y = Math.sin(ph * 0.5) * 0.06 * moving;
      for (const l of limbs) {
        const s = Math.sin(ph + l.phase), c = Math.cos(ph + l.phase);
        if (l.arm) { l.pivot.rotation.x = -0.9 + s * 0.65 * moving; l.lower.rotation.x = 1.2 - Math.max(0, c) * 0.5 * moving; }
        else { l.pivot.rotation.x = 0.55 + s * 0.45 * moving; l.lower.rotation.x = -0.8 + Math.max(0, c) * 0.4 * moving; }
      }
      // head: lifted toward the prey, with sudden twitches
      const twitch = hash(Math.floor(t * 3.1)) > 0.86 ? (hash(t * 40) - 0.5) * 0.6 * (0.4 + aggro) : 0;
      head.rotation.x = -0.55 - aggro * 0.25 + Math.sin(ph * 2) * 0.05 * moving;
      head.rotation.z = Math.sin(t * 0.9) * 0.12 + twitch;
      head.rotation.y = Math.sin(t * 0.6) * 0.25 + twitch * 0.8;
    },
    dispose() { disposeGroup(root); },
  };
}

/** The watcher: a very tall, thin, black figure with two tiny glowing eyes. It just stands and stares. */
export function buildWatcher(): Creature {
  const black = new THREE.MeshStandardMaterial({ color: 0x070707, roughness: 1, metalness: 0 });
  const eye = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, fog: false });

  const root = new THREE.Group();
  const torso = mesh(new THREE.CapsuleGeometry(0.1, 0.95, 4, 10), black); torso.position.y = 1.45; root.add(torso);
  const neck = mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.25, 8), black); neck.position.y = 2.05; root.add(neck);
  const head = new THREE.Group(); head.position.y = 2.28; root.add(head);
  const skull = mesh(new THREE.SphereGeometry(0.095, 14, 12), black); skull.scale.set(0.9, 1.35, 1); head.add(skull);
  for (const x of [-0.034, 0.034]) {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.011, 8, 6), eye); e.position.set(x, 0.03, 0.088); head.add(e);
  }
  const arms: THREE.Group[] = [];
  for (const x of [-1, 1]) {
    const arm = new THREE.Group(); arm.position.set(x * 0.19, 1.9, 0);
    const seg = mesh(new THREE.CapsuleGeometry(0.028, 1.35, 3, 8), black); seg.position.y = -0.72; arm.add(seg);
    arm.rotation.z = x * 0.07; root.add(arm); arms.push(arm);
  }
  for (const x of [-1, 1]) {
    const leg = mesh(new THREE.CapsuleGeometry(0.04, 1.05, 3, 8), black); leg.position.set(x * 0.08, 0.6, 0); root.add(leg);
  }

  return {
    root,
    update(t) {
      root.rotation.z = Math.sin(t * 0.5) * 0.012;
      head.rotation.z = Math.sin(t * 0.37) * 0.09;
      head.rotation.x = 0.1 + Math.sin(t * 0.23) * 0.04;
      arms[0].rotation.z = -0.07 + Math.sin(t * 0.8) * 0.015;
      arms[1].rotation.z = 0.07 - Math.sin(t * 0.8 + 1) * 0.015;
    },
    dispose() { disposeGroup(root); },
  };
}

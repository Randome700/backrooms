/** Walkable grid of the maze (0.5 m cells, walls already dilated) + flood-fill pathfinding for the monsters. */
export interface NavData { cell: number; size: number; origin: number; data: string }

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DZ = [0, 0, 1, -1, 1, -1, 1, -1];

export class NavGrid {
  readonly n: number;
  readonly cell: number;
  readonly origin: number;
  private readonly blocked: Uint8Array;
  private dist: Int32Array;      // field the monsters read (last completed flood)
  private building: Int32Array;  // field being built, a few thousand cells per frame
  private readonly queue: Int32Array;
  private readonly mark: Uint8Array;

  constructor(d: NavData) {
    this.n = d.size; this.cell = d.cell; this.origin = d.origin;
    const bin = atob(d.data);
    this.blocked = new Uint8Array(this.n * this.n);
    for (let i = 0; i < this.blocked.length; i++) this.blocked[i] = (bin.charCodeAt(i >> 3) >> (7 - (i & 7))) & 1;
    this.dist = new Int32Array(this.n * this.n).fill(-1);
    this.building = new Int32Array(this.n * this.n).fill(-1);
    this.queue = new Int32Array(this.n * this.n);
    this.mark = new Uint8Array(this.n * this.n);
  }

  /** index of the cell containing (x,z), or -1 outside the map. */
  cellOf(x: number, z: number): number {
    const c = Math.floor((x - this.origin) / this.cell), r = Math.floor((z - this.origin) / this.cell);
    return c < 0 || r < 0 || c >= this.n || r >= this.n ? -1 : r * this.n + c;
  }
  isFree(i: number): boolean { return i >= 0 && this.blocked[i] === 0; }
  centerX(i: number): number { return this.origin + ((i % this.n) + 0.5) * this.cell; }
  centerZ(i: number): number { return this.origin + (Math.floor(i / this.n) + 0.5) * this.cell; }
  distAt(i: number): number { return i < 0 ? -1 : this.dist[i]; }

  /** closest walkable cell to (x,z) (spiral search), or -1. */
  nearestFree(x: number, z: number, maxRing = 8): number {
    const c0 = Math.floor((x - this.origin) / this.cell), r0 = Math.floor((z - this.origin) / this.cell);
    for (let ring = 0; ring <= maxRing; ring++) {
      let best = -1, bd = 1e9;
      for (let dr = -ring; dr <= ring; dr++) for (let dc = -ring; dc <= ring; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== ring) continue;
        const r = r0 + dr, c = c0 + dc;
        if (r < 0 || c < 0 || r >= this.n || c >= this.n) continue;
        const i = r * this.n + c;
        if (this.blocked[i]) continue;
        const d = dr * dr + dc * dc;
        if (d < bd) { bd = d; best = i; }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  // ---- time-sliced breadth-first flood (8 neighbours, no corner cutting) -------------------------------
  private head = 0; private tail = 0; private remaining = 0; private active = false;
  get hasField(): boolean { return this.dist[0] !== -2 && this.fieldReady; }
  private fieldReady = false;

  /** start a new flood from `src`; stops early once every target cell is reached. Call advance() each frame. */
  beginFlood(src: number, targets: number[] = []): void {
    this.active = false;
    if (!this.isFree(src)) return;
    this.building.fill(-1);
    this.mark.fill(0);
    this.remaining = 0;
    for (const t of targets) if (t >= 0 && !this.mark[t]) { this.mark[t] = 1; this.remaining++; }
    this.head = 0; this.tail = 0;
    this.queue[this.tail++] = src; this.building[src] = 0;
    if (this.mark[src]) this.remaining--;
    this.active = true;
  }

  /** process up to `budget` cells; returns true when the field is finished (and has become the current one). */
  advance(budget = 6000): boolean {
    if (!this.active) return true;
    const n = this.n, dist = this.building, q = this.queue, haveTargets = this.remaining > 0 || false;
    let done = 0;
    while (this.head < this.tail && done < budget) {
      if (haveTargets && this.remaining <= 0) { this.head = this.tail; break; }
      const cur = q[this.head++], cd = dist[cur], r = (cur / n) | 0, c = cur - r * n;
      done++;
      for (let k = 0; k < 8; k++) {
        const nr = r + DZ[k], nc = c + DX[k];
        if (nr < 0 || nc < 0 || nr >= n || nc >= n) continue;
        const ni = nr * n + nc;
        if (dist[ni] !== -1 || this.blocked[ni]) continue;
        if (k >= 4 && (this.blocked[r * n + nc] || this.blocked[nr * n + c])) continue;
        dist[ni] = cd + 1;
        if (this.mark[ni]) this.remaining--;
        q[this.tail++] = ni;
      }
    }
    if (this.head >= this.tail) {
      const t = this.dist; this.dist = this.building; this.building = t; // swap: monsters now read the new field
      this.active = false; this.fieldReady = true;
      return true;
    }
    return false;
  }

  /** blocking flood (used once, when a run starts). */
  flood(src: number, targets: number[] = []): void {
    this.beginFlood(src, targets);
    while (!this.advance(1e9)) { /* run to completion */ }
  }

  get flooding(): boolean { return this.active; }

  /** neighbour of `i` with the smallest flood distance (the way to the player), or `i` itself. */
  nextToward(i: number): number {
    const n = this.n, dist = this.dist;
    if (i < 0 || dist[i] <= 0) return i;
    const r = (i / n) | 0, c = i - r * n;
    let best = i, bd = dist[i];
    for (let k = 0; k < 8; k++) {
      const nr = r + DZ[k], nc = c + DX[k];
      if (nr < 0 || nc < 0 || nr >= n || nc >= n) continue;
      const ni = nr * n + nc, d = dist[ni];
      if (d < 0 || this.blocked[ni] || d >= bd) continue;
      if (k >= 4 && (this.blocked[r * n + nc] || this.blocked[nr * n + c])) continue;
      bd = d; best = ni;
    }
    return best;
  }
}

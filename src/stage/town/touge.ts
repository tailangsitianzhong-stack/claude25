/**
 * 峠アタック: 峠の麓 ⇄ 頂上の区間タイム。three.js に依存しない。
 *  - コースは 西峠・東峠 × 上り (ヒルクライム)・下り (ダウンヒル)。
 *  - 区間は道路の距離 s で持ち、車の位置を道路へ射影して進み具合を見る (近くの点だけ探す)。
 *  - 25 / 50 / 75 % で区間タイム。ベストの区間タイムとの差を出す。
 *  - コースから大きく外れて 3 秒、または 60 m 以上戻ったら やり直し (DNF)。
 */
import type { Road, RoadNetwork } from '../roads';

export type CourseId = 'w-up' | 'w-down' | 'e-up' | 'e-down';
export interface Course { id: CourseId; name: string; road: Road; s0: number; s1: number; dir: 1 | -1; length: number; splits: number[] }

export const COURSE_NAMES: Record<CourseId, string> = { 'w-up': '西峠 上り', 'w-down': '西峠 下り', 'e-up': '東峠 上り', 'e-down': '東峠 下り' };

export function tougeCourses(net: RoadNetwork): Course[] {
  const out: Course[] = [];
  for (const [side, id] of [['w', 'wtouge'], ['e', 'etouge']] as const) {
    const r = net.roads.find((q) => q.id === id);
    if (!r) continue;
    let im = 0;
    for (let i = 0; i < r.n; i++) if (r.h[i] > r.h[im]) im = i;
    // 麓の交差点の少し先から、頂上 (いちばん高い所) まで
    const base = 40, top = r.s[im];
    for (const up of [true, false]) {
      const cid = `${side}-${up ? 'up' : 'down'}` as CourseId;
      const s0 = up ? base : top, s1 = up ? top : base, L = Math.abs(s1 - s0);
      out.push({ id: cid, name: COURSE_NAMES[cid], road: r, s0, s1, dir: up ? 1 : -1, length: L, splits: [0.25, 0.5, 0.75].map((f) => s0 + (up ? 1 : -1) * L * f) });
    }
  }
  return out;
}

export interface Record_ { best: number; splits: number[] }
const KEY = 'cockpit-drive-touge-v1';
export function loadTougeRecords(): Partial<Record<CourseId, Record_>> {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; }
}
function saveTougeRecords(r: Partial<Record<CourseId, Record_>>) {
  try { localStorage.setItem(KEY, JSON.stringify(r)); } catch { /* ignore */ }
}

export type TougeEvent =
  | { type: 'split'; k: number; time: number; delta: number | null }
  | { type: 'finish'; time: number; best: boolean; delta: number | null }
  | { type: 'dnf'; reason: 'off' | 'back' }
  | { type: 'wrong' };

export class TougeAttack {
  time = 0;
  /** ready: スタート前 / run / done (ゴール) / dnf */
  state: 'ready' | 'run' | 'done' | 'dnf' = 'ready';
  progress = 0;            // コースの距離 [m]
  private maxProgress = 0;
  private idx = 0;
  private offT = 0;
  private nextSplit = 0;
  private splitTimes: number[] = [];
  /** スタートラインを越えた (計測中) */
  crossed = false;
  records: Partial<Record<CourseId, Record_>>;

  constructor(readonly course: Course) { this.records = loadTougeRecords(); }

  get best() { return this.records[this.course.id]?.best ?? null; }

  /** スタート位置: スタートラインの 10 m 手前 (ゲートが見える)、進む向き。左の車線。計測はラインを越えてから */
  startPose() {
    const c = this.course, r = c.road, s = c.s0 - c.dir * 10;
    const i = this.index(s), tx = r.tx[i] * c.dir, tz = r.tz[i] * c.dir;
    const off = r.sec.median / 2 + r.sec.innerShoulder + r.sec.laneWidth / 2;       // 左の車線の中心 (左 = (tz, -tx))
    return { x: r.x[i] + tz * off, z: r.z[i] - tx * off, heading: Math.atan2(-tx, -tz) };
  }

  reset() {
    this.time = 0; this.state = 'ready'; this.progress = 0; this.maxProgress = -20; this.offT = 0; this.nextSplit = 0; this.splitTimes = [];
    this.crossed = false;
    this.idx = this.index(this.course.s0 - this.course.dir * 10);
  }
  go() { this.state = 'run'; }

  private index(s: number) {
    const r = this.course.road;
    let lo = 0, hi = r.n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (r.s[m] <= s) lo = m; else hi = m; }
    return lo;
  }

  /** 毎フレーム。車の位置からコースの進み具合を出し、区間・ゴール・DNF を返す */
  update(dt: number, x: number, z: number): TougeEvent | null {
    const c = this.course, r = c.road;
    // 近くの点 (前後 40 点) だけを見る
    let best = Infinity, bi = this.idx;
    for (let i = Math.max(0, this.idx - 40); i <= Math.min(r.n - 1, this.idx + 40); i++) {
      const d = (r.x[i] - x) ** 2 + (r.z[i] - z) ** 2;
      if (d < best) { best = d; bi = i; }
    }
    if (best > 40 * 40) {      // 置き直し・復帰などで大きく動いた: 全体から探す
      for (let i = 0; i < r.n; i++) { const d = (r.x[i] - x) ** 2 + (r.z[i] - z) ** 2; if (d < best) { best = d; bi = i; } }
    }
    this.idx = bi;
    const dist = Math.sqrt(best);
    this.progress = (r.s[bi] - c.s0) * c.dir;
    if (this.state !== 'run') return null;
    if (!this.crossed && this.progress >= 0) this.crossed = true;
    if (this.crossed) this.time += dt;
    this.maxProgress = Math.max(this.maxProgress, this.progress);
    // 外れた・戻った
    this.offT = dist > r.hw + 18 ? this.offT + dt : 0;
    if (this.offT > 3) { this.state = 'dnf'; return { type: 'dnf', reason: 'off' }; }
    if (this.maxProgress - this.progress > 60) { this.state = 'dnf'; return { type: 'dnf', reason: 'back' }; }
    const rec = this.records[c.id];
    if (this.nextSplit < c.splits.length && (r.s[bi] - c.splits[this.nextSplit]) * c.dir >= 0) {
      const k = this.nextSplit++;
      this.splitTimes.push(this.time);
      return { type: 'split', k, time: this.time, delta: rec?.splits[k] !== undefined ? this.time - rec.splits[k] : null };
    }
    if (this.progress >= c.length) {
      this.state = 'done';
      const isBest = !rec || this.time < rec.best;
      const delta = rec ? this.time - rec.best : null;
      if (isBest) { this.records[c.id] = { best: this.time, splits: this.splitTimes.slice() }; saveTougeRecords(this.records); }
      return { type: 'finish', time: this.time, best: isBest, delta };
    }
    if (this.maxProgress - this.progress > 25) return { type: 'wrong' };
    return null;
  }
}

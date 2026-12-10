/**
 * ほかの車の形 (three.js)。車種表 (car-types.ts) の輪郭から車体を作る。
 *
 * 車体: 側面の輪郭 (top + 逆順の bottom) を u (前 → 後ろ) で輪切りにし、各位置で断面 (片側 12 点) を作ってつなぐ。
 *   断面は 下面 → タイヤハウス → 側面 → 窓の下端 (ベルトライン) → 窓 (内側へ倒れる) → ルーフ。
 *   塗装・ガラス・黒い部分は面ごとに頂点色と surf 属性 (塗装の割合, 灯火の番号, 粗さ, 金属感) で持つ。
 * 灯火: 車体の表面に沿わせた小さな板 (灯火の番号 1 前照灯 / 2 尾灯 / 3 左ウインカー / 4 右ウインカー)。
 * 細部 (近くだけ): グリル・ナンバー・ミラー・ルーフレール・行灯・ドアの線。
 * 荷台のある車: 車体はキャブだけ。フレーム・荷台・あおり (または箱)・後ろのバー と尾灯を足す。
 *   トラクタ (あおりも箱もない): 連結器 (第五輪) と後輪の泥よけ。トレーラーは buildTrailerGeometry (別の InstancedMesh)。
 * バス: 窓の上に車体の帯 (winTop)、左側の扉 2 か所、行先表示、前へ張り出したミラー、屋根の冷房装置。
 * 詳細度: 0 近く (細かい輪切り + 細部) / 1 中 / 2 遠く (粗い断面、タイヤを車体に焼き込む)。
 *
 * 座標: x 右、y 上、前が −z、原点は車の真ん中の地面。z = u − L/2。
 */
import * as THREE from 'three';
import type { CarSpec, Seg } from './car-types';

export type Lod = 0 | 1 | 2;
type V3 = [number, number, number];
/** 面の材質: 色 (線形), 塗装の割合, 灯火の番号, 粗さ, 金属感 */
interface Mat { c: V3; m: number; code: number; r: number; mt: number }

const tmpC = new THREE.Color();
const lin = (hex: number): V3 => { tmpC.setHex(hex); return [tmpC.r, tmpC.g, tmpC.b]; };
const mat = (hex: number, r: number, mt = 0, code = 0): Mat => ({ c: lin(hex), m: 0, code, r, mt });

const PAINT: Mat = { c: [1, 1, 1], m: 1, code: 0, r: 0.3, mt: 0.4 };
const GLASS = mat(0x0c0f13, 0.05, 0.85);
const TRIM = mat(0x121315, 0.55, 0.1);
const UNDER = mat(0x0c0c0c, 0.95);
const WELL = mat(0x050505, 0.95);
const GRILLE = mat(0x101113, 0.45, 0.3);
const PLATE_W = mat(0xe4e4dc, 0.5), PLATE_Y = mat(0xe6c53c, 0.5), PLATE_G = mat(0x1f5a35, 0.5);
const HEAD = mat(0xa7b0ba, 0.08, 0.75, 1);
const TAIL = mat(0xa0100f, 0.15, 0.1, 2);
const AMB_L = mat(0xe0820f, 0.2, 0.1, 3), AMB_R = mat(0xe0820f, 0.2, 0.1, 4);
const ANDON = mat(0xf2e6c8, 0.4, 0, 1);
const CARGO = mat(0xdcdedf, 0.5, 0.15);
const ALU = mat(0xb6babf, 0.35, 0.7);
const DEST = mat(0xe08a20, 0.4, 0, 1);
const ROOFBOX = mat(0xc9cccf, 0.5, 0.2);
const MARKER = mat(0xd9780f, 0.3, 0.1, 2);       // 車幅灯・側方灯 (夜は尾灯と同じ番号で点く)
const MARKER_R = mat(0xa0100f, 0.3, 0.1, 2);
const FLOOR = mat(0x34312d, 0.85);
const TIRE = mat(0x0f0f0f, 0.9);
const RIM = mat(0xb8bcc2, 0.3, 0.8), RIM_DARK = mat(0x1a1b1d, 0.6, 0.2);

const CREASE = Math.cos((42 * Math.PI) / 180);

/** 三角形を集めて、角度で分けた法線をつけて BufferGeometry にする */
class Builder {
  p: number[] = [];
  f: { a: number; b: number; c: number; m: Mat }[] = [];
  v(x: number, y: number, z: number) { this.p.push(x, y, z); return this.p.length / 3 - 1; }
  /** h: 外向きの目安。法線が逆なら裏返す */
  tri(a: number, b: number, c: number, m: Mat, h?: V3) {
    const P = this.p;
    const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2];
    const vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz < 1e-14) return;
    if (h && nx * h[0] + ny * h[1] + nz * h[2] < 0) this.f.push({ a, b: c, c: b, m });
    else this.f.push({ a, b, c, m });
  }
  quad(a: number, b: number, c: number, d: number, m: Mat, h?: V3) { this.tri(a, b, c, m, h); this.tri(a, c, d, m, h); }
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, m: Mat) {
    const i = [
      this.v(x0, y0, z0), this.v(x1, y0, z0), this.v(x1, y1, z0), this.v(x0, y1, z0),
      this.v(x0, y0, z1), this.v(x1, y0, z1), this.v(x1, y1, z1), this.v(x0, y1, z1),
    ];
    this.quad(i[0], i[1], i[2], i[3], m, [0, 0, -1]); this.quad(i[4], i[5], i[6], i[7], m, [0, 0, 1]);
    this.quad(i[0], i[4], i[7], i[3], m, [-1, 0, 0]); this.quad(i[1], i[5], i[6], i[2], m, [1, 0, 0]);
    this.quad(i[3], i[2], i[6], i[7], m, [0, 1, 0]); this.quad(i[0], i[1], i[5], i[4], m, [0, -1, 0]);
  }
  build() {
    const P = this.p, F = this.f, nv = P.length / 3;
    const fn = new Float32Array(F.length * 3), fu = new Float32Array(F.length * 3);
    const adj: number[][] = Array.from({ length: nv }, () => []);
    F.forEach((t, k) => {
      const { a, b, c } = t;
      const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2];
      const vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1;
      fn[3 * k] = nx; fn[3 * k + 1] = ny; fn[3 * k + 2] = nz;
      fu[3 * k] = nx / l; fu[3 * k + 1] = ny / l; fu[3 * k + 2] = nz / l;
      adj[a].push(k); adj[b].push(k); adj[c].push(k);
    });
    const n = F.length * 3;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3), surf = new Float32Array(n * 4);
    let o = 0;
    F.forEach((t, k) => {
      for (const vi of [t.a, t.b, t.c]) {
        let sx = 0, sy = 0, sz = 0;
        for (const g of adj[vi]) {
          if (fu[3 * g] * fu[3 * k] + fu[3 * g + 1] * fu[3 * k + 1] + fu[3 * g + 2] * fu[3 * k + 2] < CREASE) continue;
          sx += fn[3 * g]; sy += fn[3 * g + 1]; sz += fn[3 * g + 2];
        }
        const l = Math.hypot(sx, sy, sz) || 1;
        pos.set([P[3 * vi], P[3 * vi + 1], P[3 * vi + 2]], o * 3);
        nor.set([sx / l, sy / l, sz / l], o * 3);
        col.set(t.m.c, o * 3);
        surf.set([t.m.m, t.m.code, t.m.r, t.m.mt], o * 4);
        o++;
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('surf', new THREE.BufferAttribute(surf, 4));
    g.computeBoundingSphere();
    return g;
  }
}

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
function interp(tab: [number, number][], u: number) {
  if (u <= tab[0][0]) return tab[0][1];
  for (let i = 1; i < tab.length; i++) if (u <= tab[i][0]) {
    const [u0, y0] = tab[i - 1], [u1, y1] = tab[i];
    return u1 - u0 < 1e-6 ? y1 : y0 + ((y1 - y0) * (u - u0)) / (u1 - u0);
  }
  return tab[tab.length - 1][1];
}

type Ring = [number, number][];
type Zone = 'front' | 'cabin' | 'rear';

/** 側面の輪郭と断面 */
export class Shape {
  poly: [number, number][];
  tags: { u: number; seg: Seg }[];
  u0 = 0; u1: number;
  /** 車体を作る範囲 (前後の端の、高さがほとんどない所は ふたで閉じる) */
  uA: number; uB: number;
  uGF: number; uRoof: number; uGR: number | null; uRear: number;
  dlo: [number, number];
  constructor(readonly c: CarSpec) {
    this.poly = [...c.top.map((p) => [p[0], p[1]] as [number, number]), ...c.bottom.slice().reverse().map((p) => [p[0], p[1]] as [number, number])];
    this.tags = c.top.filter((p) => p.length === 3).map((p) => ({ u: p[0], seg: p[2] as Seg }));
    this.u1 = Math.max(...this.poly.map((p) => p[0]));
    const ht = (u: number) => { const q = this.span(u); return q ? q[1] - q[0] : 0; };
    let refF = 0, refR = 0;
    for (let u = 0; u <= 0.5; u += 0.01) { refF = Math.max(refF, ht(u)); refR = Math.max(refR, ht(this.u1 - u)); }
    let a = 0.001, b = this.u1 - 0.001;
    while (a < 0.3 && ht(a) < 0.3 * refF) a += 0.005;
    while (b > this.u1 - 0.3 && ht(b) < 0.3 * refR) b -= 0.005;
    this.uA = a; this.uB = b;
    const at = (s: Seg) => this.tags.find((t) => t.seg === s)?.u ?? null;
    this.uGF = at('glassF')!; this.uRoof = at('roof')!; this.uGR = at('glassR');
    this.uRear = at('deck') ?? at('tail') ?? at('back') ?? this.u1;
    const dloEnd = this.uGR === null ? this.uRear - 0.25 : at('deck') !== null ? this.uGR + 0.06 : this.uGR - 0.1;
    this.dlo = [this.uGF + 0.1, dloEnd];
  }
  span(u: number): [number, number] | null {
    const P = this.poly;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < P.length; i++) {
      const [ua, ya] = P[i], [ub, yb] = P[(i + 1) % P.length];
      if ((u - ua) * (u - ub) > 0 || Math.abs(ub - ua) < 1e-7) continue;
      const y = ya + ((yb - ya) * (u - ua)) / (ub - ua);
      lo = Math.min(lo, y); hi = Math.max(hi, y);
    }
    return lo <= hi ? [lo, hi] : null;
  }
  zone(u: number): Zone { return u < this.uGF ? 'front' : u < this.uRear ? 'cabin' : 'rear'; }
  hw(u: number) { return (interp(this.c.plan, u) * this.c.W) / 2; }
  /** タイヤハウスの上端の高さ (タイヤの所でなければ null) */
  arch(u: number) {
    const c = this.c;
    for (const [ua, r] of [[c.ovF, c.tireRF ?? c.tireR], [c.ovF + c.wb, c.tireR]]) {
      const d = u - ua, R = r + 0.05;
      if (Math.abs(d) < R) return r * 0.9 + Math.sqrt(R * R - d * d);
    }
    return null;
  }
  /** 右半分の断面 12 点 (下の真ん中 → 上の真ん中) */
  ring(u: number): Ring {
    const c = this.c, sp = this.span(u) ?? [0.3, 0.31];
    const [yb, yt] = sp, hw = this.hw(u);
    const wall = Math.min(hw - 0.28, c.tread / 2 - c.tireW / 2 - 0.04);
    let yR: number, yS: number, gx: number;
    if (this.zone(u) === 'cabin') {
      yR = yt - 0.065; yS = Math.min(interp(c.belt, u), yR - 0.05);
      const tumble = clamp((yR - yS) / 0.45, 0, 1);
      gx = hw - 0.08 - (hw * (1 - c.roofW) - 0.08) * tumble;
    } else { yR = yt - 0.05; yS = yR - 0.04; gx = hw - 0.08; }
    const yA = clamp(this.arch(u) ?? yb, yb, Math.max(yb, yS - 0.1));
    const r: Ring = [
      [0, yb], [wall, yb], [wall, yA], [hw - 0.02, yA], [hw - 0.008, yA + 0.04], [hw, (yA + yS) / 2], [hw - 0.006, yS - 0.04], [hw - 0.022, yS],
      [gx, yR], [gx - 0.06, yR + 0.65 * (yt - yR)], [gx * 0.5, yR + 0.95 * (yt - yR)], [0, yt],
    ];
    // 窓の上に車体の帯 (バス): 窓は winTop まで、その上は ほぼ垂直な側面と 丸いルーフの角
    if (c.winTop !== undefined && this.zone(u) === 'cabin' && u >= this.uRoof - 0.02 && u <= (this.uGR ?? this.uRear) && yR > c.winTop + 0.12) {
      r[8] = [gx, c.winTop]; r[9] = [hw - 0.015, yt - 0.12]; r[10] = [hw - 0.12, yt - 0.01];
    }
    for (let i = 3; i < r.length; i++) r[i][1] = clamp(r[i][1], r[i - 1][1], yt);
    return r;
  }
}

/** 断面の高さ y での半幅 (なければ −1) */
function widthAt(r: Ring, y: number) {
  let w = -1;
  for (let i = 0; i + 1 < r.length; i++) {
    const [xa, ya] = r[i], [xb, yb] = r[i + 1];
    if ((y - ya) * (y - yb) > 0) continue;
    const x = Math.abs(yb - ya) < 1e-7 ? Math.max(xa, xb) : xa + ((xb - xa) * (y - ya)) / (yb - ya);
    w = Math.max(w, x);
  }
  return w;
}
/** 断面の 半幅 x の所の上の面の高さ */
function topAt(r: Ring, x: number) {
  let y = -Infinity;
  for (let i = 0; i + 1 < r.length; i++) {
    const [xa, ya] = r[i], [xb, yb] = r[i + 1];
    if ((x - xa) * (x - xb) > 0) continue;
    y = Math.max(y, Math.abs(xb - xa) < 1e-7 ? Math.max(ya, yb) : ya + ((yb - ya) * (x - xa)) / (xb - xa));
  }
  return y;
}

export interface WheelSlot { x: number; u: number; r: number; w: number; steer: boolean }

/** トレーラーのタイヤ (u はトレーラーの前から、すべてダブル) */
export function trailerWheelSlots(c: CarSpec): WheelSlot[] {
  const t = c.trailer, out: WheelSlot[] = [];
  if (!t) return out;
  const xc = c.W / 2 - 1.05 * t.tireW - 0.02;
  for (const u of t.axles) for (const s of [-1, 1]) for (const k of [-1, 1]) out.push({ x: s * (xc + k * 0.53 * t.tireW), u, r: t.tireR, w: t.tireW, steer: false });
  return out;
}

/** タイヤの位置 (後輪がダブルなら 片側 2 本) */
export function wheelSlots(c: CarSpec): WheelSlot[] {
  const out: WheelSlot[] = [];
  for (const s of [-1, 1]) {
    out.push({ x: (s * c.tread) / 2, u: c.ovF, r: c.tireRF ?? c.tireR, w: c.tireWF ?? c.tireW, steer: true });
    if (c.dualRear) {
      const xc = c.W / 2 - 1.05 * c.tireW - 0.02;
      for (const k of [-1, 1]) out.push({ x: s * (xc + k * 0.53 * c.tireW), u: c.ovF + c.wb, r: c.tireR, w: c.tireW, steer: false });
    } else out.push({ x: (s * c.tread) / 2, u: c.ovF + c.wb, r: c.tireR, w: c.tireW, steer: false });
  }
  return out;
}

const plateMat = (c: CarSpec) => (c.id.startsWith('kei') ? PLATE_Y : c.id === 'taxi' ? PLATE_G : PLATE_W);

/** 車体 (灯火・細部を含む) を作る */
export function buildCarGeometry(c: CarSpec, lod: Lod): THREE.BufferGeometry {
  const sh = new Shape(c), B = new Builder(), L = c.L, zc = (u: number) => u - L / 2;
  const near = lod === 0;

  // ---- 輪切りの位置 ----
  const ds = [0.16, 0.4, 0.9][lod];
  const st: number[] = [];
  for (let u = sh.u0; u < sh.u1; u += ds) st.push(u);
  if (lod < 2) for (const [u] of sh.poly) st.push(u);
  else for (const t of sh.tags) st.push(t.u);
  st.push(sh.uGF, sh.uRoof, sh.uRear, sh.u1);
  if (sh.uGR !== null) st.push(sh.uGR);
  const wsF: [number, number] = [sh.uGF + 0.03, sh.uRoof - 0.02];
  const wsR: [number, number] | null = sh.uGR === null ? null : sh.uRear - sh.uGR < 0.15 ? [sh.uGR - 0.005, sh.uRear + 0.005] : [sh.uGR + 0.02, sh.uRear - 0.02];
  st.push(...wsF); if (wsR) st.push(...wsR);
  if (lod < 2) {
    st.push(...sh.dlo);
    for (const [pu, pw] of c.pillars) st.push(pu - pw / 2, pu + pw / 2);
  }
  const na = [10, 4, 2][lod];
  for (const [ua, r] of [[c.ovF, c.tireRF ?? c.tireR], [c.ovF + c.wb, c.tireR]]) {
    const R = r + 0.05;
    if (ua + R > sh.u1) continue;
    for (let k = 0; k <= na; k++) st.push(ua - R * Math.cos((Math.PI * k) / na));
    for (const e of [-R, R]) st.push(ua + e - 0.003, ua + e + 0.003);
  }
  const ust = [...new Set(st.map((u) => clamp(u, sh.uA, sh.uB)))].sort((a, b) => a - b).filter((u, i, a) => i === 0 || u - a[i - 1] > (lod === 0 ? 0.002 : 0.0045));

  // ---- 断面をつなぐ ----
  const keep = lod === 2 ? [0, 3, 6, 7, 8, 11] : lod === 1 ? [0, 1, 2, 3, 4, 6, 7, 8, 9, 11] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const ringIdx: number[][] = [];
  const rings = ust.map((u) => sh.ring(u));
  ust.forEach((u, j) => {
    const r = rings[j], z = zc(u), ids: number[] = [];
    for (const k of keep) ids.push(B.v(r[k][0], r[k][1], z));
    for (let q = keep.length - 2; q >= 1; q--) { const k = keep[q]; ids.push(B.v(-r[k][0], r[k][1], z)); }
    ringIdx.push(ids);
  });
  const inPillar = (u: number) => c.pillars.some(([pu, pw]) => Math.abs(u - pu) < pw / 2);
  const role = (seg: number, u: number): Mat => {
    if (seg === 0) return UNDER;
    if (seg <= 2) return sh.arch(u) !== null ? WELL : UNDER;
    if (seg <= 6) return PAINT;
    const cabin = sh.zone(u) === 'cabin';
    if (seg === 7) {
      if (!cabin) return PAINT;
      if (u > sh.dlo[0] && u < sh.dlo[1]) return lod < 2 && inPillar(u) ? TRIM : GLASS;
      return PAINT;
    }
    if (seg === 8) return PAINT;
    if (u > wsF[0] && u < wsF[1]) return GLASS;
    if (wsR && u > wsR[0] && u < wsR[1]) return GLASS;
    return PAINT;
  };
  const nr = ringIdx[0].length;
  // 遠くの断面は 1 辺が元の何番目の部分か (上の端の番号 − 1)
  const segOf = (e: number) => (e < keep.length - 1 ? keep[e + 1] - 1 : keep[nr - e] - 1);
  for (let j = 0; j + 1 < ust.length; j++) {
    const um = (ust[j] + ust[j + 1]) / 2, sp = sh.span(um) ?? [0, 1], ym = (sp[0] + sp[1]) / 2, z = zc(um);
    const A = ringIdx[j], Bn = ringIdx[j + 1];
    for (let e = 0; e < nr; e++) {
      const e2 = (e + 1) % nr, m = role(segOf(e), um);
      const P = B.p, cx = (P[3 * A[e]] + P[3 * A[e2]]) / 2, cy = (P[3 * A[e] + 1] + P[3 * A[e2] + 1]) / 2;
      B.quad(A[e], A[e2], Bn[e2], Bn[e], m, [cx, cy - ym, 0]);
    }
    void z;
  }
  // 前後のふた
  for (const [j, dz] of [[0, -1], [ust.length - 1, 1]] as const) {
    const ids = ringIdx[j], r = rings[j], ctr = B.v(0, (r[0][1] + r[11][1]) / 2, zc(ust[j]));
    for (let e = 0; e < nr; e++) B.tri(ctr, ids[e], ids[(e + 1) % nr], c.bed && dz > 0 ? PAINT : PAINT, [0, 0, dz]);
  }

  // ---- 表面に沿わせた板 (灯火・グリル・ナンバー) ----
  const surfU = (x: number, y: number, front: boolean) => {
    const ax = Math.abs(x);
    if (front) { for (let u = sh.uA; u < sh.uB; u += 0.004) if (widthAt(sh.ring(u), y) >= ax) return u; }
    else for (let u = sh.uB; u > sh.uA; u -= 0.004) if (widthAt(sh.ring(u), y) >= ax) return u;
    return null;
  };
  const H2 = c.H / 2;
  const patch = (cx: number, cy: number, w: number, h: number, front: boolean, m: Mat, round = false, out = 0.01, depth = 0.1) => {
    const uc = surfU(cx, cy, front);
    if (uc === null) return;
    // 板の上端が その位置の車体の高さより上に出ると、上面へ回り込む。高さに収める
    const lim = (sh.span(clamp(uc + (front ? 0.04 : -0.04), sh.uA, sh.uB)) ?? [0, 9])[1] - 0.035, bot = cy - h / 2;
    if (cy + h / 2 > lim) { h = Math.max(0.05, lim - bot); cy = bot + h / 2; }
    const [gx, gy] = lod === 0 ? [round ? 6 : 8, round ? 6 : 4] : lod === 1 ? [2, 1] : [1, 1];
    const ids: number[][] = [];
    for (let j = 0; j <= gy; j++) {
      const row: number[] = [];
      for (let i = 0; i <= gx; i++) {
        let s = (i / gx) * 2 - 1, t = (j / gy) * 2 - 1;
        if (round) { const s2 = s * Math.sqrt(1 - (t * t) / 2), t2 = t * Math.sqrt(1 - (s * s) / 2); s = s2; t = t2; }
        let x = cx + (s * w) / 2, y = cy + (t * h) / 2, u = surfU(x, y, front) ?? uc + (front ? depth : -depth);
        let lx = 0, ly = 0, lz = front ? -out : out;
        if (front ? u > uc + depth : u < uc - depth) {
          // 深すぎる所: その輪切りの表面 (側面なら x を、上なら y を) に寄せる
          u = front ? uc + depth : uc - depth;
          const r = sh.ring(u), wa = widthAt(r, y);
          if (wa >= 0 && y < r[7][1]) { x = Math.sign(x) * Math.max(0, wa - 0.002); lx = Math.sign(x) * out; lz = 0; }
          else { const yt = topAt(r, Math.abs(x)); if (Number.isFinite(yt)) { y = yt; ly = out; lz = 0; } }
        }
        const P0 = B.v(x + lx, y + ly, zc(u) + lz);
        row.push(P0);
      }
      ids.push(row);
    }
    for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) {
      const a = ids[j][i], P = B.p;
      B.quad(a, ids[j][i + 1], ids[j + 1][i + 1], ids[j + 1][i], m, [P[3 * a], P[3 * a + 1] - H2, P[3 * a + 2]]);
    }
  };
  // 平らな板 (荷台の車の後ろ)
  const flat = (cx: number, cy: number, w: number, h: number, z: number, dz: 1 | -1, m: Mat) => {
    const a = B.v(cx - w / 2, cy - h / 2, z), b = B.v(cx + w / 2, cy - h / 2, z), d = B.v(cx + w / 2, cy + h / 2, z), e = B.v(cx - w / 2, cy + h / 2, z);
    B.quad(a, b, d, e, m, [0, 0, dz]);
  };

  // 前照灯とウインカー
  const hd = c.head, W2 = c.W / 2;
  const hx = W2 - 0.07 - hd.w / 2;
  for (const s of [-1, 1]) {
    patch(s * hx, hd.y, hd.w, hd.h, true, HEAD, hd.shape === 'round');
    const aw = Math.min(hd.w * 0.55, 0.18);
    patch(s * (hx + (hd.w - aw) / 2), hd.y - hd.h / 2 - 0.04, aw, 0.045, true, s < 0 ? AMB_L : AMB_R);
  }
  // 尾灯
  const tl = c.tail;
  if (c.bed) {
    const zb = L / 2 + 0.002, tx = W2 - 0.06 - tl.w / 2;
    for (const s of [-1, 1]) {
      flat(s * tx, tl.y, tl.w, tl.h, zb, 1, TAIL);
      flat(s * (tx - tl.w / 2 - 0.07), tl.y, 0.1, tl.h * 0.8, zb, 1, s < 0 ? AMB_L : AMB_R);
    }
  } else {
    const shapes: [number, number, number][] = [];       // x, w, h
    const tx = W2 - (tl.shape === 'v' ? 0.04 : 0.06) - (tl.shape === 'bar' ? 0.16 : tl.w / 2);
    if (tl.shape === 'bar') { shapes.push([-tx, 0.32, tl.h], [tx, 0.32, tl.h]); patch(0, tl.y, tl.w, tl.h * 0.45, false, TAIL); }
    else shapes.push([-tx, tl.w, tl.h], [tx, tl.w, tl.h]);
    for (const [x, w, h] of shapes) {
      patch(x, tl.y, w, h, false, TAIL);
      const aw = Math.min(w * 0.7, 0.16);
      patch(x + Math.sign(x) * (w - aw) / 2, tl.y - h / 2 - 0.04, aw, 0.045, false, x < 0 ? AMB_L : AMB_R);
    }
  }

  // ---- 荷台 ----
  if (c.bed) {
    const bd = c.bed, cabEnd = sh.u1, hw = W2, alu = c.dualRear ? ALU : PAINT;
    const zf = zc(cabEnd - 0.25), zr = zc(L - 0.12);
    for (const s of [-1, 1]) B.box(s < 0 ? -0.44 : 0.33, s < 0 ? -0.33 : 0.44, bd.frameY, bd.frameY + 0.17, zf, zr, UNDER);
    const sub0 = bd.frameY + 0.17, sub1 = bd.floor - 0.07;
    if (sub1 - sub0 > 0.02 && bd.gate > 0 || bd.box) B.box(-0.46, 0.46, sub0, sub1, zc(bd.u0 + 0.05), zc(bd.u1 - 0.05), UNDER);
    if (bd.box) {
      B.box(-hw, hw, bd.floor - 0.07, bd.box, zc(bd.u0), zc(bd.u1), CARGO);
      if (near) {
        B.box(-hw - 0.006, hw + 0.006, bd.floor - 0.08, bd.floor + 0.05, zc(bd.u0 + 0.01), zc(bd.u1 + 0.004), ALU);
        flat(0, (bd.floor + bd.box) / 2, 0.025, bd.box - bd.floor - 0.1, L / 2 + 0.006, 1, TRIM);
      }
    } else if (bd.gate <= 0) {
      // トラクタ: 連結器 (第五輪) とその台、後輪の泥よけ
      const ku = c.trailer?.kingU ?? (bd.u0 + bd.u1) / 2;
      B.box(-0.62, 0.62, bd.floor - 0.12, bd.floor, zc(ku - 0.6), zc(ku + 0.5), TRIM);
      B.box(-0.45, 0.45, sub0, bd.floor - 0.12, zc(ku - 0.55), zc(ku + 0.45), UNDER);
      B.box(-0.5, 0.5, sub0 - 0.02, sub0 + 0.04, zc(bd.u0), zc(bd.u0 + 0.7), TRIM);
      const ua = c.ovF + c.wb, xc = W2 - 1.05 * c.tireW - 0.02, yf = c.tireR * 2 + 0.06;
      for (const s of [-1, 1]) B.box(s < 0 ? -xc - c.tireW * 1.2 : xc - c.tireW * 1.2, s < 0 ? -xc + c.tireW * 1.2 : xc + c.tireW * 1.2, yf, yf + 0.04, zc(ua - c.tireR - 0.1), zc(ua + c.tireR + 0.1), UNDER);
    } else {
      B.box(-hw, hw, bd.floor - 0.07, bd.floor, zc(bd.u0), zc(bd.u1), FLOOR);
      const g1 = bd.floor + bd.gate, t = 0.035;
      B.box(-hw, -hw + t, bd.floor, g1, zc(bd.u0), zc(bd.u1), alu);
      B.box(hw - t, hw, bd.floor, g1, zc(bd.u0), zc(bd.u1), alu);
      B.box(-hw + t, hw - t, bd.floor, g1, zc(bd.u1 - t), zc(bd.u1), alu);
      B.box(-hw + t, hw - t, bd.floor, g1, zc(bd.u0), zc(bd.u0 + t), alu);
      // 鳥居 (キャブを守る枠)
      const top = Math.max(...c.top.map((p) => p[1])) - 0.06;
      const fz0 = zc(bd.u0), fz1 = zc(bd.u0 + 0.05);
      for (const s of [-1, 1]) B.box(s < 0 ? -hw : hw - 0.05, s < 0 ? -hw + 0.05 : hw, g1, top, fz0, fz1, TRIM);
      B.box(-hw, hw, top - 0.05, top, fz0, fz1, TRIM);
      if (lod < 2) for (let k = 1; k <= 3; k++) { const x = -hw + (2 * hw * k) / 4; B.box(x - 0.012, x + 0.012, g1, top, fz0 + 0.01, fz1 - 0.01, TRIM); }
    }
    // 後ろのバーと尾灯の台
    const yBar = tl.y - tl.h / 2;
    B.box(-hw + 0.05, hw - 0.05, yBar - 0.12, yBar - 0.04, zc(L - 0.12), zc(L - 0.02), TRIM);
    const tx = W2 - 0.06 - tl.w / 2;
    for (const s of [-1, 1]) B.box(s * tx - tl.w / 2 - 0.14 * (s > 0 ? 1 : 0) - 0.02, s * tx + tl.w / 2 + 0.14 * (s < 0 ? 1 : 0) + 0.02, tl.y - tl.h / 2 - 0.03, tl.y + tl.h / 2 + 0.03, zc(L - 0.1), zc(L), TRIM);
    if (near) {
      flat(0, yBar - 0.08 + 0.13, 0.33, 0.165, L / 2 + 0.004, 1, plateMat(c));
      // 燃料タンク
      B.box(hw - 0.38, hw - 0.08, bd.frameY - 0.22, bd.frameY + 0.02, zc(cabEnd + 0.2), zc(cabEnd + 0.75), ALU);
    }
  }

  // ---- 細部 (近く) ----
  if (near) {
    const b0 = c.bottom[0][1];
    const faceCar = sh.tags.some((t) => t.seg === 'face');
    const inner = hx - hd.w / 2 - 0.04;
    if (faceCar) {
      B.box(-W2 - 0.01, W2 + 0.01, b0 - 0.07, b0 + 0.13, zc(-0.01), zc(0.09), TRIM);
      if (!c.bus) patch(0, hd.y + hd.h / 2 + 0.14, c.W * 0.55, 0.2, true, GRILLE, false, 0.008);
    } else {
      if (inner > 0.12) patch(0, hd.y, inner * 2, hd.h * 0.8, true, GRILLE, false, 0.008);
      patch(0, b0 + 0.13, c.W * 0.55, 0.15, true, GRILLE, false, 0.008, 0.2);
    }
    patch(0, faceCar ? hd.y : b0 + 0.13, 0.33, 0.165, true, plateMat(c), false, 0.014, 0.2);
    if (!c.bed) {
      const be = c.bottom[c.bottom.length - 1][1];
      patch(0, Math.max(be + 0.12, tl.y - tl.h / 2 - 0.13), 0.33, 0.165, false, plateMat(c), false, 0.01);
    }
    // ミラー
    for (const s of [-1, 1]) {
      if (c.bus) {
        // 前へ張り出したミラー (腕と鏡)
        const xo = W2 + 0.02;
        B.box(s < 0 ? -xo - 0.1 : W2 - 0.06, s < 0 ? -W2 + 0.06 : xo + 0.1, 2.38, 2.43, zc(-0.03), zc(0.3), TRIM);
        B.box(s < 0 ? -xo - 0.12 : xo, s < 0 ? -xo : xo + 0.12, 1.95, 2.38, zc(-0.05), zc(0.03), TRIM);
      } else if (faceCar) {
        const x0 = W2 + 0.08, y0 = interp(c.belt, 0.3) + 0.12;
        B.box(s < 0 ? -x0 - 0.06 : x0, s < 0 ? -x0 : x0 + 0.06, y0, y0 + 0.32, zc(0.22), zc(0.3), TRIM);
        B.box(s < 0 ? -x0 : W2 - 0.02, s < 0 ? -W2 + 0.02 : x0, y0 + 0.14, y0 + 0.17, zc(0.24), zc(0.28), TRIM);
      } else {
        const u = sh.uGF + 0.2, y0 = interp(c.belt, u) + 0.04, hwu = sh.hw(u);
        B.box(s < 0 ? -hwu - 0.13 : hwu - 0.03, s < 0 ? -hwu + 0.03 : hwu + 0.13, y0, y0 + 0.11, zc(u - 0.05), zc(u + 0.07), PAINT);
      }
    }
    // ドアの線
    for (const [pu, pw] of c.pillars) for (const s of [-1, 1]) {
      const u = pu - pw / 2 - 0.02, r = sh.ring(u), y0 = r[4][1] + 0.03, y1 = r[7][1] - 0.01, x = s * (r[5][0] + 0.003);
      if (y1 - y0 < 0.1) continue;
      const a = B.v(x, y0, zc(u) - 0.006), b = B.v(x, y0, zc(u) + 0.006), d = B.v(x, y1, zc(u) + 0.006), e = B.v(x, y1, zc(u) - 0.006);
      B.quad(a, b, d, e, TRIM, [s, 0, 0]);
    }
    // ルーフレール・行灯
    const roofEnd = sh.uGR ?? sh.uRear;
    const yRoof = Math.min(...[0.3, 0.5, 0.7].map((f) => sh.span(sh.uRoof + (roofEnd - sh.uRoof) * f)![1]));
    if (c.roofItem === 'rails') {
      const u0 = sh.uRoof + 0.12, u1 = roofEnd - 0.08, gx = sh.hw((u0 + u1) / 2) * c.roofW - 0.12;
      for (const s of [-1, 1]) B.box(s * gx - 0.022, s * gx + 0.022, yRoof - 0.03, yRoof + 0.045, zc(u0), zc(u1), TRIM);
    } else if (c.roofItem === 'andon') {
      const u0 = sh.uRoof + 0.35;
      B.box(-0.2, 0.2, yRoof - 0.02, yRoof + 0.15, zc(u0), zc(u0 + 0.12), ANDON);
    }
  } else if (c.roofItem === 'andon') {
    const roofEnd = sh.uGR ?? sh.uRear, yRoof = sh.span((sh.uRoof + roofEnd) / 2)![1], u0 = sh.uRoof + 0.35;
    B.box(-0.2, 0.2, yRoof - 0.02, yRoof + 0.15, zc(u0), zc(u0 + 0.12), ANDON);
  }

  // ---- バス: 左側の扉・行先表示・冷房装置 ----
  if (c.bus) {
    if (lod < 2) {
      for (const [u0, u1] of [[0.45, 1.45], [4.9, 6.0]]) {
        B.box(-W2 - 0.012, -W2 + 0.03, 0.34, c.winTop! - 0.02, zc(u0), zc(u1), GLASS);
        const um = (u0 + u1) / 2;
        B.box(-W2 - 0.018, -W2, 0.34, c.winTop! - 0.02, zc(um - 0.015), zc(um + 0.015), TRIM);
        for (const ue of [u0, u1]) B.box(-W2 - 0.016, -W2, 0.34, c.winTop!, zc(ue - 0.03), zc(ue + 0.03), TRIM);
      }
      patch(0, 2.73, 1.55, 0.25, true, GRILLE, false, 0.012);
      patch(0, 2.73, 1.15, 0.11, true, DEST, false, 0.02);
    }
    const ru = 3.2, rl = 2.6;
    B.box(-0.85, 0.85, c.H - 0.02, c.H + 0.12, zc(ru), zc(ru + rl), ROOFBOX);
  }

  // ---- 遠く: タイヤを焼き込む ----
  if (lod === 2) {
    for (const w of wheelSlots(c)) {
      const x0 = Math.abs(w.x) - w.w / 2, s = Math.sign(w.x);
      B.box(s < 0 ? -x0 - w.w : x0, s < 0 ? -x0 : x0 + w.w, 0, w.r * 2, zc(w.u) - w.r * 0.85, zc(w.u) + w.r * 0.85, TIRE);
    }
  }
  return B.build();
}

/**
 * セミトレーラー (バン型・3 軸)。原点はトレーラーの真ん中の地面、前が −z。
 * 箱は塗装 (インスタンスの色)、角の柱・上下の縁はアルミ。下にフレーム・支え脚・横の巻き込み防止・泥よけ・後ろのバンパーと尾灯。
 */
export function buildTrailerGeometry(c: CarSpec, lod: Lod): THREE.BufferGeometry {
  const t = c.trailer!, B = new Builder(), len = t.len, W2 = c.W / 2, zt = (u: number) => u - len / 2;
  const fl = t.floor, top = t.top, near = lod === 0;
  // 箱
  B.box(-W2, W2, fl, top, zt(0), zt(len), PAINT);
  if (lod < 2) {
    const e = 0.012;
    for (const s of [-1, 1]) {
      const x0 = s < 0 ? -W2 - e : W2 - 0.04, x1 = s < 0 ? -W2 + 0.04 : W2 + e;
      for (const [u0, u1] of [[0, 0.07], [len - 0.07, len]]) B.box(x0, x1, fl, top, zt(u0) - (u0 === 0 ? e : 0), zt(u1) + (u1 === len ? e : 0), ALU);
      B.box(x0, x1, top - 0.07, top + e, zt(0), zt(len), ALU);
      B.box(x0, x1, fl - 0.03, fl + 0.13, zt(0), zt(len), ALU);
    }
    // 後ろの扉: 合わせ目と 錠の棒
    const zb = len / 2 + e;
    B.box(-0.012, 0.012, fl + 0.05, top - 0.08, zb - 0.004, zb + 0.004, TRIM);
    if (near) for (const x of [-0.85, -0.3, 0.3, 0.85]) B.box(x - 0.015, x + 0.015, fl + 0.1, top - 0.12, zb, zb + 0.03, ALU);
  }
  // フレーム・車軸の台
  for (const s of [-1, 1]) B.box(s < 0 ? -0.56 : 0.4, s < 0 ? -0.4 : 0.56, fl - 0.34, fl, zt(0.5), zt(len - 0.2), UNDER);
  const a0 = t.axles[0], a1 = t.axles[t.axles.length - 1];
  B.box(-0.62, 0.62, t.tireR, fl - 0.3, zt(a0 - 0.35), zt(a1 + 0.35), UNDER);
  // 支え脚 (上げた状態)
  for (const s of [-1, 1]) {
    B.box(s * 0.85 - 0.05, s * 0.85 + 0.05, 0.32, fl - 0.3, zt(3.15), zt(3.25), TRIM);
    B.box(s * 0.85 - 0.12, s * 0.85 + 0.12, 0.28, 0.32, zt(3.08), zt(3.32), TRIM);
  }
  // 後ろのバンパー (突入防止) と 尾灯の台
  B.box(-W2 + 0.15, W2 - 0.15, 0.42, 0.58, zt(len - 0.16), zt(len - 0.04), TRIM);
  B.box(-W2 + 0.05, W2 - 0.05, fl - 0.44, fl - 0.16, zt(len - 0.12), zt(len), TRIM);
  const zl = len / 2 + 0.003, ly = fl - 0.3;
  const flat = (cx: number, cy: number, w: number, h: number, m: Mat) => {
    const a = B.v(cx - w / 2, cy - h / 2, zl), b = B.v(cx + w / 2, cy - h / 2, zl), d = B.v(cx + w / 2, cy + h / 2, zl), e = B.v(cx - w / 2, cy + h / 2, zl);
    B.quad(a, b, d, e, m, [0, 0, 1]);
  };
  for (const s of [-1, 1]) {
    flat(s * (W2 - 0.25), ly, 0.3, 0.14, TAIL);
    flat(s * (W2 - 0.5), ly, 0.14, 0.14, s < 0 ? AMB_L : AMB_R);
  }
  if (lod < 2) {
    // 横の巻き込み防止の棒・泥よけ
    const xg = W2 - 0.1, ug0 = 4.0, ug1 = a0 - t.tireR - 0.35;
    for (const s of [-1, 1]) {
      for (const y of [0.45, 0.72]) B.box(s < 0 ? -xg - 0.03 : xg, s < 0 ? -xg : xg + 0.03, y, y + 0.07, zt(ug0), zt(ug1), ALU);
      const xc = W2 - 1.05 * t.tireW - 0.02, yf = t.tireR * 2 + 0.05;
      B.box(s < 0 ? -xc - t.tireW * 1.15 : xc - t.tireW * 1.15, s < 0 ? -xc + t.tireW * 1.15 : xc + t.tireW * 1.15, yf, yf + 0.04, zt(a0 - t.tireR - 0.08), zt(a1 + t.tireR + 0.08), UNDER);
      B.box(s < 0 ? -xc - t.tireW * 1.1 : xc - t.tireW * 1.1, s < 0 ? -xc + t.tireW * 1.1 : xc + t.tireW * 1.1, 0.2, yf, zt(a1 + t.tireR + 0.1), zt(a1 + t.tireR + 0.13), TRIM);
    }
  }
  if (near) {
    flat(0, ly, 0.33, 0.165, PLATE_W);
    // 横の側方灯 (橙)
    for (let u = 1.0; u < len - 0.5; u += 2.4) for (const s of [-1, 1]) B.box(s < 0 ? -W2 - 0.025 : W2 + 0.005, s < 0 ? -W2 - 0.005 : W2 + 0.025, fl - 0.02, fl + 0.03, zt(u), zt(u + 0.07), MARKER);
  }
  if (lod < 2) {
    // 上の隅の車幅灯 (前は橙、後ろは赤)
    for (const s of [-1, 1]) for (const x of [s * (W2 - 0.22), s * (W2 - 0.55)]) {
      B.box(x - 0.09, x + 0.09, top - 0.14, top - 0.04, zt(len), zt(len) + 0.015, MARKER_R);
      B.box(x - 0.09, x + 0.09, top - 0.14, top - 0.04, zt(0) - 0.015, zt(0), MARKER);
    }
    if (!near) for (let u = 1.0; u < len - 0.5; u += 4.8) for (const s of [-1, 1]) B.box(s < 0 ? -W2 - 0.025 : W2 + 0.005, s < 0 ? -W2 - 0.005 : W2 + 0.025, fl - 0.02, fl + 0.03, zt(u), zt(u + 0.07), MARKER);
  }
  if (lod === 2) for (const w of trailerWheelSlots(c)) {
    const x0 = Math.abs(w.x) - w.w / 2, s = Math.sign(w.x);
    B.box(s < 0 ? -x0 - w.w : x0, s < 0 ? -x0 : x0 + w.w, 0, w.r * 2, zt(w.u) - w.r * 0.85, zt(w.u) + w.r * 0.85, TIRE);
  }
  return B.build();
}

/**
 * バス停 (標柱 + 時刻表。shelter = 屋根つきの待合所とベンチ)。原点は標柱の根元 (歩道の上)、前 (−z) がバスの進む向き、
 * 車道は +x の側。
 */
export function buildBusStopGeometry(shelter: boolean): THREE.BufferGeometry {
  const B = new Builder();
  const POLE = mat(0x8a8f96, 0.4, 0.6), RING = mat(0x1f5fa8, 0.5), WHITE = mat(0xf0f0ea, 0.6), BASE = mat(0x9a9a94, 0.9);
  const ROOF = mat(0x6d7378, 0.5, 0.4), BENCH = mat(0x7a5a3c, 0.7), FRAME = mat(0x3a3d40, 0.5, 0.4);
  B.box(-0.25, 0.25, 0, 0.14, -0.25, 0.25, BASE);
  B.box(-0.03, 0.03, 0.14, 2.45, -0.03, 0.03, POLE);
  // 丸い板 (両面)
  const disc = (r: number, y: number, z: number, m: Mat, nz: number) => {
    const n = 18, ctr = B.v(0, y, z);
    for (let k = 0; k < n; k++) {
      const a0 = (2 * Math.PI * k) / n, a1 = (2 * Math.PI * (k + 1)) / n;
      B.tri(ctr, B.v(r * Math.cos(a0), y + r * Math.sin(a0), z), B.v(r * Math.cos(a1), y + r * Math.sin(a1), z), m, [0, 0, nz]);
    }
  };
  for (const nz of [-1, 1]) { disc(0.27, 2.2, nz * 0.035, RING, nz); disc(0.2, 2.2, nz * 0.04, WHITE, nz); }
  B.box(-0.2, 0.2, 1.25, 1.8, 0.03, 0.09, WHITE);
  B.box(-0.22, 0.22, 1.23, 1.82, 0.025, 0.035, FRAME);
  if (shelter) {
    // 待合所: 標柱の後ろ (バスの扉のあたり)、車道から離れた側
    const x0 = -1.9, x1 = -0.55, z0 = 0.6, z1 = 3.8;
    B.box(x0, x1 + 0.15, 2.35, 2.45, z0 - 0.1, z1 + 0.1, ROOF);
    for (const z of [z0, z1]) B.box(x0, x0 + 0.08, 0, 2.35, z - 0.04, z + 0.04, FRAME);
    B.box(x0 + 0.02, x0 + 0.05, 0.3, 2.2, z0, z1, GLASS);
    B.box(x0 + 0.1, x0 + 0.5, 0.42, 0.47, z0 + 0.3, z1 - 0.3, BENCH);
    for (const z of [z0 + 0.5, z1 - 0.5]) B.box(x0 + 0.25, x0 + 0.33, 0, 0.42, z - 0.04, z + 0.04, FRAME);
  }
  return B.build();
}

/** タイヤ 1 本 (車軸が x、半径 1、幅 1、外側が +x)。ホイールは 5 本スポーク */
export function buildWheelGeometry(lod: 0 | 1): THREE.BufferGeometry {
  const B = new Builder(), n = lod === 0 ? 20 : 10;
  const prof: [number, number][] = [[-0.5, 0.6], [-0.5, 0.88], [-0.42, 0.99], [0.42, 0.99], [0.5, 0.88], [0.5, 0.64], [0.44, 0.6]];
  const ring: number[][] = [];
  for (let k = 0; k < n; k++) {
    const a = (2 * Math.PI * k) / n, ca = Math.cos(a), sa = Math.sin(a);
    ring.push(prof.map(([x, r]) => B.v(x, r * ca, r * sa)));
  }
  const P = B.p;
  for (let k = 0; k < n; k++) {
    const A = ring[k], Bq = ring[(k + 1) % n];
    for (let i = 0; i + 1 < prof.length; i++) B.quad(A[i], A[i + 1], Bq[i + 1], Bq[i], i === prof.length - 2 ? RIM_DARK : TIRE, [P[3 * A[i]], P[3 * A[i] + 1], P[3 * A[i] + 2]]);
  }
  // ホイールの面 (少し奥) と内側のふた
  const hub = B.v(0.42, 0, 0), back = B.v(-0.5, 0, 0);
  for (let k = 0; k < n; k++) {
    const a0 = (2 * Math.PI * k) / n, a1 = (2 * Math.PI * (k + 1)) / n;
    const spoke = lod === 0 ? Math.floor((k * 5 * 2) / n) % 2 === 0 : true;
    const p0 = B.v(0.4, 0.6 * Math.cos(a0), 0.6 * Math.sin(a0)), p1 = B.v(0.4, 0.6 * Math.cos(a1), 0.6 * Math.sin(a1));
    B.tri(hub, p0, p1, spoke ? RIM : RIM_DARK, [1, 0, 0]);
    B.quad(ring[k][6], ring[(k + 1) % n][6], p1, p0, RIM_DARK, [1, 0, 0]);
    B.tri(back, ring[k][0], ring[(k + 1) % n][0], RIM_DARK, [-1, 0, 0]);
  }
  return B.build();
}

/**
 * 車の材質。MeshStandardMaterial に
 *  - 頂点の surf (塗装の割合, 灯火の番号, 粗さ, 金属感) と
 *  - インスタンスの lampOn (前照灯, 尾灯, 左ウインカー, 右ウインカー の明るさ)
 * を足す。塗装の色は instanceColor。
 */
export function carMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.2 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 surf;\nattribute vec4 lampOn;\nvarying vec3 vLampE;\nvarying vec2 vRM;')
      .replace('#include <color_vertex>', `
        vColor = color;
        #ifdef USE_INSTANCING_COLOR
          vColor *= mix(vec3(1.0), instanceColor, surf.x);
        #endif
        float lv = surf.y < 0.5 ? 0.0 : surf.y < 1.5 ? lampOn.x : surf.y < 2.5 ? lampOn.y : surf.y < 3.5 ? lampOn.z : lampOn.w;
        vLampE = color * lv;
        vRM = surf.zw;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLampE;\nvarying vec2 vRM;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vRM.x;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vRM.y;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vLampE;');
  };
  m.customProgramCacheKey = () => 'traffic-car-v1';
  return m;
}

/**
 * 潮見の「平らな場所」(M2): 高速の PA・SA、峠の頂上の駐車場、灯台の展望駐車場、コンテナヤード、漁港の岸壁と防波堤。
 * どれも多角形 + 高さの平面 (Pad) で表し、地形の造成・路面の高さ・描画・ミニマップで共通に使う。
 * three.js に依存しない。
 */
import { segProject, sstep, type P2 } from '../geom';
import type { Road, RoadNetwork } from '../roads';
import { coastZ, naturalHeight, type TownLayout } from './layout';

export type PadKind = 'pa' | 'sa' | 'parking' | 'yard' | 'quay' | 'breakwater';

export interface Pad {
  id: string;
  name: string;
  kind: PadKind;
  /** 外周 (上から見た多角形。向きは問わない) */
  poly: P2[];
  /** 高さ h = h0 + gx (x - x0) + gz (z - z0) (edge がない時) */
  x0: number; z0: number; h0: number; gx: number; gz: number;
  /** 道路沿いの場所: 舗装端の線 (点と高さ)。高さは最寄りの点の舗装端の高さ (道路の縦断に沿い、横は水平) */
  edge?: { x: number[]; z: number[]; h: number[] };
  surface: 'asphalt' | 'concrete';
  /** 海の中の構造物 (防波堤): 地形を造成せず、縁から海底まで壁を立てる */
  standalone: boolean;
  /** 岸壁の辺 (poly[k]→poly[k+1]): ここには法面を付けず、垂直の壁にする */
  quay: number[];
  /** 車止め・パラペットを置く辺 (当たり判定つき) と高さ */
  fence: { edge: number; height: number }[];
  /** 接している道路 (この側のガードレールを外す) */
  road?: Road; side?: number; i0?: number; i1?: number;
  bbox: [number, number, number, number];
}

/** PA・SA の中の島 (縁石で囲った植え込み。本線と駐車場を分ける)。高さは下の pad に合わせる */
export interface Island { poly: P2[] }

export interface Sites {
  pads: Pad[];
  islands: Island[];
  /** 灯台の位置 (地形ができてから高さを決める)。灯台のない地図は なし */
  lighthouse?: P2;
}

/** 舗装端の線に沿った高さと勾配 (点に最も近い区間へ射影) */
function follow(e: NonNullable<Pad['edge']>, x: number, z: number, g?: { gx: number; gz: number }) {
  const n = e.x.length;
  let k = 0, d = Infinity;
  for (let i = 0; i < n; i++) { const dd = (e.x[i] - x) ** 2 + (e.z[i] - z) ** 2; if (dd < d) { d = dd; k = i; } }
  let best = { t: 0, a: k, b: k, d: Infinity };
  for (const a of [k - 1, k]) {
    const b = a + 1; if (a < 0 || b >= n) continue;
    const pr = segProject(x, z, e.x[a], e.z[a], e.x[b], e.z[b]);
    if (pr.d < best.d) best = { t: pr.t, a, b, d: pr.d };
  }
  if (g) {
    const L = Math.hypot(e.x[best.b] - e.x[best.a], e.z[best.b] - e.z[best.a]);
    const gr = L > 1e-6 ? (e.h[best.b] - e.h[best.a]) / L : 0;
    g.gx = L > 1e-6 ? gr * (e.x[best.b] - e.x[best.a]) / L : 0; g.gz = L > 1e-6 ? gr * (e.z[best.b] - e.z[best.a]) / L : 0;
  }
  return e.h[best.a] + (e.h[best.b] - e.h[best.a]) * best.t;
}

export const padH = (p: Pad, x: number, z: number) => p.edge ? follow(p.edge, x, z) : p.h0 + p.gx * (x - p.x0) + p.gz * (z - p.z0);
/** 高さと勾配 (物理用) */
export function padGround(p: Pad, x: number, z: number, g: { gx: number; gz: number }) {
  if (p.edge) return follow(p.edge, x, z, g);
  g.gx = p.gx; g.gz = p.gz;
  return p.h0 + p.gx * (x - p.x0) + p.gz * (z - p.z0);
}

export function inPoly(poly: P2[], x: number, z: number) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function padContains(p: Pad, x: number, z: number) {
  const b = p.bbox;
  return x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3] && inPoly(p.poly, x, z);
}

/** 外周までの距離と、いちばん近い辺 */
export function polyEdgeDist(poly: P2[], x: number, z: number) {
  let d = Infinity, edge = 0;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k], b = poly[(k + 1) % poly.length];
    const pr = segProject(x, z, a[0], a[1], b[0], b[1]);
    if (pr.d < d) { d = pr.d; edge = k; }
  }
  return { d, edge };
}

function bboxOf(poly: P2[], m = 0): [number, number, number, number] {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of poly) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
  return [x0 - m, z0 - m, x1 + m, z1 + m];
}

/** 道路沿いの点群に「道路方向にだけ傾き、横は水平」の平面を当てはめる (横方向の当てはめは点が一直線で不安定なため) */
function fitAlong(pts: [number, number, number][]) {
  const n = pts.length, a = pts[0], b = pts[n - 1];
  let ux = b[0] - a[0], uz = b[1] - a[1]; const l = Math.hypot(ux, uz) || 1; ux /= l; uz /= l;
  let mx = 0, mz = 0, mh = 0;
  for (const [x, z, h] of pts) { mx += x / n; mz += z / n; mh += h / n; }
  let suu = 0, suh = 0;
  for (const [x, z, h] of pts) { const u = (x - mx) * ux + (z - mz) * uz; suu += u * u; suh += u * (h - mh); }
  const g = suu > 1e-9 ? suh / suu : 0;
  return { x0: mx, z0: mz, h0: mh, gx: g * ux, gz: g * uz };
}


export function makePad(base: Omit<Pad, 'bbox' | 'x0' | 'z0' | 'h0' | 'gx' | 'gz' | 'edge'>, plane: { x0: number; z0: number; h0: number; gx: number; gz: number }, edgeH?: [number, number, number][]): Pad {
  const edge = edgeH ? { x: edgeH.map((p) => p[0]), z: edgeH.map((p) => p[1]), h: edgeH.map((p) => p[2]) } : undefined;
  return { ...base, ...plane, edge, bbox: bboxOf(base.poly) };
}

/** 道路の横に沿った帯 (s0..s1、舗装端から o0..o1 m)。外周と、道路側の舗装端の高さ */
function strip(r: Road, i0: number, i1: number, side: number, o0: (i: number) => number, o1: (i: number) => number) {
  const near: P2[] = [], far: P2[] = [], edgeH: [number, number, number][] = [];
  for (let i = i0; i <= i1; i++) {
    const nx = -r.tz[i] * side, nz = r.tx[i] * side, a = r.hw + o0(i), b = r.hw + o1(i);
    near.push([r.x[i] + nx * a, r.z[i] + nz * a]);
    far.push([r.x[i] + nx * b, r.z[i] + nz * b]);
    edgeH.push([r.x[i] + nx * r.hw, r.z[i] + nz * r.hw, r.surfaceH(i, 0, side * r.hw)]);
  }
  return { poly: [...near, ...far.reverse()] as P2[], edgeH };
}

const idxAtX = (r: Road, x: number) => { let b = 0, d = Infinity; for (let i = 0; i < r.n; i++) { const e = Math.abs(r.x[i] - x); if (e < d) { d = e; b = i; } } return b; };
const idxAtS = (r: Road, s: number) => { let i = 0; while (i < r.n - 1 && r.s[i] < s) i++; return i; };

/** 帯の中に、他の道路 (自分の別の区間を含む) が入っていないか */
function clearOf(net: RoadNetwork, r: Road, i0: number, i1: number, poly: P2[], margin: number) {
  const b = bboxOf(poly);
  for (let x = b[0]; x <= b[2]; x += 4) for (let z = b[1]; z <= b[3]; z += 4) {
    if (!inPoly(poly, x, z)) continue;
    let bad = false;
    net.forEachNear(x, z, net.maxHw + margin, (o, k, _t, d) => {
      if (o.type === 'railway' && d > o.hw + margin) return;
      if (o === r && k >= i0 - 3 && k <= i1 + 3) return;
      if (d <= o.hw + margin) bad = true;
    });
    if (bad) return false;
  }
  return true;
}

export function planSites(layout: TownLayout, net: RoadNetwork): Sites {
  const pads: Pad[] = [], islands: Island[] = [];
  const road = (id: string) => net.roads.find((r) => r.id === id)!;

  // ---- 高速の PA (東行き = 北側) と SA (西行き = 南側) ----
  {
    const exp = road('exp');
    for (const [id, name, kind, x, side, len, depth] of [['pa', '湾岸PA', 'pa', -1720, -1, 220, 40], ['sa', '湾岸SA', 'sa', 1690, 1, 260, 52]] as const) {
      const ic = idxAtX(exp, x), i0 = idxAtS(exp, exp.s[ic] - len / 2), i1 = idxAtS(exp, exp.s[ic] + len / 2);
      // 両端 45 m は本線からのすりつけ (奥行きが 0 → depth)
      const taper = (i: number) => { const s = exp.s[i]; return depth * Math.min(sstep(exp.s[i0], exp.s[i0] + 45, s), 1 - sstep(exp.s[i1] - 45, exp.s[i1], s)); };
      const { poly, edgeH } = strip(exp, i0, i1, side, () => 0, (i) => Math.max(0.5, taper(i)));
      pads.push(makePad({ id, name, kind, poly, surface: 'asphalt', standalone: false, quay: [], fence: [], road: exp, side, i0, i1 }, fitAlong(edgeH), edgeH));
      // 本線との間の島 (幅 2.5 m、出入口の 60 m ずつは開ける)
      const j0 = idxAtS(exp, exp.s[i0] + 60), j1 = idxAtS(exp, exp.s[i1] - 60);
      const isl = strip(exp, j0, j1, side, () => 1.0, () => 3.5);
      islands.push({ poly: isl.poly });
    }
  }

  // ---- 峠の頂上の駐車場 (道路の横、他の道路にかからない場所を探す) ----
  for (const [id, name] of [['wtouge', '西峠 頂上駐車場'], ['etouge', '東峠 頂上駐車場']] as const) {
    const r = road(id);
    let top = 0; for (let i = 0; i < r.n; i++) if (r.h[i] > r.h[top]) top = i;
    let best: { score: number; i0: number; i1: number; side: number; poly: P2[]; edgeH: [number, number, number][] } | null = null;
    for (let ds = -240; ds <= 240; ds += 12) for (const side of [-1, 1]) {
      const i0 = idxAtS(r, r.s[top] + ds - 30), i1 = idxAtS(r, r.s[top] + ds + 30);
      if (i1 - i0 < 10) continue;
      // カーブの外側は避ける (見通し)。曲率が大きい所は除く
      const turn = Math.abs(Math.atan2(r.tx[i0] * r.tz[i1] - r.tz[i0] * r.tx[i1], r.tx[i0] * r.tx[i1] + r.tz[i0] * r.tz[i1]));
      if (turn > 0.5) continue;
      const taper = (i: number) => 24 * Math.min(sstep(r.s[i0], r.s[i0] + 12, r.s[i]), 1 - sstep(r.s[i1] - 12, r.s[i1], r.s[i]));
      const { poly, edgeH } = strip(r, i0, i1, side, () => 0, (i) => Math.max(0.5, taper(i)));
      if (!clearOf(net, r, i0, i1, poly, 4)) continue;
      // 造成の少ない側 (自然地形と路面の差)
      let cost = 0; for (const [x, z] of poly) cost += Math.abs(naturalHeight(x, z) - r.h[top]);
      const score = cost / poly.length + Math.abs(ds) * 0.02;
      if (!best || score < best.score) best = { score, i0, i1, side, poly, edgeH };
    }
    if (best) pads.push(makePad({ id: id + '-top', name, kind: 'parking', poly: best.poly, surface: 'asphalt', standalone: false, quay: [], fence: [], road: r, side: best.side, i0: best.i0, i1: best.i1 }, fitAlong(best.edgeH), best.edgeH));
  }

  // ---- 灯台の展望駐車場: 海岸線ロードの西の終点の先 ----
  const coast = road('coast');
  {
    const tx = -coast.tx[0], tz = -coast.tz[0], nx = -tz, nz = tx, ex = coast.x[0], ez = coast.z[0], h = coast.h[0];
    const P = (f: number, o: number): P2 => [ex + tx * f + nx * o, ez + tz * f + nz * o];
    const poly = [P(-1, -coast.hw), P(-1, coast.hw), P(8, 18), P(48, 18), P(48, -18), P(8, -18)];
    pads.push(makePad({ id: 'cape', name: '岬の展望駐車場', kind: 'parking', poly, surface: 'asphalt', standalone: false, quay: [], fence: [{ edge: 3, height: 0.7 }], road: coast }, { x0: ex, z0: ez, h0: h, gx: 0, gz: 0 }));
  }
  // 灯台: 岬の先端 (海岸から 35 m 内側)
  const lighthouse: P2 = [-1800, coastZ(-1800) + 35];

  // ---- コンテナヤード: 海岸線ロードの海側 (x 520〜820)、岸壁は海へ 12 m 張り出す ----
  {
    const i0 = idxAtX(coast, 520), i1 = idxAtX(coast, 820);
    const depth = (i: number) => {
      const x = coast.x[i] - coast.tz[i] * -coast.hw, z = coast.z[i] + coast.tx[i] * -coast.hw;
      return Math.max(20, z - coastZ(x) + 12);
    };
    const { poly, edgeH } = strip(coast, i0, i1, -1, () => 0, depth);
    const n = i1 - i0 + 1;   // poly: 道路側 n 点 → 海側 n 点 (逆順)。海側の辺は n .. 2n-2
    const quay: number[] = []; for (let k = n; k < 2 * n - 1; k++) quay.push(k);
    pads.push(makePad({ id: 'yard', name: 'コンテナヤード', kind: 'yard', poly, surface: 'concrete', standalone: false, quay, fence: quay.map((edge) => ({ edge, height: 0.3 })), road: coast, side: -1, i0, i1 }, fitAlong(edgeH), edgeH));
  }

  // ---- 漁港: 河口の東の岸壁 + 防波堤2本 ----
  {
    const i0 = idxAtX(coast, -350), i1 = idxAtX(coast, -235);
    const depth = (i: number) => {
      const x = coast.x[i], z = coast.z[i] - coast.hw;
      return Math.max(20, z - coastZ(x) + 14);
    };
    const { poly, edgeH } = strip(coast, i0, i1, -1, () => 0, depth);
    const n = i1 - i0 + 1;
    const quay: number[] = []; for (let k = n; k < 2 * n; k++) quay.push(k);   // 海側と川側
    const fish = makePad({ id: 'fishport', name: '潮見漁港', kind: 'quay', poly, surface: 'concrete', standalone: false, quay, fence: [], road: coast, side: -1, i0, i1 }, fitAlong(edgeH), edgeH);
    pads.push(fish);
    // 防波堤: 岸壁の北東の角から北へ 110 m → 西へ 70 m (幅 7 m)。西の岸から北へ 80 m
    const far = poly.slice(n);          // 海側 (東 → 西)
    const ne = far[0], h = padH(fish, ne[0], ne[1]);
    const arm = (pts: P2[], w: number, id: string, outer: number) => {
      for (let k = 0; k < pts.length - 1; k++) {
        const [ax, az] = pts[k], [bx, bz] = pts[k + 1], L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L, vx = -uz, vz = ux;
        const e0 = k === 0 ? 0 : w / 2, e1 = k === pts.length - 2 ? 0 : w / 2;   // 角は重ねる
        const q: P2[] = [[ax - ux * e0 - vx * w / 2, az - uz * e0 - vz * w / 2], [bx + ux * e1 - vx * w / 2, bz + uz * e1 - vz * w / 2], [bx + ux * e1 + vx * w / 2, bz + uz * e1 + vz * w / 2], [ax - ux * e0 + vx * w / 2, az - uz * e0 + vz * w / 2]];
        // 外海側 (北・東) にパラペット
        const fence = [{ edge: outer, height: 1.1 }];
        pads.push(makePad({ id: `${id}-${k}`, name: '防波堤', kind: 'breakwater', poly: q, surface: 'concrete', standalone: true, quay: [0, 1, 2, 3], fence }, { x0: ax, z0: az, h0: h, gx: 0, gz: 0 }));
      }
    };
    arm([[ne[0] - 4, ne[1] + 2], [ne[0] - 4, ne[1] - 110], [ne[0] - 74, ne[1] - 118]], 7, 'bw-e', 2);
    const wx = -440, wz = coastZ(-440) + 6;
    arm([[wx, wz], [wx + 6, wz - 80]], 6, 'bw-w', 0);
  }

  return { pads, islands, lighthouse };
}

/** (x,z) に乗っている pad (なければ null) */
export function padAt(sites: Sites, x: number, z: number): Pad | null {
  for (const p of sites.pads) if (padContains(p, x, z)) return p;
  return null;
}

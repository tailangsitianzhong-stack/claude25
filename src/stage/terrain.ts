/**
 * 地形: 4 m 格子の高さ場。
 *  1) 自然な地形 (8 m で計算して補間)
 *  2) 道路に合わせた大きな整形 (道路の高さとの差を σ=100 m でぼかして足す → 峠は山の鞍部を通る形になる)
 *  3) 道路ごとの切土・盛土 (路肩の外 2 m は路面と同じ高さ、その先は 1:1.5 の法面で元の地形へ)
 *  4) 川の水路
 * three.js に依存しない。
 */
import { BOUNDS, coastZ, naturalHeight, type TownLayout } from './town/layout';
import { RoadNetwork } from './roads';
import { SCALE } from './scale';
import { segProject, sstep } from './geom';

export const enum Ground { Grass = 0, Sand = 1, Lot = 2, River = 3, Verge = 4, Rock = 5, Sea = 6 }

export class Heightfield {
  constructor(readonly x0: number, readonly z0: number, readonly step: number, readonly nx: number, readonly nz: number, readonly h: Float32Array) {}
  sample(x: number, z: number) {
    const fx = Math.min(Math.max((x - this.x0) / this.step, 0), this.nx - 1.001), fz = Math.min(Math.max((z - this.z0) / this.step, 0), this.nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * this.nx + i, h = this.h;
    return (h[k] * (1 - u) + h[k + 1] * u) * (1 - v) + (h[k + this.nx] * (1 - u) + h[k + this.nx + 1] * u) * v;
  }
  /** 勾配 (dh/dx, dh/dz) */
  gradient(x: number, z: number, out: { gx: number; gz: number }) {
    const fx = Math.min(Math.max((x - this.x0) / this.step, 0), this.nx - 1.001), fz = Math.min(Math.max((z - this.z0) / this.step, 0), this.nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * this.nx + i, h = this.h;
    out.gx = ((h[k + 1] - h[k]) * (1 - v) + (h[k + this.nx + 1] - h[k + this.nx]) * v) / this.step;
    out.gz = ((h[k + this.nx] - h[k]) * (1 - u) + (h[k + this.nx + 1] - h[k + 1]) * u) / this.step;
    return out;
  }
}

export interface Terrain {
  hf: Heightfield;
  /** 頂点ごとの地面の種類 (Ground) */
  kind: Uint8Array;
  /** 川の水面 (中心線の各点の高さ) */
  riverLevel: number[];
  stats: { ms: number; maxCut: number; maxFill: number };
}

const STEP = 4;
const BENCH = 2;          // 路肩の外で路面と同じ高さにする幅

export function buildTerrain(layout: TownLayout, net: RoadNetwork): Terrain {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { x0, x1, z0, z1 } = BOUNDS;
  const nx = Math.round((x1 - x0) / STEP) + 1, nz = Math.round((z1 - z0) / STEP) + 1;

  // 1) 自然地形 (8 m)
  const S8 = 8, n8x = Math.round((x1 - x0) / S8) + 1, n8z = Math.round((z1 - z0) / S8) + 1;
  const nat8 = new Float32Array(n8x * n8z);
  for (let j = 0; j < n8z; j++) for (let i = 0; i < n8x; i++) nat8[j * n8x + i] = naturalHeight(x0 + i * S8, z0 + j * S8);
  const natHF = new Heightfield(x0, z0, S8, n8x, n8z, nat8);

  // 2) 大きな整形: 道路の高さ - 自然地形 をガウスでぼかした補正場 (32 m)
  const SF = 32, nfx = Math.ceil((x1 - x0) / SF) + 1, nfz = Math.ceil((z1 - z0) / SF) + 1;
  const sw = new Float32Array(nfx * nfz), swc = new Float32Array(nfx * nfz);
  const SIG = 100, RAD = 300;
  for (const r of net.roads) {
    const every = Math.max(1, Math.round(8 / (r.length / Math.max(1, r.n - 1))));
    for (let i = 0; i < r.n; i += every) {
      const c = r.h[i] - natHF.sample(r.x[i], r.z[i]);
      const ci = (r.x[i] - x0) / SF, cj = (r.z[i] - z0) / SF, rr = RAD / SF;
      for (let j = Math.max(0, Math.ceil(cj - rr)); j <= Math.min(nfz - 1, Math.floor(cj + rr)); j++)
        for (let k = Math.max(0, Math.ceil(ci - rr)); k <= Math.min(nfx - 1, Math.floor(ci + rr)); k++) {
          const d2 = ((k - ci) ** 2 + (j - cj) ** 2) * SF * SF;
          if (d2 > RAD * RAD) continue;
          const w = Math.exp(-d2 / (2 * SIG * SIG));
          sw[j * nfx + k] += w; swc[j * nfx + k] += w * c;
        }
    }
  }
  const field = new Float32Array(nfx * nfz);
  for (let k = 0; k < field.length; k++) field[k] = swc[k] / (sw[k] + 2);
  const fieldHF = new Heightfield(x0, z0, SF, nfx, nfz, field);

  const base = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = x0 + i * STEP, z = z0 + j * STEP;
    const n = natHF.sample(x, z);
    // 海の中は整形しない (海岸線を保つ)
    base[j * nx + i] = n < 0 ? n : Math.max(n < 0.5 ? n : 0.5, n + fieldHF.sample(x, z));
  }

  // 3) 切土・盛土: 頂点ごとに「いちばん強く効く道路」を選ぶ
  const wv = new Float32Array(nx * nz).fill(1), tv = new Float32Array(nx * nz), rv = new Int8Array(nx * nz).fill(-1), dv = new Float32Array(nx * nz).fill(1e9);
  const kind = new Uint8Array(nx * nz);
  let maxCut = 0, maxFill = 0;
  const sortedRoads = [...net.roads].sort((a, b) => b.rank - a.rank);
  for (const r of sortedRoads) {
    const inner = r.hw + SCALE.verge + BENCH;
    for (let s = 0; s < r.n - 1; s++) {
      const ax = r.x[s], az = r.z[s], bx = r.x[s + 1], bz = r.z[s + 1];
      // 法面の長さ: 路面と周りの地形の差 × 1.5 (上限 50 m)
      const mx = (ax + bx) / 2, mz = (az + bz) / 2, nxr = -r.tz[s], nzr = r.tx[s], he = r.h[s];
      let dh = 0;
      for (const o of [-1, 1]) {
        const px = mx + nxr * o * (inner + 12), pz = mz + nzr * o * (inner + 12);
        const fi = Math.round((px - x0) / STEP), fj = Math.round((pz - z0) / STEP);
        if (fi >= 0 && fj >= 0 && fi < nx && fj < nz) dh = Math.max(dh, Math.abs(base[fj * nx + fi] - he));
      }
      const L = Math.min(50, Math.max(4, dh * 1.5)), R = inner + L;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - R - x0) / STEP)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + R - x0) / STEP));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - R - z0) / STEP)), j1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + R - z0) / STEP));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = x0 + i * STEP, z = z0 + j * STEP;
        const pr = segProject(x, z, ax, az, bx, bz);
        if (pr.d > R) continue;
        const off = pr.side * pr.d;
        const hr = r.surfaceH(s, pr.t, off);
        let w: number, tgt: number;
        if (pr.d <= r.hw) { w = 0; tgt = hr - 0.3; }          // 舗装の下 (路面メッシュより少し下)
        else { w = sstep(0, L, pr.d - inner); tgt = hr; }
        const k = j * nx + i;
        // 最も強く効く道路 (同じ強さなら順位の高い道路、さらに同じなら近い区間)
        if (w < wv[k] - 1e-6 || (w <= wv[k] + 1e-6 && (r.rank > rv[k] || (r.rank === rv[k] && pr.d < dv[k])))) { wv[k] = w; tv[k] = tgt; rv[k] = r.rank; dv[k] = pr.d; }
      }
    }
  }
  const h = new Float32Array(nx * nz);
  for (let k = 0; k < h.length; k++) {
    h[k] = wv[k] < 1 ? tv[k] + (base[k] - tv[k]) * wv[k] : base[k];
    if (wv[k] === 0) {
      const d = h[k] - base[k];
      if (d > maxFill) maxFill = d; if (-d > maxCut) maxCut = -d;
    }
  }

  // 4) 川: 水面は下流ほど低く、水路は道路の盛土がない所だけ掘る
  const riverLevel: number[] = [];
  {
    const R = layout.river;
    let lv = Infinity;
    for (let i = 0; i < R.length; i++) {
      lv = Math.min(lv, natHF.sample(R[i][0], R[i][1]) - 1.0);
      riverLevel.push(Math.max(-0.2, lv));
    }
    for (let s = 0; s < R.length - 1; s++) {
      const ax = R[s][0], az = R[s][1], bx = R[s + 1][0], bz = R[s + 1][1], W = 22;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - W - x0) / STEP)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + W - x0) / STEP));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - W - z0) / STEP)), j1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + W - z0) / STEP));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const k = j * nx + i, pr = segProject(x0 + i * STEP, z0 + j * STEP, ax, az, bx, bz);
        if (pr.d > W) continue;
        const lvl = riverLevel[s] + (riverLevel[s + 1] - riverLevel[s]) * pr.t;
        const bed = lvl - 1.8 + 2.6 * sstep(6, W, pr.d) + 0.3;   // 中央は水面下 1.5 m
        const want = Math.min(h[k], bed + (base[k] - bed) * sstep(12, W, pr.d));
        const k2 = wv[k];                                       // 道路の盛土・切土の範囲は掘らない
        h[k] = h[k] + (want - h[k]) * k2;
        if (pr.d < 14 && k2 > 0.5) kind[k] = Ground.River;
      }
    }
  }

  // 5) 地面の種類
  const T = layout.town;
  const lotMask = new Uint8Array(nx * nz);
  for (const l of layout.lots) {
    for (let j = Math.ceil((l.z - z0) / STEP); j <= Math.floor((l.z + l.d - z0) / STEP); j++)
      for (let i = Math.ceil((l.x - x0) / STEP); i <= Math.floor((l.x + l.w - x0) / STEP); i++) if (i >= 0 && j >= 0 && i < nx && j < nz) lotMask[j * nx + i] = 1;
  }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, x = x0 + i * STEP, z = z0 + j * STEP;
    if (kind[k] === Ground.River) continue;
    if (h[k] < -0.2) { kind[k] = Ground.Sea; continue; }
    if (wv[k] === 0) { kind[k] = Ground.Verge; continue; }
    if (lotMask[k] && x > T.x0 && x < T.x1 && z > T.z0 && z < T.z1) { kind[k] = Ground.Lot; continue; }
    if (z - coastZ(x) < 75 && h[k] < 7) { kind[k] = Ground.Sand; continue; }
    const gx = (h[j * nx + Math.min(nx - 1, i + 1)] - h[j * nx + Math.max(0, i - 1)]) / (2 * STEP);
    const gz = (h[Math.min(nz - 1, j + 1) * nx + i] - h[Math.max(0, j - 1) * nx + i]) / (2 * STEP);
    kind[k] = Math.hypot(gx, gz) > 0.85 ? Ground.Rock : Ground.Grass;
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { hf: new Heightfield(x0, z0, STEP, nx, nz, h), kind, riverLevel, stats: { ms: t1 - t0, maxCut, maxFill } };
}

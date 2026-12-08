/**
 * 田畑の区画 (F3)。three.js に依存しない。
 *  - 南の平地を 農道・田舎道・用水の線で切った「ます」に分け、ますを さらに 100 m ほどの「区画」に割る
 *  - 区画ごとに 作物 (田・実った田・野菜の畝・麦・耕した畑・草地) と 畝の向きを 決める
 *  - 2 m 刻みの RGBA に焼く: R = 作物 (0 = なし)、G = 畝の向き (0 = x 方向に長い畝、255 = z 方向)、B = 区画ごとの色の揺れ、A = 255
 *    区画の境は 1 テクセル (2 m) の畦 (作物 0 = 草)。道路・用水・溜池のまわりと、盛土や切土の所は 草のまま
 *  - 地面のシェーダ (scene.ts) が この図を引いて 畝・苗・稲穂の模様を描く
 */
import { Ground, pondRho, WATER_SPEC, isChannel } from '../terrain';
import type { TownStage } from './index';
import { BANK_W } from './water';

export const enum Crop { None = 0, Paddy = 1, Ripe = 2, Veg = 3, Wheat = 4, Plowed = 5 }
export const CROP_NAMES = ['草地', '田 (苗)', '田 (実り)', '野菜の畝', '麦', '耕した畑'];

export interface FieldMap { x0: number; z0: number; step: number; nx: number; nz: number; data: Uint8Array<ArrayBuffer>; plots: number; area: Record<number, number> }

export const FIELD = { x0: -940, x1: 960, z0: 840, z1: 1480, step: 2 };

/** ますを切る線: 農道・田舎道・用水・大通りの x と z (z が 1200 より南は 道が少ない) */
const XC_N = [-940, -600, -480, -360, -240, 0, 240, 360, 480, 600, 720, 960];
const XC_S = [-940, -600, -140, 400, 960];
const ZC = [840, 900, 1000, 1140, 1200, 1320, 1480];

function hash(a: number, b = 0, c = 0) {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
const band = (cuts: number[], v: number) => { let i = 0; while (i + 1 < cuts.length - 1 && v >= cuts[i + 1]) i++; return i; };

/** (x, z) の区画: 作物・向き・色の揺れ・区画番号。ますの外は null */
export function plotAt(x: number, z: number) {
  if (x < FIELD.x0 || x > FIELD.x1 || z < ZC[0] || z > ZC[ZC.length - 1]) return null;
  const north = z < 1200, xc = north ? XC_N : XC_S, iz = band(ZC, z), bx = band(xc, x), ix = bx + (north ? 0 : 20);
  const xa = xc[bx], xb = xc[bx + 1], za = ZC[iz], zb = ZC[iz + 1];
  const w = xb - xa, d = zb - za;
  const alongX = w >= d;                              // 長い辺に沿って 区画を並べる
  const L = alongX ? w : d, n = Math.max(1, Math.min(4, Math.round(L / 110)));
  const t = ((alongX ? x - xa : z - za) / L) * n, p = Math.min(n - 1, Math.floor(t));
  // 区画の向き: 帯を割る向きと 畝の向き (畝は 区画の長い辺に沿う = 割った向きと直交)
  const r = hash(ix, iz, p + 1);
  const crop = r < 0.34 ? Crop.Paddy : r < 0.48 ? Crop.Ripe : r < 0.66 ? Crop.Veg : r < 0.78 ? Crop.Wheat : r < 0.88 ? Crop.Plowed : Crop.None;
  const orient = hash(ix, iz, 77) < 0.7 ? (alongX ? 1 : 0) : (alongX ? 0 : 1);        // 1: 畝が z 方向
  return { crop, orient, tint: 0.5 + 0.5 * hash(ix, iz, p + 9), id: (ix * 16 + iz) * 8 + p };
}

/** clears: 部品 (農家の屋敷・ハウス・ポンプ小屋) の下は 畑にしない (向きのある矩形) */
export function buildFieldMap(st: TownStage, clears: { x: number; z: number; ux: number; uz: number; hl: number; hw: number }[] = []): FieldMap {
  const { x0, z0, step } = FIELD;
  const nx = Math.round((FIELD.x1 - x0) / step), nz = Math.round((FIELD.z1 - z0) / step);
  const hf = st.terrain.hf, shaped = st.terrain.shaped, kind = st.terrain.kind;
  const ids = new Int32Array(nx * nz).fill(-1);
  const data = new Uint8Array(new ArrayBuffer(nx * nz * 4));
  // 田畑は 潮見の南の平地だけ。ほかの地図 (瑞都など) は 座標が重なっても 普通の地面のまま
  if (st.kind !== 'town') return { x0, z0, step, nx, nz, data, plots: 0, area: {} };
  const grad = { gx: 0, gz: 0 };
  const crop = new Uint8Array(nx * nz), orient = new Uint8Array(nx * nz), tint = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = x0 + (i + 0.5) * step, z = z0 + (j + 0.5) * step;
    const gi = Math.min(hf.nx - 1, Math.max(0, Math.round((x - hf.x0) / hf.step))), gj = Math.min(hf.nz - 1, Math.max(0, Math.round((z - hf.z0) / hf.step)));
    if (kind[gj * hf.nx + gi] !== Ground.Grass) continue;
    if (Math.abs(hf.sample(x, z) - shaped.sample(x, z)) > 0.25) continue;               // 盛土・切土
    hf.gradient(x, z, grad);
    if (Math.hypot(grad.gx, grad.gz) > 0.07) continue;
    const q = plotAt(x, z); if (!q) continue;
    const k = j * nx + i;
    ids[k] = q.id; crop[k] = q.crop; orient[k] = q.orient; tint[k] = Math.round(q.tint * 255);
  }
  // 道路・用水・溜池のまわりは 草のまま
  const clear = (cx: number, cz: number, r: number) => {
    const i0 = Math.max(0, Math.floor((cx - r - x0) / step)), i1 = Math.min(nx - 1, Math.floor((cx + r - x0) / step));
    const j0 = Math.max(0, Math.floor((cz - r - z0) / step)), j1 = Math.min(nz - 1, Math.floor((cz + r - z0) / step));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const dx = x0 + (i + 0.5) * step - cx, dz = z0 + (j + 0.5) * step - cz;
      if (dx * dx + dz * dz <= r * r) ids[j * nx + i] = -1;
    }
  };
  for (const r of st.net.roads) {
    const rr = r.hw + 3.5;
    for (let i = 0; i < r.n - 1; i++) {
      const l = Math.hypot(r.x[i + 1] - r.x[i], r.z[i + 1] - r.z[i]), m = Math.max(1, Math.ceil(l / (step * 0.75)));
      for (let q = 0; q <= m; q++) clear(r.x[i] + (r.x[i + 1] - r.x[i]) * q / m, r.z[i] + (r.z[i + 1] - r.z[i]) * q / m, rr);
    }
  }
  for (const w of st.layout.waterways) {
    const sp = WATER_SPEC[w.kind], rr = isChannel(w.kind) ? sp.t + sp.apron + BANK_W + 1 : sp.W + 3;
    for (let i = 0; i < w.pts.length - 1; i++) {
      const [ax, az] = w.pts[i], [bx, bz] = w.pts[i + 1];
      const l = Math.hypot(bx - ax, bz - az), m = Math.max(1, Math.ceil(l / (step * 0.75)));
      for (let q = 0; q <= m; q++) clear(ax + (bx - ax) * q / m, az + (bz - az) * q / m, rr);
    }
  }
  for (const p of st.layout.ponds) {
    const R = Math.max(p.rx, p.rz) * 1.4, c = Math.cos(p.rot), s = Math.sin(p.rot);
    for (let j = Math.max(0, Math.floor((p.z - R - z0) / step)); j <= Math.min(nz - 1, Math.floor((p.z + R - z0) / step)); j++)
      for (let i = Math.max(0, Math.floor((p.x - R - x0) / step)); i <= Math.min(nx - 1, Math.floor((p.x + R - x0) / step)); i++)
        if (pondRho(p, x0 + (i + 0.5) * step, z0 + (j + 0.5) * step, c, s) < 1.35) ids[j * nx + i] = -1;
  }
  for (const r of clears) {
    const R = Math.hypot(r.hl, r.hw) + 1;
    for (let j = Math.max(0, Math.floor((r.z - R - z0) / step)); j <= Math.min(nz - 1, Math.floor((r.z + R - z0) / step)); j++)
      for (let i = Math.max(0, Math.floor((r.x - R - x0) / step)); i <= Math.min(nx - 1, Math.floor((r.x + R - x0) / step)); i++) {
        const dx = x0 + (i + 0.5) * step - r.x, dz = z0 + (j + 0.5) * step - r.z;
        if (Math.abs(dx * r.ux + dz * r.uz) <= r.hl && Math.abs(-dx * r.uz + dz * r.ux) <= r.hw) ids[j * nx + i] = -1;
      }
  }
  // 畦: 右・下の隣が 別の区画 (または 田畑でない) なら 草
  const area: Record<number, number> = {}, seen = new Set<number>();
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, id = ids[k];
    if (id < 0) continue;
    const e = (i + 1 < nx && ids[k + 1] !== id) || (j + 1 < nz && ids[k + nx] !== id);
    if (e) continue;
    const o = k * 4;
    data[o] = crop[k]; data[o + 1] = orient[k] ? 255 : 0; data[o + 2] = tint[k]; data[o + 3] = 255;
    if (crop[k]) { area[crop[k]] = (area[crop[k]] ?? 0) + step * step; seen.add(id); }
  }
  return { x0, z0, step, nx, nz, data, plots: seen.size, area };
}

/**
 * 田舎の部品 (F4)。three.js に依存しない: 置く場所と 当たり判定だけを決める (形は farm-scene.ts)。
 *  - 農家の屋敷 (母屋・納屋・物置・屋敷林): 農道・田舎道のそばに ほぼ 150 m おき
 *  - ビニールハウス: 野菜の区画の中に 1〜3 棟
 *  - かかし: 田の区画のすみ
 *  - ポンプ小屋: 南用水のほとり
 *  どれも 道路・用水・溜池・盛土や切土・急な所を避け、ほかの部品と重ならない。
 *  部品の下の畑は 区画の図 (fields.ts) から抜く (clears)
 */
import { Ground, WATER_SPEC, isChannel, pondRho } from '../terrain';
import { distToLine } from '../geom';
import type { Wall } from '../roads';
import type { TownStage } from './index';
import { BANK_W } from './water';
import { Crop, FIELD, plotAt } from './fields';

/** 向きのある箱 (中心・長さ方向の向き・半分の長さ/幅) */
export interface Rect { x: number; z: number; ux: number; uz: number; hl: number; hw: number }
export interface Part extends Rect { /** 軒の高さ */ h: number; /** 屋根の棟の高さ (軒から) */ ridge: number; color: number; roof: number; kind: 'house' | 'barn' | 'shed' | 'pump' }
export interface TreeP { x: number; z: number; h: number; r: number; conifer: boolean }
export interface Stead { x: number; z: number; y: number; ux: number; uz: number; seed: number; parts: Part[]; trees: TreeP[]; yard: Rect }
export interface Greenhouse extends Rect { y: number }
export interface Scarecrow { x: number; z: number; y: number; yaw: number }
export interface Farm { steads: Stead[]; greenhouses: Greenhouse[]; scarecrows: Scarecrow[]; pumps: Part[]; walls: Wall[]; clears: Rect[] }

function hash(a: number, b = 0, c = 0) {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export const rectCorners = (r: Rect): [number, number][] => {
  const vx = -r.uz, vz = r.ux;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [r.x + r.ux * a * r.hl + vx * b * r.hw, r.z + r.uz * a * r.hl + vz * b * r.hw]);
};
const rectWalls = (r: Rect): Wall[] => {
  const c = rectCorners(r);
  return c.map((p, i) => ({ ax: p[0], az: p[1], bx: c[(i + 1) % 4][0], bz: c[(i + 1) % 4][1] }));
};
export const inRect = (r: Rect, x: number, z: number, pad = 0) => {
  const dx = x - r.x, dz = z - r.z;
  return Math.abs(dx * r.ux + dz * r.uz) <= r.hl + pad && Math.abs(-dx * r.uz + dz * r.ux) <= r.hw + pad;
};

export function planFarm(st: TownStage): Farm {
  const hf = st.terrain.hf, shaped = st.terrain.shaped, kind = st.terrain.kind, net = st.net, L = st.layout;
  const wl = L.waterways;
  const grad = { gx: 0, gz: 0 };
  /** 点 (x, z) が 草地で平ら・道路・水から 離れているか。road: 道路の舗装の端から この距離は空ける */
  const free = (x: number, z: number, road: number, water: number, except?: string) => {
    if (x < FIELD.x0 + 6 || x > FIELD.x1 - 6 || z < FIELD.z0 + 30 || z > FIELD.z1 - 14) return false;
    const gi = Math.round((x - hf.x0) / hf.step), gj = Math.round((z - hf.z0) / hf.step);
    if (kind[gj * hf.nx + gi] !== Ground.Grass) return false;
    if (Math.abs(hf.sample(x, z) - shaped.sample(x, z)) > 0.25) return false;
    hf.gradient(x, z, grad);
    if (Math.hypot(grad.gx, grad.gz) > 0.05) return false;
    let ok = true;
    net.forEachNear(x, z, road + net.maxHw + 2, (o, _i, _t, d) => { if (o.id !== except && d < o.hw + road) ok = false; });
    if (!ok) return false;
    for (const w of wl) {
      const sp = WATER_SPEC[w.kind], need = (isChannel(w.kind) ? sp.t + sp.apron + BANK_W : sp.W) + water;
      if (distToLine(w.pts, x, z) < need) return false;
    }
    for (const p of L.ponds) if (pondRho(p, x, z) < 1.5 + water / Math.min(p.rx, p.rz)) return false;
    return true;
  };
  const freeRect = (r: Rect, road: number, water: number, except?: string) => {
    if (!free(r.x, r.z, road, water, except)) return false;
    for (const [x, z] of rectCorners(r)) if (!free(x, z, road, water, except)) return false;
    return true;
  };

  const steads: Stead[] = [], greenhouses: Greenhouse[] = [], scarecrows: Scarecrow[] = [], pumps: Part[] = [], walls: Wall[] = [], clears: Rect[] = [];
  const taken: Rect[] = [];
  const clash = (r: Rect, pad: number) => taken.some((o) => rectCorners(r).some(([x, z]) => inRect(o, x, z, pad)) || rectCorners(o).some(([x, z]) => inRect(r, x, z, pad)) || inRect(o, r.x, r.z, pad));

  // ---- 農家の屋敷 ----
  const roads = net.roads.filter((r) => r.type === 'farm' || r.type === 'rural');
  const cand: { x: number; z: number; ux: number; uz: number; vx: number; vz: number; id: string; hwR: number; seed: number }[] = [];
  for (const r of roads) {
    let s = 60 + hash(r.index, 1) * 80;
    while (s < r.length - 60) {
      let i = 0; while (i < r.n - 2 && r.s[i + 1] < s) i++;
      const t = (s - r.s[i]) / Math.max(1e-6, r.s[i + 1] - r.s[i]);
      const px = r.x[i] + (r.x[i + 1] - r.x[i]) * t, pz = r.z[i] + (r.z[i + 1] - r.z[i]) * t;
      const tx = r.tx[i], tz = r.tz[i], side = hash(r.index, Math.round(s)) < 0.5 ? -1 : 1;
      const nx = -tz * side, nz = tx * side;                      // 道路から離れる向き
      cand.push({ x: px + nx * (r.hw + 20), z: pz + nz * (r.hw + 20), ux: tx, uz: tz, vx: nx, vz: nz, id: r.id, hwR: r.hw, seed: Math.round(hash(r.index, Math.round(s), 5) * 1e6) });
      s += 130 + hash(r.index, Math.round(s), 2) * 70;
    }
  }
  cand.sort((a, b) => hash(a.seed) - hash(b.seed));
  for (const c of cand) {
    if (steads.length >= 16) break;
    if (steads.some((o) => Math.hypot(o.x - c.x, o.z - c.z) < 130)) continue;
    // 屋敷の局所座標 (u: 道路に沿う、v: 道路から離れる)
    const at = (u: number, v: number): [number, number] => [c.x + c.ux * u + c.vx * v, c.z + c.uz * u + c.vz * v];
    const box = (u: number, v: number, hl: number, hw: number, h: number, ridge: number, color: number, roof: number, kind: Part['kind']): Part => { const [x, z] = at(u, v); return { x, z, ux: c.ux, uz: c.uz, hl, hw, h, ridge, color, roof, kind }; };
    const rnd = (k: number) => hash(c.seed, k);
    const colors = [0xe8e0cc, 0xd9d2bd, 0xcfc3a6, 0xe3dcd0], roofs = [0x3d4654, 0x5a3a30, 0x2f3a46, 0x6a4a3a];
    const parts: Part[] = [
      box(0, -4, 6.4, 4.4, 3.4, 2.6, colors[Math.floor(rnd(1) * 4)], roofs[Math.floor(rnd(2) * 4)], 'house'),
      box(15, 2, 4.4, 3.2, 3.0, 2.0, 0x8a7458, 0x6e4a34, 'barn'),
      box(-13, 3, 2.6, 2.2, 2.4, 1.0, 0xb9b4a4, 0x7a7d82, 'shed'),
    ];
    if (!parts.every((p) => freeRect(p, 8, 8, c.id))) continue;
    // 屋敷林: 奥と両わきに 木を並べる
    const trees: TreeP[] = [];
    for (let u = -17; u <= 17.1; u += 4.3) trees.push(...[[u, 14]].map(([a, b]) => { const [x, z] = at(a + (rnd(Math.round(u * 7)) - 0.5) * 1.2, b + (rnd(Math.round(u * 13)) - 0.5) * 1.5); return { x, z, h: 9 + rnd(Math.round(u * 3)) * 5, r: 2.2 + rnd(Math.round(u * 5)) * 0.8, conifer: rnd(Math.round(u * 11)) < 0.6 }; }));
    for (const su of [-19.5, 19.5]) for (let v = -6; v <= 11; v += 5) { const [x, z] = at(su + (rnd(v * 17 + su) - 0.5) * 1.2, v); trees.push({ x, z, h: 8 + rnd(v * 19 + su) * 5, r: 2.1 + rnd(v * 23 + su) * 0.8, conifer: rnd(v * 29 + su) < 0.6 }); }
    const okTrees = trees.filter((t) => free(t.x, t.z, 4, 6, c.id));
    const [yx, yz] = at(0, 3);
    const yard: Rect = { x: yx, z: yz, ux: c.ux, uz: c.uz, hl: 22, hw: 18 };
    const area: Rect = { ...yard, hl: 23, hw: 19 };
    if (clash(area, 2)) continue;
    taken.push(area);
    const y = hf.sample(c.x, c.z);
    steads.push({ x: c.x, z: c.z, y, ux: c.ux, uz: c.uz, seed: c.seed, parts, trees: okTrees, yard });
    clears.push(yard);
    for (const p of parts) walls.push(...rectWalls(p));
    for (const t of okTrees) walls.push(...rectWalls({ x: t.x, z: t.z, ux: 1, uz: 0, hl: 0.45, hw: 0.45 }));
  }

  // ---- ビニールハウス: 野菜の区画 ----
  const plots = new Map<number, { x0: number; x1: number; z0: number; z1: number }>();
  for (let x = FIELD.x0 + 4; x < FIELD.x1; x += 8) for (let z = FIELD.z0 + 4; z < FIELD.z1; z += 8) {
    const q = plotAt(x, z);
    if (!q || q.crop !== Crop.Veg) continue;
    const b = plots.get(q.id);
    if (!b) plots.set(q.id, { x0: x, x1: x, z0: z, z1: z }); else { b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.z0 = Math.min(b.z0, z); b.z1 = Math.max(b.z1, z); }
  }
  for (const [id, b] of plots) {
    const w = b.x1 - b.x0, d = b.z1 - b.z0, alongX = w >= d, Lg = alongX ? w : d, Sh = alongX ? d : w;
    if (Lg < 60 || Sh < 36) continue;
    const n = Math.min(3, Math.floor((Sh - 16) / 14));
    const len = Math.min(32, Lg - 28);
    for (let k = 0; k < n; k++) {
      const off = ((k + 0.5) / n - 0.5) * (Sh - 20), mid = alongX ? [(b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2 + off] : [(b.x0 + b.x1) / 2 + off, (b.z0 + b.z1) / 2];
      const r: Rect = { x: mid[0], z: mid[1], ux: alongX ? 1 : 0, uz: alongX ? 0 : 1, hl: len / 2, hw: 3.6 };
      if (!freeRect(r, 6, 8) || clash(r, 3) || [...rectCorners(r), [r.x, r.z] as [number, number]].some(([x, z]) => plotAt(x, z)?.id !== id)) continue;
      taken.push(r); greenhouses.push({ ...r, y: hf.sample(r.x, r.z) }); clears.push({ ...r, hl: r.hl + 1.5, hw: r.hw + 1.5 });
      walls.push(...rectWalls(r));
    }
    void id;
  }

  // ---- かかし: 田の区画のすみ ----
  const pl2 = new Map<number, { x0: number; x1: number; z0: number; z1: number; crop: number }>();
  for (let x = FIELD.x0 + 4; x < FIELD.x1; x += 8) for (let z = FIELD.z0 + 4; z < FIELD.z1; z += 8) {
    const q = plotAt(x, z);
    if (!q || (q.crop !== Crop.Paddy && q.crop !== Crop.Ripe)) continue;
    const b = pl2.get(q.id);
    if (!b) pl2.set(q.id, { x0: x, x1: x, z0: z, z1: z, crop: q.crop }); else { b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.z0 = Math.min(b.z0, z); b.z1 = Math.max(b.z1, z); }
  }
  for (const [id, b] of pl2) {
    if (hash(id, 3) > 0.55 || b.x1 - b.x0 < 30 || b.z1 - b.z0 < 30) continue;
    const x = hash(id, 4) < 0.5 ? b.x0 + 8 : b.x1 - 8, z = hash(id, 5) < 0.5 ? b.z0 + 8 : b.z1 - 8;
    if (plotAt(x, z)?.id !== id || !free(x, z, 8, 10)) continue;
    const r: Rect = { x, z, ux: 1, uz: 0, hl: 1, hw: 1 };
    if (clash(r, 4)) continue;
    taken.push(r);
    scarecrows.push({ x, z, y: hf.sample(x, z), yaw: hash(id, 6) * Math.PI * 2 });
  }

  // ---- ポンプ小屋: 南用水のほとり (水路の北側 10 m) ----
  const canal = wl.find((w) => w.id === 'yosui');
  if (canal) {
    let last = -1e9;
    for (let k = 4; k < canal.pts.length - 4 && pumps.length < 4; k += 3) {
      const [x, z] = canal.pts[k], [bx, bz] = canal.pts[k + 1], [ax, az] = canal.pts[k - 1];
      let tx = bx - ax, tz = bz - az; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      if (x - last < 260) continue;
      let nx = tz, nz = -tx; if (nz > 0) { nx = -nx; nz = -nz; }       // 水路の北側 (z が小さい側)
      const hut: Part = { x: x + nx * 15, z: z + nz * 15, ux: tx, uz: tz, hl: 1.7, hw: 1.3, h: 2.3, ridge: 0.9, color: 0xb9b4a4, roof: 0x4a5560, kind: 'pump' };
      if (!freeRect(hut, 8, 4) || clash(hut, 5)) continue;
      taken.push(hut); pumps.push(hut); last = x;
      clears.push({ ...hut, hl: hut.hl + 3, hw: hut.hw + 3 });
      walls.push(...rectWalls(hut));
    }
  }
  return { steads, greenhouses, scarecrows, pumps, walls, clears };
}

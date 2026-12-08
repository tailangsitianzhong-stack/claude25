/**
 * 道路の付属物と港・PA の設備 (M2)。three.js に依存しない (検査ツールからも使う)。
 *  - 峠・海岸・連絡道: デリニエーター (視線誘導標)、カーブの警戒標識と推奨速度、矢羽根、急カーブのカーブミラー、速度規制
 *  - 高速: 門型の案内標識 (IC・PA・SA の予告と出口)、トンネルの名板
 *  - PA・SA: 売店とトイレの建物、駐車ます、SA のガソリンスタンド
 *  - 港: コンテナと門型クレーン、漁船、防波堤の消波ブロックと灯台、岬の灯台
 *
 * 推奨速度は道路構造令の式 V² = 127 R (i + f) (f = 0.15: 公道の快適な横すべり摩擦) で出す。
 * 車の限界 (μ ≈ 1.0) よりずっと低い「標識の数字」で、峠の難しさの目安になる。
 */
import { SCALE } from '../scale';
import { mulberry32, type P2 } from '../geom';
import type { Road, RoadNetwork, Wall } from '../roads';
import type { Terrain } from '../terrain';
import type { TownLayout } from './layout';
import type { MapDef } from './mapdef';
import type { Building, PaintQuad, Prop, TownData } from './blocks';
import { padAt, padH, padContains, type Pad, type Sites } from './sites';
import type { SiteMap } from './site-map';

/** 標識の面。key で絵柄を決める (描画側でアトラスに描く) */
export interface Face { key: string; w: number; h: number }
/** 板 (中心の位置、面の向き = 見る人の方へ向く法線) */
export interface Board { x: number; y: number; z: number; nx: number; nz: number; w: number; h: number; face: Face; back?: Face }
export interface Post { x: number; z: number; y0: number; y1: number; r: number; color: number }
export interface Beam { a: [number, number, number]; b: [number, number, number]; size: number; color: number }
export interface Delineator extends Prop { colorF: number; colorB: number }
export interface Container { x: number; y: number; z: number; rot: number; len: number; color: number }
export interface Crane { x: number; y: number; z: number; rot: number }
export interface Boat { x: number; z: number; rot: number; len: number; color: number }
export interface Tetrapod { x: number; y: number; z: number; rx: number; ry: number; rz: number }
export interface HarborLight { x: number; y: number; z: number; red: boolean }
export interface Corner { road: Road; i0: number; i1: number; apex: number; R: number; dir: 1 | -1; angle: number; adv: number }

export interface Roadside {
  delineators: Delineator[];
  mirrors: Prop[];
  boards: Board[];
  posts: Post[];
  beams: Beam[];
  corners: Corner[];
  containers: Container[];
  cranes: Crane[];
  boats: Boat[];
  tetrapods: Tetrapod[];
  harborLights: HarborLight[];
  lighthouse: { x: number; y: number; z: number } | null;
  /** トンネル (道路と点の範囲、名前) */
  tunnels: { road: Road; i0: number; i1: number; name: string }[];
  walls: Wall[];
}

/** トンネルの名前 (地図:道路。なければ 「西潮見トンネル」 など) */
const TUNNEL_NAMES: Record<string, string> = { 'town:kyudo': '旧峠トンネル', 'town:misaki': '岬トンネル', 'city:pass': '瑞都峠トンネル', 'city:coast': '東岬トンネル' };
/** 隣の街への 案内 (C7): road = 出入口へ向かう道、from = 枝分かれする本線 */
const EXIT_GUIDES: Record<string, { road: string; from?: string; to: string; sub: string }[]> = {
  town: [{ road: 'kyudo', from: 'wtouge', to: '瑞都', sub: 'MIZUTO  旧道' }, { road: 'misaki', from: 'coast', to: '瑞都', sub: 'MIZUTO  岬トンネル' }],
  city: [{ road: 'pass', to: '潮見', sub: 'SHIOMI  西峠' }, { road: 'coast', to: '潮見', sub: 'SHIOMI  海岸線' }],
};
const ROADSIDE_TYPES = new Set(['touge', 'touge-wide', 'coast', 'link', 'rural']);

/** 道路の点 i の右向き曲率 [1/m] (前後 ±w 点の接線の変化) */
function curvature(r: Road, i: number, w = 5) {
  const a = Math.max(0, i - w), b = Math.min(r.n - 1, i + w), ds = r.s[b] - r.s[a];
  if (ds <= 0) return 0;
  return ((r.tx[b] - r.tx[a]) * -r.tz[i] + (r.tz[b] - r.tz[a]) * r.tx[i]) / ds;
}

/** 推奨速度 [km/h] (5 km/h 単位で切り下げ) */
export const advisory = (R: number, bank: number) => Math.floor(Math.sqrt(127 * R * (0.15 + Math.max(0, bank))) / 5) * 5;

/** カーブ (半径 150 m 未満の区間) を探す */
export function findCorners(r: Road): Corner[] {
  const out: Corner[] = [];
  const k = Array.from({ length: r.n }, (_, i) => curvature(r, i));
  let i = 0;
  while (i < r.n) {
    if (Math.abs(k[i]) < 1 / 150) { i++; continue; }
    const sg = Math.sign(k[i]);
    let j = i, apex = i, angle = 0;
    while (j < r.n && Math.sign(k[j]) === sg && Math.abs(k[j]) >= 1 / 200) {
      if (Math.abs(k[j]) > Math.abs(k[apex])) apex = j;
      if (j > i) angle += k[j] * (r.s[j] - r.s[j - 1]);
      j++;
    }
    const R = 1 / Math.abs(k[apex]);
    if (Math.abs(angle) > 0.35 && r.s[j - 1] - r.s[i] > 8) {
      // バンクは内側へ下がる向きが + (右カーブなら右が低い = bank < 0)
      const bank = -sg * r.bank[apex];
      out.push({ road: r, i0: i, i1: j - 1, apex, R, dir: sg > 0 ? 1 : -1, angle: Math.abs(angle), adv: advisory(R, bank) });
    }
    i = j;
  }
  return out;
}

export function furnishRoadside(layout: TownLayout, net: RoadNetwork, terrain: Terrain, sites: Sites, town: TownData, site: SiteMap, def: Pick<MapDef, 'key' | 'name'> = { key: 'town', name: '潮見' }): Roadside {
  const hf = terrain.hf, rnd = mulberry32(2525);
  const delineators: Delineator[] = [], mirrors: Prop[] = [], boards: Board[] = [], posts: Post[] = [], beams: Beam[] = [];
  const containers: Container[] = [], cranes: Crane[] = [], boats: Boat[] = [], tetrapods: Tetrapod[] = [], harborLights: HarborLight[] = [];
  const walls: Wall[] = [], corners: Corner[] = [];
  // 柱の当たり判定。高さ y (根もと) があれば その上下だけ (高架の上の柱が 下の道路の車に当たらない)
  const box = (x: number, z: number, s: number, y?: number) => {
    const yy = y === undefined ? {} : { y0: y - 2, y1: y + 8 };
    walls.push({ ax: x - s, az: z - s, bx: x + s, bz: z - s, ...yy }, { ax: x + s, az: z - s, bx: x + s, bz: z + s, ...yy }, { ax: x + s, az: z + s, bx: x - s, bz: z + s, ...yy }, { ax: x - s, az: z + s, bx: x - s, bz: z - s, ...yy });
  };
  const rect = (cx: number, cz: number, ux: number, uz: number, hl: number, hw: number) => {
    const vx = -uz, vz = ux, c: P2[] = [[cx - ux * hl - vx * hw, cz - uz * hl - vz * hw], [cx + ux * hl - vx * hw, cz + uz * hl - vz * hw], [cx + ux * hl + vx * hw, cz + uz * hl + vz * hw], [cx - ux * hl + vx * hw, cz - uz * hl + vz * hw]];
    for (let k = 0; k < 4; k++) walls.push({ ax: c[k][0], az: c[k][1], bx: c[(k + 1) % 4][0], bz: c[(k + 1) % 4][1] });
  };
  const at = (r: Road, s: number) => { let i = 0; while (i < r.n - 2 && r.s[i + 1] < s) i++; return i; };
  /** 道路の横 (off: 右 +) の地点。y は地面 (舗装の外は地形) */
  const side = (r: Road, i: number, off: number) => {
    const x = r.x[i] - r.tz[i] * off, z = r.z[i] + r.tx[i] * off;
    const pad = padAt(sites, x, z);
    const y = Math.abs(off) <= r.hw ? r.surfaceH(i, 0, off) : pad ? padH(pad, x, z) : r.struct[i] ? r.surfaceH(i, 0, off) : Math.min(hf.sample(x, z), r.surfaceH(i, 0, off) + 0.6);
    return { x, z, y };
  };
  /** 道路わきの物を 立ててよいか (地面の分類: site-map の PLACE)。高速の標識は PA の縁にも立つ */
  const free = (r: Road, p: { x: number; z: number; y: number }, kind: 'roadside' | 'roadsideExp' = 'roadside') => site.ok(kind, p.x, p.z, { own: r, y: p.y });

  // ---- 速度規制 (丸い標識): 道路の両端から 60 m と 1 km ごと、進行方向の左 ----
  const LIMIT: Record<string, number> = { expressway: 100, boulevard: 60, avenue: 50, coast: 50, touge: 40, 'touge-wide': 50, link: 50, rural: 40 };
  /** 1本柱の標識 (左側、off は舗装端からの距離) */
  const roadSign = (r: Road, s: number, dir: number, faces: Face[], clearance = 1.6) => {
    const i = at(r, s);
    if (r.struct[i] === 1) return;
    const off = -dir * (r.hw + (r.type === 'expressway' ? 1.4 : 1.0));
    const p = side(r, i, off);
    if (!free(r, p, r.type === 'expressway' ? 'roadsideExp' : 'roadside')) return;
    const fx = -dir * r.tx[i], fz = -dir * r.tz[i];        // 面は来る車の方へ
    let y = p.y + clearance + 0.1;
    const top = y + faces.reduce((a, f) => a + f.h + 0.08, 0);
    posts.push({ x: p.x, z: p.z, y0: p.y - 0.3, y1: top, r: 0.05, color: 0x9aa0a6 });
    for (let k = faces.length - 1; k >= 0; k--) {
      const f = faces[k];
      boards.push({ x: p.x + fx * 0.07, y: y + f.h / 2, z: p.z + fz * 0.07, nx: fx, nz: fz, w: f.w, h: f.h, face: f });
      y += f.h + 0.08;
    }
    box(p.x, p.z, 0.12, p.y);
  };
  for (const r of net.roads) {
    const lim = LIMIT[r.type];
    if (!lim || r.length < 200) continue;
    for (const dir of [1, -1]) for (let s = 60; s < r.length - 60; s += 1000) {
      const ss = dir > 0 ? s : r.length - s;
      roadSign(r, ss, dir, [{ key: `lim:${lim}`, w: 0.6, h: 0.6 }]);
    }
  }

  // ---- 峠・海岸・連絡道: デリニエーター、カーブの標識、矢羽根、カーブミラー ----
  for (const r of net.roads) {
    if (!ROADSIDE_TYPES.has(r.type)) continue;
    const cs = findCorners(r);
    corners.push(...cs);
    const inCorner = new Int8Array(r.n);   // カーブの外側 (+1 = 右が外) を記録
    for (const c of cs) for (let i = c.i0; i <= c.i1; i++) inCorner[i] = -c.dir;   // 右カーブ (dir=+1) の外側は左
    // デリニエーター: カーブの外側は 10〜20 m、直線は両側 40 m
    let last = [-1e9, -1e9];
    for (let i = 0; i < r.n; i++) {
      if (r.struct[i] === 1) continue;
      const cs2 = inCorner[i];
      for (const sd of [-1, 1]) {
        const k = sd < 0 ? 0 : 1;
        const sp = cs2 === sd ? (Math.abs(curvature(r, i)) > 1 / 60 ? 10 : 20) : cs2 === 0 ? 40 : 0;
        if (!sp || r.s[i] - last[k] < sp) continue;
        const off = sd * (r.hw + 0.75), p = side(r, i, off);
        if (!free(r, p)) continue;
        last[k] = r.s[i];
        // 進行方向の左は白、右は橙 (正面 = +方向の車から見える面)
        delineators.push({ x: p.x, z: p.z, y: p.y, dx: -r.tx[i], dz: -r.tz[i], colorF: sd < 0 ? 0xffffff : 0xff9a1a, colorB: sd < 0 ? 0xff9a1a : 0xffffff });
      }
    }
    for (const c of cs) {
      if (c.adv >= (r.type === 'coast' || r.type === 'link' ? 50 : 60)) continue;
      // 警戒標識 (屈曲) + 推奨速度: カーブの 50〜70 m 手前の左
      for (const dir of [1, -1] as const) {
        const start = dir > 0 ? r.s[c.i0] : r.s[c.i1];
        const s = start - dir * Math.max(45, c.adv * 1.4);
        if (s < 20 || s > r.length - 20) continue;
        const turn = c.dir * dir > 0 ? 'R' : 'L';           // その方向の車から見た曲がる向き
        const tight = c.angle > 2.4;                         // ヘアピン (つづら折り)
        roadSign(r, s, dir, [{ key: `curve:${turn}${tight ? '2' : ''}`, w: 0.75, h: 0.75 }, { key: `adv:${c.adv}`, w: 0.75, h: 0.3 }]);
      }
      // 矢羽根: 外側に 5〜8 枚 (両面。それぞれの向きの車にカーブの続く向きを示す)
      if (c.R < 90) {
        const n = Math.max(3, Math.min(8, Math.round(c.angle * 2.5)));
        for (let q = 0; q < n; q++) {
          const i = Math.round(c.i0 + (c.i1 - c.i0) * (q + 0.5) / n), sd = -c.dir;
          const p = side(r, i, sd * (r.hw + 1.1));
          if (!free(r, p)) continue;
          // 正面は +方向の車 (来る方向 = −接線) に向ける。+方向の車にとって右カーブなら矢印は右
          const fF = c.dir > 0 ? 'chev:R' : 'chev:L', fB = c.dir > 0 ? 'chev:L' : 'chev:R';
          posts.push({ x: p.x, z: p.z, y0: p.y - 0.3, y1: p.y + 1.75, r: 0.04, color: 0x8d9196 });
          boards.push({ x: p.x, y: p.y + 1.45, z: p.z, nx: -r.tx[i], nz: -r.tz[i], w: 0.45, h: 0.6, face: { key: fF, w: 0.45, h: 0.6 }, back: { key: fB, w: 0.45, h: 0.6 } });
          box(p.x, p.z, 0.1, p.y);
        }
      }
      // カーブミラー: 見通しの悪い急カーブ (R < 45 m) の外側、頂点に
      if (c.R < 45 && r.type !== 'coast') {
        const i = c.apex, sd = -c.dir, p = side(r, i, sd * (r.hw + 1.4));
        if (free(r, p)) {
          mirrors.push({ x: p.x, z: p.z, y: p.y, dx: r.tz[i] * sd, dz: -r.tx[i] * sd });   // 鏡はカーブの内側を向く
          box(p.x, p.z, 0.12, p.y);
        }
      }
    }
    // 落石注意: 切土の区間 (山側が 6 m 以上高い) の入口
    for (const dir of [1, -1]) {
      let lastS = -1e9;
      for (let i = 10; i < r.n - 10; i += 5) {
        if (r.type === 'link' || r.struct[i]) continue;
        const s = r.s[i];
        if (Math.abs(s - lastS) < 600) continue;
        const up = Math.max(hf.sample(r.x[i] - r.tz[i] * (r.hw + 12), r.z[i] + r.tx[i] * (r.hw + 12)), hf.sample(r.x[i] + r.tz[i] * (r.hw + 12), r.z[i] - r.tx[i] * (r.hw + 12))) - r.h[i];
        if (up < 6) continue;
        roadSign(r, s - dir * 40, dir, [{ key: 'warn:rock', w: 0.75, h: 0.75 }]);
        lastS = s;
      }
    }
  }

  // ---- 峠の入口の看板 ----
  for (const [id, title, sub] of [['wtouge', '西峠', 'NISHI PASS  5.1km'], ['etouge', '東峠', 'HIGASHI PASS  3.6km']] as const) {
    const r = net.roads.find((q) => q.id === id);
    if (!r) continue;
    roadSign(r, 40, 1, [{ key: `guide:blue|${title}|${sub}`, w: 2.6, h: 1.2 }], 1.8);
  }

  // ---- 隣の街への 案内標識 (C7): 枝分かれの手前 (両方向) と、出入口へ向かう道の入口 ----
  for (const g of EXIT_GUIDES[def.key] ?? []) {
    const r = net.roads.find((q) => q.id === g.road), main = g.from ? net.roads.find((q) => q.id === g.from) : undefined;
    if (!r) continue;
    roadSign(r, 30, 1, [{ key: `guide:blue|${g.to}|${g.sub}`, w: 2.6, h: 1.2 }], 1.8);
    if (!main) continue;
    // 枝分かれの位置 (本線の上) と、それぞれの向きから見た 曲がる側
    const q = net.query(r.x[0], r.z[0], 2, r.h[0]);
    if (!q || q.road !== main) continue;
    const bx = r.tx[0], bz = r.tz[0];
    for (const dir of [1, -1] as const) {
      const tx = main.tx[q.i] * dir, tz = main.tz[q.i] * dir;
      if (bx * tx + bz * tz < -0.5) continue;                     // 戻る向きの枝 (鋭角) は案内しない
      const left = bx * tz - bz * tx > 0;                         // 進む向きの左 = (tz, −tx)
      roadSign(main, q.s - dir * 70, dir, [{ key: `guide:blue|${left ? '← ' : ''}${g.to}${left ? '' : ' →'}|${g.sub}`, w: 2.6, h: 1.2 }], 1.8);
    }
  }

  // ---- 高速: 門型の案内標識 (IC・PA・SA の予告) ----
  const exp = net.roads.find((r) => r.id === 'exp');
  const idxX = (r: Road, x: number) => { let b = 0, d = Infinity; for (let i = 0; i < r.n; i++) { const e = Math.abs(r.x[i] - x); if (e < d) { d = e; b = i; } } return b; };
  const gantry = (s: number, dir: number, text: string, sub: string) => {
    if (!exp) return;
    const i = at(exp, s);
    if (exp.struct[i] === 1) return;
    // 片側 (進行方向の車線の上) をまたぐ: 分離帯の端から路肩の外まで
    const inner = exp.sec.median / 2, outer = exp.hw + 1.2, H = 6.2;
    const a = side(exp, i, -dir * inner), b = side(exp, i, -dir * outer);
    if (!free(exp, b, 'roadsideExp')) return;
    const ya = exp.surfaceH(i, 0, -dir * inner), yb = b.y;
    const top = Math.max(ya, exp.surfaceH(i, 0, -dir * exp.hw)) + H;
    posts.push({ x: a.x, z: a.z, y0: ya - 0.2, y1: top + 0.6, r: 0.22, color: 0x8a9096 }, { x: b.x, z: b.z, y0: yb - 0.5, y1: top + 0.6, r: 0.22, color: 0x8a9096 });
    beams.push({ a: [a.x, top + 0.35, a.z], b: [b.x, top + 0.35, b.z], size: 0.45, color: 0x8a9096 });
    const fx = -dir * exp.tx[i], fz = -dir * exp.tz[i], mid = -dir * (inner + outer) / 2 * 1.0;
    const m = side(exp, i, mid);
    boards.push({ x: m.x + fx * 0.3, y: top - 0.9, z: m.z + fz * 0.3, nx: fx, nz: fz, w: 7.5, h: 2.6, face: { key: `guide:green|${text}|${sub}`, w: 7.5, h: 2.6 } });
    box(a.x, a.z, 0.3, ya); box(b.x, b.z, 0.3, yb);
  };
  if (exp && def.key === 'town') {        // 潮見の IC・PA・SA の予告 (瑞都は C3 で)
    const sIC = exp.s[idxX(exp, 0)], sW = exp.s[idxX(exp, -1250)], sE = exp.s[idxX(exp, 1300)];
    const pa = sites.pads.find((p) => p.id === 'pa'), sa = sites.pads.find((p) => p.id === 'sa');
    // 東行き (+方向)
    gantry(sIC - 1000, 1, '潮見 IC  1km', 'SHIOMI  中央大通り');
    // 出口の標識は減速車線の始まる手前 (A・B の半径で少し変わる)
    gantry(sIC - 450, 1, '出口  潮見', 'EXIT  SHIOMI');
    gantry(sE - 450, 1, '出口  東峠', 'EXIT  HIGASHI');
    gantry(sW - 450, 1, '出口  西峠', 'EXIT  NISHI');
    gantry(sE - 900, 1, '東 IC  1km', 'HIGASHI  東峠 東連絡道');
    if (pa?.i0 !== undefined) gantry(exp.s[pa.i0] - 800, 1, '湾岸 PA  1km', 'WANGAN PA  P  WC');
    // 西行き (−方向)
    gantry(sIC + 1000, -1, '潮見 IC  1km', 'SHIOMI  中央大通り');
    gantry(sIC + 260, -1, '出口  潮見', 'EXIT  SHIOMI');
    gantry(sW + 260, -1, '出口  西峠', 'EXIT  NISHI');
    gantry(sE + 260, -1, '出口  東峠', 'EXIT  HIGASHI');
    gantry(sW + 900, -1, '西 IC  1km', 'NISHI  西峠 西連絡道');
    if (sa?.i1 !== undefined) gantry(exp.s[sa.i1] + 800, -1, '湾岸 SA  1km', 'WANGAN SA  P  GS  WC');
    gantry(sW - 450, -1, '瑞都  直進', 'MIZUTO  湾岸高速');
  }

  // ---- トンネル: 名板 (坑口の上) ----
  const tunnels: Roadside['tunnels'] = [];
  for (const r of net.roads) {
    let i = 0;
    while (i < r.n) {
      if (r.struct[i] !== 1) { i++; continue; }
      let j = i; while (j < r.n && r.struct[j] === 1) j++;
      const name = TUNNEL_NAMES[`${def.key}:${r.id}`] ?? `${r.x[i] < 0 ? '西' : '東'}${def.name}トンネル`, L = Math.round(r.s[j - 1] - r.s[i]);
      tunnels.push({ road: r, i0: i, i1: j - 1, name });
      for (const [k, dir] of [[i, 1], [j - 1, -1]] as const) {
        if (k === 0 || k === r.n - 1) continue;          // 地図の端 (山の中) には坑口がない
        const fx = -dir * r.tx[k], fz = -dir * r.tz[k];
        // 2 車線の道は 中央に 1 枚、広い道は 上り・下りの 上に 1 枚ずつ
        for (const sd of r.hw < 7 ? [0] : [-1, 1]) {
          const p = side(r, k, sd * (r.sec.median / 2 + (r.hw - r.sec.median / 2) / 2));
          boards.push({ x: p.x + fx * 6.3, y: r.h[k] + 9.3, z: p.z + fz * 6.3, nx: fx, nz: fz, w: 6.5, h: 1.3, face: { key: `plate|${name}|${L} m`, w: 6.5, h: 1.3 } });
        }
      }
      i = j;
    }
  }

  // ---- PA・SA: 建物、駐車ます、街灯 ----
  const paint = town.paint;
  for (const pad of sites.pads) {
    if ((pad.kind !== 'pa' && pad.kind !== 'sa') || !pad.road || pad.i0 === undefined || pad.i1 === undefined || !pad.side) continue;
    const r = pad.road, sd = pad.side, mid = Math.round((pad.i0 + pad.i1) / 2);
    const depth = pad.kind === 'pa' ? 40 : 52;
    const ux = r.tx[mid], uz = r.tz[mid], nx = -r.tz[mid] * sd, nz = r.tx[mid] * sd;
    const at2 = (f: number, o: number): P2 => [r.x[mid] + ux * f + nx * (r.hw + o), r.z[mid] + uz * f + nz * (r.hw + o)];
    // 建物 (奥): 売店・トイレ
    const bl = pad.kind === 'pa' ? 34 : 56, bd = pad.kind === 'pa' ? 13 : 17;
    const [cx, cz] = at2(pad.kind === 'pa' ? -10 : -22, depth - bd / 2 - 3);
    const ax = Math.abs(ux) > Math.abs(uz);
    const hx = ax ? bl / 2 : bd / 2, hz = ax ? bd / 2 : bl / 2;
    const y = padH(pad, cx, cz);
    const b: Building = { x0: cx - hx, z0: cz - hz, x1: cx + hx, z1: cz + hz, y0: y - 0.3, y1: y + 4.5, floors: 1, fh: SCALE.floor.shop, kind: 'office', shop: true, roof: 'flat', ridgeX: ax, wall: 0xd8d2c4, roofColor: 0x4a4f57, seed: 7 };
    town.buildings.push(b);
    walls.push({ ax: b.x0, az: b.z0, bx: b.x1, bz: b.z0 }, { ax: b.x1, az: b.z0, bx: b.x1, bz: b.z1 }, { ax: b.x1, az: b.z1, bx: b.x0, bz: b.z1 }, { ax: b.x0, az: b.z1, bx: b.x0, bz: b.z0 });
    // 駐車ます (2.5 × 5 m): 島の外側から 2 列 (背中合わせ)
    const row = (o0: number, f0: number, f1: number) => {
      for (let f = f0; f <= f1; f += 2.5) {
        const [lx, lz] = at2(f, o0 + 2.5);
        const q: PaintQuad = [];
        for (const [a, c] of [[-0.06, -2.5], [0.06, -2.5], [0.06, 2.5], [-0.06, 2.5]]) {
          const px = lx + ux * a + nx * c, pz = lz + uz * a + nz * c;
          q.push([px, padH(pad, px, pz) + 0.03, pz]);
        }
        paint.push(q);
      }
    };
    const len = (r.s[pad.i1] - r.s[pad.i0]) / 2 - 62;
    row(8, -len, len); row(13, -len, len);
    if (pad.kind === 'sa') row(depth - 26, 14, len);
    // 街灯 (駐車場の中、2列)
    for (let f = -len; f <= len; f += 30) for (const o of [6.5, 19]) {
      const [lx, lz] = at2(f, o), ly = padH(pad, lx, lz);
      town.lamps.push({ x: lx, z: lz, y: ly, dx: nx, dz: nz, base: ly }); box(lx, lz, 0.15);
    }
    // SA: ガソリンスタンド (屋根 24 × 14 m、高さ 5.5 m、柱 4 本 + 計量機 3 台)
    if (pad.kind === 'sa') {
      const [gx, gz] = at2(len - 8, depth - 12), gy = padH(pad, gx, gz);
      for (const [a, c] of [[-9, -5], [9, -5], [-9, 5], [9, 5]]) {
        const px = gx + ux * a + nx * c, pz = gz + uz * a + nz * c;
        posts.push({ x: px, z: pz, y0: gy, y1: gy + 5.5, r: 0.25, color: 0xd9d9d4 }); box(px, pz, 0.3);
      }
      beams.push({ a: [gx - ux * 12, gy + 5.8, gz - uz * 12], b: [gx + ux * 12, gy + 5.8, gz + uz * 12], size: 14, color: 0xe8e8e4 });
      for (const a of [-6, 0, 6]) {
        const px = gx + ux * a, pz = gz + uz * a;
        posts.push({ x: px, z: pz, y0: gy, y1: gy + 1.8, r: 0.45, color: 0xc0392b }); box(px, pz, 0.5);
      }
      boards.push({ x: gx - ux * 12.1, y: gy + 5.8, z: gz - uz * 12.1, nx: -ux, nz: -uz, w: 14, h: 0.9, face: { key: 'guide:red|SHIOMI OIL|', w: 14, h: 0.9 } });
    }
    // 入口の看板
    const tdir = sd < 0 ? 1 : -1, half = (r.s[pad.i1] - r.s[pad.i0]) / 2;
    const [sx, sz] = at2(-tdir * (half - 25), 4), sy = padH(pad, sx, sz);
    posts.push({ x: sx, z: sz, y0: sy, y1: sy + 4.2, r: 0.1, color: 0x9aa0a6 }); box(sx, sz, 0.15);
    boards.push({ x: sx, y: sy + 3.2, z: sz, nx: -tdir * ux, nz: -tdir * uz, w: 2.4, h: 1.6, face: { key: `guide:green|${pad.name}|${pad.kind === 'pa' ? 'P  WC' : 'P  GS  WC'}`, w: 2.4, h: 1.6 } });
  }

  // ---- 峠の頂上・岬の駐車場: 駐車ますと街灯 ----
  for (const pad of sites.pads) {
    if (pad.kind !== 'parking') continue;
    let cx = 0, cz = 0; for (const [x, z] of pad.poly) { cx += x; cz += z; } cx /= pad.poly.length; cz /= pad.poly.length;
    const y = padH(pad, cx, cz);
    town.lamps.push({ x: cx, z: cz, y, dx: 1, dz: 0, base: y }); box(cx, cz, 0.15);
  }

  // ---- コンテナヤード: 岸壁に門型クレーン 2 基、奥にコンテナの山 (半分は空き地) ----
  const yard = sites.pads.find((p) => p.id === 'yard');
  if (yard && yard.road && yard.i0 !== undefined && yard.i1 !== undefined) {
    const r = yard.road;
    const colors = [0xb03a2e, 0x1f618d, 0x117a65, 0xb9770e, 0x6c3483, 0x7b7d7d, 0x2e4053, 0xa04000, 0xd4ac0d, 0x196f3d];
    // 東半分にブロック (6 列 × 8 ベイ、1〜4 段)
    const iA = Math.round(yard.i0 + (yard.i1 - yard.i0) * 0.55), iB = yard.i1 - 8;
    for (let i = iA; i < iB; i += 9) {
      const ux = r.tx[i], uz = r.tz[i], nx = r.tz[i], nz = -r.tx[i];       // n = 海側 (左)
      for (const o0 of [14, 34]) {
        const bx0 = r.x[i] + nx * (r.hw + o0), bz0 = r.z[i] + nz * (r.hw + o0);
        if (!padContains(yard, bx0 + nx * 16, bz0 + nz * 16)) continue;
        // ブロック: 長辺を道路と平行に 2 列 × 6 行
        const rot = Math.atan2(ux, uz);
        for (let row = 0; row < 6; row++) {
          const px = bx0 + nx * row * 2.6, pz = bz0 + nz * row * 2.6;
          if (!padContains(yard, px, pz)) continue;
          const tiers = 1 + Math.floor(rnd() * 4), py = padH(yard, px, pz);
          for (let t = 0; t < tiers; t++) containers.push({ x: px, y: py + t * 2.59, z: pz, rot, len: 12.19, color: colors[Math.floor(rnd() * colors.length)] });
        }
        const cxm = bx0 + nx * 6.5, czm = bz0 + nz * 6.5;
        rect(cxm, czm, ux, uz, 6.3, 7.9);
      }
    }
    // クレーン: 岸壁の線 (海側の端から 10 m 内側)
    for (const f of [0.35, 0.75]) {
      const i = Math.round(yard.i0 + (yard.i1 - yard.i0) * f);
      const far = yard.poly[yard.poly.length - 1 - (i - yard.i0)];
      const nx = r.tz[i], nz = -r.tx[i];
      const x = far[0] - nx * 12, z = far[1] - nz * 12, y = padH(yard, x, z);
      cranes.push({ x, y, z, rot: Math.atan2(nx, nz) });
      // 脚 (4 本、海側・陸側に 2 本ずつ、間隔 16 m × 24 m)
      for (const [a, c] of [[-12, -8], [12, -8], [-12, 8], [12, 8]]) box(x + r.tx[i] * a + nx * c, z + r.tz[i] * a + nz * c, 0.8);
    }
    // 照明 (ヤードの奥、道路沿い)
    for (let i = yard.i0 + 6; i < yard.i1; i += 18) {
      const p = side(r, i, -(r.hw + 3));
      town.lamps.push({ x: p.x, z: p.z, y: p.y, dx: r.tz[i], dz: -r.tx[i], base: p.y }); box(p.x, p.z, 0.15);
    }
  }

  // ---- 漁港: 漁船、灯台 (防波堤の先: 入港して右 = 赤、左 = 白)、消波ブロック ----
  {
    const quay = sites.pads.find((p) => p.id === 'fishport');
    if (quay) {
      const n = quay.poly.length / 2;
      const seaEdge = quay.poly.slice(n);          // 東 → 西
      for (let k = 1; k < seaEdge.length - 1; k += Math.max(1, Math.floor(seaEdge.length / 7))) {
        const [x, z] = seaEdge[k];
        boats.push({ x: x + (rnd() - 0.5) * 2, z: z - 5.5, rot: Math.PI / 2 + (rnd() - 0.5) * 0.12, len: 10 + rnd() * 6, color: rnd() < 0.5 ? 0xf2f2ee : 0x3a6ea5 });
      }
      // 漁協の建物
      const [qx, qz] = quay.poly[Math.floor(n / 2)], qy = padH(quay, qx, qz);
      const b: Building = { x0: qx - 10, z0: qz - 22, x1: qx + 10, z1: qz - 10, y0: qy - 0.3, y1: qy + 6.3, floors: 2, fh: SCALE.floor.house, kind: 'apartment', shop: false, roof: 'flat', ridgeX: true, wall: 0xcfd6d8, roofColor: 0x4a4f57, seed: 11 };
      town.buildings.push(b);
      walls.push({ ax: b.x0, az: b.z0, bx: b.x1, bz: b.z0 }, { ax: b.x1, az: b.z0, bx: b.x1, bz: b.z1 }, { ax: b.x1, az: b.z1, bx: b.x0, bz: b.z1 }, { ax: b.x0, az: b.z1, bx: b.x0, bz: b.z0 });
    }
    const arms = sites.pads.filter((p) => p.kind === 'breakwater');
    for (const id of ['bw-e', 'bw-w']) {
      const segs = arms.filter((p) => p.id.startsWith(id));
      if (!segs.length) continue;
      const lastSeg = segs[segs.length - 1], q = lastSeg.poly;
      const tipX = (q[1][0] + q[2][0]) / 2, tipZ = (q[1][1] + q[2][1]) / 2;
      const ux = (q[1][0] - q[0][0]), uz = (q[1][1] - q[0][1]), ul = Math.hypot(ux, uz);
      harborLights.push({ x: tipX - ux / ul * 3, y: lastSeg.h0, z: tipZ - uz / ul * 3, red: id === 'bw-e' });
      box(tipX - ux / ul * 3, tipZ - uz / ul * 3, 1.2);
      // 消波ブロック: 外海側に 2 列
      for (const sg of segs) {
        const fe = sg.fence[0]?.edge ?? 2, a = sg.poly[fe], b = sg.poly[(fe + 1) % 4];
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]), ex = (b[0] - a[0]) / L, ez = (b[1] - a[1]) / L;
        // 外向き法線 (多角形の中心から離れる向き)
        let cx = 0, cz = 0; for (const [x, z] of sg.poly) { cx += x / 4; cz += z / 4; }
        let ox = -ez, oz = ex; if ((a[0] - cx) * ox + (a[1] - cz) * oz < 0) { ox = -ox; oz = -oz; }
        for (let d = 1.2; d < L - 1; d += 2.3) for (const [o, y] of [[2.0, 0.6], [4.2, -0.4], [3.1, 1.6]]) {
          tetrapods.push({ x: a[0] + ex * (d + (rnd() - 0.5)) + ox * o, y: y + rnd() * 0.3, z: a[1] + ez * (d + (rnd() - 0.5)) + oz * o, rx: rnd() * 6.28, ry: rnd() * 6.28, rz: rnd() * 6.28 });
        }
      }
    }
  }

  // ---- 岬の灯台 ----
  let lighthouse: Roadside['lighthouse'] = null;
  if (sites.lighthouse) {
    const [lx, lz] = sites.lighthouse;
    lighthouse = { x: lx, y: hf.sample(lx, lz), z: lz };
    box(lx, lz, 2.2);
  }

  // ---- PA・SA の島 (縁石と植え込み) の当たり判定 ----
  for (const isl of sites.islands) {
    const P = isl.poly;
    for (let k = 0; k < P.length; k++) { const a = P[k], b = P[(k + 1) % P.length]; walls.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1] }); }
  }
  // ---- 平らな場所の柵・車止め・パラペット ----
  for (const pad of sites.pads) for (const f of pad.fence) {
    const a = pad.poly[f.edge], b = pad.poly[(f.edge + 1) % pad.poly.length];
    walls.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1] });
  }
  void layout;

  return { delineators, mirrors, boards, posts, beams, corners, containers, cranes, boats, tetrapods, harborLights, lighthouse, tunnels, walls };
}

export type { Pad };

/**
 * 瑞都の 歩行者天国とショッピングモール (C5)。
 *
 * 歩行者天国「瑞都中央商店街」: 商業地の 3 区画を 東西に抜ける 幅 14 m の石畳の通り。通りに面する店は すき間なく並び、
 *   両端の入口は ボラード (すき間 1.2 m < 車の幅) で ふさぐ → 車 (自分の車もほかの車も) は入れない。
 *   入口に 名前のゲート、通りに ベンチ・植え込み・街灯、真ん中の区画は アーケード。通りが街路を渡る所は 横断歩道
 * ショッピングモール「瑞都モール」: 街の南 (高速との間)。200 × 120 m・4 階、屋上は駐車場 (斜路の棟つき)、
 *   まわりは 平面の駐車場 (駐車ます・止まっている車・照明)。街路 (z 1080) から 2 か所の出入口。ほかの辺は 生け垣
 */
import { mulberry32, type P2 } from '../geom';
import type { Pad } from '../town/sites';
import { makePad, padH } from '../town/sites';
import type { PaintQuad, Building } from '../town/blocks';
import type { TownStage } from '../town/index';
import { BOLLARD, boxWalls, emptyExtras, mallAtria, type Extras, type StaticCar } from '../town/extras';
import { CAR_SPECS } from '../town/car-types';
import { SCALE } from '../scale';
import { cityNatural } from './def';
import { addStationBuildings } from './rail';
import { cityDistrict } from './blocks';

/** モールの配置 */
export const MALL = {
  pad: [400, 1098, 800, 1296] as const,
  body: [500, 1165, 700, 1285] as const,
  floors: 4, fh: 5.5,
  ramp: [700, 1190, 716, 1262] as [number, number, number, number],
  skylight: [556, 1214, 644, 1236] as [number, number, number, number],
  /** 街路から入る 2 か所 (x の範囲) */
  gates: [[446, 466], [734, 754]] as const,
  name: '瑞都モール',
};

/** モールの敷地 (平らな駐車場) */
export function mallPad(): Pad {
  const [x0, z0, x1, z1] = MALL.pad, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, e = 50;
  const h0 = cityNatural(cx, cz), gx = (cityNatural(cx + e, cz) - cityNatural(cx - e, cz)) / (2 * e), gz = (cityNatural(cx, cz + e) - cityNatural(cx, cz - e)) / (2 * e);
  const poly: P2[] = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  return makePad({ id: 'mall', name: '瑞都モール 駐車場', kind: 'parking', poly, surface: 'asphalt', standalone: false, quay: [], fence: [] }, { x0: cx, z0: cz, h0, gx, gz });
}

/** 駐車場に止める車種 (乗用車・バン) と重み */
const LOT_KINDS: [number, number][] = [[0, 3], [2, 3], [3, 1.6], [4, 0.8], [5, 1], [6, 2.2], [7, 2], [8, 0.6], [9, 0.6], [12, 0.4]];

export function buildCityExtras(st: TownStage): Extras {
  const ex = emptyExtras(), hf = st.terrain.hf, net = st.net, T = st.town, walls = ex.walls;
  const rnd = mulberry32(5150);
  const pick = <V,>(xs: [V, number][]) => { let u = rnd() * xs.reduce((s, x) => s + x[1], 0); for (const [v, w] of xs) { u -= w; if (u <= 0) return v; } return xs[0][0]; };
  const paintQuad = (cx: number, cz: number, ux: number, uz: number, lu: number, lv: number, y: (x: number, z: number) => number) => {
    const vx = -uz, vz = ux, q: PaintQuad = [];
    for (const [a, b] of [[-1, -1], [-1, 1], [1, 1], [1, -1]]) { const x = cx + ux * a * lu / 2 + vx * b * lv / 2, z = cz + uz * a * lu / 2 + vz * b * lv / 2; q.push([x, y(x, z), z]); }
    T.paint.push(q);
  };
  const lamp = (x: number, z: number, y: number, dx: number, dz: number) => { T.lamps.push({ x, z, y, dx, dz, base: y }); boxWalls(walls, x, z, 0.15, 0.15); };

  // ---------------- 歩行者天国 ----------------
  const proms = st.layout.promenades ?? [];
  const gy = (x: number, z: number) => hf.sample(x, z) + 0.06;
  for (const p of proms) {
    const z0 = p.z - p.w / 2, z1 = p.z + p.w / 2, X0 = p.x0 - SCALE.building.setbackCbd, X1 = p.x1 + SCALE.building.setbackCbd;
    // 石畳 (10 m ごと。地形に沿う)
    const n = Math.max(1, Math.round((X1 - X0) / 10));
    for (let k = 0; k < n; k++) {
      const a = X0 + (X1 - X0) * k / n, b = X0 + (X1 - X0) * (k + 1) / n;
      ex.paving.push([[a, gy(a, z0), z0], [a, gy(a, z1), z1], [b, gy(b, z1), z1], [b, gy(b, z0), z0]]);
    }
    // 入口のボラード (両端)。列の途中を抜くと 車が通れるので、地面の決まり (site-map の PLACE.bollard) は 抜かずに 検査 (E1) が見る
    const nb = Math.ceil((p.w - 1.5) / BOLLARD.pitch) + 1;
    for (const [bx, dir] of [[p.x0 + 0.4, 1], [p.x1 - 0.4, -1]] as const) {
      for (let k = 0; k < nb; k++) {
        const z = z0 + 0.75 + (p.w - 1.5) * k / (nb - 1);
        ex.bollards.push({ x: bx, z, y: gy(bx, z) - 0.06, dx: dir, dz: 0 });
        ex.boxes.push({ x: bx, z, ux: 1, uz: 0, hl: BOLLARD.r, hw: BOLLARD.r, y: gy(bx, z) });
      }
      // すき間 (1.2 m) は 車の幅より狭い → 車にとっては 1 本の壁 (建物の面まで)
      walls.push({ ax: bx, az: z0 - 1.5, bx, bz: z1 + 1.5 });
      // 名前のゲート (柱 2 本と 上の看板)
      const gx = bx + dir * 2.2;
      ex.gates.push({ x: gx, z: p.z, y: gy(gx, p.z) - 0.06, dx: dir, dz: 0, span: p.w - 1.2, name: p.name });
      for (const s of [-1, 1]) boxWalls(walls, gx, p.z + s * (p.w / 2 - 0.6), 0.25, 0.25);
    }
    // ベンチ・植え込み・街灯 (両端 6 m は空ける)
    const L = p.x1 - p.x0;
    for (let k = 0, x = p.x0 + 9; x < p.x1 - 6; x += 12, k++) {
      if (k % 2 === 0) {                                  // 植え込み (通りの中央)
        ex.planters.push({ x, z: p.z, y: gy(x, p.z) - 0.06, dx: 0, dz: 1 });
        boxWalls(walls, x, p.z, 0.75, 0.75);
      } else {                                            // ベンチ (両側、通りの中央を向く)
        for (const s of [-1, 1]) {
          const z = p.z + s * (p.w / 2 - 2.0);
          ex.benches.push({ x, z, y: gy(x, z) - 0.06, dx: 0, dz: -s });
          boxWalls(walls, x, z, 0.9, 0.3);
        }
      }
    }
    if (p.arcade) {
      ex.arcades.push({ x0: p.x0, x1: p.x1, z0, z1, y: Math.max(gy(p.x0, p.z), gy(p.x1, p.z)) + 8.8 });
      // アーケードの柱 (6 m ごと、店の前)
      for (let x = p.x0 + 3; x <= p.x1 - 3 + 1e-6; x += (p.x1 - p.x0 - 6) / Math.round((p.x1 - p.x0 - 6) / 6)) for (const s of [-1, 1]) boxWalls(walls, x, p.z + s * (p.w / 2 - 0.35), 0.12, 0.12);
    }
    else for (const s of [-1, 1]) for (let x = p.x0 + 10 + (s > 0 ? 10 : 0); x < p.x1 - 8; x += 20) {
      const z = p.z + s * (p.w / 2 - 0.9);
      lamp(x, z, gy(x, z) - 0.06, 0, -s);
    }
    void L;
  }
  // 通りが 街路を渡る所: 横断歩道 (信号なし)
  for (const a of proms) for (const b of proms) {
    if (b.x0 <= a.x1 || b.x0 - a.x1 > 60 || Math.abs(a.z - b.z) > 1) continue;
    const xm = (a.x1 + b.x0) / 2, h = net.query(xm, a.z, 1);
    if (!h) continue;
    const r = h.road, cw = SCALE.crosswalk, span = r.hw - 0.4;
    const y = (x: number, z: number) => { const q = net.query(x, z, 0.5); return q ? q.h + r.rank * 0.004 + 0.03 : hf.sample(x, z) + 0.03; };
    for (let o = -span + cw.stripe / 2; o <= span - cw.stripe / 2 + 1e-6; o += cw.stripe * 2) paintQuad(xm + o, a.z, 0, 1, a.w - 4, cw.stripe, y);
  }

  // ---------------- ショッピングモール ----------------
  const pad = st.sites.pads.find((q) => q.id === 'mall');
  if (pad) {
    const ph = (x: number, z: number) => padH(pad, x, z);
    const [bx0, bz0, bx1, bz1] = MALL.body, H = MALL.floors * MALL.fh;
    const lo = Math.min(ph(bx0, bz0), ph(bx1, bz0), ph(bx0, bz1), ph(bx1, bz1)), hi = Math.max(ph(bx0, bz0), ph(bx1, bz0), ph(bx0, bz1), ph(bx1, bz1));
    const roofY = hi + H;
    const mall: Building = {
      x0: bx0, z0: bz0, x1: bx1, z1: bz1, y0: lo - 0.3, floor: hi, y1: roofY + 1.1, floors: MALL.floors, fh: MALL.fh, kind: 'office', shop: true, roof: 'flat', ridgeX: true,
      wall: 0xe6e1d6, roofColor: 0x6c6f74, seed: 3,
      mall: { name: MALL.name, ramp: MALL.ramp, entrances: [{ side: 0, at: 0.5 }, { side: 0, at: 0.18 }, { side: 0, at: 0.82 }, { side: 3, at: 0.5 }], skylight: MALL.skylight },
    };
    T.buildings.push(mall);
    const rect = (x0: number, z0: number, x1: number, z1: number) => walls.push({ ax: x0, az: z0, bx: x1, bz: z0 }, { ax: x1, az: z0, bx: x1, bz: z1 }, { ax: x1, az: z1, bx: x0, bz: z1 }, { ax: x0, az: z1, bx: x0, bz: z0 });
    rect(bx0, bz0, bx1, bz1);
    rect(...MALL.ramp);
    for (const a of mallAtria(mall)) rect(...a);
    // 看板: 北の正面 (街路から見える) と 西の面、入口の塔
    ex.signs.push({ x: (bx0 + bx1) / 2, y: roofY - 4.2, z: bz0 - 0.15, nx: 0, nz: -1, w: 44, h: 6.5, text: MALL.name, sub: 'ZUITO MALL', color: '#c8102e' });
    ex.signs.push({ x: bx0 - 0.15, y: roofY - 4.2, z: (bz0 + bz1) / 2, nx: -1, nz: 0, w: 34, h: 5.5, text: MALL.name, sub: 'ZUITO MALL', color: '#c8102e' });
    const pyX = 404, pyZ = 1103;
    ex.pylons.push({ x: pyX, z: pyZ, y: ph(pyX, pyZ), h: 16, sign: { x: pyX, y: ph(pyX, pyZ) + 13, z: pyZ, nx: 0, nz: -1, w: 7, h: 4.5, text: MALL.name, sub: 'P 1,000台', color: '#c8102e' } });
    boxWalls(walls, pyX, pyZ, 0.6, 0.6);
    // 生け垣: 敷地のふち。北 (街路側) は 2 つの出入口を開ける
    const [px0, pz0, px1, pz1] = MALL.pad, e = 0.6;
    const hedge = (ax: number, az: number, bx: number, bz: number) => {
      ex.hedges.push({ ax, az, bx, bz, y: ph((ax + bx) / 2, (az + bz) / 2) });
      walls.push({ ax, az, bx, bz });
    };
    let hx = px0 + e;
    for (const [g0, g1] of MALL.gates) { hedge(hx, pz0 + e, g0, pz0 + e); hx = g1; }
    hedge(hx, pz0 + e, px1 - e, pz0 + e);
    hedge(px1 - e, pz0 + e, px1 - e, pz1 - e); hedge(px1 - e, pz1 - e, px0 + e, pz1 - e); hedge(px0 + e, pz1 - e, px0 + e, pz0 + e);
    // 出入口の 「入口」の 矢印の代わりに 停止線
    for (const [g0, g1] of MALL.gates) paintQuad((g0 + g1) / 2, pz0 + 3, 1, 0, g1 - g0 - 1, SCALE.stopLine.width, (x, z) => ph(x, z) + 0.04);

    // 駐車ます (2.5 × 5 m)。帯 = ます 5 + 通路 6.5 + ます 5。50 m ごとに 7 m の横の通路
    const doors: P2[] = [[(bx0 + bx1) / 2, bz0], [bx0 + (bx1 - bx0) * 0.18, bz0], [bx0 + (bx1 - bx0) * 0.82, bz0], [bx0, (bz0 + bz1) / 2]];
    // 出入口から 建物の前まで まっすぐの 通路 (ますを置かない)
    const lane = MALL.gates.map(([g0, g1]) => [g0 - 1, g1 + 1] as const);
    const stalls = (x0: number, z0: number, x1: number, z1: number, y: (x: number, z: number) => number, occ: (x: number, z: number) => number, roof: boolean, avoid?: [number, number, number, number]) => {
      const skip = (cx: number, cz: number) => (avoid !== undefined && cx > avoid[0] - 2 && cx < avoid[2] + 2 && cz > avoid[1] - 3 && cz < avoid[3] + 3) ||
        (!roof && z0 < bz0 && lane.some(([a, b]) => cx + 1.25 > a && cx - 1.25 < b));
      let made = 0;
      for (let zb = z0; zb + 16.5 <= z1 + 0.01; zb += 16.5) {
        for (const [r0, face] of [[zb, 0], [zb + 11.5, Math.PI]] as const) {
          let col = 0;
          for (let x = x0; x + 2.5 <= x1 + 0.01; x += 2.5) {
            if (col === 20) { col = 0; x += 7 - 2.5; continue; }
            col++;
            const cx = x + 1.25, cz = r0 + 2.5;
            if (skip(cx, cz)) continue;
            made++;
            // 区画線 (ますの左の線。行の最後・通路の前は 右も)
            paintQuad(x, cz, 0, 1, 5, 0.12, (px, pz) => y(px, pz) + 0.04);
            if (x + 5 > x1 + 0.01 || col === 20 || skip(cx + 2.5, cz)) paintQuad(x + 2.5, cz, 0, 1, 5, 0.12, (px, pz) => y(px, pz) + 0.04);
            if (rnd() > occ(cx, cz)) continue;
            const k = pick(LOT_KINDS), spec = CAR_SPECS[k];
            const heading = face + (rnd() < 0.2 ? Math.PI : 0) + (rnd() - 0.5) * 0.04;
            const pa = spec.paints; let t = 0; for (const q of pa) t += q[1]; let u = rnd() * t, color = pa[0][0];
            for (const q of pa) { u -= q[1]; if (u <= 0) { color = q[0]; break; } }
            // ますの中で 少しずれる (ますから はみ出さない)
            const jx = Math.max(0, 2.5 - 0.2 - spec.W - 0.1) * (rnd() - 0.5), jz = Math.max(0, 5 - 0.2 - spec.L - 0.15) * (rnd() - 0.5);
            const car: StaticCar = { kind: k, color, x: cx + jx, y: y(cx, cz), z: cz + jz, heading };
            ex.cars.push(car);
            if (!roof) ex.boxes.push({ x: car.x, z: car.z, ux: -Math.sin(heading), uz: -Math.cos(heading), hl: spec.L / 2, hw: spec.W / 2, y: car.y });
          }
        }
      }
      return made;
    };
    const near = (x: number, z: number) => Math.min(...doors.map(([dx, dz]) => Math.hypot(x - dx, z - dz)));
    const lotOcc = (x: number, z: number) => Math.max(0.12, 0.9 - near(x, z) / 230);
    const bays: [number, number, number, number][] = [[408, 1108, 792, 1158], [408, 1163, 490, 1288], [726, 1163, 792, 1288]];
    for (const [x0, z0, x1, z1] of bays) stalls(x0, z0, x1, z1, ph, lotOcc, false);
    // 照明: 横の通路の 端 (ますの列の横)、1 帯おき。出入口の通路には 置かない
    for (const [x0, z0, x1, z1] of bays) {
      for (let zb = z0; zb + 16.5 <= z1 + 0.01; zb += 16.5 * 2) for (let x = x0 + 50.4; x < x1; x += 57) {
        if (lane.some(([a, b]) => x > a - 0.5 && x < b + 0.5)) continue;
        const z = zb + 2.5; lamp(x, z, ph(x, z), 1, 0);
      }
    }
    // 屋上駐車場 (斜路は 東の棟)。屋上は 車が少なめ
    const roofYf = () => roofY + 0.02;
    stalls(bx0 + 6, bz0 + 5, bx1 - 6, bz1 - 5, roofYf, () => 0.35, true, MALL.skylight);
    for (let x = bx0 + 30; x < bx1 - 10; x += 50) for (const z of [bz0 + 13.25, bz1 - 13.25]) T.lamps.push({ x, z, y: roofY, dx: 1, dz: 0, base: roofY });
  }
  addStationBuildings(st, ex);
  addNeon(st, ex);
  return ex;
}

/**
 * 夜に光る看板 (C8)。商業地 (第 2 スクランブルのまわり) と 歩行者天国の 店のビルに:
 *  通りに面した面の 店先の帯 (横長)、突き出し看板 (縦長・両面)、6 階以上の一部は 屋上の広告塔。
 * 面が 道路か 歩行者天国に面しているかは 面の 6 m 外で調べる
 */
function addNeon(st: TownStage, ex: Extras) {
  const hf = st.terrain.hf, net = st.net, rnd = mulberry32(8080);
  const proms = st.layout.promenades ?? [];
  const onProm = (x: number, z: number) => proms.find((p) => x > p.x0 && x < p.x1 && Math.abs(z - p.z) < p.w / 2);
  const ri = (n: number) => Math.floor(rnd() * n);
  for (const b of st.town.buildings) {
    if (!b.shop || b.tower || b.mall) continue;
    const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
    const faces = [
      { mx: cx, mz: b.z0, nx: 0, nz: -1, len: b.x1 - b.x0 }, { mx: b.x1, mz: cz, nx: 1, nz: 0, len: b.z1 - b.z0 },
      { mx: cx, mz: b.z1, nx: 0, nz: 1, len: b.x1 - b.x0 }, { mx: b.x0, mz: cz, nx: -1, nz: 0, len: b.z1 - b.z0 },
    ];
    let roofDone = false;
    for (const f of faces) {
      const px = f.mx + f.nx * 6, pz = f.mz + f.nz * 6, prom = onProm(px, pz);
      const street = !prom && cityDistrict(cx, cz) === 'shop' && net.query(px, pz, 4) !== null;
      if ((!prom && !street) || f.len < 7) continue;
      const ax = -f.nz, az = f.nx;                                  // 面に沿う向き
      const g = hf.sample(f.mx, f.mz), top = (b.floor ?? b.y0 + 0.3) + b.fh;    // 店の階の上
      const fy = Math.max(g + 3.2, top + 0.15);
      // 店先の帯
      if (prom || rnd() < 0.6) {
        const w = Math.min(f.len - 1.6, prom ? 6.5 : 9), h = Math.min(Math.max(w / 4.4, 0.9), 2);
        ex.neon.push({ kind: 'h', x: f.mx + f.nx * 0.18, y: fy + h / 2, z: f.mz + f.nz * 0.18, nx: f.nx, nz: f.nz, w, h, design: ri(16), both: false, back: 0.3, post: 0, blink: false });
      }
      // 突き出し看板 (面の端寄り。面に直角に 両面)
      if (rnd() < (prom ? 0.75 : 0.55)) {
        const side = rnd() < 0.5 ? -1 : 1, along = side * (f.len / 2 - 1.0);
        const w = prom ? 1.0 : 1.5, out = w / 2 + 0.35;
        const cap = prom?.arcade ? g + 8.4 : b.y1 - 0.6;
        const y0 = fy + 1.6, h = Math.min(prom ? 3.2 + rnd() * 2.4 : Math.min(b.floors * b.fh * 0.55, 15), cap - y0);
        if (h > 2) ex.neon.push({ kind: 'v', x: f.mx + ax * along + f.nx * out, y: y0 + h / 2, z: f.mz + az * along + f.nz * out, nx: ax, nz: az, w, h, design: ri(8), both: true, back: 0.22, post: 0, blink: rnd() < 0.15, toWall: [-f.nx, -f.nz] });
      }
      // 屋上の広告塔 (道路側の 1 面だけ)
      if (street && !roofDone && b.floors >= 6 && f.len >= 14 && rnd() < 0.35) {
        roofDone = true;
        const w = Math.min(f.len * 0.7, 16), h = w * 0.27, post = 1.6;
        ex.neon.push({ kind: 'h', x: f.mx - f.nx * 2.5, y: b.y1 + post + h / 2, z: f.mz - f.nz * 2.5, nx: f.nx, nz: f.nz, w, h, design: ri(16), both: false, back: 0.5, post, blink: rnd() < 0.2 });
      }
    }
  }
}

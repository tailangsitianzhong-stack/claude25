/**
 * 潮見ステージ (街・峠・高速) の検査 (ブラウザ不要)。  npm run check:stage
 * - 道路の寸法 (車線幅・全幅) が規格どおりか
 * - 各道路の最小半径・最大勾配が規格の範囲か
 * - 交差点・合流で路面の高さがつながっているか
 * - 道路が海に沈んでいないか / 地形に埋もれていないか
 * - 全道路を自動操縦で両方向に走り切れるか (壁への接触・スピン・水没なし)
 */
import { Car } from '../src/car';
import { SECTIONS, sectionWidth, SCALE, type RoadType } from '../src/stage/scale';
import { maxGrade, minRadius, mulberry32, segProject, type P2 } from '../src/stage/geom';
import { LEVEL_SEP, type Road } from '../src/stage/roads';
import { TownStage } from '../src/stage/town/index';
import { newGround } from '../src/stage/stage';
import { StanceFollower, wheelGaps } from '../src/stage/stance';
import { padAt, padContains, padH } from '../src/stage/town/sites';
import { KIND_SIZE, KIND_FRONT, KIND_BACK, TrafficSim, agentBoxes, laneCount, signalAxis, pointAt, type Agent } from '../src/stage/town/traffic';
import { TougeAttack, tougeCourses } from '../src/stage/town/touge';
import { CrossingSystem, WARN_T, LOWER_T, RAISE_T } from '../src/stage/town/crossings';
import { CAR, buildTrainGeos } from '../src/stage/town/train-model';
import { TRAIN_LEN, TrainSystem, trackOffset, trainLat as trainLatAt, HEADWAY, DWELL, VMAX } from '../src/stage/town/trains';
import { PLAT, FOOT, HOUSE, POLE_SPACING, WIRE_H, FENCE } from '../src/stage/town/rail-side';
import { railFrame, railHeadY } from '../src/stage/town/rail-profile';
import { CAR_SPECS, validateCarSpecs } from '../src/stage/town/car-types';
import { buildCarGeometry, buildTrailerGeometry, buildWheelGeometry } from '../src/stage/town/car-model';
import { buildParking, ParkedIndex, type ParkedCar } from '../src/stage/town/parking';
import { Forest, forestCover, ROCK_EDGE, ROCK_SLOPE, STRIDE, ROAD_CLEAR, RAIL_CLEAR, PORTAL_CLEAR, MAX_SLOPE, HAIRPIN_R, HAIRPIN_CLEAR, SOLID_EDGE, TRUNK_HALF } from '../src/stage/town/forest';
import { Ground, WATER_SPEC, isChannel, channelSurface, pondRho, PORTAL_HILL, HOOD_DEPTH, hoodHalf } from '../src/stage/terrain';
import { ForestPicker, FOREST_BUDGET, TRIS, INST } from '../src/stage/town/forest-lod';
import { buildTreeGeometries } from '../src/stage/town/forest-scene';
import { buildWaterScene } from '../src/stage/town/water-scene';
import { buildFieldMap, Crop, CROP_NAMES } from '../src/stage/town/fields';
import { rectCorners, inRect, type Rect } from '../src/stage/town/farm';
import { FarmScene } from '../src/stage/town/farm-scene';
import * as THREE from 'three';
import { createCity } from '../src/stage/city/index';
import { rectRange } from '../src/stage/town/terrace';
import { clearOfRoads } from '../src/stage/town/blocks';
import { cityNatural, CITY_CONST } from '../src/stage/city/def';
import { cityDistrict, CITY_DISTRICT } from '../src/stage/city/blocks';
import { NearInstances } from '../src/stage/town/near-instances';
import { RET } from '../src/stage/retaining';
import { towerParts } from '../src/stage/town/tower';
import { BBuf, addBuilding, addTower } from '../src/stage/town/townscape';
import { BOLLARD, mallAtria } from '../src/stage/town/extras';
import { Site, siteNames, PLACE } from '../src/stage/town/site-map';
import { PROBE_DEF } from './probe-def';
import { CSTATION, PIER, SHIOMI_WEST_END, deckHalf, outerLat } from '../src/stage/city/rail';
import { inGate } from '../src/travel';
import { newGround as newGround2, type Gate, type Stage } from '../src/stage/stage';

let failed = 0;
function check(name: string, ok: boolean, detail: string) {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${detail}`);
  if (!ok) failed++;
}

// ---- 規格 (幅員) ----
{
  const want: Record<RoadType, number> = { expressway: 31.5, boulevard: 35, avenue: 24, coast: 7.5, touge: 6.5, 'touge-wide': 7.5, link: 9, arterial: 20, collector: 12, local: 7, railway: 8.6, rural: 6, farm: 4.4 };
  const bad: string[] = [];
  for (const k of Object.keys(want) as RoadType[]) {
    const s = SECTIONS[k], w = sectionWidth(s);
    if (Math.abs(w - want[k]) > 1e-6 || (k !== 'railway' && (s.laneWidth < (k === 'farm' ? 2.2 : 2.75) || s.laneWidth > 3.5))) bad.push(`${k} ${w}m 車線${s.laneWidth}m`);
  }
  check('道路の幅員が規格どおり', bad.length === 0, bad.join(', ') || '13種類すべて一致 (車線 2.75〜3.5m、農道は 2.2m×2 のすれ違い幅、鉄道は複線 8.6m)');
  check('車の寸法', SCALE.car.length === 4.6 && SCALE.car.width === 1.78, `${SCALE.car.length}×${SCALE.car.width}m`);
}

const t0 = Date.now();
const st = new TownStage();
const forestAtStart = st.forest.built;
const buildMs = Date.now() - t0;
const net = st.net, hf = st.terrain.hf;
check('ステージ生成時間', buildMs < 3000, `${buildMs}ms (${Object.entries(st.phaseMs).sort((a, b) => b[1] - a[1]).filter(([, v]) => v >= 20).map(([k, v]) => `${k} ${v}`).join('・')})`);

const isStreet = (r: Road) => r.type === 'arterial' || r.type === 'collector' || r.type === 'local';

// ---- 線形 (半径・勾配) ----
for (const r of net.roads) {
  const pts: P2[] = Array.from({ length: r.n }, (_, i) => [r.x[i], r.z[i]]);
  const g = maxGrade(r.h, r.s, 50).grade;
  const R = isStreet(r) ? Infinity : minRadius(pts, 14).R;
  const sec = r.sec;
  const okR = isStreet(r) || R >= sec.minRadius * 0.95;
  const okG = g <= sec.maxGrade + 0.3;
  if (!isStreet(r) || !okR || !okG)
    check(`線形 ${r.id} (${r.name})`, okR && okG, `${(r.length / 1000).toFixed(2)}km 最小R ${isStreet(r) ? '-' : R.toFixed(0)}m (規格 ${sec.minRadius}) 最大勾配 ${g.toFixed(1)}% (規格 ${sec.maxGrade})`);
}

// ---- 交差点の段差 / 海・地形 ----
{
  let worst = 0, where = '', joins = 0;
  for (const r of net.roads) for (const e of [0, r.n - 1]) {
    // 相手の道路ごとに最も近い区間の路面と比べる
    const near = new Map<Road, { d: number; h: number }>();
    net.forEachNear(r.x[e], r.z[e], 40, (o, k, t, d, side) => {
      if (o === r || d > o.hw || Math.abs(o.level(k, t) - r.h0[e]) > LEVEL_SEP) return;   // 立体交差は除く
      const c = near.get(o);
      if (!c || d < c.d) near.set(o, { d, h: o.surfaceH(k, t, side * d) });
    });
    joins += near.size;
    for (const [o, c] of near) {
      const dh = Math.abs(c.h - r.h[e]);
      if (dh > worst) { worst = dh; where = `${r.id}→${o.id}`; }
    }
  }
  check('交差点・合流で路面がつながる', joins > 50 && worst < 0.1, `${joins}か所 最大段差 ${worst.toFixed(3)}m ${where}`);

  let lowest = Infinity, lowId = '', buried = 0, buriedAt = '';
  for (const r of net.roads) for (let i = 0; i < r.n; i++) {
    if (r.h[i] < lowest) { lowest = r.h[i]; lowId = r.id; }
    // トンネルとその坑口 (6 m) は除く
    let nearT = false; for (let k = Math.max(0, i - 3); k <= Math.min(r.n - 1, i + 3); k++) if (r.struct[k] === 1) nearT = true;
    if (nearT) continue;
    const d = hf.sample(r.x[i], r.z[i]) - r.h[i];
    if (d > buried) { buried = d; buriedAt = `${r.id} (${r.x[i].toFixed(0)}, ${r.z[i].toFixed(0)})`; }
  }
  check('道路が海面より上', lowest > 1, `最低 ${lowest.toFixed(1)}m (${lowId})`);
  check('道路が地形に埋もれない (トンネルを除く)', buried < 0.05, `地形が路面より最大 ${buried.toFixed(3)}m 上 ${buriedAt}`);
  // トンネル: 天井 (路面 + 8 m) の上に地形がある / 高架: 床版の下 (路面 − 2.5 m) より地形が低い
  {
    let cover = Infinity, coverAt = '', clear = Infinity, clearAt = '', nT = 0, nV = 0;
    for (const r of net.roads) for (let i = 0; i < r.n; i++) {
      const st = r.struct[i];
      if (!st) continue;
      // 坑口・橋台の近く (8 m) は除く (覆いと橋台で隠れる)
      let edge = false; for (let k = Math.max(0, i - 4); k <= Math.min(r.n - 1, i + 4); k++) if (r.struct[k] !== st && !(k === 0 || k === r.n - 1)) edge = true;
      if (edge) continue;
      for (const o of [-r.hw, 0, r.hw]) {
        const x = r.x[i] - r.tz[i] * o, z = r.z[i] + r.tx[i] * o, g = hf.sample(x, z), y = r.surfaceH(i, 0, o);
        if (st === 2 && net.onOtherRoad(r, x, z, 0.5)) continue;     // ランプが合流する所 (床版が広がる)
        if (st === 1) { nT++; if (g - (y + 8) < cover) { cover = g - (y + 8); coverAt = `${r.id} (${x.toFixed(0)}, ${z.toFixed(0)})`; } }
        else { nV++; if (y - 2.5 - g < clear) { clear = y - 2.5 - g; clearAt = `${r.id} (${x.toFixed(0)}, ${z.toFixed(0)})`; } }
      }
    }
    check('トンネルの天井の上に地形がある', nT > 0 && cover > 1, `土かぶり 最小 ${cover.toFixed(1)}m ${coverAt}`);
    check('高架の床版の下に空きがある', nV > 0 && clear > 1, `最小 ${clear.toFixed(1)}m ${clearAt}`);
  }
}

// ---- 街 (M1): 建物・小物・橋 ----
{
  const T = st.town;
  // 建物は どの道路の「舗装 + 歩道」からも 0.8 m 以上離れる
  let worst = Infinity, at = '';
  for (const b of T.buildings) {
    const pts: [number, number][] = [];
    for (let k = 0; k <= 4; k++) { const u = k / 4; pts.push([b.x0 + (b.x1 - b.x0) * u, b.z0], [b.x0 + (b.x1 - b.x0) * u, b.z1], [b.x0, b.z0 + (b.z1 - b.z0) * u], [b.x1, b.z0 + (b.z1 - b.z0) * u]); }
    for (const [x, z] of pts) net.forEachNear(x, z, 30, (o, _i, _t, d) => {
      const gap = d - o.hw - o.sec.sidewalk;
      if (gap < worst) { worst = gap; at = `${o.id} (${x.toFixed(0)}, ${z.toFixed(0)})`; }
    });
  }
  check(`建物が道路・歩道にかからない (${T.buildings.length}棟)`, worst >= 0.75, `最も近い建物 ${worst.toFixed(2)}m ${at}`);
  // B3: 街区の内側。区画の中心 (外周の列の裏) が 建物・路地・駐車場・校庭・公園で埋まる。建物どうしは重ならない
  {
    const L = st.layout, TW = L.town, lots = L.lots;
    let blocks = 0, filled = 0; const emptyAt: string[] = [];
    for (let x = TW.x0; x < TW.x1; x += TW.cell) for (let z = TW.z0; z < TW.z1; z += TW.cell) {
      const x0 = x + 25, x1 = x + TW.cell - 25, z0 = z + 25, z1 = z + TW.cell - 25;
      const ring = lots.filter((l) => l.x < x + TW.cell && l.x + l.w > x && l.z < z + TW.cell && l.z + l.d > z);
      if (ring.length < 6) continue;              // 川・線路・神社などで 区画にならない所
      blocks++;
      // 中心 70 m 角を 5 m 格子で見て、6 割以上が 敷地か公園
      let n = 0, hit = 0;
      for (let px = x0; px <= x1; px += 5) for (let pz = z0; pz <= z1; pz += 5) {
        n++;
        if (ring.some((l) => px >= l.x - 3 && px <= l.x + l.w + 3 && pz >= l.z - 3 && pz <= l.z + l.d + 3) || L.groves.some((g) => g.d !== undefined && Math.hypot(px - g.x, pz - g.z) < g.r)) hit++;
      }
      if (hit / n >= 0.6) filled++; else if (emptyAt.length < 3) emptyAt.push(`(${x + 60},${z + 60}) ${(hit / n * 100).toFixed(0)}%`);
    }
    const uses = { path: 0, parking: 0, yard: 0 } as Record<string, number>;
    for (const l of lots) if (l.use) uses[l.use]++;
    const parks = L.groves.filter((g) => g.d !== undefined).length;
    check('街区の内側 (B3): 区画の中心が 建物・路地・駐車場・校庭・公園で埋まる (8 割以上の区画)', blocks > 100 && filled / blocks >= 0.8,
      `${filled}/${blocks} 区画 (${(filled / blocks * 100).toFixed(0)}%)、路地 ${uses.path}・駐車場 ${uses.parking}・校庭/広場 ${uses.yard}・公園 ${parks}${emptyAt.length ? '、空いている例 ' + emptyAt.join(' / ') : ''}`);
    const B = T.buildings, cell = new Map<number, number[]>(), key = (i: number, j: number) => i * 4096 + j;
    let over = 0, overAt = '';
    B.forEach((b, k) => { for (let i = Math.floor(b.x0 / 40); i <= Math.floor(b.x1 / 40); i++) for (let j = Math.floor(b.z0 / 40); j <= Math.floor(b.z1 / 40); j++) { const c = key(i, j); if (!cell.has(c)) cell.set(c, []); cell.get(c)!.push(k); } });
    const seen = new Set<number>();
    for (const ks of cell.values()) for (let p = 0; p < ks.length; p++) for (let q = p + 1; q < ks.length; q++) {
      const A = B[ks[p]], C = B[ks[q]], id = Math.min(ks[p], ks[q]) * 100000 + Math.max(ks[p], ks[q]);
      if (seen.has(id)) continue; seen.add(id);
      if (Math.min(A.x1, C.x1) - Math.max(A.x0, C.x0) > 0.05 && Math.min(A.z1, C.z1) - Math.max(A.z0, C.z0) > 0.05) { over++; if (!overAt) overAt = ` 例 (${A.x0.toFixed(0)}, ${A.z0.toFixed(0)})`; }
    }
    check('建物どうしが重ならない', over === 0, `重なり ${over} 組${overAt}`);
  }
  const hs = T.buildings.map((b) => b.y1 - b.y0), floorsOk = T.buildings.every((b) => b.floors >= 1 && b.floors <= 20);
  // 階数 × 階高 + 基礎 0.3 m。斜面の敷地では低い側が最大 4 m 長くなる (段差の基礎)
  const step = T.buildings.map((b) => b.y1 - b.y0 - b.floors * b.fh - (b.kind === 'office' ? 0.6 : 0.3) - 0.3);
  const houses = T.buildings.filter((b) => b.kind === 'house');
  check('建物の高さ (階数 × 階高)', floorsOk && Math.max(...hs) < 80 && houses.every((b) => b.floors === 2 && b.fh === 3.0) && Math.max(...step) < 4 && Math.min(...step) > -0.01,
    `最高 ${Math.max(...hs).toFixed(0)}m、住宅は2階 × 3.0m、斜面の基礎の段差 最大 ${Math.max(...step).toFixed(1)}m`);
  // 街灯・電柱・信号・踏切の柱は舗装の上に立たない
  let onPave = 0, pw = '';
  for (const [name, list] of [['街灯', T.lamps], ['電柱', T.poles], ['信号', T.signals], ['踏切', T.crossings]] as const) for (const p of list) {
    const dMin = new Map<Road, number>();
    net.forEachNear(p.x, p.z, 20, (o, i, t, d) => { if (o.type !== 'railway' && Math.abs(o.level(i, t) - p.y) < LEVEL_SEP) dMin.set(o, Math.min(dMin.get(o) ?? Infinity, d)); });
    for (const [o, d] of dMin) {
      // 中央分離帯の踏切の柱は 分離帯の幅の中 (縁から 0.15 m 以上内側) ならよい
      const inMedian = 'median' in p && p.median && o === p.road && d < o.sec.median / 2 - 0.15;
      if (d < o.hw + 0.2 && !inMedian) { onPave++; pw = `${name} (${p.x.toFixed(0)}, ${p.z.toFixed(0)}) on ${o.id}`; }
    }
  }
  check(`柱が車道に立たない (街灯${T.lamps.length} 電柱${T.poles.length} 信号${T.signals.length} 踏切${T.crossings.length})`, onPave === 0, onPave ? `${onPave} 本 例: ${pw}` : 'すべて車道の外');
  // 信号: 腕の下の路面から 灯器の高さが 5.0〜6.0 m (盛土・高架の交差点でも 低くならない)
  let sigLo = Infinity, sigHi = -Infinity, sigAt = '';
  for (const sg of T.signals) {
    const th = Math.atan2(sg.dx, sg.dz), ax = sg.x + 5.0 * Math.cos(th), az = sg.z - 5.0 * Math.sin(th), h = net.query(ax, az, 1.0);
    if (!h) continue;
    const hd = sg.y + SCALE.signal.height - h.h;
    if (hd < sigLo) { sigLo = hd; sigAt = `(${sg.x.toFixed(0)}, ${sg.z.toFixed(0)})`; }
    sigHi = Math.max(sigHi, hd);
  }
  check(`信号の灯器の高さ (${T.signals.length} 基): 腕の下の路面から 5.0〜6.0 m`, sigLo >= 5.0 && sigHi <= 6.0, `最低 ${sigLo.toFixed(2)} m ${sigAt}、最高 ${sigHi.toFixed(2)} m`);
  // 跨線橋 (B1): 大通りは 線路と z 240・360 の道の上を越える。床版の下 (路面 − 1.7 m) から 架線 (レールの頭 + 5.2 m) まで 0.4 m 以上、道路の上は 4.5 m 以上。
  // 下を通る道路とは 交差点にならない (信号なし)。南北の街路は 線路の街区で切れて 踏切がない
  {
    const av = net.roads.find((r) => r.id === 'avenue')!, rail = net.roads.find((r) => r.type === 'railway')!;
    const under = (o: Road) => { let lo = Infinity; for (let i = 0; i < av.n; i++) { if (av.struct[i] !== 2) continue; net.forEachNear(av.x[i], av.z[i], 30, (q, k, t, d) => { if (q === o && d <= q.hw + 0.3) lo = Math.min(lo, av.h[i] - 1.7 - q.level(k, t)); }); } return lo; };
    const cRail = under(rail) - 0.3 - 5.2, c240 = under(net.roads.find((r) => r.id === 'sz240')!), c360 = under(net.roads.find((r) => r.id === 'sz360')!);
    const sigBad = T.signals.filter((sg) => Math.abs(sg.x) < 25 && sg.z > 200 && sg.z < 400).length;
    const cut = net.roads.filter((r) => /^sxs?-?\d+$/.test(r.id) && r.type === 'local').every((r) => Math.max(...r.z) <= 241 || Math.min(...r.z) >= 359);
    check('跨線橋: 大通りが 線路と z 240・360 の道の上を越え、架線まで 0.4 m・道路の上 4.5 m 以上。下の道路と交差点にならず、街路は 線路の街区で切れる',
      cRail >= 0.4 && c240 >= 4.5 && c360 >= 4.5 && sigBad === 0 && cut,
      `架線との すき間 ${cRail.toFixed(2)} m、z 240 の道の上 ${c240.toFixed(2)} m、z 360 の道の上 ${c360.toFixed(2)} m、跨線橋の下の信号 ${sigBad}、街路の切れ目 ${cut ? 'OK' : 'NG'}`);
  }
  // 線路沿いの柵 (B2): 両側に連続して立ち、切れ目は 踏切・跨線橋の下・駅舎の北・切土だけ。道路・建物・柱・遮断機・ホームにかからず、当たり判定の壁がある
  {
    const rs = st.railSide!, rail = rs.rail, F = rs.fence;
    const pos = (s: number, side: number) => { const f = railFrame(rail, s); return [f.x - f.tz * side * FENCE.lat, f.z + f.tx * side * FENCE.lat] as const; };
    let posts = 0, onRoad = 0, nearB = Infinity, nearP = Infinity, inZone = 0, minGap = Infinity, ex = '';
    const props = [...T.lamps, ...T.poles, ...T.signals, ...T.crossings];
    for (const run of F) for (const s of run.s) {
      posts++;
      const [x, z] = pos(s, run.side), y = rail.h[railFrame(rail, s).i];
      net.forEachNear(x, z, 30, (o, i, t, d) => { if (o !== rail && Math.abs(o.level(i, t) - y) < LEVEL_SEP && d < o.hw + 0.3) { onRoad++; ex = `${o.id} (${x.toFixed(0)}, ${z.toFixed(0)})`; } });
      if (rs.zones.some(([a, b]) => s > a && s < b)) inZone++;
      for (const b of T.buildings) { const dx = Math.max(b.x0 - x, 0, x - b.x1), dz = Math.max(b.z0 - z, 0, z - b.z1); if (dx < 5 && dz < 5) nearB = Math.min(nearB, Math.hypot(dx, dz)); }
      for (const p of props) { const d = Math.hypot(p.x - x, p.z - z); if (d < nearP) nearP = d; }
    }
    // ホーム・駅舎・跨線橋の柱とは 重ならない (線路の中心線からの横位置: ホームの外 7.125、跨線橋の柱の外 7.625、駅舎 8.6〜)
    const platOut = PLAT.edge + PLAT.width, footOut = platOut + 0.5;
    // 切れ目: 各側で 隣り合う柱の s が 5 m を超えて離れている所
    const gaps: string[] = [];
    for (const side of [-1, 1]) {
      const ss = F.filter((r) => r.side === side).map((r) => [r.s[0], r.s[r.s.length - 1]]).sort((a, b) => a[0] - b[0]);
      for (let k = 1; k < ss.length; k++) { const g = ss[k][0] - ss[k - 1][1]; minGap = Math.min(minGap, g); gaps.push(`${side > 0 ? '南' : '北'}${g.toFixed(0)}`); }
    }
    let wallN = 0; for (const w of rs.walls) if (w.y0 !== undefined && w.y1 !== undefined && Math.abs((w.y1 - w.y0) - 4) < 0.01) wallN++;
    check(`線路沿いの柵: 両側に ${posts} 本の柱、切れ目は ${gaps.length} か所 (踏切・跨線橋・駅舎・切土)。道路・建物・柱・踏切の範囲にかからない`,
      F.some((r) => r.side === 1) && F.some((r) => r.side === -1) && onRoad === 0 && inZone === 0 && nearB >= 0.2 && nearP >= 0.5 && FENCE.lat > footOut + 0.3 && wallN > posts * 0.8 && minGap >= 6,
      `道路の上 ${onRoad}、踏切の範囲の柱 ${inZone}、建物まで 最小 ${nearB.toFixed(2)} m、街灯・電柱・信号・踏切の柱まで 最小 ${nearP.toFixed(2)} m、ホームの外 ${platOut.toFixed(2)} m・跨線橋の柱の外 ${footOut.toFixed(2)} m、当たり判定の壁 ${wallN} 枚、最小の切れ目 ${minGap.toFixed(0)} m${ex ? ' 例: ' + ex : ''}\n    切れ目: ${gaps.join(' ')}`);
  }
  // 橋: 水面から床版の下まで 0.5 m 以上
  let minClr = Infinity, cw = '';
  const rivers = st.layout.waterways.map((w, n) => ({ w, lv: st.terrain.water[n].levels })).filter((o) => !isChannel(o.w.kind));
  for (const b of T.bridges) for (let i = b.i0; i <= b.i1; i++) {
    // 橋の下にある川 (中心線から 橋をかける幅 + 4 m 以内) の いちばん近い点の水面
    let best = Infinity, lvl = -Infinity;
    for (const { w, lv } of rivers) for (let k = 0; k < w.pts.length; k++) { const R = w.pts, d = Math.hypot(R[k][0] - b.road.x[i], R[k][1] - b.road.z[i]); if (d < best && d < WATER_SPEC[w.kind].bridgeR + 4) { best = d; lvl = lv[k]; } }
    if (best === Infinity) continue;
    const c = b.road.h[i] - 1.0 - lvl;
    if (c < minClr) { minClr = c; cw = b.road.id; }
  }
  check(`橋の下の空き (${T.bridges.length}か所)`, minClr > 0.5, `水面から床版の下まで 最小 ${minClr.toFixed(2)}m (${cw})`);
}

// ---- M2: 峠のカーブ・平らな場所の継ぎ目・付属物の位置 ----
{
  const RS = st.roadside;
  // カーブ表: 西峠はヘアピン (推奨 20〜30 km/h)、東峠は流れる中速コーナー (推奨 35 km/h 以上)
  const W = RS.corners.filter((c) => c.road.id === 'wtouge'), E = RS.corners.filter((c) => c.road.id === 'etouge');
  const hairW = W.filter((c) => c.angle > 2.4);
  const advE = Math.min(...E.map((c) => c.adv));
  check('峠のカーブ (推奨速度 V²=127R(i+f), f=0.15)', hairW.length >= 3 && hairW.every((c) => c.adv >= 20 && c.adv <= 30) && advE >= 35,
    `西峠 ${W.length}か所 (ヘアピン ${hairW.length}: R ${hairW.map((c) => c.R.toFixed(0)).join('/')}m 推奨 ${hairW.map((c) => c.adv).join('/')}km/h) / 東峠 ${E.length}か所 最小R ${Math.min(...E.map((c) => c.R)).toFixed(0)}m 推奨 ${advE}km/h〜`);

  // 平らな場所と道路の継ぎ目: 舗装の端のすぐ外 (平らな場所の中) と舗装の端の高さの差
  let seam = 0, seamAt = '', nSeam = 0;
  for (const p of st.sites.pads) {
    if (!p.road || p.i0 === undefined || p.i1 === undefined || !p.side) continue;
    const r = p.road;
    for (let i = p.i0; i <= p.i1; i++) {
      const o = p.side * (r.hw + 0.05), x = r.x[i] - r.tz[i] * o, z = r.z[i] + r.tx[i] * o;
      if (!padContains(p, x, z)) continue;
      nSeam++;
      const d = Math.abs(padH(p, x, z) - r.surfaceH(i, 0, p.side * r.hw));
      if (d > seam) { seam = d; seamAt = `${p.id} (${x.toFixed(0)}, ${z.toFixed(0)})`; }
    }
  }
  check('PA・SA・駐車場と道路の継ぎ目の段差', nSeam > 50 && seam < 0.03, `${nSeam}点 最大 ${(seam * 100).toFixed(1)}cm ${seamAt}`);

  // 標識の柱・デリニエーター・ミラーが走行車線にかからない
  let bad = 0, badAt = '';
  const onLane = (x: number, z: number, rad: number, what: string) => {
    // 道路ごとに中心線までの最短距離
    const dmin = new Map<Road, number>();
    net.forEachNear(x, z, 30, (o, _i, _t, d) => { if (o.type !== 'railway') dmin.set(o, Math.min(d, dmin.get(o) ?? Infinity)); });
    for (const [o, d] of dmin) {
      const a = o.sec.median / 2 + o.sec.innerShoulder, b = a + o.sec.lanesPerSide * o.sec.laneWidth;
      if (d + rad > a && d - rad < b) { bad++; badAt = `${what} (${x.toFixed(0)}, ${z.toFixed(0)}) on ${o.id} d=${d.toFixed(2)}`; }
    }
  };
  for (const p of RS.posts) onLane(p.x, p.z, p.r, '柱');
  for (const p of RS.delineators) onLane(p.x, p.z, 0.05, 'デリニエーター');
  for (const p of RS.mirrors) onLane(p.x, p.z, 0.1, 'ミラー');
  check(`付属物が走行車線にかからない (柱${RS.posts.length} デリニエーター${RS.delineators.length} ミラー${RS.mirrors.length})`, bad === 0, bad ? `${bad} 例: ${badAt}` : 'すべて車線の外');
}

// ---- 峠を速く走る: カーブの頂点の速度と、半径から出す限界 √(a g R) を比べる ----
for (const LAT of [0.7, 0.9]) {
  const DT = 1 / 240, g = newGround();
  const rows: string[] = [];
  let worstRatio = Infinity, allDone = true, allHits = 0;
  for (const id of ['wtouge', 'etouge']) for (const dir of [1, -1]) {
    const r = net.roads.find((q) => q.id === id)!;
    const sec = r.sec, off = sec.laneWidth / 2;
    const idx = Array.from({ length: r.n }, (_, k) => (dir > 0 ? k : r.n - 1 - k));
    const px: number[] = [], pz: number[] = [], ps: number[] = [];
    for (const i of idx) {
      px.push(r.x[i] + dir * r.tz[i] * off); pz.push(r.z[i] - dir * r.tx[i] * off);
      ps.push(ps.length ? ps[ps.length - 1] + Math.hypot(px[px.length - 1] - px[px.length - 2], pz[pz.length - 1] - pz[pz.length - 2]) : 0);
    }
    const N = px.length, L = ps[N - 1], kap = new Float64Array(N), vmax = new Float64Array(N);
    for (let k = 1; k < N - 1; k++) {
      const h1 = Math.atan2(pz[k] - pz[k - 1], px[k] - px[k - 1]), h2 = Math.atan2(pz[k + 1] - pz[k], px[k + 1] - px[k]);
      let dh = h2 - h1; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      kap[k] = Math.abs(dh) / Math.max(1, (ps[k + 1] - ps[k - 1]) / 2);
    }
    // 曲率を ±15 m でならす (経路点の細かい揺れで減速しすぎないように)
    for (let k = 0; k < N; k++) {
      let s = 0, n = 0; for (let j = k; j >= 0 && ps[k] - ps[j] < 15; j--) { s += kap[j]; n++; } for (let j = k + 1; j < N && ps[j] - ps[k] < 15; j++) { s += kap[j]; n++; }
      vmax[k] = Math.min(140 / 3.6, Math.sqrt((LAT * 9.81) / Math.max(s / n, 1e-4)));
    }
    vmax[N - 1] = 0;
    for (let k = N - 2; k >= 0; k--) vmax[k] = Math.min(vmax[k], Math.sqrt(vmax[k + 1] ** 2 + 2 * 7.0 * (ps[k + 1] - ps[k])));
    const c = new Car(); c.assist = 0.45;
    c.reset(px[0], pz[0], Math.atan2(-(px[1] - px[0]), -(pz[1] - pz[0])));
    const vAt = new Float64Array(N).fill(Infinity);
    let k = 0, t = 0, hits = 0, offT = 0, spin = false;
    while (t < L / 5 + 60) {
      while (k < N - 1 && (px[k + 1] - c.x) ** 2 + (pz[k + 1] - c.z) ** 2 <= (px[k] - c.x) ** 2 + (pz[k] - c.z) ** 2) k++;
      if (ps[k] > L - 12) break;
      const spd = Math.hypot(c.vx, c.vz), look = 3 + spd * 0.3;
      let j = k; while (j < N - 1 && ps[j] - ps[k] < look) j++;
      const dx = px[j] - c.x, dz = pz[j] - c.z, Ld = Math.max(1e-3, Math.hypot(dx, dz));
      const s = (dx * Math.cos(c.heading) - dz * Math.sin(c.heading)) / Ld;
      const kp = (2 * s) / Ld, ff = (kp * Math.max(spd * spd, 30)) / (1.1 * 9.81);
      const vt = Math.max(4, vmax[k]), ease = Math.max(0, 1 - Math.max(0, Math.abs(c.beta) - 0.06) * 5);
      st.ground(c.x, c.z, g);
      c.update(DT, { throttle: (spd < vt - 1 ? 1 : spd < vt ? 0.4 : 0) * ease, brake: spd > vt + 0.5 ? Math.min(1, (spd - vt) / 2) : 0, steer: Math.max(-1, Math.min(1, ff * 1.15 + s * 1.5 + c.beta * 2.5)), handbrake: 0 }, g);
      if (st.collide(c) > 0) { hits++; if (process.env.STAGE_DEBUG) { const q = net.query(c.x, c.z, 20); console.log('  接触', id, dir, c.x.toFixed(1), c.z.toFixed(1), 'off', q?.off.toFixed(2), 'v', (spd * 3.6).toFixed(0), 'k', k, 'R', (1 / Math.max(1e-4, vmax[k] ** 2 / (LAT * 9.81))).toFixed(0)); } }
      if (!g.onRoad) offT += DT;
      if (Math.abs(c.beta) > 1.2) { spin = true; break; }
      vAt[dir > 0 ? k : N - 1 - k] = Math.min(vAt[dir > 0 ? k : N - 1 - k], spd);
      t += DT;
    }
    const done = ps[k] > L - 12;
    if (!done || spin || offT > 0.5) allDone = false;
    allHits += hits;
    // 各カーブ: 頂点付近の最低速度
    const cs = st.roadside.corners.filter((q) => q.road === r).sort((a, b) => a.R - b.R).slice(0, 3);
    const parts = cs.map((cn) => {
      let v = Infinity; for (let i = cn.i0; i <= cn.i1; i++) v = Math.min(v, vAt[i]);
      const lim = Math.sqrt(LAT * 9.81 * cn.R);
      worstRatio = Math.min(worstRatio, v / lim);
      return `R${cn.R.toFixed(0)} 推奨${cn.adv} 限界${(lim * 3.6).toFixed(0)} 実測${(v * 3.6).toFixed(0)}`;
    });
    rows.push(`${id}${dir > 0 ? '→' : '←'} ${done ? '完走' : '停止'} ${(t).toFixed(0)}s 接触${hits} 路外${offT.toFixed(1)}s | ${parts.join(', ')}`);
  }
  // 0.7g はガードレールに触れずに走り切れること。0.9g は限界の目安として結果だけ出す (触れてもよい)
  const strict = LAT < 0.8;
  check(`峠を横G ${LAT}g で走る${strict ? '' : ' (参考: 限界付近)'} (きついカーブ3つの頂点の速度 km/h)`, strict ? allDone && allHits === 0 && worstRatio > 0.85 : allDone, '\n    ' + rows.join('\n    '));
}

// ---- 全道路を自動操縦で両方向に ----
function driveAll(st: TownStage, label: string) {
  const net = st.net;
  // ほかの車は いない状態で走る (交通の検査で出した車を 消す)
  const keep = st.traffic.maxAgents; st.traffic.maxAgents = 0; st.traffic.agents.length = 0;
  const DT = 1 / 240;
  const g = newGround();
  const results: string[] = [];
  let total = 0, simT = 0;
  const tw = Date.now();
  let gapMax = 0, gapAt = ''; const gapBad = new Set<string>(); const gapAll: number[] = [];
  const stf = new StanceFollower();
  for (const r of net.roads) for (const dir of [1, -1]) {
    if (r.type === 'railway') continue;
    if (r.sec.oneWay && dir < 0) continue;            // ランプは一方通行
    // 左側通行: 進行方向の左側の車線の中心を走る
    const sec = r.sec, off = sec.oneWay ? 0 : sec.median / 2 + sec.innerShoulder + (sec.lanesPerSide - 0.5) * sec.laneWidth;
    const idx = Array.from({ length: r.n }, (_, k) => (dir > 0 ? k : r.n - 1 - k));
    const px: number[] = [], pz: number[] = [], ps: number[] = [];
    for (const i of idx) {
      const lx = dir * r.tz[i], lz = -dir * r.tx[i];
      px.push(r.x[i] + lx * off); pz.push(r.z[i] + lz * off);
      ps.push(ps.length ? ps[ps.length - 1] + Math.hypot(px[px.length - 1] - px[px.length - 2], pz[pz.length - 1] - pz[pz.length - 2]) : 0);
    }
    const N = px.length, L = ps[N - 1];
    // 速度計画: 曲率から上限 (横G 0.6g・設計速度の1.3倍まで)、後ろから減速 4.5m/s² で間に合うように
    const vmax = new Float64Array(N);
    for (let k = 0; k < N; k++) {
      const a = Math.max(0, k - 1), b = Math.min(N - 1, k + 1);
      let ka = 0;
      if (b - a === 2) {
        const h1 = Math.atan2(pz[k] - pz[a], px[k] - px[a]), h2 = Math.atan2(pz[b] - pz[k], px[b] - px[k]);
        let dh = h2 - h1; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        ka = Math.abs(dh) / Math.max(1, (ps[b] - ps[a]) / 2);
      }
      vmax[k] = Math.min((sec.designSpeed * 1.3) / 3.6, Math.sqrt((0.6 * 1.1 * 9.81) / Math.max(ka, 1e-4)));
    }
    vmax[N - 1] = 0;
    for (let k = N - 2; k >= 0; k--) vmax[k] = Math.min(vmax[k], Math.sqrt(vmax[k + 1] ** 2 + 2 * 4.5 * (ps[k + 1] - ps[k])));

    const c = new Car(); c.assist = 0.45;
    c.reset(px[0], pz[0], Math.atan2(-(px[1] - px[0]), -(pz[1] - pz[0])));
    st.setLevel(r.h[idx[0]]);
    stf.snap(st, c.x, c.z, c.heading);
    let stepN = 0, k = 0, t = 0, hits = 0, hitPrev = false, spin = false, water = false, offT = 0, maxBeta = 0;
    const limit = L / 4 + 40;
    while (t < limit) {
      // 最寄りの経路点を前方へ探す
      while (k < N - 1 && (px[k + 1] - c.x) ** 2 + (pz[k + 1] - c.z) ** 2 <= (px[k] - c.x) ** 2 + (pz[k] - c.z) ** 2) k++;
      if (ps[k] > L - 12) break;
      const spd = Math.hypot(c.vx, c.vz);
      const look = 3 + spd * 0.3;
      let j = k; while (j < N - 1 && ps[j] - ps[k] < look) j++;
      const dx = px[j] - c.x, dz = pz[j] - c.z, Ld = Math.max(1e-3, Math.hypot(dx, dz));
      const s = (dx * Math.cos(c.heading) - dz * Math.sin(c.heading)) / Ld;
      // ピュアパシュート: 目標点を通る円の曲率 → 舵 (フル舵 ≒ グリップ限界の曲率 μg/v²)
      const kap = (2 * s) / Ld, steerFF = (kap * Math.max(spd * spd, 30)) / (1.1 * 9.81);
      const vt = Math.max(4, vmax[k]);
      const ease = Math.max(0, 1 - Math.max(0, Math.abs(c.beta) - 0.06) * 5);
      st.ground(c.x, c.z, g);
      st.setLevel(g.y);
      c.update(DT, { throttle: (spd < vt - 1 ? 1 : spd < vt ? 0.4 : 0) * ease, brake: spd > vt + 0.5 ? Math.min(1, (spd - vt) / 3) : 0,
        steer: Math.max(-1, Math.min(1, steerFF * 1.15 + s * 1.5 + c.beta * 2.5)), handbrake: 0 }, g);
      const hit = st.collide(c) > 0;
      if (hit && !hitPrev) {
        hits++;
        if (process.env.STAGE_DEBUG) { const q = net.query(c.x, c.z, 20); console.log('  接触', r.id, dir, c.x.toFixed(1), c.z.toFixed(1), 'off', q?.off.toFixed(2), 'hw', r.hw, 'v', (Math.hypot(c.vx, c.vz) * 3.6).toFixed(0), 'road', q?.road.id); }
      }
      hitPrev = hit;
      if (++stepN % 4 === 0) {
        stf.update(st, c.x, c.z, c.heading, DT * 4);
        for (const gp of wheelGaps(st, c.x, c.z, c.heading, stf)) {
          gapAll.push(Math.abs(gp));
          if (process.env.GAP_DEBUG && Math.abs(gp) > 0.03) console.log('  gap', r.id, c.x.toFixed(1), c.z.toFixed(1), (gp * 100).toFixed(1), 'cm', st.net.query(c.x, c.z, 20)?.road.id);
          if (Math.abs(gp) > 0.03) gapBad.add(r.id);
          if (Math.abs(gp) > gapMax) { gapMax = Math.abs(gp); gapAt = `${r.id} (${c.x.toFixed(0)},${c.z.toFixed(0)}) 向き${(c.heading*57.3).toFixed(0)}° v${(Math.hypot(c.vx,c.vz)*3.6).toFixed(0)}`; }
        }
      }
      if (!g.onRoad) offT += DT;
      maxBeta = Math.max(maxBeta, Math.abs(c.beta));
      if (Math.abs(c.beta) > 1.2) spin = true;
      if (g.water) water = true;
      t += DT;
      if (spin || water || !Number.isFinite(c.x)) break;
    }
    const done = ps[k] > L - 12;
    simT += t; total++;
    const ok = done && hits === 0 && !spin && !water && offT < 1;
    if (!ok) results.push(`${r.id}${dir > 0 ? '→' : '←'} ${done ? '完走' : `${ps[k].toFixed(0)}/${L.toFixed(0)}m で停止`} 接触${hits} 路外${offT.toFixed(1)}s β最大${(maxBeta * 57.3).toFixed(0)}°${spin ? ' スピン' : ''}${water ? ' 水没' : ''}`);
  }
  check(`${label}走行中のタイヤと路面の隙間 (4輪の接地点から当てはめた車体の面との差、全道路)`, gapAll.length > 0 && (gapAll.filter(v => v > 0.03).length / gapAll.length) < 0.0005, `3cm超 ${(gapAll.filter(v => v > 0.03).length / gapAll.length * 100).toFixed(3)}% / p99 ${((gapAll.sort((a, b) => a - b)[Math.floor(gapAll.length * 0.99)] ?? 0) * 100).toFixed(1)}cm 最大 ${(gapMax * 100).toFixed(1)}cm (${gapAt}) 3cm超の道路: ${[...gapBad].join(',')}`);
  check(`${label}全道路を自動操縦で両方向に走破 (${total}本)`, results.length === 0,
    results.length ? '\n    ' + results.join('\n    ') : `走行 ${(simT / 60).toFixed(0)}分ぶん (計算 ${((Date.now() - tw) / 1000).toFixed(1)}s)`);
  st.traffic.maxAgents = keep;
}
driveAll(st, '');

// ---- 交通 (M3) ----
{
  const g = st.traffic.g;
  const sig = g.nodes.filter((n) => n.signal).length;
  // 交差点の数と、どの流入にも行き先があること
  const dead = g.nodes.flatMap((n) => n.approaches.filter((a) => !(n.moves.get(a) ?? []).length).map((a) => `${a.road.id}@(${n.x.toFixed(0)},${n.z.toFixed(0)})`));
  check('交通: 交差点のつながり', g.nodes.length > 200 && sig >= 20 && dead.length === 0, `交差点 ${g.nodes.length} (信号 ${sig})、行き先のない流入 ${dead.length}${dead.length ? ': ' + dead.slice(0, 6).join(' ') : ''}`);
  // IC: 本線 → ランプ (分流) と ランプ → 本線 (合流) が全部あること
  const icMoves: string[] = [];
  for (const ic of st.layout.interchanges) for (const rid of ic.ramps) {
    const has = g.nodes.some((n) => [...n.moves.values()].some((l) => l.some((m) => m.from.road.id === rid || m.to.road.id === rid)));
    if (!has) icMoves.push(rid);
  }
  check('交通: IC のランプが道路網につながっている', icMoves.length === 0, icMoves.length ? icMoves.join(', ') : `${st.layout.interchanges.length} か所 × 4 本`);
  // 自車のいない街で 4 か所 × 3 分ずつ動かす: 重なり・信号無視・動けない車
  // 当たりの箱 (中心・向き・半分の長さと幅) どうしの重なり。箱は 85 % に縮めて見る
  type Box = { x: number; z: number; L: number; W: number; ax: number[][] };
  const mk = (x: number, z: number, h: number, hl: number, hw: number, k = 0.85): Box => { const fx = -Math.sin(h), fz = -Math.cos(h); return { x, z, L: hl * k, W: hw * k, ax: [[fx, fz], [-fz, fx]] }; };
  const boxes = (c: Agent) => { const out: Box[] = []; agentBoxes(c, (x, z, h, hl, hw) => out.push(mk(x, z, h, hl, hw))); return out; };
  const sat = (A: Box, B: Box) => {
    const dx = B.x - A.x, dz = B.z - A.z;
    for (const [ux, uz] of [...A.ax, ...B.ax]) {
      const ra = A.L * Math.abs(A.ax[0][0] * ux + A.ax[0][1] * uz) + A.W * Math.abs(A.ax[1][0] * ux + A.ax[1][1] * uz);
      const rb = B.L * Math.abs(B.ax[0][0] * ux + B.ax[0][1] * uz) + B.W * Math.abs(B.ax[1][0] * ux + B.ax[1][1] * uz);
      if (Math.abs(dx * ux + dz * uz) > ra + rb) return false;
    }
    return true;
  };
  const obb = (a: Agent, b: Agent) => { const A = boxes(a), B = boxes(b); return A.some((p) => B.some((q) => sat(p, q))); };
  const tr0 = Date.now();
  let overlaps = 0, stuckMax = 0, entered = 0, red = 0, vSum = 0, vN = 0, heavyFast = 0;
  let parkHit = 0, pulledOut = 0, pulledIn = 0, busStops = 0, busOff = 0, artMax = 0;
  // 街のトレーラー: 交差点を曲がる間、車体の 4 隅と横の中ほどが舗装 (+30 cm) の上にあるか
  let trTown = 0, trCurb = 0;
  const trTurnSet = new Set<string>();
  const trCurbAt: string[] = [];
  const onPave = (x: number, z: number, y: number) => { let ok = false; net.forEachNear(x, z, 12, (o, i, t, d) => { if (o.type !== 'railway' && Math.abs(o.level(i, t) - y) < 3 && d <= o.hw + 0.3) ok = true; }); return ok; };
  const parkAt: string[] = [];
  const seen = new Set<number>(), kindN = CAR_SPECS.map(() => 0), kindV = CAR_SPECS.map(() => [0, 0]);
  const ovAt: string[] = [];
  // 8 場面 + 街なか (バス停のそば) 4 場面
  const cityAt = [0, 1, 2, 3].map((i) => { const b = st.busStops[Math.floor((i + 0.5) * st.busStops.length / 4)]; return [b.x, b.z, 9 + i]; });
  for (const [px, pz, seed] of [[0, 400, 1], [0, 1300, 2], [-1250, 1500, 3], [400, -700, 4], [0, 400, 5], [0, 1300, 6], [-1250, 1500, 7], [1300, 1400, 8], ...cityAt]) {
    const sim = new TrafficSim(g, seed);
    sim.maxAgents = 84;
    // 路上駐車 (発進・駐車) とバス停
    const parked = new ParkedIndex(buildParking(net, g, st.busStops, undefined, st.town.levels));
    sim.attachCurb(parked, st.busStops);
    for (const n of g.nodes) n.occupants.clear();
    const y = (net.query(px, pz, 4.5)?.h ?? 0) + 30;      // 自車は道路の上にいない扱い
    const pl = { x: px, z: pz, y, vx: 0, vz: 0, heading: 0 };
    const s0 = { ...sim.stats };
    let t = 1000;
    for (let k = 0; k < 3600; k++) {
      sim.update(0.05, t, pl, () => false); t += 0.05;
      if (k % 4) continue;
      const A = sim.agents;
      for (let i = 0; i < A.length; i++) {
        if (process.env.STAGE_DEBUG && A[i].stuckT > 60 && A[i].stuckT > stuckMax && Math.floor(A[i].stuckT / 30) !== Math.floor(stuckMax / 30)) {
          console.log('  停止', A[i].stuckT.toFixed(0), A[i].road.id, A[i].x.toFixed(0), A[i].z.toFixed(0), A[i].s.toFixed(0), A[i].dir, A[i].turn ? 'turn ' + A[i].turn.move.from.road.id + '>' + A[i].turn.move.to.road.id : '', 'wait', (A[i] as any).waitNode?.id);
          for (const b of A) if (b !== A[i] && Math.hypot(b.x - A[i].x, b.z - A[i].z) < 40) console.log('     ', b.road.id, b.x.toFixed(0), b.z.toFixed(0), b.v.toFixed(1), b.stuckT.toFixed(0), b.turn ? 'turn ' + b.turn.move.from.road.id + '>' + b.turn.move.to.road.id : '');
        }
        stuckMax = Math.max(stuckMax, A[i].stuckT); vSum += A[i].v; vN++;
        if (!seen.has(seed * 100000 + A[i].id)) { seen.add(seed * 100000 + A[i].id); kindN[A[i].kind]++; }
        if (A[i].road.type === 'expressway' && A[i].v > 5) { kindV[A[i].kind][0] += A[i].v; kindV[A[i].kind][1]++; }
        if (CAR_SPECS[A[i].kind].heavy && A[i].road.type === 'expressway' && !A[i].turn && laneCount(A[i].road) >= 3 && A[i].lane >= laneCount(A[i].road) - 1) heavyFast++;
        const sp = CAR_SPECS[A[i].kind];
        if (sp.bus && !A[i].turn && !['avenue', 'arterial', 'collector'].includes(A[i].road.type) && Math.hypot(A[i].x - px, A[i].z - pz) > 80) busOff++;
        if (A[i].art) { let d = A[i].heading - A[i].art!.heading; d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); artMax = Math.max(artMax, d); }
        // 走っている車と路上駐車の重なり
        const bi = boxes(A[i]);
        parked.near(A[i].x, A[i].z, 20, (c) => {
          if (Math.abs(c.y - A[i].y) > 3 || Math.hypot(c.x - A[i].x, c.z - A[i].z) > 20) return;
          const pb = mk(c.x, c.z, c.heading, KIND_SIZE[c.kind][0] / 2, KIND_SIZE[c.kind][1] / 2);
          if (bi.some((q) => sat(q, pb))) { parkHit++; if (parkAt.length < 4) parkAt.push(`${CAR_SPECS[A[i].kind].id}${A[i].curb ? '/' + A[i].curb!.phase : ''}@${A[i].road.id}`); }
        });
        for (let j = i + 1; j < A.length; j++) {
          const a = A[i], b = A[j];
          if (Math.abs(a.y - b.y) > 3 || Math.hypot(a.x - b.x, a.z - b.z) > 30 || !obb(a, b)) continue;
          overlaps++; if (ovAt.length < 4) ovAt.push(`${a.road.id}/${b.road.id} (${a.x.toFixed(0)},${a.z.toFixed(0)})${process.env.STAGE_DEBUG ? ` ${a.kind}/${b.kind} v${a.v.toFixed(1)}/${b.v.toFixed(1)} s${a.s.toFixed(1)}/${b.s.toFixed(1)} d${a.dir}/${b.dir} ${a.turn ? "T" : ""}${b.turn ? "T" : ""}` : ""}`);
        }
      }
    }
    entered += sim.stats.entered - s0.entered; red += sim.stats.redRun - s0.redRun;
    pulledOut += sim.stats.pulledOut; pulledIn += sim.stats.pulledIn; busStops += sim.stats.busStops;
  }
  // 街のトレーラーを多めに出す場面 (大通りと幹線街路の交差点のまわり) × 3 分: 曲がる所の内輪差と重なり
  {
    const TI = CAR_SPECS.findIndex((c) => c.trailer), mix0 = CAR_SPECS[TI].mix.town;
    CAR_SPECS[TI].mix.town = 20;
    const av = net.roads.find((r) => r.type === 'avenue')!;
    const pts = [[0, -120], [av.x[Math.floor(av.n * 0.3)], av.z[Math.floor(av.n * 0.3)]], [av.x[Math.floor(av.n * 0.6)], av.z[Math.floor(av.n * 0.6)]]];
    for (let q = 0; q < pts.length; q++) {
      const [px, pz] = pts[q], seed = 30 + q;
      const sim = new TrafficSim(g, seed);
      sim.maxAgents = 84;
      sim.attachCurb(new ParkedIndex(buildParking(net, g, st.busStops, undefined, st.town.levels)), st.busStops);
      for (const n of g.nodes) n.occupants.clear();
      const pl = { x: px, z: pz, y: (net.query(px, pz, 4.5)?.h ?? 0) + 30, vx: 0, vz: 0, heading: 0 };
      let t = 1000;
      for (let k = 0; k < 3600; k++) {
        sim.update(0.05, t, pl, () => false); t += 0.05;
        if (k % 4) continue;
        const A = sim.agents;
        for (let i = 0; i < A.length; i++) {
          const a = A[i];
          stuckMax = Math.max(stuckMax, a.stuckT);
          if (a.kind === TI && a.road.type !== 'expressway') {
            if (!seen.has(-(seed * 100000 + a.id))) { seen.add(-(seed * 100000 + a.id)); trTown++; }
            if (a.turn) trTurnSet.add(`${seed}:${a.id}:${a.turn.move.from.road.id}`);
            if (a.turn || a.through) agentBoxes(a, (x, z, h, hl, hw) => {
              const fx = -Math.sin(h), fz = -Math.cos(h);
              for (const [p, q2] of [[1, 1], [1, -1], [-1, 1], [-1, -1], [0, 1], [0, -1]]) if (!onPave(x + fx * p * hl - fz * q2 * hw, z + fz * p * hl + fx * q2 * hw, a.y)) { trCurb++; if (trCurbAt.length < 3) trCurbAt.push(`${a.road.id}@${x.toFixed(0)},${z.toFixed(0)}`); return; }
            });
            if (a.art) { let d = a.heading - a.art.heading; d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); artMax = Math.max(artMax, d); }
          }
          for (let j = i + 1; j < A.length; j++) {
            const b = A[j];
            if (Math.abs(a.y - b.y) > 3 || Math.hypot(a.x - b.x, a.z - b.z) > 30 || !obb(a, b)) continue;
            overlaps++; if (ovAt.length < 4) ovAt.push(`${a.road.id}/${b.road.id} (${a.x.toFixed(0)},${a.z.toFixed(0)})${process.env.STAGE_DEBUG ? ` ${a.kind}/${b.kind} v${a.v.toFixed(1)}/${b.v.toFixed(1)} s${a.s.toFixed(1)}/${b.s.toFixed(1)} d${a.dir}/${b.dir} ${a.turn ? "T" : ""}${b.turn ? "T" : ""}` : ""}`);
          }
        }
      }
      entered += sim.stats.entered; red += sim.stats.redRun;
    }
    CAR_SPECS[TI].mix.town = mix0;
  }
  for (const n of g.nodes) n.occupants.clear();
  check(`交通: 車種が ${CAR_SPECS.length} 車種とも出る、大型寄りは追い越し車線に入らない、バスは幹線だけ`, kindN.every((n) => n >= 3) && heavyFast === 0 && busOff === 0,
    `出た台数 ${CAR_SPECS.map((c, i) => `${c.name} ${kindN[i]}`).join(' / ')}、大型寄りが追い越し車線にいた回数 ${heavyFast}、幹線の外のバス ${busOff}`);
  check('交通: 路上駐車の発進・空いた枠への駐車・バス停、走る車と駐車の重なりなし', parkHit === 0 && pulledOut > 20 && pulledIn > 10 && busStops >= 5 && artMax < 0.9,
    `発進 ${pulledOut} 回、駐車 ${pulledIn} 回、バス停に停車 ${busStops} 回、走る車と駐車の重なり ${parkHit}${parkAt.length ? ' (' + parkAt.join(' ') + ')' : ''}、トレーラーの折れ角 最大 ${(artMax * 57.3).toFixed(0)}°`);
  const trTurns = trTurnSet.size;
  check('交通: 街のトレーラーが交差点を曲がる (内輪差で縁石に乗らない)', trTown >= 3 && trTurns >= 2 && trCurb === 0,
    `街を走ったトレーラー ${trTown} 台、曲がった ${trTurns} 回、舗装の外へ出た ${trCurb}${trCurbAt.length ? ' (' + trCurbAt.join(' ') + ')' : ''}`);
  check('交通: 街・IC の 12 場面 + トレーラー多めの 3 場面 × 3 分の模擬 (84 台)', overlaps === 0 && red === 0 && stuckMax < 90 && entered > 500,
    `交差点の通過 ${entered} 回、車どうしの重なり ${overlaps}${ovAt.length ? ' (' + ovAt.join(' ') + ')' : ''}、赤信号で進入 ${red}、最長の停止 ${stuckMax.toFixed(0)}s、平均 ${(vSum / Math.max(1, vN) * 3.6).toFixed(0)}km/h (計算 ${((Date.now() - tr0) / 1000).toFixed(1)}s)`);
}

// ---- 路上駐車 ----
{
  const list: ParkedCar[] = st.parked.list, g = st.traffic.g;
  const bad: string[] = [];
  const corners = (c: ParkedCar) => { const [L, W] = KIND_SIZE[c.kind], fx = -Math.sin(c.heading), fz = -Math.cos(c.heading), rx = -fz, rz = fx; return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => [c.x + fx * a * L / 2 + rx * b * W / 2, c.z + fz * a * L / 2 + rz * b * W / 2]); };
  let tooNear = 0, onOther = 0, inLane = 0, overlap = 0, offCurb = 0;
  for (const c of list) {
    for (const n of g.nodes) if (Math.hypot(n.x - c.x, n.z - c.z) < n.r + 12) tooNear++;
    const r = c.road, sec = r.sec, inner = sec.median / 2 + sec.innerShoulder + sec.lanesPerSide * sec.laneWidth;
    const hw = r.hw;
    // 道路の中心線からの横の距離 (舗装の端 = hw)
    const q = net.nearest(c.x, c.z, c.y);
    for (const [x, z] of corners(c)) {
      net.forEachNear(x, z, 3, (o, i, t, d) => { if (o !== r && o.type !== 'railway' && Math.abs(o.level(i, t) - c.y) < 3 && d - o.hw < 0.3) onOther++; });
      const e = net.nearest(x, z, c.y);
      if (e.r === r) { if (e.d < inner - 0.05) inLane++; if (e.d > hw - 0.05) offCurb++; }
    }
    void q;
  }
  // 駐車どうしの重なり
  const bucket = new Map<string, ParkedCar[]>();
  for (const c of list) { const k = `${Math.floor(c.x / 20)},${Math.floor(c.z / 20)}`; (bucket.get(k) ?? bucket.set(k, []).get(k)!).push(c); }
  for (const c of list) for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) for (const o of bucket.get(`${Math.floor(c.x / 20) + gx},${Math.floor(c.z / 20) + gz}`) ?? []) {
    if (o.id <= c.id || Math.abs(o.y - c.y) > 3 || Math.hypot(o.x - c.x, o.z - c.z) > 7) continue;
    const A = corners(c), B = corners(o);
    const axes = [[A[1][0] - A[0][0], A[1][1] - A[0][1]], [A[2][0] - A[1][0], A[2][1] - A[1][1]], [B[1][0] - B[0][0], B[1][1] - B[0][1]], [B[2][0] - B[1][0], B[2][1] - B[1][1]]];
    let sep = false;
    for (const [ax, az] of axes) { const pa = A.map(([x, z]) => x * ax + z * az), pb = B.map(([x, z]) => x * ax + z * az); if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) { sep = true; break; } }
    if (!sep) { overlap++; if (process.env.STAGE_DEBUG) console.log('  駐車重なり', c.road.id, c.side, c.s.toFixed(0), c.kind, '|', o.road.id, o.side, o.s.toFixed(0), o.kind, c.x.toFixed(0), c.z.toFixed(0)); }
  }
  if (tooNear) bad.push(`交差点の近く ${tooNear}`); if (onOther) bad.push(`ほかの道路の舗装にかかる ${onOther}`);
  if (inLane) bad.push(`走行車線にかかる ${inLane}`); if (overlap) bad.push(`駐車どうしの重なり ${overlap}`); if (offCurb) bad.push(`縁石の外 ${offCurb}`);
  const byType: Record<string, number> = {};
  for (const c of list) byType[c.road.type] = (byType[c.road.type] ?? 0) + 1;
  check('路上駐車: 交差点・ほかの道路・走行車線を避け、重ならない', list.length > 100 && bad.length === 0, bad.length ? bad.join(', ') : `${list.length} 台 (${Object.entries(byType).map(([k, v]) => `${k} ${v}`).join(' / ')}、14 車種のうち ${new Set(list.map((c) => c.kind)).size} 種)`);
}

// ---- バス停 ----
{
  const g = st.traffic.g, bad: string[] = [];
  for (const b of st.busStops) {
    const r = b.road;
    for (const n of g.nodes) if (Math.hypot(n.x - b.x, n.z - b.z) < n.r + 15) { bad.push(`交差点の近く ${r.id}`); break; }
    // 標柱は舗装の外 (歩道)、バスの止まる位置は走行車線の外へ寄っている
    const e = net.nearest(b.x, b.z, b.y);
    if (e.r === r && e.d < r.hw + 0.2) bad.push(`標柱が車道 ${r.id}`);
    const sec = r.sec, inner = sec.median / 2 + sec.innerShoulder + sec.lanesPerSide * sec.laneWidth;
    if (Math.abs(b.lat) - 2.485 / 2 < inner - 0.5 || Math.abs(b.lat) + 2.485 / 2 > r.hw) bad.push(`バスの止まる位置 ${r.id}`);
    // 止まる所の前後に路上駐車がない
    for (const c of st.parked.list) if (c.road === r && Math.sign(c.off) === Math.sign(b.lat) && Math.abs(c.s - b.s) < 10.43 / 2 + KIND_SIZE[c.kind][0] / 2 + 8) { bad.push(`駐車と重なる ${r.id}`); break; }
  }
  check('バス停: 交差点から離れ、標柱は歩道、止まる所に駐車がない', st.busStops.length >= 12 && bad.length === 0, bad.length ? bad.slice(0, 6).join(', ') : `${st.busStops.length} か所 (待合所つき ${st.busStops.filter((b) => b.shelter).length})`);
}

// ---- 車種表 (ほかの車の寸法とシルエット) ----
{
  const bad = validateCarSpecs();
  check(`車種表: 寸法・輪郭・タイヤ・地上高の整合 (${CAR_SPECS.length}車種)`, bad.length === 0, bad.length ? bad.join(', ') : CAR_SPECS.map((c) => `${c.name} ${c.L}×${c.W}×${c.H}`).join(' / '));
}

// ---- 生成した車体と車種表・衝突箱の一致 ----
{
  const bad: string[] = [], info: string[] = [];
  let triMax = 0;
  for (const c of CAR_SPECS) {
    for (const lod of [0, 1, 2] as const) {
      const g = buildCarGeometry(c, lod); g.computeBoundingBox();
      const b = g.boundingBox!, p = g.getAttribute('position').array as Float32Array;
      let finite = true; for (const v of p) if (!Number.isFinite(v)) { finite = false; break; }
      const L = b.max.z - b.min.z, W = b.max.x - b.min.x, H = b.max.y;
      // 全長・全幅・全高は車種表と 3 cm 以内 (ドアミラーは幅に含めない)、底は地面より下に出ない、前後・左右は対称に近い
      if (!finite) bad.push(`${c.id} LOD${lod}: 座標が不正`);
      if (Math.abs(L - c.L) > 0.08) bad.push(`${c.id} LOD${lod}: 全長 ${L.toFixed(3)} ≠ ${c.L}`);
      if (H < c.H - 0.03 || H > c.H + (c.roofItem ? 0.17 : 0.03)) bad.push(`${c.id} LOD${lod}: 全高 ${H.toFixed(3)} ≠ ${c.H}`);
      if (c.tractor ? W > c.W + 0.35 || W < Math.max(...c.plan.map((q) => q[1])) * c.W - 0.05 : W > c.W + 0.35 || W < c.W - 0.03) bad.push(`${c.id} LOD${lod}: 全幅 ${W.toFixed(3)} (表 ${c.W})`);
      if (b.min.y < -0.005) bad.push(`${c.id} LOD${lod}: 地面の下 ${b.min.y.toFixed(3)}`);
      if (Math.abs(b.min.z + b.max.z) > 0.1) bad.push(`${c.id} LOD${lod}: 前後の中心がずれている`);
      if (lod === 0) triMax = Math.max(triMax, p.length / 9);
      if (lod === 0) info.push(`${c.name} ${(p.length / 9).toFixed(0)}`);
    }
  }
  for (const c of CAR_SPECS) if (c.trailer) for (const lod of [0, 1, 2] as const) {
    const g = buildTrailerGeometry(c, lod); g.computeBoundingBox();
    const b = g.boundingBox!, L = b.max.z - b.min.z, W = b.max.x - b.min.x, t = c.trailer;
    if (Math.abs(L - t.len) > 0.06 || Math.abs(b.max.y - t.top) > 0.03 || W > c.W + 0.08 || b.min.y < -0.005) bad.push(`${c.id} トレーラー LOD${lod}: ${L.toFixed(2)}×${W.toFixed(2)}×${b.max.y.toFixed(2)}`);
  }
  const w0 = buildWheelGeometry(0).getAttribute('position').count / 3;
  check('車体: 生成した形が車種表の全長・全高・全幅と一致 (ルーフレール・行灯は +17cm まで)、地面の下に出ない', bad.length === 0, bad.length ? bad.slice(0, 8).join(', ') : `${CAR_SPECS.length} 車種 × 3 段階 + トレーラー / 近くの三角形 最大 ${triMax} (タイヤ 1 本 ${w0})`);
}

// ---- 峠アタック (M3) ----
{
  const cs = tougeCourses(net);
  const res: string[] = [];
  const mem: Record<string, string> = {};
  (globalThis as unknown as { localStorage: unknown }).localStorage = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; } };
  for (const c of cs) {
    const ta = new TougeAttack(c);
    ta.reset();
    const sp = ta.startPose();
    const g0 = st.ground(sp.x, sp.z, newGround());
    if (!g0.onRoad) res.push(`${c.id} スタート位置が道路の外`);
    ta.go();
    // 中心線を 20 m/s で進む
    const r = c.road;
    let s = c.s0, splits = 0, fin = false;
    for (let k = 0; k < 20000 && !fin; k++) {
      s += c.dir * 20 * 0.05;
      const i = Math.max(0, Math.min(r.n - 2, Math.round(s / (r.length / (r.n - 1)))));
      const ev = ta.update(0.05, r.x[i], r.z[i]);
      if (ev?.type === 'split') splits++;
      if (ev?.type === 'finish') fin = true;
      if (ev?.type === 'dnf') { res.push(`${c.id} DNF ${ev.reason} at ${s.toFixed(0)}`); break; }
    }
    const expT = c.length / 20;
    if (!fin || splits !== 3 || Math.abs(ta.time - expT) > 2) res.push(`${c.id} ゴール${fin} 区間${splits} ${ta.time.toFixed(1)}s (想定 ${expT.toFixed(1)}s)`);
    if (!ta.best) res.push(`${c.id} ベストが保存されない`);
  }
  check('峠アタック: 4 コースを完走・区間 3 つ・ベスト保存', cs.length === 4 && res.length === 0, res.length ? res.join(', ') : cs.map((c) => `${c.name} ${(c.length / 1000).toFixed(2)}km ${(c.length && Math.abs(c.road.h[0])) >= 0 ? '' : ''}`).join(' / '));
}

// --- 踏切 (R1): 遮断かんが自分の側の車線を覆う、柱が線路から離れている、試験と列車で 警報→降下→閉→上昇→開 の順と時間 ---
{
  const L = st.town.levels, bad: string[] = [];
  for (const lc of L) {
    const r = lc.road, med = r.sec.median / 2, nx = -lc.tz, nz = lc.tx;
    const groups = new Map<number, [number, number][]>();
    for (const p of lc.posts) {
      const th = Math.atan2(p.dx, p.dz), rx = Math.cos(th), rz = -Math.sin(th);
      const lat = (p.x - lc.x) * nx + (p.z - lc.z) * nz;
      const tip = lat + (rx * nx + rz * nz) * p.armSide * (p.arm + 0.36);
      const side = Math.sign(p.dx * lc.tx + p.dz * lc.tz);
      (groups.get(side) ?? groups.set(side, []).get(side)!).push([Math.min(lat, tip), Math.max(lat, tip)]);
      // 線路の中心から柱まで (複線の外側のレール 約 2.4 m + 1 m 以上)
      const dRail = Math.abs((p.x - lc.x) * -lc.rz + (p.z - lc.z) * lc.rx);
      if (dRail < 3.5) bad.push(`${r.id} 柱が線路に近い ${dRail.toFixed(1)}m`);
    }
    if (groups.size !== 2) bad.push(`${r.id} 柱の向き ${groups.size} 方向`);
    for (const [side, iv] of groups) {
      // 線路の手前 (または向こう) の側で、車道の全幅 (分離帯をのぞく) をかんで覆う。2 本の先どうしは 0.5 m までの隙間はよい
      iv.sort((a, b) => a[0] - b[0]);
      for (const [from, end] of [[-(r.hw - 0.5), -(med + 0.3)], [med + 0.3, r.hw - 0.5]] as const) {
        let cur = from;
        for (const [a, b] of iv) if (a <= cur + 0.5) cur = Math.max(cur, b);
        if (cur < end) bad.push(`${r.id} (${side}) 覆われない所 ${cur.toFixed(1)}..${end.toFixed(1)}`);
      }
    }
  }
  check(`踏切 ${L.length} か所 (補助幹線だけ): 線路の手前と向こうの両側とも 遮断かんが車道の全幅を覆い、柱は線路から 3.5 m 以上`, L.length === 4 && L.every((l) => l.road.type === 'collector') && bad.length === 0, bad.length ? bad.slice(0, 4).join(', ') : `柱 ${L.reduce((a, l) => a + l.posts.length, 0)} 本、中央分離帯の柱 ${L.reduce((a, l) => a + l.posts.filter((p) => p.median).length, 0)} 本`);

  const near = (a: number, b: number, tol = 0.11) => Math.abs(a - b) <= tol;
  // 試験: 全部の踏切を 26 秒 → 警報 5 s、降下 6 s、閉、上昇 4 s、開
  const sys = new CrossingSystem(L);
  sys.logOn = true;
  for (const g of sys.gates) sys.test(g.lc.id, 26, 1);
  for (let k = 0; k < 40 / 0.05; k++) sys.update(0.05);
  const seqBad: string[] = [];
  for (const g of sys.gates) {
    const lg = sys.log.filter((e) => e.id === g.lc.id), st5 = lg.map((e) => e.state).join('>');
    if (st5 !== 'warn>lowering>closed>raising>open') { seqBad.push(`${g.lc.id}: ${st5}`); continue; }
    const t = lg.map((e) => e.t);
    if (!near(t[1] - t[0], WARN_T) || !near(t[2] - t[1], LOWER_T) || !near(t[3], 26.05) || !near(t[4] - t[3], RAISE_T)) seqBad.push(`${g.lc.id}: ${t.map((v) => v.toFixed(2)).join('/')}`);
    if (g.arm !== 0 || g.alarm) seqBad.push(`${g.lc.id}: 最後に開かない`);
  }
  // 列車: 20 m/s・長さ 120 m で線路を端から端まで (両方向)。どの踏切も 先頭が着く 11 秒以上前に閉じ始め (警報)、
  // 先頭が着いた時には閉じきっている。最後尾が抜けてから 開ききる
  const rail = st.net.roads.find((o) => o.type === 'railway');
  for (const dir of [1, -1] as const) {
    const s2 = new CrossingSystem(L);
    s2.logOn = true;
    const len = rail!.length, v = 20, Ltr = 120;
    // 列車は線路の端 (トンネルの奥) の 600 m 先から来る (R3 の運行も トンネルの中で出す)
    let head = dir > 0 ? -600 : len + 600;
    const arrive = new Map<number, number>(), closedAt = new Map<number, number>();
    for (let k = 0; k < (len + 1200 + 2 * Ltr) / v / 0.05; k++) {
      head += dir * v * 0.05;
      s2.update(0.05, [{ head, tail: head - dir * Ltr, dir, v }]);
      for (const g of s2.gates) {
        if (!arrive.has(g.lc.id) && (head - g.lc.railS) * dir >= -g.lc.half) { arrive.set(g.lc.id, s2.time); if (g.state !== 'closed') seqBad.push(`列車${dir} ${g.lc.id}: 着いた時 ${g.state} ${g.arm.toFixed(2)}`); }
        if (g.state === 'closed' && !closedAt.has(g.lc.id)) closedAt.set(g.lc.id, s2.time);
      }
    }
    for (const g of s2.gates) {
      const lg = s2.log.filter((e) => e.id === g.lc.id).map((e) => e.state).join('>');
      if (lg !== 'warn>lowering>closed>raising>open') seqBad.push(`列車${dir} ${g.lc.id}: ${lg}`);
      if (g.from !== 0) seqBad.push(`列車${dir} ${g.lc.id}: 矢印が消えない`);
    }
  }
  check('踏切の順と時間: 試験 (全踏切) と 列車 20 m/s の両方向で 警報 5s → 降下 6s → 閉 → 上昇 4s → 開、列車が着く前に閉じきる', seqBad.length === 0, seqBad.length ? seqBad.slice(0, 4).join(', ') : `${L.length} か所 × 3 通り すべて順どおり`);
}

// --- 電車 (R2): 車体の寸法・三角形数・カーブでのはみ出し・走行中の踏切 ---
{
  const g = buildTrainGeos(), bb = (geo: { boundingBox: unknown; computeBoundingBox(): void }) => { geo.computeBoundingBox(); return geo.boundingBox as { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }; };
  const tris = (geo: { index: { count: number } | null }) => (geo.index ? geo.index.count / 3 : 0);
  const bl = bb(g.lead), bm = bb(g.mid);
  const lenL = bl.max.z - bl.min.z, widM = bm.max.x - bm.min.x;
  const perTrain = tris(g.lead) + tris(g.tail) + 2 * tris(g.mid) + 8 * tris(g.bogie) + 16 * tris(g.wheel);
  const probs: string[] = [];
  if (Math.abs(TRAIN_LEN - 80) > 1e-6) probs.push(`編成 ${TRAIN_LEN} m`);
  if (Math.abs(lenL - 19.9) > 0.1) probs.push(`先頭車の長さ ${lenL.toFixed(2)} m`);
  if (widM < CAR.width - 0.1 || widM > CAR.width + 0.15) probs.push(`車幅 ${widM.toFixed(2)} m`);
  if (bm.max.y < 5.0 || bm.max.y > 5.15) probs.push(`パンタグラフの高さ ${bm.max.y.toFixed(2)} m`);
  if (bm.min.y < 0.2) probs.push(`床下 ${bm.min.y.toFixed(2)} m`);
  if (perTrain > 8000) probs.push(`三角形 ${perTrain}`);
  check('電車の車体: 先頭車 約 19.9 m・幅 2.95 m・パンタグラフ 5.1 m 以下・1 編成 8,000 三角形以下', probs.length === 0, probs.length ? probs.join(', ') : `編成 ${TRAIN_LEN} m (20 m × 4 両)、車幅 ${widM.toFixed(2)} m、パンタグラフ ${bm.max.y.toFixed(2)} m、三角形 ${perTrain} (先頭 ${tris(g.lead)} / 中間 ${tris(g.mid)} / 台車 ${tris(g.bogie)} / 輪軸 ${tris(g.wheel)})`);

  // カーブでの はみ出し: 前後の台車を結んだ車体の隅が 自分の線路の中心線から 0.35 m 以内 (隣の線路との間は 3.8 − 2.95 = 0.85 m)
  const rail = st.net.roads.find((o) => o.type === 'railway')!, Ls = rail.s[rail.n - 1];
  const pt = (sv: number, off: number): [number, number] => {
    let lo = 0, hi = rail.n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (rail.s[m] <= sv) lo = m; else hi = m; }
    const u = (sv - rail.s[lo]) / (rail.s[lo + 1] - rail.s[lo]);
    return [rail.x[lo] + (rail.x[lo + 1] - rail.x[lo]) * u - rail.tz[lo] * off, rail.z[lo] + (rail.z[lo + 1] - rail.z[lo]) * u + rail.tx[lo] * off];
  };
  const distTo = (x: number, z: number, off: number, sv: number) => {   // 点 (x, z) から offset 線 (sv の前後 40 m) までの距離
    let best = Infinity;
    for (let q = sv - 40; q < sv + 40; q += 1) { const a = pt(Math.max(0, Math.min(Ls, q)), off), b = pt(Math.max(0, Math.min(Ls, q + 1)), off); const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1; const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / l2)); best = Math.min(best, Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t)); }
    return best;
  };
  let worst = 0, at = 0;
  for (const dir of [1, -1] as const) for (let sc = 12; sc < Ls - 12; sc += 3) {
    const off = trackOffset(dir), f = pt(sc + dir * CAR.bogie, off), r = pt(sc - dir * CAR.bogie, off);
    const dx = f[0] - r[0], dz = f[1] - r[1], l = Math.hypot(dx, dz), ux = dx / l, uz = dz / l, nx = -uz, nz = ux, cx = (f[0] + r[0]) / 2, cz = (f[1] + r[1]) / 2;
    for (const a of [-CAR.body / 2, CAR.body / 2]) for (const b of [-CAR.width / 2, CAR.width / 2]) {
      const d = distTo(cx + ux * a + nx * b, cz + uz * a + nz * b, off, sc + a * dir);
      // 隅は 車体の中心線から b だけ離れた点なので、線路の中心線からの距離 − 車幅の半分 がはみ出し
      const ov = Math.abs(d - CAR.width / 2);
      if (ov > worst) { worst = ov; at = sc; }
    }
  }
  check('電車: カーブでも 車体の隅が自分の線路の中心から ±0.35 m 以内 (隣の線路の電車と 0.15 m 以上あく)', worst <= 0.35, `最大 ${worst.toFixed(2)} m (s = ${at.toFixed(0)} m)、線路の最小半径 ${minRadius(rail.x.map((x, i) => [x, rail.z[i]] as P2), 10).R.toFixed(0)} m`);

  // 走行: 両方向に 20 m/s で端から端まで。車体が 踏切の上にある間は その踏切が必ず閉じている
  const bad: string[] = [];
  for (const dir of [1, -1] as const) {
    const cs = new CrossingSystem(st.town.levels), ts = new TrainSystem(Ls); ts.freq = 'off';
    ts.test(dir, 20);
    let maxOn = 0;
    for (let k = 0; k < (Ls + 800) / 20 / 0.05; k++) {
      ts.update(0.05); cs.update(0.05, ts.spans());
      for (const t of ts.trains) for (const gt of cs.gates) {
        const ahead = (gt.lc.railS - t.head) * dir, past = (t.head - dir * TRAIN_LEN - gt.lc.railS) * dir * -1;   // past: 最後尾が踏切を過ぎた距離 (負 = まだ手前)
        const on = ahead < gt.lc.half + 0.5 && -past < gt.lc.half + 0.5 + TRAIN_LEN && ahead > -TRAIN_LEN - gt.lc.half - 0.5;
        if (on) { maxOn++; if (gt.state !== 'closed') bad.push(`${dir > 0 ? '+' : '-'} ${gt.lc.id} 電車が踏切の上で ${gt.state}`); }
      }
    }
    if (ts.trains.length) bad.push(`${dir} 電車が消えない`);
    if (maxOn === 0) bad.push(`${dir} 踏切の上を通らない`);
    if (cs.gates.some((gt) => gt.state !== 'open')) bad.push(`${dir} 最後に踏切が開かない`);
  }
  check('電車の走行 (両方向 20 m/s): 車体が踏切の上にある間は その踏切が必ず閉じている・走り終えたら全部開く', bad.length === 0, bad.length ? bad.slice(0, 4).join(', ') : `${st.town.levels.length} か所 × 2 方向`);
  // ───── R3: 運行・駅・架線 ─────
  const rs = st.railSide!;
  const P = (s: number, lat: number) => { const f = railFrame(rail, s); return [f.x - f.tz * lat, f.z + f.tx * lat] as const; };
  // 駅の設備 (ホーム・駅舎・跨線橋の階段) が 道路の舗装の上にのらない
  const rects: [string, number, number, number, number][] = [
    ['ホーム北', rs.stationS - PLAT.len / 2, rs.stationS + PLAT.len / 2, -PLAT.edge, -PLAT.edge - PLAT.width],
    ['ホーム南', rs.stationS - PLAT.len / 2, rs.stationS + PLAT.len / 2, PLAT.edge, PLAT.edge + PLAT.width],
    ['駅舎', rs.stationS + HOUSE.s - HOUSE.len / 2, rs.stationS + HOUSE.s + HOUSE.len / 2, HOUSE.latIn, HOUSE.latOut],
    ['跨線橋', rs.stationS + FOOT.off - FOOT.stairRun - FOOT.w, rs.stationS + FOOT.off + FOOT.stairRun + FOOT.w, -PLAT.edge - PLAT.width - 0.2, PLAT.edge + PLAT.width + 0.2],
  ];
  const onRoad: string[] = [];
  for (const [nm, a, b, l0, l1] of rects) for (let i = 0; i <= 12; i++) for (let j = 0; j <= 4; j++) {
    const [x, z] = P(a + (b - a) * i / 12, l0 + (l1 - l0) * j / 4);
    const h = st.net.query(x, z, 0);
    if (h && h.road.type !== 'railway' && h.edge < 0.5) { onRoad.push(`${nm} (${x.toFixed(0)}, ${z.toFixed(0)}) ${h.road.id}`); break; }
  }
  check('駅: ホーム・駅舎・跨線橋の階段が 道路の舗装にかからない', onRoad.length === 0, onRoad.length ? onRoad.slice(0, 3).join(', ') : `潮見駅 s = ${rs.stationS.toFixed(0)} m、ホーム 2 面 ${PLAT.len} m`);
  // 電車の側面とホームの縁のすき間 (0.3〜0.7 m)・ホームの高さが 床 (レールの頭 + 約 1.0 m) の近く
  const gap = PLAT.edge - (SCALE.rail.trackSpacing / 2 + CAR.width / 2);
  check('駅: ホームの縁と 電車の側面のすき間が 0.3〜0.7 m', gap > 0.3 && gap < 0.7, `${gap.toFixed(2)} m`);
  // 架線柱: 間隔・踏切の上と跨線橋に立たない・柱の下端が道路の舗装の上でない
  const ps = rs.poles, spacing = ps.slice(1).map((v, i) => v - ps[i]);
  const bigGap = Math.max(...spacing);
  const polesBad: string[] = [];
  for (const sv of ps) {
    if (rs.zones.some(([a, b]) => sv > a && sv < b)) polesBad.push(`踏切の上 s=${sv.toFixed(0)}`);
    if (Math.abs(sv - (rs.stationS + FOOT.off)) < 3) polesBad.push(`跨線橋 s=${sv.toFixed(0)}`);
  }
  check('架線: 柱の間隔 ' + POLE_SPACING + ' m 前後・踏切の上と跨線橋に柱がない', polesBad.length === 0 && bigGap <= POLE_SPACING * 3.5, polesBad.length ? polesBad.slice(0, 3).join(', ') : `${ps.length} 本、最大間隔 ${bigGap.toFixed(0)} m (踏切をまたぐ所は広がる)`);
  // 電車が駅でぴったり止まる: ダイヤ通りの運行を 1 時間分回して、各方向 100 秒あたりの停車・間隔・停車位置を測る
  const sched = new TrainSystem(Ls, rs.stationS), cs2 = new CrossingSystem(st.town.levels);
  sched.freq = 'normal';
  const arrive: Record<string, number[]> = { '1': [], '-1': [] }, dwellLen: Record<string, number> = {}, stopErr: number[] = [], closedBad: string[] = [];
  const seen = new Map<number, string>();
  let maxV = 0;
  for (let k = 0; k < 3600 / 0.1; k++) {
    sched.update(0.1); cs2.update(0.1, sched.spans());
    for (const t of sched.trains) {
      maxV = Math.max(maxV, t.v);
      const was = seen.get(t.id);
      if (t.phase === 'dwell' && was !== 'dwell') { arrive[t.dir].push(sched.clock); stopErr.push(Math.abs(t.head - (rs.stationS + t.dir * TRAIN_LEN / 2))); dwellLen[t.id] = sched.clock; }
      if (was === 'dwell' && t.phase === 'depart') dwellLen[t.id] = sched.clock - dwellLen[t.id];
      seen.set(t.id, t.phase);
      for (const gt of cs2.gates) {
        const ahead = (gt.lc.railS - t.head) * t.dir, tail = ahead + TRAIN_LEN * 0;   // 先頭より手前 = ahead > 0
        const on = ahead < gt.lc.half + 0.5 && ahead > -TRAIN_LEN - gt.lc.half - 0.5;
        if (on && gt.state !== 'closed' && closedBad.length < 4) closedBad.push(`${t.dir > 0 ? '+' : '-'}${gt.lc.id} ${gt.state} (t=${sched.clock.toFixed(0)})`);
        void tail;
      }
    }
  }
  const heads = [1, -1].map((d) => arrive[d].slice(1).map((v, i) => v - arrive[d][i]));
  const hwOK = heads.every((a) => a.length >= 20 && a.every((v) => Math.abs(v - HEADWAY.normal) < 1.5));
  check('運行: 各方向 ' + HEADWAY.normal + ' 秒おきに 駅へ着く (1 時間で 各 20 本以上)', hwOK, `上り ${arrive['1'].length} 本・下り ${arrive['-1'].length} 本、間隔 ${heads.map((a) => a.length ? `${Math.min(...a).toFixed(0)}〜${Math.max(...a).toFixed(0)}` : '-').join(' / ')} 秒`);
  const dw = Object.values(dwellLen);
  check('運行: 駅に ' + DWELL + ' 秒止まり、中央 (±0.5 m) でとまる', stopErr.length > 20 && Math.max(...stopErr) < 0.5 && dw.every((d) => Math.abs(d - DWELL) < 0.3), `停止位置の誤差 最大 ${Math.max(...stopErr).toFixed(2)} m、停車 ${dw.length ? Math.min(...dw).toFixed(1) : '-'}〜${dw.length ? Math.max(...dw).toFixed(1) : '-'} 秒、最高 ${(maxV * 3.6).toFixed(0)} km/h`);
  check('運行 (ダイヤ通り 1 時間): 電車の車体が踏切の上にある間は 必ず閉じている', closedBad.length === 0, closedBad.length ? closedBad.join(', ') : `${arrive['1'].length + arrive['-1'].length} 本が通過・停車`);
  // ───── R4: 踏切と 交通・自車 ─────
  {
    const g = st.traffic.g, levels = st.town.levels;
    const pick = [...levels, ...levels];      // 4 か所 × 2 回 (種を変えて)
    let inClosed = 0, withTrain = 0, crossed = 0, waited = 0, stuck = 0, ovl = 0, trainsN = 0;
    const where: string[] = [], waitIds = new Set<string>(), crossIds = new Set<string>();
    const onPlate = (a: Agent, lc: typeof levels[number]) => {
      if (a.turn || a.road !== lc.road) return false;
      const lo = a.s - (a.dir > 0 ? KIND_BACK[a.kind] : KIND_FRONT[a.kind]), hi = a.s + (a.dir > 0 ? KIND_FRONT[a.kind] : KIND_BACK[a.kind]);
      return hi > lc.roadS - lc.half && lo < lc.roadS + lc.half;
    };
    for (let q = 0; q < pick.length; q++) {
      const lc0 = pick[q], seed = 50 + q;
      const sim = new TrafficSim(g, seed);
      sim.maxAgents = 84;
      sim.attachCurb(new ParkedIndex(buildParking(st.net, g, st.busStops, undefined, st.town.levels)), st.busStops);
      const cs = new CrossingSystem(levels), ts = new TrainSystem(Ls, rs.stationS);
      ts.freq = 'many'; ts.clock = 0;
      sim.attachCrossings(cs);
      for (const n of g.nodes) n.occupants.clear();
      const pl = { x: lc0.x, z: lc0.z, y: lc0.y + 30, vx: 0, vz: 0, heading: 0 };
      let t = 2000;
      // 電車を先に 60 秒走らせておく (場面の始めから 電車が近くにいるように)
      for (let k = 0; k < 1200; k++) { ts.update(0.05); cs.update(0.05, ts.spans()); }
      const ids = new Set<number>();
      for (let k = 0; k < 3600; k++) {
        ts.update(0.05); cs.update(0.05, ts.spans());
        for (const tr of ts.trains) ids.add(tr.id);
        sim.update(0.05, t, pl, () => false); t += 0.05;
        if (k % 2) continue;
        for (const a of sim.agents) {
          if (process.env.STAGE_DEBUG && a.stuckT > 60 && a.stuckT > stuck) console.log('  踏切停止', a.stuckT.toFixed(0), a.road.id, a.x.toFixed(0), a.z.toFixed(0));
          stuck = Math.max(stuck, a.stuckT);
          for (const gt of cs.gates) {
            const lc = gt.lc;
            if (a.road !== lc.road) continue;
            const key = `${seed}:${a.id}:${lc.id}`;
            if (onPlate(a, lc)) {
              crossIds.add(key);
              if (gt.state === 'closed') { inClosed++; if (where.length < 4) where.push(`閉 #${lc.id} ${CAR_SPECS[a.kind].id}`); }
              const train = ts.trains.some((tr) => { const lo = Math.min(tr.head, tr.head - tr.dir * TRAIN_LEN), hi = Math.max(tr.head, tr.head - tr.dir * TRAIN_LEN); return hi > lc.railS - 3.5 && lo < lc.railS + 3.5; });
              if (train) { withTrain++; if (where.length < 4) where.push(`電車 #${lc.id}`); }
            } else if (gt.state !== 'open' && a.v < 0.5) {
              const d = (lc.stop.find((z) => z.dir === a.dir)!.s - a.s) * a.dir;
              if (d > 0 && d < 60) waitIds.add(key);
            }
          }
        }
        for (let i = 0; i < sim.agents.length; i++) for (let j = i + 1; j < sim.agents.length; j++) {
          const a = sim.agents[i], b = sim.agents[j];
          if (Math.abs(a.y - b.y) > 3 || Math.hypot(a.x - b.x, a.z - b.z) > 6) continue;
          let hitAB = false;
          agentBoxes(a, (x1, z1, h1, l1, w1) => agentBoxes(b, (x2, z2, h2, l2, w2) => {
            const ax = [[-Math.sin(h1), -Math.cos(h1)], [Math.cos(h1), -Math.sin(h1)], [-Math.sin(h2), -Math.cos(h2)], [Math.cos(h2), -Math.sin(h2)]];
            const ok = ax.every(([ux, uz]) => {
              const pr = (x: number, z: number, h: number, l: number, w: number) => { const fx = -Math.sin(h), fz = -Math.cos(h); return Math.abs(fx * ux + fz * uz) * l * 0.85 + Math.abs(-fz * ux + fx * uz) * w * 0.85; };
              return Math.abs((x2 - x1) * ux + (z2 - z1) * uz) < pr(x1, z1, h1, l1, w1) + pr(x2, z2, h2, l2, w2);
            });
            if (ok) hitAB = true;
          }));
          if (hitAB) ovl++;
        }
      }
      trainsN += ids.size;
    }
    crossed = crossIds.size; waited = waitIds.size;
    check('踏切と交通 (電車 多め・踏切 4 か所 × 2 回 × 3 分): 閉じた踏切の中に車がいない・電車と重ならない・踏切で待って渡る',
      inClosed === 0 && withTrain === 0 && crossed > 100 && waited > 20 && stuck < 120 && ovl === 0,
      `渡った ${crossed} 台、踏切で待った ${waited} 台、閉じた踏切の中 ${inClosed}、電車と重なり ${withTrain}、車どうしの重なり ${ovl}、最長の停止 ${stuck.toFixed(0)}s、電車 ${trainsN} 本${where.length ? ' / ' + where.join(', ') : ''}`);

    // 自車: 閉じた踏切へ 10 m/s で突っ込むと 遮断かんで跳ね返され、かんが折れる。開くと直る
    const lc = [...levels].sort((a, b) => a.road.hw - b.road.hw)[0];
    const cs = st.crossings;
    cs.test(lc.id, 30, 1);
    for (let k = 0; k < 240; k++) cs.update(0.05);
    const gt = cs.gates[lc.id];
    const car = new Car();
    const dir = 1, stp = lc.stop.find((z) => z.dir === dir)!.s, r = lc.road;
    const at = (sv: number) => { let i = 0; while (i < r.n - 2 && r.s[i + 1] <= sv) i++; const u = (sv - r.s[i]) / (r.s[i + 1] - r.s[i]); return { x: r.x[i] + (r.x[i + 1] - r.x[i]) * u, z: r.z[i] + (r.z[i + 1] - r.z[i]) * u, tx: r.tx[i], tz: r.tz[i] }; };
    const p0 = at(stp - 15), loff = r.sec.median / 2 + r.sec.innerShoulder + (r.sec.lanesPerSide - 0.5) * r.sec.laneWidth;
    car.reset(p0.x + p0.tz * loff, p0.z - p0.tx * loff, Math.atan2(-p0.tx, -p0.tz));
    car.vx = p0.tx * 10; car.vz = p0.tz * 10;
    st.setLevel(lc.y);
    let maxHit = 0, passed = false;
    for (let k = 0; k < 200; k++) {
      car.x += car.vx * 0.01; car.z += car.vz * 0.01;
      maxHit = Math.max(maxHit, st.collide(car));
      if ((car.x - lc.x) * lc.tx + (car.z - lc.z) * lc.tz > 0) passed = true;
    }
    const brokeOK = gt.broken !== 0, back = (car.vx * p0.tx + car.vz * p0.tz) < 2;
    // 自分の側の遮断かんが折れたら 次は素通り (2 度目は当たらない)
    cs.gates[lc.id].testUntil = -1;
    for (let k = 0; k < 400; k++) cs.update(0.05);
    const fixed = gt.state === 'open' && gt.broken === 0;
    check('自車と遮断かん: 閉じた踏切へ 10 m/s → 止められ (2 m/s 未満)、かんが折れる。踏切が開くと直る', maxHit > 2.5 && brokeOK && back && !passed && fixed,
      `当たり ${maxHit.toFixed(1)} m/s、折れた ${brokeOK ? 'はい' : 'いいえ'}、止められた ${back ? 'はい' : 'いいえ'} (${(car.vx * p0.tx + car.vz * p0.tz).toFixed(1)} m/s)、踏切へ入った ${passed ? 'はい' : 'いいえ'}、開いた後 ${gt.state} / 折れ ${gt.broken}`);

    // 自車と電車: 線路の上で止まっている車に 電車 (20 m/s) が来る → 強くはじかれ、踏切の手前に戻せる
    const lcT = levels.find((l) => l.road.type !== 'avenue' && Math.abs(l.railS - rs.stationS) > 200)!;
    st.trains.trains.length = 0; st.trains.freq = 'off';
    st.trains.trains.push({ id: 999, dir: 1, head: lcT.railS - 40, v: 20, odo: 0, phase: 'cruise', dwell: 0, lane: 0 });
    const c2 = new Car(), off = trackOffset(1), f = railFrame(rail, lcT.railS);
    c2.reset(f.x - f.tz * off, f.z + f.tx * off, Math.atan2(-lcT.tx, -lcT.tz));
    st.trainHit = null; st.setLevel(lcT.y);
    let th = 0;
    for (let k = 0; k < 300 && !st.trainHit; k++) {
      st.trains.update(0.01); st.crossings.update(0.01, st.trains.spans());
      c2.x += c2.vx * 0.01; c2.z += c2.vz * 0.01;
      th = Math.max(th, st.collide(c2));
    }
    const kick = Math.hypot(c2.vx, c2.vz), hitInfo = st.trainHit as { gate: number; side: number } | null;
    const pose = hitInfo ? st.respawnBeforeCrossing(hitInfo.gate, hitInfo.side) : null;
    let poseOK = false, poseTxt = '-';
    if (pose && hitInfo) {
      const L = levels[hitInfo.gate], h = st.net.query(pose.x, pose.z, 0);
      const toward = (L.x - pose.x) * -Math.sin(pose.heading) + (L.z - pose.z) * -Math.cos(pose.heading);
      const dRail = Math.abs((pose.x - L.x) * L.rz - (pose.z - L.z) * L.rx);
      poseOK = !!h && h.road === L.road && h.edge < -0.5 && toward > 10 && dRail > 12;
      poseTxt = `踏切 #${L.id} の ${toward.toFixed(0)} m 手前、車道の上 ${h ? (h.road === L.road ? 'はい' : h.road.id) : 'いいえ'}`;
    }
    st.trains.trains.length = 0; st.trainHit = null;
    check('自車と電車: 線路の上の車に 20 m/s の電車 → 強くはじかれ (5 m/s 以上)、ぶつかった踏切の手前の車道へ戻す', !!hitInfo && kick > 5 && poseOK,
      `当たり ${th.toFixed(1)} m/s、はじかれた速さ ${kick.toFixed(1)} m/s、戻す位置: ${poseTxt}`);
  }
  // 踏切のそばに路上駐車がない (踏切の中心から 25 m 以内)、バス停は 40 m 以内にない
  {
    const parkedAll = buildParking(st.net, st.traffic.g, st.busStops, undefined, st.town.levels);
    let near = 0, nearBus = 0, minD = Infinity;
    for (const lc of st.town.levels) {
      for (const c of parkedAll) if (c.road === lc.road) { const d = Math.abs(c.s - lc.roadS); minD = Math.min(minD, d); if (d < 25) near++; }
      for (const b of st.busStops) if (b.road === lc.road && Math.abs(b.s - lc.roadS) < 40) nearBus++;
    }
    check('踏切のそば (中心から 25 m 以内) に路上駐車がなく、バス停も 40 m 以内にない', near === 0 && nearBus === 0, `駐車 ${parkedAll.length} 台、踏切に最も近い駐車 ${minD.toFixed(0)} m`);
  }
  // 電車が踏切を通る時に揺れない: 線路の高さの勾配が 3.5% 以下で、台車の間 (14 m) の高さの差が 0.35 m 以下
  {
    let maxSlope = 0, at = 0;
    const hs: number[] = [];
    const cr = st.town.levels.map((l) => [l.railS - l.half, l.railS + l.half] as [number, number]);
    // 踏切で下がる分だけを見る (もともとの線路の勾配は引く)
    for (let sv = 0; sv <= Ls; sv += 0.5) hs.push(railHeadY(rail, cr, sv) - railHeadY(rail, [], sv));
    for (let k = 1; k < hs.length; k++) { const sl = Math.abs(hs[k] - hs[k - 1]) / 0.5; if (sl > maxSlope) { maxSlope = sl; at = k * 0.5; } }
    let maxPitch = 0;
    for (let k = 0; k + 28 < hs.length; k++) maxPitch = Math.max(maxPitch, Math.abs(hs[k + 28] - hs[k]));
    check('電車の揺れ: 踏切で下がる前後の線路の勾配が 3.5% 以下 (台車 14 m の高さの差が 0.35 m 以下)', maxSlope <= 0.035 && maxPitch <= 0.35, `最大勾配 ${(maxSlope * 100).toFixed(1)}% (s = ${at.toFixed(0)} m)、14 m の高さの差 最大 ${maxPitch.toFixed(2)} m`);
  }
  void VMAX; void WIRE_H;
}

// ---- 山の木 (T1: 置き方) ----
{
  const F = st.forest, net = st.net, T = st.terrain, hf = T.hf;
  const atStart = forestAtStart; void F;
  const tc0 = performance.now(); const F2 = new Forest(net, T, st.sites, st.layout.groves, st.site); const ctorMs = performance.now() - tc0;
  const tg0 = performance.now(); let nAll = 0; F2.forEachTree(() => { nAll++; }); const allMs = performance.now() - tg0;
  check('山の木: 起動時に作らない (近づいた所から まとまりごとに作る)', atStart === 0 && ctorMs < 30,
    `起動時に作った まとまり ${atStart}、準備 ${ctorMs.toFixed(1)} ms、地図全体 (${F2.built} まとまり・${nAll} 本) を作ると ${allMs.toFixed(0)} ms (1 まとまり ${(allMs / F2.built).toFixed(2)} ms)`);

  // 同じ番号なら同じ木 (作る順番によらない)
  const F3 = new Forest(net, T, st.sites, st.layout.groves, st.site);
  const ids = [[20, 10], [5, 18], [45, 30], [33, 7]];
  for (const [i, j] of [...ids].reverse()) F3.chunk(i, j);
  const same = ids.every(([i, j]) => { const a = F2.chunk(i, j).data, b = F3.chunk(i, j).data; return a.length === b.length && a.every((v, k) => v === b[k]); });
  check('山の木: 同じ まとまりは 作る順番によらず 必ず同じ木', same, same ? `${ids.length} まとまりで一致` : '違う');

  // 立ててはいけない所 (別の計算で確かめる)
  const river = st.layout.river;
  const portals: [number, number][] = [];
  for (const r of net.roads) for (let i = 1; i < r.n; i++) if ((r.struct[i - 1] === 1) !== (r.struct[i] === 1)) portals.push([r.x[i], r.z[i]]);
  const bad: Record<string, string[]> = {};
  const add = (k: string, s: string) => { (bad[k] ??= []).push(s); };
  const g = newGround(), gr = { gx: 0, gz: 0 };
  let n = 0, nk = [0, 0, 0], nSolid = 0, minSolidEdge = Infinity, maxSolidEdge = 0, maxSink = 0;
  st.setLevel(null);
  F2.forEachTree((d, o, solid) => {
    const x = d[o], z = d[o + 2], at = `(${x.toFixed(0)},${z.toFixed(0)})`;
    n++; nk[d[o + 7]]++;
    const q = net.query(x, z, ROAD_CLEAR - 0.05);
    if (q && !(q.road.struct[q.i] === 1 && q.road.struct[Math.min(q.i + 1, q.road.n - 1)] === 1)) add('道路の 7 m 以内', `${q.road.id} ${at}`);
    const qr = net.query(x, z, RAIL_CLEAR - 0.05);
    if (qr && qr.road.type === 'railway') add('線路の 10 m 以内', at);
    st.ground(x, z, g);
    const qt = net.query(x, z, 4);
    const overTunnel = !!qt && qt.road.struct[qt.i] === 1;
    if ((g.road !== '' && !overTunnel) || g.water) add('道路・広場・水の上', `${g.road} ${at}`);
    if (padAt(st.sites, x, z)) add('PA・駐車場', at);
    const k = Math.round((z - hf.z0) / hf.step) * hf.nx + Math.round((x - hf.x0) / hf.step);
    if (T.kind[k] !== Ground.Grass) add('草地でない', `${T.kind[k]} ${at}`);
    hf.gradient(x, z, gr); if (Math.hypot(gr.gx, gr.gz) > MAX_SLOPE + 1e-3) add('急斜面', at);
    for (let s = 0; s < river.length - 1; s++) if (segProject(x, z, river[s][0], river[s][1], river[s + 1][0], river[s + 1][1]).d < 20) { add('川の 20 m 以内', at); break; }
    for (const [px, pz] of portals) if (Math.hypot(px - x, pz - z) < PORTAL_CLEAR) { add('坑口の 30 m 以内', at); break; }
    // 根元が 地面より上に出ない (斜面で浮かない) / 埋めすぎない
    const lo = Math.min(...[[0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6]].map(([a, b]) => hf.sample(x + a, z + b)));
    if (d[o + 1] > lo + 1e-3) add('根元が浮く', at);
    maxSink = Math.max(maxSink, hf.sample(x, z) - d[o + 1]);
    if (solid) {
      nSolid++;
      const e = F2.roadClearance(x, z).edge;
      minSolidEdge = Math.min(minSolidEdge, e); maxSolidEdge = Math.max(maxSolidEdge, e);
    }
  });
  // 急カーブ (R < 100 m) の内側: 頂点から 40 m 以内の内側の木は 舗装端から 12 m 以上
  let hairN = 0;
  for (const c of st.roadside.corners) {
    if (c.R >= HAIRPIN_R) continue;
    hairN++;
    const r = c.road, i = c.apex;      // 右カーブ (dir 1) は右が内側
    F2.chunksNear(r.x[i], r.z[i], 40, (ch) => {
      for (let t = 0; t < ch.n; t++) {
        const x = ch.data[t * STRIDE], z = ch.data[t * STRIDE + 2];
        if ((x - r.x[i]) ** 2 + (z - r.z[i]) ** 2 > 1600) continue;
        // いちばん近い区間が このカーブ (前後 24 m を含む) で、その内側にある木
        let e = Infinity, kb = -1, sd = 0;
        for (let k = Math.max(0, c.i0 - 60); k < Math.min(r.n - 1, c.i1 + 60); k++) {
          const pr = segProject(x, z, r.x[k], r.z[k], r.x[k + 1], r.z[k + 1]);
          if (pr.d - r.hw < e) { e = pr.d - r.hw; kb = k; sd = (x - r.x[k]) * -r.tz[k] + (z - r.z[k]) * r.tx[k]; }
        }
        if (kb < c.i0 - 10 || kb > c.i1 + 10 || sd * c.dir <= 0) continue;
        if (e < HAIRPIN_CLEAR - 0.3) add('急カーブの内側 12 m 以内', `${r.id} R${c.R.toFixed(0)} (${x.toFixed(0)},${z.toFixed(0)}) ${e.toFixed(1)}m`);
      }
    });
  }
  const badKeys = Object.keys(bad);
  check(`山の木: 立ててはいけない所に 1 本もない (地図全体 ${n} 本)`, badKeys.length === 0 && n > 20000,
    badKeys.length ? badKeys.map((k) => `${k} ${bad[k].length} 本 例: ${bad[k].slice(0, 3).join(' ')}`).join(' / ')
      : `道路 7 m・線路 10 m・急カーブ (${hairN} か所) の内側 12 m・坑口 30 m・川 20 m・PA・海・砂浜・街の区画・傾斜 ${MAX_SLOPE} 超 なし、根元は 地面の ${maxSink.toFixed(2)} m 下まで`);
  const br = nk[1] / (nk[0] + nk[1]);
  check('山の木: 針葉樹 7 : 広葉樹 3 (± 0.08)、低木は 稜線だけ', Math.abs(br - 0.3) <= 0.08 && nk[2] < n * 0.05,
    `針葉樹 ${nk[0]}・広葉樹 ${nk[1]} (広葉樹 ${(br * 100).toFixed(0)}%)・低木 ${nk[2]}`);

  // 幹の当たり判定: 道の端から 12 m 以内の木だけ。道を細くしない
  check('山の木: 幹に当たる木は 舗装端から 7〜12 m (道を細くしない)', nSolid > 200 && minSolidEdge >= ROAD_CLEAR - 0.05 && maxSolidEdge <= SOLID_EDGE + 1e-6,
    `${nSolid} 本、舗装端から ${minSolidEdge.toFixed(1)}〜${maxSolidEdge.toFixed(1)} m (幹の幅 ${TRUNK_HALF * 2} m)`);

  // 自車: 幹へ 12 m/s で まっすぐ当たると止まる。幹に当たらない木は すり抜ける
  let tree: number[] | null = null, ghost: number[] | null = null;
  for (let j = 0; j < F2.ncj && !(tree && ghost); j++) for (let i = 0; i < F2.nci; i++) {
    const c = st.forest.chunk(i, j);
    if (!tree && c.solid.length) { const o = c.solid[0] * STRIDE; tree = Array.from(c.data.slice(o, o + STRIDE)); }
    const s = new Set(c.solid);
    for (let k = 0; k < c.n && !ghost; k++) if (!s.has(k) && st.forest.roadClearance(c.data[k * STRIDE], c.data[k * STRIDE + 2]).edge > 30) ghost = Array.from(c.data.slice(k * STRIDE, k * STRIDE + STRIDE));
    if (tree && ghost) break;
  }
  const ram = (t: number[]) => {
    const car = new Car(), ang = 0.7;
    const ux = Math.cos(ang), uz = Math.sin(ang);
    car.reset(t[0] - ux * 8, t[2] - uz * 8, Math.atan2(-ux, -uz));
    car.vx = ux * 12; car.vz = uz * 12;
    st.setLevel(t[1] + 1);
    let hit = 0, through = false;
    for (let k = 0; k < 150; k++) {
      car.x += car.vx * 0.01; car.z += car.vz * 0.01;
      hit = Math.max(hit, st.collide(car));
      if ((car.x - t[0]) * ux + (car.z - t[2]) * uz > 1.5) through = true;
    }
    st.setLevel(null);
    return { hit, through, v: car.vx * ux + car.vz * uz };
  };
  st.forest.solidOn = true;
  const a = tree ? ram(tree) : null, b = ghost ? ram(ghost) : null;
  st.forest.solidOn = false;
  check('山の木: 自車が 道ばたの木の幹へ 12 m/s → 止められる。奥の木は 見た目だけ (すり抜ける)', !!a && !!b && a.hit > 5 && !a.through && a.v < 4 && b.hit === 0 && b.through,
    a && b ? `道ばた: 当たり ${a.hit.toFixed(1)} m/s・残り ${a.v.toFixed(1)} m/s・抜けた ${a.through ? 'はい' : 'いいえ'} / 奥: 当たり ${b.hit.toFixed(1)}・抜けた ${b.through ? 'はい' : 'いいえ'}` : '木が見つからない');

  // 峠の 3 か所で まわりの本数 (T2 の描画の上限の目安)
  const rows: string[] = [];
  for (const [id, s0] of [['wtouge', 2500], ['wtouge', 1200], ['etouge', 1800]] as const) {
    const r = net.roads.find((q) => q.id === id)!;
    let i = 0; while (i < r.n - 1 && r.s[i] < s0) i++;
    const cnt = [60, 220, 700].map((R) => { let m = 0; F2.chunksNear(r.x[i], r.z[i], R, (c) => { for (let k = 0; k < c.n; k++) if ((c.data[k * STRIDE] - r.x[i]) ** 2 + (c.data[k * STRIDE + 2] - r.z[i]) ** 2 <= R * R) m++; }); return m; });
    rows.push(`${id} s=${s0}: 60 m 以内 ${cnt[0]}・220 m ${cnt[1]}・700 m ${cnt[2]}`);
  }
  check('山の木: 峠で まわりに木がある (220 m 以内 100 本以上)', rows.every((s) => +s.split('220 m ')[1].split('・')[0] >= 100), rows.join(' / '));
}

// ---- 山の木 (T2: 描画の選び方) ----
{
  const net = st.net, T = st.terrain;
  const { tris: geoTris } = buildTreeGeometries();
  check('山の木: 形の三角形 (細かい針葉樹・広葉樹 / 簡単な針葉樹・広葉樹 / 林の板 × 2 / 岩) が見積りどおり', geoTris.every((t, b) => t === TRIS[b]), geoTris.join(' / '));
  const rows: string[] = [], bad: string[] = [];
  let worstMs = 0;
  for (const [id, s0] of [['wtouge', 2500], ['wtouge', 1200], ['etouge', 1800], ['wtouge', 3600]] as const) {
    const r = net.roads.find((q) => q.id === id)!;
    let i = 0; while (i < r.n - 1 && r.s[i] < s0) i++;
    const cx = r.x[i], cz = r.z[i], fx = r.tx[i], fz = r.tz[i];
    // 前を向いた 横 100° の視野 (球の半径ぶん広げる)
    const vis = (x: number, _y: number, z: number, rr: number) => { const dx = x - cx, dz = z - cz, d = Math.hypot(dx, dz); return d < rr || (dx * fx + dz * fz) / d > Math.cos(50 * Math.PI / 180) - rr / d; };
    const pk = new ForestPicker(st.forest);
    for (let t = 0; t < FOREST_BUDGET.length; t++) {
      const b = FOREST_BUDGET[t];
      let guard = 0; do pk.pick(cx, cz, b, vis); while (pk.pending && ++guard < 50);
      const t0 = performance.now(); for (let k = 0; k < 5; k++) pk.pick(cx + k, cz, b, vis); const ms = (performance.now() - t0) / 5;
      worstMs = Math.max(worstMs, ms);
      const c = pk.count, tri = pk.triangles(), calls = [...c].filter((v) => v > 0).length;
      if (c[0] + c[1] > b.n0 || c[2] + c[3] > b.n1 || c[4] + c[5] > b.nc || calls > 7) bad.push(`${id}@${s0} 画質${t} 上限超え`);
      if (t === 3 && tri > 20000) bad.push(`${id}@${s0} 中 ${tri} 三角形`);
      if (t === 3) rows.push(`${id} s=${s0}: 細かい ${c[0] + c[1]}・簡単 ${c[2] + c[3]}・板 ${c[4] + c[5]} = ${(tri / 1e4).toFixed(2)} 万三角形 (${ms.toFixed(2)} ms)`);
      // 50 m 以内の木は 後ろでも描く (ミラー・振り向き)
      if (t === 3) {
        let behind = 0, inBehind = 0;
        st.forest.chunksNear(cx, cz, 50, (ch) => { for (let k = 0; k < ch.n; k++) { const x = ch.data[k * STRIDE], z = ch.data[k * STRIDE + 2]; if (Math.hypot(x - cx, z - cz) < 45 && (x - cx) * fx + (z - cz) * fz < 0) behind++; } });
        for (let bk = 0; bk < 4; bk++) for (let k = 0; k < c[bk]; k++) { const o = k * INST, x = pk.out[bk][o], z = pk.out[bk][o + 2]; if (Math.hypot(x - cx, z - cz) < 45 && (x - cx) * fx + (z - cz) * fz < 0) inBehind++; }
        if (inBehind !== behind) bad.push(`${id}@${s0} 後ろの近い木 ${inBehind}/${behind}`);
      }
    }
  }
  // まだ作っていない所へ来た 1 回目: まとまりを作るのは 1 回 24 個まで (引っかかりを抑える)
  const F4 = new Forest(net, T, st.sites, st.layout.groves, st.site), pk4 = new ForestPicker(F4);
  const g0 = performance.now(); pk4.pick(-1754, -307, FOREST_BUDGET[3], () => true); const firstMs = performance.now() - g0;
  check('山の木: 描画の選び方 (峠 4 か所 × 画質 6 段): 上限を超えず 描画命令 7 以内、中で 2 万三角形以内、50 m 以内は後ろも描く', bad.length === 0 && worstMs < 3 && F4.built <= 24,
    (bad.length ? bad.join(', ') + ' / ' : '') + rows.join(' / ') + ` / 選び直し 最大 ${worstMs.toFixed(2)} ms、初めての場所 ${firstMs.toFixed(1)} ms (まとまり ${F4.built} 個)`);
}

// ---- 山の木 (T4: 法面の岩・開けた視界) ----
{
  const net = st.net, T = st.terrain, hf = T.hf, F = new Forest(net, T, st.sites, st.layout.groves, st.site);
  let nR = 0, minE = 99, maxE = 0, bad = 0, minSl = 9;
  const gr = { gx: 0, gz: 0 };
  for (let j = 0; j < F.ncj; j++) for (let i = 0; i < F.nci; i++) {
    const c = F.chunk(i, j);
    for (let k = 0; k < c.nRocks; k++) {
      const x = c.rocks[k * INST], z = c.rocks[k * INST + 2];
      nR++;
      const e = F.roadClearance(x, z).edge; minE = Math.min(minE, e); maxE = Math.max(maxE, e);
      const q = net.query(x, z, 2.5); if (q && !(q.road.struct[q.i] === 1)) bad++;
      hf.gradient(x, z, gr); minSl = Math.min(minSl, Math.hypot(gr.gx, gr.gz));
    }
  }
  check('山の木: 岩は 切土・盛土の斜面 (勾配 0.45 以上) の 道の端から 2.8〜16 m にだけ、舗装・路肩にのらない', nR > 150 && bad === 0 && minE >= ROCK_EDGE[0] - 1e-6 && maxE <= ROCK_EDGE[1] + 1e-6 && minSl >= ROCK_SLOPE - 1e-3,
    `${nR} 個、道の端から ${minE.toFixed(1)}〜${maxE.toFixed(1)} m、最小の勾配 ${minSl.toFixed(2)}`);
  // PA・峠の駐車場のまわりは 木を減らす: 立てる確からしさの合計に対する 実際の本数 (8〜50 m の輪 / 100〜160 m の輪)
  let inA = 0, inE = 0, outA = 0, outE = 0, npad = 0;
  for (const p of st.sites.pads) {
    if (p.kind !== 'pa' && p.kind !== 'sa' && p.kind !== 'parking') continue;
    const cx = (p.bbox[0] + p.bbox[2]) / 2, cz = (p.bbox[1] + p.bbox[3]) / 2, R0 = Math.hypot(p.bbox[2] - p.bbox[0], p.bbox[3] - p.bbox[1]) / 2;
    if (forestCover(cx, cz, hf.sample(cx, cz)) < 0.2) continue;
    npad++;
    for (let z = cz - R0 - 170; z < cz + R0 + 170; z += 9) for (let x = cx - R0 - 170; x < cx + R0 + 170; x += 9) {
      const d = Math.hypot(x - cx, z - cz) - R0, e = forestCover(x, z, hf.sample(x, z));
      if (d >= 8 && d <= 50) inE += e; else if (d >= 100 && d <= 160) outE += e; else continue;
    }
    F.chunksNear(cx, cz, R0 + 170, (c) => { for (let k = 0; k < c.n; k++) { const d = Math.hypot(c.data[k * STRIDE] - cx, c.data[k * STRIDE + 2] - cz) - R0; if (d >= 8 && d <= 50) inA++; else if (d >= 100 && d <= 160) outA++; } });
  }
  const rIn = inA / Math.max(1, inE), rOut = outA / Math.max(1, outE);
  check('山の木: PA・峠の駐車場のまわり (8〜50 m) は 木が減って 視界が開く', npad >= 2 && rIn < rOut * 0.8, `${npad} か所、木の立つ割合 近く ${(rIn * 100).toFixed(0)}% ・ 遠く (100〜160 m) ${(rOut * 100).toFixed(0)}%`);
}

// ---- F1: 水系 (南川・用水路・余水路・溜池) ----
{
  const L = st.layout, TT = st.terrain, hf = TT.hf, W = L.waterways, idx = new Map(W.map((w, n) => [w.id, n] as const));
  // 1) 水面は 下流ほど低い (上がらない)。分かれる所は 元より低く、流れ込む所は 先より高い
  let up = 0, upAt = '', link = 0, linkAt = '';
  const lines: string[] = [];
  W.forEach((w, n) => {
    const lv = TT.water[n].levels;
    for (let k = 1; k < lv.length; k++) if (lv[k] > lv[k - 1] + 1e-6) { up++; upAt = `${w.id} #${k}`; }
    if (w.from) { const pl = TT.water[idx.get(w.from.id)!].levels[w.from.k]; if (lv[0] > pl + 1e-6) { link++; linkAt = `${w.id} 始まり ${lv[0].toFixed(2)} > ${w.from.id} ${pl.toFixed(2)}`; } }
    if (w.into) { const tl = TT.water[idx.get(w.into.id)!].levels[w.into.k]; if (lv[lv.length - 1] < tl - 1e-6) { link++; linkAt = `${w.id} 終わり ${lv[lv.length - 1].toFixed(2)} < ${w.into.id} ${tl.toFixed(2)}`; } }
    lines.push(`${w.name} ${lv[0].toFixed(1)}→${lv[lv.length - 1].toFixed(1)} m`);
  });
  L.ponds.forEach((p, n) => { const fl = TT.water[idx.get(p.from)!].levels; if (TT.pondLevel[n] > fl[fl.length - 1] + 1e-6) { link++; linkAt = `${p.id}`; } lines.push(`${p.name} ${TT.pondLevel[n].toFixed(1)} m`); });
  check('水系: 水面は 下流ほど低く、分かれ目・合流・溜池で 水が逆に流れない', W.length >= 4 && up === 0 && link === 0, `${lines.join(' / ')}${up ? ` 上がる所 ${up} (${upAt})` : ''}${link ? ` つながりの誤り ${link} (${linkAt})` : ''}`);

  // 2) 用水路: 水面は 縁より 0.5 m (余水路 0.4 m) 以上下。堰の段は 0.4 m の倍数。暗渠は 道路の下だけ
  let shallow = 0, shAt = '', badStep = 0, nWeir = 0, nUnder = 0, underOff = 0, poke = 0, pokeAt = '', minFree = Infinity;
  W.forEach((w, n) => {
    if (!isChannel(w.kind)) return;
    const sp = WATER_SPEC[w.kind], ln = TT.water[n], R = w.pts;
    for (let k = 0; k < R.length; k++) {
      if (ln.under[k]) {
        nUnder++;
        let onRoad = false; st.net.forEachNear(R[k][0], R[k][1], 30, (o, _i, _t, d) => { if (d < o.hw + 10) onRoad = true; });
        if (!onRoad) underOff++;
        continue;
      }
      const free = ln.crest[k] - ln.levels[k];
      minFree = Math.min(minFree, free);
      if (free < sp.minDrop - 1e-6) { shallow++; shAt = `${w.id} #${k} ${free.toFixed(2)} m`; }
    }
    for (const k of ln.weirs) { nWeir++; const d = (ln.levels[k - 1] - ln.levels[k]) / sp.step; if (Math.abs(d - Math.round(d)) > 1e-3) badStep++; }
    // 地形が コンクリートの面 (底・斜面) から出ない: 区間の中ほどで 横に 9 点
    for (let s = 1; s < R.length - 2; s++) {
      if (ln.under[s] || ln.under[s + 1] || ln.under[s - 1] || ln.under[s + 2]) continue;
      const x = (R[s][0] + R[s + 1][0]) / 2, z = (R[s][1] + R[s + 1][1]) / 2;
      // 分かれ目・合流の 水の中 (相手の水路の近く) は除く
      let near = false;
      for (const o of W) if (o !== w) for (const p of o.pts) if (Math.hypot(p[0] - x, p[1] - z) < 16) { near = true; break; }
      if (near) continue;
      let tx = R[s + 1][0] - R[s][0], tz = R[s + 1][1] - R[s][1]; const l = Math.hypot(tx, tz); tx /= l; tz /= l;
      const crest = (ln.crest[s] + ln.crest[s + 1]) / 2;
      for (let q = -4; q <= 4; q++) {
        const d = (q / 4) * (sp.t + sp.apron), gx = x + tz * d, gz = z - tx * d;
        const surf = Math.abs(d) > sp.t ? crest : channelSurface(sp, ln.levels[s], crest, Math.abs(d));
        const g = hf.sample(gx, gz);
        if (g > surf + 0.02) { poke++; pokeAt = `${w.id} #${s} d=${d.toFixed(1)} 地面 ${g.toFixed(2)} > 面 ${surf.toFixed(2)}`; }
      }
    }
  });
  check('用水路: 水面は 縁より 0.5 m (余水路 0.4 m) 以上下、堰は 0.4 m 刻み、暗渠は 道路の下、地面が コンクリートから出ない',
    shallow === 0 && badStep === 0 && nWeir >= 8 && nUnder > 0 && underOff === 0 && poke === 0,
    `縁から水面 最小 ${minFree.toFixed(2)} m${shallow ? ` 浅い ${shallow} (${shAt})` : ''}、堰 ${nWeir} か所${badStep ? ` 刻みの誤り ${badStep}` : ''}、暗渠の点 ${nUnder} (道路の外 ${underOff})、地面が出る ${poke}${poke ? ` (${pokeAt})` : ''}`);

  // 3) 川・南川: 岸 (掘る幅の外) は 水面より 0.3 m 以上高い (あふれない)。合流・橋のそばは除く
  let flood = 0, flAt = '', nb = 0;
  W.forEach((w, n) => {
    if (w.kind !== 'stream') return;
    const sp = WATER_SPEC[w.kind], lv = TT.water[n].levels, R = w.pts;
    for (let k = 1; k < R.length - 1; k++) {
      let near = false;
      for (const o of W) if (o !== w) for (const p of o.pts) if (Math.hypot(p[0] - R[k][0], p[1] - R[k][1]) < sp.W + 30) { near = true; break; }
      if (near) continue;
      let tx = R[k + 1][0] - R[k - 1][0], tz = R[k + 1][1] - R[k - 1][1]; const l = Math.hypot(tx, tz); tx /= l; tz /= l;
      for (const sd of [-1, 1]) {
        nb++;
        const g = hf.sample(R[k][0] + tz * sd * sp.W, R[k][1] - tx * sd * sp.W);
        if (g < lv[k] + 0.3) { flood++; flAt = `${w.id} #${k} (${R[k][0].toFixed(0)},${R[k][1].toFixed(0)}) 岸 ${g.toFixed(2)} 水面 ${lv[k].toFixed(2)}`; }
      }
    }
  });
  check('南川: 岸は 水面より 0.3 m 以上高い (あふれない)', nb > 100 && flood === 0, `${nb} 点${flood ? ` あふれる ${flood} (${flAt})` : ' すべて岸の内側'}`);

  // 4) 溜池: 水際の外 (ρ 1.3) の地面は 水面より高い
  let pondLow = 0, pondN = 0;
  L.ponds.forEach((p, n) => {
    for (let a = 0; a < 64; a++) {
      const th = (a / 64) * Math.PI * 2, c = Math.cos(p.rot), s = Math.sin(p.rot);
      const u = Math.cos(th) * p.rx * 1.35, v = Math.sin(th) * p.rz * 1.35, x = p.x + u * c - v * s, z = p.z + u * s + v * c;
      if (W.some((w) => w.pts.some((q) => Math.hypot(q[0] - x, q[1] - z) < 14))) continue;   // 用水の入口
      pondN++;
      if (pondRho(p, x, z) > 1.3 && hf.sample(x, z) < TT.pondLevel[n] + 0.3) pondLow++;
    }
  });
  check('溜池: 水際の外の地面は 水面より 0.3 m 以上高い', pondN > 0 && pondLow === 0, `${L.ponds.length} か所 ${pondN} 点、低い ${pondLow}`);

  // 5) 中洲の林・祠: 林に木が立ち、祠と鳥居の所には立たない。建物の区画は 水路にかからない
  const gr = L.groves[0], hok = L.pois.find((p) => p.kind === 'hokora')!;
  const FF = new Forest(st.net, TT, st.sites, L.groves, st.site);
  let nG = 0, nHok = 0;
  FF.chunksNear(gr.x, gr.z, gr.r + 10, (c) => { for (let k = 0; k < c.n; k++) { const x = c.data[k * STRIDE], z = c.data[k * STRIDE + 2]; if (Math.hypot(x - gr.x, z - gr.z) < gr.r) nG++; if (Math.hypot(x - hok.x, z - hok.z) < 4) nHok++; } });
  let lotHit = 0;
  for (const l of L.lots) for (const w of W) { const sp = WATER_SPEC[w.kind], cx = l.x + l.w / 2, cz = l.z + l.d / 2; for (const p of w.pts) if (Math.hypot(p[0] - cx, p[1] - cz) < (isChannel(w.kind) ? sp.t + sp.apron : sp.W) + Math.hypot(l.w, l.d) / 2 - 1) { lotHit++; break; } }
  check('中洲: 林に木が立つ (8 本以上)・祠の 4 m 以内に木がない、建物の区画が 水路にかからない', nG >= 8 && nHok === 0 && lotHit === 0, `中洲の木 ${nG} 本、祠のそば ${nHok}、水路にかかる区画 ${lotHit}`);

  // 6) 走る地面: 用水路のまわりは 描いた断面 (底・斜面・縁・管理道・土手) の高さ。横に歩いて 段は 0.5 m 未満
  {
    const gi = newGround();
    let nS = 0, bad = 0, badAt = '', jump = 0, jAt = '';
    W.forEach((w, n) => {
      if (!isChannel(w.kind)) return;
      const sp = WATER_SPEC[w.kind], ln = TT.water[n], R = w.pts;
      for (let s = 2; s < R.length - 3; s += 3) {
        if (ln.under[s] || ln.under[s + 1] || ln.under[s - 1] || ln.under[s + 2]) continue;
        let near = false;
        for (const o of W) if (o !== w) for (const p of o.pts) if (Math.hypot(p[0] - R[s][0], p[1] - R[s][1]) < 20) { near = true; break; }
        if (near || L.ponds.some((p) => pondRho(p, R[s][0], R[s][1]) < 1.4)) continue;
        const x = (R[s][0] + R[s + 1][0]) / 2, z = (R[s][1] + R[s + 1][1]) / 2;
        let tx = R[s + 1][0] - R[s][0], tz = R[s + 1][1] - R[s][1]; const l = Math.hypot(tx, tz); tx /= l; tz /= l;
        const crest = (ln.crest[s] + ln.crest[s + 1]) / 2;
        let prev = NaN;
        for (let d = -(sp.t + sp.apron + 6); d <= sp.t + sp.apron + 6; d += 0.1) {
          const gx = x + tz * d, gz = z - tx * d, y = st.ground(gx, gz, gi).y, ad = Math.abs(d);
          if (ad <= sp.t + sp.apron && Math.abs(ad * 10 - Math.round(ad * 10)) < 1e-6 && Math.round(ad * 10) % 5 === 0) {
            nS++;
            const want = ad <= sp.t ? channelSurface(sp, ln.levels[s], crest, ad) : crest;
            if (Math.abs(y - want) > 0.03) { bad++; badAt = `${w.id} #${s} d=${d} ${y.toFixed(2)} ≠ ${want.toFixed(2)}`; }
          }
          if (!Number.isNaN(prev) && Math.abs(y - prev) > 0.25) { jump++; jAt = `${w.id} #${s} d=${d} ${prev.toFixed(2)}→${y.toFixed(2)}`; }
          prev = y;
        }
      }
    });
    check('用水路: 走る地面は 描いた断面どおり (底・斜面・縁・管理道)、横切っても 段がない (10 cm ごとに 25 cm 未満)', nS > 1000 && bad === 0 && jump === 0, `${nS} 点、ずれ ${bad}${bad ? ` (${badAt})` : ''}、段 ${jump}${jump ? ` (${jAt})` : ''}`);
  }
  // 7) つながり: 描いた水面が 川・水路の中心線に沿って 途切れない (暗渠を除く)、分かれ目・合流・溜池で 水が つながる、
  //    水面のすぐ上 (10 cm) を 流れに沿って進んでも 構造物 (壁・水門の扉・段) に ぶつからない
  {
    const ws = buildWaterScene(st, new THREE.MeshBasicMaterial(), { mat: new THREE.MeshBasicMaterial(), color: (_x, _z, o) => { o.setRGB(0, 1, 0); } });
    // 落ちる水 (白い泡の面) は 水なので 壁に数えない
    const foam = new THREE.Color(0xdfe7e6);
    const tris = (m: THREE.Mesh) => {
      const g = m.geometry, p = g.getAttribute('position').array as ArrayLike<number>, ix = g.getIndex()!.array as ArrayLike<number>, cl = g.getAttribute('color')?.array as ArrayLike<number> | undefined;
      const out: number[][] = [];
      for (let k = 0; k < ix.length; k += 3) {
        if (cl && Math.abs(cl[ix[k] * 3] - foam.r) < 1e-3 && Math.abs(cl[ix[k] * 3 + 1] - foam.g) < 1e-3 && Math.abs(cl[ix[k] * 3 + 2] - foam.b) < 1e-3) continue;
        out.push([ix[k], ix[k + 1], ix[k + 2]].flatMap((v) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]));
      }
      return out;
    };
    const [wMesh, sMesh] = ws.group.children as THREE.Mesh[];
    const WT = tris(wMesh), ST = tris(sMesh), CELLW = 8;
    const index = (T: number[][]) => { const m = new Map<number, number[][]>(); for (const t of T) { const x0 = Math.floor(Math.min(t[0], t[3], t[6]) / CELLW), x1 = Math.floor(Math.max(t[0], t[3], t[6]) / CELLW), z0 = Math.floor(Math.min(t[2], t[5], t[8]) / CELLW), z1 = Math.floor(Math.max(t[2], t[5], t[8]) / CELLW); for (let j = z0; j <= z1; j++) for (let i = x0; i <= x1; i++) { const k = j * 100000 + i; let a = m.get(k); if (!a) { a = []; m.set(k, a); } a.push(t); } } return m; };
    const WI = index(WT), SI = index(ST);
    // (x, z) の 水面の高さ (いちばん高い)。なければ null
    const waterAt = (x: number, z: number) => {
      let best: number | null = null;
      for (const t of WI.get(Math.floor(z / CELLW) * 100000 + Math.floor(x / CELLW)) ?? []) {
        const ax = t[0], az = t[2], bx = t[3], bz = t[5], cx = t[6], cz = t[8];
        const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz); if (Math.abs(d) < 1e-9) continue;
        const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d, v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d, w = 1 - u - v;
        if (u < -1e-4 || v < -1e-4 || w < -1e-4) continue;   // 頂点は float32 (継ぎ目の丸め)
        const y = u * t[1] + v * t[4] + w * t[7];
        if (best === null || y > best) best = y;
      }
      return best;
    };
    // 線分 (a → b) が 構造物の三角形に当たるか
    const blocked = (a: number[], b: number[]) => {
      const keys = new Set<number>();
      for (const p of [a, b, [(a[0] + b[0]) / 2, 0, (a[2] + b[2]) / 2]]) keys.add(Math.floor(p[2] / CELLW) * 100000 + Math.floor(p[0] / CELLW));
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      for (const key of keys) for (const t of SI.get(key) ?? []) {
        const e1 = [t[3] - t[0], t[4] - t[1], t[5] - t[2]], e2 = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
        const px = dy * e2[2] - dz * e2[1], py = dz * e2[0] - dx * e2[2], pz = dx * e2[1] - dy * e2[0];
        const det = e1[0] * px + e1[1] * py + e1[2] * pz; if (Math.abs(det) < 1e-9) continue;
        const sx = a[0] - t[0], sy = a[1] - t[1], sz = a[2] - t[2];
        const u = (sx * px + sy * py + sz * pz) / det; if (u < 0 || u > 1) continue;
        const qx = sy * e1[2] - sz * e1[1], qy = sz * e1[0] - sx * e1[2], qz = sx * e1[1] - sy * e1[0];
        const v = (dx * qx + dy * qy + dz * qz) / det; if (v < 0 || u + v > 1) continue;
        const tt = (e2[0] * qx + e2[1] * qy + e2[2] * qz) / det; if (tt >= 0 && tt <= 1) return t.map((v) => v.toFixed(2)).join(',');
      }
      return '';
    };
    let gaps = 0, gapAt = '', walls = 0, wallAt = '', nS = 0;
    const paths: { name: string; pts: P2[]; skip: (x: number, z: number) => boolean }[] = [];
    W.forEach((w, n) => {
      const ln = TT.water[n], unders = w.pts.filter((_, k) => ln.under[k]);
      paths.push({ name: w.id, pts: w.pts, skip: (x, z) => unders.some((p) => Math.hypot(p[0] - x, p[1] - z) < 14) });
    });
    // 溜池へ: 用水の終わりから 池の中心まで
    L.ponds.forEach((p) => { const fw = W.find((w) => w.id === p.from)!; paths.push({ name: `${fw.id}→${p.id}`, pts: [fw.pts[fw.pts.length - 1], [p.x, p.z]], skip: () => false }); });
    for (const pa of paths) {
      let prev: number[] | null = null;
      for (let s = 0; s < pa.pts.length - 1; s++) {
        const [ax, az] = pa.pts[s], [bx, bz] = pa.pts[s + 1], L2 = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L2 / 0.5));
        for (let q = 0; q < n; q++) {
          const x = ax + (bx - ax) * q / n, z = az + (bz - az) * q / n;
          if (pa.skip(x, z)) { prev = null; continue; }
          nS++;
          const y = waterAt(x, z);
          if (y === null) { gaps++; if (gaps <= 6) gapAt += ` ${pa.name} (${x.toFixed(1)}, ${z.toFixed(1)})`; prev = null; continue; }
          const cur = [x, y + 0.1, z];
          // 堰では 上の水面の高さのまま 進んでから落ちる
          const hitT = prev ? blocked([prev[0], Math.max(prev[1], cur[1]), prev[2]], [x, Math.max(prev[1], cur[1]), z]) : '';
          if (hitT) { walls++; wallAt = `${pa.name} (${x.toFixed(1)}, ${z.toFixed(1)}, ${cur[1].toFixed(2)}) 三角形 ${hitT}`; }
          prev = cur;
        }
      }
    }
    check('水系のつながり: 水面が 中心線に沿って途切れない (暗渠を除く)、分かれ目・合流・溜池で つながり、流れに沿って 壁に当たらない',
      nS > 5000 && gaps === 0 && walls === 0, `${paths.length} 本 ${nS} 点、水面なし ${gaps}${gaps ? ` (${gapAt})` : ''}、壁 ${walls}${walls ? ` (${wallAt})` : ''}`);
  }


  // ---- 8) 田畑の区画 (F3) ----
  {
    const fm = buildFieldMap(st);
    let n = 0, onRoad = 0, onWater = 0, steep = 0, roadAt = '', waterAt2 = '';
    const wl = st.layout.waterways.filter((w) => isChannel(w.kind));
    for (let j = 0; j < fm.nz; j++) for (let i = 0; i < fm.nx; i++) {
      if (!fm.data[(j * fm.nx + i) * 4]) continue;
      n++;
      const x = fm.x0 + (i + 0.5) * fm.step, z = fm.z0 + (j + 0.5) * fm.step;
      if (st.net.query(x, z, 1.0)) { onRoad++; roadAt = `(${x.toFixed(0)}, ${z.toFixed(0)})`; }
      for (const w of wl) { let d = Infinity; for (let k = 0; k < w.pts.length - 1; k += 1) { const a = w.pts[k], b = w.pts[k + 1]; if (Math.abs(a[0] - x) > 12 && Math.abs(b[0] - x) > 12) continue; d = Math.min(d, segProject(x, z, a[0], a[1], b[0], b[1]).d); } if (d < WATER_SPEC[w.kind].t + 2) { onWater++; waterAt2 = `${w.id} (${x.toFixed(0)}, ${z.toFixed(0)})`; } }
      for (const p of st.layout.ponds) if (pondRho(p, x, z) < 1.1) { onWater++; waterAt2 = `${p.id} (${x.toFixed(0)}, ${z.toFixed(0)})`; }
      const g = { gx: 0, gz: 0 }; st.terrain.hf.gradient(x, z, g); if (Math.hypot(g.gx, g.gz) > 0.08) steep++;
    }
    const kinds = [1, 2, 3, 4, 5].filter((c) => (fm.area[c] ?? 0) > 5000);
    const ha = n * fm.step * fm.step / 10000;
    check('田畑の区画: 作物 5 種類がそろい、道路・用水・溜池の上と 急な所に 畑がない',
      kinds.length === 5 && fm.plots >= 25 && ha > 40 && onRoad === 0 && onWater === 0 && steep === 0,
      `区画 ${fm.plots}、田畑 ${ha.toFixed(0)} ha (${[1, 2, 3, 4, 5].map((c) => `${CROP_NAMES[c]} ${((fm.area[c] ?? 0) / 10000).toFixed(0)}`).join(' / ')})、道路の上 ${onRoad}${onRoad ? ' ' + roadAt : ''}、用水・溜池の上 ${onWater}${onWater ? ' ' + waterAt2 : ''}、急な所 ${steep}`);
    void Crop;

    // ---- 9) 田舎の部品 (F4) ----
    const farm = st.farm, fm2 = buildFieldMap(st, farm.clears);
    const rects: { name: string; r: Rect }[] = [];
    farm.steads.forEach((s, i) => { s.parts.forEach((p) => rects.push({ name: `屋敷${i}/${p.kind}`, r: p })); s.trees.forEach((t) => rects.push({ name: `屋敷${i}/木`, r: { x: t.x, z: t.z, ux: 1, uz: 0, hl: 0.45, hw: 0.45 } })); });
    farm.greenhouses.forEach((g, i) => rects.push({ name: `ハウス${i}`, r: g }));
    farm.pumps.forEach((p, i) => rects.push({ name: `ポンプ小屋${i}`, r: p }));
    farm.scarecrows.forEach((c, i) => rects.push({ name: `かかし${i}`, r: { x: c.x, z: c.z, ux: 1, uz: 0, hl: 0.5, hw: 0.5 } }));
    let bad = '', nBad = 0;
    const fail = (m: string) => { nBad++; if (nBad <= 4) bad += ` ${m}`; };
    for (const { name, r } of rects) {
      for (const [x, z] of [...rectCorners(r), [r.x, r.z] as [number, number]]) {
        if (st.net.query(x, z, 1.0)) fail(`${name} 道路 (${x.toFixed(0)}, ${z.toFixed(0)})`);
        for (const w of st.layout.waterways) { const sp = WATER_SPEC[w.kind]; let d = Infinity; for (let k = 0; k < w.pts.length - 1; k++) { const a = w.pts[k], b2 = w.pts[k + 1]; if (Math.abs(a[0] - x) > 40 && Math.abs(b2[0] - x) > 40) continue; d = Math.min(d, segProject(x, z, a[0], a[1], b2[0], b2[1]).d); } if (d < (isChannel(w.kind) ? sp.t + sp.apron : sp.W)) fail(`${name} 水路 ${w.id}`); }
        for (const p of st.layout.ponds) if (pondRho(p, x, z) < 1.2) fail(`${name} 溜池`);
        const i = Math.floor((x - fm2.x0) / fm2.step), j = Math.floor((z - fm2.z0) / fm2.step);
        if (i >= 0 && j >= 0 && i < fm2.nx && j < fm2.nz && fm2.data[(j * fm2.nx + i) * 4] && !name.startsWith('かかし')) fail(`${name} 畑の上`);
      }
    }
    // 屋敷どうし・ハウスと屋敷が重ならない (母屋・納屋・物置は 屋敷の中で別)
    const big = [...farm.steads.map((s) => ({ name: '屋敷', r: s.yard })), ...farm.greenhouses.map((g) => ({ name: 'ハウス', r: g })), ...farm.pumps.map((p) => ({ name: 'ポンプ', r: p }))];
    for (let a = 0; a < big.length; a++) for (let b2 = a + 1; b2 < big.length; b2++) if (rectCorners(big[a].r).some(([x, z]) => inRect(big[b2].r, x, z)) || rectCorners(big[b2].r).some(([x, z]) => inRect(big[a].r, x, z))) fail(`${big[a].name}×${big[b2].name}`);
    const fs = new FarmScene(farm, (x, z) => st.terrain.hf.sample(x, z));
    check('田舎の部品: 農家・ハウス・かかし・ポンプ小屋が 道・水・畑・互いに かからず、三角形が 見積り内',
      farm.steads.length >= 10 && farm.greenhouses.length >= 10 && farm.scarecrows.length >= 5 && farm.pumps.length >= 2 && nBad === 0 && fs.triangles < 30000,
      `農家 ${farm.steads.length} (木 ${farm.steads.reduce((a, s) => a + s.trees.length, 0)})、ハウス ${farm.greenhouses.length}、かかし ${farm.scarecrows.length}、ポンプ小屋 ${farm.pumps.length}、当たり判定 ${farm.walls.length} 枚、三角形 ${fs.triangles}、かかる ${nBad}${bad}`);
  }
}

// ---- C2: 一般化。潮見ではない 試験の地図 (平らな土地・格子の街路だけ。川・線路・高速・田畑・灯台なし) も 同じ仕組みで作れる ----
{
  const t1 = Date.now();
  let err = '';
  let P: TownStage | null = null;
  try { P = new TownStage(PROBE_DEF); } catch (e) { err = (e as Error).message; }
  const ms = Date.now() - t1;
  if (!P) check('一般化 (C2): 試験の地図も 同じ仕組みで作れる', false, `作れない: ${err}`);
  else {
    const B = P.town.buildings, maxF = Math.max(...B.map((b) => b.floors));
    // 建物が道路にかからない・重ならない
    let worst = Infinity;
    for (const b of B) for (const [x, z] of [[b.x0, b.z0], [b.x1, b.z0], [b.x0, b.z1], [b.x1, b.z1]] as const) P.net.forEachNear(x, z, 30, (o, _i, _t, d) => { worst = Math.min(worst, d - o.hw - o.sec.sidewalk); });
    let over = 0;
    for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) {
      const a = B[i], c = B[j];
      if (Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0) > 0.05 && Math.min(a.z1, c.z1) - Math.max(a.z0, c.z0) > 0.05) over++;
    }
    // ほかの車: 1 分走らせて 車が出る
    P.traffic.maxAgents = 40;
    const pl = { x: 0, z: 0, y: 100, vx: 0, vz: 0, heading: 0 };
    for (let k = 0; k < 1200; k++) P.traffic.update(0.05, 1000 + k * 0.05, pl, () => false);
    const sig = P.town.signals.length;
    const ok = B.length > 1000 && worst >= 0.75 && over === 0 && !P.railSide && P.farm.steads.length === 0 && maxF > 20 && P.traffic.agents.length > 10 && sig > 20 && P.kind === 'city';
    check('一般化 (C2): 潮見ではない 試験の地図 (川・線路・高速・田畑・灯台なし) も 同じ仕組みで作れる (建物・信号・交通)', ok,
      `${ms}ms、建物 ${B.length} 棟 (最高 ${maxF} 階: 地図ごとの階数の決まり)、道路まで 最小 ${worst.toFixed(2)} m、重なり ${over}、信号 ${sig}、走る車 ${P.traffic.agents.length} 台、線路 ${P.railSide ? 'あり' : 'なし'}、農家 ${P.farm.steads.length}`);
  }
}

// ---- C3: 瑞都の地形と道路 ----
const tCity = Date.now();
const city = createCity();
const cityMs = Date.now() - tCity;
{
  const C = city, cn = C.net, K = CITY_CONST;
  const byId = (id: string) => cn.roads.find((r) => r.id === id);
  check('瑞都 (C3): 作るのにかかる時間', cityMs < 4000, `${cityMs} ms (内訳 ${Object.entries(C.phaseMs).filter(([, v]) => v >= 50).map(([k, v]) => `${k} ${v}`).join('・')})、道路 ${cn.roads.length} 本、建物 ${C.town.buildings.length} 棟`);
  // 地形: 北は海 (湾)、東は山並み (潮見との境)、南と西は丘、街の中は平ら
  const sea = cityNatural(0, -1500) < 0 && cityNatural(-1000, -1450) < 0, eastM = cityNatural(2300, 0), southH = cityNatural(0, 1900), westH = cityNatural(-2350, 0);
  let flatMax = 0;
  for (let x = K.GRID.x0; x <= K.GRID.x1; x += 60) for (let z = K.GRID.z0; z <= K.GRID.z1; z += 60) flatMax = Math.max(flatMax, Math.abs(cityNatural(x + 30, z) - cityNatural(x, z)) / 30, Math.abs(cityNatural(x, z + 30) - cityNatural(x, z)) / 30);
  check('瑞都の地形: 北は湾、東は山並み、南・西は丘、盆地 (格子の中) は なだらか', sea && eastM > 150 && southH > 60 && westH > 80 && flatMax < 0.02,
    `海 ${sea ? 'あり' : 'なし'}、東の山 ${eastM.toFixed(0)} m、南の丘 ${southH.toFixed(0)} m、西の丘 ${westH.toFixed(0)} m、盆地の最大勾配 ${(flatMax * 100).toFixed(2)}%`);
  // 寸法: 大幹線は 片側 4 車線・歩道込みで 40〜50 m
  const bv = SECTIONS.boulevard, bvAll = sectionWidth(bv) + 2 * bv.sidewalk;
  const nBv = cn.roads.filter((r) => r.type === 'boulevard').length;
  check('瑞都の大幹線: 片側 4 車線、歩道を含めて 40〜50 m、5 本', bv.lanesPerSide >= 4 && bvAll >= 40 && bvAll <= 50 && nBv === 5,
    `片側 ${bv.lanesPerSide} 車線 × ${bv.laneWidth} m、分離帯 ${bv.median} m、車道 ${sectionWidth(bv)} m + 歩道 ${bv.sidewalk} m × 2 = ${bvAll} m、${nBv} 本`);
  // 勾配・半径: すべての道路が 種類ごとの限度の内
  const badG: string[] = [], badR: string[] = [];
  for (const r of cn.roads) {
    const g = maxGrade(r.h, r.s, 50).grade, lim = r.sec.maxGrade;
    if (g > lim + 0.05) badG.push(`${r.id} ${g.toFixed(1)}%>${lim}`);
    if (r.sec.minRadius > 0 && r.n > 20) {
      const { R } = minRadius(Array.from({ length: r.n }, (_, i) => [r.x[i], r.z[i]] as P2));
      if (R < r.sec.minRadius * 0.97) badR.push(`${r.id} R${R.toFixed(0)}<${r.sec.minRadius}`);
    }
  }
  const gOf = (id: string) => { const r = byId(id); return r ? maxGrade(r.h, r.s, 50).grade.toFixed(1) : '-'; };
  check('瑞都の道路: 勾配と半径が 種類ごとの限度の内', badG.length === 0 && badR.length === 0,
    `${cn.roads.length} 本。最大勾配 高速 ${gOf('exp')}%・環状 ${gOf('ring-s')}%・放射線 ${gOf('rad')}%・跨道橋 ${gOf('sz360')}%・アンダーパス ${gOf('avenue')}%・峠道 ${gOf('pass')}%、環状の最小半径 ${minRadius(Array.from({ length: byId('ring-n')!.n }, (_, i) => [byId('ring-n')!.x[i], byId('ring-n')!.z[i]] as P2)).R.toFixed(0)} m${badG.length + badR.length ? '、' + [...badG, ...badR].slice(0, 6).join(', ') : ''}`);
  // 高さ分け: 交わる中心線の高さの差は 3.5 m 未満 (平面交差) か 5.5 m 以上 (立体交差: 桁下 4.5 m + 床版)。高速・ランプは 平面で街路と交わらない
  let nSep = 0, minSep = Infinity; const badSep: string[] = [];
  const seen = new Set<string>();
  for (const r of cn.roads) for (let i = 0; i < r.n - 1; i += 1) {
    cn.forEachNear((r.x[i] + r.x[i + 1]) / 2, (r.z[i] + r.z[i + 1]) / 2, Math.hypot(r.x[i + 1] - r.x[i], r.z[i + 1] - r.z[i]) / 2 + 1, (o, k) => {
      if (o.index <= r.index) return;
      const ax = r.x[i], az = r.z[i], ux = r.x[i + 1] - ax, uz = r.z[i + 1] - az, vx = o.x[k + 1] - o.x[k], vz = o.z[k + 1] - o.z[k], den = ux * vz - uz * vx;
      if (Math.abs(den) < 1e-9) return;
      const t = ((o.x[k] - ax) * vz - (o.z[k] - az) * vx) / den, u = ((o.x[k] - ax) * uz - (o.z[k] - az) * ux) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) return;
      const key = `${r.index}:${o.index}:${Math.round((ax + ux * t) / 20)}:${Math.round((az + uz * t) / 20)}`;
      if (seen.has(key)) return; seen.add(key);
      const dh = Math.abs(r.h[i] + (r.h[i + 1] - r.h[i]) * t - (o.h[k] + (o.h[k + 1] - o.h[k]) * u));
      const fast = (q: Road) => q.type === 'expressway' || q.sec.oneWay;
      if (dh > LEVEL_SEP) { nSep++; minSep = Math.min(minSep, dh); if (dh < 5.5) badSep.push(`${r.id}×${o.id} ${dh.toFixed(1)}m`); }
      else if (fast(r) !== fast(o) && !(r.sec.oneWay && o.type === 'link') && !(o.sec.oneWay && r.type === 'link')) badSep.push(`${r.id}×${o.id} 平面交差`);
    });
  }
  const ex = (id: string, x: number, z: number) => { const q = byId(id)!; let b = 0, bd = Infinity; for (let i = 0; i < q.n; i++) { const d = (q.x[i] - x) ** 2 + (q.z[i] - z) ** 2; if (d < bd) { bd = d; b = i; } } return q.h[b]; };
  const over = ex('sz360', 0, K.OVER.z) - ex('avenue', 0, K.OVER.z), under = ex('sz-360', 0, K.UNDER.z) - ex('avenue', 0, K.UNDER.z);
  check('瑞都の立体交差: 交わる道路は 平面 (高さの差 3.5 m 未満) か 立体 (5.5 m 以上)。高速・ランプは 街路と平面で交わらない',
    badSep.length === 0 && nSep > 50 && over > 5.5 && under > 5.5,
    `立体交差 ${nSep} か所 (最小の差 ${minSep.toFixed(1)} m)、跨道橋 ${over.toFixed(1)} m、アンダーパス ${under.toFixed(1)} m${badSep.length ? '、' + badSep.slice(0, 6).join(', ') : ''}`);
  // 構造: 環状線・放射線は 高架、高速は 盆地で高架・両端の山で トンネル、3 つの出入口の道は 東の端で トンネル
  const frac = (id: string, k: number) => { const q = byId(id)!; let c = 0; for (let i = 0; i < q.n; i++) if (q.struct[i] === k) c++; return c / q.n; };
  const endsTunnel = (id: string) => { const q = byId(id)!; return q.struct[q.n - 1] === 1 && q.x[q.n - 1] > 2400; };
  const ends = ['exp', 'coast', 'pass'].map((id) => `${id} ${endsTunnel(id) ? 'トンネル' : '×'}`);
  check('瑞都の構造: 環状線・放射線は高架、高速は盆地で高架・山でトンネル、出入口の 3 本 (高速・海沿い・峠) は 東の端でトンネルへ',
    frac('ring-s', 2) > 0.99 && frac('ring-n', 2) > 0.99 && frac('rad', 2) > 0.95 && frac('exp', 2) > 0.5 && frac('exp', 1) > 0.15 && ['exp', 'coast', 'pass'].every(endsTunnel),
    `高架の割合 環状 ${(frac('ring-s', 2) * 100).toFixed(0)}%・放射線 ${(frac('rad', 2) * 100).toFixed(0)}%・高速 ${(frac('exp', 2) * 100).toFixed(0)}% (トンネル ${(frac('exp', 1) * 100).toFixed(0)}%)、${ends.join('・')}`);
  // 橋: 川を渡る道路は 橋
  const riverBr = C.town.bridges.filter((b) => !b.noDeck).length, deckBr = C.town.bridges.filter((b) => b.noDeck).length;
  check('瑞都の橋: 川を渡る道路と 跨道橋・アンダーパスの上は 橋', riverBr >= 8 && deckBr >= 2, `川の橋 ${riverBr}、歩道つきの高架の橋 ${deckBr}`);
  // 信号: 平面の交差点 (街路・大幹線・斜めの大通り・取付道路) はすべて信号。スクランブルは 2 か所。斜めの交差点で 交わる 2 本が 同時に青にならない
  const nodes = C.traffic.g.nodes;
  let noSig = 0, sigN = 0, scr = 0, conflict = 0, noHead = 0; const noSigAt: string[] = [];
  const atGrade = (r: Road) => r.rank >= 3 && !r.sec.oneWay && r.type !== 'expressway';
  for (const n of nodes) {
    const rs = [...new Set(n.approaches.map((a) => a.road))];
    const cross = rs.length >= 2 && rs.every(atGrade) && !n.parallel;
    if (cross && !n.signal) { noSig++; if (noSigAt.length < 4) noSigAt.push(`(${n.x.toFixed(0)},${n.z.toFixed(0)}) ${rs.map((r) => r.id).join('×')}`); }
    if (!n.signal) continue;
    sigN++; if (n.plan === 2) scr++;
    for (const a of n.approaches) for (const b of n.approaches) {
      if (a.road === b.road) continue;
      const pa = pointAt(a.road, a.s, 0), pb = pointAt(b.road, b.s, 0);
      if (Math.abs(pa.tx * pb.tz - pa.tz * pb.tx) > 0.6 && signalAxis(a) === signalAxis(b)) conflict++;
    }
    if (!C.town.signals.some((q) => Math.hypot(q.x - n.x, q.z - n.z) < 60)) noHead++;
  }
  check('瑞都の信号: 平面の交差点は すべて信号 (灯器つき)、スクランブル交差点 2 か所、交わる向きが 同時に青にならない',
    noSig === 0 && scr >= 2 && conflict === 0 && noHead === 0 && sigN > 200,
    `信号の交差点 ${sigN} (灯器 ${C.town.signals.length} 基)、スクランブル ${scr}、信号なしの平面交差 ${noSig}${noSigAt.length ? ' ' + noSigAt.join(' ') : ''}、同時に青 ${conflict}、灯器のない信号 ${noHead}`);
  // 交通: 都心 (中央交差点) と 南 (環状線と高速の間) で 1 分ずつ走らせて、高速・環状線・放射線・大幹線・斜めの大通りに 車が走り、赤信号の無視なし
  const T = C.traffic; T.maxAgents = 160;
  const pl = { x: 0, z: 0, y: 100, vx: 0, vz: 0, heading: 0 };
  const onType = new Map<string, number>();
  for (let k = 0; k < 2400; k++) {
    if (k === 1200) { pl.x = 90; pl.z = 1000; }
    T.update(0.05, 2000 + k * 0.05, pl, () => false);
    if (k % 200 === 199) for (const a of T.agents) { const key = a.road.id.startsWith('ring') ? 'ring' : a.road.id === 'rad' ? 'rad' : a.road.id === 'diag' ? 'diag' : a.road.type; onType.set(key, (onType.get(key) ?? 0) + 1); }
  }
  const need = ['expressway', 'ring', 'rad', 'boulevard', 'diag', 'ramp'];
  check('瑞都の交通: 都心と 南 (環状線と高速の間) で 1 分ずつ。高速・環状線・放射線・ランプ・大幹線・斜めの大通りを 車が走る、赤信号を無視しない',
    T.agents.length > 60 && need.every((k) => (onType.get(k) ?? 0) > 0) && T.stats.redRun === 0,
    `${T.agents.length} 台、${need.map((k) => `${k} ${onType.get(k) ?? 0}`).join('・')}、交差点に入った ${T.stats.entered} 回、赤信号の無視 ${T.stats.redRun}`);
}

// ---- 側道 (C): アンダーパス・跨道橋の両側の 地上の道路。本線の交差点と 一つの信号交差点、途中で交わる大通りも 信号。建物は 側道に面し、車が走る ----
{
  const C = city, FR = C.net.roads.filter((r) => r.type === 'frontage'), hfm = C.terrain.hf;
  let widthOk = true, grade = 0, lift = 0;
  for (const r of FR) {
    if (Math.abs(2 * (r.hw + r.sec.sidewalk) - 12) > 0.01 || r.struct.some((v) => v !== 0)) widthOk = false;
    for (let i = 0; i < r.n; i++) lift = Math.max(lift, Math.abs(r.h[i] - C.terrain.shaped.sample(r.x[i], r.z[i])));
    for (let i = 1; i < r.n; i++) grade = Math.max(grade, Math.abs(r.h[i] - r.h[i - 1]) / Math.max(0.1, r.s[i] - r.s[i - 1]) * 100);
  }
  const nodes = C.traffic.g.nodes.filter((n) => n.approaches.some((a) => a.road.type === 'frontage'));
  const merged = nodes.filter((n) => n.approaches.some((a) => a.road.type !== 'frontage' && Math.abs(Math.hypot(n.x, n.z)) >= 0) && new Set(n.approaches.map((a) => a.road.id)).size >= 4).length;
  const unsig = nodes.filter((n) => !n.signal).length;
  // 沿道の建物が 側道に面する: 側道ごとに 外の歩道の縁から 10 m 以内に 建物がある (側道の横に 並ぶ)
  let facing = 0;
  for (const r of FR) {
    const vert = Math.abs(r.x[0] - r.x[r.n - 1]) < 1, c = vert ? r.x[0] : r.z[0], e = r.hw + r.sec.sidewalk;
    const s0 = vert ? Math.min(r.z[0], r.z[r.n - 1]) : Math.min(r.x[0], r.x[r.n - 1]), s1 = vert ? Math.max(r.z[0], r.z[r.n - 1]) : Math.max(r.x[0], r.x[r.n - 1]);
    const near = C.town.buildings.some((b) => {
      const [a0, a1, p0, p1] = vert ? [b.x0, b.x1, b.z0, b.z1] : [b.z0, b.z1, b.x0, b.x1];
      if (p1 < s0 || p0 > s1) return false;
      const gap = a0 > c ? a0 - c - e : c - a1 - e;
      return gap > 0 && gap < 10;
    });
    if (near) facing++;
  }
  // 交通: アンダーパスの近くで 1 分。側道を 車が走り、赤信号の無視なし
  const T = C.traffic, red0 = T.stats.redRun; T.maxAgents = 160;
  const pl = { x: 0, z: -360, y: 100, vx: 0, vz: 0, heading: 0 };
  let onFr = 0;
  for (let k = 0; k < 1200; k++) { T.update(0.05, 5000 + k * 0.05, pl, () => false); if (k % 100 === 99) onFr += T.agents.filter((a) => a.road.type === 'frontage').length; }
  void hfm;
  check('側道 (C): 中央通りの アンダーパスと 南大通りの 跨道橋の 両側に 地上の側道 (全幅 12 m)。端は 本線の交差点と 一つの信号交差点、途中で交わる大通りも 信号。沿道の建物は 側道に面し、車が走り、赤信号を無視しない',
    FR.length === 4 && widthOk && lift < 0.5 && grade < 3 && nodes.length === 8 && merged === 4 && unsig === 0 && facing === 4 && onFr > 0 && T.stats.redRun === red0,
    `側道 ${FR.length} 本 (幅 ${widthOk ? '12 m' : '違う'}・地形からの高さ 最大 ${lift.toFixed(2)} m・勾配 最大 ${grade.toFixed(1)} %)、交差点 ${nodes.length} (本線とまとめた ${merged}・信号なし ${unsig})、建物が面する側道 ${facing}/4、側道を走った車 (延べ) ${onFr}、赤信号の無視 ${T.stats.redRun - red0}`);
}

driveAll(city, '瑞都: ');

// ---- C4: 瑞都の超高層と街区 ----
{
  const C = city, cn = C.net, B = C.town.buildings, TW = B.filter((b) => b.tower);
  // 建物 (超高層の台座を含む) は どの道路の 舗装 + 歩道 からも 0.75 m 以上
  let worst = Infinity, at = '';
  for (const b of B) {
    for (let k = 0; k <= 8; k++) {
      const u = k / 8;
      for (const [x, z] of [[b.x0 + (b.x1 - b.x0) * u, b.z0], [b.x0 + (b.x1 - b.x0) * u, b.z1], [b.x0, b.z0 + (b.z1 - b.z0) * u], [b.x1, b.z0 + (b.z1 - b.z0) * u]]) cn.forEachNear(x, z, 40, (o, _i, _t, d) => {
        const gap = d - o.hw - o.sec.sidewalk;
        if (gap < worst) { worst = gap; at = `${o.id} (${x.toFixed(0)}, ${z.toFixed(0)})`; }
      });
    }
  }
  // 超高層の部品 (本体・冠) は 敷地の中 (道路の上に はみ出さない)
  let outside = 0, outAt = '';
  for (const b of TW) for (const p of towerParts(b.tower!, b)) if (p.x0 < b.x0 - 0.01 || p.z0 < b.z0 - 0.01 || p.x1 > b.x1 + 0.01 || p.z1 > b.z1 + 0.01) { outside++; outAt = ` (${b.x0.toFixed(0)}, ${b.z0.toFixed(0)})`; }
  // 建物どうしが重ならない
  const cell = new Map<number, number[]>(), key = (i: number, j: number) => i * 4096 + j;
  B.forEach((b, k) => { for (let i = Math.floor(b.x0 / 40); i <= Math.floor(b.x1 / 40); i++) for (let j = Math.floor(b.z0 / 40); j <= Math.floor(b.z1 / 40); j++) { const c = key(i, j); if (!cell.has(c)) cell.set(c, []); cell.get(c)!.push(k); } });
  const seen = new Set<number>();
  let over = 0, overAt = '';
  for (const ks of cell.values()) for (let p = 0; p < ks.length; p++) for (let q = p + 1; q < ks.length; q++) {
    const A = B[ks[p]], D = B[ks[q]], id = Math.min(ks[p], ks[q]) * 100000 + Math.max(ks[p], ks[q]);
    if (seen.has(id)) continue; seen.add(id);
    if (Math.min(A.x1, D.x1) - Math.max(A.x0, D.x0) > 0.05 && Math.min(A.z1, D.z1) - Math.max(A.z0, D.z0) > 0.05) { over++; if (!overAt) overAt = ` 例 (${A.x0.toFixed(0)}, ${A.z0.toFixed(0)})`; }
  }
  check(`瑞都 (C4): 建物 (${B.length} 棟、超高層 ${TW.length}) が 道路・歩道にかからない・重ならない、超高層の本体と冠は 敷地の中`, worst >= 0.75 && over === 0 && outside === 0,
    `道路まで 最小 ${worst.toFixed(2)} m ${at}、重なり ${over} 組${overAt}、敷地の外の部品 ${outside}${outAt}`);
  // 高さ: 都心は 150〜300 m (最も高い ランドマーク 280 m 以上)、業務地 55〜160 m、湾岸のタワーマンション 90〜175 m
  const hOf = (b: typeof B[number]) => b.y1 - (b.tower!.ground ?? b.y0);
  const by: Record<string, number[]> = { core: [], office: [], bay: [], shop: [] };
  for (const b of TW) by[b.tower!.district ?? 'core'].push(hOf(b));
  const rng = (a: number[]) => a.length ? `${Math.min(...a).toFixed(0)}〜${Math.max(...a).toFixed(0)} m (${a.length} 棟)` : 'なし';
  const coreOk = by.core.length >= 25 && Math.min(...by.core) >= 150 && Math.max(...by.core) <= 300 && Math.max(...by.core) >= 280;
  const offOk = by.office.length >= 40 && Math.min(...by.office) >= 55 && Math.max(...by.office) <= 165;
  const bayOk = by.bay.length >= 15 && Math.min(...by.bay) >= 90 && Math.max(...by.bay) <= 175 && TW.every((b) => (b.tower!.district === 'bay') === (b.tower!.skin === 'res'));
  const others = B.filter((b) => !b.tower).map((b) => b.y1 - b.y0);
  const crowns = new Set(TW.map((b) => b.tower!.crown)), skins = new Set(TW.map((b) => b.tower!.skin));
  const stepped = TW.filter((b) => b.tower!.tiers.length >= 2).length, podium = TW.filter((b) => b.tower!.podium > 0).length;
  check('瑞都の超高層: 都心 150〜300 m・業務地 55〜165 m・湾岸のタワーマンション 90〜175 m。冠 5 種・外装 3 種・段つき・台座あり。ほかの建物は 70 m 未満',
    coreOk && offOk && bayOk && crowns.size === 5 && skins.size === 3 && stepped > TW.length * 0.3 && podium > TW.length * 0.4 && Math.max(...others) < 70 && by.shop.length === 0,
    `都心 ${rng(by.core)}、業務地 ${rng(by.office)}、湾岸 ${rng(by.bay)}、冠 ${[...crowns].join('・')}、外装 ${[...skins].join('・')}、段つき ${stepped}・台座 ${podium}、ほかの建物 最高 ${Math.max(...others).toFixed(0)} m`);
  // 区域ごとの街区: 都心・業務地・商業地・湾岸・それ以外 (中層・住宅)
  const zoneN: Record<string, number> = {};
  for (const b of B) { const d = cityDistrict((b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2) ?? 'other'; zoneN[d] = (zoneN[d] ?? 0) + 1; }
  const shopB = B.filter((b) => cityDistrict((b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2) === 'shop');
  check('瑞都の街区: 都心・業務地・商業地 (店の入った 5 階以上)・湾岸・中層住宅の区域がある', Object.keys(zoneN).length === 5 && shopB.length > 30 && shopB.filter((b) => b.shop && b.floors >= 5).length > shopB.length * 0.7,
    Object.entries(zoneN).map(([k, v]) => `${k} ${v} 棟`).join('・') + `、商業地の 店の入った 5 階以上 ${shopB.filter((b) => b.shop && b.floors >= 5).length}/${shopB.length}`);
  // 三角形: 建物 (描画距離 1,500 m の中のチャンク) + 超高層 (いつも全部)。高画質の全体 40 万のうち 建物は 18 万まで
  const hf = C.terrain.hf, CH = 256;
  const chunkTris = new Map<string, number>();
  let towerTris = 0;
  for (const b of B) {
    const buf = new BBuf();
    if (b.tower) { buf.cell = []; addTower(buf, b); towerTris += buf.idx.length / 3; continue; }
    addBuilding(buf, b);
    const k = `${Math.floor(((b.x0 + b.x1) / 2 - hf.x0) / CH)},${Math.floor(((b.z0 + b.z1) / 2 - hf.z0) / CH)}`;
    chunkTris.set(k, (chunkTris.get(k) ?? 0) + buf.idx.length / 3);
  }
  const views: [string, number, number][] = [['中央交差点', 0, 0], ['商業地', -400, -200], ['出発点', -8, 560], ['湾岸', 0, -900]];
  const vis = views.map(([n, x, z]) => {
    let t = towerTris;
    for (const [k, v] of chunkTris) {
      const [ci, cj] = k.split(',').map(Number), x0 = hf.x0 + ci * CH, z0 = hf.z0 + cj * CH;
      if (Math.hypot(Math.max(x0 - x, 0, x - x0 - CH), Math.max(z0 - z, 0, z - z0 - CH)) < 1500) t += v;
    }
    return [n, t] as const;
  });
  const perTower = towerTris / TW.length;
  check('瑞都の描画の重さ: 超高層は 1 棟 平均 300 三角形以内 (窓は シェーダ)、建物の三角形は どこから見ても 18 万以内 (高画質の目標 40 万のうち)',
    perTower < 300 && vis.every(([, t]) => t < 180000),
    `超高層 ${TW.length} 棟で ${(towerTris / 1e4).toFixed(1)} 万 (1 棟 平均 ${perTower.toFixed(0)})、${vis.map(([n, t]) => `${n} ${(t / 1e4).toFixed(1)} 万`).join('・')}`);
}

// ---- C5: 歩行者天国とモール ----
{
  const C = city, cn = C.net, ex = C.extras, P = C.layout.promenades ?? [];
  // 1) 歩行者天国の中に 道路 (車線) がない
  let roadIn = 0;
  for (const p of P) for (let x = p.x0; x <= p.x1; x += 1) for (let z = p.z - p.w / 2; z <= p.z + p.w / 2; z += 1) { const h = cn.query(x, z, 0); if (h && h.edge < 0) roadIn++; }
  // 2) 塗りつぶし: 通りの真ん中から 車の中心が行ける所 (壁から 車の半幅 0.74 m 以上) を広げて、道路に届かない
  const minHW = Math.min(...CAR_SPECS.filter((s) => !s.trailer).map((s) => s.W / 2));
  const leaks: string[] = [];
  for (const p of P) {
    const g = 0.25, X0 = p.x0 - 8, Z0 = p.z - 14, nx = Math.ceil((p.x1 + 8 - X0) / g), nz = Math.ceil(28 / g);
    const blocked = new Uint8Array(nx * nz);
    const near = cn.walls.filter((w) => Math.max(w.ax, w.bx) > X0 - 2 && Math.min(w.ax, w.bx) < X0 + nx * g + 2 && Math.max(w.az, w.bz) > Z0 - 2 && Math.min(w.az, w.bz) < Z0 + nz * g + 2);
    const boxes = ex.boxes.filter((b) => b.x > X0 - 3 && b.x < X0 + nx * g + 3 && b.z > Z0 - 3 && b.z < Z0 + nz * g + 3);
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const x = X0 + (i + 0.5) * g, z = Z0 + (j + 0.5) * g;
      let b = false;
      for (const w of near) { if (segProject(x, z, w.ax, w.az, w.bx, w.bz).d < minHW) { b = true; break; } }
      if (!b) for (const q of boxes) { const dx = x - q.x, dz = z - q.z, a = Math.abs(dx * q.ux + dz * q.uz) - q.hl, c = Math.abs(-dx * q.uz + dz * q.ux) - q.hw; if (Math.hypot(Math.max(a, 0), Math.max(c, 0)) < minHW) { b = true; break; } }
      blocked[i + j * nx] = b ? 1 : 0;
    }
    const seen = new Uint8Array(nx * nz), st: number[] = [];
    const si = Math.floor(((p.x0 + p.x1) / 2 - X0) / g), sj = Math.floor((p.z - Z0) / g);
    // 植え込みの上なら 少しずらす
    let s0 = si + sj * nx; while (blocked[s0]) s0 += 4;
    st.push(s0); seen[s0] = 1;
    let reach = 0, edge = 0;
    while (st.length) {
      const k = st.pop()!, i = k % nx, j = (k - i) / nx;
      const x = X0 + (i + 0.5) * g, z = Z0 + (j + 0.5) * g, h = cn.query(x, z, 0);
      if (h && h.edge < 0) reach++;
      if (i === 0 || j === 0 || i === nx - 1 || j === nz - 1) { edge++; continue; }
      for (const d of [1, -1, nx, -nx]) { const q = k + d; if (!seen[q] && !blocked[q]) { seen[q] = 1; st.push(q); } }
    }
    if (reach || edge) leaks.push(`${p.x0.toFixed(0)}..${p.x1.toFixed(0)}: 道路 ${reach}・外 ${edge}`);
  }
  // 3) ボラードの すき間 (隣どうし) は 車の幅より狭い
  let maxGap = 0;
  const byLine = new Map<number, number[]>();
  for (const b of ex.bollards) { const k = Math.round(b.x * 10); if (!byLine.has(k)) byLine.set(k, []); byLine.get(k)!.push(b.z); }
  for (const zs of byLine.values()) { zs.sort((a, b) => a - b); for (let k = 1; k < zs.length; k++) maxGap = Math.max(maxGap, zs[k] - zs[k - 1] - 2 * BOLLARD.r); }
  // 4) 実際に 車で突っ込む: 両端から 通りの幅いっぱい (0.25 m おき)・3 つの角度で 15 m/s。ボラードの線を越えない
  let through = 0, tried = 0;
  for (const p of P) for (const [bx, dir] of [[p.x0 + 0.4, 1], [p.x1 - 0.4, -1]] as const) {
    for (let z = p.z - p.w / 2 - 1; z <= p.z + p.w / 2 + 1; z += 0.25) for (const ang of [-0.4, 0, 0.4]) {
      const car = new Car(), hd = Math.atan2(-dir, 0) + ang;   // 前向き = (-sin, -cos)
      car.reset(bx - dir * 6, z, hd); C.setLevel?.(null);
      tried++;
      for (let k = 0; k < 150; k++) {
        car.vx = -Math.sin(car.heading) * 15; car.vz = -Math.cos(car.heading) * 15;
        car.x += car.vx * 0.01; car.z += car.vz * 0.01; C.collide(car);
      }
      if ((car.x - bx) * dir > 0.3) through++;
    }
  }
  // ほかの車: 車線網 (traffic の道) は 歩行者天国を通らない
  let laneIn = 0;
  for (const r of cn.roads) for (let i = 0; i < r.n; i++) for (const p of P) if (r.x[i] > p.x0 + 0.5 && r.x[i] < p.x1 - 0.5 && Math.abs(r.z[i] - p.z) < p.w / 2 + 0.5) laneIn++;
  check(`歩行者天国 (C5): 「${P[0]?.name}」 ${P.length} 区間 (幅 ${P[0]?.w} m) に 車が入れない (道路・車線なし、ボラードのすき間 < 車の幅、塗りつぶしで 道路から届かない、突っ込んでも 越えない)`,
    P.length >= 3 && roadIn === 0 && laneIn === 0 && leaks.length === 0 && maxGap < 2 * minHW && through === 0 && P.some((p) => p.arcade),
    `道路 ${roadIn}・車線の点 ${laneIn}、ボラード ${ex.bollards.length} 本 すき間 最大 ${maxGap.toFixed(2)} m (いちばん細い車 ${(2 * minHW).toFixed(2)} m)、塗りつぶしの もれ ${leaks.length ? leaks.join(' / ') : 'なし'}、突っ込み ${tried} 回で 越えた ${through}、アーケード ${P.filter((p) => p.arcade).length} 区間、ベンチ ${ex.benches.length}・植え込み ${ex.planters.length}・ゲート ${ex.gates.length}`);
  // 5) モール: 200 × 120 m・4 階、屋上駐車場、看板・塔の看板
  const M = C.town.buildings.find((b) => b.mall)!, pad = C.sites.pads.find((q) => q.id === 'mall')!;
  const mw = M.x1 - M.x0, md = M.z1 - M.z0, roofY = M.y1 - 1.1;
  const ground = ex.cars.filter((c) => c.y < roofY - 5), roof = ex.cars.filter((c) => c.y >= roofY - 5);
  // 止まっている車: 平面の車は 敷地の中、建物・吹き抜け・斜路・道路にかからず、たがいに重ならない
  const corners = (c: { x: number; z: number; heading: number; kind: number }) => { const s = CAR_SPECS[c.kind], fx = -Math.sin(c.heading), fz = -Math.cos(c.heading); return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => [c.x + fx * a * s.L / 2 + fz * b * s.W / 2, c.z + fz * a * s.L / 2 - fx * b * s.W / 2]); };
  const rects = [[M.x0, M.z0, M.x1, M.z1], M.mall!.ramp, ...mallAtria(M)];
  let offPad = 0, onBld = 0, onRoad = 0, overlap = 0, onSky = 0;
  for (const c of ground) for (const [x, z] of corners(c)) {
    if (!padContains(pad, x, z)) offPad++;
    if (rects.some((r) => x > r[0] && x < r[2] && z > r[1] && z < r[3])) onBld++;
    const h = cn.query(x, z, 0); if (h && h.edge < 0) onRoad++;
  }
  const sk = M.mall!.skylight;
  for (const c of roof) for (const [x, z] of corners(c)) if (x < M.x0 || x > M.x1 || z < M.z0 || z > M.z1 || (x > sk[0] && x < sk[2] && z > sk[1] && z < sk[3])) onSky++;
  const all = ex.cars;
  for (let a = 0; a < all.length; a++) for (let b = a + 1; b < all.length; b++) {
    if (Math.abs(all[a].x - all[b].x) > 6 || Math.abs(all[a].z - all[b].z) > 6 || Math.abs(all[a].y - all[b].y) > 3) continue;
    // 分離軸 (2 つの箱の 4 軸)
    const A = corners(all[a]), B2 = corners(all[b]);
    const sep = [A, B2].some((R) => [0, 1].some((e) => { const ax = R[e + 1][0] - R[e][0], az = R[e + 1][1] - R[e][1]; const pa = A.map((p) => p[0] * ax + p[1] * az), pb = B2.map((p) => p[0] * ax + p[1] * az); return Math.max(...pa) <= Math.min(...pb) + 1e-6 || Math.max(...pb) <= Math.min(...pa) + 1e-6; }));
    if (!sep) overlap++;
  }
  // 出入口から 車で入れる (街路 → 駐車場)、生け垣は 越えられない
  const sz = cn.roads.find((r) => r.id === 'sz1080')!;
  const drive = (x: number, z0: number) => {
    const car = new Car(); car.reset(x, z0, Math.PI); C.setLevel?.(null);   // 南 (+z) 向き
    let hit = 0;
    for (let k = 0; k < 300; k++) { car.vx = 0; car.vz = 8; car.x += car.vx * 0.01; car.z += car.vz * 0.01; hit = Math.max(hit, C.collide(car)); }
    return { hit, z: car.z, pad: !!padAt(C.sites, car.x, car.z) };
  };
  const saved = C.traffic.agents.splice(0);   // 街路の車は どける
  const gIn = [456, 744].map((x) => drive(x, sz.z[0] + 4)), hedge = drive(600, sz.z[0] + 14.5);   // 生け垣の前 (歩道) から
  C.traffic.agents.push(...saved);
  check(`モール (C5): 「瑞都モール」 ${mw.toFixed(0)} × ${md.toFixed(0)} m・${M.floors} 階、平面 ${ground.length} 台・屋上 ${roof.length} 台 (敷地の中、建物・道路・天窓にかからず 重ならない)、街路から 2 か所で入れて 生け垣は 越えられない`,
    Math.abs(mw - 200) < 1 && Math.abs(md - 120) < 1 && M.floors === 4 && ground.length > 500 && roof.length > 100 && offPad === 0 && onBld === 0 && onRoad === 0 && onSky === 0 && overlap === 0 &&
    gIn.every((r) => r.hit === 0 && r.pad) && hedge.z > sz.z[0] + 15 && hedge.z < pad.bbox[1] + 1 && ex.signs.length >= 2 && ex.pylons.length >= 1,
    `敷地の外の角 ${offPad}・建物の上 ${onBld}・道路の上 ${onRoad}・屋上のはみ出し ${onSky}・重なり ${overlap}、出入口 ${gIn.map((r) => `壁 ${r.hit.toFixed(1)} → ${r.pad ? '駐車場' : '外'}`).join('・')}、生け垣で 止まる z ${hedge.z.toFixed(1)} (敷地の北の端 ${pad.bbox[1]})`);
  // 6) 重さ: モールの建物 + 止まっている車 (箱 36 三角形) + 小物
  const mb = new BBuf(); addBuilding(mb, M);
  const carTris = ex.cars.length * 36;
  check('モールの描画の重さ: 建物 + 止まっている車 (遠くは 箱) が 6 万三角形以内', mb.idx.length / 3 + carTris < 60000,
    `建物 ${(mb.idx.length / 3).toFixed(0)}、車 ${ex.cars.length} 台 × 36 = ${carTris} (近くの 16 台だけ 車の形)`);
}

// ---- C6: 瑞都の鉄道と駅 ----
{
  const C = city, cn = C.net, cr = cn.roads.find((r) => r.type === 'railway')!, tr = net.roads.find((r) => r.type === 'railway')!, n = cr.n, rs = C.railSide!;
  // 1) 東の端 (トンネルの中) が 潮見の線路の西の端と 高さ・向きが合う
  const dh = Math.abs(cr.h[n - 1] - tr.h[0]), dot = cr.tx[n - 2] * tr.tx[0] + cr.tz[n - 2] * tr.tz[0], ang = Math.acos(Math.min(1, dot)) * 180 / Math.PI;
  const constOk = Math.abs(SHIOMI_WEST_END.h - tr.h[0]) < 0.05 && Math.abs(SHIOMI_WEST_END.tx - tr.tx[0]) < 0.01 && Math.abs(SHIOMI_WEST_END.tz - tr.tz[0]) < 0.01;
  check('瑞都の線路 (C6): 東の端 (トンネルの中・地図の端) が 潮見の線路の西の端と 高さ・向きが そろう (山の中で 1 本につながる)',
    dh < 0.1 && ang < 1 && constOk && cr.struct[n - 1] === 1 && cr.x[n - 1] > 2480,
    `瑞都の東の端 (${cr.x[n - 1].toFixed(0)}, ${cr.z[n - 1].toFixed(0)}) 高さ ${cr.h[n - 1].toFixed(2)} m・潮見の西の端 ${tr.h[0].toFixed(2)} m (差 ${dh.toFixed(3)})、向きの差 ${ang.toFixed(3)}°、瑞都側は トンネルの中・潮見側は 坑口 (地図の端)`);
  // 2) 勾配・曲線・踏切なし (道路と 平面で交わらない: 高架かトンネル、上下の空き)
  let gmax = 0; for (let k = 1; k < n; k++) gmax = Math.max(gmax, Math.abs(cr.h[k] - cr.h[k - 1]) / (cr.s[k] - cr.s[k - 1]));
  const rmin = minRadius(Array.from({ length: n }, (_, k) => [cr.x[k], cr.z[k]] as P2)).R;
  let crossN = 0, clrMin = Infinity, clrAt = '', level = 0;
  const seen = new Set<string>();
  for (let k = 0; k < n; k += 1) cn.forEachNear(cr.x[k], cr.z[k], 60, (o, i, t, d) => {
    if (o === cr) return;
    const reach = deckHalf(cr.s[k] - rs.stationS) + 0.2;
    if (d > o.hw + o.sec.sidewalk + reach) return;
    // 線路の床の下 (床版 1.25 m + 梁 0.75 m) と 道路の面 (上を通る道路は 線路の架線 7.5 m の上)
    const yo = o.level(i, t), under = cr.h[k] - 2.0 - yo, over = yo - (cr.h[k] + 7.5);
    const clr = Math.max(under, over);
    if (!seen.has(o.id)) { seen.add(o.id); crossN++; }
    if (clr < clrMin) { clrMin = clr; clrAt = `${o.id} (${cr.x[k].toFixed(0)}, ${cr.z[k].toFixed(0)})`; }
    if (clr < 0) level++;
  });
  check('瑞都の線路 (C6): 勾配 2.5% 以内・曲線の半径 300 m 以上、道路と 平面で交わらない (踏切なし: 高架の下の空き 4.5 m 以上)',
    gmax <= 0.025 && rmin >= 300 && clrMin >= 4.5 && level === 0 && C.town.levels.length === 0,
    `長さ ${cr.s[n - 1].toFixed(0)} m、最急 ${(gmax * 100).toFixed(2)}%、最小半径 ${rmin.toFixed(0)} m、交わる道路 ${crossN} 本 (最小の空き ${clrMin.toFixed(2)} m ${clrAt})、踏切 ${C.town.levels.length}`);
  // 3) 駅: 島式 2 面 4 線。ホームの縁と 電車の すき間、柱が 道路にかからない、建物が 高架の床に ぶつからない
  const half = CAR.width / 2, S = rs.stationS, lanes = rs.lanes!;
  const gaps: number[] = [];
  for (const p of rs.platforms) for (const lane of [0, 1] as const) {
    const lat = Math.abs(lanes(p.dir, lane, S));
    const inner = Math.min(Math.abs(p.lat0), Math.abs(p.lat1)), outer = Math.max(Math.abs(p.lat0), Math.abs(p.lat1));
    gaps.push(lane ? lat - half - outer : inner - lat - half);
  }
  // どの s でも 外側の線は 線路の床の中
  let offDeck = 0;
  for (let d = -CSTATION.turnOut - 20; d <= CSTATION.turnOut + 20; d += 2) if (outerLat(d) + half > deckHalf(d) - 0.5) offDeck++;
  // 柱: 道路の車道・歩道に かからない (中央分離帯の中は よい)
  let pierOnRoad = 0, pierAt = '';
  for (const p of rs.piers ?? []) {
    const f = railFrame(cr, p.s), x = f.x - f.tz * p.lat, z = f.z + f.tx * p.lat, near = Math.abs(p.s - S) < CSTATION.turnOut + 20;
    const R = near ? Math.hypot(PIER.stationHl, PIER.stationHw) : Math.hypot(PIER.hl, PIER.hw);
    const best = new Map<object, { o: Road; d: number }>();
    cn.forEachNear(x, z, 60, (o, _k, _t, d) => { if (o !== cr && (!best.get(o) || d < best.get(o)!.d)) best.set(o, { o, d }); });
    for (const { o, d } of best.values()) {
      if (d > o.hw + o.sec.sidewalk + R) continue;
      if (o.sec.median > 0 && d < o.sec.median / 2 - R + 0.4) continue;
      pierOnRoad++; if (!pierAt) pierAt = ` (${x.toFixed(0)}, ${z.toFixed(0)} ${o.id})`;
    }
  }
  // 柱の間 (大きな交差点・環状線・跨道橋の上は 長い)
  const ps = (rs.piers ?? []).map((p) => p.s);
  let span = 0; for (let k = 1; k < ps.length; k++) span = Math.max(span, ps[k] - ps[k - 1]);
  // 建物が 線路の床 (半幅 + 1 m) に かからない (駅ビルは 連絡通路で つながる)
  const railPts: P2[] = Array.from({ length: n }, (_, k) => [cr.x[k], cr.z[k]]);
  let hitB = 0, hitAt = '', bldg = 0;
  for (const b of C.town.buildings) {
    const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
    for (let u = 0; u <= 1.001; u += 0.125) for (let v = 0; v <= 1.001; v += 0.125) {
      const x = b.x0 + (b.x1 - b.x0) * u, z = b.z0 + (b.z1 - b.z0) * v;
      if (Math.abs(z - cr.z[0]) > 600 && Math.abs(z - 360) > 200) continue;
      let bk = 0, bd = Infinity; for (let k = 0; k < n; k += 2) { const dd = (railPts[k][0] - x) ** 2 + (railPts[k][1] - z) ** 2; if (dd < bd) { bd = dd; bk = k; } }
      if (Math.sqrt(bd) > deckHalf(cr.s[bk] - S) + 1 + 1.5 || cr.struct[bk] === 1) continue;
      hitB++; if (!hitAt) hitAt = ` (${x.toFixed(0)}, ${z.toFixed(0)})`;
    }
    if (b.floors === CSTATION.bldg.floors && Math.abs(cx - rs.stationX) < 1) bldg++;
  }
  // 街灯・電柱・信号が 線路の床の下に 入らない (高さ 12 m まで)
  let propHit = 0, propAt = '';
  for (const p of [...C.town.lamps, ...C.town.poles, ...C.town.signals]) {
    let bk = 0, bd = Infinity; for (let k = 0; k < n; k += 2) { const dd = (railPts[k][0] - p.x) ** 2 + (railPts[k][1] - p.z) ** 2; if (dd < bd) { bd = dd; bk = k; } }
    if (Math.sqrt(bd) < deckHalf(cr.s[bk] - S) + 1.5 && p.y + 12 > cr.h[bk] - 2.0) { propHit++; if (!propAt) propAt = ` (${p.x.toFixed(0)}, ${p.z.toFixed(0)})`; }
  }
  check(`瑞都駅 (C6): 高架の 島式 2 面 4 線 (ホーム ${CSTATION.platLen} m)。電車と ホームの縁の すき間 0.3〜0.7 m、外側の線は 床の中、柱 ${rs.piers?.length ?? 0} 本は 中央分離帯 (車道・歩道に かからない)、建物・街灯・信号は 床に ぶつからない、駅ビル`,
    rs.platforms.length === 2 && gaps.every((g) => g >= 0.3 && g <= 0.7) && offDeck === 0 && pierOnRoad === 0 && (rs.piers?.length ?? 0) >= 60 && span < 130 && hitB === 0 && propHit === 0 && bldg === 1 && !!rs.city,
    `すき間 ${gaps.map((g) => g.toFixed(2)).join('・')} m、床の外の線 ${offDeck}、車道・歩道の上の柱 ${pierOnRoad}${pierAt}、柱の間 最大 ${span.toFixed(0)} m、床に かかる建物の点 ${hitB}${hitAt}・街灯など ${propHit}${propAt}、駅ビル ${bldg}`);
  // 4) 架線柱: トンネルの中に 立てない、駅は 門形 (外側の線の外)
  const inTun = rs.poles.filter((s) => cr.struct[railFrame(cr, s).i] === 1).length;
  const portal = rs.poles.filter((s) => outerLat(s - S) > SCALE.rail.trackSpacing / 2 + 0.7).length;
  check('瑞都の架線柱 (C6): 40 m おき、トンネルの中には なし、駅のまわりは 4 線を またぐ門形',
    inTun === 0 && portal >= 6 && rs.poles.length > 60, `柱 ${rs.poles.length} 本 (門形 ${portal})、トンネルの中 ${inTun}`);
  // 5) 運行 1 時間: 各駅停車 (外側の線) は 駅の中心に止まり 20 秒、快速 (本線) は 通過。同じ線の 前の電車に 近づきすぎない
  const ts = new TrainSystem(cr.s[n - 1], S, { lanes });
  const stopErr: number[] = [], dwellT: Record<number, number> = {}, dwells: number[] = [];
  const kinds = { local: new Set<number>(), rapid: new Set<number>() }, passed = new Set<number>();
  let rapidStop = 0, minGap = Infinity, platHit = 0;
  for (let k = 0; k < 3600 * 10; k++) {
    const prev = new Map(ts.trains.map((t) => [t.id, t.phase]));
    ts.update(0.1);
    for (const t of ts.trains) {
      (t.lane ? kinds.local : kinds.rapid).add(t.id);
      const was = prev.get(t.id);
      if (t.phase === 'dwell' && was !== 'dwell') { if (!t.lane) rapidStop++; stopErr.push(Math.abs(t.head - (S + t.dir * TRAIN_LEN / 2))); dwellT[t.id] = ts.clock; }
      if (t.phase === 'depart' && was === 'dwell') dwells.push(ts.clock - dwellT[t.id]);
      if (!t.lane && (t.head - S) * t.dir > TRAIN_LEN + 60) passed.add(t.id);
      // ホームの横を通る時: 車体が ホームに かからない
      for (const sv of [t.head, t.head - t.dir * TRAIN_LEN / 2, t.head - t.dir * TRAIN_LEN]) {
        if (Math.abs(sv - S) > CSTATION.platLen / 2) continue;
        const lat = trainLatAt(t, sv);
        for (const p of rs.platforms) { const lo = Math.min(p.lat0, p.lat1), hi = Math.max(p.lat0, p.lat1); if (lat + half > lo && lat - half < hi) platHit++; }
      }
    }
    // 同じ向きの 2 本: 横位置が重なる所で 先の電車の最後尾との間
    for (const a of ts.trains) for (const b of ts.trains) {
      if (a === b || a.dir !== b.dir || (b.head - a.head) * a.dir <= 0) continue;
      const tail = b.head - b.dir * TRAIN_LEN, gap = (tail - a.head) * a.dir;
      if (Math.abs(trainLatAt(a, a.head) - trainLatAt(b, tail)) < CAR.width) minGap = Math.min(minGap, gap);
    }
  }
  const errMax = Math.max(0, ...stopErr), dwellOk = dwells.length > 0 && dwells.every((d) => Math.abs(d - DWELL) < 0.3);
  check('瑞都の運行 (C6): 1 時間で 各駅停車は 外側の線で 駅の中心に止まり (±0.5 m) 20 秒、快速は 本線を 通過、ホームに かからない、同じ線の前の電車と 100 m 以上',
    kinds.local.size >= 20 && kinds.rapid.size >= 20 && errMax < 0.5 && dwellOk && rapidStop === 0 && passed.size >= 20 && platHit === 0 && minGap > 100,
    `各駅停車 ${kinds.local.size} 本・快速 ${kinds.rapid.size} 本 (通過 ${passed.size})、止まる位置の誤差 最大 ${errMax.toFixed(2)} m、停車 ${dwells.length} 回 (${dwells.length ? Math.min(...dwells).toFixed(1) + '〜' + Math.max(...dwells).toFixed(1) : '-'} s)、快速の停車 ${rapidStop}、ホームに かかる ${platHit}、最小の間隔 ${minGap.toFixed(0)} m`);
}

// ---- C1: マップ移動の出入口 (潮見 ⇄ 瑞都) ----
{
  const maps: Record<string, Stage & { gates: readonly Gate[] }> = { town: st, city };
  const lines: string[] = [], bad: string[] = [];
  for (const [mk, S] of Object.entries(maps)) for (const g of S.gates) {
    // 行き先に 対になる出入口がある (戻ると ここへ来る)
    const back = maps[g.to.map]?.gates.find((q) => q.id === g.to.gate);
    if (!back || back.to.map !== mk || back.to.gate !== g.id) bad.push(`${mk}:${g.id} の行き先 ${g.to.map}:${g.to.gate} が対になっていない`);
    const car = new Car(), gi = newGround2();
    // 1) 近づく: 出入口の 80 m 手前の 左の車線から 30 m/s。移動ゾーンに入ってから 暗くなりきる 1.0 s は 300 km/h でも 壁に当たらない
    // 左の車線: 道路の中心から 到着の車線 (反対向き) と 同じだけ離れた 左側
    const lat = Math.abs(S.net.query(g.arrive.x, g.arrive.z, 1)?.off ?? 0), sx = g.x - g.dx * 80 + g.dz * lat, sz = g.z - g.dz * 80 - g.dx * lat;
    car.reset(sx, sz, Math.atan2(-g.dx, -g.dz)); S.setLevel?.(g.arrive.y);
    let tIn = -1, hitApproach = 0, hitFade = 0, off = 0;
    for (let k = 0; k < 600 && tIn < 0; k++) {
      car.vx = g.dx * 30; car.vz = g.dz * 30; car.x += car.vx * 0.01; car.z += car.vz * 0.01;
      hitApproach = Math.max(hitApproach, S.collide(car));
      if (!S.ground(car.x, car.z, gi).onRoad) off++; else S.setLevel?.(gi.y);     // ゲームと同じく 高さを 車に合わせる (坂のトンネル)
      if (inGate(g, car.x, car.z, car.vx, car.vz)) tIn = k * 0.01;
    }
    for (let k = 0; k < 100; k++) { car.vx = g.dx * 83; car.vz = g.dz * 83; car.x += car.vx * 0.01; car.z += car.vz * 0.01; hitFade = Math.max(hitFade, S.collide(car)); }
    // 2) 着く: 到着の姿勢から 30 m/s で 3 秒。どの出入口にも入らず、壁に当たらず、舗装の上
    const a = g.arrive, c2 = new Car();
    c2.reset(a.x, a.z, a.heading); S.setLevel?.(a.y);
    const fx = -Math.sin(a.heading), fz = -Math.cos(a.heading);
    let reenter = 0, hitArr = 0, offA = 0;
    for (let k = 0; k < 300; k++) {
      c2.vx = fx * 30; c2.vz = fz * 30; c2.x += c2.vx * 0.01; c2.z += c2.vz * 0.01;
      hitArr = Math.max(hitArr, S.collide(c2));
      if (!S.ground(c2.x, c2.z, gi).onRoad) offA++; else S.setLevel?.(gi.y);
      for (const q of S.gates) if (inGate(q, c2.x, c2.z, c2.vx, c2.vz)) reenter++;
    }
    const dirOk = fx * g.dx + fz * g.dz < -0.95;
    if (tIn < 0) bad.push(`${mk}:${g.id} 移動ゾーンに入らない`);
    if (hitApproach > 0 || hitFade > 0 || off > 0) bad.push(`${mk}:${g.id} 近づく途中で 壁 ${hitApproach.toFixed(1)}/${hitFade.toFixed(1)}・舗装の外 ${off}`);
    if (reenter || hitArr > 0 || offA || !dirOk) bad.push(`${mk}:${g.id} 到着: 再び入る ${reenter}・壁 ${hitArr.toFixed(1)}・舗装の外 ${offA}・向き ${dirOk ? 'OK' : '逆'}`);
    lines.push(`${mk}:${g.id} (${g.name}) → ${g.to.map}:${g.to.gate} 入るまで ${tIn.toFixed(2)}s`);
  }
  // 出入口は すべて トンネルの中 (潮見 3・瑞都 3)
  const tunnels: string[] = [];
  for (const [mk, S] of Object.entries(maps)) for (const g of S.gates) {
    const q = S.net.query(g.x, g.z, 1), r = q?.road;
    const ok = !!q && !!r && r.struct[Math.round(q.s / (r.length / (r.n - 1)))] === 1;
    if (!ok) bad.push(`${mk}:${g.id} が トンネルの中にない`); else tunnels.push(`${mk}:${g.id}`);
  }
  const inTunnel = tunnels.length >= 6 && st.gates.length === 3 && city.gates.length === 3;
  check('マップ移動 (C1): 出入口が対になり、近づくと移動ゾーンに入り (暗転の 1 秒は 300 km/h でも壁に当たらない)、着いた所から外へ走り出せる',
    bad.length === 0 && lines.length >= 6 && inTunnel, `${lines.join(' / ')}、トンネルの中 ${tunnels.length} / 6${bad.length ? '、' + bad.join(' / ') : ''}`);
}

// ---- 地形が 車道・歩道の上に出ない (描画される 4 m の三角形で。潮見・瑞都の全道路) ----
{
  const triH = (hf: Ground['hf'], x: number, z: number) => {
    const fx0 = (x - hf.x0) / hf.step, fz0 = (z - hf.z0) / hf.step;
    const i = Math.max(0, Math.min(hf.nx - 2, Math.floor(fx0))), j = Math.max(0, Math.min(hf.nz - 2, Math.floor(fz0)));
    const fx = fx0 - i, fz = fz0 - j, H = (a: number, b: number) => hf.h[(j + b) * hf.nx + i + a];
    return fx + fz <= 1 ? H(0, 0) + (H(1, 0) - H(0, 0)) * fx + (H(0, 1) - H(0, 0)) * fz : H(1, 1) + (H(0, 1) - H(1, 1)) * (1 - fx) + (H(1, 0) - H(1, 1)) * (1 - fz);
  };
  const lines: string[] = []; let ok = true;
  for (const [mk, S] of [['潮見', st], ['瑞都', city]] as const) {
    const hfm = S.terrain.hf; let worst = 0, at = '', n = 0, over = 0;
    for (const r of S.net.roads) {
      if (r.type === 'railway') continue;
      const side = Math.max(r.sec.sidewalk, 0);
      for (let s = 0; s < r.n - 1; s++) {
        let nearT = false; for (let k = Math.max(0, s - 3); k <= Math.min(r.n - 1, s + 4); k++) if (r.struct[k] === 1) nearT = true;
        if (nearT || (r.struct[s] && r.struct[s + 1])) continue;
        for (const t of [0, 0.5]) {
          const cx = r.x[s] + (r.x[s + 1] - r.x[s]) * t, cz = r.z[s] + (r.z[s + 1] - r.z[s]) * t;
          for (let o = -(r.hw + side); o <= r.hw + side + 1e-6; o += 1) {
            const px = cx - r.tz[s] * o, pz = cz + r.tx[s] * o;
            const ci = Math.floor((px - hfm.x0) / hfm.step), cj = Math.floor((pz - hfm.z0) / hfm.step);
            if (S.terrain.cellHole[cj * hfm.nx + ci]) continue;             // 擁壁の線で 抜いた格子 (描かない)
            const d = triH(hfm, px, pz) - r.surfaceH(s, t, o); n++;
            if (d > 0.1) over++;
            if (d > worst) { worst = d; at = `${r.id} (${(cx - r.tz[s] * o).toFixed(0)}, ${(cz + r.tx[s] * o).toFixed(0)}) 横 ${o.toFixed(1)} m`; }
          }
        }
      }
    }
    if (worst > 0.5) ok = false;
    lines.push(`${mk}: ${n} 点のうち 0.1 m 以上 上に出る ${over} 点、最大 ${worst.toFixed(2)} m ${at}`);
  }
  check('地形が 車道・歩道の上に出ない (描画の三角形で 0.5 m 以内。橋の下を通る道路・ランプの高架の下の街路も)', ok, lines.join(' / '));
}

// ---- 建物の下が 空かない (外壁・基壇が 敷地の いちばん低い地面まで。描画の三角形で 外周 0.5 m おき) ----
{
  const lines: string[] = []; let ok = true;
  for (const [mk, S] of [['潮見', st], ['瑞都', city]] as const) {
    const hfm = S.terrain.hf, B = S.town.buildings; let worst = -9, at = '', plinth = 0, pmax = 0, floorBad = 0;
    let onTerr = 0;
    for (const b of B) {
      if (b.terrace) { onTerr++; continue; }          // 段の上 (足もとは 下の「敷地の造成 (D4)」で見る)
      let lo = Infinity, hi = -Infinity;
      const see = (x: number, z: number) => { const g = hfm.meshSample(x, z); lo = Math.min(lo, g); hi = Math.max(hi, g); };
      for (let x = b.x0; x <= b.x1 + 1e-6; x += 0.5) { see(x, b.z0); see(x, b.z1); }
      for (let z = b.z0; z <= b.z1 + 1e-6; z += 0.5) { see(b.x0, z); see(b.x1, z); }
      const bottom = b.tower ? Math.min(b.y0, towerParts(b.tower, b)[0].y0) : b.y0, gap = bottom - lo;
      if (gap > worst) { worst = gap; at = `(${((b.x0 + b.x1) / 2).toFixed(0)}, ${((b.z0 + b.z1) / 2).toFixed(0)})${b.tower ? ' 超高層' : ''}`; }
      const fl = b.floor ?? b.y0 + 0.3;
      if (fl - lo > 1.3) { plinth++; pmax = Math.max(pmax, fl - lo); }
      if (fl < lo - 0.05 || fl > hi + 0.5 || (b.tower && Math.abs((b.tower.ground ?? fl) - fl) > 0.01)) floorBad++;     // 1 階の床は 敷地の地面の高さの範囲 (段の上の 0.5 m まで)
    }
    if (worst > 0.05 || floorBad > 0) ok = false;
    lines.push(`${mk}: ${B.length} 棟 (段の上 ${onTerr})、底の 地面からの すき間 最大 ${worst.toFixed(2)} m ${at}、基壇の見える建物 ${plinth} (最高 ${pmax.toFixed(1)} m)、床が 地面の範囲の外 ${floorBad}`);
  }
  check('建物の下が 空かない (超高層・モール・駅ビルも 外壁か基壇が 敷地の いちばん低い地面まで。描画の三角形で)', ok, lines.join(' / '));
}

// ---- 擁壁 (B): 瑞都の街なかの 掘割・盛土は 垂直の壁で受け、法面が 街区に入らない。車は 壁を越えない ----
{
  const C = city, T = C.terrain, hfm = T.hf, Wl = T.walls;
  const holeAt = (x: number, z: number) => T.cellHole[Math.floor((z - hfm.z0) / hfm.step) * hfm.nx + Math.floor((x - hfm.x0) / hfm.step)] === 1;
  let maxH = 0, outBad = 0, inBad = 0, nOut = 0, nIn = 0, outAt = '', inAt = '';
  const av = Wl.filter((w) => w.road.id === 'avenue');
  for (const w of Wl) {
    const r = w.road;
    w.pts.forEach((p, k) => {
      const i = w.i0 + k, nx = (p.x - r.x[i]) / w.W, nz = (p.z - r.z[i]) / w.W;
      maxH = Math.max(maxH, p.top - Math.min(p.yIn, p.yOut));
      // 壁の外 (帯の先): 街の高さのまま (法面なし)。橋・道路が上を渡る所は除く
      if (!p.over) for (const o of [RET.band + 1, RET.band + 4]) {
        const qx = p.x + nx * o, qz = p.z + nz * o;
        if (holeAt(qx, qz) || C.net.query(qx, qz, 0)) continue;
        nOut++; const d = Math.abs(hfm.meshSample(qx, qz) - p.yOut);
        if (d > 0.6) { outBad++; if (!outAt) outAt = ` 例 ${r.id} (${qx.toFixed(0)}, ${qz.toFixed(0)}) ${d.toFixed(1)} m`; }
      }
      // 壁の内 (歩道の下 〜 壁): 路面の高さ (壁の際の格子は 抜いてあるので 歩道の下で見る)
      const qx = p.x - nx * (w.W - r.hw - 0.3), qz = p.z - nz * (w.W - r.hw - 0.3);
      if (!holeAt(qx, qz)) { nIn++; const d = Math.abs(hfm.meshSample(qx, qz) - p.yIn); if (d > 0.4) { inBad++; if (!inAt) inAt = ` 例 ${r.id} (${qx.toFixed(0)}, ${qz.toFixed(0)}) ${d.toFixed(1)} m`; } }
    });
  }
  // 壁の近くの建物: 敷地の中 (抜いた格子を除く) が 切土・盛土の前の地形 (街の高さ) から 0.6 m 以内 (法面が入らない)
  let near = 0, slopeLot = 0, lotAt = '';
  for (const b of C.town.buildings) {
    const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
    if (!Wl.some((w) => w.pts.some((p) => Math.hypot(p.x - cx, p.z - cz) < 80))) continue;
    near++; let dev = 0;
    for (let x = b.x0; x <= b.x1 + 1e-6; x += 1) for (let z = b.z0; z <= b.z1 + 1e-6; z += 1) { if (holeAt(x, z)) continue; dev = Math.max(dev, Math.abs(hfm.meshSample(x, z) - T.shaped.sample(x, z))); }
    if (dev > 0.6) { slopeLot++; if (!lotAt) lotAt = ` 例 (${cx.toFixed(0)}, ${cz.toFixed(0)}) ${dev.toFixed(1)} m`; }
  }
  // 車が 壁を越えない: 掘割の中から 壁へ / 街から 掘割へ (横 8 m/s)。北大通りの橋の上は 当たらない
  let tries = 0, crossed = 0, crossAt = '';
  const car = new Car();
  for (const w of av) for (let k = 4; k < w.pts.length - 4; k += 6) {
    const p = w.pts[k], r = w.road, i = w.i0 + k, nx = (p.x - r.x[i]) / w.W, nz = (p.z - r.z[i]) / w.W;
    if (p.over || p.top - p.yIn < 2) continue;
    for (const [o0, dir, y] of [[w.W - 2.5, 1, p.yIn], [w.W + 3, -1, p.yOut]] as const) {
      tries++;
      car.reset(r.x[i] + nx * o0, r.z[i] + nz * o0, Math.atan2(-r.tx[i], -r.tz[i]));
      C.setLevel(y);
      for (let n = 0; n < 150; n++) {
        car.vx = nx * 8 * dir + r.tx[i] * 5; car.vz = nz * 8 * dir + r.tz[i] * 5;
        car.x += car.vx * 0.01; car.z += car.vz * 0.01; C.collide(car);
      }
      const off = (car.x - r.x[i]) * nx + (car.z - r.z[i]) * nz;
      if (dir > 0 ? off > w.W + 0.3 : off < w.W - 0.3) { crossed++; if (!crossAt) crossAt = ` 例 (${p.x.toFixed(0)}, ${p.z.toFixed(0)}) ${dir > 0 ? '中から' : '外から'}`; }
    }
  }
  let bridgeHit = 0;
  { const r = C.net.roads.find((q) => q.id === 'sz-360')!, lane = r.sec.median / 2 + r.sec.laneWidth * 1.5;
    for (let x = -45; x <= 45; x += 0.5) { car.reset(x, -360 + lane, 0); C.setLevel(r.h[r.x.findIndex((q) => q >= x)]); if (C.collide(car) > 0) bridgeHit++; } }
  C.setLevel(null);
  check('擁壁 (B): 瑞都の 中央通りの アンダーパスは 両側が 垂直の擁壁 (北大通りの橋の下は 床版まで)。壁の外は 街の高さ・内は 路面の高さで 法面がなく、近くの敷地に 法面が入らない (壁の端の先の 0.4 m 未満の小さな法面だけ。0.6 m 以内)。車は 壁を越えず、橋の上の車は 当たらない',
    av.length === 2 && maxH > 6 && outBad === 0 && inBad === 0 && slopeLot === 0 && crossed === 0 && tries >= 8 && bridgeHit === 0,
    `壁 ${Wl.length} 本 (中央通り ${av.length})・最高 ${maxH.toFixed(1)} m、外が 街の高さでない ${outBad}/${nOut}${outAt}、内が 路面でない ${inBad}/${nIn}${inAt}、近くの建物 ${near} 棟のうち 敷地が 街の高さから 0.6 m 以上 ずれる ${slopeLot}${lotAt}、越えた車 ${crossed}/${tries}${crossAt}、橋の上で当たる ${bridgeHit}`);
}

// ---- 敷地の造成 (D4): 坂の敷地は 平らな段。段の上に 地面が出ない、低い側は 石積みが 地面まで、段どうし・路地・道路に かからない、車は 段に上がれない ----
{
  const lines: string[] = []; let ok = true;
  for (const [mk, S] of [['潮見', st], ['瑞都', city]] as const) {
    const hfm = S.terrain.hf, B = S.town.buildings, T = B.filter((b) => b.terrace);
    let poke = 0, uncovered = 0, nEdge = 0, overlap = 0, onRoad = 0, steep = 0, floorBad = 0, hmax = 0, hsum = 0, segs = 0, at = '';
    const lotsUse = S.layout.lots.filter((l) => l.use);
    for (const b of T) {
      const t = b.terrace!;
      segs += t.walls.length;
      const r = rectRange(hfm, t.x0, t.z0, t.x1, t.z1);
      if (r.hi > t.y - 0.02) { poke++; if (!at) at = ` 例 (${t.x0.toFixed(0)}, ${t.z0.toFixed(0)})`; }
      hmax = Math.max(hmax, t.y - r.lo); hsum += t.y - r.lo;
      if (Math.abs((b.floor ?? 0) - t.y) > 0.01 || b.y0 > t.y - 0.25 || b.x0 < t.x0 - 1e-6 || b.x1 > t.x1 + 1e-6 || b.z0 < t.z0 - 1e-6 || b.z1 > t.z1 + 1e-6) floorBad++;
      // 外周 0.5 m おき: 地面が 段より 0.15 m 以上低い所は 石積みが 地面の下まで ある
      const C4 = [[t.x0, t.z0], [t.x0, t.z1], [t.x1, t.z1], [t.x1, t.z0]];
      for (let k = 0; k < 4; k++) {
        const [ax, az] = C4[k], [bx, bz] = C4[(k + 1) % 4], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5));
        for (let u = 0; u <= n; u++) {
          const x = ax + (bx - ax) * u / n, z = az + (bz - az) * u / n, g = hfm.meshSample(x, z);
          if (g > t.y - 0.15) continue;
          nEdge++;
          const cov = t.walls.some((w) => {
            const L2 = (w.bx - w.ax) ** 2 + (w.bz - w.az) ** 2, tt = ((x - w.ax) * (w.bx - w.ax) + (z - w.az) * (w.bz - w.az)) / L2;
            const off = Math.abs((x - w.ax) * (w.bz - w.az) - (z - w.az) * (w.bx - w.ax)) / Math.sqrt(L2);
            return tt >= -1e-3 && tt <= 1 + 1e-3 && off < 1e-3 && w.ya + (w.yb - w.ya) * tt <= g + 1e-3;
          });
          if (!cov) { uncovered++; if (!at) at = ` 例 (${x.toFixed(1)}, ${z.toFixed(1)})`; }
        }
      }
      if (!clearOfRoads(S.net, t.x0, t.z0, t.x1, t.z1, 0.5)) onRoad++;
      for (const l of lotsUse) if (l.x < t.x1 && l.x + l.w > t.x0 && l.z < t.z1 && l.z + l.d > t.z0) overlap++;
    }
    // 段どうし (と ほかの建物) が 重ならない
    const boxes = B.map((b) => b.terrace ?? b);
    const order = boxes.map((_, i) => i).sort((i, j) => boxes[i].x0 - boxes[j].x0);
    for (let a = 0; a < order.length; a++) { const p = boxes[order[a]]; for (let c = a + 1; c < order.length && boxes[order[c]].x0 < p.x1; c++) { const q = boxes[order[c]]; if (q.z0 < p.z1 - 1e-6 && q.z1 > p.z0 + 1e-6 && q.x0 < p.x1 - 1e-6) overlap++; } }
    // 段のない建物 (超高層・モールを除く): 敷地の中の 地面の差 0.3 m 以下
    for (const b of B) { if (b.terrace || b.tower || b.mall) continue; const r = rectRange(hfm, b.x0, b.z0, b.x1, b.z1); if (r.hi - r.lo > 0.3 + 1e-6 && S.layout.lots.some((l) => !l.use && Math.abs(l.x - b.x0) < 1e-6 && Math.abs(l.z - b.z0) < 1e-6)) steep++; }
    // 車は 段に上がれない: 段の 4 辺の中央へ 外から 8 m/s で
    let tries = 0, inside = 0;
    const car = new Car();
    for (const b of T.filter((_, i) => i % Math.max(1, Math.floor(T.length / 40)) === 0)) {
      const t = b.terrace!, cx = (t.x0 + t.x1) / 2, cz = (t.z0 + t.z1) / 2;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const sx = dx ? (dx > 0 ? t.x0 - 3 : t.x1 + 3) : cx, sz = dz ? (dz > 0 ? t.z0 - 3 : t.z1 + 3) : cz;
        tries++; car.reset(sx, sz, Math.atan2(-dx, -dz)); S.setLevel(null);
        for (let n = 0; n < 150; n++) { car.vx = dx * 8; car.vz = dz * 8; car.x += car.vx * 0.01; car.z += car.vz * 0.01; S.collide(car); }
        if (car.x > t.x0 + 0.3 && car.x < t.x1 - 0.3 && car.z > t.z0 + 0.3 && car.z < t.z1 - 0.3) inside++;
      }
    }
    const good = poke === 0 && uncovered === 0 && overlap === 0 && onRoad === 0 && steep === 0 && floorBad === 0 && inside === 0;
    if (!good) ok = false;
    lines.push(`${mk}: 段 ${T.length} (壁 ${segs} 枚・低い側の高さ 平均 ${(hsum / Math.max(1, T.length)).toFixed(2)} m・最高 ${hmax.toFixed(1)} m)、段の上に出る地面 ${poke}、石積みが 地面まで届かない ${uncovered}/${nEdge}、重なり ${overlap}、道路にかかる ${onRoad}、床・外壁が 段と合わない ${floorBad}、段のない建物で 地面の差 0.3 m 超 ${steep}、段に上がった車 ${inside}/${tries}${at}`);
  }
  check('敷地の造成 (D4): 地面の差が 0.3 m を超える敷地は 平らな段 (いちばん高い地面に 盛る)。段の上に 地面が出ず、低い側は 石積みが 地面の下まで、段は 重ならず 路地・駐車場・道路に かからない、1 階の床は 段の上面、車は 段に上がれない', ok, lines.join(' / '));
}

// ---- 地面の分類 (E1): 置くものは site-map の決まり (PLACE) で 立てる所を決める。川の中の柵・地図の端の横断歩道のような「置いただけ」の物がない ----
{
  const lines: string[] = []; let ok = true;
  for (const [mk, S] of [['潮見', st], ['瑞都', city]] as const) {
    const site = S.site, hfm = S.terrain.hf;
    // 線路の柵の柱: 川・土手・道路・敷地などの上にない
    let fence = 0, fenceBad = 0, fenceAt = '';
    const rs = S.railSide;
    if (rs) for (const r of rs.fence) for (const s0 of r.s) {
      const f = railFrame(rs.rail, s0), x = f.x - f.tz * r.side * 8, z = f.z + f.tx * r.side * 8;
      fence++;
      const bad = site.bad('railFence', x, z, { own: rs.rail, y: hfm.sample(x, z) });
      if (bad) { fenceBad++; if (!fenceAt) fenceAt = ` (${x.toFixed(0)}, ${z.toFixed(0)} ${siteNames(bad)})`; }
    }
    // 横断歩道・停止線: 塗りの中心が 車道の上 (モールの区画線は 平らな場所の上)
    let paint = 0, paintOff = 0, paintAt = '';
    for (const q of S.town.paint) {
      const cx = q.reduce((a, p) => a + p[0], 0) / q.length, cz = q.reduce((a, p) => a + p[2], 0) / q.length;
      paint++;
      const cy = q.reduce((a, p) => a + p[1], 0) / q.length;
      if (!(site.at(cx, cz, { y: cy }) & (Site.Road | Site.Pad))) { paintOff++; if (!paintAt) paintAt = ` (${cx.toFixed(0)}, ${cz.toFixed(0)})`; }
    }
    // 信号: その向きから 交差点へ来る道路がある (腕の先の線から 後ろ 25〜100 m、横へ 6 m までの どこかに 同じ向きの車道。T 字路の 向こう側の柱は 腕の下が 歩道でもよい)
    let sig = 0, noArm = 0, sigAt = '';
    for (const g of S.town.signals) {
      sig++;
      const there = [0, 3, 6].some((o) => { const ax = g.x + g.dz * (g.arm - 0.3 + o), az = g.z - g.dx * (g.arm - 0.3 + o); return [25, 40, 55, 70, 85, 100].some((k) => site.armThere(ax + g.dx * k, az + g.dz * k, g.dx, g.dz, g.y)); });
      if (!there) { noArm++; if (!sigAt) sigAt = ` (${g.x.toFixed(0)}, ${g.z.toFixed(0)})`; }
    }
    // 木: 決まりの地面だけ (林の中の 川べりの緩い決まりでも 見る)
    let trees = 0, treeBad = 0, k = 0;
    S.forest.forEachTree((d, o) => { if (k++ % 4) return; trees++; if (!site.ok('treeGrove', d[o], d[o + 2])) treeBad++; });
    // 農家の部品・ボラード (列を抜かない物): 決まりの地面
    const F = S.farm, farmPts = [...F.steads.flatMap((x) => x.parts), ...F.greenhouses, ...F.scarecrows, ...F.pumps];
    const farmBad = farmPts.filter((p) => !site.ok('farm', p.x, p.z)).length;
    const bol = S.extras.bollards ?? [], bolBad = bol.filter((b) => !site.ok('bollard', b.x, b.z)).length;
    const bad = fenceBad + paintOff + noArm + treeBad + farmBad + bolBad;
    if (bad) ok = false;
    lines.push(`${mk}: 柵の柱 ${fence} (決まりの外 ${fenceBad}${fenceAt})、塗り ${paint} (車道の外 ${paintOff}${paintAt})、信号 ${sig} (来る道路がない ${noArm}${sigAt})、木 ${trees} (1/4) 決まりの外 ${treeBad}、農家の部品 ${farmPts.length} 外 ${farmBad}、ボラード ${bol.length} 外 ${bolBad}、問い合わせ ${site.queries} 回`);
  }
  check('地面の分類 (E1): 柵・信号・横断歩道・木・農家・ボラードは 地面の分類 (site-map) の決まりの所だけ。川の中の柵・道路のない腕の信号や横断歩道がない', ok, lines.join(' / '));
}

// ---- 置物の台帳 (E2): 置物の種類ごとに「置いてよい地面」を宣言する。全部の置物の位置を 地面の分類 (E1) で引いて 宣言と合わなければ失敗。
//      台帳にない置物 (位置を持つ配列) は それだけで失敗 = 黙って部品を足せない ----
{
  const BESIDE = Site.Road | Site.Sidewalk | Site.Shoulder;
  type Ent = { kind: keyof typeof PLACE; y?: (o: any) => number | undefined; ignore?: number } | { exempt: string };
  // 宣言: 'owner.key' → 置いてよい地面の決まり (PLACE) か、検査しない理由 (exempt)
  const REG: Record<string, Ent> = {
    // 街灯は PA・駐車場の平らな場所と モールの屋上にも立つ (その置き方が 別にある)、高速の標識は PA の縁にも、トンネルの名前板は 坑門にも立つ
    // 道ばたの物は 自分の道路 (どの道路か 持っていない) の車道・歩道・路肩には かかってよい。ほかの地面 (川・線路・建物…) は 決まりどおり
    'town.lamps': { kind: 'lamp', y: (o) => o.base, ignore: BESIDE | Site.Pad | Site.Building }, 'town.poles': { kind: 'pole', y: (o) => o.base, ignore: BESIDE }, 'town.signals': { kind: 'signal', y: (o) => o.y },
    'roadside.delineators': { kind: 'roadside', y: (o) => o.y, ignore: BESIDE }, 'roadside.mirrors': { kind: 'roadside', y: (o) => o.y, ignore: BESIDE }, 'roadside.boards': { kind: 'roadside', y: (o) => o.y, ignore: BESIDE | Site.Pad | Site.Portal },
    'farm.steads': { kind: 'farm' }, 'farm.greenhouses': { kind: 'farm' }, 'farm.scarecrows': { kind: 'farm' }, 'farm.pumps': { kind: 'farm' },
    'extras.bollards': { kind: 'bollard' }, 'extras.benches': { kind: 'bollard' }, 'extras.planters': { kind: 'bollard' },
    // E1 の検査で別に見るもの
    'town.paint': { exempt: '塗りは E1 の検査 (車道の上)' }, 'railSide.fence': { exempt: '柵の柱は E1 の検査' }, 'extras.paving': { exempt: '歩行者天国の舗装 (E1 のボラードが 範囲を決める)' },
    // 道路・線路・建物から 決まる部品 (自分の位置を持たない・構造物)
    'town.buildings': { exempt: '建物は 敷地から (街の検査)' }, 'town.wires': { exempt: '電線は 電柱の間' }, 'town.crossings': { exempt: '踏切の警報機は 踏切から (踏切の検査)' },
    'town.levels': { exempt: '踏切 (線路と道路の交点)' }, 'town.plates': { exempt: '踏切の板' }, 'town.bridges': { exempt: '橋 (道路と川の交点)' },
    'town.walls': { exempt: '当たり判定 (置物の影)' }, 'roadside.walls': { exempt: '当たり判定' }, 'farm.walls': { exempt: '当たり判定' }, 'railSide.walls': { exempt: '当たり判定' }, 'extras.walls': { exempt: '当たり判定' },
    'roadside.posts': { exempt: 'ガードレールの支柱・門型標識の柱 (道路沿いに 道路から決まる)' }, 'roadside.beams': { exempt: '門型標識の梁' }, 'roadside.corners': { exempt: 'カーブの区間 (道路の点)' }, 'roadside.tunnels': { exempt: 'トンネル (道路の点。入口は E5 の検査)' },
    'roadside.containers': { exempt: '港のヤード (平らな場所の上に 区画から)' }, 'roadside.cranes': { exempt: '港のヤード' }, 'roadside.boats': { exempt: '漁港の水の上' }, 'roadside.tetrapods': { exempt: '防波堤の消波ブロック (海辺)' }, 'roadside.harborLights': { exempt: '防波堤の灯台' },
    'farm.clears': { exempt: '農家が 木を避ける範囲 (置物でない)' },
    'railSide.platforms': { exempt: 'ホーム (駅から)' }, 'railSide.poles': { exempt: '架線柱 (線路から)' }, 'railSide.zones': { exempt: '柵の切れ目' }, 'railSide.piers': { exempt: '高架の橋脚 (線路から)' },
    'extras.arcades': { exempt: 'アーケード (歩行者天国の区画)' }, 'extras.gates': { exempt: '歩行者天国の入口 (ボラードと同じ区画)' }, 'extras.hedges': { exempt: '生垣 (区画の縁)' }, 'extras.cars': { exempt: 'モールの駐車場の車 (平らな場所の枠)' },
    'extras.signs': { exempt: 'モールの看板' }, 'extras.neon': { exempt: '建物の看板の灯' }, 'extras.pylons': { exempt: 'モールの看板塔' }, 'extras.boxes': { exempt: 'モール・駐車場の建物の箱' },
  };
  const posOf = (o: any): [number, number] | null => {
    if (o && typeof o === 'object') {
      if (typeof o.x === 'number' && typeof o.z === 'number') return [o.x, o.z];
      if (typeof o.ax === 'number') return [(o.ax + o.bx) / 2, (o.az + o.bz) / 2];
      if (typeof o.x0 === 'number') return [(o.x0 + o.x1) / 2, (o.z0 + o.z1) / 2];
      if (Array.isArray(o) && Array.isArray(o[0])) return [o.reduce((a: number, p: number[]) => a + p[0], 0) / o.length, o.reduce((a: number, p: number[]) => a + p[2], 0) / o.length];
    }
    return null;
  };
  const lines: string[] = []; let ok = true;
  for (const [mk, S] of [['潮見', st], ['瑞都', city]] as const) {
    const site = S.site; let n = 0, bad = 0, firstBad = ''; const undeclared: string[] = [], rows: string[] = [];
    for (const owner of ['town', 'roadside', 'extras', 'farm', 'railSide']) {
      const v: any = (S as any)[owner]; if (!v) continue;
      for (const [key, arr] of Object.entries(v)) {
        if (!Array.isArray(arr) || !arr.length || posOf(arr[0]) === null) continue;
        const name = owner + '.' + key, ent = REG[name];
        if (!ent) { undeclared.push(name); continue; }
        if ('exempt' in ent) continue;
        let nb = 0;
        for (const o of arr) {
          const p = posOf(o)!; n++;
          const y = ent.y?.(o), b = site.bad(ent.kind, p[0], p[1], y === undefined ? {} : { y }) & ~(ent.ignore ?? 0);
          if (b) { nb++; bad++; if (!firstBad) firstBad = ` (${name} ${p[0].toFixed(0)},${p[1].toFixed(0)} ${siteNames(b)})`; }
        }
        rows.push(`${key} ${arr.length}${nb ? ` 外 ${nb}` : ''}`);
      }
    }
    if (bad || undeclared.length) ok = false;
    lines.push(`${mk}: 宣言のある置物 ${n} 個のうち 決まりの外 ${bad}${firstBad}、台帳にない置物 ${undeclared.length}${undeclared.length ? ' (' + undeclared.join(', ') + ')' : ''} [${rows.join('・')}]`);
  }
  check('置物の台帳 (E2): 置物は 種類ごとに 置いてよい地面を宣言し、全部の位置が その地面の上。台帳にない置物 (位置を持つ配列) は 失敗', ok, lines.join(' / '));
}

// ---- 目的の検査 (E3): 置物は「何のためか」の相手を持つ。相手のない置物は 理由なく置かれたもの ----
{
  const lines: string[] = []; let ok = true;
  for (const [mk, S] of [['潮見', st], ['瑞都', city]] as const) {
    const net = S.net, rows: string[] = [];
    const roadNear = (x: number, z: number, rad: number, rail = false) => { let f = false; net.forEachNear(x, z, rad + net.maxHw, (r, _i, _t, d) => { if ((rail || r.type !== 'railway') && d <= r.hw + rad) f = true; }); return f; };
    const fail = (name: string, n: number, bad: number, at: string) => { rows.push(`${name} ${n}${bad ? ` 外 ${bad}${at}` : ''}`); if (bad) ok = false; };
    // 標識板: 読む向き (板の法線の先 2〜70 m) に 道路がある (チェブロンは すぐ先、門型は 遠く)
    { let n = 0, bad = 0, at = '';
      for (const b of S.roadside?.boards ?? []) {
        n++;
        let seen = false;
        // 施設の看板は 平らな場所 (SA の売店) の上、鉄道トンネルの名前板は 線路の先
        seen = !!(S.site.at(b.x, b.z, {}) & Site.Pad);
        for (let k = 2; k <= 70 && !seen; k += 4) seen = roadNear(b.x + b.nx * k, b.z + b.nz * k, 3, true) || roadNear(b.x - b.nx * k, b.z - b.nz * k, 3, true);
        if (!seen) { bad++; if (!at) at = ` (${b.x.toFixed(0)}, ${b.z.toFixed(0)})`; }
      }
      fail('標識板の先に道路', n, bad, at); }
    // 視線誘導標・カーブミラー・街灯・電柱: 近く (15 m) に 道路 (車道か 駐車場) がある
    for (const [nm, arr, rad] of [['視線誘導標', S.roadside?.delineators, 12], ['カーブミラー', S.roadside?.mirrors, 15], ['街灯', S.town.lamps, 25], ['電柱', S.town.poles, 25]] as const) {
      let n = 0, bad = 0, at = '';
      for (const o of (arr ?? []) as { x: number; z: number }[]) {
        n++;
        let near = roadNear(o.x, o.z, rad);
        // 道のない所は 平らな場所 (PA・モール)・歩行者天国・建物の屋上 (灯りが 照らす相手が そこにある)
        if (!near && S.site.at(o.x, o.z, {}) & (Site.Pad | Site.Yard | Site.Building)) near = true;
        if (!near) { bad++; if (!at) at = ` (${o.x.toFixed(0)}, ${o.z.toFixed(0)})`; }
      }
      fail(`${nm}の近くに道路`, n, bad, at);
    }
    // 柵: 線路に沿い (中心線から 8 m)、踏切・駅・橋の切れ目の中に 柱がない
    const rs = S.railSide;
    if (rs) {
      let n = 0, bad = 0, at = '';
      for (const r of rs.fence) for (const s0 of r.s) {
        n++;
        const inGap = rs.zones.some(([a, b]: [number, number]) => s0 > a && s0 < b);
        const f = railFrame(rs.rail, s0), x = f.x - f.tz * r.side * 8, z = f.z + f.tx * r.side * 8;
        let dRail = Infinity; for (const q of [-0.5, 0, 0.5]) { const g = railFrame(rs.rail, s0 + q); dRail = Math.min(dRail, Math.hypot(g.x - x, g.z - z)); }
        if (inGap || Math.abs(dRail - 8) > 0.6) { bad++; if (!at) at = ` (${x.toFixed(0)}, ${z.toFixed(0)}${inGap ? ' 切れ目の中' : ''})`; }
      }
      fail('柵の柱が線路に沿う・切れ目に立たない', n, bad, at);
    }
    // トンネル: 道路ごとの坑口 (地図の端に 面しない側) の数 = 区間の数 × 2 − 端
    { const tn = S.roadside?.tunnels ?? []; let n = 0, bad = 0, at = '';
      for (const t of tn) {
        n++;
        const r = t.road, openA = t.i0 > 0, openB = t.i1 < r.n - 1;
        const heads = (S.roadside.boards as { x: number; z: number }[]).filter((b) => Math.hypot(b.x - r.x[t.i0], b.z - r.z[t.i0]) < 40 || Math.hypot(b.x - r.x[t.i1], b.z - r.z[t.i1]) < 40).length;
        if ((openA || openB) && heads === 0) { bad++; if (!at) at = ` (${t.name})`; }
      }
      fail('トンネルに 名前板', n, bad, at); }
    // 信号・横断歩道: 来る道路がある (E1) に加えて、信号は 交差点 (別の道路が 40 m 以内) にある
    { let n = 0, bad = 0, at = '';
      for (const g of S.town.signals) {
        n++;
        let cross = 0; const ids = new Set<string>();
        net.forEachNear(g.x, g.z, 70, (r, _i, _t, d) => { if (r.type !== 'railway' && d <= r.hw + 60) ids.add(r.id); });
        if (ids.size < 2) { bad++; if (!at) at = ` (${g.x.toFixed(0)}, ${g.z.toFixed(0)})`; }
        void cross;
      }
      fail('信号が 交差点にある (60 m 以内に道路 2 本以上)', n, bad, at); }
    lines.push(`${mk}: ${rows.join('・')}`);
  }
  check('目的の検査 (E3): 標識は 先に道路・柵は 線路に沿って切れ目に立たない・街灯と電柱と視線誘導標は 道路のそば・信号は 交差点・トンネルに名前板。相手のない置物が 0', ok, lines.join(' / '));
}

// ---- トンネルの坑口 (E5): 坑口の覆い (幅 hoodHalf × 2・奥行き HOOD_DEPTH・天板 路面 + 10.5 m) が 山に埋まる。
//      覆いの上の地面は 天板の高さ (山から 箱が出ない・地形の穴が 天板でふさがる)、覆いの横の地面は 側壁の上端より低くない ----
{
  const lines: string[] = []; let ok = true;
  for (const [mk, S] of [['潮見', st], ['瑞都', city]] as const) {
    const hfm = S.terrain.hf, P = PORTAL_HILL;
    let n = 0, topBad = 0, sideBad = 0, worst = '';
    for (const r of S.net.roads) {
      if (r.type === 'railway') continue;
      const grade = (q: number) => { const jj = Math.min(r.n - 1, q + 1), kk = jj === q ? q - 1 : q; return (r.h[jj] - r.h[kk]) / (r.s[jj] - r.s[kk] || 1); };
      for (let i = 1; i < r.n; i++) {
        if ((r.struct[i] === 1) === (r.struct[i - 1] === 1)) continue;
        const a = r.struct[i] === 1, q = a ? i : i - 1, sg = a ? 1 : -1;
        const fx = r.tx[q] * sg, fz = r.tz[q] * sg, nx = -fz, nz = fx;
        const y = r.h[q] - sg * grade(q) * P.out, top = y + P.top, W = hoodHalf(r), inner = r.hw + Math.max(SCALE.verge, r.sec.sidewalk) + 2;
        n++;
        let dTop = 0, dSide = 0;
        // 坑門のすぐ後ろ (前の 1 格子) と、切通し (舗装 + 路肩 + 2 m + 1 格子 + 1 m) から 坑口の奥 1 格子までは 斜面 (地形の穴で 抜く所) なので 見ない
        // 奥の端 (最後の 1 格子) は 山へ続く斜面なので 見ない (山が 天板より高いのは よい)。坑口より前の 側壁は 切通しに面する 袖壁
        for (let f = -P.out + 4; f <= HOOD_DEPTH - P.out; f += 2) {
          if (f <= HOOD_DEPTH - P.out - 4) for (let o = -W; o <= W; o += 2) {
            if (f < 4 && Math.abs(o) <= inner + 9) continue;
            const g = hfm.sample(r.x[q] + fx * f + nx * o, r.z[q] + fz * f + nz * o);
            // 天板より低い = 覆いが出る (どこでも)、高い = 地形の穴の縁が 開く (穴 = 奥 12 m・横 hw + 3.5 m、描画で 1 格子 広がる)
            const inHole = f <= 16 && Math.abs(o) <= r.hw + 3.5 + 4;
            if (inHole && f < 8) continue;                              // 穴の中 (描かない)
            dTop = Math.max(dTop, top - g, inHole ? g - top : 0);
          }
          if (f >= 4) for (const o of [-W - 0.5, W + 0.5]) dSide = Math.max(dSide, top - 0.15 - hfm.sample(r.x[q] + fx * f + nx * o, r.z[q] + fz * f + nz * o));
        }
        if (dTop > 0.6) topBad++;
        if (dSide > 0.6) sideBad++;
        if ((dTop > 0.6 || dSide > 0.6) && !worst) worst = ` (${r.name} ${r.x[q].toFixed(0)},${r.z[q].toFixed(0)}: 天板との差 ${dTop.toFixed(1)} m・側壁の出 ${dSide.toFixed(1)} m)`;
      }
    }
    if (topBad || sideBad) ok = false;
    lines.push(`${mk}: 坑口 ${n}、覆いの上が 天板の高さでない ${topBad}、側壁が 地面から出る ${sideBad}${worst}`);
  }
  check('トンネルの坑口 (E5): 坑口の覆いは 山に埋まる (覆いの上の地面 = 天板の高さ、横の地面は 側壁より低くない)。山のない所に 箱が立たない', ok, lines.join(' / '));
}

// ---- C8: 夜に光る看板 ----
{
  const C = city, ex = C.extras, B = C.town.buildings.filter((b) => !b.tower && !b.mall), hf = C.terrain.hf, P = C.layout.promenades ?? [];
  let overRoad = 0, low = 0, inBld = 0, roofBad = 0, arcadeHit = 0, outside = 0, tris = 0;
  const kinds = { v: 0, h: 0, roof: 0, blink: 0 };
  for (const n of ex.neon) {
    const ax = n.nz, az = -n.nx;
    // 板の左右の端・中心が 車道の上にない (歩道か 歩行者天国の上)
    for (const t of [-0.5, 0, 0.5]) { const q = C.net.query(n.x + ax * n.w * t, n.z + az * n.w * t, 0); if (q && q.edge < -0.2 && !P.some((p) => Math.abs(n.z - p.z) < p.w / 2 + 2 && n.x > p.x0 && n.x < p.x1)) overRoad++; }
    const g = hf.sample(n.x, n.z), bot = n.y - n.h / 2;
    if (n.post > 0) {
      kinds.roof++;
      const b = B.find((b) => n.x > b.x0 && n.x < b.x1 && n.z > b.z0 && n.z < b.z1);
      if (!b || bot < b.y1 + 0.5) roofBad++;
    } else {
      kinds[n.kind]++;
      if (bot < g + 2.9) low++;
      if (B.some((b) => n.x > b.x0 + 0.05 && n.x < b.x1 - 0.05 && n.z > b.z0 + 0.05 && n.z < b.z1 - 0.05 && bot < b.y1)) inBld++;
      for (const a of ex.arcades) if (n.x > a.x0 && n.x < a.x1 && n.z > a.z0 && n.z < a.z1 && n.y + n.h / 2 > a.y - 0.3) arcadeHit++;
    }
    if (n.blink) kinds.blink++;
    const SC = CITY_DISTRICT.SHOP_C;               // 商業地 (中心の建物の 看板は 半径の少し外まで)
    if (Math.hypot(n.x - SC[0], n.z - SC[1]) > CITY_DISTRICT.SHOP_R + 40 && !P.some((p) => n.x > p.x0 - 30 && n.x < p.x1 + 30 && Math.abs(n.z - p.z) < 40)) outside++;
    tris += (n.both ? 4 : 2) + (n.back > 0 ? 12 : 0) + (n.toWall ? 24 : 0) + (n.post > 0 ? 24 : 0);
  }
  check(`夜の看板 (C8): 商業地と 歩行者天国に ${ex.neon.length} 枚 (縦 ${kinds.v}・横 ${kinds.h}・屋上 ${kinds.roof}、点滅 ${kinds.blink})。車道の上・建物の中に出ず、歩道の上は 2.9 m 以上、アーケードの屋根より下、屋上の広告塔は 屋上の上。描画命令 3 回 (点灯・点滅・箱)`,
    ex.neon.length > 150 && kinds.v > 40 && kinds.h > 60 && kinds.roof > 10 && overRoad === 0 && low === 0 && inBld === 0 && roofBad === 0 && arcadeHit === 0 && outside === 0 && tris < 20000 && st.extras.neon.length === 0,
    `車道の上 ${overRoad}・低すぎ ${low}・建物の中 ${inBld}・屋上の外 ${roofBad}・アーケード ${arcadeHit}・地区の外 ${outside}、三角形 ${tris} (2 万まで)、潮見 ${st.extras.neon.length} 枚`);
}

// ---- C8: 近くだけ描くインスタンス ----
{
  const rnd = mulberry32(31), N = 3000, im = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), N);
  im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3);
  const m4 = new THREE.Matrix4(), pts: [number, number][] = [];
  for (let i = 0; i < N; i++) { const x = (rnd() - 0.5) * 4000, z = (rnd() - 0.5) * 4000; pts.push([x, z]); im.setMatrixAt(i, m4.makeTranslation(x, 1, z)); im.instanceColor.setXYZ(i, i / N, 0, 0); }
  const ni = new NearInstances(20); ni.add(im, 2); ni.setRadius(300);
  const errs: string[] = [];
  for (const [cx, cz] of [[0, 0], [1500, -800], [-1900, 1900], [5, 12]]) {
    ni.update(cx, cz);
    const want = pts.filter(([x, z]) => Math.hypot(x - cx, z - cz) <= 600).length;
    let bad = 0;
    for (let k = 0; k < im.count; k++) {
      im.getMatrixAt(k, m4); const x = m4.elements[12], z = m4.elements[14], i = Math.round(im.instanceColor.getX(k) * N);
      if (Math.hypot(x - cx, z - cz) > 600 + 1e-3 || Math.abs(pts[i][0] - x) > 1e-2 || Math.abs(pts[i][1] - z) > 1e-2) bad++;
    }
    if (im.count !== want || bad) errs.push(`(${cx},${cz}) ${im.count}/${want} 本 ずれ ${bad}`);
  }
  const moved = (ni.update(10, 15), im.count);   // 20 m 未満の移動では 詰め直さない
  check('近くだけ描くインスタンス (C8): 半径 × k の内側を すべて、色と位置を対にして描き、20 m 未満の移動では 詰め直さない',
    errs.length === 0 && moved === pts.filter(([x, z]) => Math.hypot(x - 5, z - 12) <= 600).length, errs.join(' / ') || `${N} 本で 4 か所 OK`);
}

console.log(failed ? `\n${failed} 件失敗` : '\nすべてOK');
process.exit(failed ? 1 : 0);

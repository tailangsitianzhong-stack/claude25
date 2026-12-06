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
import { maxGrade, minRadius, type P2 } from '../src/stage/geom';
import type { Road } from '../src/stage/roads';
import { TownStage } from '../src/stage/town/index';
import { newGround } from '../src/stage/stage';
import { StanceFollower, wheelGaps } from '../src/stage/stance';

let failed = 0;
function check(name: string, ok: boolean, detail: string) {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${detail}`);
  if (!ok) failed++;
}

// ---- 規格 (幅員) ----
{
  const want: Record<RoadType, number> = { expressway: 31.5, avenue: 24, coast: 7.5, touge: 6.5, 'touge-wide': 7.5, link: 9, arterial: 20, collector: 12, local: 7, railway: 8.6 };
  const bad: string[] = [];
  for (const k of Object.keys(want) as RoadType[]) {
    const s = SECTIONS[k], w = sectionWidth(s);
    if (Math.abs(w - want[k]) > 1e-6 || (k !== 'railway' && (s.laneWidth < 2.75 || s.laneWidth > 3.5))) bad.push(`${k} ${w}m 車線${s.laneWidth}m`);
  }
  check('道路の幅員が規格どおり', bad.length === 0, bad.join(', ') || '10種類すべて一致 (車線 2.75〜3.5m、鉄道は複線 8.6m)');
  check('車の寸法', SCALE.car.length === 4.6 && SCALE.car.width === 1.78, `${SCALE.car.length}×${SCALE.car.width}m`);
}

const t0 = Date.now();
const st = new TownStage();
const buildMs = Date.now() - t0;
const net = st.net, hf = st.terrain.hf;
check('ステージ生成時間', buildMs < 3000, `${buildMs}ms (地形 ${st.terrain.stats.ms.toFixed(0)}ms)`);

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
      if (o === r || d > o.hw) return;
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
    const d = hf.sample(r.x[i], r.z[i]) - r.h[i];
    if (d > buried) { buried = d; buriedAt = `${r.id} (${r.x[i].toFixed(0)}, ${r.z[i].toFixed(0)})`; }
  }
  check('道路が海面より上', lowest > 1, `最低 ${lowest.toFixed(1)}m (${lowId})`);
  check('道路が地形に埋もれない', buried < 0.05, `地形が路面より最大 ${buried.toFixed(3)}m 上 ${buriedAt}`);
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
  const hs = T.buildings.map((b) => b.y1 - b.y0), floorsOk = T.buildings.every((b) => b.floors >= 1 && b.floors <= 20);
  // 階数 × 階高 + 基礎 0.3 m。斜面の敷地では低い側が最大 4 m 長くなる (段差の基礎)
  const step = T.buildings.map((b) => b.y1 - b.y0 - b.floors * b.fh - (b.kind === 'office' ? 0.6 : 0.3) - 0.3);
  const houses = T.buildings.filter((b) => b.kind === 'house');
  check('建物の高さ (階数 × 階高)', floorsOk && Math.max(...hs) < 80 && houses.every((b) => b.floors === 2 && b.fh === 3.0) && Math.max(...step) < 4 && Math.min(...step) > -0.01,
    `最高 ${Math.max(...hs).toFixed(0)}m、住宅は2階 × 3.0m、斜面の基礎の段差 最大 ${Math.max(...step).toFixed(1)}m`);
  // 街灯・電柱・信号・踏切の柱は舗装の上に立たない
  let onPave = 0, pw = '';
  for (const [name, list] of [['街灯', T.lamps], ['電柱', T.poles], ['信号', T.signals], ['踏切', T.crossings]] as const) for (const p of list) {
    net.forEachNear(p.x, p.z, 20, (o, _i, _t, d) => { if (o.type !== 'railway' && d < o.hw + 0.2) { onPave++; pw = `${name} (${p.x.toFixed(0)}, ${p.z.toFixed(0)}) on ${o.id}`; } });
  }
  check(`柱が車道に立たない (街灯${T.lamps.length} 電柱${T.poles.length} 信号${T.signals.length} 踏切${T.crossings.length})`, onPave === 0, onPave ? `${onPave} 本 例: ${pw}` : 'すべて車道の外');
  // 橋: 水面から床版の下まで 0.5 m 以上
  let minClr = Infinity, cw = '';
  const lv = st.terrain.riverLevel, R = st.layout.river;
  for (const b of T.bridges) for (let i = b.i0; i <= b.i1; i++) {
    let best = Infinity, lvl = 0;
    for (let k = 0; k < R.length; k++) { const d = Math.hypot(R[k][0] - b.road.x[i], R[k][1] - b.road.z[i]); if (d < best) { best = d; lvl = lv[k]; } }
    const c = b.road.h[i] - 1.0 - lvl;
    if (c < minClr) { minClr = c; cw = b.road.id; }
  }
  check(`橋の下の空き (${T.bridges.length}か所)`, minClr > 0.5, `水面から床版の下まで 最小 ${minClr.toFixed(2)}m (${cw})`);
}

// ---- 全道路を自動操縦で両方向に ----
{
  const DT = 1 / 240;
  const g = newGround();
  const results: string[] = [];
  let total = 0, simT = 0;
  const tw = Date.now();
  let gapMax = 0, gapAt = ''; const gapBad = new Set<string>(); const gapAll: number[] = [];
  const stf = new StanceFollower();
  for (const r of net.roads) for (const dir of [1, -1]) {
    if (r.type === 'railway') continue;
    // 左側通行: 進行方向の左側の車線の中心を走る
    const sec = r.sec, off = sec.median / 2 + sec.innerShoulder + (sec.lanesPerSide - 0.5) * sec.laneWidth;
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
  check(`走行中のタイヤと路面の隙間 (4輪の接地点から当てはめた車体の面との差、全道路)`, gapAll.length > 0 && (gapAll.filter(v => v > 0.03).length / gapAll.length) < 0.0005, `3cm超 ${(gapAll.filter(v => v > 0.03).length / gapAll.length * 100).toFixed(3)}% / p99 ${((gapAll.sort((a, b) => a - b)[Math.floor(gapAll.length * 0.99)] ?? 0) * 100).toFixed(1)}cm 最大 ${(gapMax * 100).toFixed(1)}cm (${gapAt}) 3cm超の道路: ${[...gapBad].join(',')}`);
  check(`全道路を自動操縦で両方向に走破 (${total}本)`, results.length === 0,
    results.length ? '\n    ' + results.join('\n    ') : `走行 ${(simT / 60).toFixed(0)}分ぶん (計算 ${((Date.now() - tw) / 1000).toFixed(1)}s)`);
}

console.log(failed ? `\n${failed} 件失敗` : '\nすべてOK');
process.exit(failed ? 1 : 0);

/**
 * 物理の実験台 (ブラウザ不要)。  npm run phys:lab [-- out.json]
 *
 * ゲームと同じ手順 (setLevel → ground → car.update → collide を 1/240 s、姿勢 (stance) を 1/60 s) で
 * 実際のステージ (潮見・瑞都) を走らせ、上下方向の動きを測る。物理の見直し (P0〜) の 基準づくり用。
 *
 * 1. 監査: 道路の縁の「落差があるのに壁がない」所、飛び出すはずの 頂上 (浮き上がる速さ)、路面の段差
 * 2. 場面: 頂上を高速で越える / 壁のない縁から落ちる / 縁石に乗る / ガードレールに当たる
 * 3. 負荷: ground() と car.update() の 1 回の時間
 */
import * as fs from 'fs';
import { Car } from '../src/car';
import { carById } from '../src/cars';
import { TownStage } from '../src/stage/town/index';
import { createCity } from '../src/stage/city/index';
import { newGround, type Stage } from '../src/stage/stage';
import { StanceFollower } from '../src/stage/stance';
import { Body3D } from '../src/body3d';

/** 旧 = これまでの 路面へ 張り付く 姿勢 / 新 = P1 の 4 輪サスペンション (--old で 旧) */
const OLD = process.argv.includes('--old');
import { SCALE } from '../src/stage/scale';
import type { Road, RoadNetwork, Wall } from '../src/stage/roads';

const G = 9.81, PHYS = 1 / 240, FRAME = 1 / 60;
const OUT = process.argv.slice(2).find((a) => !a.startsWith('--')) || `docs/physics/${OLD ? 'p0' : 'p1'}-lab.json`;

type Town = TownStage & { net: RoadNetwork };
const t0 = Date.now();
const stages: { key: string; st: Town }[] = [
  { key: 'town', st: new TownStage() as Town },
  { key: 'city', st: createCity() as Town },
];
console.log(`ステージ準備 ${((Date.now() - t0) / 1000).toFixed(1)} s`);

const g = newGround();
const groundAt = (st: Stage, x: number, z: number, level: number | null) => { st.setLevel?.(level); return st.ground(x, z, g).y; };
const isRoad = (r: Road) => r.type !== 'railway';

// ------------------------------------------------------------------ 1. 監査
/** 線分 a-b と 壁 w が 交わるか (高さの範囲も) */
function crosses(w: Wall, ax: number, az: number, bx: number, bz: number, y: number) {
  if (w.y0 !== undefined && (y < w.y0 - 0.5 || y > w.y1! + 0.5)) return false;
  const d = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) => (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const d1 = d(w.ax, w.az, w.bx, w.bz, ax, az), d2 = d(w.ax, w.az, w.bx, w.bz, bx, bz);
  const d3 = d(ax, az, bx, bz, w.ax, w.az), d4 = d(ax, az, bx, bz, w.bx, w.bz);
  return d1 * d2 <= 0 && d3 * d4 <= 0;
}

interface Drop { stage: string; road: string; x: number; z: number; y: number; drop: number; len: number; struct: boolean; s0: number; side: number }
interface Crest { stage: string; road: string; x: number; z: number; y: number; vLift: number; k: number }
interface Step { stage: string; road: string; x: number; z: number; dy: number }

function audit(key: string, st: Town) {
  const drops: Drop[] = [], crests: Crest[] = [], steps: Step[] = [];
  const net = st.net;
  for (const r of net.roads) {
    if (!isRoad(r)) continue;
    const band = Math.max(SCALE.verge, r.sec.sidewalk);
    // (a) 縁の落差: 2 m おき、左右。舗装端から 帯 + 0.6 m 外 と 帯 + 2.5 m 外 の 高さ。間に 壁 が なければ 記録
    let run: Drop | null = null;
    const flush = () => { if (run && run.len >= 4) drops.push(run); run = null; };
    for (let side = -1; side <= 1; side += 2) {
      for (let s = 0; s < r.length; s += 2) {
        const i = Math.min(r.n - 2, Math.max(0, upper(r.s, s) - 1)), t = Math.min(1, (s - r.s[i]) / (r.s[i + 1] - r.s[i] || 1));
        const cx = r.x[i] + (r.x[i + 1] - r.x[i]) * t, cz = r.z[i] + (r.z[i + 1] - r.z[i]) * t;
        const nx = -r.tz[i] * side, nz = r.tx[i] * side;     // 右 (+) / 左 (-) 向き
        const h = r.surfaceH(i, t, side * r.hw);
        const e0 = r.hw + 0.1, e1 = r.hw + band + 0.6, e2 = r.hw + band + 2.5;
        const y1 = groundAt(st, cx + nx * e1, cz + nz * e1, h), y2 = groundAt(st, cx + nx * e2, cz + nz * e2, h);
        const drop = h - Math.min(y1, y2);
        let walled = false;
        if (drop > 0.5) {
          const ax = cx + nx * e0, az = cz + nz * e0, bx = cx + nx * e2, bz = cz + nz * e2;
          for (const [px, pz] of [[ax, az], [(ax + bx) / 2, (az + bz) / 2], [bx, bz]]) net.wallsAt(px, pz, (w) => { if (!walled && crosses(w, ax, az, bx, bz, h)) walled = true; });
        }
        if (drop > 0.5 && !walled) {
          if (run && Math.hypot(run.x - cx, run.z - cz) < run.len + 4) { run.len += 2; run.drop = Math.max(run.drop, drop); }
          else { flush(); run = { stage: key, road: r.name, x: cx + nx * e1, z: cz + nz * e1, y: h, drop, len: 2, struct: !!r.struct[i], s0: s, side }; }
        } else flush();
      }
      flush();
    }
    // (b) 頂上: 中心線の 縦の 曲がり (5 m の 幅で 平す)。凸 (k<0) なら 浮き上がる速さ v = √(g/|k|)
    const step = 1.0, H: number[] = [], P: [number, number][] = [];
    for (let s = 0; s <= r.length; s += step) {
      const i = Math.min(r.n - 2, Math.max(0, upper(r.s, s) - 1)), t = Math.min(1, (s - r.s[i]) / (r.s[i + 1] - r.s[i] || 1));
      const x = r.x[i] + (r.x[i + 1] - r.x[i]) * t, z = r.z[i] + (r.z[i + 1] - r.z[i]) * t;
      H.push(r.surfaceH(i, t, 0)); P.push([x, z]);
    }
    const W = 5;
    let best: Crest | null = null;
    for (let k = W; k < H.length - W; k++) {
      const kv = (H[k + W] - 2 * H[k] + H[k - W]) / (W * W * step * step);
      if (kv < -1e-4) {
        const v = Math.sqrt(G / -kv);
        if (!best || v < best.vLift) best = { stage: key, road: r.name, x: P[k][0], z: P[k][1], y: H[k], vLift: v, k: kv };
      }
      // (c) 段差: 中心線を 1 m おきに ground() で なぞって、平らな 勾配から 外れた 跳び
      if (k % 1 === 0 && k > 0) {
        const ya = groundAt(st, P[k - 1][0], P[k - 1][1], H[k - 1]), yb = groundAt(st, P[k][0], P[k][1], H[k]);
        const dy = (yb - ya) - (H[k] - H[k - 1]);
        if (Math.abs(dy) > 0.08) steps.push({ stage: key, road: r.name, x: P[k][0], z: P[k][1], dy });
      }
    }
    if (best) crests.push(best);
  }
  st.setLevel?.(null);
  return { drops, crests, steps };
}
function upper(a: Float64Array, v: number) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= v) lo = m + 1; else hi = m; } return lo; }

// ------------------------------------------------------------------ 2. 場面
interface Trace { flip?: boolean; t: number[]; x: number[]; z: number[]; y: number[]; pitch: number[]; roll: number[]; v: number[]; ground: number[]; hit: number[]; air: number[]; contact: number[] }
interface Summary { maxDy: number; minAy: number; maxAy: number; maxPitchRate: number; maxRollRate: number; endKmh: number; maxHit: number; airTime: number; minGap: number }

/** ゲームと 同じ 手順で 走らせる。ctl は 1/60 s ごとの 入力 (道路に 沿う 操舵 など) */
function drive(st: Stage, car: Car, secs: number, ctl: (c: Car, t: number) => { throttle: number; brake: number; steer: number }, init?: (b: Body3D) => void) {
  const stance = new StanceFollower(), body = new Body3D(car);
  const gnd = newGround();
  st.setLevel?.(null); st.ground(car.x, car.z, gnd);
  stance.snap(st, car.x, car.z, car.heading); body.snap(st); init?.(body);
  let carY = OLD ? stance.y : body.y;
  const tr: Trace = { t: [], x: [], z: [], y: [], pitch: [], roll: [], v: [], ground: [], hit: [], air: [], contact: [] };
  for (let f = 0; f * FRAME < secs; f++) {
    const inp = { ...ctl(car, f * FRAME), handbrake: 0 };
    st.setLevel?.(carY);
    let hit = 0;
    for (let k = 0; k < 4; k++) {
      if (!OLD) st.setLevel?.(body.y);
      st.ground(car.x, car.z, gnd); car.update(PHYS, inp, gnd); hit = Math.max(hit, st.collide(car));
      if (!OLD) { body.step(PHYS, st); hit = Math.max(hit, body.landing, body.cliff); }
    }
    st.ground(car.x, car.z, gnd);
    let pitch: number, roll: number;
    if (OLD) { stance.update(st, car.x, car.z, car.heading, FRAME); carY = stance.y; pitch = stance.pitch; roll = stance.roll; }
    else { carY = body.y; pitch = body.pitch; roll = body.roll; }
    tr.t.push(f * FRAME); tr.x.push(car.x); tr.z.push(car.z); tr.y.push(carY); tr.pitch.push(pitch); tr.roll.push(roll);
    tr.v.push(Math.hypot(car.vx, car.vz)); tr.ground.push(gnd.y); tr.hit.push(hit); tr.air.push(body.air); tr.contact.push(car.support);
  }
  tr.flip = body.flipped;
  return tr;
}
function summarize(tr: Trace): Summary {
  let maxDy = 0, minAy = 0, maxAy = 0, mp = 0, mr = 0;
  for (let i = 1; i < tr.y.length; i++) {
    maxDy = Math.max(maxDy, Math.abs(tr.y[i] - tr.y[i - 1]));
    const wd = (d: number) => Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
    mp = Math.max(mp, wd(tr.pitch[i] - tr.pitch[i - 1]) / FRAME); mr = Math.max(mr, wd(tr.roll[i] - tr.roll[i - 1]) / FRAME);
    if (i > 1) { const a = (tr.y[i] - 2 * tr.y[i - 1] + tr.y[i - 2]) / (FRAME * FRAME); minAy = Math.min(minAy, a); maxAy = Math.max(maxAy, a); }
  }
  return { maxDy, minAy: minAy / G, maxAy: maxAy / G, maxPitchRate: mp, maxRollRate: mr, endKmh: tr.v[tr.v.length - 1] * 3.6, maxHit: Math.max(...tr.hit), airTime: Math.max(...tr.air), minGap: Math.min(...tr.y.map((y, i) => y - tr.ground[i])) };
}

/** 道路に 沿って 走る 操舵 (前方 lookahead m の 中心線へ) と 速さの 保持 */
function follower(r: Road, vWant: number, lookahead = 18, lane = 0) {
  return (c: Car) => {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < r.n; i++) { const d = (r.x[i] - c.x) ** 2 + (r.z[i] - c.z) ** 2; if (d < bd) { bd = d; bi = i; } }
    const sNow = r.s[bi], dir = (-Math.sin(c.heading)) * r.tx[bi] + (-Math.cos(c.heading)) * r.tz[bi] >= 0 ? 1 : -1;
    const sT = sNow + dir * lookahead;
    const j = Math.min(r.n - 2, Math.max(0, upper(r.s, sT) - 1)), t = Math.min(1, Math.max(0, (sT - r.s[j]) / (r.s[j + 1] - r.s[j] || 1)));
    const tx = r.x[j] + (r.x[j + 1] - r.x[j]) * t - r.tz[j] * lane * dir, tz = r.z[j] + (r.z[j + 1] - r.z[j]) * t + r.tx[j] * lane * dir;
    const want = Math.atan2(-(tx - c.x), -(tz - c.z));
    let e = want - c.heading; e = Math.atan2(Math.sin(e), Math.cos(e));
    const v = Math.hypot(c.vx, c.vz);
    return { steer: Math.max(-1, Math.min(1, -e * 2.5)), throttle: v < vWant ? 1 : 0, brake: v > vWant + 3 ? 0.4 : 0 };
  };
}
/** 道路 r の 弧長 s の 点と 向き (前 = +s) */
function poseAt(r: Road, s: number, lat = 0) {
  const i = Math.min(r.n - 2, Math.max(0, upper(r.s, s) - 1)), t = Math.min(1, (s - r.s[i]) / (r.s[i + 1] - r.s[i] || 1));
  const x = r.x[i] + (r.x[i + 1] - r.x[i]) * t - r.tz[i] * lat, z = r.z[i] + (r.z[i + 1] - r.z[i]) * t + r.tx[i] * lat;
  return { x, z, heading: Math.atan2(-r.tx[i], -r.tz[i]), i, t };
}
function place(car: Car, p: { x: number; z: number; heading: number }, kmh: number) {
  car.reset(p.x, p.z, p.heading);
  car.launch(kmh / 3.6);
}

// ------------------------------------------------------------------ 3. 負荷
function perf(st: Town) {
  const roads = st.net.roads.filter(isRoad);
  const pts: [number, number, number][] = [];
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 4000; k++) { const r = roads[Math.floor(rnd() * roads.length)], i = Math.floor(rnd() * (r.n - 1)); pts.push([r.x[i] + (rnd() - 0.5) * r.hw * 3, r.z[i] + (rnd() - 0.5) * r.hw * 3, r.h[i]]); }
  const N = 50000;
  let t = process.hrtime.bigint();
  for (let k = 0; k < N; k++) { const p = pts[k % pts.length]; st.setLevel?.(p[2]); st.ground(p[0], p[1], g); }
  const groundUs = Number(process.hrtime.bigint() - t) / 1000 / N;
  const car = new Car(); car.reset(0, 0, 0); car.launch(30);
  t = process.hrtime.bigint();
  for (let k = 0; k < N; k++) car.update(PHYS, { throttle: 0.5, brake: 0, steer: 0.2, handbrake: 0 }, g);
  const updateUs = Number(process.hrtime.bigint() - t) / 1000 / N;
  const p0 = pts[0]; car.reset(p0[0], p0[1], 0);
  t = process.hrtime.bigint();
  for (let k = 0; k < N / 10; k++) { const p = pts[k % pts.length]; car.x = p[0]; car.z = p[1]; st.setLevel?.(p[2]); st.collide(car); }
  const collideUs = Number(process.hrtime.bigint() - t) / 1000 / (N / 10);
  st.setLevel?.(null);
  return { groundUs, updateUs, collideUs };
}

// ------------------------------------------------------------------ 実行
const report: Record<string, unknown> = {};
for (const { key, st } of stages) {
  const a = audit(key, st);
  a.drops.sort((p, q) => q.drop * q.len - p.drop * p.len);
  a.crests.sort((p, q) => p.vLift - q.vLift);
  a.steps.sort((p, q) => Math.abs(q.dy) - Math.abs(p.dy));
  const pf = perf(st);
  report[key] = { drops: a.drops, crests: a.crests, steps: a.steps.slice(0, 60), stepCount: a.steps.length, perf: pf };
  const dl = a.drops.reduce((s, d) => s + d.len, 0);
  console.log(`\n== ${key}: 壁のない 落差 (>0.5 m) ${a.drops.length} か所 / 計 ${dl} m (うち 高架・橋・トンネル ${a.drops.filter((d) => d.struct).length})`);
  for (const d of a.drops.slice(0, 12)) console.log(`  ${d.road.padEnd(14)} (${d.x.toFixed(0)}, ${d.z.toFixed(0)}) 落差 ${d.drop.toFixed(1)} m × ${d.len} m${d.struct ? ' [構造物]' : ''}`);
  const slow = a.crests.filter((c) => c.vLift * 3.6 < 180);
  console.log(`== ${key}: 180 km/h 未満で 浮く 頂上 ${slow.length} か所 (道路ごとの 最小)`);
  for (const c of slow.slice(0, 10)) console.log(`  ${c.road.padEnd(14)} (${c.x.toFixed(0)}, ${c.z.toFixed(0)}) ${(c.vLift * 3.6).toFixed(0)} km/h で 浮く`);
  console.log(`== ${key}: 路面の 段差 (>8 cm/1 m) ${a.steps.length} か所`);
  for (const s of a.steps.slice(0, 6)) console.log(`  ${s.road.padEnd(14)} (${s.x.toFixed(0)}, ${s.z.toFixed(0)}) ${(s.dy * 100).toFixed(0)} cm`);
  console.log(`== ${key}: 縦断曲線で 動いた 高さ 最大 ${(st.net.profileShift.max * 100).toFixed(1)} cm (${st.net.profileShift.road})`);
  console.log(`== ${key}: 負荷 ground ${pf.groundUs.toFixed(2)} µs / update ${pf.updateUs.toFixed(2)} µs / collide ${pf.collideUs.toFixed(2)} µs`);
}

// 場面 (潮見)
{
  const st = stages[0].st, rep = report.town as { drops: Drop[]; crests: Crest[] };
  const scen: Record<string, { what: string; summary: Summary; trace: Trace }> = {};
  const roadByName = (n: string) => st.net.roads.find((r) => r.name === n && isRoad(r))!;
  const nearestS = (r: Road, x: number, z: number) => { let bi = 0, bd = Infinity; for (let i = 0; i < r.n; i++) { const d = (r.x[i] - x) ** 2 + (r.z[i] - z) ** 2; if (d < bd) { bd = d; bi = i; } } return r.s[bi]; };

  // (1) 頂上: 浮く速さが いちばん低い 頂上を、その 1.3 倍 (最低 80 km/h) で 越える
  const cr = rep.crests.find((c) => c.vLift * 3.6 > 40)!;
  { const r = roadByName(cr.road), s = nearestS(r, cr.x, cr.z), v = Math.max(80, cr.vLift * 3.6 * 1.3);
    const car = new Car(carById('r33')); place(car, poseAt(r, Math.max(0, s - 120)), v);
    const tr = drive(st, car, 6, follower(r, v / 3.6));
    scen.crest = { what: `${cr.road} の 頂上 (${(cr.vLift * 3.6).toFixed(0)} km/h で 浮くはず) を ${v.toFixed(0)} km/h で`, summary: summarize(tr), trace: tr }; }
  // (1b) 同じ 頂上を 速さを 変えて: 浮いた 時間
  { const r = roadByName(cr.road), s = nearestS(r, cr.x, cr.z), row: string[] = [];
    for (const v of [60, 80, 100, 120, 140, 160, 180]) {
      const car = new Car(carById('r33')); place(car, poseAt(r, Math.max(0, s - 150)), v);
      const sm = summarize(drive(st, car, 150 / (v / 3.6) + 2, follower(r, v / 3.6)));
      row.push(`${v} km/h: 浮き ${sm.airTime.toFixed(2)} s 着地 ${sm.maxHit.toFixed(1)} m/s`);
    }
    console.log(`\n== 頂上 ${cr.road} を 速さ別に\n  ` + row.join('\n  ')); }
  // (1c) ふつうに 流す: 高速道路 200 km/h / 峠 100 km/h / 街路 60 km/h の 支える力の ゆれ
  { const pick = (pred: (r: Road) => boolean) => st.net.roads.filter((r) => isRoad(r) && pred(r)).sort((a, b) => b.length - a.length)[0];
    const runs: [string, Road, number][] = [['高速', pick((r) => r.type === 'expressway'), 200], ['峠', pick((r) => r.name.includes('峠')), 100], ['街路', pick((r) => r.type !== 'expressway' && !r.name.includes('峠')), 60]];
    console.log('\n== ふつうに 流す (支える力 / 重さ: 平均・最小・最大、0.7 未満の 割合、浮いた 合計)');
    for (const [label, r, v] of runs) {
      if (!r) continue;
      const lane0 = r.type === 'expressway' ? -r.hw / 2 : 0;
      const car = new Car(carById('r33')); place(car, poseAt(r, 20, lane0), v);
      const lane = r.type === 'expressway' ? -r.hw / 2 : 0;   // 高速は 中央分離帯が あるので 左の 車線
      const tr = drive(st, car, Math.min(40, (r.length - 60) / (v / 3.6)), follower(r, v / 3.6, 25, lane));
      const c = tr.contact.slice(60);
      { const k = 60 + c.indexOf(Math.min(...c)); if (process.env.LAB_DEBUG) for (let q = k - 40; q < k + 20; q += 4) { st.setLevel?.(tr.y[q]); const near = (st as Town).net.query(tr.x[q], tr.z[q], 3, tr.y[q]); console.log('   ', label, (q / 60).toFixed(2), tr.x[q].toFixed(1), tr.z[q].toFixed(1), 'y', tr.y[q].toFixed(2), 'g', tr.ground[q].toFixed(2), 'sup', tr.contact[q].toFixed(2), near ? `${near.road.name} off ${near.off.toFixed(1)} edge ${near.edge.toFixed(1)}` : '-'); } }
      const mean = c.reduce((a, b) => a + b, 0) / c.length, lo = c.filter((x) => x < 0.7).length / c.length;
      const airSum = tr.air.slice(60).filter((x) => x > 0).length / 60;
      console.log(`  ${label.padEnd(4)} ${r.name.padEnd(12)} ${v} km/h  平均 ${mean.toFixed(2)}  最小 ${Math.min(...c).toFixed(2)}  最大 ${Math.max(...c).toFixed(2)}  <0.7: ${(lo * 100).toFixed(1)}%  浮き 計 ${airSum.toFixed(2)} s  終速 ${(tr.v[tr.v.length - 1] * 3.6).toFixed(0)}  (最小の とき ${(60 + c.indexOf(Math.min(...c))) / 60} s・衝突 ${Math.max(...tr.hit).toFixed(1)} m/s・最初の 衝突 ${(tr.hit.findIndex((h) => h > 1) / 60).toFixed(1)} s)`);
    }
  }
  // (1d) 路外 (草地) を 60 km/h で まっすぐ: 凸凹で 揺れる
  { const r = st.net.roads.find((q) => isRoad(q) && q.type === 'collector' && q.length > 300)!;
    const p = poseAt(r, r.length / 2), side = 1;
    const car = new Car(carById('r33')); place(car, { ...p, x: p.x - r.tz[p.i] * side * (r.hw + 15), z: p.z + r.tx[p.i] * side * (r.hw + 15) }, 60);
    const tr = drive(st, car, 4, (c) => ({ throttle: Math.hypot(c.vx, c.vz) < 60 / 3.6 ? 0.6 : 0, brake: 0, steer: 0 }));
    const c = tr.contact.slice(30), sm = summarize(tr);
    console.log(`\n== 路外 (草地) 60 km/h: 支える力 ${Math.min(...c).toFixed(2)}〜${Math.max(...c).toFixed(2)}  ピッチ ${sm.maxPitchRate.toFixed(2)} rad/s  ロール ${sm.maxRollRate.toFixed(2)} rad/s  浮き ${sm.airTime.toFixed(2)} s`); }
  // (2) 縁へ 突っ込む: P0 で 柵が なかった 西IC 東行き入口 の 高架の 縁 (s 478・左) へ 50 km/h・20° (P3 で 柵が 付いた → 当たって 止まる はず)
  { const r = roadByName('西IC 東行き入口'), side = -1, p = poseAt(r, 478, side * (r.hw - 1.5));
    const car = new Car(carById('r33')); place(car, { ...p, heading: p.heading - side * 0.35 }, 50);
    const tr = drive(st, car, 4, () => ({ throttle: 0.3, brake: 0, steer: 0 }));
    scen.drop = { what: `西IC 東行き入口 の 高架の 縁 (P0 では 柵なし・落差 17.8 m) へ 50 km/h・20°`, summary: summarize(tr), trace: tr }; }
  // (3) 縁石: 歩道の ある 道路で 歩道へ 15° で 40 km/h
  { const r = st.net.roads.find((q) => isRoad(q) && q.sec.sidewalk > 1.5 && q.length > 200)!;
    const p = poseAt(r, r.length / 2, r.hw - 3);
    const car = new Car(carById('r33')); place(car, { ...p, heading: p.heading - 0.26 }, 40);
    const tr = drive(st, car, 2.5, () => ({ throttle: 0.2, brake: 0, steer: 0 }));
    scen.curb = { what: `${r.name} の 歩道 (縁石 15 cm) へ 40 km/h・15°`, summary: summarize(tr), trace: tr }; }
  // (4) ガードレール: 湾岸高速の 左の 柵へ 100 km/h・約 30°
  { const r = roadByName('湾岸高速'), p = poseAt(r, 1500, -r.hw + 4);
    const car = new Car(carById('r33')); place(car, { ...p, heading: p.heading + 0.5 }, 100);
    const tr = drive(st, car, 2.5, () => ({ throttle: 0, brake: 0, steer: 0 }));
    scen.wall = { what: `湾岸高速の 左の ガードレールへ 100 km/h・約 30°`, summary: summarize(tr), trace: tr }; }
  // (5) 屋根から 落ちる: 平らな 所で 3 m 上に さかさまに 置く → 屋根で 着地して 止まる (横転)
  { const r = roadByName('中央大通り'), p = poseAt(r, r.length / 2 + 40, -3);
    const car = new Car(carById('r33')); place(car, p, 0);
    const tr = drive(st, car, 3, () => ({ throttle: 0, brake: 0, steer: 0 }), (b) => { b.y += 3; b.roll = Math.PI - 0.2; });
    const last = tr.y.length - 1;
    scen.roof = { what: `さかさまに 3 m から 落とす (止まった 高さ ${(tr.y[last] - tr.ground[last]).toFixed(2)} m・横転 ${tr.flip}・ロール ${tr.roll[last].toFixed(2)})`, summary: summarize(tr), trace: tr }; }
  // (6) 横倒し: 80° 傾けて 0.5 m 上から → 側面で 着地して 戻るか 倒れる
  { const r = roadByName('中央大通り'), p = poseAt(r, r.length / 2 + 80, -3);
    const car = new Car(carById('r33')); place(car, p, 0);
    const tr = drive(st, car, 4, () => ({ throttle: 0, brake: 0, steer: 0 }), (b) => { b.y += 0.5; b.roll = 1.4; });
    const last = tr.y.length - 1;
    scen.side = { what: `80° 傾けて 0.5 m 上から (最後: ロール ${tr.roll[last].toFixed(2)}・横転 ${tr.flip}・高さ ${(tr.y[last] - tr.ground[last]).toFixed(2)} m)`, summary: summarize(tr), trace: tr }; }
  console.log(`\n== 場面 (潮見・R33・${OLD ? '旧: 路面に 張り付き' : '新: 4 輪サスペンション'})  一コマ (1/60 s) の 最大 上下移動 / 上下の 加速度 (g) / ピッチ・ロールの 速さ`);
  for (const [k, v] of Object.entries(scen)) {
    const s = v.summary;
    console.log(`  ${k.padEnd(6)} ${v.what}\n         最大 Δy ${(s.maxDy * 100).toFixed(1)} cm/コマ  上下加速度 ${s.minAy.toFixed(1)}〜+${s.maxAy.toFixed(1)} g  ピッチ ${s.maxPitchRate.toFixed(2)} rad/s  ロール ${s.maxRollRate.toFixed(2)} rad/s  終速 ${s.endKmh.toFixed(0)} km/h  衝突 ${s.maxHit.toFixed(1)} m/s  浮いた ${s.airTime.toFixed(2)} s  最低の 車体-路面 ${(s.minGap * 100).toFixed(0)} cm`);
  }
  report.scenarios = scen;
}

fs.writeFileSync(OUT, JSON.stringify(report, (_k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)));
console.log(`\n書き出し ${OUT}`);

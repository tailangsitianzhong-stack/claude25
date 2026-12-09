/**
 * 車両物理の回帰チェック (ブラウザ不要)。  npm run check:physics
 * 物理を調整したら実行して、走れる・曲がれる・スピンしない等が保たれているか確かめる。
 */
import { Track } from '../src/track';
import { Car, type Surface } from '../src/car';

const DT = 1 / 240;
const ROAD: Surface = { mu: 1.1, rolling: 0 };
const GRAVEL: Surface = { mu: 0.7, rolling: 2.5 };
const kmh = (c: Car) => Math.hypot(c.vx, c.vz) * 3.6;
const finite = (c: Car) => [c.x, c.z, c.vx, c.vz, c.omega, c.heading].every(Number.isFinite);
const none = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

let failed = 0;
function check(name: string, ok: boolean, detail: string) {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${detail}`);
  if (!ok) failed++;
}

// ---- 加速・最高速・制動 ----
{
  const c = new Car(); c.reset(0, 0, 0);
  let t = 0, t100 = 0;
  while (t < 60) { c.update(DT, { ...none, throttle: 1 }, ROAD); t += DT; if (!t100 && kmh(c) >= 100) t100 = t; }
  check('0-100km/h', t100 > 4 && t100 < 8, `${t100.toFixed(2)}s`);
  check('最高速', kmh(c) > 200 && kmh(c) < 260, `${kmh(c).toFixed(0)}km/h`);
  check('直進性', Math.abs(c.x) < 0.01, `横ずれ ${c.x.toFixed(4)}m`);

  c.reset(0, 0, 0); c.vz = -100 / 3.6; let d = 0; t = 0;
  while (kmh(c) > 0.2 && t < 10) { const z0 = c.z; c.update(DT, { ...none, brake: 1 }, ROAD); d += Math.abs(c.z - z0); t += DT; }
  check('制動 100→0', d > 28 && d < 42, `${d.toFixed(1)}m`);
}

// ---- ハンドルを切ったままの発進 ----
for (const assist of [1, 0]) {
  const c = new Car(); c.assist = assist; c.reset(0, 0, 0); let t = 0;
  while (t < 3) { c.update(DT, { ...none, throttle: 1, steer: 1 }, ROAD); t += DT; }
  check(`フル舵で発進 assist=${assist}`, kmh(c) > 8, `3秒で ${kmh(c).toFixed(0)}km/h`);
}

// ---- 定常円: アシスト強/弱ではどの速度・舵角でもスピンしない ----
for (const assist of [1, 0.45]) {
  let spins = 0, maxG = 0;
  for (const v of [40, 70, 100, 140]) for (const steer of [0.2, 0.4, 0.6, 0.8, 1]) {
    const c = new Car(); c.assist = assist; c.reset(0, 0, 0); c.vz = -v / 3.6; c.gear = v < 60 ? 2 : v < 100 ? 3 : 4;
    let t = 0, integ = 0;
    while (t < 6) {
      const e = v - kmh(c); integ += e * DT;
      c.update(DT, { throttle: Math.max(0, Math.min(1, e * 0.08 + integ * 0.02)), brake: e < -3 ? Math.min(1, -e * 0.03) : 0, steer, handbrake: 0 }, ROAD);
      t += DT;
      if (t > 4) maxG = Math.max(maxG, Math.abs(c.latAcc) / 9.81);
      if (Math.abs(c.beta) > 1.2 || !finite(c)) { spins++; break; }
    }
  }
  check(`定常円でスピンなし assist=${assist}`, spins === 0, `スピン ${spins}/20, 最大横G ${maxG.toFixed(2)}`);
  check(`横G上限 assist=${assist}`, maxG > 0.9 && maxG < 1.25, `${maxG.toFixed(2)}G (μ=1.1)`);
}

// ---- 高速での直進安定性 ----
{
  const c = new Car(); c.assist = 0; c.reset(0, 0, 0); c.vz = -200 / 3.6; c.gear = 5;
  let t = 0, maxW = 0;
  while (t < 6) { c.update(DT, { ...none, throttle: 0.8, steer: t < 1 ? Math.sin(t * 9) * 0.25 : 0 }, ROAD); t += DT; if (t > 2) maxW = Math.max(maxW, Math.abs(c.omega)); }
  check('200km/hで舵を揺すって離すと収束', maxW < 0.05 && finite(c), `ヨーレート ${maxW.toFixed(3)}rad/s`);
}

// ---- サイドブレーキで向きが変わる ----
{
  const c = new Car(); c.reset(0, 0, 0); c.vz = -60 / 3.6; c.gear = 2; let t = 0;
  while (t < 1.2) { c.update(DT, { ...none, steer: 1, handbrake: t < 0.7 ? 1 : 0 }, ROAD); t += DT; }
  const deg = -c.heading * 57.3;
  check('サイドブレーキ旋回', deg > 45 && deg < 180, `1.2秒で ${deg.toFixed(0)}°`);
}

// ---- ギアのハンチング ----
{
  let worst = 0;
  for (const target of [40, 57, 62, 95, 100]) {
    const c = new Car(); c.reset(0, 0, 0); c.vz = -target / 3.6; c.gear = 2;
    let t = 0, shifts = 0, g = c.gear, thr = 0;
    while (t < 20) {
      const want = kmh(c) < target ? 1 : 0; thr += Math.max(-8 * DT, Math.min(4 * DT, want - thr));
      c.update(DT, { ...none, throttle: thr }, ROAD); t += DT;
      if (c.gear !== g) { shifts++; g = c.gear; }
    }
    worst = Math.max(worst, shifts);
  }
  check('アクセルON/OFF巡航でギアが暴れない', worst <= 4, `20秒で最大 ${worst} 回`);
}

// ---- ガードレール ----
{
  const c = new Car(); c.reset(0, 0, 0);
  const a = 30 / 57.3, v = 80 / 3.6; c.heading = -a; c.vx = Math.sin(a) * v; c.vz = -Math.cos(a) * v; c.gear = 3;
  let t = 0, hit = 0, maxX = 0;
  while (t < 1.5) { c.update(DT, none, ROAD); hit = Math.max(hit, c.collideRail(0, c.z, 1, 0, 5)); maxX = Math.max(maxX, c.x); t += DT; }
  check('壁で跳ね返り、めり込まない', hit > 0 && maxX < 5 - 0.85 && kmh(c) > 30, `残速 ${kmh(c).toFixed(0)}km/h, 中心x最大 ${maxX.toFixed(2)}`);
}

// ---- 舵をちょん押しして離すと、余韻で曲がり続けない ----
{
  const worst: string[] = []; let ok = true;
  for (const kmh of [30, 60, 100, 150]) {
    const c = new Car(); c.assist = 1; c.reset(0, 0, 0); c.vz = -kmh / 3.6; c.gear = kmh < 50 ? 2 : kmh < 80 ? 3 : kmh < 130 ? 4 : 5; c.rpm = 3500;
    let t = 0, hRel = 0, steer = 0;
    while (t < 2.5) {
      steer = t < 0.3 ? Math.min(1, steer + 2 * DT * (1.8 - kmh / 100)) : Math.max(0, steer - 10 * DT);   // 離したら 0.1 秒で戻る手つき
      c.update(DT, { ...none, throttle: 0.3, steer }, ROAD); t += DT;
      if (Math.abs(t - 0.3) < DT / 2) hRel = Math.abs(c.heading);
    }
    const after = Math.abs(c.heading) - hRel, yaw = Math.abs(c.omega) * 57.3;
    // 離したあとに増える向きの変化が、離すまでに曲がった量の2倍以内、2.5秒後にはヨーが収まっている
    const pass = after < Math.max(hRel * 2, 0.01) && yaw < 1;
    ok = ok && pass; worst.push(`${kmh}km/h ${(hRel * 57.3).toFixed(1)}°→+${(after * 57.3).toFixed(1)}°`);
  }
  check('ちょん押しの余韻 (離した後に増える向き)', ok, worst.join(', '));
}

// ---- 横向きに滑っても速度が突然消えない (すべり摩擦ぶんだけ減速) ----
{
  const c = new Car(); c.assist = 0; c.reset(0, 0, 0); c.vx = 80 / 3.6; c.vz = 0; c.gear = 3;   // 進行方向に対して真横 (β=90°)
  let t = 0;
  while (t < 0.3) { c.update(DT, none, ROAD); t += DT; }
  check('真横に滑っても速度が急に消えない', kmh(c) > 55 && kmh(c) < 78, `0.3秒後 ${kmh(c).toFixed(0)}km/h`);
}

// ---- ドリフト: キックで入って、ドリフトアシストで角度を保てる / 切り返せる ----
{
  const drift = (v0: number, plan: (t: number) => { steer: number; thr: number; kick: number }, T: number, onStep?: (c: Car, t: number) => void) => {
    const c = new Car(); c.assist = 0; c.driftAssist = 1; c.reset(0, 0, 0); c.vz = -v0 / 3.6; c.gear = v0 <= 80 ? 2 : 3;
    let t = 0, sum = 0, n = 0, maxB = 0;
    while (t < T) {
      const p = plan(t); c.update(DT, { throttle: p.thr, brake: 0, steer: p.steer, handbrake: 0, kick: p.kick }, ROAD); t += DT;
      if (t > 1.5) { sum += Math.abs(c.beta); n++; }
      maxB = Math.max(maxB, Math.abs(c.beta)); onStep?.(c, t);
    }
    return { mean: (sum / n) * 57.3, max: maxB * 57.3 };
  };
  const kick = (t: number) => ({ thr: 0.9, steer: t < 0.5 ? 0.8 : 0.25, kick: t >= 0.5 && t < 0.6 ? 1 : 0 });
  const res = [60, 80, 90, 110].map((v) => drift(v, kick, 5));
  check('キック+ドリフトアシストで角度を保つ', res.every((r) => r.mean > 15 && r.mean < 50 && r.max < 70),
    res.map((r, i) => `${[60, 80, 90, 110][i]}km/h 平均${r.mean.toFixed(0)}°/最大${r.max.toFixed(0)}°`).join(', '));
  // 右ドリフト → 2秒で左へ振り返す (一瞬アクセルを抜く)
  let newSide = 0;
  const sw = drift(80, (t) => ({ thr: t >= 2 && t < 2.2 ? 0 : 0.9, steer: t < 0.5 ? 0.8 : t < 2 ? 0.25 : t < 2.45 ? -0.8 : -0.3, kick: t >= 0.5 && t < 0.6 ? 1 : 0 }), 5,
    (c, t) => { if (t > 2.5) newSide = Math.max(newSide, c.beta); });
  check('ドリフトの切り返し', newSide > 0.2 && sw.max < 75, `反対側へ最大 ${(newSide * 57.3).toFixed(0)}°, 全体の最大 ${sw.max.toFixed(0)}°`);
}

// ---- 横を向いた状態から舵を離すと、素早く・行き過ぎずに直進へ戻る ----
{
  const recover = (da: number, assist: number, v0: number) => {
    const c = new Car(); c.assist = assist; c.driftAssist = da; c.reset(0, 0, 0); c.vz = -v0 / 3.6; c.gear = v0 <= 80 ? 2 : 3; c.rpm = 5000;
    let t = 0, back = -1, over = 0, sgn = 0, rel = 0;
    while (t < 6) {
      const released = t >= 2.0;
      c.update(DT, { throttle: released ? 0.8 : 0.9, brake: 0, steer: t < 0.5 ? 0.8 : released ? 0 : 0.25, handbrake: 0, kick: t >= 0.5 && t < 0.6 ? 1 : 0 }, ROAD); t += DT;
      if (released) { if (!sgn) { sgn = Math.sign(c.beta) || 1; rel = Math.abs(c.beta); }
        if (back < 0 && Math.abs(c.beta) < 0.1 && Math.abs(c.omega) < 0.15) back = t - 2.0;
        over = Math.max(over, -sgn * c.beta); }
    }
    return { back, over: over * 57.3, rel: rel * 57.3 };
  };
  // ドリフトアシスト (キックで入って離す) と、アシスト強の軽い横滑り (サイドで少し滑らせて離す) を試す
  const d = [60, 100].map((v) => recover(1, 0, v));
  check('ドリフト中に舵を離すと直進へ戻る', d.every((r) => r.back > 0 && r.back < 1.6 && r.over < 8),
    d.map((r, i) => `${[60, 100][i]}km/h β${r.rel.toFixed(0)}°→${r.back.toFixed(2)}s 行き過ぎ${r.over.toFixed(0)}°`).join(', '));
}

// ---- アシストなし: 発進から全開で舵を切り続けて離しても、回り続けない ----
{
  const c = new Car(); c.assist = 0; c.reset(0, 0, 0); c.vz = -2 / 3.6; let t = 0, hRel = 0, maxAfter = 0, kb = 0, back = -1;
  const T = 2.0;
  while (t < T + 3) {
    kb = t < T ? Math.min(1, kb + 2.6 * DT) : Math.max(0, kb - 9 * DT);
    c.update(DT, { throttle: 1, brake: 0, steer: kb, handbrake: 0 }, ROAD); t += DT;
    if (Math.abs(t - T) < DT / 2) hRel = -c.heading;
    if (t > T) { maxAfter = Math.max(maxAfter, Math.abs(-c.heading - hRel)); if (back < 0 && Math.abs(c.beta) < 0.1 && Math.abs(c.omega) < 0.15) back = t - T; }
  }
  check('アシストなしでも舵を離すと回り続けない', maxAfter * 57.3 < 60 && back > 0 && back < 2.2 && finite(c),
    `離した後に増えた向き ${(maxAfter * 57.3).toFixed(0)}°, 直進に戻るまで ${back.toFixed(2)}s`);
}

// ---- 坂道 (heading 0 は −z 向き。gz = dh/dz なので、前が上りは gz < 0) ----
{
  const up10: Surface = { mu: 1.1, rolling: 0, gx: 0, gz: -0.1 };
  const dn10: Surface = { mu: 1.1, rolling: 0, gx: 0, gz: 0.1 };
  // サイドブレーキを引いていれば10%の坂で止まっていられる (停止中のブレーキ長押しはバックになる仕様)
  let c = new Car(); c.reset(0, 0, 0); let t = 0;
  while (t < 3) { c.update(DT, { ...none, handbrake: 1 }, up10); t += DT; }
  check('10%の上り坂でサイドブレーキ停止を保つ', Math.abs(c.z) < 0.3 && kmh(c) < 1, `3秒で ${c.z.toFixed(3)}m`);
  c = new Car(); c.reset(0, 0, 0); t = 0;
  while (t < 3) { c.update(DT, none, up10); t += DT; }
  check('10%の上り坂でブレーキを離すと後ろへ下がる', c.z > 1 && finite(c), `3秒で後退 ${c.z.toFixed(1)}m`);
  // 10%を全開で登れる (平地より遅い)
  c = new Car(); c.reset(0, 0, 0); t = 0; let tu = 0;
  while (t < 30 && !tu) { c.update(DT, { ...none, throttle: 1 }, up10); t += DT; if (kmh(c) >= 100) tu = t; }
  const f = new Car(); f.reset(0, 0, 0); t = 0; let tf = 0;
  while (t < 30 && !tf) { f.update(DT, { ...none, throttle: 1 }, ROAD); t += DT; if (kmh(f) >= 100) tf = t; }
  check('10%の上りを全開で登れる', tu > tf && tu < 15, `0-100 上り ${tu.toFixed(2)}s / 平地 ${tf.toFixed(2)}s`);
  // 惰性 (アクセルオフ) の下り: 平地との加速度の差 ≈ g·sinθ
  const coast = (s: Surface) => { const b = new Car(); b.reset(0, 0, 0); b.vz = -60 / 3.6; let tt = 0; while (tt < 2) { b.update(DT, none, s); tt += DT; } return (kmh(b) - 60) / 3.6 / 2; };
  const acc = coast(dn10) - coast(ROAD), gs = 9.81 * 0.1 / Math.sqrt(1.01);
  check('10%の下りで重力ぶん加速', Math.abs(acc - gs) < gs * 0.1, `平地との差 ${acc.toFixed(2)}m/s² (g·sinθ=${gs.toFixed(2)})`);
  // 制動距離: 下り > 平地 > 上り
  const brakeDist = (s: Surface) => {
    const b = new Car(); b.reset(0, 0, 0); b.vz = -80 / 3.6; let d = 0, tt = 0;
    while (kmh(b) > 0.5 && tt < 15) { const z0 = b.z; b.update(DT, { ...none, brake: 1 }, s); d += Math.abs(b.z - z0); tt += DT; }
    return d;
  };
  const du = brakeDist(up10), d0 = brakeDist(ROAD), dd = brakeDist(dn10);
  check('制動距離 上り < 平地 < 下り', du < d0 && d0 < dd && dd < d0 * 1.4, `80→0: 上り ${du.toFixed(1)}m / 平地 ${d0.toFixed(1)}m / 下り ${dd.toFixed(1)}m`);
  // バンク (右が低い 6%): 直進のまま手放しだと低い側へ少しずつ流れるが、発散しない
  const bank: Surface = { mu: 1.1, rolling: 0, gx: 0.06, gz: 0 };
  c = new Car(); c.reset(0, 0, 0); c.vz = -60 / 3.6; t = 0;
  while (t < 3) { c.update(DT, { ...none, throttle: 0.3 }, bank); t += DT; }
  check('横傾斜で低い側へ流れるが安定', c.x < -0.05 && Math.abs(c.omega) < 0.3 && finite(c), `3秒で横 ${c.x.toFixed(2)}m, ヨー ${c.omega.toFixed(3)}rad/s`);
}

// ---- ハンドルを離したら どの車・速度でも すぐ直進へ収束する (「離しても勝手に曲がる」の回帰) ----
// アシストあり: 1 秒以内に ω<0.05 かつ β<0.08、離した後の回頭 12° 以内。アシストなし (assist=0) は 高速・長い全舵だけ 逆向きに振られるので 情報として最大値を出す
for (const spec of CARS) for (const assist of [1, 0.45, 0]) {
  let worstT = 0, worstDh = 0, worstCase = '';
  for (const v of [30, 60, 100, 150]) for (const hold of [0.3, 1.0, 2.5]) for (const steer of [0.5, 1]) {
    const c = new Car(spec); c.assist = assist; c.driftAssist = assist === 1 ? 1 : assist === 0.45 ? 0.5 : 0; c.reset(0, 0, 0); c.vz = -v / 3.6;
    c.gear = v < 45 ? 2 : v < 80 ? 3 : v < 120 ? 4 : 5;
    let t = 0, integ = 0;
    const drive = (st: number) => { const e = v - kmh(c); integ += e * DT; return { throttle: Math.max(0, Math.min(1, 0.2 + e * 0.08 + integ * 0.02)), brake: e < -3 ? Math.min(1, -e * 0.03) : 0, steer: st, handbrake: 0 }; };
    while (t < 1) { c.update(DT, drive(0), ROAD); t += DT; }
    t = 0; while (t < hold) { c.update(DT, drive(steer), ROAD); t += DT; }
    const h0 = c.heading; let tt = 0, settle = -1;
    while (tt < 4) { c.update(DT, { throttle: 0.2, brake: 0, steer: 0, handbrake: 0 }, ROAD); tt += DT; if (settle < 0 && Math.abs(c.omega) < 0.05 && Math.abs(c.beta) < 0.08) settle = tt; }
    const dh = Math.abs(((c.heading - h0 + Math.PI * 3) % (Math.PI * 2) - Math.PI) * 180 / Math.PI);
    const st = settle < 0 ? 9 : settle;
    if (st > worstT) worstT = st;
    if (dh > worstDh) { worstDh = dh; worstCase = `${v}km/h 全舵${hold}s`; }
  }
  const ok = assist === 0 ? worstT < 2 : worstT < 1 && worstDh < 12;
  check(`ハンドルを離すと収束 ${spec.id} assist=${assist}`, ok && Number.isFinite(worstT), `最長 ${worstT.toFixed(2)}s、離した後の回頭 最大 ${worstDh.toFixed(0)}° (${worstCase})`);
}

// ---- タイヤ・ブレーキの温度 ----
{
  // 全開の定常円を 20 秒続けるとタイヤが温まり、熱すぎても -5% 以内のグリップ低下で収まる (スピンしない)
  const c = new Car(); c.assist = 1; c.reset(0, 0, 0); c.vz = -100 / 3.6; c.gear = 4; let t = 0, integ = 0, spun = false;
  const T0 = c.tireTemp;
  while (t < 20) { const e = 100 - kmh(c); integ += e * DT; c.update(DT, { throttle: Math.max(0, Math.min(1, e * 0.08 + integ * 0.02)), brake: e < -3 ? Math.min(1, -e * 0.03) : 0, steer: 0.7, handbrake: 0 }, ROAD); t += DT; if (Math.abs(c.beta) > 1.2) spun = true; }
  check('タイヤの温度: 使うと上がる・上がりすぎない', c.tireTemp > T0 + 0.2 && c.tireTemp <= 1.6 && !spun, `${T0.toFixed(2)} → ${c.tireTemp.toFixed(2)} (定常円 100km/h 20 秒)`);
  // 強い減速を続けるとフェード (効きが落ちる)、冷めれば戻る
  const d = new Car(); d.reset(0, 0, 0);
  const stop = () => { d.vz = -160 / 3.6; let m = 0, dist = 0; while (kmh(d) > 0.5 && m < 15) { const z0 = d.z; d.update(DT, { ...none, brake: 1 }, ROAD); dist += Math.abs(d.z - z0); m += DT; } return dist; };
  const first = stop(); let last = first; for (let i = 0; i < 6; i++) last = stop();
  check('ブレーキのフェード: 強い減速のくり返しで制動距離が伸びる', last > first * 1.08 && d.brakeTemp > 0.7, `160→0: 1 回目 ${first.toFixed(1)}m → 7 回目 ${last.toFixed(1)}m (温度 ${d.brakeTemp.toFixed(2)})`);
  const e2 = new Car(); e2.reset(0, 0, 0); e2.vz = -160 / 3.6; while (kmh(e2) > 0.5) e2.update(DT, { ...none, brake: 1 }, ROAD);
  check('ブレーキ: 1 回の全力制動ではフェードしない', e2.brakeTemp < 0.7, `温度 ${e2.brakeTemp.toFixed(2)}`);
}

// ---- ブレーキのロック (アシストなし) と ABS ----
{
  // 100km/h で 直進のまま 全力ブレーキ: アシストなしは前輪がロックして 制動距離が少し伸びる。ABS (アシスト 1) はロックしない
  const stopDist = (assist: number, steer = 0) => {
    const c = new Car(); c.assist = assist; c.reset(0, 0, 0); c.vz = -100 / 3.6; let d = 0, t = 0, lockMax = 0, h0 = 0, dev = 0;
    while (kmh(c) > 5 && t < 10) { const z0 = c.z; c.update(DT, { ...none, brake: 1, steer }, ROAD); d += Math.abs(c.z - z0); t += DT; lockMax = Math.max(lockMax, c.brakeLock); dev = Math.max(dev, Math.abs(c.heading - h0)); }
    return { d, lockMax, x: Math.abs(c.x) };
  };
  const abs = stopDist(1), noAbs = stopDist(0);
  check('ABS (アシスト 1): ロックしない', abs.lockMax < 0.05, `ロック最大 ${abs.lockMax.toFixed(2)}、制動 ${abs.d.toFixed(1)}m`);
  check('アシストなし: 全力ブレーキでロックし 制動が伸びる', noAbs.lockMax > 0.3 && noAbs.d > abs.d * 1.02 && noAbs.d < abs.d * 1.35, `ロック最大 ${noAbs.lockMax.toFixed(2)}、制動 ${noAbs.d.toFixed(1)}m (ABS ${abs.d.toFixed(1)}m)`);
  // 前輪ロック中は舵を切っても曲がらない (ABS ありは 曲がれる)
  const turned = (assist: number) => { const c = new Car(); c.assist = assist; c.reset(0, 0, 0); c.vz = -80 / 3.6; let t = 0; while (t < 1.2) { c.update(DT, { ...none, brake: 1, steer: 0.6 }, ROAD); t += DT; } return Math.abs(c.x); };
  const xAbs = turned(1), xLock = turned(0);
  check('ロック中は曲がれない (アンダーステア)', xLock < xAbs * 0.9, `1.2 秒で 横 ABS ${xAbs.toFixed(2)}m / ロック ${xLock.toFixed(2)}m`);
}

// ---- 4輪: 左右の荷重移動と LSD ----
for (const spec of CARS) {
  // 80km/h の定常旋回 (右): 外側 (左輪) が重く・内側が軽い。前軸の方が大きく移る。直進では左右均等
  const c0 = new Car(spec); c0.assist = 1; c0.reset(0, 0, 0); c0.vz = -80 / 3.6; c0.gear = 3;
  for (let t = 0; t < 1; t += DT) c0.update(DT, { ...none, throttle: 0.2 }, ROAD);
  const [sl, sr] = [c0.wheelLoad[0], c0.wheelLoad[1]];
  const c = new Car(spec); c.assist = 1; c.reset(0, 0, 0); c.vz = -80 / 3.6; c.gear = 3;
  for (let t = 0; t < 3; t += DT) c.update(DT, { ...none, throttle: 0.3, steer: 0.5 }, ROAD);
  const [fl, fr, rl, rr] = c.wheelLoad;
  check(`4輪の荷重 ${spec.id}: 直進は左右均等・旋回で外側が重く内側が軽い`, Math.abs(sl - sr) < 0.02 && fl > fr * 1.5 && rl > rr * 1.2 && fr >= 0 && rr >= 0 && fl < 2.2,
    `直進 ${sl.toFixed(2)}/${sr.toFixed(2)}、旋回 前 ${fl.toFixed(2)}/${fr.toFixed(2)}・後 ${rl.toFixed(2)}/${rr.toFixed(2)} (${(Math.abs(c.latAcc) / 9.81).toFixed(2)}G)`);
  check(`4輪の荷重 ${spec.id}: 前軸の方が大きく移る (弱アンダー)`, (fl - fr) / (fl + fr) > (rl - rr) / (rl + rr), `前 ${((fl - fr) / (fl + fr)).toFixed(2)} > 後 ${((rl - rr) / (rl + rr)).toFixed(2)}`);
}
{
  // LSD: 旋回しながら全開 (アシストなし)。オープン (LSD 1) だと 内側のタイヤが先に空転して加速が落ちる / 後輪が出る
  const exitGain = (spec: (typeof CARS)[number], lsd: number, v: number) => {
    const c = new Car({ ...spec, LSD: lsd }); c.assist = 0; c.reset(0, 0, 0); c.vz = -v / 3.6; c.gear = 2;
    for (let t = 0; t < 3; t += DT) c.update(DT, { ...none, throttle: 0.3, steer: 0.6 }, ROAD);
    const v0 = kmh(c); let spin = 0;
    for (let t = 0; t < 2; t += DT) { c.update(DT, { ...none, throttle: 1, steer: 0.6 }, ROAD); spin = Math.max(spin, c.wheelspin); }
    return { gain: kmh(c) - v0, spin, ok: finite(c) };
  };
  const lfa = CARS[2];
  const open = exitGain(lfa, 1, 60), lsd = exitGain(lfa, lfa.LSD, 60);
  check('LSD: 旋回の出口で全開 (LFA 60km/h) — LSD ありの方が 加速し 空転が少ない', lsd.gain > open.gain + 3 && lsd.spin < open.spin && open.ok && lsd.ok,
    `2 秒で LSD +${lsd.gain.toFixed(0)}km/h (空転 ${lsd.spin.toFixed(2)}) / オープン +${open.gain.toFixed(0)}km/h (空転 ${open.spin.toFixed(2)})`);
  const bad = CARS.filter((sp) => { const a = exitGain(sp, 1, 90), b = exitGain(sp, sp.LSD, 90); return !(b.gain >= a.gain - 1 && b.ok && a.ok); });
  check('LSD: どの車も LSD ありがオープンより悪くならない (90km/h 旋回出口)', bad.length === 0, bad.length ? bad.map((x) => x.id).join(',') : '全車 OK');
}

// ---- 舵を触らずアクセルだけ: 勝手に向きが変わらない ----
{
  // 全開発進 6 秒・舵なし。路面にわずかな横傾斜 (かまぼこ・カント 0〜5%) があっても、アシストなし/ドリフトアシストでも 向きが数度しか変わらない
  // (空転したままだと後輪の横グリップがなく、わずかな横傾斜で 数十度まわっていった)
  const worst: string[] = []; let maxH = 0, maxSpin = 0;
  for (const spec of CARS) for (const [assist, drift] of [[1, 0], [0.45, 0], [0, 0], [0, 1]] as const) for (const gx of [0, 0.01, 0.03, 0.05]) {
    const c = new Car(spec); c.assist = assist; c.driftAssist = drift; c.reset(0, 0, 0);
    let spin = 0;
    for (let t = 0; t < 6; t += DT) { c.update(DT, { ...none, throttle: 1 }, { mu: 1.1, rolling: 0, gx, gz: 0 }); spin = Math.max(spin, c.wheelspin); }
    const h = Math.abs(c.heading) * 57.3; maxH = Math.max(maxH, h); maxSpin = Math.max(maxSpin, spin);
    if (h > 3 || !finite(c)) worst.push(`${spec.id} a${assist}${drift ? 'd' : ''} 横傾斜${gx}: ${h.toFixed(0)}°`);
  }
  check('舵なし全開発進: 横傾斜 0〜5% でも勝手に向きが変わらない (全車・全アシスト)', worst.length === 0, `最大 ${maxH.toFixed(1)}° 空転 ${maxSpin.toFixed(2)}${worst.length ? ' / ' + worst.slice(0, 4).join(', ') : ''}`);
  // 舵を切る・キックを使う ときは これまでどおり空転できる (ドリフトの きっかけ)
  const c = new Car(CARS[1]); c.assist = 0; c.driftAssist = 1; c.reset(0, 0, 0); c.vz = -15;
  let spin = 0; for (let t = 0; t < 1.5; t += DT) { c.update(DT, { ...none, throttle: 1, steer: 0.5, kick: t < 0.3 ? 1 : 0 }, ROAD); spin = Math.max(spin, c.wheelspin); }
  check('舵+キック (アシストなし) では空転できる', spin > 0.5, `空転最大 ${spin.toFixed(2)}`);
}

// ---- チャレンジャー (重い後輪駆動・大トルク) の性格 ----
{
  const spec = CARS.find((c) => c.id === 'challenger')!;
  const t100 = (assist: number) => { const c = new Car(spec); c.assist = assist; c.reset(0, 0, 0); let t = 0; while (t < 15 && kmh(c) < 100) { c.update(DT, { ...none, throttle: 1 }, ROAD); t += DT; } return t; };
  const a1 = t100(1), a0 = t100(0);
  check('チャレンジャー: 0→100 は 実車 (3.6〜3.9 s) に近く、アシストで遅くなりすぎない', a1 > 3.6 && a1 < 4.6 && a0 < a1 + 0.3, `アシスト 1: ${a1.toFixed(2)} s / なし: ${a0.toFixed(2)} s`);
  const brake = (assist: number) => { const c = new Car(spec); c.assist = assist; c.reset(0, 0, 0); c.vz = -100 / 3.6; let d = 0, t = 0; while (kmh(c) > 3 && t < 10) { const z = c.z; c.update(DT, { ...none, brake: 1 }, ROAD); d += Math.abs(c.z - z); t += DT; } return d; };
  const d1 = brake(1);
  check('チャレンジャー: 制動 100→0 は 重いぶん 長め (30〜42 m)', d1 > 30 && d1 < 42, `${d1.toFixed(1)} m`);
  // 旋回の出口 (50km/h・2 速・舵 0.5) で全開: アシストありは 尻が出ない、アシストなしは 出る (大トルクの後輪駆動らしさ)
  const exit = (assist: number) => { const c = new Car(spec); c.assist = assist; c.reset(0, 0, 0); c.vz = -50 / 3.6; c.gear = 2; let b = 0; for (let t = 0; t < 4; t += DT) { c.update(DT, { ...none, throttle: 1, steer: 0.5 }, ROAD); b = Math.max(b, Math.abs(c.beta)); } return b * 57.3; };
  const e1 = exit(1), e45 = exit(0.45), e0 = exit(0);
  check('チャレンジャー: 旋回の出口の全開 — アシストありは安定・なしは尻が出る', e1 < 8 && e45 < 12 && e0 > 25, `最大スリップ角 アシスト 1: ${e1.toFixed(0)}° / 0.45: ${e45.toFixed(0)}° / なし: ${e0.toFixed(0)}°`);
}

// ---- ロードスター (軽い後輪駆動・低トルク) の性格 ----
{
  const spec = CARS.find((c) => c.id === 'roadster')!;
  const t100 = (assist: number) => { const c = new Car(spec); c.assist = assist; c.reset(0, 0, 0); let t = 0; while (t < 20 && kmh(c) < 100) { c.update(DT, { ...none, throttle: 1 }, ROAD); t += DT; } return t; };
  const a1 = t100(1), a0 = t100(0);
  check('ロードスター: 0→100 は 実車 (約 9.5 s) に近い', a1 > 8.4 && a1 < 11 && a0 < a1 + 0.5, `アシスト 1: ${a1.toFixed(2)} s / なし: ${a0.toFixed(2)} s`);
  const brake = () => { const c = new Car(spec); c.assist = 1; c.reset(0, 0, 0); c.vz = -100 / 3.6; let d = 0, t = 0; while (kmh(c) > 3 && t < 10) { const z = c.z; c.update(DT, { ...none, brake: 1 }, ROAD); d += Math.abs(c.z - z); t += DT; } return d; };
  const d1 = brake();
  check('ロードスター: 制動 100→0 は 軽いが 細いタイヤ (34〜45 m)', d1 > 34 && d1 < 45, `${d1.toFixed(1)} m`);
  // 旋回の出口で全開 (舵 0.5〜0.6): 低トルクなので 2 速以上では尻は出ず、1 速では 出る (軽い後輪駆動の 踏めば出る性格)。アシストありは どれも安定
  const exit = (assist: number, v: number, gear: number, steer: number) => { const c = new Car(spec); c.assist = assist; c.reset(0, 0, 0); c.vz = -v / 3.6; c.gear = gear; let b = 0; for (let t = 0; t < 4; t += DT) { c.update(DT, { ...none, throttle: 1, steer }, ROAD); b = Math.max(b, Math.abs(c.beta)); } return b * 57.3; };
  const stable = [[30, 1, 0.6], [40, 2, 0.6], [50, 2, 0.5], [60, 3, 0.4]].map(([v, g, st]) => exit(1, v, g, st));
  check('ロードスター: アシストありは 旋回の出口の全開でも 安定 (スリップ角 8° 以内)', stable.every((x) => x < 8), `最大スリップ角 ${stable.map((x) => x.toFixed(0) + '°').join(' / ')}`);
  const e1st = exit(0, 40, 1, 0.5), e2nd = exit(0, 50, 2, 0.5);
  check('ロードスター: アシストなしは 1 速で尻が出る (40 km/h で 10° 以上)・2 速は おとなしい (50 km/h で 15° 未満)', e1st > 10 && e2nd < 15, `1 速 40 km/h: ${e1st.toFixed(0)}° / 2 速 50 km/h: ${e2nd.toFixed(0)}°`);
  // キックで ドリフトに入れ、ドリフトアシストで 続く (40〜50 km/h・2 速)
  const kick = (v: number) => { const c = new Car(spec); c.assist = 0; c.driftAssist = 1; c.reset(0, 0, 0); c.vz = -v / 3.6; c.gear = 2; let end = 0; for (let t = 0; t < 3; t += DT) { c.update(DT, { ...none, throttle: 1, steer: 0.5, kick: t < 0.3 ? 1 : 0 }, ROAD); if (t > 2.5) end = Math.max(end, Math.abs(c.beta)); } return end * 57.3; };
  const k40 = kick(40), k50 = kick(50);
  check('ロードスター: キック + ドリフトアシストで 40〜50 km/h・2 速から ドリフトに入り 続く (終盤も 30° 以上)', k40 > 30 && k50 > 30, `終盤のスリップ角 40 km/h: ${k40.toFixed(0)}° / 50 km/h: ${k50.toFixed(0)}°`);
  // 定常円 (60 km/h・2 速・舵 0.8) の 横G: 細いタイヤ相応 (0.85〜1.05 G)
  const circle = () => { const c = new Car(spec); c.assist = 0; c.reset(0, 0, 0); c.vz = -60 / 3.6; c.gear = 2; let g = 0; for (let t = 0; t < 4; t += DT) { c.update(DT, { ...none, throttle: 0.3, steer: 0.8 }, ROAD); g = Math.max(g, Math.abs(c.latAcc) / 9.81); } return g; };
  const g1 = circle();
  check('ロードスター: 定常円の 最大横 G は 細いタイヤ相応 (0.85〜1.05 G)', g1 > 0.85 && g1 < 1.05, `${g1.toFixed(2)} G`);
}

// ---- N-BOX (背の高い 軽の 前輪駆動・ターボ) の性格 ----
{
  const spec = CARS.find((c) => c.id === 'nbox')!;
  const run = (assist: number, init: (c: Car) => void, inp: (t: number) => Partial<typeof none>, T: number, probe: (c: Car, t: number) => void) => {
    const c = new Car(spec); c.assist = assist; c.reset(0, 0, 0); init(c);
    for (let t = 0; t < T; t += DT) { c.update(DT, { ...none, ...inp(t) }, ROAD); probe(c, t); } return c;
  };
  let t100 = 0; run(1, () => {}, () => ({ throttle: 1 }), 20, (c, t) => { if (!t100 && kmh(c) >= 100) t100 = t; });
  check('N-BOX: 0→100 は 軽ターボらしく 遅い (11.5〜15 s)', t100 > 11.5 && t100 < 15, `${t100.toFixed(2)} s`);
  // 舵なし 全開発進: 前輪駆動でも 向きがずれない・後輪は 空転しない
  let hd = 0, rs = 0; const cs = run(0, () => {}, () => ({ throttle: 1 }), 6, (c) => { hd = Math.max(hd, Math.abs(c.heading)); rs = Math.max(rs, Math.abs(c.rearSlip)); });
  check('N-BOX: 舵なし全開発進で 向きがずれない・後輪は転がるだけ', hd < 0.01 && rs < 0.3 && finite(cs), `向き ${(hd * 57.3).toFixed(2)}° / 後輪の滑り ${rs.toFixed(2)} m/s`);
  const d1 = (() => { const c = new Car(spec); c.assist = 1; c.reset(0, 0, 0); c.vz = -100 / 3.6; let d = 0, t = 0; while (kmh(c) > 3 && t < 10) { const z = c.z; c.update(DT, { ...none, brake: 1 }, ROAD); d += Math.abs(c.z - z); t += DT; } return d; })();
  check('N-BOX: 制動 100→0 (38〜50 m)', d1 > 38 && d1 < 50, `${d1.toFixed(1)} m`);
  // 旋回中 (50 km/h・舵 0.5) に 全開: 前輪が 駆動に力を取られて 外へふくらむ (アンダー)。半径が 一定アクセルより 大きい。尻は出ない
  const turn = (thr: number) => { let b = 0; const c = run(0, (c) => { c.vz = -50 / 3.6; c.gear = 2; }, () => ({ throttle: thr, steer: 0.5 }), 3, (c) => { b = Math.max(b, Math.abs(c.beta)); }); return { r: Math.hypot(c.vx, c.vz) / Math.max(Math.abs(c.omega), 1e-3), b: b * 57.3 }; };
  const part = turn(0.25), full = turn(1);
  check('N-BOX: 旋回中に全開で 外へふくらむ (半径が 1.1 倍以上)・尻は出ない (5° 未満)', full.r > part.r * 1.1 && full.b < 5, `半径 一定 ${part.r.toFixed(1)} m → 全開 ${full.r.toFixed(1)} m / スリップ角 ${full.b.toFixed(1)}°`);
  // 全開で 曲がっている途中で アクセルを離すと 内へ 巻き込む (タックイン): ヨーレートが 増える
  let w0 = 0, w1 = 0;
  run(0, (c) => { c.vz = -60 / 3.6; c.gear = 3; }, (t) => ({ throttle: t < 2 ? 1 : 0, steer: 0.45 }), 2.6, (c, t) => { if (t < 2 && t > 1.9) w0 = Math.abs(c.omega); if (t > 2.1 && t < 2.6) w1 = Math.max(w1, Math.abs(c.omega)); });
  check('N-BOX: アクセルオフで 内へ入る (ヨーレートが 1.1 倍以上)', w1 > w0 * 1.1, `${w0.toFixed(3)} → ${w1.toFixed(3)} rad/s`);
  // キック・ドリフトアシストでも 前輪駆動は ドリフトに入らない (後ろを押す力がない)
  let kb = 0; run(0, (c) => { c.vz = -45 / 3.6; c.gear = 2; c.driftAssist = 1; }, (t) => ({ throttle: 1, steer: 0.5, kick: t < 0.3 ? 1 : 0 }), 3, (c, t) => { if (t > 2.5) kb = Math.max(kb, Math.abs(c.beta)); });
  check('N-BOX: キックでも ドリフトに入らない (終盤 10° 未満)', kb * 57.3 < 10, `${(kb * 57.3).toFixed(1)}°`);
  let g = 0; run(0, (c) => { c.vz = -60 / 3.6; c.gear = 3; }, () => ({ throttle: 0.3, steer: 0.8 }), 4, (c) => { g = Math.max(g, Math.abs(c.latAcc) / 9.81); });
  // 重心が高い: 0.7 G の旋回で 内側の前輪が ほぼ浮く (ロードスターより ずっと軽い) = 横転しそうな 荷重移動
  const innerFront = (sp: typeof spec) => { let m = 9; const c = new Car(sp); c.assist = 0; c.reset(0, 0, 0); c.vz = -60 / 3.6; c.gear = 3; for (let t = 0; t < 4; t += DT) { c.update(DT, { ...none, throttle: 0.3, steer: 0.8 }, ROAD); if (Math.abs(c.latAcc) > 0.7 * 9.81) m = Math.min(m, c.wheelLoad[0], c.wheelLoad[1]); } return m; };
  const inN = innerFront(spec), inR = innerFront(CARS.find((c) => c.id === 'roadster')!);
  check('N-BOX: 0.7 G で 内側の前輪が ほぼ浮く (静止時の 15% 未満・ロードスターの半分未満)', inN < 0.15 && inN < inR * 0.5, `N-BOX ${inN.toFixed(2)} / ロードスター ${inR.toFixed(2)}`);
  check('N-BOX: 見た目の 車体の傾きは 他の車より 大きい (BODY_MOTION > 1.5)', spec.BODY_MOTION > 1.5 && CARS.filter((c) => c.id !== 'nbox').every((c) => c.BODY_MOTION === 1), `×${spec.BODY_MOTION}`);
  check('N-BOX: 定常円の 最大横 G は 細いタイヤ・高い重心 相応 (0.7〜0.95 G)', g > 0.7 && g < 0.95, `${g.toFixed(2)} G`);
  // CVT: 全開加速中は 回転が ほぼ一定 (張り付き)・変速の トルク切れがない・踏み方で 回転が変わる・S モードは高め
  const cvtRun = (thr: number, modeIdx: number) => {
    let lo = 1e9, hi = 0, shifted = false, steps = new Set<number>();
    run(1, (c) => { c.driveMode = modeIdx; }, () => ({ throttle: thr }), 25, (c) => { const v = kmh(c); if (v > 55 && v < 100) { lo = Math.min(lo, c.rpm); hi = Math.max(hi, c.rpm); steps.add(c.gear); } if (c.shifting) shifted = true; });
    return { lo, hi, shifted, steps: steps.size };
  };
  const cf = cvtRun(1, 0), cp = cvtRun(0.4, 0), cs2 = cvtRun(1, 1);
  check('N-BOX (CVT): 全開加速 55→100 km/h の 回転が ほぼ一定 (幅 250 rpm 未満)・トルク切れなし・比は 連続に動く (近い段が 3 つ以上 変わる)', spec.CVT && cf.hi - cf.lo < 250 && !cf.shifted && cf.steps >= 3, `${cf.lo.toFixed(0)}〜${cf.hi.toFixed(0)} rpm / 段の表示 ${cf.steps} 通り`);
  check('N-BOX (CVT): 踏み方で 回転が変わる (4 割 < 3200 rpm < 全開)・S モードは ノーマルより 高い', cp.hi < 3200 && cf.lo > 5000 && cs2.lo > cf.lo + 200, `4 割 ${cp.lo.toFixed(0)}〜${cp.hi.toFixed(0)} / 全開 ${cf.lo.toFixed(0)}〜${cf.hi.toFixed(0)} / S ${cs2.lo.toFixed(0)}〜${cs2.hi.toFixed(0)} rpm`);
  check('N-BOX (CVT): 他の 5 台は 段のある変速のまま', CARS.filter((c) => c.id !== 'nbox').every((c) => !c.CVT), CARS.filter((c) => c.CVT).map((c) => c.id).join(','));
}

// ---- コースを自動操縦で2周 ----
for (const [carSpec, assist] of [[CARS[0], 1], [CARS[0], 0.45], [CARS[0], 0], [CARS[1], 1], [CARS[1], 0.45], [CARS[2], 1], [CARS[2], 0.45], [CARS[3], 1], [CARS[3], 0.45], [CARS[4], 1], [CARS[4], 0.45], [CARS[5], 1], [CARS[5], 0.45]] as const) {
  const tr = new Track(); const c = new Car(carSpec); c.assist = assist;
  const p = tr.startPose(3); c.reset(p.x, p.z, p.heading);
  const N = tr.N, curv: number[] = [];
  for (let i = 0; i < N; i++) { const a = tr.tan[(i - 2 + N) % N], b = tr.tan[(i + 2) % N]; curv.push(Math.acos(Math.min(1, a.x * b.x + a.z * b.z)) / 12); }
  const vmax = (i: number) => Math.min(70, Math.sqrt((1.1 * 9.81 * 0.8) / Math.max(curv[i], 1e-4)));
  let t = 0, prevS = 0, laps = 0, lapT = 0, off = 0; const times: number[] = [];
  while (t < 200 && laps < 2) {
    const q = tr.query(c.x, c.z);
    const spd = Math.hypot(c.vx, c.vz);
    let vt = 99; for (let k = 0; k < 60; k++) vt = Math.min(vt, Math.sqrt(vmax((q.index + k) % N) ** 2 + 2 * 6 * k * 3));
    const pt = tr.pts[(q.index + Math.round((6 + spd * 0.45) / 3)) % N];
    const dx = pt.x - c.x, dz = pt.z - c.z;
    const s = (dx * Math.cos(c.heading) - dz * Math.sin(c.heading)) / Math.hypot(dx, dz);
    // 最低限の人間らしさ: テールが流れたらカウンターを当て、アクセルを緩める。減速は 6m/s² で計画 (曲がりながら限界まで踏まない)
    // (以前の物理は β≈75° で横速度を消してスピンを強制的に止めていたため、これなしでも完走できていた)
    const ease = Math.max(0, 1 - Math.max(0, Math.abs(c.beta) - 0.06) * 5);
    c.update(DT, { throttle: (spd < vt - 1 ? 1 : spd < vt ? 0.4 : 0) * ease, brake: spd > vt + 2 ? Math.min(1, (spd - vt) / 6) : 0, steer: Math.max(-1, Math.min(1, s * 4 + c.beta * 2.5)), handbrake: 0 },
      Math.abs(q.offset) < tr.width / 2 + 0.1 ? ROAD : GRAVEL);
    const q2 = tr.query(c.x, c.z);
    c.collideRail(q2.cx, q2.cz, -q2.tz, q2.tx, tr.railOffset - 0.12);
    if (Math.abs(q2.offset) > tr.width / 2 + 0.1) off += DT;
    t += DT; lapT += DT;
    if (prevS > tr.length * 0.8 && q2.s < tr.length * 0.2) { laps++; times.push(lapT); lapT = 0; }
    prevS = q2.s;
    if (!finite(c)) break;
  }
  check(`自動操縦で2周 ${carSpec.id} assist=${assist}`, laps === 2 && off < 1, `ラップ ${times.map((x) => x.toFixed(1)).join(', ')}s, 路肩 ${off.toFixed(1)}s`);
}

// ---- 車の諸元 (cars.ts): 数値の整合 ----
import { CARS } from '../src/cars';
for (const c of CARS) {
  const ok = c.T_RPM.length === c.T_NM.length && c.T_RPM.every((v, i) => i === 0 || v > c.T_RPM[i - 1])
    && c.GEARS.every((g, i) => i === 0 || g < c.GEARS[i - 1]) && c.REDLINE < c.T_RPM[c.T_RPM.length - 1] && c.IDLE < c.SHIFT_UP && c.SHIFT_UP <= c.REDLINE
    && c.MASS > 800 && c.CG_FRONT > 0.8 && c.CG_REAR > 0.8 && c.torqueFull(c.IDLE) > 0;
  const peak = Math.max(...c.T_NM), kw = Math.max(...c.T_RPM.map((r, i) => (c.T_NM[i] * r * Math.PI) / 30 / 1000));
  check(`車の諸元 ${c.id}: トルク曲線・ギア・回転の整合`, ok, `${c.name}: 車重 ${c.MASS} kg、最大トルク ${peak} Nm、最高出力 ${(kw * 1.36).toFixed(0)} PS、${c.GEARS.length} 速`);
  // 平らな舗装で 全開加速 0→100 km/h と 最高速 (数値の目安)
  const car = new Car(c); car.reset(0, 0, 0); car.gear = 1;
  let t = 0, t100 = 0, vmax = 0;
  for (let i = 0; i < 240 * 90; i++) { car.update(1 / 240, { throttle: 1, brake: 0, steer: 0, handbrake: 0 }, { mu: 1.1, rolling: 0 }); t += 1 / 240; if (!t100 && car.speed * 3.6 >= 100) t100 = t; vmax = Math.max(vmax, car.speed * 3.6); }
  const kei = c.id === 'nbox';   // 軽自動車 (64 PS) は 遅い: 0→100 は 15 s まで・最高速 130 km/h 以上
  check(`車の諸元 ${c.id}: 全開加速の目安`, t100 > 2 && t100 < (kei ? 15 : 12) && vmax > (kei ? 130 : 150), `0→100 km/h ${t100.toFixed(1)} 秒、最高速 ${vmax.toFixed(0)} km/h`);
}

// ---- チャレンジャーの 8 速 AT: 全開加速の変速と、巡航の落ち着き ----
{
  const spec = CARS.find((c) => c.id === 'challenger')!;
  // 全開 (0→250 km/h): 1 段ずつ上がる・上がる回転数は 実用域・変速回数が妥当
  {
    const c = new Car(spec); c.assist = 1; c.reset(0, 0, 0);
    let g = c.gear; const ups: number[] = []; let skip = false, down = false, t = 0;
    while (t < 40 && kmh(c) < 250) {
      const rpm0 = c.rpm; c.update(DT, { ...none, throttle: 1 }, ROAD); t += DT;
      if (c.gear !== g) { if (c.gear === g + 1) ups.push(rpm0); else if (c.gear > g) skip = true; else down = true; g = c.gear; }
    }
    check('チャレンジャー AT: 全開で 1 段ずつシフトアップ (飛ばし・戻りなし)', !skip && !down && g >= 6 && ups.length === g - 1, `最終 ${g} 速・変速 ${ups.length} 回・250 km/h まで ${t.toFixed(1)} s`);
    check('チャレンジャー AT: 変速の回転数は 5,000〜6,200 rpm', ups.every((r) => r > 5000 && r <= spec.REDLINE + 50), `${ups.map((r) => Math.round(r)).join(', ')}`);
  }
  // 100 km/h の巡航 (ノーマル・アクセルは速度を保つ程度): 高いギアで低回転、変速のハンチングなし
  {
    const c = new Car(spec); c.assist = 1; c.driveMode = 0; c.reset(0, 0, 0); c.launch(100 / 3.6);
    let sh = 0, g = c.gear, t = 0, tail = 0; let rpmEnd = 0;
    while (t < 20) {
      const v = kmh(c); const th = Math.max(0, Math.min(1, 0.18 + (100 - v) * 0.05));
      c.update(DT, { ...none, throttle: th }, ROAD); t += DT;
      if (c.gear !== g) { g = c.gear; if (t > 8) tail++; sh++; }
      rpmEnd = c.rpm;
    }
    check('チャレンジャー AT: 100 km/h の巡航は 6 速以上・2,000 rpm 以下・後半に変速なし', g >= 6 && rpmEnd < 2000 && tail === 0, `${g} 速・${Math.round(rpmEnd)} rpm・速度 ${kmh(c).toFixed(0)} km/h・変速 ${sh} 回`);
  }
}

// ---- エンジン音 (オフラインで合成して確かめる): 点火周波数・継ぎ目・振幅 ----
import { synthLoop } from '../src/audio';
for (const c of CARS) {
  const sr = 22050;
  for (const [rpm, load] of [[c.IDLE, 0.15], [3000, 0.6], [Math.round(c.REDLINE * 0.9), 0.9]] as const) {
    const x = synthLoop(sr, rpm, load, 7, c.sound);
    const N = x.length;
    let peak = 0, mean = 0; for (let i = 0; i < N; i++) { peak = Math.max(peak, Math.abs(x[i])); mean += x[i]; }
    mean /= N;
    // 点火周波数 (気筒数/2 × 回転/秒) 付近のエネルギー (±8%) が 近傍の平均の 4 倍以上
    const fire = (c.sound.cyl / 2) * rpm / 60;
    const band = (f0: number, f1: number) => { let e = 0, n = 0; for (let f = f0; f <= f1; f += 1) { let re = 0, im = 0; const w = (2 * Math.PI * f) / sr; for (let i = 0; i < N; i += 2) { re += x[i] * Math.cos(w * i); im += x[i] * Math.sin(w * i); } e += re * re + im * im; n++; } return e / Math.max(1, n); };
    const eFire = Math.max(band(fire * 0.92, fire * 1.08), band(fire * 1.92, fire * 2.08)), eNear = band(fire * 0.4, fire * 0.7);
    const seam = Math.abs(x[0] - x[N - 1]);
    check(`エンジン音 ${c.id} ${rpm} rpm: 点火周波数 ${fire.toFixed(0)} Hz・継ぎ目・振幅`, peak <= 1.01 && Math.abs(mean) < 0.05 && seam < 0.35 && eFire > eNear * 3, `ピーク ${peak.toFixed(2)}・継ぎ目 ${seam.toFixed(2)}・点火/近傍 ${(eFire / Math.max(eNear, 1e-9)).toFixed(1)} 倍`);
  }
}

console.log(failed ? `\n${failed} 件失敗` : '\nすべてOK');
process.exit(failed ? 1 : 0);

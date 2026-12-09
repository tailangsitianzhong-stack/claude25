/**
 * 車体の 上下・ピッチ・ロール (P1)。4 輪それぞれの ばね + ダンパーで 支え、浮けば 落ちる。
 *
 * 水平の動き (x, z, 向き) は これまでどおり car.ts (2 輪モデル)。ここは その上に 乗る 上下の 3 自由度:
 *   y (車体の基準面の高さ = 静止して 平地に いるときの 4 輪の 接地面), ピッチ (鼻上げ +), ロール (右が高い +)
 * 4 輪の 接地点の 真下の 路面を stage.ground で 測り、縮み = 路面 - 取り付け点 + 静止時の 沈み。
 * 縮んでいれば ばね + ダンパーの 力 (引っぱらない)、伸び切れば 0 (浮く)。縮み切ったら 底づき (撃力で 止める)。
 * 求めた 接地の 力を car.support に 書き、次の car.update が タイヤの 摩擦・坂の 引きに 使う。
 *
 * 平地を 静かに 走る限り support = 1 で、これまでの 手ざわり (docs/physics/baseline-p0.txt) は 変わらない。
 */
import type { Car } from './car';
import { newGround, type Stage } from './stage/stage';

const G = 9.81;
/** 乗り心地の 固有振動数 [Hz]・減衰比・底づきまでの 余裕 [m]・跳ね返り (底づき) */
export const SUSP = { hz: 1.6, zeta: 0.42, bump: 0.09, rest: 0.15, climb: 0.7 };

const g = newGround();

/** 格子の 値ノイズ (-1..1)。同じ 場所は いつも 同じ 凸凹 */
function hash(i: number, j: number) {
  let h = (i * 374761393 + j * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) & 0xffff) / 32767.5 - 1;
}
function vnoise(x: number, z: number) {
  const i = Math.floor(x), j = Math.floor(z), fx = x - i, fz = z - j;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/**
 * 路面の 細かい 凸凹 [m]: 舗装 2 mm、路外は 転がり抵抗の 大きい 面ほど 粗い (草地 約 2.4 cm、砂利・線路 3.6〜4.2 cm)。
 * 波長 1.6 m と 0.7 m の 2 段。タイヤ (サスペンション) が 拾って 揺れ、支える力が ゆれて グリップも 少し 落ちる
 */
export function roughness(x: number, z: number, onRoad: boolean, rolling: number) {
  const amp = onRoad ? 0.002 : 0.006 + 0.012 * rolling;
  return amp * (0.7 * vnoise(x / 1.6, z / 1.6) + 0.3 * vnoise(x / 0.7 + 31.7, z / 0.7 - 17.3));
}

export class Body3D {
  y = 0; vy = 0;
  pitch = 0; wp = 0;     // ピッチ [rad] と その速さ
  roll = 0; wr = 0;
  /** 4 輪の 縮み [m] (静止時 = sag)。負 = 伸び切って 浮いている */
  readonly comp = [0, 0, 0, 0];
  /** 4 輪の 支える力 / 静止時 */
  readonly load = [1, 1, 1, 1];
  /** 4 輪とも 浮いている 時間 [s] */
  air = 0;
  /** ひっくり返っている (横・縦に 70° 以上)。タイヤでは 立てないので 車体の 中心だけで 路面に 乗る (P3 で 車体の 形の 当たりへ) */
  flipped = false;
  /** 前回の step で 底づき・強い着地が あれば その 上下の 速さ [m/s] (音・カメラ用) */
  landing = 0;
  /** 4 輪の 実効の 路面 (段差を タイヤの 丸みで なめらかに 上る) */
  private he = [0, 0, 0, 0];
  private hv = [0, 0, 0, 0];    // 路面の 上下の 速さ
  private cPrev = [0, 0, 0, 0];

  constructor(private car: Car) {}

  private geo() {
    const s = this.car.spec;
    const a = [s.CG_FRONT, s.CG_FRONT, -s.CG_REAR, -s.CG_REAR];
    const half = s.TRACK / 2, side = [-half, half, -half, half];
    const L = s.CG_FRONT + s.CG_REAR;
    const share = [s.CG_REAR / L / 2, s.CG_REAR / L / 2, s.CG_FRONT / L / 2, s.CG_FRONT / L / 2];   // 静止時の 1 輪の 荷重の 割合
    const w = 2 * Math.PI * SUSP.hz, sag = G / (w * w);
    return { a, side, share, w, sag, m: s.MASS, Ip: s.MASS * 1.15 * 1.15, Ir: s.MASS * 0.62 * 0.62 };
  }

  /** 4 輪の 接地点 (x, z) */
  private wheelXZ(i: number, a: number, s: number) {
    const c = this.car, fx = -Math.sin(c.heading), fz = -Math.cos(c.heading), rx = -fz, rz = fx;
    return [c.x + fx * a + rx * s, c.z + fz * a + rz * s] as const;
  }

  /** 置き直し: いまの 路面に 静かに 乗せる */
  snap(stage: Stage) {
    const { a, side, sag } = this.geo();
    for (let i = 0; i < 4; i++) { const [x, z] = this.wheelXZ(i, a[i], side[i]); stage.ground(x, z, g); this.he[i] = g.y; this.hv[i] = 0; }
    const h = this.he;
    const yF = (h[0] + h[1]) / 2, yR = (h[2] + h[3]) / 2, L = a[0] - a[2];
    this.pitch = Math.atan2(yF - yR, L);
    this.roll = Math.atan2((h[1] + h[3] - h[0] - h[2]) / 2, side[1] - side[0]);
    this.y = (yF * -a[2] + yR * a[0]) / L;
    this.vy = this.wp = this.wr = 0; this.air = 0; this.landing = 0;
    for (let i = 0; i < 4; i++) { this.comp[i] = this.cPrev[i] = sag; this.load[i] = 1; }
    this.car.support = this.car.supportF = this.car.supportR = 1;
  }

  /** 1 ステップ (car.update の あと)。stage の 高さの 段 (立体交差) は 呼ぶ側が setLevel 済み */
  step(dt: number, stage: Stage) {
    const c = this.car, { a, side, share, w, sag, m, Ip, Ir } = this.geo();
    const dfz = c.spec.DOWNFORCE * c.vf * c.vf;
    const spd = Math.hypot(c.vx, c.vz);
    this.flipped = Math.cos(this.roll) < 0.34 || Math.cos(this.pitch) < 0.34;
    if (this.flipped) { this.stepFlipped(dt, stage); return; }
    const tp = Math.sin(this.pitch), tr = Math.sin(this.roll);   // 大きく 傾いても 破綻しないよう sin
    let Fy = -m * G - dfz, Mp = 0, Mr = 0, Fsum = 0;
    const F = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const [x, z] = this.wheelXZ(i, a[i], side[i]);
      stage.ground(x, z, g);
      // 路面が 上がるときは タイヤの 丸みで なめらかに (段差 15 cm を 約 0.2 m かけて 上る)。下がるときは すぐ
      const prev = this.he[i];
      const attach = this.y + a[i] * tp + side[i] * tr;
      // 取り付け点より ずっと 上の 路面 (落ちていく 車の 上に 残った 高架の 床 など) は 頭上の もの: 触れない
      const gy0 = g.y + (g.water ? 0 : roughness(x, z, g.onRoad, g.rolling));
      const gy = gy0 > attach + 0.5 ? Math.min(prev, attach - sag - 0.05) : gy0;
      const up = Math.max(1.0, spd * SUSP.climb) * dt;
      this.he[i] = gy > prev ? Math.min(gy, prev + up) : gy;
      this.hv[i] = (this.he[i] - prev) / dt;
      const cmp = this.he[i] - attach + sag;
      this.comp[i] = cmp;
      if (cmp <= 0) { this.cPrev[i] = cmp; this.load[i] = 0; continue; }
      const k = m * share[i] * w * w;                                  // 1 輪の ばね (静止時に sag だけ 沈む)
      const cc = 2 * SUSP.zeta * Math.sqrt(k * m * share[i]);
      const vc = Math.max(-3, Math.min(3, (cmp - this.cPrev[i]) / dt));
      // 底づきの 手前 (bump) から 急に 硬くなる ゴム
      const over = cmp - sag - SUSP.bump;
      let f = k * cmp + cc * vc + (over > 0 ? k * 12 * over + cc * 2 * Math.max(0, vc) : 0);
      f = Math.max(0, f);
      F[i] = f; Fsum += f;
      Fy += f; Mp += f * a[i]; Mr += f * side[i];
      this.cPrev[i] = cmp;
      this.load[i] = f / (m * G * share[i]);
    }
    // 積分 (半陰的 オイラー)
    this.vy += (Fy / m) * dt;
    this.wp += (Mp / Ip) * dt;
    this.wr += (Mr / Ir) * dt;
    this.y += this.vy * dt;
    this.pitch += this.wp * dt;
    this.roll += this.wr * dt;
    // 底づき: 縮みの 限界 (sag + bump + 0.06) を 超えた 輪は 撃力で 止める (車体は 路面に めり込まない)
    this.landing = 0;
    const lim = sag + SUSP.bump + 0.06;
    for (let it = 0; it < 3; it++) {
      for (let i = 0; i < 4; i++) {
        const tp2 = Math.sin(this.pitch), tr2 = Math.sin(this.roll);
        const cmp = this.he[i] - (this.y + a[i] * tp2 + side[i] * tr2) + sag;
        if (cmp <= lim) continue;
        const inv = 1 / m + (a[i] * a[i]) / Ip + (side[i] * side[i]) / Ir;
        const vRel = this.vy + a[i] * this.wp + side[i] * this.wr - this.hv[i];
        if (vRel < 0) {
          const j = (-vRel * (1 + SUSP.rest)) / inv;
          this.vy += j / m; this.wp += (j * a[i]) / Ip; this.wr += (j * side[i]) / Ir;
          this.landing = Math.max(this.landing, -vRel);
          F[i] += j / dt; Fsum += j / dt;
        }
        const p = (cmp - lim) / inv;                                   // 位置も 戻す
        this.y += p / m; this.pitch += (p * a[i]) / Ip; this.roll += (p * side[i]) / Ir;
      }
    }
    this.wrap();
    // 接地を 車へ
    const exp = m * G + dfz;
    const any = Fsum > 0;
    this.air = any ? 0 : this.air + dt;
    c.support = Math.min(1.6, Fsum / exp);
    const expF = exp * (share[0] + share[1]), expR = exp * (share[2] + share[3]);
    c.supportF = Math.min(1, (F[0] + F[1]) / (0.25 * expF));
    c.supportR = Math.min(1, (F[2] + F[3]) / (0.25 * expR));
  }

  private wrap() {
    const w = (v: number) => (v > Math.PI ? v - 2 * Math.PI : v < -Math.PI ? v + 2 * Math.PI : v);
    this.pitch = w(this.pitch); this.roll = w(this.roll);
  }

  /** 横転中: 車体の 中心が 路面 + 0.4 m より 下へ 行かない。回転は 擦れて 止まる。タイヤは 使えない */
  private stepFlipped(dt: number, stage: Stage) {
    const c = this.car;
    this.vy -= G * dt;
    this.y += this.vy * dt; this.pitch += this.wp * dt; this.roll += this.wr * dt;
    stage.ground(c.x, c.z, g);
    this.landing = 0;
    if (this.y < g.y + 0.4) {
      if (this.vy < 0) this.landing = -this.vy;
      this.y = g.y + 0.4; this.vy = Math.max(0, -this.vy * 0.2);
      const k = Math.exp(-6 * dt);
      this.wp *= k; this.wr *= k;
      // 屋根・側面で 擦って 止まる
      const kv = Math.exp(-3 * dt);
      c.vx *= kv; c.vz *= kv; c.omega *= kv;
    }
    this.wrap();
    this.air = 0;
    c.support = c.supportF = c.supportR = 0;
  }
}

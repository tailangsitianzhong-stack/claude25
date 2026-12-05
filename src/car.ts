/**
 * 車両物理: 2輪(バイシクル)ダイナミクスモデル
 *
 * - 前後軸それぞれのスリップ角からタイヤ横力を計算 (簡易マジックフォーミュラ)
 * - 加減速による前後荷重移動 → ブレーキングで前が食い付き、加速で後ろが粘る
 * - 摩擦円: 駆動力/制動力を使うほど横グリップが減る (FRのパワーオーバー、サイドブレーキでのドリフト)
 * - 低速域はキネマティックモデルへブレンド (スリップ角の発散を防ぐ)
 * - 固定ステップ (1/240s) で積分する前提
 *
 * 座標系: ワールドは three.js (y上)。heading は rotation.y と同じ (正=左回り)。
 * 車体系: vf=前進速度, vl=右向き横速度, omega=右回りヨーレート。
 * 状態 (x, z, heading, vx, vz, omega) だけで再現できるので、将来のネット同期にもそのまま使える。
 */

export interface CarInput {
  throttle: number;   // 0..1
  brake: number;      // 0..1
  steer: number;      // -1(左)..1(右)
  handbrake: number;  // 0..1
}

export interface Surface {
  mu: number;       // 路面摩擦係数 (舗装 1.1)
  rolling: number;  // 追加転がり抵抗 [m/s^2]
}

export const HALF_WIDTH = 0.9;
export const HALF_LENGTH = 2.2;

const G = 9.81;
const MASS = 1250;
const CG_FRONT = 1.25;          // 重心→前軸
const CG_REAR = 1.45;           // 重心→後軸
const WHEELBASE = CG_FRONT + CG_REAR;
const CG_HEIGHT = 0.5;
const IZ = 2200;                // ヨー慣性モーメント
const WHEEL_R = 0.32;
const FINAL = 3.9;
const GEARS = [3.4, 2.1, 1.5, 1.15, 0.9];
const REVERSE_RATIO = 3.2;
const EFF = 0.85;
const IDLE = 900;
const REDLINE = 7000;
const SHIFT_UP = 6500;
const AERO = 0.45;              // 0.5·ρ·Cd·A
const C_RR = 0.015;
// タイヤ: F = D·sin(C·atan(B·α))。前のBを小さくして弱アンダーに
const TIRE_C = 1.45;
const TIRE_B_FRONT = 12;
const TIRE_B_REAR = 15;
const FRONT_PEAK = Math.tan(Math.PI / (2 * TIRE_C)) / TIRE_B_FRONT;   // ≈0.155rad
const MAX_LOCK = 0.6;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const tire = (alpha: number, B: number, D: number) => D * Math.sin(TIRE_C * Math.atan(B * alpha));

function torqueCurve(rpm: number) {
  return Math.max(90, 280 * (1 - ((rpm - 4800) / 5200) ** 2));
}

export class Car {
  // 状態
  x = 0; z = 0; heading = 0;
  vx = 0; vz = 0;
  omega = 0;            // 右回り正 [rad/s]
  gear = 1;             // 1..5, 0=N, -1=R
  rpm = IDLE;
  steer = 0;            // 入力を速度制限したもの -1..1
  delta = 0;            // 前輪の実舵角 [rad]
  assist = 1;           // 0=なし .. 1=強 (トラクション/スタビリティ制御)

  // テレメトリ
  speed = 0;            // 前進速度 (符号付き)
  vf = 0; vl = 0;
  beta = 0;             // 車体スリップ角
  latAcc = 0;           // 右向き加速度 (乗員は逆に振られる)
  longAcc = 0;
  slip = 0;             // スキール音量 0..1
  wheelspin = 0;

  private shiftTimer = 0;
  private revTimer = 0;
  private sinceShift = 0;
  private ax = 0;       // 荷重移動用に平滑化した前後加速度

  reset(x: number, z: number, heading: number) {
    this.x = x; this.z = z; this.heading = heading;
    this.vx = this.vz = this.omega = 0;
    this.gear = 1; this.rpm = IDLE; this.steer = this.delta = 0;
    this.speed = this.vf = this.vl = this.beta = 0;
    this.latAcc = this.longAcc = this.slip = this.wheelspin = this.ax = 0;
    this.shiftTimer = this.revTimer = this.sinceShift = 0;
  }

  /** カウントダウン中: ニュートラルで空ぶかしだけできる */
  idle(dt: number, throttle: number) {
    this.vx = this.vz = this.omega = 0;
    this.gear = 0;
    const target = IDLE + throttle * (REDLINE - 300 - IDLE);
    this.rpm += (target - this.rpm) * Math.min(1, dt * (throttle > 0.05 ? 6 : 3));
  }

  update(dt: number, inp: CarInput, surf: Surface) {
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    const fx = -sh, fz = -ch;      // 前
    const rx = ch, rz = -sh;       // 右
    let vf = this.vx * fx + this.vz * fz;
    let vl = this.vx * rx + this.vz * rz;
    let omega = this.omega;
    const mu = surf.mu;
    const sgnV = vf >= 0 ? 1 : -1;

    // ---------- ステアリング ----------
    const target = inp.steer;
    const rate = (Math.abs(target) > Math.abs(this.steer) && Math.sign(target) === Math.sign(this.steer || target) ? 4.0 : 6.0) * dt;
    this.steer += clamp(target - this.steer, -rate, rate);
    const beta = vf > 2 ? Math.atan2(vl, vf) : 0;
    // 速度感応: フル舵 ≒ 前輪がグリップ限界になる角度 (どの速度でも「切れば曲がる最大」)
    let lock = Math.min(MAX_LOCK, FRONT_PEAK + (WHEELBASE * mu * G) / Math.max(vf * vf, 1));
    // カウンターステア方向には車体スリップ角ぶん余計に切れる
    if (this.steer * beta > 0) lock = Math.min(MAX_LOCK, lock + Math.abs(beta));
    const delta = this.steer * lock;
    this.delta = delta;

    // ---------- ギア ----------
    const stopped = Math.abs(vf) < 0.8;
    if (this.gear === 0) this.gear = 1;
    if (this.gear === -1) {
      if (stopped && inp.throttle > 0.1 && inp.brake < 0.1) this.gear = 1;
    } else {
      this.revTimer = stopped && inp.brake > 0.1 && inp.throttle < 0.1 ? this.revTimer + dt : 0;
      if (this.revTimer > 0.25) { this.gear = -1; this.revTimer = 0; }
    }
    const reverse = this.gear === -1;
    const drive = reverse ? inp.brake : inp.throttle;
    const brakePedal = reverse ? inp.throttle : inp.brake;
    const hb = inp.handbrake;

    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    const ratioOf = (g: number) => (g === -1 ? REVERSE_RATIO : GEARS[g - 1]) * FINAL;
    const wheelRpm = (g: number) => (Math.abs(vf) / WHEEL_R) * ratioOf(g) * (60 / (2 * Math.PI));
    this.sinceShift += dt;
    if (!reverse && this.shiftTimer === 0) {
      const r = wheelRpm(this.gear);
      // AT: 踏んでいるほど高回転まで引っ張る / 緩めると早めにシフトアップ
      const upAt = drive > 0.9 ? SHIFT_UP : 3200 + drive * 3300;
      const downAt = 2000 + drive * 1400;   // 踏み込むとキックダウン
      const settled = this.sinceShift > 0.8; // 変速直後は次の変速をしない (ハンチング防止)
      if (this.gear < GEARS.length && (r > REDLINE - 200 || (settled && r > upAt))) { this.gear++; this.shiftTimer = 0.22; this.sinceShift = 0; }
      else if (this.gear > 1 && (r < 1300 || (settled && r < downAt)) && wheelRpm(this.gear - 1) < SHIFT_UP - 900) { this.gear--; this.shiftTimer = 0.15; this.sinceShift = 0; }
    }
    const ratio = ratioOf(this.gear);

    // ---------- 荷重 ----------
    const W = MASS * G;
    let Nf = W * CG_REAR / WHEELBASE - MASS * this.ax * CG_HEIGHT / WHEELBASE;
    Nf = clamp(Nf, W * 0.2, W * 0.8);
    const Nr = W - Nf;
    const Df0 = mu * Nf, Dr0 = mu * Nr;

    // ---------- エンジン / 駆動力 (後輪) ----------
    const wr = wheelRpm(this.gear);
    let engineRpm = Math.max(wr, drive > 0.05 ? 1400 + drive * 1200 : IDLE);   // 低速は半クラッチ
    let torque = 0;
    if (this.shiftTimer === 0 && hb < 0.5) {
      if (drive > 0.02) torque = engineRpm < REDLINE ? torqueCurve(engineRpm) * drive : 0;
      else if (wr > IDLE * 1.3) torque = -(10 + wr * 0.007);              // エンジンブレーキ
    }
    if (reverse && vf < -12) torque = Math.min(torque, 0);
    let Fdrive = (torque * ratio * EFF / WHEEL_R) * (reverse ? -1 : 1);

    // ---------- タイヤ横力 (純横滑りでの値) ----------
    const vlon = Math.max(Math.abs(vf), 2.5);
    const alphaF = Math.atan2(vl + CG_FRONT * omega, vlon) - delta * sgnV;
    const alphaR = Math.atan2(vl - CG_REAR * omega, vlon);
    // 停止付近はスリップ角が定義できない (止まった車の切れた前輪が横力を出してしまう) ので、
    // キネマティックへ切り替わる速度域ではタイヤ横力を弱める
    const lowK = clamp((Math.abs(vf) - 0.5) / 3.5, 0, 1);
    const Fyf0 = -tire(alphaF, TIRE_B_FRONT, Df0) * lowK;
    const Fyr0 = -tire(alphaR, TIRE_B_REAR, Dr0 * (1 - 0.6 * hb)) * lowK;   // ロックした後輪は横に流れる

    // ---------- トラクション ----------
    // 物理的上限 = 後輪の摩擦円。アシストは「いまの旋回に必要な横力」を残すよう駆動力を絞る (TCS)
    let spin = 0;
    if (drive > 0.02 && Fdrive !== 0) {
      const tcCap = Math.max(0.15 * Dr0, Math.sqrt(Math.max(0, (0.95 * Dr0) ** 2 - Fyr0 * Fyr0)));
      const cap = Dr0 + (tcCap - Dr0) * this.assist;
      if (Math.abs(Fdrive) > cap) {
        if (cap >= Dr0 * 0.999) {                           // アシストなし: 空転
          spin = clamp((Math.abs(Fdrive) - Dr0) / Dr0 + 0.3, 0, 1);
          Fdrive = Math.sign(Fdrive) * Dr0 * 0.9;
        } else Fdrive = Math.sign(Fdrive) * cap;
      }
    }
    this.wheelspin += (spin - this.wheelspin) * Math.min(1, dt * 8);

    // ---------- ブレーキ (ABS: 荷重比で配分) ----------
    const brakeTotal = brakePedal > 0.01 ? brakePedal * mu * W * 0.98 : 0;
    const Bf = brakeTotal * Nf / W;
    const Br = brakeTotal * Nr / W;
    const hbForce = hb * Dr0 * 0.7;

    // ---------- 摩擦円: 縦横の合力が上限を超えた分だけ横力を削る ----------
    const rearLong = Math.min(Dr0, Math.abs(Fdrive) + Br + hbForce);
    const availR = spin > 0 ? Dr0 * 0.3 : Math.max(Dr0 * 0.2, Math.sqrt(Dr0 * Dr0 - rearLong * rearLong));
    const availF = Math.max(Df0 * 0.4, Math.sqrt(Math.max(0, Df0 * Df0 - Bf * Bf)));
    const Fyf = clamp(Fyf0, -availF, availF);
    const Fyr = clamp(Fyr0, -availR, availR);
    const cd = Math.cos(delta), sd = Math.sin(delta);

    // ---------- 運動方程式 ----------
    const FxActive = Fdrive - Fyf * sd;                 // 駆動 + 舵角による抵抗
    const resist = Bf + Br + hbForce + (C_RR * W + surf.rolling * MASS) + AERO * vf * vf;
    const FyBody = Fyf * cd + Fyr;
    const yawTorque = CG_FRONT * Fyf * cd - CG_REAR * Fyr;

    // 旧座標系の成分で積分し、旧座標系でワールド速度に戻す (座標系の回転は次ステップの射影で自然に入る)
    let vfN = vf + (FxActive / MASS) * dt;
    const dv = (resist / MASS) * dt;                     // 抵抗は速度の符号を反転させない
    if (Math.abs(vfN) <= dv && Math.abs(Fdrive) < resist) vfN = 0; else vfN -= Math.sign(vfN || sgnV) * dv;
    let vlN = vl + (FyBody / MASS) * dt;
    let omegaN = omega + (yawTorque / IZ) * dt;

    // 低速はキネマティックへブレンド (バック時も)
    const k = vfN > 0 ? clamp((vfN - 1) / 4, 0, 1) : 0;
    if (k < 1) {
      const omegaKin = (vfN * Math.tan(delta)) / WHEELBASE;
      omegaN = omegaN * k + omegaKin * (1 - k);
      vlN *= k;
    }

    // スタビリティアシスト: 大きく滑ったら舵角どおりのヨーへ引き戻す (サイドブレーキ中は効かせない)
    if (this.assist > 0 && hb < 0.05 && vfN > 5) {
      // 目標ヨー = 舵角どおり、ただしグリップで出せる範囲 (0.9μg/v) まで
      const lim = (0.9 * mu * G) / vfN;
      const omegaRef = clamp((vfN * Math.tan(delta)) / WHEELBASE, -lim, lim);
      const excess = Math.abs(beta) - 0.08;
      const over = omegaN * omegaRef >= 0 ? Math.abs(omegaN) - Math.abs(omegaRef) * 1.1 : Math.abs(omegaN);
      if (excess > 0 || over > 0) {
        const gain = Math.max(excess * 30, over * 4);
        omegaN += (omegaRef - omegaN) * Math.min(1, this.assist * gain * dt);
      }
    }

    // 旧座標系で速度を組み立ててから回転
    this.vx = fx * vfN + rx * vlN;
    this.vz = fz * vfN + rz * vlN;
    this.omega = omegaN;
    this.heading -= omegaN * dt;
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // ---------- テレメトリ ----------
    const axNow = (vfN - vf) / dt;                       // 乗員が感じる前後G
    this.ax += (axNow - this.ax) * Math.min(1, dt * 10);
    this.longAcc = this.ax;
    this.latAcc += (FyBody / MASS - this.latAcc) * Math.min(1, dt * 10);
    this.vf = vfN; this.vl = vlN; this.speed = vfN; this.beta = beta;

    const spinRpm = this.wheelspin * 2500;
    engineRpm = this.shiftTimer > 0 ? engineRpm * 0.92 : Math.min(REDLINE + 100, engineRpm + spinRpm);
    this.rpm += (engineRpm - this.rpm) * Math.min(1, dt * 15);

    const sp = Math.abs(vf);
    const tireSlip = Math.max(Math.abs(alphaF) - 0.1, Math.abs(alphaR) - 0.09, 0) * 3.5 * k;
    const lockSlip = (hb > 0.05 && sp > 3 ? 0.7 : 0) + (brakePedal > 0.9 && sp > 25 ? 0.15 : 0);
    const slipTarget = clamp(tireSlip + this.wheelspin + lockSlip, 0, 1) * clamp(sp / 6, 0, 1);
    this.slip += (slipTarget - this.slip) * Math.min(1, dt * 12);
  }

  /**
   * ガードレールとの衝突。車体の4隅をチェックし、最も食い込んだ角で
   * 反発 + 摩擦の撃力を回転込みで与える (斜めに当たると向きが変わる)。
   * (cx,cz)=コース中心線上の点, (nx,nz)=コースの右向き単位ベクトル, limit=中心からの許容距離
   * 戻り値: 衝突速度 [m/s] (0=当たっていない)
   */
  collideRail(cx: number, cz: number, nx: number, nz: number, limit: number) {
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    const fx = -sh, fz = -ch, rx = ch, rz = -sh;
    let pen = 0, px = 0, pz = 0, side = 0;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const ox = rx * sx * HALF_WIDTH + fx * sz * HALF_LENGTH;
      const oz = rz * sx * HALF_WIDTH + fz * sz * HALF_LENGTH;
      const off = (this.x + ox - cx) * nx + (this.z + oz - cz) * nz;
      const p = Math.abs(off) - limit;
      if (p > pen) { pen = p; px = ox; pz = oz; side = Math.sign(off); }
    }
    if (pen <= 0) return 0;
    // 内向き法線
    const n1 = -side * nx, n2 = -side * nz;
    this.x += n1 * pen; this.z += n2 * pen;

    // 接触点速度 (ワールドの角速度 ωy = -omega)
    const wy = -this.omega;
    const vcx = this.vx + wy * pz, vcz = this.vz - wy * px;
    const vn = vcx * n1 + vcz * n2;
    if (vn >= 0) return 0;
    const rn = pz * n1 - px * n2;
    const e = 0.2;
    const j = (-(1 + e) * vn) / (1 / MASS + (rn * rn) / IZ);
    let wyN = wy + (rn * j) / IZ;
    this.vx += (j * n1) / MASS; this.vz += (j * n2) / MASS;
    // 擦れる摩擦
    const t1 = -n2, t2 = n1;
    const vt = vcx * t1 + vcz * t2;
    const rt = pz * t1 - px * t2;
    let jt = -vt / (1 / MASS + (rt * rt) / IZ);
    jt = clamp(jt, -0.3 * j, 0.3 * j);
    this.vx += (jt * t1) / MASS; this.vz += (jt * t2) / MASS;
    wyN += (rt * jt) / IZ;
    this.omega = -wyN;
    return -vn;
  }
}

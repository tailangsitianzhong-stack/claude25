/**
 * 車両物理: 2輪(バイシクル)ダイナミクスモデル。諸元は BNR33 (R33 GT-R) をモデルにしている
 *
 * - 前後軸それぞれのスリップ角からタイヤ横力を計算 (簡易マジックフォーミュラ)
 * - 加減速による前後荷重移動 → ブレーキングで前が食い付き、加速で後ろが粘る
 * - 旋回中の左右荷重移動によるグリップ低下 (前軸の方が大きい = 限界付近で弱アンダー)
 * - 摩擦円: 駆動力/制動力を使うほど横グリップが減る (サイドブレーキでのドリフト)
 * - 駆動: RB26DETT 風のツインターボ (ブースト遅れあり) + ATTESA 風の後輪寄り4WD (後輪が滑りそうなら前へ配分)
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
  kick?: number;      // クラッチキック 0/1 (押した瞬間に後輪を空転させてテールを出す)
}

export interface Surface {
  mu: number;       // 路面摩擦係数 (舗装 1.1)
  rolling: number;  // 追加転がり抵抗 [m/s^2]
}

export const HALF_WIDTH = 0.9;
export const HALF_LENGTH = 2.2;

const G = 9.81;
const MASS = 1530;              // BNR33 の車重
const CG_FRONT = 1.25;          // 重心→前軸
const CG_REAR = 1.45;           // 重心→後軸
const WHEELBASE = CG_FRONT + CG_REAR;
const CG_HEIGHT = 0.52;
const IZ = 2700;                // ヨー慣性モーメント
const WHEEL_R = 0.326;          // 245/45R17
const FINAL = 3.545;
const GEARS = [3.214, 1.925, 1.302, 1.0, 0.752];
const REVERSE_RATIO = 3.438;
const EFF = 0.87;               // 4WD の駆動系損失
const IDLE = 800;
const REDLINE = 8000;
const SHIFT_UP = 7300;
const AERO = 0.45;              // 0.5·ρ·Cd·A
const C_RR = 0.015;
// タイヤ: F = D·sin(C·atan(B·α))。前のBを小さくして弱アンダーに
const TIRE_C = 1.45;
const TIRE_B_FRONT = 12;
const TIRE_B_REAR = 15;
const FRONT_PEAK = Math.tan(Math.PI / (2 * TIRE_C)) / TIRE_B_FRONT;   // ≈0.155rad
const MAX_LOCK = 0.6;
// フルロックで前輪に許す「ニュートラルステアに必要な舵角」からの上乗せ (スリップ角分)。
// 大きいと中間の入力でもう限界に達してしまい、半分以上の舵が「効かない領域」になる。
// 小さくして、舵の量とG (横加速度) がほぼ比例するようにした
const LOCK_SLIP = FRONT_PEAK * 0.3;
const COUNTER_GAIN = 0.8;       // ドリフトアシストの前輪切り角 / 車体スリップ角
const KICK_TIME = 0.4;          // クラッチキックの効いている時間 [s]

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const tire = (alpha: number, B: number, D: number) => D * Math.sin(TIRE_C * Math.atan(B * alpha));

// RB26DETT (ブースト全開): 368Nm@4400 / 280ps@6800 (=289Nm)。低回転はターボが効かず細い
const T_RPM = [800, 1500, 2000, 2500, 3000, 3500, 4400, 5000, 5500, 6000, 6800, 7500, 8000, 8400];
const T_NM = [80, 100, 130, 210, 290, 345, 368, 355, 340, 320, 289, 245, 200, 100];
function torqueFull(rpm: number) {
  if (rpm <= T_RPM[0]) return T_NM[0];
  for (let i = 1; i < T_RPM.length; i++) {
    if (rpm < T_RPM[i]) { const t = (rpm - T_RPM[i - 1]) / (T_RPM[i] - T_RPM[i - 1]); return T_NM[i - 1] + (T_NM[i] - T_NM[i - 1]) * t; }
  }
  return 0;
}
/** ブーストなしの自然吸気分 (ツインターボが効かないときのトルク) */
const torqueNA = (rpm: number) => torqueFull(rpm) * 0.45;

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
  driftAssist = 0;      // 0..1 ドリフトアシスト (滑ったら自動でカウンターステア)
  boost = 0;            // ターボの過給 0..1 (アクセルを踏んでも回転が低いと遅れて立ち上がる)
  load = 0;             // いま出しているトルク / その回転数の最大トルク (0..1) — エンジン音用
  limiter = false;      // レブリミッター作動中
  shifting = false;     // 変速中 (トルク切れ)

  // テレメトリ
  speed = 0;            // 前進速度 (符号付き)
  vf = 0; vl = 0;
  beta = 0;             // 車体スリップ角
  latAcc = 0;           // 右向き加速度 (乗員は逆に振られる)
  longAcc = 0;
  slip = 0;             // スキール音量 0..1
  wheelspin = 0;

  private shiftTimer = 0;
  private kickTimer = 0;
  private kickCooldown = 0;
  private kickPrev = 0;
  private driveSlow = 0;    // シフトスケジュール用に平滑化したアクセル開度
  private revTimer = 0;
  private sinceShift = 0;
  private ax = 0;       // 荷重移動用に平滑化した前後加速度

  reset(x: number, z: number, heading: number) {
    this.x = x; this.z = z; this.heading = heading;
    this.vx = this.vz = this.omega = 0;
    this.gear = 1; this.rpm = IDLE; this.steer = this.delta = 0;
    this.speed = this.vf = this.vl = this.beta = 0;
    this.latAcc = this.longAcc = this.slip = this.wheelspin = this.ax = 0;
    this.shiftTimer = this.revTimer = this.sinceShift = this.driveSlow = this.kickTimer = this.kickCooldown = 0;
    this.boost = this.load = 0; this.limiter = this.shifting = false;
  }

  /** カウントダウン中: ニュートラルで空ぶかしだけできる */
  idle(dt: number, throttle: number) {
    this.vx = this.vz = this.omega = 0;
    this.gear = 0;
    const target = IDLE + throttle * (REDLINE - 300 - IDLE);
    this.rpm += (target - this.rpm) * Math.min(1, dt * (throttle > 0.05 ? 6 : 3));
    this.limiter = this.rpm > REDLINE - 400 && throttle > 0.9;
    this.shifting = false;
    this.load = 0;
    // 空ぶかしでも少しは過給が立ち上がる
    const bt = throttle * clamp((this.rpm - 2500) / 3000, 0, 1) * 0.6;
    this.boost += (bt - this.boost) * Math.min(1, dt * (bt > this.boost ? 2 : 4));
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
    // 速度感応: フル舵 ≒ グリップ限界で曲がれる角度 (どの速度でも「切れば曲がる最大」)。入力と横Gはほぼ比例
    let lock = Math.min(MAX_LOCK, LOCK_SLIP + (WHEELBASE * mu * G) / Math.max(vf * vf, 1));
    // カウンターステア方向には車体スリップ角ぶん余計に切れる
    if (this.steer * beta > 0) lock = Math.min(MAX_LOCK, lock + Math.abs(beta));
    let delta = this.steer * lock;
    // ドリフトアシスト: 車体が横を向いて滑っているとき、前輪を進行方向へ自動で切る (カウンターステア)。
    // プレイヤーの舵は上乗せ → 曲がる方へ切れば角度が深くなり、緩めれば浅くなる
    if (this.driftAssist > 0 && vf > 6) {
      const w = clamp((Math.abs(beta) - 0.1) / 0.2, 0, 1);
      delta = clamp(delta + clamp(beta * COUNTER_GAIN, -MAX_LOCK, MAX_LOCK) * w * this.driftAssist, -MAX_LOCK, MAX_LOCK);
    }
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
    // クラッチキック: 押した瞬間に回転を跳ね上げて後輪へ駆動を叩き込む (走行中・前進・クールダウン明け)
    this.kickCooldown = Math.max(0, this.kickCooldown - dt);
    const kickIn = inp.kick ?? 0;
    if (kickIn > 0.5 && this.kickPrev <= 0.5 && this.kickCooldown === 0 && !reverse && vf > 6) { this.kickTimer = KICK_TIME; this.kickCooldown = 1.0; }
    this.kickPrev = kickIn;
    this.kickTimer = Math.max(0, this.kickTimer - dt);
    const kickK = this.kickTimer / KICK_TIME;

    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    const holdGear = this.driftAssist > 0 && Math.abs(beta) > 0.15 && drive > 0.3;   // ドリフト中はシフトアップしない (回転を保つ)
    this.driveSlow += (drive - this.driveSlow) * Math.min(1, dt / 1.0);
    const ratioOf = (g: number) => (g === -1 ? REVERSE_RATIO : GEARS[g - 1]) * FINAL;
    const wheelRpm = (g: number) => (Math.abs(vf) / WHEEL_R) * ratioOf(g) * (60 / (2 * Math.PI));
    this.sinceShift += dt;
    if (!reverse && this.shiftTimer === 0) {
      const r = wheelRpm(this.gear);
      // AT: 踏んでいるほど高回転まで引っ張る / 緩めると早めにシフトアップ
      const upAt = drive > 0.9 ? SHIFT_UP : 3000 + drive * 4300;
      // ダウンシフト: シフトダウン後の回転がシフトアップ点(3000rpm)を超えない範囲 (ハンチング防止)。
      // アクセルを踏み込み続けた (平滑化した開度が高い) ときだけキックダウンで高めにする
      const gap = this.gear > 1 ? GEARS[this.gear - 2] / GEARS[this.gear - 1] : 1.6;
      const downAt = Math.max(Math.min(1800, (0.85 * 3000) / gap), this.driveSlow > 0.75 ? 1800 + ((this.driveSlow - 0.75) / 0.25) * 1800 : 0);
      const settled = this.sinceShift > 0.8; // 変速直後は次の変速をしない (ハンチング防止)
      if (this.gear < GEARS.length && (r > REDLINE - 250 || (settled && r > upAt && !holdGear))) { this.gear++; this.shiftTimer = 0.22; this.sinceShift = 0; }
      else if (this.gear > 1 && (r < 1500 || (settled && r < downAt)) && wheelRpm(this.gear - 1) < SHIFT_UP - 900) { this.gear--; this.shiftTimer = 0.15; this.sinceShift = 0; }
    }
    const ratio = ratioOf(this.gear);

    // ---------- 荷重 ----------
    const W = MASS * G;
    let Nf = W * CG_REAR / WHEELBASE - MASS * this.ax * CG_HEIGHT / WHEELBASE;
    Nf = clamp(Nf, W * 0.2, W * 0.8);
    const Nr = W - Nf;
    // 旋回中は左右の荷重移動で軸全体のグリップが落ちる。前軸の方が大きく落ちる → 限界付近で弱アンダー
    const q = Math.min(1, Math.abs(this.latAcc) / (mu * G));
    const Df0 = mu * Nf * (1 - 0.07 * q * q), Dr0 = mu * Nr * (1 - 0.045 * q * q);

    // ---------- エンジン / 駆動力 (後輪) ----------
    const wr = wheelRpm(this.gear);
    let engineRpm = Math.max(wr, drive > 0.05 ? 1500 + drive * 2300 : IDLE);   // 低速は半クラッチ
    if (kickK > 0) engineRpm = Math.min(REDLINE - 300, engineRpm + 2800 * kickK);
    // ターボ: 回転が低いほど立ち上がりが遅い (ターボラグ)。アクセルを戻すとすぐ抜ける
    {
      const bt = drive > 0.05 ? clamp(drive * 1.1, 0, 1) * clamp((engineRpm - 1700) / 2600, 0, 1) : 0;
      const tau = bt > this.boost ? 0.15 + 0.85 * (1 - clamp((engineRpm - 1500) / 3500, 0, 1)) ** 1.5 : 0.18;
      this.boost += (bt - this.boost) * (1 - Math.exp(-dt / tau));
    }
    let torque = 0;
    this.limiter = false;
    if (this.shiftTimer === 0 && hb < 0.5) {
      if (drive > 0.02) {
        if (engineRpm < REDLINE) torque = torqueNA(engineRpm) * drive + (torqueFull(engineRpm) - torqueNA(engineRpm)) * this.boost;
        else this.limiter = drive > 0.9;                                    // 燃料カット
      } else if (wr > IDLE * 1.3) torque = -(12 + wr * 0.008);             // エンジンブレーキ
    }
    this.load += (clamp(torque / Math.max(torqueFull(engineRpm), 1), 0, 1) - this.load) * Math.min(1, dt * 20);
    this.shifting = this.shiftTimer > 0;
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
    // ATTESA 風: ふだんは後輪寄り (前15%)。後輪の摩擦が足りなくなりそうなら最大50%まで前へ回す
    let spin = 0, Fdf = 0;
    // ドリフトアシスト: 滑っている間は後輪へ全力で駆動 (4WDの前配分を切り、空転を保ってテールを出し続ける)
    const slide = this.driftAssist * clamp((Math.abs(beta) - 0.12) / 0.15, 0, 1) * (1 - clamp((Math.abs(beta) - 0.45) / 0.25, 0, 1)) * (reverse ? 0 : 1);   // 角度が深すぎたら (≈25°〜40°) 駆動を抜いてスピンを防ぐ
    if (slide > 0 && drive > 0.4) Fdrive = Math.max(Fdrive * (1 + 0.7 * slide * drive), Dr0 * 1.12 * slide * Math.min(1, drive * 1.25));
    if (kickK > 0 && !reverse) Fdrive = Math.max(Fdrive, Dr0 * (1.08 + 0.3 * kickK));   // キック: 後輪の限界を超える駆動力
    if ((drive > 0.02 || kickK > 0) && Fdrive !== 0) {
      const share = (0.15 + 0.35 * clamp((Math.abs(Fdrive) * 0.85 / Dr0 - 0.55) / 0.45, 0, 1)) * (1 - slide);
      Fdf = Fdrive * share;
      Fdrive -= Fdf;                                         // 以降 Fdrive は後輪の分
      // 前輪: 旋回に使っている横力を除いた余裕の範囲だけ駆動できる
      const capF = Math.max(0.1 * Df0, Math.sqrt(Math.max(0, (0.95 * Df0) ** 2 - Fyf0 * Fyf0)));
      if (Math.abs(Fdf) > capF) { Fdrive += Fdf - Math.sign(Fdf) * capF; Fdf = Math.sign(Fdf) * capF; }
      // 後輪: 物理的上限 = 摩擦円。アシストは「いまの旋回に必要な横力」を残すよう駆動力を絞る (TCS)
      const tcCap = Math.max(0.15 * Dr0, Math.sqrt(Math.max(0, (0.95 * Dr0) ** 2 - Fyr0 * Fyr0)));
      const cap = kickK > 0 ? Dr0 : Dr0 + (tcCap - Dr0) * this.assist;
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
    const frontLong = Math.min(Df0, Bf + Math.abs(Fdf));
    const availF = Math.max(Df0 * 0.4, Math.sqrt(Math.max(0, Df0 * Df0 - frontLong * frontLong)));
    const Fyf = clamp(Fyf0, -availF, availF);
    const Fyr = clamp(Fyr0, -availR, availR);
    const cd = Math.cos(delta), sd = Math.sin(delta);

    // ---------- 運動方程式 ----------
    const FxActive = Fdrive + Fdf * cd - Fyf * sd;      // 駆動 + 舵角による抵抗
    const resist = Bf + Br + hbForce + (C_RR * W + surf.rolling * MASS) + AERO * vf * vf;
    const FyBody = Fyf * cd + Fyr + Fdf * sd;           // 前輪駆動は切った方向へ横力も出す
    const yawTorque = CG_FRONT * (Fyf * cd + Fdf * sd) - CG_REAR * Fyr;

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
    if (this.assist > 0 && hb < 0.05 && vfN > 5 && kickK === 0) {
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

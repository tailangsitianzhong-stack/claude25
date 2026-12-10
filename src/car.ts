/**
 * 車両物理: 2輪(バイシクル)ダイナミクスモデル。諸元は BNR33 (R33 GT-R) をモデルにしている
 *
 * - 前後軸それぞれのスリップ角からタイヤ横力を計算 (簡易マジックフォーミュラ)。
 *   限界を超えると すべり摩擦 (ピークの86%) へなめらかに落ち着く → 滑り出しが唐突すぎない
 * - 後輪は周速を状態に持つ: 駆動トルクが勝てば空転、サイドブレーキでロック。
 *   前後スリップ率とスリップ角の複合スリップ (摩擦楕円) で、空転/ロック中は横力が抜けてテールが出る
 * - 加減速による前後荷重移動、旋回中の左右荷重移動。どちらもサスペンションの遅れ (2次遅れ) を通す
 *   → アクセルオフでノーズが沈んでリアが軽くなる / ロールが入れ替わる瞬間 (切り返し) にリアが抜けやすい
 * - 駆動: RB26DETT 風のツインターボ (ブースト遅れあり) + ATTESA 風の後輪寄り4WD
 *   (後輪が滑りそう/空転したら前へ配分。ただし大きく横を向いているドリフト中は前への配分を絞る)
 * - 低速域はキネマティックモデルへブレンド (スリップ角の発散を防ぐ)
 * - 固定ステップ (1/240s) で積分する前提
 *
 * 座標系: ワールドは three.js (y上)。heading は rotation.y と同じ (正=左回り)。
 * 車体系: vf=前進速度, vl=右向き横速度, omega=右回りヨーレート。
 * 状態 (x, z, heading, vx, vz, omega) だけで再現できるので、将来のネット同期にもそのまま使える。
 */

import { R33, type CarSpec } from './cars';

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
  /** 路面の勾配 dh/dx, dh/dz (坂・バンク)。省略 = 平坦 */
  gx?: number;
  gz?: number;
}

const G = 9.81;
// タイヤ: F = D·sin(C·atan(B·α))。前のBを小さくして弱アンダーに
const TIRE_C = 1.45;
const MAX_LOCK = 0.6;
const COUNTER_GAIN = 0.8;       // ドリフトアシストの前輪切り角 / 車体スリップ角
const KICK_TIME = 0.4;          // クラッチキックの効いている時間 [s]
// キックで上げた回転のうち後輪の空転に回る割合 (残りはつなぐ瞬間にエンジン側の回転が落ちる)
const KICK_SHARE = 0.4;
const SLIDE_MU = 0.86;          // すべり摩擦 / ピーク摩擦
const KX = 1.25;                // 前後スリップ率の重み (ピーク κ ≈ 0.1)
const PITCH_W = 2 * Math.PI * 1.5, PITCH_Z = 0.6;   // ピッチの固有振動数/減衰比
const ROLL_W = 2 * Math.PI * 1.3, ROLL_Z = 0.5;
const TIRE_LS = 0.22;           // タイヤ 1 輪の荷重依存 (グリップ ∝ 荷重^(1-s))

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
// 限界 (ピーク) を超えたら sin(C·atan) のまま落ち続けず、すべり摩擦 (ピークの SLIDE_MU 倍) へなめらかに落ち着く
const X_PEAK = Math.tan(Math.PI / (2 * TIRE_C));
function tireMag(x: number) {           // x = B·|スリップ| (>=0) → 0..1
  if (x <= X_PEAK) return Math.sin(TIRE_C * Math.atan(x));
  const u = (x - X_PEAK) / X_PEAK;
  return SLIDE_MU + (1 - SLIDE_MU) * Math.exp(-u * u);
}
const tire = (alpha: number, B: number, D: number) => D * Math.sign(alpha) * tireMag(B * Math.abs(alpha));
/**
 * 複合スリップ: 前後スリップ率 κ と スリップ角 α を合成したスリップ量で摩擦力の大きさを決め、
 * その向きはスリップの向きに沿わせる (摩擦楕円)。空転/ロックで κ が大きいと横力はほとんど残らない。
 * 戻り値 [前後力, 横力]
 */
function combined(alpha: number, kappa: number, B: number, D: number): [number, number] {
  const sx = kappa * KX, sy = alpha;
  const s = Math.hypot(sx, sy);
  const g = s < 1e-6 ? D * B * TIRE_C : (D * tireMag(B * s)) / s;
  return [g * sx, -g * sy];
}


export class Car {
  constructor(public spec: CarSpec = R33) { this.rpm = spec.IDLE; }

  // 状態
  x = 0; z = 0; heading = 0;
  /** 空気抵抗の倍率 (リトラクタブルライトを 開くと わずかに増える) */
  aeroMul = 1;
  /** 前輪駆動で 前輪が 空転している度合い (0..1) */
  frontSpin = 0;
  /** 前輪駆動の 前輪の 周速 - 車速 [m/s] (浮いて 空転したとき, P6) */
  frontSlip = 0;
  /** ダメージ (P6): 前輪の 向きの ずれ [rad] (+ = 右へ 取られる)・エンジンの 力の 倍率 (前を 潰すと 冷えが 落ちる) */
  dmgPull = 0;
  dmgPower = 1;
  vx = 0; vz = 0;
  omega = 0;            // 右回り正 [rad/s]
  gear = 1;             // 1..5, 0=N, -1=R
  rpm: number;
  steer = 0;            // 入力を速度制限したもの -1..1
  delta = 0;            // 前輪の実舵角 [rad]
  driveMode = 0;        // ドライブモード (spec.modes の番号)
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
  /** CVT の いまの変速比 (最終減速を除く)。0 = 未設定 (次の更新で 車速から決める) */
  cvtRatio = 0;
  private kickTimer = 0;
  private kickCooldown = 0;
  private kickPrev = 0;
  private driveSlow = 0;    // シフトスケジュール用に平滑化したアクセル開度
  private revTimer = 0;
  private sinceShift = 0;
  private ax = 0;       // 表示用に平滑化した前後加速度
  private pitchA = 0;   // 荷重移動に効く前後加速度 (ピッチの遅れ込み)
  private pitchV = 0;
  private rollA = 0;    // 荷重移動に効く横加速度 (ロールの遅れ込み)
  private rollV = 0;
  rearSlip = 0;         // 後輪の周速 - 車速 [m/s] (+=空転, -=ロック)
  private slideHold = 0;
  private relT = 0;     // 舵が中立にある時間 [s]
  /** タイヤの温度 (正規化。1 = 適温)。使うほど上がり、走るだけでは冷える。冷えすぎ・熱すぎでグリップが落ちる */
  tireTemp = 0.8;
  /** ブレーキの温度 (正規化。0.7 を超えるとフェード = 効きが落ちる)。強い減速のくり返しや 長い下りで上がる */
  brakeTemp = 0;
  /** 前輪のブレーキロック 0..1 (アシストなし/弱いときだけ。ロックすると制動力が落ち 前輪の横力が抜ける = 曲がらない) */
  brakeLock = 0;
  /** 4輪の接地荷重 / 静止時の荷重 [前左, 前右, 後左, 後右] (1 = 静止時)。旋回で外側が重く・内側が軽くなり、0 は浮いている */
  wheelLoad: [number, number, number, number] = [1, 1, 1, 1];
  /**
   * 接地 (車体の上下の計算 body3d.ts が 書き込む)。support = 4 輪の ばねが 支えている力 / 平地で 静かに 支える力
   * (1 = ふつうに 接地、0 = 空中、>1 = 着地や 谷で 押し付けられている)。supportF/R = 前軸・後軸が 浮きかけているときの 減り (0..1)
   * 上下を 計算しない とき (検査など) は 1 のまま = これまでと 同じ
   */
  support = 1; supportF = 1; supportR = 1;
  /** 擦れ (P4 の 音・火花用。物理には 使わない): 壁・車体が 擦れた 速さ [m/s] の 最大と その 点 (世界座標)。読む側が 0 に 戻す */
  scrapeV = 0; scrapeX = 0; scrapeZ = 0; scrapeY = NaN;
  /**
   * 当たり (P5 の へこみ用。物理には 使わない): いちばん 強い 当たりの 速さ [m/s] と、当たった 瞬間の 車から 見た 点
   * (右 dmgX・上 dmgY (NaN = 腰の 高さ)・前 dmgF) と 押された 向き (右 dmgNX・前 dmgNF、dmgUp = 下から 上へ (車体の 箱))。読む側が 0 に 戻す
   */
  dmgV = 0; dmgX = 0; dmgY = NaN; dmgF = 0; dmgNX = 0; dmgNF = 0; dmgUp = false;

  reset(x: number, z: number, heading: number) {
    const { MASS, CG_FRONT, CG_REAR, CG_HEIGHT, IZ, WHEEL_R, FINAL, GEARS, REVERSE_RATIO, EFF, IDLE, REDLINE, SHIFT_UP, AERO, C_RR, TIRE_B_FRONT, TIRE_B_REAR, I_ENGINE, I_WHEELS, HALF_WIDTH, HALF_LENGTH, WHEELBASE, LOCK_SLIP, TURBO, GRIP, DOWNFORCE, DF_FRONT, FRONT_BASE, FRONT_EXTRA, torqueFull, torqueNA } = this.spec;
    const mode = this.spec.modes[Math.min(this.driveMode, this.spec.modes.length - 1)];
    this.x = x; this.z = z; this.heading = heading;
    this.tireTemp = 0.8; this.brakeTemp = 0; this.brakeLock = 0; this.wheelLoad = [1, 1, 1, 1];
    this.support = this.supportF = this.supportR = 1;
    this.vx = this.vz = this.omega = 0;
    this.gear = 1; this.rpm = IDLE; this.steer = this.delta = 0;
    this.speed = this.vf = this.vl = this.beta = 0;
    this.latAcc = this.longAcc = this.slip = this.wheelspin = this.ax = 0;
    this.pitchA = this.pitchV = this.rollA = this.rollV = this.rearSlip = this.frontSlip = this.slideHold = this.relT = 0;
    this.shiftTimer = this.revTimer = this.sinceShift = this.driveSlow = this.kickTimer = this.kickCooldown = 0;
    this.boost = this.load = 0; this.limiter = this.shifting = false;
    this.cvtRatio = 0;
  }

  /** 前へ速さ v [m/s] で走っている状態にする (マップ移動の到着)。ギアは回転数が 2,500〜6,000 rpm に入る段 */
  launch(v: number) {
    const { MASS, CG_FRONT, CG_REAR, CG_HEIGHT, IZ, WHEEL_R, FINAL, GEARS, REVERSE_RATIO, EFF, IDLE, REDLINE, SHIFT_UP, AERO, C_RR, TIRE_B_FRONT, TIRE_B_REAR, I_ENGINE, I_WHEELS, HALF_WIDTH, HALF_LENGTH, WHEELBASE, LOCK_SLIP, TURBO, GRIP, DOWNFORCE, DF_FRONT, FRONT_BASE, FRONT_EXTRA, torqueFull, torqueNA } = this.spec;
    const mode = this.spec.modes[Math.min(this.driveMode, this.spec.modes.length - 1)];
    const fx = -Math.sin(this.heading), fz = -Math.cos(this.heading);
    this.vx = fx * v; this.vz = fz * v; this.vf = this.speed = v;
    const rpmAt = (g: number) => (v / WHEEL_R) * GEARS[g - 1] * FINAL * (60 / (2 * Math.PI));
    let g = 1;
    while (g < GEARS.length && rpmAt(g) > 6000) g++;
    this.gear = g; this.rpm = Math.max(IDLE, Math.min(REDLINE - 300, rpmAt(g)));
    this.cvtRatio = this.spec.CVT ? GEARS[g - 1] : 0;
  }

  /** カウントダウン中: ニュートラルで空ぶかしだけできる */
  idle(dt: number, throttle: number) {
    const { MASS, CG_FRONT, CG_REAR, CG_HEIGHT, IZ, WHEEL_R, FINAL, GEARS, REVERSE_RATIO, EFF, IDLE, REDLINE, SHIFT_UP, AERO, C_RR, TIRE_B_FRONT, TIRE_B_REAR, I_ENGINE, I_WHEELS, HALF_WIDTH, HALF_LENGTH, WHEELBASE, LOCK_SLIP, TURBO, GRIP, DOWNFORCE, DF_FRONT, FRONT_BASE, FRONT_EXTRA, torqueFull, torqueNA } = this.spec;
    const mode = this.spec.modes[Math.min(this.driveMode, this.spec.modes.length - 1)];
    this.vx = this.vz = this.omega = this.rearSlip = this.frontSlip = 0;
    this.gear = 0;
    const target = IDLE + throttle * (REDLINE - 300 - IDLE);
    this.rpm += (target - this.rpm) * Math.min(1, dt * (throttle > 0.05 ? 6 : 3));
    this.limiter = this.rpm > REDLINE - 400 && throttle > 0.9;
    this.shifting = false;
    this.load = 0;
    // 空ぶかしでも少しは過給が立ち上がる
    const bt = TURBO ? throttle * clamp((this.rpm - 2500) / 3000, 0, 1) * 0.6 : 0;
    this.boost += (bt - this.boost) * Math.min(1, dt * (bt > this.boost ? 2 : 4));
  }

  update(dt: number, inp: CarInput, surf: Surface) {
    const { MASS, CG_FRONT, CG_REAR, CG_HEIGHT, IZ, WHEEL_R, FINAL, GEARS, REVERSE_RATIO, EFF, IDLE, REDLINE, SHIFT_UP, AERO, C_RR, TIRE_B_FRONT, TIRE_B_REAR, I_ENGINE, I_WHEELS, HALF_WIDTH, HALF_LENGTH, WHEELBASE, LOCK_SLIP, TURBO, GRIP, DOWNFORCE, DF_FRONT, FRONT_BASE, FRONT_EXTRA, torqueFull, torqueNA } = this.spec;
    const mode = this.spec.modes[Math.min(this.driveMode, this.spec.modes.length - 1)];
    const assistE = this.assist * mode.assistScale;
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    const fx = -sh, fz = -ch;      // 前
    const rx = ch, rz = -sh;       // 右
    let vf = this.vx * fx + this.vz * fz;
    let vl = this.vx * rx + this.vz * rz;
    let omega = this.omega;
    const mu0 = surf.mu * GRIP;                    // 路面そのものの μ (舵の切れ角・アシストの目安)
    const cT = this.support, onGround = cT > 0.02;
    const mu = mu0 * cT;                            // タイヤが 使える摩擦 (浮けば 0、押し付けられれば 増える)
    const sgnV = vf >= 0 ? 1 : -1;
    // 坂: 重力の進行方向・横方向の成分 (登りで減速、バンクで低い側へ) と、法線方向の荷重 (cos)
    const sgx = surf.gx ?? 0, sgz = surf.gz ?? 0;
    const slopeF = sgx * fx + sgz * fz, slopeR = sgx * rx + sgz * rz;
    const cosN = 1 / Math.sqrt(1 + sgx * sgx + sgz * sgz);
    // 坂の 水平の 引き (路面が 押し返す力の 水平成分) は 接地しているぶんだけ。空中では 重力は 真下だけ
    const cS = Math.min(cT, 1.5);
    const gF = -G * slopeF * cosN * cS, gL = -G * slopeR * cosN * cS;

    // ---------- ステアリング ----------
    const target = inp.steer;
    const rate = (Math.abs(target) > Math.abs(this.steer) && Math.sign(target) === Math.sign(this.steer || target) ? 4.0 : 14.0) * dt;   // 戻し/切り返しは速く
    this.steer += clamp(target - this.steer, -rate, rate);
    const spd0 = Math.hypot(vf, vl);
    // 横向きに滑っているときも β を正しく (バックギアで後退中は 0 とみなす)
    const beta = vf > 2 || (this.gear !== -1 && spd0 > 3) ? Math.atan2(vl, vf) : 0;
    // 速度感応: フル舵 ≒ グリップ限界で曲がれる角度 (どの速度でも「切れば曲がる最大」)。入力と横Gはほぼ比例
    let lock = Math.min(MAX_LOCK, LOCK_SLIP + (WHEELBASE * mu0 * G) / Math.max(vf * vf, 1));
    // カウンターステア方向には車体スリップ角ぶん余計に切れる
    if (this.steer * beta > 0) lock = Math.min(MAX_LOCK, lock + Math.abs(beta));
    // ダメージで 足回りが 曲がると 前輪が 少し 片側へ 向く (まっすぐ 走るには 少し 当て舵)
    let delta = this.steer * lock + this.dmgPull;
    // ドリフトアシスト: 車体が横を向いて滑っているとき、前輪を進行方向へ自動で切る (カウンターステア)。
    // プレイヤーの舵は上乗せ → 曲がる方へ切れば角度が深くなり、緩めれば浅くなる
    if (this.driftAssist > 0 && vf > 0 && spd0 > 6) {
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
    const kickFire = kickIn > 0.5 && this.kickPrev <= 0.5 && this.kickCooldown === 0 && !reverse && vf > 6;
    if (kickFire) { this.kickTimer = KICK_TIME; this.kickCooldown = 1.0; }
    this.kickPrev = kickIn;
    this.kickTimer = Math.max(0, this.kickTimer - dt);
    const kickK = this.kickTimer / KICK_TIME;

    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    // 横を向いて滑っている間と、その直後はシフトアップしない (アクセルを一瞬抜いても回転を保つ → 切り返しで失速しない)
    this.slideHold = Math.abs(beta) > 0.15 && Math.abs(vf) > 5 ? 0.8 : Math.max(0, this.slideHold - dt);
    const holdGear = this.slideHold > 0;
    this.driveSlow += (drive - this.driveSlow) * Math.min(1, dt / 1.0);
    const ratioOf = (g: number) => (g === -1 ? REVERSE_RATIO : GEARS[g - 1]) * FINAL;
    const wheelRpm = (g: number) => (Math.abs(vf) / WHEEL_R) * ratioOf(g) * (60 / (2 * Math.PI));
    this.sinceShift += dt;
    // CVT: 踏み込み量で 目標回転を決め、変速比を 連続に動かして 回転を そこに保つ (加速中は 回転が ほぼ一定のまま 速度だけ伸びる)
    const cvt = this.spec.CVT && mode.cvt && !reverse ? mode.cvt : null;
    let cvtTarget = 0;
    if (cvt) {
      const per = (Math.abs(vf) / WHEEL_R) * FINAL * (60 / (2 * Math.PI));     // 変速比 1 あたりの回転
      const lo = GEARS[GEARS.length - 1], hi = GEARS[0];
      cvtTarget = drive > 0.02 ? cvt[0] + (cvt[1] - cvt[0]) * drive ** 1.3 : IDLE + 400;
      const want = clamp(cvtTarget / Math.max(per, 1e-3), lo, hi);
      if (this.cvtRatio <= 0) this.cvtRatio = want;
      // 車速の伸びには すぐ追従する (回転が 目標の上へ 行きすぎない)。アクセルを戻したときだけ ゆっくり (回転が すとんと落ちない)
      const easing = this.driveSlow > drive + 0.15;
      this.cvtRatio += (want - this.cvtRatio) * Math.min(1, dt / (easing ? 0.7 : 0.12));
      let g = 1;
      for (let i = 1; i < GEARS.length; i++) if (Math.abs(GEARS[i] - this.cvtRatio) < Math.abs(GEARS[g - 1] - this.cvtRatio)) g = i + 1;
      this.gear = g;                                                            // 表示・音のための いちばん近い段
    } else if (!reverse && this.shiftTimer === 0) {
      const r = wheelRpm(this.gear);
      // AT: 踏んでいるほど高回転まで引っ張る / 緩めると早めにシフトアップ
      const upAt = drive > 0.9 ? SHIFT_UP : mode.upBase + drive * mode.upSpan;
      // ダウンシフト: シフトダウン後の回転がシフトアップ点(3000rpm)を超えない範囲 (ハンチング防止)。
      // アクセルを踏み込み続けた (平滑化した開度が高い) ときだけキックダウンで高めにする
      const gap = this.gear > 1 ? GEARS[this.gear - 2] / GEARS[this.gear - 1] : 1.6;
      const downAt = Math.max(Math.min(1800, (0.85 * 3000) / gap), this.driveSlow > 0.75 ? 1800 + ((this.driveSlow - 0.75) / 0.25) * 1800 : 0);
      const settled = this.sinceShift > 0.8; // 変速直後は次の変速をしない (ハンチング防止)
      if (this.gear < GEARS.length && (r > REDLINE - 250 || (settled && r > upAt && !holdGear))) { this.gear++; this.shiftTimer = mode.shiftUp; this.sinceShift = 0; }
      else if (this.gear > 1 && (r < 1500 || (settled && r < downAt)) && wheelRpm(this.gear - 1) < SHIFT_UP - 900) { this.gear--; this.shiftTimer = mode.shiftDown; this.sinceShift = 0; }
      // ドリフトアシスト: 滑りながら踏んでいるのに回転が低い → 1段落としてパワーバンドに入れる
      else if (this.driftAssist > 0 && Math.abs(beta) > 0.15 && drive > 0.5 && this.gear > 1 && r < 4600 && this.sinceShift > 0.4 && wheelRpm(this.gear - 1) < 6900) { this.gear--; this.shiftTimer = 0.12; this.sinceShift = 0; }
    }
    const ratio = cvt ? this.cvtRatio * FINAL : ratioOf(this.gear);

    // ---------- 荷重 ----------
    // 前後・左右とも、サスペンションの遅れ (ばね+ダンパー) を通した加速度で荷重移動させる。
    // アクセルを抜く/ブレーキ → 少し遅れてノーズが沈み、揺り戻しで一瞬リアが軽くなる (切り返しのきっかけ)
    const dfz = DOWNFORCE * vf * vf;                       // ダウンフォース (速度の2乗)
    const W = MASS * G * cosN + dfz;
    let Nf = MASS * G * cosN * CG_REAR / WHEELBASE - MASS * this.pitchA * CG_HEIGHT / WHEELBASE + dfz * DF_FRONT;
    Nf = clamp(Nf, W * 0.2, W * 0.8);
    const Nr = W - Nf;
    // 旋回中は左右の荷重移動で軸全体のグリップが落ちる。前軸の方が大きく落ちる → 限界付近で弱アンダー。
    // ロールは横Gより遅れるので、切り返しの瞬間はロールが抜けて (水平) 一瞬グリップが戻る
    // 4輪の荷重: 横加速度 × 重心高 / トレッドぶんが 外側へ移る (前軸 ROLL_FRONT / 後軸 残り)。内側が浮くまで (0 まで) 移る。
    // 1 輪のグリップは「荷重が増えても 比例しては増えない」(荷重の (1-s) 乗) ので、左右の差が大きいほど 軸全体のグリップは落ちる
    // (前軸の方が大きく移る → 限界付近の弱アンダー)。ここで 旧来の q² による一括の補正を置き換えている
    const wN = MASS * G * cosN;
    const LT = (MASS * Math.abs(this.rollA) * CG_HEIGHT) / this.spec.TRACK;
    const nF = Nf / 2, nR = Nr / 2;                                   // 1 輪あたりの左右均等な荷重
    const dF = Math.min(LT * this.spec.ROLL_FRONT, nF * 0.97), dR = Math.min(LT * (1 - this.spec.ROLL_FRONT), nR * 0.97);
    const nF0 = Math.max(wN * CG_REAR / WHEELBASE / 2, 1), nR0 = Math.max(wN * CG_FRONT / WHEELBASE / 2, 1);   // 静止時の 1 輪の荷重
    const cw = (n: number, n0: number) => n * (Math.max(n, 1) / n0) ** -TIRE_LS;                               // 1 輪が出せる力 / μ
    const effOf = (n: number, d: number, n0: number) => (cw(n + d, n0) + cw(n - d, n0)) / (2 * cw(n, n0));       // 左右が偏ったときの軸グリップ / 均等なとき
    const effF = effOf(nF, dF, nF0), effR = effOf(nR, dR, nR0);
    const rSide = this.rollA >= 0 ? 1 : -1;                           // 横加速度が右向き → 左輪が外側
    this.wheelLoad = [(nF + rSide * dF) / nF0, (nF - rSide * dF) / nF0, (nR + rSide * dR) / nR0, (nR - rSide * dR) / nR0];
    // 後輪の駆動の上限 (LSD): 内側のタイヤが空転しないぶんだけ 外側へ駆動が回る (トルクバイアス比 TBR まで)。
    // オープン (TBR 1) なら 内側の 2 倍まで、LSD が強いほど 外側のタイヤも 使える
    const cIn = cw(nR - dR, nR0), cOut = cw(nR + dR, nR0);
    const lsdCap = (cIn + Math.min(cOut, this.spec.LSD * cIn)) / (cIn + cOut);
    // ロールが速く入れ替わる瞬間 (切り返し) は、ダンパーの力で後軸の荷重が一時的に偏り、後輪の横グリップが少し抜ける
    // (ロールの戻り中、かつ既に滑っているときだけ。グリップ走行の S 字では効かせない)
    const rollRate = this.rollV * this.rollA < 0 ? clamp(Math.abs(this.rollV) / (4 * mu * G), 0, 1) * clamp((Math.abs(beta) - 0.08) / 0.1, 0, 1) : 0;
    // タイヤの荷重依存 (荷重が増えても 比例してはグリップが増えない: 静的荷重との比の -0.06 乗) と、温度によるグリップ (冷えすぎ -5% / 熱すぎ 最大 -4%)
    const th = this.tireTemp;
    const gT = th < 1 ? 1 - 0.05 * (1 - th) ** 2 : 1 - 0.12 * Math.min(th - 1, 0.6) ** 2;
    const sensF = (Nf / Math.max(MASS * G * cosN * CG_REAR / WHEELBASE, 1)) ** -0.06, sensR = (Nr / Math.max(MASS * G * cosN * CG_FRONT / WHEELBASE, 1)) ** -0.06;
    const Df0 = mu * Nf * sensF * gT * effF * this.supportF, Dr0 = mu * Nr * sensR * gT * effR * (1 - 0.15 * rollRate) * this.supportR;

    // ---------- エンジン ----------
    // 後輪は空転できる: rearSlip = 後輪の周速 - 車速 [m/s]。エンジン回転は後輪の周速から決まる
    const vref = Math.max(spd0, 3);
    const wr = (Math.abs(vf) / WHEEL_R) * ratio * (60 / (2 * Math.PI));     // 車速ぶん (シフト判断用)
    const wrW = (Math.abs(vf + this.rearSlip) / WHEEL_R) * ratio * (60 / (2 * Math.PI));   // 後輪の実回転ぶん
    // 低速は半クラッチ。CVT は トルクコンバーターで 発進から 目標回転の近くまで 回る
    const clutchRpm = drive > 0.05 ? (cvt ? Math.max(1500 + drive * 2300, cvtTarget - 700) : 1500 + drive * 2300) : IDLE;
    // 前輪駆動は 前輪の 空転 (浮いたとき) も エンジンを 回す
    const wrD = FRONT_BASE >= 1 ? Math.max(wrW, (Math.abs(vf + this.frontSlip) / WHEEL_R) * ratio * (60 / (2 * Math.PI))) : wrW;
    let engineRpm = Math.max(wrD, clutchRpm);
    const coupled = this.shiftTimer === 0 && hb < 0.5 && wrD >= clutchRpm - 50;   // クラッチがつながっている
    // クラッチキック: クラッチを切って回転を上げ、つなぎ直す → エンジン+フライホイールの勢いで後輪が一気に空転する
    if (kickFire && this.shiftTimer === 0 && hb < 0.5) {
      const add = Math.max(0, Math.min(2800, REDLINE - 300 - engineRpm));
      // 回転に余裕がない (レブ付近) ときも、つなぐ衝撃で最低限は空転させる
      this.rearSlip += Math.max(((add * 2 * Math.PI) / 60 / ratio) * WHEEL_R * KICK_SHARE, 0.25 * vref);
      engineRpm += add;
    }
    // ターボ: 回転が低いほど立ち上がりが遅い (ターボラグ)。アクセルを戻すとすぐ抜ける
    {
      const bt = !TURBO ? 0 : drive > 0.05 ? clamp(drive * 1.1, 0, 1) * clamp((engineRpm - 1700) / 2600, 0, 1) : 0;
      const tau = bt > this.boost ? 0.15 + 0.85 * (1 - clamp((engineRpm - 1500) / 3500, 0, 1)) ** 1.5 : 0.18;
      this.boost += (bt - this.boost) * (1 - Math.exp(-dt / tau));
    }
    let torque = 0;
    this.limiter = false;
    if (this.shiftTimer === 0 && hb < 0.5) {
      if (drive > 0.02) {
        if (engineRpm < REDLINE) torque = torqueNA(engineRpm) * drive + (torqueFull(engineRpm) - torqueNA(engineRpm)) * this.boost;
        else this.limiter = drive > 0.9;                                    // 燃料カット
      } else if (wrD > IDLE * 1.3) torque = -(12 + wrD * 0.008);           // エンジンブレーキ
    }
    if (torque > 0) torque *= this.dmgPower;
    this.load += (clamp(torque / Math.max(torqueFull(engineRpm), 1), 0, 1) - this.load) * Math.min(1, dt * 20);
    this.shifting = this.shiftTimer > 0;
    if (reverse && vf < -12) torque = Math.min(torque, 0);
    let Fdrive = (torque * ratio * EFF / WHEEL_R) * (reverse ? -1 : 1);

    // ---------- スリップ角 ----------
    const vlon = Math.max(Math.abs(vf), 2.5);
    const alphaF = Math.atan2(vl + CG_FRONT * omega, vlon) - delta * sgnV;
    const alphaR = Math.atan2(vl - CG_REAR * omega, vlon);
    // 停止付近はスリップ角が定義できない (止まった車の切れた前輪が横力を出してしまう) ので、
    // キネマティックへ切り替わる速度域ではタイヤ横力を弱める
    const lowK = clamp((spd0 - 0.5) / 3.5, 0, 1);
    const Fyf0 = -tire(alphaF, TIRE_B_FRONT, Df0) * lowK;
    const Fyr0 = -tire(alphaR, TIRE_B_REAR, Dr0) * lowK;                   // 後輪の純横滑りでの横力 (TCS の目安)

    // ---------- 駆動配分 (ATTESA) ----------
    // ふだんは後輪寄り (前15%)。後輪が滑りそう/滑ったら最大50%まで前へ回す。
    // ただし車体が大きく横を向いているとき (ドリフト中) は前への配分を絞る: 前輪が引っ張って車をまっすぐに戻してしまうため。
    // ドリフトアシストは角度が深すぎるとき (≈25°〜40°) だけ前を戻してスピンを防ぐ
    const aB = Math.abs(beta);
    const ff = FRONT_BASE >= 1;                              // 前輪駆動: 駆動は すべて前輪。後輪へは 回さない
    const slide = (ff ? 0 : 1) * this.driftAssist * clamp((aB - 0.12) / 0.15, 0, 1) * (1 - clamp((aB - 0.45) / 0.25, 0, 1)) * (reverse ? 0 : 1) * (0.1 + 0.9 * clamp(Math.abs(this.steer) / 0.2, 0, 1));
    const kapR = this.rearSlip / vref;
    // 舵を離したら「まっすぐに戻したい」とみなす: ドリフト維持の駆動力は抜き、後輪のグリップを戻す。
    // (離しても角度を保ち続けると「ボタンを離したのに勝手に曲がり続ける」ように感じる)
    const hold = clamp(Math.abs(this.steer) / 0.2, 0, 1);
    // 舵が中立にある時間: 切り返しで一瞬 0 を横切っただけでは「離した」とみなさない
    this.relT = Math.abs(this.steer) < 0.1 ? this.relT + dt : 0;
    // 舵角から見込まれるヨーレートを超えて回っている量 (超過分 = 後輪が滑って回されている)
    const omegaKin0 = (vf * Math.tan(delta)) / WHEELBASE;
    const yawEx = omega * omegaKin0 >= 0 ? Math.max(0, Math.abs(omega) - Math.abs(omegaKin0)) : Math.abs(omega);
    // 滑っている (β が大きい) か、舵を戻しているのに車体が勢いよく回っている (ヨーレートが大きい = スピン気味)
    const relK = (1 - hold) * Math.max(clamp((aB - 0.1) / 0.15, 0, 1), clamp((yawEx - 0.15) / 0.3, 0, 1)) * (this.driftAssist > 0 ? clamp((this.relT - 0.06) / 0.1, 0, 1) : clamp(this.relT / 0.03, 0, 1)) * (reverse ? 0 : 1);
    if (slide > 0 && drive > 0.4) Fdrive = Math.max(Fdrive * (1 + 0.7 * slide * drive), Dr0 * 0.95 * slide * Math.min(1, drive * 1.25));
    const FdriveAll = Fdrive;
    let Fdf = 0;
    if (Fdrive !== 0) {
      const want = Math.max(clamp((Math.abs(Fdrive) * 0.85 / Dr0 - 0.55) / 0.45, 0, 1), clamp((Math.abs(kapR) - 0.04) / 0.12, 0, 1));
      const cut = ff ? 0 : Math.max(slide, clamp((aB - 0.25) / 0.2, 0, 1) * 0.6 * (1 - clamp((aB - 0.8) / 0.3, 0, 1)));
      Fdf = Fdrive * (FRONT_BASE + FRONT_EXTRA * want) * (1 - cut);
      Fdrive -= Fdf;                                         // 以降 Fdrive は後輪の分
      // 前輪: 旋回に使っている横力を除いた余裕の範囲だけ駆動できる
      const capF = Math.max(0.1 * Df0, Math.sqrt(Math.max(0, (0.95 * Df0) ** 2 - Fyf0 * Fyf0)));
      if (Math.abs(Fdf) > capF) {
        // 4WD は 前に入りきらない分を 後ろへ戻す。前輪駆動は 前輪が空転して 失われる
        if (ff) this.frontSpin = clamp((Math.abs(Fdf) - capF) / Math.max(capF, 1), 0, 1); else Fdrive += Fdf - Math.sign(Fdf) * capF;
        Fdf = Math.sign(Fdf) * capF;
      } else if (ff) this.frontSpin = 0;
      // TCS (アシスト): いまの旋回に必要な横力を残す範囲まで後輪の駆動を絞り、空転し始めたらさらに絞る
      if (onGround && assistE > 0 && kickK === 0 && drive > 0.02) {
        const tcCap = Math.max(0.15 * Dr0, Math.sqrt(Math.max(0, (0.95 * Dr0) ** 2 - Fyr0 * Fyr0)));
        const cap = (Dr0 + (tcCap - Dr0) * assistE) * lsdCap * this.spec.TRACTION;
        if (Math.abs(Fdrive) > cap) Fdrive = Math.sign(Fdrive) * cap;
        Fdrive *= 1 - assistE * clamp((Math.abs(kapR) - 0.05) / 0.08, 0, 1);
      }
    }
    if (onGround && relK > 0 && kickK === 0) Fdrive = Math.sign(Fdrive) * Math.min(Math.abs(Fdrive), Dr0 * (1 - 0.5 * relK));   // 離したら駆動を絞って後輪を食い付かせる
    // 舵が中立でほぼ直進のとき (= まっすぐ走りたい) は、後輪が空転しない範囲に駆動を留める (アシストの有無にかかわらず)。
    // 空転したままだと後輪の横グリップがなくなり、路面のわずかな横傾斜 (カント・かまぼこ) でも 勝手に向きが変わっていく。
    // 舵を入れる・キック・サイドブレーキ・すでに滑っている (ドリフト) ときは効かせない
    const straightK = clamp(this.relT / 0.05, 0, 1) * (1 - clamp((aB - 0.05) / 0.08, 0, 1)) * (1 - clamp((Math.abs(omega) - 0.08) / 0.1, 0, 1))
      * (reverse || kickK > 0 || hb > 0.05 ? 0 : 1);
    // (浮いている間は どれも 効かせない: タイヤが 路面に ないので エンジンの 力で 空転し、回転が 吹け上がる, P6)
    if (onGround && straightK > 0 && Fdrive > 0) {
      Fdrive = Math.min(Fdrive, Dr0 * this.spec.TRACTION * (1 - 0.06 * straightK));
      Fdrive *= 1 - 0.95 * straightK * clamp((Math.abs(kapR) - 0.08) / 0.1, 0, 1);   // 空転し始めたら 一気に絞って 食い付かせる
    }
    // 前輪駆動: 浮いた 前輪は エンジンの 力だけで 回る (吹け上がる)。着地すると 路面に つかまって すぐ 戻る
    if (ff) {
      if (!onGround && this.shiftTimer === 0 && hb < 0.5) {
        const mEqF = (I_ENGINE * ratio * ratio + I_WHEELS) / (WHEEL_R * WHEEL_R);
        this.frontSlip = clamp(this.frontSlip + (dt * FdriveAll) / mEqF, 0, 80);
      } else this.frontSlip *= Math.exp(-dt / (onGround ? 0.12 : 0.5));
      if (this.frontSlip > 0.5) this.frontSpin = Math.max(this.frontSpin, clamp(this.frontSlip / 6, 0, 1));
    }
    if (kickK > 0 && !reverse && !ff) Fdrive = Math.max(Fdrive, Dr0 * (0.6 + 0.25 * kickK));   // キック直後はつながったクラッチで押し続ける

    // ---------- 後輪: 空転/ロックを含む複合スリップ ----------
    // 後輪の周速を状態として持ち、(駆動トルク - タイヤの前後力) で加減速させる。
    // タイヤ力は「前後スリップ率 κ と スリップ角 α の合成」で決まる摩擦楕円 → 空転/ロックすると横力が抜けてテールが出る
    const hbMax = hb * Nr * mu * 1.3;                        // サイドブレーキはロックさせられる強さ
    // 駆動側 (+) は LSD の上限 (lsdCap) まで: 内側のタイヤが先に限界へ来て 空転する (全開で旋回の出口)
    const fxCap = Dr0 * lsdCap;
    const TR = this.spec.TRACTION;   // 発進時の駆動グリップの上乗せ (縦方向は横より 食いつく)
    const fxR = (s: number) => { const f = combined(alphaR, s / vref, TIRE_B_REAR, Dr0)[0]; return f > fxCap ? fxCap * TR : f > 0 ? f * TR : f; };
    {
      const vw = vf + this.rearSlip;                         // 後輪の周速
      const f0 = fxR(this.rearSlip);
      if (hbMax > 0 && Math.abs(vw) < 0.12 && Math.abs(Fdrive - f0) <= hbMax) this.rearSlip = -vf;   // ロック継続
      else {
        const mEq = ((coupled ? I_ENGINE * ratio * ratio : 0) + I_WHEELS) / (WHEEL_R * WHEEL_R);    // 後輪周りの等価質量
        const Fhb = -Math.sign(vw || vf) * hbMax;
        const kS = (fxR(this.rearSlip + 0.02) - f0) / 0.02;
        let rs = this.rearSlip + (dt * (Fdrive + Fhb - f0)) / (mEq + dt * Math.max(kS, 0));   // 半陰的 (硬いので)
        if (hbMax > 0 && Math.sign(vf + rs) !== Math.sign(vw) && vw !== 0) rs = -vf;          // 止まった → ロック
        this.rearSlip = clamp(rs, -Math.abs(vf) - 1, 80);
      }
    }
    const [FxR0, FyR0] = combined(alphaR, this.rearSlip / vref, TIRE_B_REAR, Dr0);
    const FxR = FxR0 > fxCap ? fxCap * TR : FxR0 > 0 ? FxR0 * TR : FxR0;
    const spinK = clamp((this.rearSlip / vref - 0.1) / 0.3, 0, 1) * (Math.abs(vf) > 1 ? 1 : 0);
    this.wheelspin += (Math.max(spinK, this.frontSpin) - this.wheelspin) * Math.min(1, dt * 8);

    // ---------- ブレーキ (ABS) ----------
    // ブレーキのフェード: 温度が 0.7 を超えると効きが落ちる (最大 -35%)
    const fade = 1 - 0.35 * clamp((this.brakeTemp - 0.7) / 0.6, 0, 1);
    const brakeTotal = brakePedal > 0.01 ? brakePedal * mu * W * 0.98 * fade : 0;
    // 前寄りのブレーキバランス (後輪は荷重比の75%まで): ブレーキを残して曲がっても (トレイルブレーキ) リアが出すぎない
    const Br = brakeTotal * (Nr / W) * 0.75;
    // 前輪のロック: 踏みすぎて前輪の限界を超えると、アシスト (ABS) がなければロックして制動力が落ち、横力が抜ける。
    // ABS はアシストが強いほど効く (アシスト 1 以上で完全にロックを防ぐ)
    const demandF = brakeTotal - Br;
    const lockRaw = clamp((demandF / Math.max(Df0, 1) - 1.02) / 0.25, 0, 1) * (1 - clamp(assistE, 0, 1)) * clamp(Math.abs(vf) / 4, 0, 1);
    this.brakeLock += (lockRaw - this.brakeLock) * Math.min(1, dt * 14);
    const Bf = Math.min(demandF, Df0 * (0.98 - 0.14 * this.brakeLock));

    // ---------- 摩擦円: ブレーキ/前輪駆動ぶん横力を削る ----------
    const rearUsed = Math.min(Dr0, Math.abs(FxR) + Br);
    const availR = Br > 0 ? Math.max(Dr0 * 0.2, Math.sqrt(Dr0 * Dr0 - rearUsed * rearUsed)) : Dr0;
    const frontLong = Math.min(Df0, Bf + Math.abs(Fdf));
    const availF = Math.max(Df0 * 0.4, Math.sqrt(Math.max(0, Df0 * Df0 - frontLong * frontLong))) * (1 - 0.75 * this.brakeLock);
    const Fyf = clamp(Fyf0, -availF, availF);
    const Fyr = clamp(FyR0 * lowK, -availR, availR);
    const cd = Math.cos(delta), sd = Math.sin(delta);

    // ---------- タイヤ・ブレーキの温度 ----------
    {
      // タイヤ: 前後軸のグリップ使用率 (横力 / 限界) の 2 乗で発熱、速度が上がるほど冷える
      const uF = clamp(Math.abs(Fyf0) / Math.max(Df0, 1), 0, 1.2), uR = clamp(Math.max(Math.abs(FyR0 * lowK) / Math.max(Dr0, 1), Math.abs(this.rearSlip / vref) * 2), 0, 1.2);
      const u = 0.5 * (uF + uR);
      this.tireTemp = clamp(this.tireTemp + (0.3 * u * u - (0.05 + 0.004 * Math.abs(vf)) * this.tireTemp) * dt, 0, 1.6);
      // ブレーキ: 制動の仕事 (力 × 速度) で発熱 (ゲーム用に 4 MJ で 1)、速度が上がるほど冷える
      this.brakeTemp = clamp(this.brakeTemp + (((Bf + Br) * Math.abs(vf)) / 4e6 - (0.004 + 0.0008 * Math.abs(vf)) * this.brakeTemp) * dt, 0, 1.6);
    }

    // ---------- 運動方程式 ----------
    const FxActive = FxR + Fdf * cd - Fyf * sd + MASS * gF;   // 駆動 + 舵角による抵抗 + 坂
    const resist = Bf + Br + (C_RR * W + surf.rolling * MASS) * Math.min(cT, 1) + AERO * this.aeroMul * vf * vf;
    const FyBody = Fyf * cd + Fyr + Fdf * sd;           // 前輪駆動は切った方向へ横力も出す
    const yawTorque = CG_FRONT * (Fyf * cd + Fdf * sd) - CG_REAR * Fyr;

    // 旧座標系の成分で積分し、旧座標系でワールド速度に戻す (座標系の回転は次ステップの射影で自然に入る)
    let vfN = vf + (FxActive / MASS) * dt;
    const dv = (resist / MASS) * dt;                     // 抵抗は速度の符号を反転させない
    if (Math.abs(vfN) <= dv && Math.abs(FxR + Fdf + MASS * gF) < resist) vfN = 0; else vfN -= Math.sign(vfN || sgnV) * dv;
    let vlN = vl + (FyBody / MASS + gL) * dt;
    let omegaN = omega + (yawTorque / IZ) * dt;

    // 低速はキネマティックへブレンド (バック時も)
    // (横向きに滑っているときは前進速度が小さくても動力学のまま: 速度の大きさで判断する)
    const spdN = Math.hypot(vfN, vlN);
    const k = !onGround ? 1 : vfN > 0 || !reverse ? clamp((spdN - 1) / 4, 0, 1) : 0;
    if (k < 1) {
      const omegaKin = (vfN * Math.tan(delta)) / WHEELBASE;
      omegaN = omegaN * k + omegaKin * (1 - k);
      vlN *= k;
    }

    // 舵を離したときのヨーの減衰 (セルフアライニング/ヨーダンピング):
    // 手を離したハンドルは直進へ戻り、車体の回転もすぐ収まる。グリップ走行中だけ働かせ、
    // ドリフト・キック・サイドブレーキ中、舵を入れているときには効かない
    if (onGround && vfN > 3 && hb < 0.05 && kickK === 0 && Math.abs(beta) < 0.1 && Math.abs(this.rearSlip) < 0.12 * vref) {
      const released = clamp(1 - Math.abs(this.steer) / 0.1, 0, 1);
      if (released > 0) omegaN *= Math.exp(-(7 + 6 * assistE) * released * clamp((vfN - 3) / 4, 0, 1) * dt);
    }

    // スタビリティアシスト: 大きく滑ったら舵角どおりのヨーへ引き戻す (サイドブレーキ中は効かせない)
    if (onGround && assistE > 0 && hb < 0.05 && vfN > 5 && kickK === 0) {
      // 目標ヨー = 舵角どおり、ただしグリップで出せる範囲 (0.9μg/v) まで
      const lim = (0.9 * mu0 * G) / vfN;
      // 舵を離して滑っているときは「車体を進行方向へ向ける」ヨーを目標にする。
      // 向きを固定したまま横滑りで軌跡だけが曲がっていく (勝手に曲がる) のではなく、軌跡を保ったまま車体が戻る
      const relS = clamp(1 - Math.abs(this.steer) / 0.15, 0, 1) * clamp((Math.abs(beta) - 0.08) / 0.1, 0, 1);
      const omegaRef = clamp((vfN * Math.tan(delta)) / WHEELBASE, -lim, lim) + relS * clamp(2.5 * beta, -0.9, 0.9);
      const excess = Math.abs(beta) - 0.08;
      const over = omegaN * omegaRef >= 0 ? Math.abs(omegaN) - Math.abs(omegaRef) * 1.1 : Math.abs(omegaN);
      if (excess > 0 || over > 0) {
        const gain = Math.max(excess * 30, over * 4);
        omegaN += (omegaRef - omegaN) * Math.min(1, assistE * gain * dt);
      }
    }

    // ドリフトアシスト: 舵を離したら車体を進行方向へ向けて素早く戻す (カウンターステアだけだと戻りが遅い)
    // アシストなしでも同じ: 舵を離したら (戻したい意思) 車体を進行方向へ向ける。ただし強めすぎず「なし」らしさは残す。
    // (アシスト強/弱は上のスタビリティアシストが担当)
    if (onGround && (this.driftAssist > 0 || assistE === 0) && relK > 0 && hb < 0.05 && Math.hypot(vfN, vlN) > 3 && Math.abs(beta) < 1.7 && kickK === 0) {
      omegaN += (clamp(2.5 * beta, -0.9, 0.9) - omegaN) * Math.min(1, relK * (this.driftAssist > 0 ? 6 : 4.5) * dt);
    }

    // 旧座標系で速度を組み立ててから回転
    this.vx = fx * vfN + rx * vlN;
    this.vz = fz * vfN + rz * vlN;
    this.omega = omegaN;
    this.heading -= omegaN * dt;
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // ---------- テレメトリ / サスペンション ----------
    const axNow = clamp((vfN - vf) / dt - gF, -15, 15);  // 乗員が感じる前後G (重力ぶんを除いたタイヤの力 → 荷重移動にも使う)
    this.ax += (axNow - this.ax) * Math.min(1, dt * 10);
    this.longAcc = this.ax;
    this.latAcc += (FyBody / MASS - this.latAcc) * Math.min(1, dt * 10);
    // ピッチ/ロール: 減衰の弱い2次遅れ (少し行き過ぎて戻る)
    this.pitchV += (PITCH_W * PITCH_W * (axNow - this.pitchA) - 2 * PITCH_Z * PITCH_W * this.pitchV) * dt;
    this.pitchA += this.pitchV * dt;
    this.rollV += (ROLL_W * ROLL_W * (FyBody / MASS - this.rollA) - 2 * ROLL_Z * ROLL_W * this.rollV) * dt;
    this.rollA += this.rollV * dt;
    this.vf = vfN; this.vl = vlN; this.speed = vfN; this.beta = beta;

    if (this.shiftTimer > 0) engineRpm *= 0.92;
    this.rpm += (Math.min(REDLINE + 100, engineRpm) - this.rpm) * Math.min(1, dt * 15);

    const sp = Math.abs(vf);
    const tireSlip = Math.max(Math.abs(alphaF) - 0.1, Math.abs(alphaR) - 0.09, 0) * 3.5 * k;
    const lockSlip = (this.rearSlip < -0.3 * sp && sp > 3 ? 0.7 : 0) + this.brakeLock * 0.8 + (brakePedal > 0.9 && sp > 25 ? 0.15 : 0);
    const slipTarget = clamp(tireSlip + this.wheelspin + lockSlip, 0, 1) * clamp(sp / 6, 0, 1) * clamp(cT * 3, 0, 1);   // 空中では 鳴らない
    this.slip += (slipTarget - this.slip) * Math.min(1, dt * 12);
  }

  /**
   * ガードレールとの衝突。車体の4隅をチェックし、最も食い込んだ角で
   * 反発 + 摩擦の撃力を回転込みで与える (斜めに当たると向きが変わる)。
   * (cx,cz)=コース中心線上の点, (nx,nz)=コースの右向き単位ベクトル, limit=中心からの許容距離
   * 戻り値: 衝突速度 [m/s] (0=当たっていない)
   */
  collideRail(cx: number, cz: number, nx: number, nz: number, limit: number) {
    const { MASS, CG_FRONT, CG_REAR, CG_HEIGHT, IZ, WHEEL_R, FINAL, GEARS, REVERSE_RATIO, EFF, IDLE, REDLINE, SHIFT_UP, AERO, C_RR, TIRE_B_FRONT, TIRE_B_REAR, I_ENGINE, I_WHEELS, HALF_WIDTH, HALF_LENGTH, WHEELBASE, LOCK_SLIP, TURBO, GRIP, DOWNFORCE, DF_FRONT, FRONT_BASE, FRONT_EXTRA, torqueFull, torqueNA } = this.spec;
    const mode = this.spec.modes[Math.min(this.driveMode, this.spec.modes.length - 1)];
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
    return this.contact(pen, px, pz, -side * nx, -side * nz);
  }

  /**
   * 線分の壁 (ガードレール等) との衝突。車の中心がある側を「こちら側」とし、
   * 線分の範囲で反対側へはみ出した角を押し戻す。戻り値: 衝突速度 [m/s]
   */
  collideSegment(ax: number, az: number, bx: number, bz: number) {
    const { MASS, CG_FRONT, CG_REAR, CG_HEIGHT, IZ, WHEEL_R, FINAL, GEARS, REVERSE_RATIO, EFF, IDLE, REDLINE, SHIFT_UP, AERO, C_RR, TIRE_B_FRONT, TIRE_B_REAR, I_ENGINE, I_WHEELS, HALF_WIDTH, HALF_LENGTH, WHEELBASE, LOCK_SLIP, TURBO, GRIP, DOWNFORCE, DF_FRONT, FRONT_BASE, FRONT_EXTRA, torqueFull, torqueNA } = this.spec;
    const mode = this.spec.modes[Math.min(this.driveMode, this.spec.modes.length - 1)];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
    if (L2 < 1e-6) return 0;
    const L = Math.sqrt(L2);
    // 中心が線分の延長上で遠い・壁から遠いなら何もしない
    const tc = ((this.x - ax) * dx + (this.z - az) * dz) / L2;
    if (tc < -0.6 || tc > 1.6) return 0;
    let nx = -dz / L, nz = dx / L;
    const dc = (this.x - ax) * nx + (this.z - az) * nz;
    if (Math.abs(dc) > 3.2) return 0;
    if (dc < 0) { nx = -nx; nz = -nz; }
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    const fx = -sh, fz = -ch, rx = ch, rz = -sh;
    let pen = 0, px = 0, pz = 0;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const ox = rx * sx * HALF_WIDTH + fx * sz * HALF_LENGTH;
      const oz = rz * sx * HALF_WIDTH + fz * sz * HALF_LENGTH;
      const cx = this.x + ox, cz = this.z + oz;
      const t = ((cx - ax) * dx + (cz - az) * dz) / L2;
      if (t < 0 || t > 1) continue;
      const d = (cx - ax) * nx + (cz - az) * nz;
      if (d < 0 && -d > pen) { pen = -d; px = ox; pz = oz; }
    }
    if (pen <= 0) return 0;
    return this.contact(pen, px, pz, nx, nz);
  }

  /**
   * 動いている箱 (ほかの車) との衝突。中心 (cx,cz)、前向き (ux,uz)、半長・半幅、速度 (vx,vz)。
   * 相手の速度を引いた相対速度で撃力を計算する (追突なら速度差ぶんだけ当たる)。戻り値は衝突の相対速度
   */
  collideBox(cx: number, cz: number, ux: number, uz: number, hl: number, hw: number, vx: number, vz: number) {
    const { MASS, CG_FRONT, CG_REAR, CG_HEIGHT, IZ, WHEEL_R, FINAL, GEARS, REVERSE_RATIO, EFF, IDLE, REDLINE, SHIFT_UP, AERO, C_RR, TIRE_B_FRONT, TIRE_B_REAR, I_ENGINE, I_WHEELS, HALF_WIDTH, HALF_LENGTH, WHEELBASE, LOCK_SLIP, TURBO, GRIP, DOWNFORCE, DF_FRONT, FRONT_BASE, FRONT_EXTRA, torqueFull, torqueNA } = this.spec;
    const mode = this.spec.modes[Math.min(this.driveMode, this.spec.modes.length - 1)];
    const dx = this.x - cx, dz = this.z - cz;
    if (dx * dx + dz * dz > (hl + HALF_LENGTH + 1) ** 2) return 0;
    this.vx -= vx; this.vz -= vz;
    let hit = 0;
    const rx = -uz, rz = ux;
    const C = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => [cx + ux * a * hl + rx * b * hw, cz + uz * a * hl + rz * b * hw]);
    // 1) 自分の角が相手の箱に入った: 相手の4辺を壁として
    for (let k = 0; k < 4; k++) {
      const a = C[k], b = C[(k + 1) % 4];
      // 自分の中心がこの辺の外側にあるときだけ (内側の辺で押し返さない)
      const ex = b[0] - a[0], ez = b[1] - a[1], nx = ez, nz = -ex;
      const side = (this.x - a[0]) * nx + (this.z - a[1]) * nz, inner = (cx - a[0]) * nx + (cz - a[1]) * nz;
      if (side * inner > 0) continue;
      hit = Math.max(hit, this.collideSegment(a[0], a[1], b[0], b[1]));
    }
    // 2) 相手の角が自分の箱に入った: 自分の側面か前後の面に平行な壁として押し返す
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading), fx = -sh, fz = -ch, px = ch, pz = -sh;
    for (const [qx, qz] of C) {
      const lf = (qx - this.x) * fx + (qz - this.z) * fz, lr = (qx - this.x) * px + (qz - this.z) * pz;
      const pf = HALF_LENGTH - Math.abs(lf), pr = HALF_WIDTH - Math.abs(lr);
      if (pf <= 0 || pr <= 0) continue;
      if (pr < pf) hit = Math.max(hit, this.collideSegment(qx - fx * (HALF_LENGTH + 1), qz - fz * (HALF_LENGTH + 1), qx + fx * (HALF_LENGTH + 1), qz + fz * (HALF_LENGTH + 1)));
      else hit = Math.max(hit, this.collideSegment(qx - px * (HALF_WIDTH + 1), qz - pz * (HALF_WIDTH + 1), qx + px * (HALF_WIDTH + 1), qz + pz * (HALF_WIDTH + 1)));
    }
    this.vx += vx; this.vz += vz;
    return hit;
  }

  /** 角 (px,pz: 車の中心からの位置) が法線 (n1,n2) 向きに pen だけ食い込んだ接触の撃力 */
  /** 外から 押し戻す (地形の 崖に 当たった など): 点 (px, pz) で 向き (nx, nz) へ pen [m]。戻り値 = 衝突速度 */
  push(pen: number, px: number, pz: number, nx: number, nz: number) { return this.contact(pen, px, pz, nx, nz); }

  private contact(pen: number, px: number, pz: number, n1: number, n2: number) {
    const { MASS, CG_FRONT, CG_REAR, CG_HEIGHT, IZ, WHEEL_R, FINAL, GEARS, REVERSE_RATIO, EFF, IDLE, REDLINE, SHIFT_UP, AERO, C_RR, TIRE_B_FRONT, TIRE_B_REAR, I_ENGINE, I_WHEELS, HALF_WIDTH, HALF_LENGTH, WHEELBASE, LOCK_SLIP, TURBO, GRIP, DOWNFORCE, DF_FRONT, FRONT_BASE, FRONT_EXTRA, torqueFull, torqueNA } = this.spec;
    const mode = this.spec.modes[Math.min(this.driveMode, this.spec.modes.length - 1)];
    this.x += n1 * pen; this.z += n2 * pen;

    // 接触点速度 (ワールドの角速度 ωy = -omega)
    const wy = -this.omega;
    const vcx = this.vx + wy * pz, vcz = this.vz - wy * px;
    const vn = vcx * n1 + vcz * n2;
    const sv = Math.hypot(vcx, vcz);
    if (sv > this.scrapeV) { this.scrapeV = sv; this.scrapeX = this.x + px; this.scrapeZ = this.z + pz; this.scrapeY = NaN; }
    if (vn >= 0) return 0;
    if (-vn > this.dmgV) {
      const sh = Math.sin(this.heading), ch = Math.cos(this.heading);   // 前 (−sh, −ch)・右 (ch, −sh)
      this.dmgV = -vn; this.dmgX = px * ch - pz * sh; this.dmgF = -px * sh - pz * ch; this.dmgY = NaN;
      this.dmgNX = n1 * ch - n2 * sh; this.dmgNF = -n1 * sh - n2 * ch; this.dmgUp = false;
    }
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

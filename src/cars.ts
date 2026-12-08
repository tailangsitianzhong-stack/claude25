/**
 * 車ごとの諸元 (CarSpec)。物理 (car.ts) が これを読む。車を足すときは `defineCar` で 1 台ぶん作って CARS に並べる。
 * 名前の大文字は 物理の式と 同じ記号 (式を そのまま読めるように)。エンブレム・ロゴ類は 入れない。
 */
export type CarId = 'r33';

export interface CarRaw {
  id: CarId;
  /** 選択画面の表示名 */
  name: string;
  /** 一行の説明 */
  blurb: string;
  MASS: number;          // 車重 [kg]
  CG_FRONT: number;      // 重心→前軸 [m]
  CG_REAR: number;       // 重心→後軸 [m]
  CG_HEIGHT: number;     // 重心高 [m]
  IZ: number;            // ヨー慣性モーメント [kg·m²]
  WHEEL_R: number;       // タイヤの半径 [m]
  FINAL: number;         // 最終減速比
  GEARS: number[];       // 前進ギア比
  REVERSE_RATIO: number;
  EFF: number;           // 駆動系の効率
  IDLE: number;          // アイドル回転 [rpm]
  REDLINE: number;       // レブリミット [rpm]
  SHIFT_UP: number;      // 全開時のシフトアップ回転 [rpm]
  AERO: number;          // 0.5·ρ·Cd·A
  C_RR: number;          // 転がり抵抗係数
  TIRE_B_FRONT: number;  // タイヤ特性 (大きいほど 早く 限界へ)
  TIRE_B_REAR: number;
  I_ENGINE: number;      // エンジン+フライホイールの慣性 [kg·m²]
  I_WHEELS: number;      // 後輪+ドライブシャフト周りの慣性 [kg·m²]
  HALF_WIDTH: number;    // 当たり判定 (半幅・半長) [m]
  HALF_LENGTH: number;
  /** トルク曲線 (全開): 回転数 [rpm] と トルク [Nm] */
  T_RPM: number[];
  T_NM: number[];
  /** ターボ付きか。付いていなければ 過給の遅れはなく、トルクは 常に全開の曲線 */
  TURBO: boolean;
  /** ターボ付きのとき、過給が効かない (ブースト 0) ときの トルクの割合 */
  NA_FRAC: number;
}

export interface CarSpec extends CarRaw {
  WHEELBASE: number;
  FRONT_PEAK: number;
  LOCK_SLIP: number;
  torqueFull(rpm: number): number;
  torqueNA(rpm: number): number;
}

const TIRE_C = 1.45;

export function defineCar(r: CarRaw): CarSpec {
  const torqueFull = (rpm: number) => {
    const { T_RPM, T_NM } = r;
    if (rpm <= T_RPM[0]) return T_NM[0];
    for (let i = 1; i < T_RPM.length; i++) {
      if (rpm < T_RPM[i]) { const t = (rpm - T_RPM[i - 1]) / (T_RPM[i] - T_RPM[i - 1]); return T_NM[i - 1] + (T_NM[i] - T_NM[i - 1]) * t; }
    }
    return 0;
  };
  const FRONT_PEAK = Math.tan(Math.PI / (2 * TIRE_C)) / r.TIRE_B_FRONT;
  return {
    ...r,
    WHEELBASE: r.CG_FRONT + r.CG_REAR,
    FRONT_PEAK,
    // フルロックで前輪に許す「ニュートラルステアに必要な舵角」からの上乗せ (スリップ角分)。小さくして、舵の量と横Gをほぼ比例させる
    LOCK_SLIP: FRONT_PEAK * 0.3,
    torqueFull,
    torqueNA: (rpm) => torqueFull(rpm) * r.NA_FRAC,
  };
}

/** BNR33 (R33 GT-R): RB26DETT (ブースト全開 368Nm@4400 / 280ps@6800)、ATTESA 風の後輪寄り 4WD、5MT 相当 */
export const R33 = defineCar({
  id: 'r33', name: 'スカイライン GT-R (R33)', blurb: 'ツインターボの直6・後輪寄り4WD。',
  MASS: 1530, CG_FRONT: 1.25, CG_REAR: 1.45, CG_HEIGHT: 0.52, IZ: 2700,
  WHEEL_R: 0.326, FINAL: 3.545, GEARS: [3.214, 1.925, 1.302, 1.0, 0.752], REVERSE_RATIO: 3.438, EFF: 0.87,
  IDLE: 800, REDLINE: 8000, SHIFT_UP: 7300, AERO: 0.45, C_RR: 0.015,
  TIRE_B_FRONT: 12, TIRE_B_REAR: 15, I_ENGINE: 0.22, I_WHEELS: 2.6,
  HALF_WIDTH: 0.9, HALF_LENGTH: 2.2,
  T_RPM: [800, 1500, 2000, 2500, 3000, 3500, 4400, 5000, 5500, 6000, 6800, 7500, 8000, 8400],
  T_NM: [80, 100, 130, 210, 290, 345, 368, 355, 340, 320, 289, 245, 200, 100],
  TURBO: true, NA_FRAC: 0.45,
});

export const CARS: CarSpec[] = [R33];
export const carById = (id: string): CarSpec => CARS.find((c) => c.id === id) ?? R33;

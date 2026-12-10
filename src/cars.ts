/**
 * 車ごとの諸元 (CarSpec)。物理 (car.ts) が これを読む。車を足すときは `defineCar` で 1 台ぶん作って CARS に並べる。
 * 名前の大文字は 物理の式と 同じ記号 (式を そのまま読めるように)。エンブレム・ロゴ類は 入れない。
 */
export type CarId = 'r33' | 'aventador' | 'lfa' | 'challenger' | 'roadster' | 'nbox';

/** ドライブモード: 変速の速さ・変速点・走行アシスト (トラクション/スタビリティ制御) の強さ */
export interface DriveMode {
  id: string;
  name: string;
  shiftUp: number;      // シフトアップのトルク切れ [s]
  shiftDown: number;
  upBase: number;       // アクセルを緩めたときの シフトアップ回転 [rpm]。踏むほど upBase + upSpan × 開度 まで引っ張る
  upSpan: number;
  assistScale: number;  // 走行アシストの強さ × (設定の強さ)
  /** CVT の 目標回転 [rpm]: [わずかに踏んだとき, 全開のとき]。CVT の車だけ */
  cvt?: [number, number];
}

/** エンジン音の作り (audio.ts) */
export interface SoundSpec {
  cyl: number;          // 気筒数 (等間隔点火)
  anchors: number[];    // ループ波形を作る回転数
  pipeHz: number;       // 排気管の共鳴 [Hz] (低い = 太い音)
  rough: number;        // 燃焼のばらつき (1 = 直6 並み。小さいほど なめらか)
  drive: number;        // 排気のひずみ (荒さ)
  turbo: boolean;       // 過給の笛・ブローオフを鳴らすか
  howl?: number;        // 高回転の澄んだ高音 (点火周波数の 2〜4 倍) の強さ。0 / なし = 足さない
}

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
  /** 視点 (車ごとに ちょうどいい位置へ)。追従: 後方距離 [m]・カメラ高さ [m]・注視点の高さ [m]・注視点の前寄せ [m]・水平視野角 [度]、車内の水平視野角 [度] */
  VIEW: { chaseDist: number; chaseHeight: number; lookHeight: number; lookAhead: number; chaseFov: number; cockpitFov: number };
  /** トルク曲線 (全開): 回転数 [rpm] と トルク [Nm] */
  T_RPM: number[];
  T_NM: number[];
  /** ターボ付きか。付いていなければ 過給の遅れはなく、トルクは 常に全開の曲線 */
  TURBO: boolean;
  /** ターボ付きのとき、過給が効かない (ブースト 0) ときの トルクの割合 */
  NA_FRAC: number;
  /** 走行抵抗 / 接地 */
  GRIP: number;          // タイヤのグリップ (路面の摩擦係数に掛ける)
  DOWNFORCE: number;     // ダウンフォース [N/(m/s)²] (速度の2乗で 接地荷重が増える)
  DF_FRONT: number;      // ダウンフォースの前軸の割合
  FRONT_BASE: number;    // 4WD の前への配分 (ふだん)
  FRONT_EXTRA: number;   // 後輪が滑りそうなとき 前へ上乗せする最大の割合
  MODES?: DriveMode[];   // ドライブモード (なければ 1 つだけ)
  TRACK?: number;        // トレッド (左右のタイヤの間隔) [m]。省略 = 1.55
  LSD?: number;          // 後輪の LSD (トルクバイアス比)。1 = オープン (内側の空転で駆動を失う) / 大きいほど 内側が浮いても 外側へ駆動を伝える。省略 = 2.5
  TRACTION?: number;     // 発進・加速時の駆動グリップの上乗せ (縦方向は横より 食いつく)。省略 = 1
  ROLL_FRONT?: number;   // 左右の荷重移動を前軸が受け持つ割合 (大きいほど アンダー寄り)。省略 = 0.58
  BODY_MOTION?: number;  // 見た目の 車体の傾き (ロール・ピッチ) の倍率。背が高く 柔らかい車ほど 大きい。省略 = 1
  /** 乗り心地 (P6): 固有振動数 [Hz]・減衰比・底づきまでの 余裕 [m]。硬く 小さく 揺れる スーパーカー、柔らかく 大きく 揺れる 軽 など。省略 = R33 と 同じ */
  SUSP?: { hz: number; zeta: number; bump: number };
  CVT?: boolean;         // 無段変速 (GEARS の 最初と最後の比の間を 連続に動く。段は 表示・音のための いちばん近い段)
  sound: SoundSpec;
}

export interface CarSpec extends CarRaw {
  TRACK: number;
  LSD: number;
  ROLL_FRONT: number;
  BODY_MOTION: number;
  SUSP: { hz: number; zeta: number; bump: number };
  CVT: boolean;
  TRACTION: number;
  WHEELBASE: number;
  FRONT_PEAK: number;
  LOCK_SLIP: number;
  modes: DriveMode[];
  torqueFull(rpm: number): number;
  torqueNA(rpm: number): number;
}

const TIRE_C = 1.45;
const DEFAULT_MODE: DriveMode = { id: 'normal', name: '標準', shiftUp: 0.22, shiftDown: 0.15, upBase: 3000, upSpan: 4300, assistScale: 1 };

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
    TRACK: r.TRACK ?? 1.55,
    LSD: r.LSD ?? 2.5,
    ROLL_FRONT: r.ROLL_FRONT ?? 0.58,
    BODY_MOTION: r.BODY_MOTION ?? 1,
    SUSP: r.SUSP ?? { hz: 1.6, zeta: 0.42, bump: 0.09 },
    CVT: r.CVT ?? false,
    TRACTION: r.TRACTION ?? 1,
    WHEELBASE: r.CG_FRONT + r.CG_REAR,
    FRONT_PEAK,
    // フルロックで前輪に許す「ニュートラルステアに必要な舵角」からの上乗せ (スリップ角分)。小さくして、舵の量と横Gをほぼ比例させる
    LOCK_SLIP: FRONT_PEAK * 0.3,
    torqueFull,
    torqueNA: (rpm) => torqueFull(rpm) * r.NA_FRAC,
    modes: r.MODES ?? [DEFAULT_MODE],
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
  VIEW: { chaseDist: 5.8, chaseHeight: 1.7, lookHeight: 0.8, lookAhead: 1.2, chaseFov: 74, cockpitFov: 86 },
  T_RPM: [800, 1500, 2000, 2500, 3000, 3500, 4400, 5000, 5500, 6000, 6800, 7500, 8000, 8400],
  T_NM: [80, 100, 130, 210, 290, 345, 368, 355, 340, 320, 289, 245, 200, 100],
  TURBO: true, NA_FRAC: 0.45,
  GRIP: 1, DOWNFORCE: 0, DF_FRONT: 0.5, FRONT_BASE: 0.15, FRONT_EXTRA: 0.35,
  TRACK: 1.48, LSD: 2.5, ROLL_FRONT: 0.58,   // 後輪に機械式 LSD (1.5 ウェイ)
  sound: { cyl: 6, anchors: [800, 1300, 2000, 3000, 4300, 5800, 7400], pipeHz: 135, rough: 1, drive: 1, turbo: true },
});

/**
 * ランボルギーニ アヴェンタドール LP700-4 (緑)。V12 6.5L 自然吸気 (700ps/8250rpm・690Nm/5500rpm)、7速シングルクラッチ (ISR)、
 * ミッドシップの4WD (ふだんは ほぼ後輪駆動、後輪が滑りそうなとき前へ)。車重 約1.6t・前後 43:57。
 * 変速: ストラダは ゆっくり (0.25 s)、スポーツは 速く、コルサは 最速 (0.07 s) で 高回転まで引っ張り、アシストも弱い
 */
export const AVENTADOR = defineCar({
  id: 'aventador', name: 'アヴェンタドール LP700-4 (緑)', blurb: 'V12 自然吸気・ミッドシップ4WD・7速ISR。左ハンドル・フルデジタルメーター・パドルシフト・ドライブモード切替。',
  SUSP: { hz: 2.0, zeta: 0.5, bump: 0.07 },
  MASS: 1625, CG_FRONT: 1.54, CG_REAR: 1.16, CG_HEIGHT: 0.45, IZ: 2400,
  WHEEL_R: 0.343, FINAL: 3.4, GEARS: [3.909, 2.438, 1.810, 1.458, 1.185, 0.967, 0.806], REVERSE_RATIO: 3.909, EFF: 0.9,
  IDLE: 900, REDLINE: 8500, SHIFT_UP: 8150, AERO: 0.47, C_RR: 0.014,
  TIRE_B_FRONT: 12, TIRE_B_REAR: 14, I_ENGINE: 0.3, I_WHEELS: 3.2,
  HALF_WIDTH: 1.0, HALF_LENGTH: 2.4,
  VIEW: { chaseDist: 5.6, chaseHeight: 1.35, lookHeight: 0.6, lookAhead: 1.0, chaseFov: 72, cockpitFov: 90 },
  T_RPM: [900, 1500, 2000, 3000, 4000, 5000, 5500, 6500, 7500, 8250, 8500, 8800, 9000],
  T_NM: [250, 320, 390, 480, 580, 665, 690, 680, 640, 596, 560, 300, 100],
  TURBO: false, NA_FRAC: 1,
  GRIP: 1.1, DOWNFORCE: 0.3, DF_FRONT: 0.45, FRONT_BASE: 0.08, FRONT_EXTRA: 0.42,
  TRACK: 1.72, LSD: 3, ROLL_FRONT: 0.55,
  MODES: [
    { id: 'strada', name: 'ストラダ', shiftUp: 0.25, shiftDown: 0.18, upBase: 2600, upSpan: 4200, assistScale: 1 },
    { id: 'sport', name: 'スポーツ', shiftUp: 0.12, shiftDown: 0.09, upBase: 3800, upSpan: 4200, assistScale: 0.7 },
    { id: 'corsa', name: 'コルサ', shiftUp: 0.07, shiftDown: 0.06, upBase: 5200, upSpan: 3000, assistScale: 0.35 },
  ],
  sound: { cyl: 12, anchors: [900, 1500, 2300, 3400, 4800, 6300, 7900], pipeHz: 190, rough: 0.45, drive: 0.85, turbo: false },
});

/**
 * レクサス LFA (白)。V10 4.8L 自然吸気 (560ps/8700rpm・480Nm/7000rpm・レッド 9000rpm)、6速シングルクラッチ (ASG)、
 * フロントミッドシップの後輪駆動 (トランスアクスル。前後 48:52)。車重 1480 kg。右ハンドル。
 * 数値の出どころ: ギア比 3.231/2.188/1.609/1.233/0.970/0.795・最終 3.417 × カウンター 1.259、タイヤ 前 265/35R20・後 305/30R20
 * 変速: ASG は 最速 0.2 秒。ノーマル/スポーツ/ウェット (ウェットは 変速をゆるやかに、アシストを強めに)
 */
export const LFA = defineCar({
  id: 'lfa', name: 'レクサス LFA (白)', blurb: 'V10 自然吸気・フロントミッド後輪駆動・6速ASG。(外装・内装は準備中で R33 のまま)',
  SUSP: { hz: 1.9, zeta: 0.48, bump: 0.075 },
  MASS: 1480, CG_FRONT: 1.355, CG_REAR: 1.25, CG_HEIGHT: 0.45, IZ: 2250,
  WHEEL_R: 0.346, FINAL: 4.302, GEARS: [3.231, 2.188, 1.609, 1.233, 0.970, 0.795], REVERSE_RATIO: 3.59, EFF: 0.9,
  IDLE: 1000, REDLINE: 9000, SHIFT_UP: 8700, AERO: 0.42, C_RR: 0.014,
  TIRE_B_FRONT: 12, TIRE_B_REAR: 14, I_ENGINE: 0.2, I_WHEELS: 3.0,
  HALF_WIDTH: 0.95, HALF_LENGTH: 2.25,
  VIEW: { chaseDist: 5.6, chaseHeight: 1.4, lookHeight: 0.6, lookAhead: 1.0, chaseFov: 72, cockpitFov: 88 },
  T_RPM: [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 8700, 9000, 9300, 9700],
  T_NM: [230, 300, 360, 400, 430, 460, 480, 470, 452, 420, 300, 100],
  TURBO: false, NA_FRAC: 1,
  GRIP: 1.15, DOWNFORCE: 0.15, DF_FRONT: 0.45, FRONT_BASE: 0, FRONT_EXTRA: 0,
  TRACK: 1.58, LSD: 2.5, ROLL_FRONT: 0.55,   // トルセン式 LSD
  MODES: [
    { id: 'normal', name: 'ノーマル', shiftUp: 0.2, shiftDown: 0.14, upBase: 3000, upSpan: 4600, assistScale: 1 },
    { id: 'sport', name: 'スポーツ', shiftUp: 0.1, shiftDown: 0.08, upBase: 4200, upSpan: 4500, assistScale: 0.65 },
    { id: 'wet', name: 'ウェット', shiftUp: 0.3, shiftDown: 0.2, upBase: 2400, upSpan: 3600, assistScale: 1.3 },
  ],
  sound: { cyl: 10, anchors: [1000, 1700, 2600, 3800, 5200, 6900, 8700], pipeHz: 260, rough: 0.3, drive: 0.7, turbo: false, howl: 0.4 },
});

/**
 * ダッジ チャレンジャー SRT ヘルキャット (黒)。6.2L スーパーチャージャー付き V8 (707PS/6000rpm・881Nm/4800rpm・レブ 6200rpm)、8速AT (トルクフライト)、
 * 後輪駆動。車重 約 2.0t (4,430 lb)・前後 約 57:43 (前が重い)・ホイールベース 2.946 m。左ハンドル。
 * 数値の出どころ: 車重・ホイールベース・出力は TrueCar / auto123 / Fox Business 等のスペック表、8速の変速比 4.71/3.14/2.10/1.67/1.29/1.00/0.84/0.67 (Stellantis 発表)、
 * 最終減速比 2.62 (標準)。トルク曲線は 最大値 (881Nm@4800・707PS@6000 → 約 840Nm) を通る形にした推定。トレッド・重心高・慣性・タイヤ (275/40R20 → 半径 0.363) は推定
 * 変速: ATなので 速い。ノーマル/スポーツ/トラック
 */
export const CHALLENGER = defineCar({
  id: 'challenger', name: 'ダッジ チャレンジャー (黒)', blurb: 'スーパーチャージャー V8・後輪駆動・8速AT。左ハンドル。',
  SUSP: { hz: 1.35, zeta: 0.36, bump: 0.1 },
  MASS: 2008, CG_FRONT: 1.267, CG_REAR: 1.679, CG_HEIGHT: 0.55, IZ: 3900,
  WHEEL_R: 0.363, FINAL: 2.62, GEARS: [4.71, 3.14, 2.10, 1.67, 1.29, 1.00, 0.84, 0.67], REVERSE_RATIO: 3.30, EFF: 0.88,
  IDLE: 700, REDLINE: 6200, SHIFT_UP: 6000, AERO: 0.52, C_RR: 0.015,
  TIRE_B_FRONT: 11, TIRE_B_REAR: 13, I_ENGINE: 0.35, I_WHEELS: 3.2,
  HALF_WIDTH: 0.96, HALF_LENGTH: 2.5,
  VIEW: { chaseDist: 6.4, chaseHeight: 1.7, lookHeight: 0.75, lookAhead: 1.2, chaseFov: 72, cockpitFov: 86 },
  T_RPM: [700, 1000, 1500, 2000, 3000, 4000, 4800, 5500, 6000, 6200, 6400, 6700],
  T_NM: [300, 400, 500, 570, 720, 840, 881, 860, 839, 820, 600, 150],
  TURBO: false, NA_FRAC: 1,
  GRIP: 1.0, DOWNFORCE: 0, DF_FRONT: 0.5, FRONT_BASE: 0, FRONT_EXTRA: 0,
  TRACK: 1.6, LSD: 2.5, ROLL_FRONT: 0.6, TRACTION: 1.5,   // 機械式 LSD。広い後輪タイヤ+荷重移動で 発進は 横グリップより食いつく
  MODES: [
    { id: 'normal', name: 'ノーマル', shiftUp: 0.18, shiftDown: 0.12, upBase: 1700, upSpan: 3800, assistScale: 1 },     // 8 速なので 軽い踏み方では 早めに高いギアへ (100 km/h 巡航は 6 速 約 1,900 rpm)
    { id: 'sport', name: 'スポーツ', shiftUp: 0.1, shiftDown: 0.08, upBase: 3400, upSpan: 2600, assistScale: 0.65 },
    { id: 'track', name: 'トラック', shiftUp: 0.07, shiftDown: 0.06, upBase: 4200, upSpan: 1800, assistScale: 0.35 },
  ],
  sound: { cyl: 8, anchors: [700, 1100, 1700, 2500, 3500, 4600, 6200], pipeHz: 105, rough: 0.9, drive: 1.15, turbo: false, howl: 0.55 },
});

/**
 * マツダ ロードスター 初代 (NA・赤)。1.6L 直列 4 気筒 NA (120PS/6500rpm・14.0kgm=137Nm/5500rpm)、5MT (自動で変速)、後輪駆動。
 * 車重 約 940 kg・前後 50:50・ホイールベース 2.265 m。右ハンドル。リトラクタブルヘッドライト (「目」ボタンで開閉)・幌を畳んだオープン。
 * 数値の出どころ: ギア比 3.136/1.888/1.330/1.000/0.814・最終 4.100 (NA6 1.6 の 5MT)、タイヤ 185/60R14 (半径 0.289 m)。トルク曲線は
 * 最大値 (137Nm@5500・120PS@6500 → 約 130Nm) を通る推定。重心高・慣性・トレッドは推定。LSD は ほぼオープン (内側が浮くと 駆動が逃げる)
 * 変速: ノーマル / スポーツ (R33 と同じ作り。MT らしく 速めに変速)
 */
export const ROADSTER = defineCar({
  id: 'roadster', name: 'マツダ ロードスター (初代・赤)', blurb: '1.6L 自然吸気・後輪駆動・5速。軽くて素直。右ハンドル。リトラクタブルヘッドライト (「目」ボタンで開閉)。',
  SUSP: { hz: 1.5, zeta: 0.4, bump: 0.085 },
  MASS: 940, CG_FRONT: 1.13, CG_REAR: 1.135, CG_HEIGHT: 0.42, IZ: 1150,
  WHEEL_R: 0.289, FINAL: 4.1, GEARS: [3.136, 1.888, 1.330, 1.0, 0.814], REVERSE_RATIO: 3.758, EFF: 0.84,
  IDLE: 850, REDLINE: 7000, SHIFT_UP: 6500, AERO: 0.39, C_RR: 0.014,
  TIRE_B_FRONT: 12, TIRE_B_REAR: 14, I_ENGINE: 0.14, I_WHEELS: 1.6,
  HALF_WIDTH: 0.84, HALF_LENGTH: 1.99,
  VIEW: { chaseDist: 5.0, chaseHeight: 1.45, lookHeight: 0.6, lookAhead: 1.0, chaseFov: 74, cockpitFov: 90 },
  T_RPM: [850, 1500, 2000, 3000, 4000, 4500, 5500, 6500, 6900, 7200, 7500],
  T_NM: [85, 100, 108, 122, 131, 134, 137, 130, 120, 95, 40],
  TURBO: false, NA_FRAC: 1,
  GRIP: 0.92, DOWNFORCE: 0, DF_FRONT: 0.5, FRONT_BASE: 0, FRONT_EXTRA: 0,
  TRACK: 1.41, LSD: 1.4, ROLL_FRONT: 0.56,
  MODES: [
    { id: 'normal', name: 'ノーマル', shiftUp: 0.22, shiftDown: 0.15, upBase: 3000, upSpan: 3200, assistScale: 1 },
    { id: 'sport', name: 'スポーツ', shiftUp: 0.12, shiftDown: 0.09, upBase: 4200, upSpan: 2400, assistScale: 0.65 },
  ],
  sound: { cyl: 4, anchors: [850, 1300, 2000, 3000, 4200, 5400, 6900], pipeHz: 150, rough: 0.6, drive: 0.8, turbo: false },
});

export const NBOX = defineCar({
  id: 'nbox', name: 'ホンダ N-BOX (緑)', blurb: '660cc 3 気筒ターボ・前輪駆動・CVT。背が高く 室内が広い軽自動車。右ハンドル。',
  SUSP: { hz: 1.2, zeta: 0.32, bump: 0.11 },
  MASS: 930, CG_FRONT: 1.0, CG_REAR: 1.52, CG_HEIGHT: 0.62, IZ: 1000,
  WHEEL_R: 0.279, FINAL: 5.4, GEARS: [2.6, 1.85, 1.38, 1.07, 0.84, 0.66, 0.52], REVERSE_RATIO: 2.6, EFF: 0.82,
  IDLE: 800, REDLINE: 7000, SHIFT_UP: 6000, AERO: 0.56, C_RR: 0.013,
  TIRE_B_FRONT: 12, TIRE_B_REAR: 13, I_ENGINE: 0.08, I_WHEELS: 1.3,
  HALF_WIDTH: 0.74, HALF_LENGTH: 1.70,
  VIEW: { chaseDist: 5.2, chaseHeight: 1.9, lookHeight: 0.9, lookAhead: 1.0, chaseFov: 74, cockpitFov: 88 },
  T_RPM: [800, 1500, 2000, 2600, 3500, 4500, 5500, 6000, 6500, 7000, 7300],
  T_NM: [55, 80, 98, 104, 104, 96, 82, 75, 64, 48, 30],
  TURBO: true, NA_FRAC: 0.62,
  GRIP: 0.85, DOWNFORCE: 0, DF_FRONT: 0.5, FRONT_BASE: 1, FRONT_EXTRA: 0,
  TRACK: 1.30, LSD: 1, ROLL_FRONT: 0.66, BODY_MOTION: 2.2, CVT: true,
  MODES: [
    { id: 'normal', name: 'ノーマル', shiftUp: 0.22, shiftDown: 0.15, upBase: 3000, upSpan: 3000, assistScale: 1, cvt: [1500, 5500] },
    { id: 'sport', name: 'S モード', shiftUp: 0.12, shiftDown: 0.09, upBase: 4000, upSpan: 2400, assistScale: 0.8, cvt: [2300, 5900] },
  ],
  sound: { cyl: 3, anchors: [800, 1300, 2000, 3000, 4200, 5400, 6900], pipeHz: 190, rough: 0.8, drive: 0.75, turbo: true },
});

export const CARS: CarSpec[] = [R33, AVENTADOR, LFA, CHALLENGER, ROADSTER, NBOX];
export const carById = (id: string): CarSpec => CARS.find((c) => c.id === id) ?? R33;

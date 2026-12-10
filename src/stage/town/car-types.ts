/**
 * ほかの車の車種表 (M3+)。three.js に依存しない。
 *
 * 寸法とシルエットは実在の車をモデルにしている (コメントの「系統」)。ゲーム内では車名・エンブレムは出さない。
 * 寸法は各系統の代表的なグレードのカタログ値 (全長・全幅・全高・ホイールベース・タイヤサイズ) から。
 *
 * 座標: u = 前のバンパーの先端からの距離 [m] (後ろへ +)、y = 地面からの高さ [m]。
 *
 * top: 側面から見た上の輪郭 (前のバンパー → 後ろのバンパー)。点の3番目の値は、その点から始まる部分の名前:
 *   bumper 前バンパー / face 前の面 (キャブオーバー) / hood ボンネット / glassF フロントガラス / roof ルーフ /
 *   glassR リアガラス / deck トランク / tail 後ろの面 / back キャブの後ろの面 (トラック)
 * bottom: 下の輪郭 (前 → 後ろ)。タイヤの所は車体の下面の高さ。
 * plan: 上から見た半幅の割合 (全幅/2 に対して) の表 [u, 割合]。前後の角の丸み。
 * roofW: ルーフの半幅の割合 (タンブルホーム = 窓が内側へ倒れる分)。
 * belt: 窓の下端の高さ [u, y] (前 → 後ろ)。
 * pillars: 窓を区切る柱 (B・C ピラー) の位置 u と幅。
 */

export type Seg = 'bumper' | 'face' | 'hood' | 'glassF' | 'roof' | 'glassR' | 'deck' | 'tail' | 'back';
export type Pt = [number, number] | [number, number, Seg];
export type LampShape = 'h' | 'v' | 'bar' | 'round';

export interface Lamp { y: number; h: number; w: number; shape: LampShape }
export interface Bed {
  /** 荷台の前端・後端 u、床の高さ、あおり (側板) の高さ。box = 箱車 (アルミバン) の天井の高さ */
  u0: number; u1: number; floor: number; gate: number; box?: number;
  /** はしご形フレームの下面の高さ */
  frameY: number;
}
export interface Trailer {
  /** トレーラーの全長・荷台の箱の床と天井の高さ */
  len: number; floor: number; top: number;
  /** キングピン (連結の点): トラクタの前からの u、トレーラーの前からの距離 */
  kingU: number; kingT: number;
  /** 車軸の位置 (トレーラーの前から)、タイヤ (ダブル) */
  axles: number[]; tireR: number; tireW: number;
  paints: [number, number][];
}
export interface CarSpec {
  id: string;
  /** ゲーム内の一般名 */
  name: string;
  /** モデルにした実車の系統 (資料用。画面には出さない) */
  ref: string;
  L: number; W: number; H: number;
  wb: number;         // ホイールベース
  ovF: number;        // 前のオーバーハング (前軸の位置 u)
  tread: number;      // トレッド (左右のタイヤの中心の間隔)
  tireR: number; tireW: number;
  /** 前輪が後輪と違う大きさ (トラクター)。ないと tireR / tireW */
  tireRF?: number; tireWF?: number;
  dualRear?: boolean; // 後輪がダブルタイヤ
  top: Pt[];
  bottom: Pt[];
  plan: [number, number][];
  roofW: number;
  belt: [number, number][];
  pillars: [number, number][];
  head: Lamp; tail: Lamp;
  bed?: Bed;
  /** 屋根の上の物: タクシーの行灯 / ルーフレール / バスの冷房装置 */
  roofItem?: 'andon' | 'rails' | 'ac';
  /** 横の窓の上端の高さ (バス: 窓の上に車体の帯がある)。ないと窓はルーフの近くまで */
  winTop?: number;
  /** 路線バス (左側の扉・行先表示・バス停に止まる) */
  bus?: boolean;
  /** セミトレーラーを引くトラクタ (車種表の寸法はトラクタだけ。トレーラーは trailer) */
  trailer?: Trailer;
  /** 色と重み */
  paints: [number, number][];
  /** 交通: 加速 [m/s²]、速度の係数、道路ごとの出やすさ (高速 / 街の幹線 / 生活道路 / 海岸・峠) */
  accel: number; vf: number;
  /** 走り方: heavy = 大型寄り (高速の追い越し車線に入らない、車間を広く) / keepLeft = 左 (遅い側) の車線を好む */
  heavy?: boolean; keepLeft?: boolean;
  mix: { exp: number; town: number; local: number; rural: number; /** 田舎道・農道 (ないと local) */ farm?: number };
  /** トラクター: 田舎道・農道だけを走る、地上高が高い */
  tractor?: boolean;
}

// よく使う色 (国内の新車の色の構成をおおまかに: 白・パール 3〜4割、黒 2割、銀・灰 1〜2割)
const WHITE = 0xf2f2ee, PEARL = 0xe9e6dc, BLACK = 0x15161a, SILVER = 0xb9bdc2, GRAY = 0x5d6369, NAVY = 0x1f2d4a;
const RED = 0x8c1c22, BLUE = 0x2d5a8c, GREEN = 0x3d5a47, BEIGE = 0xd6c8a8, BROWN = 0x5c4635, MINT = 0xb7d6c6, PINK = 0xe3c3c0, YELLOW = 0xe8b830;
const COMMON: [number, number][] = [[PEARL, 3], [WHITE, 2], [BLACK, 2.2], [SILVER, 1.3], [GRAY, 1], [NAVY, 0.6], [RED, 0.5], [BLUE, 0.5], [BROWN, 0.3], [GREEN, 0.2]];

export const CAR_SPECS: CarSpec[] = [
  {
    id: 'kei-wagon', name: '軽ハイトワゴン', ref: 'ホンダ N-BOX (JF3) 系',
    L: 3.395, W: 1.475, H: 1.79, wb: 2.52, ovF: 0.50, tread: 1.30, tireR: 0.29, tireW: 0.155,
    top: [[0, 0.32, 'bumper'], [0.02, 0.62], [0.08, 0.80], [0.16, 0.88, 'hood'], [0.55, 1.00], [0.62, 1.02, 'glassF'], [1.12, 1.70], [1.30, 1.78, 'roof'], [2.40, 1.79], [3.27, 1.77], [3.33, 1.72, 'glassR'], [3.37, 1.14, 'tail'], [3.395, 0.95], [3.39, 0.55], [3.36, 0.36]],
    bottom: [[0, 0.32], [0.18, 0.22], [0.90, 0.17], [2.80, 0.17], [3.25, 0.26], [3.36, 0.36]],
    plan: [[0, 0.80], [0.12, 0.95], [0.35, 1], [3.20, 1], [3.395, 0.94]], roofW: 0.90,
    belt: [[0.62, 1.02], [3.33, 1.10]], pillars: [[1.86, 0.10], [2.78, 0.09]],
    head: { y: 0.86, h: 0.20, w: 0.40, shape: 'h' }, tail: { y: 1.02, h: 0.48, w: 0.14, shape: 'v' },
    paints: [[PEARL, 3], [BLACK, 1.5], [SILVER, 1], [BEIGE, 1], [MINT, 0.6], [PINK, 0.5], [BROWN, 0.5], [NAVY, 0.4]],
    accel: 1.5, vf: 0.94, mix: { exp: 0.5, town: 2.2, local: 3.0, rural: 1.2 },
  },
  {
    id: 'kei-truck', name: '軽トラック', ref: 'スズキ キャリイ (DA16T)・ダイハツ ハイゼット系',
    L: 3.395, W: 1.475, H: 1.765, wb: 1.905, ovF: 0.60, tread: 1.30, tireR: 0.27, tireW: 0.145,
    top: [[0, 0.40, 'bumper'], [0.01, 0.70, 'face'], [0.06, 1.02], [0.09, 1.08, 'glassF'], [0.38, 1.66], [0.50, 1.765, 'roof'], [1.28, 1.765], [1.36, 1.72, 'back'], [1.38, 0.78]],
    bottom: [[0, 0.40], [0.12, 0.30], [0.90, 0.24], [1.38, 0.62]],
    plan: [[0, 0.90], [0.06, 0.98], [0.15, 1], [3.395, 1]], roofW: 0.92,
    belt: [[0.09, 1.08], [1.30, 1.10]], pillars: [],
    head: { y: 0.80, h: 0.16, w: 0.24, shape: 'h' }, tail: { y: 0.62, h: 0.14, w: 0.18, shape: 'h' },
    bed: { u0: 1.42, u1: 3.395, floor: 0.66, gate: 0.29, frameY: 0.30 },
    paints: [[WHITE, 6], [SILVER, 1.5], [BLUE, 0.3], [GREEN, 0.2]],
    accel: 1.2, vf: 0.86, mix: { exp: 0.1, town: 0.6, local: 1.5, rural: 1.6 },
    keepLeft: true,
  },
  {
    id: 'compact', name: 'コンパクトカー', ref: 'トヨタ ヤリス (MXPA10)・ホンダ フィット系',
    L: 3.94, W: 1.695, H: 1.50, wb: 2.55, ovF: 0.79, tread: 1.48, tireR: 0.30, tireW: 0.185,
    top: [[0, 0.40, 'bumper'], [0.03, 0.66], [0.12, 0.76, 'hood'], [1.28, 0.97], [1.30, 0.98, 'glassF'], [2.02, 1.44], [2.18, 1.49, 'roof'], [2.60, 1.50], [3.36, 1.45], [3.42, 1.42, 'glassR'], [3.76, 1.04, 'tail'], [3.90, 0.95], [3.94, 0.62], [3.92, 0.40]],
    bottom: [[0, 0.40], [0.20, 0.24], [0.80, 0.16], [3.30, 0.16], [3.78, 0.26], [3.92, 0.40]],
    plan: [[0, 0.74], [0.10, 0.90], [0.40, 0.99], [1.20, 1], [3.40, 1], [3.94, 0.90]], roofW: 0.82,
    belt: [[1.30, 0.98], [3.42, 1.06]], pillars: [[2.30, 0.10]],
    head: { y: 0.78, h: 0.13, w: 0.42, shape: 'h' }, tail: { y: 0.98, h: 0.15, w: 0.30, shape: 'h' },
    paints: [...COMMON, [BEIGE, 0.4], [YELLOW, 0.15]],
    accel: 1.7, vf: 1.0, mix: { exp: 1.2, town: 2.0, local: 1.6, rural: 1.2 },
  },
  {
    id: 'sedan', name: 'セダン', ref: 'トヨタ カローラ (E210) 系',
    L: 4.495, W: 1.745, H: 1.435, wb: 2.64, ovF: 0.93, tread: 1.53, tireR: 0.316, tireW: 0.205,
    top: [[0, 0.42, 'bumper'], [0.04, 0.66], [0.22, 0.77, 'hood'], [1.50, 0.95], [1.55, 0.96, 'glassF'], [2.30, 1.40], [2.48, 1.43, 'roof'], [2.90, 1.435], [3.25, 1.41], [3.40, 1.37, 'glassR'], [4.02, 1.00, 'deck'], [4.38, 0.97, 'tail'], [4.48, 0.88], [4.495, 0.60], [4.47, 0.42]],
    bottom: [[0, 0.42], [0.22, 0.22], [0.95, 0.14], [3.60, 0.14], [4.25, 0.26], [4.47, 0.42]],
    plan: [[0, 0.74], [0.12, 0.90], [0.50, 0.99], [1.40, 1], [3.80, 1], [4.495, 0.88]], roofW: 0.78,
    belt: [[1.55, 0.96], [3.40, 1.00]], pillars: [[2.55, 0.10]],
    head: { y: 0.71, h: 0.11, w: 0.50, shape: 'h' }, tail: { y: 0.90, h: 0.12, w: 0.46, shape: 'h' },
    paints: COMMON,
    accel: 1.8, vf: 1.02, mix: { exp: 1.6, town: 1.6, local: 0.9, rural: 1.2 },
  },
  {
    id: 'wagon', name: 'ステーションワゴン', ref: 'トヨタ カローラ ツーリング系',
    L: 4.495, W: 1.745, H: 1.46, wb: 2.64, ovF: 0.93, tread: 1.53, tireR: 0.316, tireW: 0.205,
    top: [[0, 0.42, 'bumper'], [0.04, 0.66], [0.22, 0.77, 'hood'], [1.50, 0.95], [1.55, 0.96, 'glassF'], [2.30, 1.41], [2.48, 1.45, 'roof'], [3.00, 1.46], [3.95, 1.43], [4.12, 1.38, 'glassR'], [4.38, 1.03, 'tail'], [4.48, 0.95], [4.495, 0.60], [4.47, 0.42]],
    bottom: [[0, 0.42], [0.22, 0.22], [0.95, 0.14], [3.60, 0.14], [4.25, 0.26], [4.47, 0.42]],
    plan: [[0, 0.74], [0.12, 0.90], [0.50, 0.99], [1.40, 1], [4.00, 1], [4.495, 0.90]], roofW: 0.80,
    belt: [[1.55, 0.96], [4.12, 1.02]], pillars: [[2.55, 0.10], [3.55, 0.12]],
    head: { y: 0.71, h: 0.11, w: 0.50, shape: 'h' }, tail: { y: 0.98, h: 0.12, w: 0.40, shape: 'h' },
    paints: COMMON,
    accel: 1.8, vf: 1.02, mix: { exp: 0.8, town: 0.7, local: 0.5, rural: 0.6 },
  },
  {
    id: 'lux-minivan', name: '高級ミニバン', ref: 'トヨタ アルファード (30系)',
    L: 4.945, W: 1.85, H: 1.935, wb: 3.00, ovF: 0.95, tread: 1.60, tireR: 0.346, tireW: 0.235,
    top: [[0, 0.50, 'bumper'], [0.02, 0.92], [0.06, 1.02], [0.20, 1.08, 'hood'], [0.82, 1.18], [0.86, 1.19, 'glassF'], [1.55, 1.86], [1.80, 1.93, 'roof'], [3.20, 1.935], [4.66, 1.92], [4.78, 1.86, 'glassR'], [4.90, 1.28, 'tail'], [4.945, 1.02], [4.94, 0.55], [4.90, 0.48]],
    bottom: [[0, 0.50], [0.25, 0.24], [1.00, 0.17], [4.00, 0.17], [4.70, 0.30], [4.90, 0.48]],
    plan: [[0, 0.86], [0.08, 0.96], [0.30, 1], [4.70, 1], [4.945, 0.94]], roofW: 0.88,
    belt: [[0.86, 1.19], [4.78, 1.24]], pillars: [[1.98, 0.12], [3.25, 0.12]],
    head: { y: 0.98, h: 0.15, w: 0.44, shape: 'h' }, tail: { y: 1.30, h: 0.52, w: 0.16, shape: 'v' },
    paints: [[PEARL, 4], [BLACK, 4], [SILVER, 0.4], [NAVY, 0.3]],
    accel: 1.6, vf: 1.04, mix: { exp: 1.3, town: 1.0, local: 0.4, rural: 0.6 },
  },
  {
    id: 'minivan', name: 'ミニバン', ref: 'トヨタ ヴォクシー (90系)・日産 セレナ系',
    L: 4.695, W: 1.73, H: 1.895, wb: 2.85, ovF: 0.88, tread: 1.50, tireR: 0.326, tireW: 0.205,
    top: [[0, 0.48, 'bumper'], [0.02, 0.86], [0.06, 0.96], [0.20, 1.02, 'hood'], [0.82, 1.12], [0.86, 1.13, 'glassF'], [1.60, 1.83], [1.85, 1.89, 'roof'], [3.20, 1.895], [4.44, 1.88], [4.58, 1.81, 'glassR'], [4.67, 1.22, 'tail'], [4.695, 0.98], [4.69, 0.52], [4.66, 0.46]],
    bottom: [[0, 0.48], [0.24, 0.24], [0.95, 0.15], [3.80, 0.15], [4.50, 0.30], [4.66, 0.46]],
    plan: [[0, 0.84], [0.08, 0.95], [0.30, 1], [4.45, 1], [4.695, 0.93]], roofW: 0.88,
    belt: [[0.86, 1.13], [4.58, 1.18]], pillars: [[1.92, 0.11], [3.15, 0.11]],
    head: { y: 0.92, h: 0.14, w: 0.42, shape: 'h' }, tail: { y: 1.22, h: 0.46, w: 0.14, shape: 'v' },
    paints: [[PEARL, 3.5], [BLACK, 2.5], [SILVER, 1], [GRAY, 0.6], [NAVY, 0.4], [RED, 0.2]],
    accel: 1.6, vf: 1.0, mix: { exp: 1.3, town: 1.8, local: 1.0, rural: 1.0 },
  },
  {
    id: 'suv', name: 'ミドルSUV', ref: 'トヨタ RAV4 (XA50)・ハリアー系',
    L: 4.60, W: 1.855, H: 1.685, wb: 2.69, ovF: 0.94, tread: 1.61, tireR: 0.364, tireW: 0.225,
    top: [[0, 0.55, 'bumper'], [0.03, 0.86], [0.10, 0.94], [0.25, 0.98, 'hood'], [1.45, 1.12], [1.50, 1.13, 'glassF'], [2.22, 1.62], [2.40, 1.68, 'roof'], [3.20, 1.685], [3.95, 1.66], [4.20, 1.60, 'glassR'], [4.48, 1.20, 'tail'], [4.57, 1.08], [4.60, 0.70], [4.57, 0.55]],
    bottom: [[0, 0.55], [0.22, 0.32], [0.95, 0.20], [3.60, 0.20], [4.30, 0.36], [4.57, 0.55]],
    plan: [[0, 0.80], [0.10, 0.93], [0.45, 1], [3.90, 1], [4.60, 0.90]], roofW: 0.82,
    belt: [[1.50, 1.13], [4.20, 1.20]], pillars: [[2.62, 0.11], [3.70, 0.16]],
    head: { y: 0.92, h: 0.10, w: 0.46, shape: 'h' }, tail: { y: 1.06, h: 0.12, w: 0.40, shape: 'h' },
    roofItem: 'rails',
    paints: [[PEARL, 3], [BLACK, 2], [SILVER, 1], [GRAY, 1.2], [GREEN, 0.6], [BEIGE, 0.5], [BLUE, 0.4], [RED, 0.3]],
    accel: 1.7, vf: 1.03, mix: { exp: 1.6, town: 1.3, local: 0.7, rural: 1.4 },
  },
  {
    id: 'big-suv', name: '大型SUV', ref: 'トヨタ ランドクルーザー (300系)',
    L: 4.985, W: 1.98, H: 1.925, wb: 2.85, ovF: 0.95, tread: 1.67, tireR: 0.40, tireW: 0.265,
    top: [[0, 0.62, 'bumper'], [0.02, 1.02], [0.08, 1.10], [0.28, 1.15, 'hood'], [1.65, 1.27], [1.70, 1.28, 'glassF'], [2.32, 1.84], [2.50, 1.92, 'roof'], [3.40, 1.925], [4.62, 1.91], [4.80, 1.84, 'glassR'], [4.94, 1.32, 'tail'], [4.98, 1.15], [4.985, 0.75], [4.96, 0.62]],
    bottom: [[0, 0.62], [0.25, 0.36], [1.00, 0.23], [3.80, 0.23], [4.60, 0.40], [4.96, 0.62]],
    plan: [[0, 0.86], [0.10, 0.96], [0.40, 1], [4.70, 1], [4.985, 0.95]], roofW: 0.86,
    belt: [[1.70, 1.28], [4.80, 1.32]], pillars: [[2.78, 0.12], [3.95, 0.14]],
    head: { y: 1.04, h: 0.13, w: 0.42, shape: 'h' }, tail: { y: 1.16, h: 0.40, w: 0.14, shape: 'v' },
    roofItem: 'rails',
    paints: [[PEARL, 3], [BLACK, 2.5], [SILVER, 0.6], [GRAY, 0.6], [BEIGE, 0.6], [GREEN, 0.3]],
    accel: 1.5, vf: 1.02, mix: { exp: 0.9, town: 0.6, local: 0.3, rural: 0.9 },
    
  },
  {
    id: 'lux-sedan', name: '高級セダン', ref: 'トヨタ クラウン (S220) 系',
    L: 4.91, W: 1.80, H: 1.455, wb: 2.92, ovF: 0.92, tread: 1.54, tireR: 0.33, tireW: 0.225,
    top: [[0, 0.46, 'bumper'], [0.04, 0.70], [0.28, 0.80, 'hood'], [1.70, 0.97], [1.75, 0.98, 'glassF'], [2.50, 1.41], [2.70, 1.45, 'roof'], [3.20, 1.455], [3.60, 1.43], [3.80, 1.37, 'glassR'], [4.42, 1.02, 'deck'], [4.80, 0.99, 'tail'], [4.895, 0.90], [4.91, 0.60], [4.88, 0.44]],
    bottom: [[0, 0.46], [0.24, 0.22], [1.00, 0.14], [3.90, 0.14], [4.65, 0.28], [4.88, 0.44]],
    plan: [[0, 0.76], [0.14, 0.91], [0.55, 0.99], [1.50, 1], [4.20, 1], [4.91, 0.88]], roofW: 0.78,
    belt: [[1.75, 0.98], [3.80, 1.02]], pillars: [[2.85, 0.11]],
    head: { y: 0.73, h: 0.11, w: 0.50, shape: 'h' }, tail: { y: 0.91, h: 0.09, w: 1.0, shape: 'bar' },
    paints: [[BLACK, 4], [PEARL, 4], [SILVER, 0.8], [NAVY, 0.6], [GRAY, 0.4]],
    accel: 1.9, vf: 1.06, mix: { exp: 1.2, town: 0.8, local: 0.3, rural: 0.6 },
  },
  {
    id: 'truck-2t', name: '2トントラック', ref: 'いすゞ エルフ・三菱ふそう キャンター (標準キャブ) 系',
    L: 4.69, W: 1.695, H: 1.99, wb: 2.50, ovF: 1.10, tread: 1.40, tireR: 0.347, tireW: 0.205, dualRear: true,
    top: [[0, 0.45, 'bumper'], [0.02, 0.84, 'face'], [0.05, 1.12], [0.07, 1.16, 'glassF'], [0.24, 1.86], [0.40, 1.99, 'roof'], [1.50, 1.99], [1.60, 1.95, 'back'], [1.62, 0.96]],
    bottom: [[0, 0.45], [0.10, 0.36], [1.62, 0.62]],
    plan: [[0, 0.92], [0.05, 0.99], [0.15, 1], [4.69, 1]], roofW: 0.96,
    belt: [[0.07, 1.16], [1.52, 1.18]], pillars: [],
    head: { y: 0.64, h: 0.17, w: 0.30, shape: 'h' }, tail: { y: 0.78, h: 0.14, w: 0.30, shape: 'h' },
    bed: { u0: 1.72, u1: 4.69, floor: 1.00, gate: 0.40, frameY: 0.50 },
    paints: [[WHITE, 6], [SILVER, 0.8], [BLUE, 0.4], [GREEN, 0.3]],
    accel: 1.0, vf: 0.88, mix: { exp: 1.3, town: 0.8, local: 0.3, rural: 0.6 },
    heavy: true, keepLeft: true,
  },
  {
    id: 'truck-2t-box', name: '2トントラック (箱車)', ref: 'いすゞ エルフ・三菱ふそう キャンター アルミバン系',
    L: 4.69, W: 1.695, H: 3.00, wb: 2.50, ovF: 1.10, tread: 1.40, tireR: 0.347, tireW: 0.205, dualRear: true,
    top: [[0, 0.45, 'bumper'], [0.02, 0.84, 'face'], [0.05, 1.12], [0.07, 1.16, 'glassF'], [0.24, 1.86], [0.40, 1.99, 'roof'], [1.50, 1.99], [1.60, 1.95, 'back'], [1.62, 0.96]],
    bottom: [[0, 0.45], [0.10, 0.36], [1.62, 0.62]],
    plan: [[0, 0.92], [0.05, 0.99], [0.15, 1], [4.69, 1]], roofW: 0.96,
    belt: [[0.07, 1.16], [1.52, 1.18]], pillars: [],
    head: { y: 0.64, h: 0.17, w: 0.30, shape: 'h' }, tail: { y: 0.78, h: 0.14, w: 0.30, shape: 'h' },
    bed: { u0: 1.68, u1: 4.69, floor: 1.00, gate: 0, box: 3.00, frameY: 0.50 },
    paints: [[WHITE, 6], [SILVER, 0.6], [BLUE, 0.3]],
    accel: 0.9, vf: 0.86, mix: { exp: 1.6, town: 0.9, local: 0.3, rural: 0.6 },
    heavy: true, keepLeft: true,
  },
  {
    id: 'van', name: 'ワンボックスバン', ref: 'トヨタ ハイエース (200系 標準ボディ)',
    L: 4.695, W: 1.695, H: 1.98, wb: 2.57, ovF: 0.97, tread: 1.46, tireR: 0.346, tireW: 0.195,
    top: [[0, 0.50, 'bumper'], [0.02, 0.88], [0.06, 0.97], [0.16, 1.02, 'hood'], [0.52, 1.11], [0.55, 1.12, 'glassF'], [1.05, 1.84], [1.25, 1.98, 'roof'], [3.00, 1.98], [4.60, 1.98], [4.66, 1.93, 'glassR'], [4.69, 1.24, 'tail'], [4.695, 0.95], [4.69, 0.52], [4.66, 0.46]],
    bottom: [[0, 0.50], [0.20, 0.26], [0.90, 0.19], [3.80, 0.19], [4.50, 0.32], [4.66, 0.46]],
    plan: [[0, 0.88], [0.06, 0.97], [0.20, 1], [4.60, 1], [4.695, 0.96]], roofW: 0.94,
    belt: [[0.55, 1.12], [4.66, 1.16]], pillars: [[1.72, 0.12], [2.85, 0.14]],
    head: { y: 0.96, h: 0.17, w: 0.30, shape: 'h' }, tail: { y: 1.05, h: 0.52, w: 0.12, shape: 'v' },
    paints: [[WHITE, 6], [SILVER, 1.5], [BLACK, 0.8], [PEARL, 0.8]],
    accel: 1.3, vf: 0.97, mix: { exp: 1.0, town: 1.2, local: 0.8, rural: 0.8 },
    keepLeft: true,
  },
  {
    id: 'taxi', name: 'タクシー', ref: 'トヨタ JPN TAXI',
    L: 4.40, W: 1.695, H: 1.75, wb: 2.75, ovF: 0.80, tread: 1.47, tireR: 0.31, tireW: 0.185,
    top: [[0, 0.48, 'bumper'], [0.03, 0.80], [0.10, 0.88], [0.25, 0.92, 'hood'], [1.00, 1.04], [1.05, 1.05, 'glassF'], [1.75, 1.68], [1.98, 1.75, 'roof'], [3.20, 1.75], [4.05, 1.73], [4.22, 1.64, 'glassR'], [4.36, 1.16, 'tail'], [4.40, 0.98], [4.39, 0.52], [4.36, 0.46]],
    bottom: [[0, 0.48], [0.22, 0.24], [0.85, 0.15], [3.55, 0.15], [4.20, 0.30], [4.36, 0.46]],
    plan: [[0, 0.82], [0.10, 0.94], [0.35, 1], [4.15, 1], [4.40, 0.92]], roofW: 0.88,
    belt: [[1.05, 1.05], [4.22, 1.10]], pillars: [[2.42, 0.11], [3.50, 0.12]],
    head: { y: 0.90, h: 0.18, w: 0.26, shape: 'round' }, tail: { y: 1.12, h: 0.44, w: 0.12, shape: 'v' },
    roofItem: 'andon',
    paints: [[0x1d2436, 5], [BLACK, 2], [YELLOW, 1.2], [0x2f6b4f, 0.8]],
    accel: 1.6, vf: 0.98, mix: { exp: 0.2, town: 1.4, local: 0.4, rural: 0.2 },
    keepLeft: true,
  },
];

// 田園の車: トラクター (田舎道・農道だけ)。後輪が大きく、キャビンは後輪のあいだの上
CAR_SPECS.push({
  id: 'tractor', name: 'トラクター', ref: 'クボタ・ヤンマー 30〜40 馬力 キャビン付き 系',
  L: 3.20, W: 1.80, H: 2.45, wb: 1.80, ovF: 0.62, tread: 1.42, tireR: 0.66, tireW: 0.36, tireRF: 0.42, tireWF: 0.22,
  top: [[0, 0.55, 'bumper'], [0.02, 0.80, 'face'], [0.05, 1.22, 'hood'], [1.25, 1.38], [1.30, 1.40, 'glassF'], [1.40, 2.30], [1.48, 2.45, 'roof'], [2.70, 2.45], [2.78, 2.38, 'glassR'], [2.84, 1.42, 'back'], [3.16, 1.40], [3.20, 1.00]],
  bottom: [[0, 0.55], [0.20, 0.42], [1.20, 0.42], [1.60, 0.80], [3.20, 0.80]],
  plan: [[0, 0.38], [1.20, 0.40], [1.32, 0.56], [3.20, 0.56]], roofW: 1.0,
  belt: [[1.30, 1.40], [2.84, 1.40]], pillars: [[2.10, 0.06]],
  head: { y: 1.05, h: 0.12, w: 0.10, shape: 'round' }, tail: { y: 1.30, h: 0.12, w: 0.10, shape: 'h' },
  paints: [[0xd8641e, 3], [0xc8322a, 1.5], [0x2f7a3c, 1.2], [0x2f63b0, 0.8], [0xe6e2d6, 0.5]],
  accel: 0.7, vf: 0.72, mix: { exp: 0, town: 0, local: 0, rural: 0, farm: 0.7 },
  heavy: true, keepLeft: true, tractor: true,
});

// 大型車 (路線バス・トレーラー): 交通の決まりが ほかの車種と違う (traffic.ts)
CAR_SPECS.push(
  {
    id: 'bus', name: '路線バス', ref: 'いすゞ エルガ・日野 ブルーリボン (ノンステップ 都市型) 系',
    L: 10.43, W: 2.485, H: 3.045, wb: 5.30, ovF: 2.38, tread: 2.08, tireR: 0.478, tireW: 0.275, dualRear: true,
    top: [[0, 0.42, 'bumper'], [0.02, 0.90, 'face'], [0.05, 1.02, 'glassF'], [0.13, 2.60], [0.20, 2.86], [0.36, 3.00, 'roof'], [1.20, 3.045], [9.90, 3.045], [10.20, 2.98, 'glassR'], [10.38, 2.25, 'tail'], [10.43, 1.60], [10.42, 0.55]],
    bottom: [[0, 0.42], [0.25, 0.30], [1.50, 0.25], [8.60, 0.25], [10.20, 0.42], [10.42, 0.55]],
    plan: [[0, 0.95], [0.12, 1], [10.35, 1], [10.43, 0.97]], roofW: 0.97,
    belt: [[0.05, 1.02], [0.45, 1.10], [1.55, 1.38], [10.20, 1.38]],
    pillars: [[1.55, 0.12], [2.75, 0.10], [3.85, 0.10], [4.85, 0.12], [6.05, 0.12], [7.20, 0.10], [8.35, 0.10], [9.50, 0.10]],
    winTop: 2.55,
    head: { y: 0.78, h: 0.20, w: 0.32, shape: 'h' }, tail: { y: 1.05, h: 0.55, w: 0.20, shape: 'v' },
    roofItem: 'ac', bus: true,
    paints: [[WHITE, 3], [0xe8e0c8, 1.5], [0x2f6b4f, 1], [BLUE, 1], [0xd9a020, 0.4]],
    accel: 1.0, vf: 0.84, mix: { exp: 0, town: 1.0, local: 0, rural: 0 },
    heavy: true, keepLeft: true,
  },
  {
    id: 'trailer', name: '大型トレーラー', ref: 'いすゞ ギガ・日野 プロフィア トラクタ + 3軸 バン型セミトレーラー',
    L: 5.95, W: 2.49, H: 3.05, wb: 3.55, ovF: 1.42, tread: 2.08, tireR: 0.52, tireW: 0.295, dualRear: true,
    top: [[0, 0.55, 'bumper'], [0.02, 1.15, 'face'], [0.05, 1.55], [0.07, 1.62, 'glassF'], [0.22, 2.60], [0.42, 2.95, 'roof'], [1.90, 3.05], [2.20, 3.00, 'back'], [2.24, 1.25]],
    bottom: [[0, 0.55], [0.15, 0.45], [2.24, 0.95]],
    plan: [[0, 0.94], [0.05, 0.99], [0.15, 1], [5.95, 1]], roofW: 0.95,
    belt: [[0.07, 1.62], [2.10, 1.70]], pillars: [],
    head: { y: 0.72, h: 0.18, w: 0.34, shape: 'h' }, tail: { y: 0.92, h: 0.14, w: 0.30, shape: 'h' },
    bed: { u0: 2.30, u1: 5.95, floor: 1.20, gate: 0, frameY: 0.60 },
    trailer: { len: 13.0, floor: 1.30, top: 3.80, kingU: 4.75, kingT: 1.30, axles: [9.0, 10.3, 11.6], tireR: 0.41, tireW: 0.245, paints: [[0xdfe1e2, 3], [WHITE, 2], [0xb6babf, 1.2], [0x2f5f9e, 0.9], [0x3a7a4c, 0.7], [0xb8392b, 0.6], [0xe3b52e, 0.5], [0x4a4f57, 0.5]] },
    paints: [[WHITE, 3], [BLUE, 1], [RED, 0.8], [0x1f3d2a, 0.6], [SILVER, 0.6], [YELLOW, 0.3]],
    accel: 0.75, vf: 0.86, mix: { exp: 0.8, town: 0.25, local: 0, rural: 0 },
    heavy: true, keepLeft: true,
  },
);

/** 連結した全体の全長・全高 (トレーラーなら トラクタ + トレーラー) */
export function comboSize(c: CarSpec): { L: number; H: number } {
  if (!c.trailer) return { L: c.L, H: c.H };
  const t = c.trailer;
  return { L: t.kingU - t.kingT + t.len, H: Math.max(c.H, t.top) };
}

export const CAR_BY_ID = new Map(CAR_SPECS.map((c) => [c.id, c]));

/** 車種表の食い違いを探す (検査用)。問題の一覧を返す */
export function validateCarSpecs(specs = CAR_SPECS): string[] {
  const bad: string[] = [];
  for (const c of specs) {
    const e = (m: string) => bad.push(`${c.id}: ${m}`);
    const ovR = c.L - c.ovF - c.wb;
    if (ovR < 0.3 || ovR > Math.max(1.6, 0.3 * c.L)) e(`後ろのオーバーハング ${ovR.toFixed(2)}m`);
    const ys = c.top.map((p) => p[1]), us = c.top.map((p) => p[0]);
    const H = Math.max(...ys, c.bed?.box ?? 0), Lt = Math.max(...us, c.bed?.u1 ?? 0);
    if (Math.abs(H - c.H) > 0.012) e(`全高 ${c.H} と輪郭の最高点 ${H.toFixed(3)} が違う`);
    if (Math.abs(Lt - c.L) > 0.012) e(`全長 ${c.L} と輪郭の後端 ${Lt.toFixed(3)} が違う`);
    for (let i = 1; i < c.top.length; i++) if (us[i] < us[i - 1] - 0.051) e(`輪郭が前へ戻る (${i})`);
    // 部分の順番
    const order: Seg[] = ['bumper', 'face', 'hood', 'glassF', 'roof', 'glassR', 'deck', 'tail', 'back'];
    const segs = c.top.filter((p) => p.length === 3).map((p) => p[2] as Seg);
    for (let i = 1; i < segs.length; i++) if (order.indexOf(segs[i]) <= order.indexOf(segs[i - 1])) e(`部分の順番 ${segs.join('→')}`);
    for (const need of ['bumper', 'glassF', 'roof'] as Seg[]) if (!segs.includes(need)) e(`${need} がない`);
    if (!c.bed && !segs.includes('glassR')) e('リアガラスがない');
    // タイヤ: 車輪の上に車体の下面があり、地面との間 (最低地上高) が 12〜26 cm
    for (const [ua, r] of [[c.ovF, c.tireRF ?? c.tireR], [c.ovF + c.wb, c.tireR]]) {
      if (ua - r < 0.05 || ua + r > c.L - 0.05) e(`タイヤが車体の外 (u ${ua.toFixed(2)})`);
    }
    if (c.tractor) { /* トラクター: 地上高は高い (検査しない) */ } else {
    const minClear = c.bed ? c.bed.frameY : profileY(c.bottom, c.ovF + c.wb / 2) ?? 0;
    if (c.bed ? minClear < 0.15 || minClear > c.bed.floor - 0.15 : minClear < 0.12 || minClear > 0.26) e(`最低地上高 ${minClear.toFixed(2)}m`);
    }
    // 幅: 全幅とトレッド・タイヤ幅
    if (c.tread + c.tireW > c.W + 0.01) e(`タイヤが車幅からはみ出す (${(c.tread + c.tireW).toFixed(2)} > ${c.W})`);
    if (c.tread < c.W - 0.42) e(`トレッドが狭すぎる`);
    // 窓の下端が輪郭より下で、ルーフより下
    for (const [u, y] of c.belt) if (y > c.H - 0.25) e(`窓の下端が高すぎる (u ${u})`);
    // 車体の高さ: 下の輪郭が上の輪郭より下
    for (const [u, yb] of c.bottom.slice(1, -1)) {
      const yt = profileY(c.top, u);
      if (yt !== null && yt < yb + 0.08) e(`上下の輪郭が近い (u ${u.toFixed(2)})`);
    }
    if (c.bed && (c.bed.u1 > c.L + 0.01 || c.bed.u0 < (c.top[c.top.length - 1][0]))) e('荷台の位置');
    if (c.winTop !== undefined && (c.winTop < Math.max(...c.belt.map((b) => b[1])) + 0.4 || c.winTop > c.H - 0.3)) e('窓の上端');
    if (c.trailer) {
      const t = c.trailer;
      if (t.kingU < c.ovF + c.wb - 0.6 || t.kingU > c.ovF + c.wb + 0.1) e('キングピンが後輪の上にない');
      if (t.kingU - t.kingT < (c.top[c.top.length - 1][0]) + 0.6) e('トレーラーとキャブの間が狭い');
      if (t.floor < (c.bed?.floor ?? 0) + 0.05) e('トレーラーの床がトラクタの台より低い');
      if (t.axles[t.axles.length - 1] + t.tireR > t.len - 0.3) e('トレーラーの車軸が後ろすぎる');
      // 曲がる時: トレーラーの前の角 (キングピンを中心に回る) がキャブの後ろに当たらない
      if (Math.hypot(t.kingT, c.W / 2) > t.kingU - c.top[c.top.length - 1][0] - 0.1) e('曲がる時にキャブとトレーラーが当たる');
    }
    const pw = c.paints.reduce((p, q) => p + q[1], 0);
    if (!(pw > 0)) e('色がない');
  }
  return bad;
}

/** 輪郭の u での高さ (線形補間)。範囲外は null */
export function profileY(pts: Pt[], u: number): number | null {
  for (let i = 1; i < pts.length; i++) {
    const [u0, y0] = pts[i - 1], [u1, y1] = pts[i];
    if (u >= Math.min(u0, u1) && u <= Math.max(u0, u1) && Math.abs(u1 - u0) > 1e-6) return y0 + ((y1 - y0) * (u - u0)) / (u1 - u0);
  }
  return null;
}

/**
 * 寸法のルール (1 ユニット = 1 m)。道路・建物・街の部品はすべてここの数字から作る。
 * 目安は日本の道路構造令と建築の標準寸法。値を変えたら npm run check:stage で検査する。
 */

export const SCALE = {
  /** ゲーム内の車 (R33 GT-R 相当)。すべての基準 */
  car: { length: 4.6, width: 1.78, height: 1.36 },
  /** 縁石の高さ */
  curb: 0.15,
  /** 区画線 */
  line: { width: 0.15, edgeWidth: 0.15, dash: 5, gap: 5, expDash: 8, expGap: 12 },
  /** ガードレール (Gr-C 種): 舗装端からの離れ・高さ・支柱間隔 */
  guardrail: { offset: 0.4, height: 0.7, beam: 0.35, postSpacing: 4 },
  /** 中央分離帯のコンクリート壁 */
  barrier: { width: 0.6, height: 0.8 },
  /** 路肩の砂利・草の帯 (舗装の外側) */
  verge: 1.0,
  /** 階高 */
  floor: { house: 3.0, shop: 3.6 },
  pole: { height: 12, spacing: 35 },
  lamp: { height: 8, spacing: 30 },
  signal: { height: 5.5 },
  crosswalk: { width: 4, stripe: 0.45 },
  delineator: { height: 1.0, spacing: 20 },
  /** 停止線 (横断歩道の 1 m 手前、幅 0.45 m) */
  stopLine: { width: 0.45, gap: 1.0 },
  /** 建物: 道路 (歩道の外側) からの後退距離 [m]、窓の割り付け */
  building: { setbackCbd: 1.0, setbackRes: 2.0, bay: 3.0, gap: 1.5 },
  /** 鉄道 (狭軌 1067 mm、複線の線路中心間隔 3.8 m) */
  rail: { gauge: 1.067, trackSpacing: 3.8, railHeight: 0.16, sleeperSpacing: 1.2 },
  /** 橋: 床版の厚さ・高欄の高さ */
  bridge: { deck: 1.0, parapet: 1.0 },
} as const;

export type RoadType = 'ramp' | 'expressway' | 'boulevard' | 'avenue' | 'arterial' | 'collector' | 'frontage' | 'local' | 'coast' | 'touge' | 'touge-wide' | 'link' | 'railway' | 'rural' | 'farm';

/** 道路の断面と設計の限度 */
export interface Section {
  name: string;
  lanesPerSide: number;
  laneWidth: number;
  /** 中央分離帯の幅 (0 = なし) */
  median: number;
  /** 追い越し車線側の路肩 (分離帯がある道路のみ) */
  innerShoulder: number;
  /** 左側の路肩・停車帯 */
  outerShoulder: number;
  /** 歩道の幅 (舗装の外側、縁石 15 cm の高さ。0 = なし) */
  sidewalk: number;
  /** 中央線: none=なし, white=白破線, yellow=黄色実線 (はみ出し禁止) */
  centerLine: 'none' | 'white' | 'yellow';
  /** 車線境界線 (片側2車線以上) の破線 */
  laneLine: 'none' | 'general' | 'expressway';
  edgeLine: boolean;
  /** ガードレール: both=常に両側, dropoff=路肩の外が落ちている所だけ, none */
  rails: 'both' | 'dropoff' | 'none';
  /** 設計速度 [km/h] (バンク量と検査に使う) */
  designSpeed: number;
  /** 検査の限度: 最小半径 [m] / 最大勾配 [%] */
  minRadius: number;
  maxGrade: number;
  /** 最大の片勾配 (バンク) */
  maxBank: number;
  /** 交差点で優先される順位 (大きいほど優先。高さと描画もこちらに合わせる) */
  rank: number;
  /** 一方通行 (ランプ)。中心線が車線の中心で、車線は laneWidth × 2 (左右に半分ずつ) */
  oneWay?: boolean;
}

export const SECTIONS: Record<RoadType, Section> = {
  expressway: { name: '高速道路', lanesPerSide: 3, laneWidth: 3.5, median: 4.0, innerShoulder: 0.75, outerShoulder: 2.5, sidewalk: 0, centerLine: 'none', laneLine: 'expressway', edgeLine: true, rails: 'both', designSpeed: 100, minRadius: 460, maxGrade: 5, maxBank: 0.04, rank: 9 },
  // 大幹線 (瑞都): 片側4車線、植栽の中央分離帯 6 m、歩道 6 m。歩道を含めて 47 m
  boulevard: { name: '大幹線', lanesPerSide: 4, laneWidth: 3.25, median: 6.0, innerShoulder: 0, outerShoulder: 1.5, sidewalk: 6.0, centerLine: 'none', laneLine: 'general', edgeLine: true, rails: 'none', designSpeed: 60, minRadius: 150, maxGrade: 6, maxBank: 0.02, rank: 8 },
  avenue: { name: '大通り', lanesPerSide: 2, laneWidth: 3.25, median: 3.0, innerShoulder: 0, outerShoulder: 4.0, sidewalk: 4.0, centerLine: 'none', laneLine: 'general', edgeLine: true, rails: 'none', designSpeed: 60, minRadius: 150, maxGrade: 7, maxBank: 0.02, rank: 8 },   // 勾配: 跨線橋の取り付けは 道路構造令の特例値 (60 km/h で 7%) まで
  coast: { name: '海岸線ロード', lanesPerSide: 1, laneWidth: 3.0, median: 0, innerShoulder: 0, outerShoulder: 0.75, sidewalk: 0, centerLine: 'white', laneLine: 'none', edgeLine: true, rails: 'dropoff', designSpeed: 60, minRadius: 100, maxGrade: 8, maxBank: 0.05, rank: 7 },
  touge: { name: '峠 (テクニカル)', lanesPerSide: 1, laneWidth: 2.75, median: 0, innerShoulder: 0, outerShoulder: 0.5, sidewalk: 0, centerLine: 'yellow', laneLine: 'none', edgeLine: true, rails: 'both', designSpeed: 50, minRadius: 20, maxGrade: 10, maxBank: 0.06, rank: 6 },
  'touge-wide': { name: '峠 (ハイスピード)', lanesPerSide: 1, laneWidth: 3.25, median: 0, innerShoulder: 0, outerShoulder: 0.5, sidewalk: 0, centerLine: 'yellow', laneLine: 'none', edgeLine: true, rails: 'both', designSpeed: 80, minRadius: 45, maxGrade: 10, maxBank: 0.06, rank: 6 },
  /** IC のランプ: 1 車線 3.5 m (中心線の左右に 1.75 m) + 両側の路肩 1.25 m。一方通行 */
  ramp: { name: 'ランプ', lanesPerSide: 1, laneWidth: 1.75, median: 0, innerShoulder: 0, outerShoulder: 1.25, sidewalk: 0, centerLine: 'none', laneLine: 'none', edgeLine: true, rails: 'both', designSpeed: 50, minRadius: 45, maxGrade: 7, maxBank: 0.06, rank: 5, oneWay: true },
  link: { name: '連絡道', lanesPerSide: 1, laneWidth: 3.25, median: 0, innerShoulder: 0, outerShoulder: 1.25, sidewalk: 0, centerLine: 'white', laneLine: 'none', edgeLine: true, rails: 'dropoff', designSpeed: 60, minRadius: 60, maxGrade: 8, maxBank: 0.05, rank: 5 },
  arterial: { name: '幹線街路', lanesPerSide: 2, laneWidth: 3.25, median: 0, innerShoulder: 0, outerShoulder: 3.5, sidewalk: 3.5, centerLine: 'yellow', laneLine: 'general', edgeLine: true, rails: 'none', designSpeed: 50, minRadius: 0, maxGrade: 8, maxBank: 0, rank: 4 },
  collector: { name: '補助幹線', lanesPerSide: 1, laneWidth: 3.25, median: 0, innerShoulder: 0, outerShoulder: 2.75, sidewalk: 2.5, centerLine: 'white', laneLine: 'none', edgeLine: true, rails: 'none', designSpeed: 40, minRadius: 0, maxGrade: 10, maxBank: 0, rank: 3 },
  /** 側道 (立体交差の両側の 地上の道路): 片側 1 車線 3.0 m + 路肩 0.5 m、歩道 2.5 m。全幅 12 m。沿道の建物は ここに面する */
  frontage: { name: '側道', lanesPerSide: 1, laneWidth: 3.0, median: 0, innerShoulder: 0, outerShoulder: 0.5, sidewalk: 2.5, centerLine: 'white', laneLine: 'none', edgeLine: true, rails: 'none', designSpeed: 40, minRadius: 0, maxGrade: 10, maxBank: 0, rank: 3 },
  local: { name: '街の道路', lanesPerSide: 1, laneWidth: 3.0, median: 0, innerShoulder: 0, outerShoulder: 0.5, sidewalk: 0, centerLine: 'none', laneLine: 'none', edgeLine: true, rails: 'none', designSpeed: 30, minRadius: 0, maxGrade: 10, maxBank: 0, rank: 2 },
  /** 田舎道 (F2): 6 m (車線 2.75 m × 2 + 路肩 0.25 m)、白の破線の中央線、歩道なし */
  rural: { name: '田舎道', lanesPerSide: 1, laneWidth: 2.75, median: 0, innerShoulder: 0, outerShoulder: 0.25, sidewalk: 0, centerLine: 'white', laneLine: 'none', edgeLine: true, rails: 'dropoff', designSpeed: 40, minRadius: 30, maxGrade: 8, maxBank: 0.03, rank: 3 },
  /** 農道 (F2): 4.4 m (2.2 m × 2)、線なし。軽トラ・トラクターが ゆっくり */
  farm: { name: '農道', lanesPerSide: 1, laneWidth: 2.2, median: 0, innerShoulder: 0, outerShoulder: 0, sidewalk: 0, centerLine: 'none', laneLine: 'none', edgeLine: false, rails: 'none', designSpeed: 30, minRadius: 12, maxGrade: 10, maxBank: 0, rank: 1 },
  /** 鉄道 (複線)。道路網に入れて地形の造成・踏切の高さ合わせに使う (街路が線路の高さに合わせる)。車も上を走れる (路面は砂利) */
  railway: { name: '鉄道', lanesPerSide: 1, laneWidth: 3.8, median: 0, innerShoulder: 0, outerShoulder: 0.5, sidewalk: 0, centerLine: 'none', laneLine: 'none', edgeLine: false, rails: 'none', designSpeed: 80, minRadius: 300, maxGrade: 2.5, maxBank: 0, rank: 5 },
};

/** 舗装の全幅 */
export function sectionWidth(s: Section) {
  return 2 * (s.lanesPerSide * s.laneWidth + s.innerShoulder + s.outerShoulder) + s.median;
}

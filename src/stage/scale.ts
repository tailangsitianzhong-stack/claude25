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
} as const;

export type RoadType = 'expressway' | 'avenue' | 'arterial' | 'collector' | 'local' | 'coast' | 'touge' | 'touge-wide' | 'link';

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
}

export const SECTIONS: Record<RoadType, Section> = {
  expressway: { name: '高速道路', lanesPerSide: 3, laneWidth: 3.5, median: 4.0, innerShoulder: 0.75, outerShoulder: 2.5, centerLine: 'none', laneLine: 'expressway', edgeLine: true, rails: 'both', designSpeed: 100, minRadius: 460, maxGrade: 5, maxBank: 0.04, rank: 9 },
  avenue: { name: '大通り', lanesPerSide: 2, laneWidth: 3.25, median: 3.0, innerShoulder: 0, outerShoulder: 4.0, centerLine: 'none', laneLine: 'general', edgeLine: true, rails: 'none', designSpeed: 60, minRadius: 150, maxGrade: 5, maxBank: 0.02, rank: 8 },
  coast: { name: '海岸線ロード', lanesPerSide: 1, laneWidth: 3.0, median: 0, innerShoulder: 0, outerShoulder: 0.75, centerLine: 'white', laneLine: 'none', edgeLine: true, rails: 'dropoff', designSpeed: 60, minRadius: 100, maxGrade: 8, maxBank: 0.05, rank: 7 },
  touge: { name: '峠 (テクニカル)', lanesPerSide: 1, laneWidth: 2.75, median: 0, innerShoulder: 0, outerShoulder: 0.5, centerLine: 'yellow', laneLine: 'none', edgeLine: true, rails: 'both', designSpeed: 50, minRadius: 20, maxGrade: 10, maxBank: 0.06, rank: 6 },
  'touge-wide': { name: '峠 (ハイスピード)', lanesPerSide: 1, laneWidth: 3.25, median: 0, innerShoulder: 0, outerShoulder: 0.5, centerLine: 'yellow', laneLine: 'none', edgeLine: true, rails: 'both', designSpeed: 80, minRadius: 45, maxGrade: 10, maxBank: 0.06, rank: 6 },
  link: { name: '連絡道', lanesPerSide: 1, laneWidth: 3.25, median: 0, innerShoulder: 0, outerShoulder: 1.25, centerLine: 'white', laneLine: 'none', edgeLine: true, rails: 'dropoff', designSpeed: 60, minRadius: 60, maxGrade: 8, maxBank: 0.05, rank: 5 },
  arterial: { name: '幹線街路', lanesPerSide: 2, laneWidth: 3.25, median: 0, innerShoulder: 0, outerShoulder: 3.5, centerLine: 'yellow', laneLine: 'general', edgeLine: true, rails: 'none', designSpeed: 50, minRadius: 0, maxGrade: 8, maxBank: 0, rank: 4 },
  collector: { name: '補助幹線', lanesPerSide: 1, laneWidth: 3.25, median: 0, innerShoulder: 0, outerShoulder: 2.75, centerLine: 'white', laneLine: 'none', edgeLine: true, rails: 'none', designSpeed: 40, minRadius: 0, maxGrade: 10, maxBank: 0, rank: 3 },
  local: { name: '街の道路', lanesPerSide: 1, laneWidth: 3.0, median: 0, innerShoulder: 0, outerShoulder: 0.5, centerLine: 'none', laneLine: 'none', edgeLine: true, rails: 'none', designSpeed: 30, minRadius: 0, maxGrade: 10, maxBank: 0, rank: 2 },
};

/** 舗装の全幅 */
export function sectionWidth(s: Section) {
  return 2 * (s.lanesPerSide * s.laneWidth + s.innerShoulder + s.outerShoulder) + s.median;
}

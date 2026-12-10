/**
 * 潮見ステージの描画: 地形 (256 m のチャンク、近くは 4 m・遠くは 16 m の2段階)、道路・区画線・ガードレール、海、外周の山。
 * 道路まわりのメッシュも同じチャンクに分けて、描画距離の外は描かない。
 */
import * as THREE from 'three';
import { groundDetailTexture, roadTexture } from '../../textures';
import { SCALE } from '../scale';
import { Ground } from '../terrain';
import { CrossingScene } from './crossing-scene';
import { TrainScene } from './train-scene';
import { RailSideScene } from './rail-side-scene';
import { BALLAST_TOP, TAPER, railLevel } from './rail-profile';
import { ExtrasScene } from './extras-scene';
import { BBuf, TownProps, addBuilding, addTower, buildingMaterial, towerMaterial, wireSegments } from './townscape';
import { Buf } from './buf';
import { RoadsideScene } from './roadside-scene';
import { RetainingScene } from './retaining-scene';
import { ForestScene } from './forest-scene';
import { buildWaterScene } from './water-scene';
import { buildFieldMap } from './fields';
import { FarmScene } from './farm-scene';
import { forestCover, forestStand } from './forest';
import { sstep } from '../geom';
import { FOREST_BUDGET } from './forest-lod';
import { TIERS } from '../../quality';
import type { TownStage } from './index';
import type { Road } from '../roads';
import type { Scenery } from '../../world';
import type { Tier } from '../../quality';

export interface Detail { drawDist: number; nearDist: number; detailDist: number }

const CH = 64;                     // チャンクの格子数 (×4 m = 256 m)
const LOD1 = 4;                    // 遠景は 16 m 間隔

const col = (hex: number) => new THREE.Color(hex);
const PAL = {
  grass: col(0x6f8f4e), forest: col(0x44643a), rock: col(0x7c7967), sand: col(0xd9c9a0), lot: col(0xb9b2a2),
  river: col(0x7d7a5a), verge: col(0x8a8578), sea: col(0xc8b890), snow: col(0x9a9a8a),
};

const TMP = new THREE.Color();
const CANOPY_CONIFER = new THREE.Color(0x2b4630), CANOPY_BROAD = new THREE.Color(0x4b6c33);

interface Chunk {
  ci: number; cj: number;
  x0: number; z0: number; x1: number; z1: number;
  group: THREE.Group;
  terrain: THREE.Mesh;
  lod0: THREE.BufferGeometry | null;   // 4 m
  lodM: THREE.BufferGeometry | null;   // 8 m
  lod1: THREE.BufferGeometry;          // 16 m
  base: THREE.Object3D[];      // 舗装・路肩 (描画距離まで)
  detail: THREE.Object3D[];    // 区画線・ガードレール (近くだけ)
  lod: number;
}

const MOUTH_DEPTH = 9;     // 坑口から この距離までは 覆いの下でも 地形に穴を あける [m]
export class TownScene implements Scenery {
  readonly group = new THREE.Group();
  private chunks: Chunk[] = [];
  private terrainMat: THREE.MeshStandardMaterial;
  private seaMat: THREE.MeshStandardMaterial;
  private detail: Detail = { drawDist: 1100, nearDist: 350, detailDist: 400 };
  private lodMin: Float32Array;   // 遠景用: 16 m 格子の各点で周囲の最低の高さ
  private nlx: number; private nlz: number;
  private buildQueue: { c: Chunk; lod: number }[] = [];
  private buildingMat: THREE.MeshStandardMaterial;
  /** 超高層 (C4) */
  private towerMat: THREE.MeshStandardMaterial | null = null;
  private towers: THREE.Mesh[] = [];
  /** 影を落とす高さ (超高層のある街は 高く) */
  readonly shadowReach: number;
  private riverMat: THREE.MeshStandardMaterial;
  private props: TownProps;
  private crossingScene: CrossingScene;
  private trainScene: TrainScene | null = null;
  private railSideScene: RailSideScene | null = null;
  /** 田舎の部品 (F4) */
  private farmScene: FarmScene;
  /** 線路の上の 踏切の区間 [s0, s1] (電車の車輪の高さに使う) */
  railCross: [number, number][] = [];
  private roadside: RoadsideScene;
  /** 山の木 */
  readonly forest: ForestScene;
  private seaNormal: THREE.Texture;

  /** 歩行者天国・モールの小物と 駐車場の車 (C5)。ない地図は null */
  readonly extras: ExtrasScene | null = null;
  /** 駐車場の車のうち カメラの近くのもの (traffic-scene が 車の形で描く) */
  get lotNear() { return this.extras?.nearCars; }
  constructor(private stage: TownStage, aniso: number) {
    this.shadowReach = stage.town.buildings.some((b) => b.tower) ? 420 : 120;
    const hf = stage.terrain.hf;
    const detailTex = groundDetailTexture(aniso);
    this.terrainMat = new THREE.MeshStandardMaterial({ map: detailTex, vertexColors: true, roughness: 0.95, metalness: 0 });
    // 森の地面: 頂点ごとの「森の濃さ」(aForest) の所に 木の頭のつぶつぶ模様 (64 m ごとに繰り返す) を重ねる
    const canopy = canopyTexture(aniso);
    // 田畑 (F3): 区画の図 (2 m 刻み) を 世界の座標で引いて、畝・苗・稲穂の模様を描く
    const fm = buildFieldMap(stage, stage.farm.clears);
    const fieldTex = new THREE.DataTexture(fm.data, fm.nx, fm.nz, THREE.RGBAFormat);
    fieldTex.magFilter = THREE.NearestFilter; fieldTex.minFilter = THREE.NearestFilter; fieldTex.generateMipmaps = false; fieldTex.needsUpdate = true;
    const fbox = new THREE.Vector4(fm.x0, fm.z0, 1 / (fm.nx * fm.step), 1 / (fm.nz * fm.step));
    this.terrainMat.onBeforeCompile = (sh) => {
      sh.uniforms.uCanopy = { value: canopy };
      sh.uniforms.uField = { value: fieldTex }; sh.uniforms.uFieldBox = { value: fbox };
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aForest;\nvarying float vForest;\nvarying vec3 vWPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvForest = aForest;\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uCanopy;\nuniform sampler2D uField;\nuniform vec4 uFieldBox;\nvarying float vForest;\nvarying vec3 vWPos;')
        .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 fuv = (vWPos.xz - uFieldBox.xy) * uFieldBox.zw;
          if (fuv.x > 0.0 && fuv.y > 0.0 && fuv.x < 1.0 && fuv.y < 1.0) {
            vec4 fd = texture2D(uField, fuv);
            float crop = floor(fd.r * 255.0 + 0.5);
            if (crop > 0.5) {
              bool zrows = fd.g > 0.5;
              float u = zrows ? vWPos.x : vWPos.z;            // 畝をまたぐ向き
              float far = smoothstep(12.0, 60.0, length(vViewPosition));
              vec3 col, avg;
              if (crop < 1.5) {                              // 田 (苗): 泥水に 苗の点が 0.6 m 間隔
                vec3 mud = vec3(0.26, 0.30, 0.25), seed = vec3(0.22, 0.45, 0.12);
                float dd = length(fract(vWPos.xz / 0.6) - 0.5);
                avg = mix(mud, seed, 0.55); col = mix(mud, seed, smoothstep(0.30, 0.20, dd));
              } else if (crop < 2.5) {                       // 田 (実り)
                vec3 a = vec3(0.70, 0.52, 0.15), b = vec3(0.54, 0.38, 0.11);
                avg = mix(a, b, 0.35); col = mix(a, b, smoothstep(0.35, 0.5, abs(fract(u / 0.6) - 0.5)));
              } else if (crop < 3.5) {                       // 野菜の畝: 1.5 m ごと
                vec3 soil = vec3(0.30, 0.21, 0.14), leaf = vec3(0.16, 0.38, 0.10);
                float f = abs(fract(u / 1.5) - 0.5);
                avg = mix(soil, leaf, 0.5); col = mix(leaf, soil, smoothstep(0.17, 0.26, f));
              } else if (crop < 4.5) {                       // 麦: 青い穂
                vec3 a = vec3(0.50, 0.55, 0.17), b = vec3(0.38, 0.45, 0.12);
                avg = mix(a, b, 0.3); col = mix(a, b, smoothstep(0.3, 0.5, abs(fract(u / 0.5) - 0.5)));
              } else {                                       // 耕した畑: 溝
                vec3 a = vec3(0.36, 0.25, 0.16), b = vec3(0.24, 0.16, 0.10);
                avg = mix(a, b, 0.4); col = mix(a, b, smoothstep(0.2, 0.34, abs(fract(u / 1.1) - 0.5)));
              }
              col = pow(mix(col, avg, far), vec3(2.2));       // 上の色は 見た目の (sRGB) 値
              float luma = texture2D(map, vMapUv).g;
              diffuseColor.rgb = mix(diffuseColor.rgb, col * (0.88 + 0.24 * fd.b) * (0.9 + (luma - 0.5) * 0.5), 0.96);
            }
          }
        }`)
        .replace('#include <map_fragment>', `#include <map_fragment>
        {
          float cf = vForest * (1.0 - smoothstep(380.0, 900.0, length(vViewPosition)));
          vec3 cn = min(texture2D(uCanopy, vMapUv * 0.109).rgb * 1.9, vec3(1.15));
          diffuseColor.rgb *= mix(vec3(1.0), cn, cf);
        }`);
    };
    this.seaNormal = seaNormalTexture();
    this.seaMat = new THREE.MeshStandardMaterial({ color: 0x2a5876, roughness: 0.2, metalness: 0.15, normalMap: this.seaNormal, normalScale: new THREE.Vector2(0.45, 0.45) });

    // 遠景用の保守的な高さ (道路が遠景の地形に埋もれないように、周り ±8 m の最低値)
    this.nlx = Math.floor((hf.nx - 1) / LOD1) + 1; this.nlz = Math.floor((hf.nz - 1) / LOD1) + 1;
    this.lodMin = new Float32Array(this.nlx * this.nlz);
    for (let j = 0; j < this.nlz; j++) for (let i = 0; i < this.nlx; i++) {
      let m = Infinity;
      for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) {
        const fi = Math.min(hf.nx - 1, Math.max(0, i * LOD1 + a)), fj = Math.min(hf.nz - 1, Math.max(0, j * LOD1 + b));
        m = Math.min(m, hf.h[fj * hf.nx + fi]);
      }
      // トンネルの上は下げない (管の中に地形が出ないように)
      const kc = Math.min(hf.nz - 1, j * LOD1) * hf.nx + Math.min(hf.nx - 1, i * LOD1);
      this.lodMin[j * this.nlx + i] = stage.terrain.cover[kc] ? hf.h[kc] : m;
    }

    const ncx = Math.ceil((hf.nx - 1) / CH), ncz = Math.ceil((hf.nz - 1) / CH);
    for (let cj = 0; cj < ncz; cj++) for (let ci = 0; ci < ncx; ci++) {
      const lod1 = this.buildTerrain(ci, cj, LOD1);
      const terrain = new THREE.Mesh(lod1, this.terrainMat);
      terrain.receiveShadow = true;
      const group = new THREE.Group();
      group.add(terrain);
      const x0 = hf.x0 + ci * CH * hf.step, z0 = hf.z0 + cj * CH * hf.step;
      const c: Chunk = { ci, cj, x0, z0, x1: x0 + CH * hf.step, z1: z0 + CH * hf.step, group, terrain, lod0: null, lodM: null, lod1, base: [], detail: [], lod: 1 };
      this.chunks.push(c);
      this.group.add(group);
    }
    this.buildingMat = buildingMaterial(aniso);
    this.riverMat = new THREE.MeshStandardMaterial({ color: 0x35585a, roughness: 0.18, metalness: 0.1 });
    this.buildRoads(aniso);
    this.roadside = new RoadsideScene(stage, aniso, (x, z) => this.chunkAt(x, z));
    this.group.add(this.roadside.group);
    const ex = stage.extras;
    if (ex.paving.length || ex.cars.length || ex.signs.length) {
      (this as { extras: ExtrasScene | null }).extras = new ExtrasScene(ex, aniso);
      this.group.add(this.extras!.group);
    }
    this.buildBuildings();
    this.buildRiver();
    this.props = new TownProps(stage.town);
    this.group.add(this.props.group);
    this.crossingScene = new CrossingScene(stage.town.levels, stage.crossings);
    this.group.add(this.crossingScene.group);
    const railRoad = stage.net.roads.find((r) => r.type === 'railway');
    if (railRoad) { this.trainScene = new TrainScene(railRoad, this.railCross); this.group.add(this.trainScene.group); }
    if (stage.terrain.walls.length) this.group.add(new RetainingScene(stage.terrain.walls, stage.terrain.hf).group);
    if (stage.railSide) { this.railSideScene = new RailSideScene(stage.railSide, (x, z) => stage.terrain.hf.sample(x, z)); this.group.add(this.railSideScene.group); }
    this.farmScene = new FarmScene(stage.farm, (x, z) => stage.terrain.hf.sample(x, z));
    this.group.add(this.farmScene.group);
    this.forest = new ForestScene(stage.forest);
    this.group.add(this.forest.group);
    this.buildSea();
    this.buildOuter();
  }

  private chunkAt(x: number, z: number) {
    const hf = this.stage.terrain.hf, ncx = Math.ceil((hf.nx - 1) / CH);
    const ci = Math.floor((x - hf.x0) / (CH * hf.step)), cj = Math.floor((z - hf.z0) / (CH * hf.step));
    const ncz = Math.ceil((hf.nz - 1) / CH);
    return this.chunks[Math.min(ncz - 1, Math.max(0, cj)) * ncx + Math.min(ncx - 1, Math.max(0, ci))];
  }

  /** 地形のチャンク (step=1: 4 m, step=LOD1: 16 m)。縁にスカートを付けて段差の隙間を隠す */
  private buildTerrain(ci: number, cj: number, step: number) {
    const hf = this.stage.terrain.hf, kind = this.stage.terrain.kind;
    const i0 = ci * CH, j0 = cj * CH, i1 = Math.min(i0 + CH, hf.nx - 1), j1 = Math.min(j0 + CH, hf.nz - 1);
    const xs: number[] = [], zs: number[] = [];
    for (let i = i0; i < i1; i += step) xs.push(i); xs.push(i1);
    for (let j = j0; j < j1; j += step) zs.push(j); zs.push(j1);
    const W = xs.length, H = zs.length;
    // 坑口の覆いの帯 (細かい格子の所だけ): 2 m の升目で 地形の面を 天板の高さに 張る
    const patch: { x: number; z: number; fx: number; fz: number; y: number; w: number; nxp: number; nzp: number }[] = [];
    let patchV = 0;
    if (step === 1) for (const hp of this.stage.terrain.hoodTops) {
      const mx = hf.x0 + (i0 + i1) / 2 * hf.step, mz = hf.z0 + (j0 + j1) / 2 * hf.step, half = (i1 - i0) / 2 * hf.step + 40;
      if (Math.abs(hp.x - mx) > half || Math.abs(hp.z - mz) > half) continue;
      patch.push({ ...hp, nxp: -hp.fz, nzp: hp.fx });
      patchV += (Math.ceil(2 * hp.w / 2) + 1) * (7 + 1);
    }
    const pos = new Float32Array((W * H + 2 * (W + H) + patchV) * 3), nor = new Float32Array(pos.length), colr = new Float32Array(pos.length), forest = new Float32Array(pos.length / 3), uv = new Float32Array((pos.length / 3) * 2);
    const hAt = (i: number, j: number) => {
      if (step === 1) return hf.h[j * hf.nx + i];
      if (step === LOD1 && i % LOD1 === 0 && j % LOD1 === 0) return this.lodMin[(j / LOD1) * this.nlx + i / LOD1];
      // 粗い格子は周りの最低値 (道路が地形に埋もれないように)。トンネルの上はそのまま
      if (this.stage.terrain.cover[j * hf.nx + i]) return hf.h[j * hf.nx + i];
      let m = Infinity;
      for (let b = -1; b <= 1; b++) for (let a2 = -1; a2 <= 1; a2++) {
        const fi = Math.min(hf.nx - 1, Math.max(0, i + a2)), fj = Math.min(hf.nz - 1, Math.max(0, j + b));
        m = Math.min(m, hf.h[fj * hf.nx + fi]);
      }
      return m;
    };
    const c = new THREE.Color();
    let v = 0;
    const put = (i: number, j: number, y: number) => {
      const x = hf.x0 + i * hf.step, z = hf.z0 + j * hf.step;
      pos[v * 3] = x; pos[v * 3 + 1] = y; pos[v * 3 + 2] = z;
      const d = step * hf.step;
      const ia = Math.max(0, i - step), ib = Math.min(hf.nx - 1, i + step), ja = Math.max(0, j - step), jb = Math.min(hf.nz - 1, j + step);
      const gx = (hAt(ib, j) - hAt(ia, j)) / ((ib - ia) * hf.step || d), gz = (hAt(i, jb) - hAt(i, ja)) / ((jb - ja) * hf.step || d);
      const nl = Math.hypot(gx, 1, gz);
      nor[v * 3] = -gx / nl; nor[v * 3 + 1] = 1 / nl; nor[v * 3 + 2] = -gz / nl;
      forest[v] = this.groundColor(kind[j * hf.nx + i], hf.h[j * hf.nx + i], Math.hypot(gx, gz), x, z, c);
      colr[v * 3] = c.r; colr[v * 3 + 1] = c.g; colr[v * 3 + 2] = c.b;
      uv[v * 2] = x / 7; uv[v * 2 + 1] = z / 7;
      v++;
    };
    for (let b = 0; b < H; b++) for (let a = 0; a < W; a++) put(xs[a], zs[b], hAt(xs[a], zs[b]));
    const idx: number[] = [];
    // トンネルの坑口の穴 (覆いと坑門で隠す)。細かい格子は角が1つでも穴なら、粗い格子は中心が穴なら抜く
    // 覆いが 山に埋まる所 (cover) は 地形が そのまま 覆いを隠すので 穴を あけない (天板が 平らな板に 見えない)
    // ただし 坑口の すぐ内側 (口の開きの部分) は 穴を あける (あけないと 口の奥に 山の斜面が 蓋のように 見える)
    const hoods = this.stage.terrain.hoodTops;
    const nearMouth = (k: number) => {
      const px = hf.x0 + (k % hf.nx) * hf.step, pz = hf.z0 + Math.floor(k / hf.nx) * hf.step;
      for (const hp of hoods) {
        const inw = -((px - hp.x) * hp.fx + (pz - hp.z) * hp.fz), lat = Math.abs((px - hp.x) * -hp.fz + (pz - hp.z) * hp.fx);
        if (inw > -3 && inw < MOUTH_DEPTH && lat < hp.w + 2) return true;
      }
      return false;
    };
    const holes = this.stage.terrain.holes.map((v, k) => (v && (!this.stage.terrain.cover[k] || nearMouth(k)) ? 1 : 0));
    let any = false;
    for (let j = j0; j <= j1 && !any; j++) for (let i = i0; i <= i1; i++) if (holes[j * hf.nx + i]) { any = true; break; }
    const hole = (a: number, b: number) => {
      if (!any) return false;
      if (step === 1) return !!(holes[zs[b] * hf.nx + xs[a]] | holes[zs[b] * hf.nx + xs[a + 1]] | holes[zs[b + 1] * hf.nx + xs[a]] | holes[zs[b + 1] * hf.nx + xs[a + 1]]);
      const ci2 = Math.min(hf.nx - 1, (xs[a] + xs[a + 1]) >> 1), cj2 = Math.min(hf.nz - 1, (zs[b] + zs[b + 1]) >> 1);
      return !!holes[cj2 * hf.nx + ci2];
    };
    // 擁壁の線にかかる格子 (細かい格子だけ。壁と帯が ふさぐ)
    const cellHole = this.stage.terrain.cellHole;
    for (let b = 0; b < H - 1; b++) for (let a = 0; a < W - 1; a++) {
      if (hole(a, b)) continue;
      if (step === 1 && cellHole[zs[b] * hf.nx + xs[a]]) continue;
      const k = b * W + a;
      idx.push(k, k + W, k + 1, k + 1, k + W, k + W + 1);
    }
    // 坑門の面 (f = -6) から奥 8 m、横は 覆いの幅いっぱい
    for (const hp of patch) {
      const nu = Math.ceil(2 * hp.w / 2), nf = 7, f0 = -6, base = v;
      for (let a = 0; a <= nf; a++) for (let u = 0; u <= nu; u++) {
        const f = f0 + (a * 14) / nf, o = -hp.w + (u * 2 * hp.w) / nu;
        const x = hp.x + hp.fx * f + hp.nxp * o, z = hp.z + hp.fz * f + hp.nzp * o;
        pos[v * 3] = x; pos[v * 3 + 1] = hp.y; pos[v * 3 + 2] = z;
        nor[v * 3] = 0; nor[v * 3 + 1] = 1; nor[v * 3 + 2] = 0;
        forest[v] = this.groundColor(Ground.Grass, hp.y, 0, x, z, c);
        colr[v * 3] = c.r; colr[v * 3 + 1] = c.g; colr[v * 3 + 2] = c.b;
        uv[v * 2] = x / 7; uv[v * 2 + 1] = z / 7;
        v++;
      }
      for (let a = 0; a < nf; a++) for (let u = 0; u < nu; u++) {
        const k = base + a * (nu + 1) + u;
        idx.push(k, k + nu + 1, k + 1, k + 1, k + nu + 1, k + nu + 2, k, k + 1, k + nu + 1, k + 1, k + nu + 2, k + nu + 1);
      }
    }
    // スカート
    const skirt = step === 1 ? 4 : 10;
    const edge = (list: number[], back: boolean) => {
      const s0 = v;
      for (const k of list) { put(xs[k % W], zs[Math.floor(k / W)], pos[k * 3 + 1] - skirt); }
      const cover = this.stage.terrain.cover;
      const cv = (k: number) => { const gi = xs[k % W], gj = zs[Math.floor(k / W)]; return cover[gj * hf.nx + gi] || holes[gj * hf.nx + gi]; };
      for (let n = 0; n < list.length - 1; n++) {
        const a = list[n], b2 = list[n + 1], c2 = s0 + n, d2 = s0 + n + 1;
        if (cv(a) || cv(b2)) continue;            // トンネルの上はスカートを垂らさない (管の中に出る)
        void back;   // 両面 (向きを気にしない)
        idx.push(a, b2, c2, b2, d2, c2, a, c2, b2, b2, c2, d2);
      }
    };
    const top: number[] = [], bottom: number[] = [], left: number[] = [], right: number[] = [];
    for (let a = 0; a < W; a++) { top.push(a); bottom.push((H - 1) * W + a); }
    for (let b = 0; b < H; b++) { left.push(b * W); right.push(b * W + W - 1); }
    edge(top, true); edge(bottom, false); edge(left, false); edge(right, true);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, v * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor.subarray(0, v * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(colr.subarray(0, v * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv.subarray(0, v * 2), 2));
    g.setAttribute('aForest', new THREE.BufferAttribute(forest.subarray(0, v), 1));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  /** 地面の色。戻り値: 森の濃さ 0..1 (木の頭の模様を重ねる強さ) */
  private groundColor(k: number, h: number, slope: number, x: number, z: number, out: THREE.Color) {
    const n = (Math.sin(x * 0.031 + z * 0.017) + Math.sin(x * 0.013 - z * 0.029)) * 0.04;
    let f = 0;
    switch (k) {
      case Ground.Sand: out.copy(PAL.sand); break;
      case Ground.Lot: out.copy(PAL.lot); break;
      case Ground.River: out.copy(PAL.river); break;
      case Ground.Verge: out.copy(PAL.verge); break;
      case Ground.Sea: out.copy(PAL.sea); break;
      case Ground.Rock: out.copy(PAL.rock).lerp(PAL.forest, 0.5); break;
      default: {
        out.copy(PAL.grass).lerp(PAL.forest, Math.min(1, Math.max(0, (h - 30) / 90))).lerp(PAL.rock, 0.75 * Math.min(1, Math.max(0, (slope - 0.55) / 0.4)));
        // 森 (木の置き方と同じ濃さ): 林の種類で 針葉樹の暗い緑 ↔ 広葉樹の明るい緑。急な斜面は 木が立たないので 染めない
        f = forestCover(x, z, h) * (1 - sstep(0.55, 0.78, slope));
        if (f > 0) out.lerp(TMP.copy(CANOPY_CONIFER).lerp(CANOPY_BROAD, sstep(0.45, 0.62, forestStand(x, z))), Math.min(0.9, f * 0.9));
      }
    }
    out.multiplyScalar(1 + n);
    return f;
  }

  /** 道路・路肩・区画線・ガードレールを、区間の中点が属するチャンクに振り分けて作る */
  private buildRoads(aniso: number) {
    const net = this.stage.net;
    const asphaltMat = new THREE.MeshStandardMaterial({ map: roadTexture(aniso), roughness: 0.9, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
    const lineMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
    const miscMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
    const railMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.35, side: THREE.DoubleSide });
    type B = { asphalt: Buf; line: Buf; misc: Buf; rail: Buf };
    const buckets = new Map<Chunk, B>();
    const bucket = (x: number, z: number) => {
      const c = this.chunkAt(x, z);
      let b = buckets.get(c);
      if (!b) { b = { asphalt: new Buf(), line: new Buf(), misc: new Buf(), rail: new Buf() }; buckets.set(c, b); }
      return b;
    };
    const PLATE = col(0x9d9a92), WALK = col(0xb3aea4), WHITE = col(0xe8e8e2), YELLOW = col(0xe0a92a), VERGE = col(0x8a8578), CONC = col(0xb4b2aa), CURB = col(0xa8a69e), METAL = col(0xc9ccd0), POST = col(0x8d9196);

    for (const r of net.roads) {
      const lift = r.rank * 0.004;     // 交差点で順位の高い道路が上に見える
      const sec = r.sec, hw = r.hw;
      const P = (i: number, off: number, dy = 0) => [r.x[i] - r.tz[i] * off, r.surfaceH(i, 0, off) + lift + dy, r.z[i] + r.tx[i] * off];
      // 区画線の位置 [offset, 実線?, 色, 種類]
      const lines: { off: number; solid: boolean; color: THREE.Color; dash: number; gap: number; edge?: boolean }[] = [];
      const carriage = sec.lanesPerSide * sec.laneWidth, inner = sec.median / 2 + sec.innerShoulder;
      const gen = { dash: SCALE.line.dash, gap: SCALE.line.gap }, exp = { dash: SCALE.line.expDash, gap: SCALE.line.expGap };
      for (const s of [-1, 1]) {
        if (sec.edgeLine) lines.push({ off: s * (inner + carriage), solid: true, color: WHITE, edge: true, ...gen });
        if (sec.median > 0) lines.push({ off: s * inner, solid: true, color: r.type === 'expressway' ? WHITE : YELLOW, ...gen });
        for (let k = 1; k < sec.lanesPerSide; k++) lines.push({ off: s * (inner + k * sec.laneWidth), solid: false, color: WHITE, ...(sec.laneLine === 'expressway' ? exp : gen) });
      }
      if (sec.median === 0 && sec.centerLine !== 'none') lines.push({ off: 0, solid: sec.centerLine === 'yellow', color: sec.centerLine === 'yellow' ? YELLOW : WHITE, ...gen });

      if (r.type === 'railway') { this.buildTrack(r, bucket); continue; }
      // 区間 i の中を u (0..1) で補間した点
      const Pu = (i: number, u: number, off: number, dy = 0) => {
        const x = r.x[i] + (r.x[i + 1] - r.x[i]) * u, z = r.z[i] + (r.z[i + 1] - r.z[i]) * u;
        const tx = r.tx[i] + (r.tx[i + 1] - r.tx[i]) * u, tz = r.tz[i] + (r.tz[i + 1] - r.tz[i]) * u, tl = Math.hypot(tx, tz) || 1;
        return [x - (tz / tl) * off, r.surfaceH(i, u, off) + lift + dy, z + (tx / tl) * off];
      };
      // 区間 i で、横の位置 oA〜oB の帯がほかの道路の舗装にかからない u の範囲 (境目は二分法で詰める)
      const clear = (i: number, oA: number, oB: number, margin: number): [number, number][] => {
        const bad = (u: number) => {
          for (const off of [oA, (oA + oB) / 2, oB]) { const q = Pu(i, u, off); if (net.onOtherRoad(r, q[0], q[2], margin)) return true; }
          return false;
        };
        const n = Math.max(1, Math.ceil((r.s[i + 1] - r.s[i]) / 1.0));
        const st: boolean[] = [];
        for (let k = 0; k <= n; k++) st.push(bad(k / n));
        if (!st.some((v) => v)) return [[0, 1]];
        const edge = (ua: number, ub: number, badA: boolean) => {
          for (let it = 0; it < 7; it++) { const um = (ua + ub) / 2; if (bad(um) === badA) ua = um; else ub = um; }
          return badA ? ub : ua;
        };
        const out: [number, number][] = [];
        let start = st[0] ? -1 : 0;
        for (let k = 0; k < n; k++) {
          if (st[k] === st[k + 1]) continue;
          const u = edge(k / n, (k + 1) / n, st[k]);
          if (st[k]) start = u; else if (start >= 0) { out.push([start, u]); start = -1; }
        }
        if (start >= 0 && !st[n]) out.push([start, 1]);
        return out.filter(([a, c]) => c - a > 1e-3);
      };
      const sw = sec.sidewalk, hc = SCALE.curb;
      for (let i = 0; i < r.n - 1; i++) {
        const mx = (r.x[i] + r.x[i + 1]) / 2, mz = (r.z[i] + r.z[i + 1]) / 2;
        const b = bucket(mx, mz);
        const s0 = r.s[i], s1 = r.s[i + 1];
        // 舗装 (UV はメートル / 6)
        b.asphalt.quad(P(i, -hw), P(i, hw), P(i + 1, hw), P(i + 1, -hw), null, [-hw / 6, s0 / 6, hw / 6, s0 / 6, hw / 6, s1 / 6, -hw / 6, s1 / 6]);
        if (sw > 0) {
          // 歩道 (縁石 15 cm)。交差する道路の舗装の上にかかる所は切る (区間の途中でも切る)
          for (const s of [-1, 1]) {
            const o0 = s * hw, o1 = s * (hw + sw);
            const [lo, hi] = s < 0 ? [o1, o0] : [o0, o1];
            for (const [u0, u1] of clear(i, o0 + s * 0.05, o1, 0.15)) {
              b.misc.quad(Pu(i, u0, lo, hc), Pu(i, u0, hi, hc), Pu(i, u1, hi, hc), Pu(i, u1, lo, hc), WALK);
              if (s < 0) b.misc.quad(Pu(i, u1, o0, 0), Pu(i, u1, o0, hc), Pu(i, u0, o0, hc), Pu(i, u0, o0, 0), CURB);
              else b.misc.quad(Pu(i, u0, o0, 0), Pu(i, u0, o0, hc), Pu(i, u1, o0, hc), Pu(i, u1, o0, 0), CURB);
            }
          }
        } else {
          // 路肩の外の砂利帯。他の道路の舗装の上には描かない
          for (const s of [-1, 1]) {
            const o0 = s * hw, o1 = s * (hw + SCALE.verge);
            const [lo, hi] = s < 0 ? [o1, o0] : [o0, o1];
            for (const [u0, u1] of clear(i, o0 + s * 0.05, o1, 0)) b.line.quad(Pu(i, u0, lo, 0.02), Pu(i, u0, hi, 0.02), Pu(i, u1, hi, 0.02), Pu(i, u1, lo, 0.02), VERGE);
          }
        }
        // 大通りの中央分離帯 (縁石で囲った帯。M1 で植栽)
        if (r.type === 'avenue' || r.type === 'boulevard') {
          // 踏切の上 (線路 + 50 cm) と、交差点 (ほかの道路の舗装の 6 m 手前まで。横断歩道の分) では切る
          const m = sec.median / 2, hc = SCALE.curb;
          const nearRail = (u: number) => { const q = Pu(i, u, 0); let hit = false; net.forEachNear(q[0], q[2], 10, (o, k, t, d) => { if (o.type === 'railway' && d <= o.hw + 0.5 && Math.abs(o.level(k, t) - q[1]) < 3) hit = true; }); return hit; };
          const runs: [number, number][] = [];
          { const n = Math.max(1, Math.ceil((s1 - s0) / 0.5)); let a = -1;
            for (let k = 0; k <= n; k++) { const ok = !nearRail(k / n) && !net.onOtherRoad(r, ...(([x, , z]) => [x, z] as [number, number])(Pu(i, k / n, 0)), 6); if (ok && a < 0) a = k / n; if ((!ok || k === n) && a >= 0) { const e = ok ? 1 : (k - 0.5) / n; if (e > a) runs.push([a, e]); a = -1; } } }
          for (const [u0, u1] of runs) {
            b.misc.quad(Pu(i, u0, -m, hc), Pu(i, u0, m, hc), Pu(i, u1, m, hc), Pu(i, u1, -m, hc), CURB);
            b.misc.quad(Pu(i, u0, -m, 0), Pu(i, u0, -m, hc), Pu(i, u1, -m, hc), Pu(i, u1, -m, 0), CURB);
            b.misc.quad(Pu(i, u0, m, hc), Pu(i, u0, m, 0), Pu(i, u1, m, 0), Pu(i, u1, m, hc), CURB);
            for (const [u, nz] of [[u0, u0 > 0], [u1, u1 < 1]] as const) if (nz) b.misc.quad(Pu(i, u, -m, 0), Pu(i, u, m, 0), Pu(i, u, m, hc), Pu(i, u, -m, hc), CURB);
          }
        }
        // 区画線 (他の道路と重なる交差点の中では引かない)
        const onOther = net.onOtherRoad(r, mx, mz, 1);
        if (!onOther) for (const L of lines) {
          const w = SCALE.line.width / 2;
          // 区間の中を位置 u (0..1) で補間した点
          const Q = (u: number, off: number) => {
            const x = r.x[i] + (r.x[i + 1] - r.x[i]) * u, z = r.z[i] + (r.z[i + 1] - r.z[i]) * u;
            const tx = r.tx[i] + (r.tx[i + 1] - r.tx[i]) * u, tz = r.tz[i] + (r.tz[i + 1] - r.tz[i]) * u, tl = Math.hypot(tx, tz) || 1;
            return [x - (tz / tl) * off, r.surfaceH(i, u, off) + lift + 0.02, z + (tx / tl) * off];
          };
          const seg = (u0: number, u1: number) => b.line.quad(Q(u0, L.off - w), Q(u0, L.off + w), Q(u1, L.off + w), Q(u1, L.off - w), L.color);
          // 外側線: ランプが合流・分流する所 (線の外に他の道路の舗装がある) は太めの破線
          const merge = L.edge && net.onOtherRoad(r, mx - r.tz[i] * (L.off + Math.sign(L.off) * 2), mz + r.tx[i] * (L.off + Math.sign(L.off) * 2), 0);
          if (L.solid && !merge) { seg(0, 1); continue; }
          // 破線: 区間 [s0,s1] と重なる線の部分だけ
          const per = merge ? 9 : L.dash + L.gap;
          for (let d0 = Math.floor(s0 / per) * per; d0 < s1; d0 += per) {
            const a0 = Math.max(s0, d0), a1 = Math.min(s1, d0 + (merge ? 6 : L.dash));
            if (a1 > a0 + 0.05) seg((a0 - s0) / (s1 - s0), (a1 - s0) / (s1 - s0));
          }
        }
      }
    }

    // ガードレール (ビーム + 支柱) と中央分離帯の壁
    const g = SCALE.guardrail;
    for (const line of net.rails) {
      let acc = 0;
      for (let k = 1; k < line.pts.length; k++) {
        const a = line.pts[k - 1], p = line.pts[k];
        const b = bucket((a.x + p.x) / 2, (a.z + p.z) / 2);
        const lift = line.road.rank * 0.004;
        if (line.kind === 'tunnel') continue;          // トンネルの壁は roadside-scene が描く
        if (line.kind === 'rail') {
          const y0 = 0.62 - g.beam / 2 + lift, y1 = 0.62 + g.beam / 2 + lift;
          b.rail.quad([a.x, a.y + y0, a.z], [p.x, p.y + y0, p.z], [p.x, p.y + y1, p.z], [a.x, a.y + y1, a.z], METAL);
          acc += Math.hypot(p.x - a.x, p.z - a.z);
          if (acc >= g.postSpacing) {
            acc -= g.postSpacing;
            const s = 0.06, ux = (p.x - a.x), uz = (p.z - a.z), ul = Math.hypot(ux, uz) || 1, tx = ux / ul * s, tz = uz / ul * s, nx = -tz, nz = tx;
            const y = p.y + lift;
            const c = [[p.x - tx - nx, p.z - tz - nz], [p.x + tx - nx, p.z + tz - nz], [p.x + tx + nx, p.z + tz + nz], [p.x - tx + nx, p.z - tz + nz]];
            for (let q = 0; q < 4; q++) { const u = c[q], w = c[(q + 1) % 4]; b.rail.quad([u[0], y, u[1]], [w[0], y, w[1]], [w[0], y + g.height + 0.05, w[1]], [u[0], y + g.height + 0.05, u[1]], POST); }
          }
        } else {
          // コンクリートの壁 (断面: 下 0.6 m, 上 0.25 m, 高さ 0.8 m)
          const ux = p.x - a.x, uz = p.z - a.z, ul = Math.hypot(ux, uz) || 1, nx = -uz / ul, nz = ux / ul;
          const B = SCALE.barrier.width / 2, T = 0.125, Hh = SCALE.barrier.height;
          const pt = (q: typeof a, o: number, y: number) => [q.x + nx * o, q.y + y + lift, q.z + nz * o];
          b.misc.quad(pt(a, -B, 0), pt(p, -B, 0), pt(p, -T, Hh), pt(a, -T, Hh), CONC);
          b.misc.quad(pt(a, -T, Hh), pt(p, -T, Hh), pt(p, T, Hh), pt(a, T, Hh), CONC);
          b.misc.quad(pt(a, T, Hh), pt(p, T, Hh), pt(p, B, 0), pt(a, B, 0), CONC);
        }
      }
    }

    // 横断歩道・停止線
    for (const q of this.stage.town.paint) {
      const b = bucket(q[0][0], q[0][2]);
      b.line.quad(q[0], q[1], q[2], q[3], WHITE);
    }
    // 踏切の板 (コンクリート)
    for (const q of this.stage.town.plates) bucket(q[0][0], q[0][2]).line.quad(q[0], q[1], q[2], q[3], PLATE);
    // 橋: 床版 (厚さ 1 m) と高欄
    const BR = SCALE.bridge;
    for (const br of this.stage.town.bridges) {
      const r = br.road, lift = r.rank * 0.004, H = br.half;
      const Pb = (i: number, off: number, dy: number) => [r.x[i] - r.tz[i] * off, r.surfaceH(i, 0, Math.sign(off) * Math.min(Math.abs(off), r.hw)) + lift + dy, r.z[i] + r.tx[i] * off];
      if (!br.noDeck) for (let i = br.i0; i < br.i1; i++) {
        const b = bucket(r.x[i], r.z[i]);
        b.misc.quad(Pb(i, H, -BR.deck), Pb(i, -H, -BR.deck), Pb(i + 1, -H, -BR.deck), Pb(i + 1, H, -BR.deck), CONC);
      }
      // 床版の側面と高欄 (小片ごと)
      const wb = r.type === 'railway' ? 0 : r.sec.sidewalk > 0 ? SCALE.curb : 0;
      const Q = (k: number, u: number, off: number, dy: number) => {
        const x = r.x[k] + (r.x[k + 1] - r.x[k]) * u, z = r.z[k] + (r.z[k + 1] - r.z[k]) * u;
        return [x - r.tz[k] * off, r.surfaceH(k, u, Math.sign(off) * Math.min(Math.abs(off), r.hw)) + lift + dy, z + r.tx[k] * off];
      };
      for (const pc of br.pieces) {
        const b = bucket(r.x[pc.k], r.z[pc.k]), o = pc.s * H, oi = pc.s * (H - 0.3), k = pc.k, u0 = pc.u0, u1 = pc.u1, top = BR.parapet + wb;
        b.misc.quad(Q(k, u0, o, -BR.deck), Q(k, u1, o, -BR.deck), Q(k, u1, o, top), Q(k, u0, o, top), CONC);
        b.misc.quad(Q(k, u0, oi, wb), Q(k, u1, oi, wb), Q(k, u1, oi, top), Q(k, u0, oi, top), CONC);
        b.misc.quad(Q(k, u0, oi, top), Q(k, u1, oi, top), Q(k, u1, o, top), Q(k, u0, o, top), CONC);
      }
    }

    for (const [c, b] of buckets) {
      const add = (buf: Buf, mat: THREE.Material, list: THREE.Object3D[], shadow: boolean) => {
        if (!buf.count) return;
        const m = new THREE.Mesh(buf.geometry(), mat);
        m.receiveShadow = true; m.castShadow = shadow;
        c.group.add(m); list.push(m);
      };
      add(b.asphalt, asphaltMat, c.base, false);
      add(b.misc, miscMat, c.base, false);
      add(b.line, lineMat, c.detail, false);
      add(b.rail, railMat, c.detail, true);
    }
  }

  /** 線路: バラスト・枕木・レール (複線)。踏切 (道路の上) ではバラストと枕木を描かない */
  private buildTrack(r: Road, bucket: (x: number, z: number) => { misc: Buf; rail: Buf }) {
    const net = this.stage.net, R = SCALE.rail, lift = r.rank * 0.004, hw = r.hw;
    const BAL = col(0x8a8378), SLP = col(0x9b968c), STEEL = col(0x6e6a66), GROOVE = col(0x1c1b1a);
    const P = (i: number, u: number, off: number, dy: number) => {
      const j = Math.min(i + 1, r.n - 1);
      const x = r.x[i] + (r.x[j] - r.x[i]) * u, z = r.z[i] + (r.z[j] - r.z[i]) * u;
      return [x - r.tz[i] * off, r.surfaceH(i, u, 0) + lift + dy, z + r.tx[i] * off];
    };
    const tracks = [-R.trackSpacing / 2, R.trackSpacing / 2];
    // 道路 (歩道と踏切の板を含む) の上か
    const onRoad = (x: number, z: number, y: number) => {
      let hit = false;
      net.forEachNear(x, z, 30, (o, k, t, d) => { if (!hit && o !== r && o.type !== 'railway' && Math.abs(o.level(k, t) - y) < 3 && d <= o.hw + o.sec.sidewalk + 0.3) hit = true; });
      return hit;
    };
    // 区間 i を、道路の外 (バラストあり) と 踏切 (道路の上) に分ける。境目は二分法で 1 cm ほどまで詰める
    const split = (i: number): [number, number, boolean][] => {
      const bad = (u: number) => { for (const off of [-hw, 0, hw]) { const q = P(i, u, off, 0); if (onRoad(q[0], q[2], q[1])) return true; } return false; };
      const L = r.s[i + 1] - r.s[i], n = Math.max(1, Math.ceil(L / 0.75)), st: boolean[] = [];
      for (let k = 0; k <= n; k++) st.push(bad(k / n));
      const out: [number, number, boolean][] = [];
      let u0 = 0;
      for (let k = 0; k < n; k++) {
        if (st[k] === st[k + 1]) continue;
        let ua = k / n, ub = (k + 1) / n;
        for (let it = 0; it < 8; it++) { const um = (ua + ub) / 2; if (bad(um) === st[k]) ua = um; else ub = um; }
        const u = (ua + ub) / 2;
        out.push([u0, u, st[k]]); u0 = u;
      }
      out.push([u0, 1, st[n]]);
      return out.filter(([p, q]) => q - p > 1e-4);
    };
    // 踏切 (道路の上) の区間を線路の距離 s で先に集める。踏切の両側 TAPER m は、バラストと枕木とレールを踏切の高さへなだらかに下げる
    const runs: [number, number, boolean][][] = [];
    const cross: [number, number][] = [];
    for (let i = 0; i < r.n - 1; i++) {
      const rs = split(i), L = r.s[i + 1] - r.s[i];
      runs.push(rs);
      for (const [u0, u1, c] of rs) if (c) {
        const a0 = r.s[i] + u0 * L, a1 = r.s[i] + u1 * L, last = cross[cross.length - 1];
        if (last && a0 - last[1] < 0.05) last[1] = a1; else cross.push([a0, a1]);
      }
    }
    this.railCross = cross;
    const f = (sv: number) => railLevel(cross, sv);
    const top0 = BALLAST_TOP;
    for (let i = 0; i < r.n - 1; i++) {
      const mx = (r.x[i] + r.x[i + 1]) / 2, mz = (r.z[i] + r.z[i + 1]) / 2, b = bucket(mx, mz);
      const L = r.s[i + 1] - r.s[i], s0 = r.s[i];
      // 高さ係数 f が折れる所 (踏切の端から TAPER m) を区間の分け目に足す
      const cuts = (u0: number, u1: number) => {
        const us = [u0, u1];
        for (const [c0, c1] of cross) for (const sv of [c0 - TAPER, c1 + TAPER]) { const u = (sv - s0) / L; if (u > u0 + 1e-4 && u < u1 - 1e-4) us.push(u); }
        return us.sort((x, y) => x - y);
      };
      for (const [u0, u1, crossing] of runs[i]) {
        const us = crossing ? [u0, u1] : cuts(u0, u1);
        for (let k = 0; k < us.length - 1; k++) {
          const ua = us[k], ub = us[k + 1], fa = crossing ? 0 : f(s0 + ua * L), fb = crossing ? 0 : f(s0 + ub * L);
          const ta = top0 * fa, tb = top0 * fb;
          if (!crossing) {
            // バラスト (台形断面)
            b.misc.quad(P(i, ua, -hw, 0), P(i, ua, -hw + 1.2, ta), P(i, ub, -hw + 1.2, tb), P(i, ub, -hw, 0), BAL);
            b.misc.quad(P(i, ua, -hw + 1.2, ta), P(i, ua, hw - 1.2, ta), P(i, ub, hw - 1.2, tb), P(i, ub, -hw + 1.2, tb), BAL);
            b.misc.quad(P(i, ua, hw - 1.2, ta), P(i, ua, hw, 0), P(i, ub, hw, 0), P(i, ub, hw - 1.2, tb), BAL);
            // バラストの端 (踏切の側) の切り口
            if (k === 0 && u0 > 0) b.misc.quad(P(i, ua, -hw + 1.2, ta), P(i, ua, hw - 1.2, ta), P(i, ua, hw - 1.2, 0), P(i, ua, -hw + 1.2, 0), BAL);
            if (k === us.length - 2 && u1 < 1) b.misc.quad(P(i, ub, -hw + 1.2, tb), P(i, ub, hw - 1.2, tb), P(i, ub, hw - 1.2, 0), P(i, ub, -hw + 1.2, 0), BAL);
            // 枕木
            for (let sl = Math.ceil((s0 + ua * L) / R.sleeperSpacing) * R.sleeperSpacing; sl < s0 + ub * L; sl += R.sleeperSpacing) {
              const a0 = (sl - 0.1 - s0) / L, a1 = (sl + 0.1 - s0) / L;
              if (a0 < ua || a1 > ub) continue;
              const ty = top0 * f(sl) + 0.04;
              for (const t of tracks) b.rail.quad(P(i, a0, t - 1.0, ty), P(i, a0, t + 1.0, ty), P(i, a1, t + 1.0, ty), P(i, a1, t - 1.0, ty), SLP);
            }
          }
          // レール: 踏切 (f = 0) では板と同じ高さ、バラストの上 (f = 1) では枕木の上
          for (const t of tracks) for (const g of [-R.gauge / 2, R.gauge / 2]) {
            const o = t + g, w = 0.035;
            const ya0 = 0.055 + fa * (top0 + 0.04 - 0.055), yb0 = 0.055 + fb * (top0 + 0.04 - 0.055);
            const ya1 = 0.07 + fa * (top0 + 0.04 + R.railHeight - 0.07), yb1 = 0.07 + fb * (top0 + 0.04 + R.railHeight - 0.07);
            b.rail.quad(P(i, ua, o - w, ya1), P(i, ua, o + w, ya1), P(i, ub, o + w, yb1), P(i, ub, o - w, yb1), STEEL);
            if (!crossing) for (const e of [-w, w]) b.rail.quad(P(i, ua, o + e, ya0), P(i, ub, o + e, yb0), P(i, ub, o + e, yb1), P(i, ua, o + e, ya1), STEEL);
            // 踏切: レールの内側の溝 (車輪のフランジが通る)
            if (crossing) b.rail.quad(P(i, ua, o - Math.sign(g) * 0.04 - 0.03, 0.062), P(i, ua, o - Math.sign(g) * 0.04 + 0.03, 0.062), P(i, ub, o - Math.sign(g) * 0.04 + 0.03, 0.062), P(i, ub, o - Math.sign(g) * 0.04 - 0.03, 0.062), GROOVE);
          }
        }
      }
    }
    // トンネルの坑口 (両端)
    for (const [i, dir] of [[0, -1], [r.n - 1, 1]] as const) {
      const b = bucket(r.x[i], r.z[i]), y = r.h[i], tx = r.tx[i] * dir, tz = r.tz[i] * dir, nx = -tz, nz = tx;
      const pt = (o: number, dy: number, f: number) => [r.x[i] + nx * o + tx * f, y + dy, r.z[i] + nz * o + tz * f];
      b.misc.quad(pt(-9, -2, 0), pt(9, -2, 0), pt(9, 10, 0), pt(-9, 10, 0), col(0xa9a69e));
      b.misc.quad(pt(-6, 0, -0.05), pt(6, 0, -0.05), pt(6, 7.2, -0.05), pt(-6, 7.2, -0.05), col(0x0a0a0a));
      b.misc.quad(pt(-9.2, 10, 0.4), pt(9.2, 10, 0.4), pt(9.2, 10, -1.2), pt(-9.2, 10, -1.2), col(0x8f8c85));
    }
  }

  /** 建物: チャンクごとに1つのメッシュ */
  private buildBuildings() {
    const bufs = new Map<Chunk, BBuf>();
    // 超高層 (C4): 描画距離の外でも見える (スカイライン)。512 m 四方ごとに 1 つのメッシュ (視錐台で除く)
    const tbufs = new Map<string, BBuf>();
    for (const bd of this.stage.town.buildings) {
      if (!bd.tower) continue;
      const key = `${Math.floor((bd.x0 + bd.x1) / 2 / 512)},${Math.floor((bd.z0 + bd.z1) / 2 / 512)}`;
      let b = tbufs.get(key); if (!b) { b = new BBuf(); b.cell = []; tbufs.set(key, b); }
      addTower(b, bd);
    }
    if (tbufs.size) {
      this.towerMat = towerMaterial(this.buildingMat);
      for (const b of tbufs.values()) {
        const m = new THREE.Mesh(b.geometry(), this.towerMat);
        m.castShadow = true; m.receiveShadow = true;
        this.towers.push(m); this.group.add(m);
      }
    }
    for (const bd of this.stage.town.buildings) {
      if (bd.tower) continue;
      const c = this.chunkAt((bd.x0 + bd.x1) / 2, (bd.z0 + bd.z1) / 2);
      let b = bufs.get(c); if (!b) { b = new BBuf(); bufs.set(c, b); }
      addBuilding(b, bd);
    }
    for (const [c, b] of bufs) {
      if (b.empty) continue;
      const m = new THREE.Mesh(b.geometry(), this.buildingMat);
      m.castShadow = true; m.receiveShadow = true;
      c.group.add(m); c.base.push(m);
    }
    // 電線 (近くだけ)
    const wires = new Map<Chunk, number[]>();
    wireSegments(this.stage.town, (x, z) => { const c = this.chunkAt(x, z); let w = wires.get(c); if (!w) { w = []; wires.set(c, w); } return w; });
    const wmat = new THREE.LineBasicMaterial({ color: 0x2a2a2a });
    for (const [c, w] of wires) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(w, 3));
      const l = new THREE.LineSegments(g, wmat); c.group.add(l); c.detail.push(l);
    }
  }

  /** 川・用水路・溜池の水面と 用水路の構造物 (water-scene.ts) */
  private buildRiver() {
    this.riverMat.side = THREE.DoubleSide;
    const hf = this.stage.terrain.hf;
    const w = buildWaterScene(this.stage, this.riverMat, { mat: this.terrainMat, color: (x, z, out) => { this.groundColor(Ground.Grass, hf.sample(x, z), 0.5, x, z, out); } });
    this.group.add(w.group);
  }

  private buildSea() {
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(30000, 30000).rotateX(-Math.PI / 2), this.seaMat);
    sea.position.y = 0;
    sea.renderOrder = -1;
    this.group.add(sea);
  }

  /** 地図の外の山 (道路なし・粗い)。地図の内側は下げて、細かい地形の下に隠す */
  private buildOuter() {
    // 地図の範囲の まわり 5 km まで (潮見は 15 × 14 km)
    const hf = this.stage.terrain.hf, S = 250, B = this.stage.def.bounds, naturalHeight = this.stage.def.natural;
    const X0 = B.x0 - 5000, X1 = B.x1 + 5000, Z0 = B.z0 - 5000, Z1 = B.z1 + 5000;
    const nx = (X1 - X0) / S + 1, nz = (Z1 - Z0) / S + 1;
    const pos: number[] = [], colr: number[] = [], idx: number[] = [];
    const ins: boolean[] = [];
    const c = new THREE.Color();
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const x = X0 + i * S, z = Z0 + j * S;
      const inside = x > B.x0 && x < B.x1 && z > B.z0 && z < B.z1;
      const onEdge = !inside && x >= B.x0 && x <= B.x1 && z >= B.z0 && z <= B.z1;
      let y = onEdge ? hf.sample(x, z) - 2 : naturalHeight(x, z);
      if (inside) y = hf.sample(x, z) - 40;
      ins.push(inside);
      pos.push(x, y, z);
      if (y < 0) c.copy(PAL.sea); else c.copy(PAL.grass).lerp(PAL.forest, Math.min(1, Math.max(0, (y - 30) / 90)));
      colr.push(c.r, c.g, c.b);
    }
    // 地図の内側は描かない (トンネルの管を横切らないように。内側は細かい地形が覆う)
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i;
      if (ins[k] || ins[k + 1] || ins[k + nx] || ins[k + nx + 1]) continue;
      idx.push(k, k + nx, k + 1, k + 1, k + nx, k + nx + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3));
    g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
    this.group.add(m);
  }

  setDetail(d: Detail) { this.detail = d; }
  setTier(t: Tier) {
    this.setDetail({ drawDist: t.drawDist, nearDist: t.nearDist, detailDist: t.detailDist }); this.props.setRadius(t.detailDist); this.roadside.setRadius(Math.max(250, t.detailDist));
    this.forest.setBudget(FOREST_BUDGET[Math.max(0, TIERS.indexOf(t))] ?? FOREST_BUDGET[3]);
  }
  /** 夜: 窓と店の明かり、街灯・防犯灯と路面の灯りの輪 */
  applyTod(windows: number, lamps: number) {
    this.buildingMat.emissiveIntensity = windows * 0.38;
    if (this.towerMat) this.towerMat.emissiveIntensity = windows * 0.42;
    this.props.setNight(lamps);
    this.crossingScene.setNight(lamps);
    this.trainScene?.setNight(lamps);
    this.railSideScene?.setNight(lamps);
    this.farmScene.setNight(windows, lamps);
    this.roadside.applyTod(lamps);
    this.extras?.setNight(lamps);
  }
  /** トンネルの中の暗さ (world が日差しと空の明るさを落とす) */
  shade(cam: THREE.Vector3) { return this.roadside.shade(cam); }
  /** 描画距離で霧がほぼ濃くなりきるように (地形の切れ目を見せない) */
  fogDensityMin() { return 1.45 / this.detail.drawDist; }
  setEnvMap(env: THREE.Texture | null) {
    this.seaMat.envMap = env; this.seaMat.needsUpdate = true;
    this.riverMat.envMap = env; this.riverMat.needsUpdate = true;
    if (this.towerMat) { this.towerMat.envMap = env; this.towerMat.needsUpdate = true; }
    this.roadside.setEnvMap(env);
    this.extras?.setEnvMap(env);
  }

  /**
   * 毎フレーム: 描画距離・詳細度の切り替え。地形は 近く 4 m / 中間 8 m / 遠く 16 m。
   * 細かい地形は必要になったら作り (1フレーム2つまで)、遠くなったら捨てる
   */
  update(cam: THREE.Vector3, camera?: THREE.Camera, force = false) {
    const D = this.detail;
    const now = performance.now();
    this.forest.update(cam, camera, now);
    this.props.update(cam, now);
    this.extras?.update(cam, now);
    this.crossingScene.update(this.stage.crossings.time);
    this.trainScene?.update(this.stage.trains.trains);
    this.roadside.update(now, cam);
    this.seaNormal.offset.set(now * 0.0000021, now * 0.0000013);
    for (const c of this.chunks) {
      const d = this.dist(c, cam);
      c.group.visible = d < D.drawDist;
      for (const o of c.detail) o.visible = d < D.detailDist;
      const want = d < D.nearDist * 0.45 ? 0 : d < D.nearDist ? 2 : 1;
      const geo = want === 0 ? c.lod0 : want === 2 ? c.lodM : c.lod1;
      if (geo) { if (c.lod !== want) { c.terrain.geometry = geo; c.lod = want; } }
      else if (!this.buildQueue.some((q) => q.c === c && q.lod === want)) this.buildQueue.push({ c, lod: want });
      if (c.lod0 && d > D.nearDist * 0.45 + 300) { c.lod0.dispose(); c.lod0 = null; }
      if (c.lodM && d > D.nearDist + 400) { c.lodM.dispose(); c.lodM = null; }
    }
    this.buildQueue.sort((a, b) => this.dist(a.c, cam) - this.dist(b.c, cam));
    let n = force ? 99 : 2;
    while (n-- > 0 && this.buildQueue.length) {
      const { c, lod } = this.buildQueue.shift()!;
      const d = this.dist(c, cam);
      if (lod === 0 && d < D.nearDist * 0.45 && !c.lod0) { c.lod0 = this.buildTerrain(c.ci, c.cj, 1); c.terrain.geometry = c.lod0; c.lod = 0; }
      else if (lod === 2 && d < D.nearDist && !c.lodM) { c.lodM = this.buildTerrain(c.ci, c.cj, 2); c.terrain.geometry = c.lodM; c.lod = 2; }
    }
  }
  private dist(c: Chunk, cam: THREE.Vector3) {
    return Math.hypot(Math.max(c.x0 - cam.x, 0, cam.x - c.x1), Math.max(c.z0 - cam.z, 0, cam.z - c.z1));
  }

  /** 統計 (デバッグ表示用) */
  stats() {
    let tris = 0, calls = 0;
    for (const c of this.chunks) {
      if (!c.group.visible) continue;
      c.group.traverseVisible((o) => { const m = o as THREE.Mesh; if (m.isMesh) { calls++; tris += (m.geometry.index?.count ?? 0) / 3; } });
    }
    for (const m of this.towers) { calls++; tris += (m.geometry.index?.count ?? 0) / 3; }
    const f = this.forest.stats();
    return { tris: tris + f.tris, calls: calls + f.calls, forest: f };
  }
}

export type { Road };

/** 森の地面に重ねる 木の頭のつぶつぶ (1 枚で 64 m ぶん。明るい頭と 暗いすき間) */
function canopyTexture(aniso: number) {
  const N = 256, c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgb(150,150,150)'; g.fillRect(0, 0, N, N);
  let seed = 11;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 520; i++) {
    const x = rnd() * N, y = rnd() * N, r = 6 + rnd() * 9, v = 175 + rnd() * 80;
    for (const [ox, oy] of [[0, 0], [-N, 0], [N, 0], [0, -N], [0, N]]) {
      const gr = g.createRadialGradient(x + ox - r * 0.25, y + oy - r * 0.3, r * 0.1, x + ox, y + oy, r);
      gr.addColorStop(0, `rgb(${v},${v},${v})`); gr.addColorStop(1, `rgba(${v * 0.55},${v * 0.55},${v * 0.55},0.9)`);
      g.fillStyle = gr; g.beginPath(); g.arc(x + ox, y + oy, r, 0, 6.3); g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = aniso; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 海のさざ波の法線 (つなぎ目のない正弦波の和) */
function seaNormalTexture() {
  const N = 128, c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d')!, img = g.createImageData(N, N);
  const waves = [[3, 1, 0.9, 0.3], [-2, 4, 0.7, 1.1], [5, -3, 0.45, 2.0], [1, 7, 0.35, 0.7], [-7, -2, 0.3, 2.6], [9, 5, 0.2, 1.7], [-4, 11, 0.15, 0.2]];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let dx = 0, dy = 0;
    for (const [kx, ky, a, ph] of waves) { const t = (2 * Math.PI * (kx * x + ky * y)) / N + ph, d = a * Math.cos(t) * 2 * Math.PI / N * 6; dx += d * kx; dy += d * ky; }
    const l = Math.hypot(dx, dy, 1), o = (y * N + x) * 4;
    img.data[o] = (-dx / l * 0.5 + 0.5) * 255; img.data[o + 1] = (-dy / l * 0.5 + 0.5) * 255; img.data[o + 2] = (1 / l * 0.5 + 0.5) * 255; img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(30000 / 36, 30000 / 36);
  return t;
}

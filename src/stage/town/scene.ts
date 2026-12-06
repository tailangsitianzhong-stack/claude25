/**
 * 潮見ステージの描画: 地形 (256 m のチャンク、近くは 4 m・遠くは 16 m の2段階)、道路・区画線・ガードレール、海、外周の山。
 * 道路まわりのメッシュも同じチャンクに分けて、描画距離の外は描かない。
 */
import * as THREE from 'three';
import { groundDetailTexture, roadTexture } from '../../textures';
import { SCALE } from '../scale';
import { Ground } from '../terrain';
import { naturalHeight } from './layout';
import { BBuf, TownProps, addBuilding, buildingMaterial, wireSegments } from './townscape';
import type { TownStage } from './index';
import type { Road } from '../roads';
import type { Scenery } from '../../world';
import type { Tier } from '../../quality';

export interface Detail { drawDist: number; nearDist: number; detailDist: number }

const CH = 64;                     // チャンクの格子数 (×4 m = 256 m)
const LOD1 = 4;                    // 遠景は 16 m 間隔

const col = (hex: number) => new THREE.Color(hex);
const PAL = {
  grass: col(0x6f8f4e), forest: col(0x44643a), rock: col(0x8b8270), sand: col(0xd9c9a0), lot: col(0xb9b2a2),
  river: col(0x7d7a5a), verge: col(0x8a8578), sea: col(0xc8b890), snow: col(0x9a9a8a),
};

class Buf {
  pos: number[] = []; nor: number[] = []; col: number[] = []; uv: number[] = []; idx: number[] = [];
  get count() { return this.pos.length / 3; }
  /** 4点の四角形 (a,b,c,d は反時計回り = 上から見て) */
  quad(a: number[], b: number[], c: number[], d: number[], color: THREE.Color | null, uvs?: number[]) {
    const k = this.count;
    this.pos.push(...a, ...b, ...c, ...d);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (let i = 0; i < 4; i++) this.nor.push(nx, ny, nz);
    if (color) for (let i = 0; i < 4; i++) this.col.push(color.r, color.g, color.b);
    if (uvs) this.uv.push(...uvs);
    this.idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    if (this.col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (this.uv.length) g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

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
  private riverMat: THREE.MeshStandardMaterial;
  private props: TownProps;

  constructor(private stage: TownStage, aniso: number) {
    const hf = stage.terrain.hf;
    const detailTex = groundDetailTexture(aniso);
    this.terrainMat = new THREE.MeshStandardMaterial({ map: detailTex, vertexColors: true, roughness: 0.95, metalness: 0 });
    this.seaMat = new THREE.MeshStandardMaterial({ color: 0x2a5876, roughness: 0.22, metalness: 0.15 });

    // 遠景用の保守的な高さ (道路が遠景の地形に埋もれないように、周り ±8 m の最低値)
    this.nlx = Math.floor((hf.nx - 1) / LOD1) + 1; this.nlz = Math.floor((hf.nz - 1) / LOD1) + 1;
    this.lodMin = new Float32Array(this.nlx * this.nlz);
    for (let j = 0; j < this.nlz; j++) for (let i = 0; i < this.nlx; i++) {
      let m = Infinity;
      for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) {
        const fi = Math.min(hf.nx - 1, Math.max(0, i * LOD1 + a)), fj = Math.min(hf.nz - 1, Math.max(0, j * LOD1 + b));
        m = Math.min(m, hf.h[fj * hf.nx + fi]);
      }
      this.lodMin[j * this.nlx + i] = m;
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
    this.buildBuildings();
    this.buildRiver();
    this.props = new TownProps(stage.town);
    this.group.add(this.props.group);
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
    const pos = new Float32Array((W * H + 2 * (W + H)) * 3), nor = new Float32Array(pos.length), colr = new Float32Array(pos.length), uv = new Float32Array((pos.length / 3) * 2);
    const hAt = (i: number, j: number) => {
      if (step === 1) return hf.h[j * hf.nx + i];
      if (step === LOD1 && i % LOD1 === 0 && j % LOD1 === 0) return this.lodMin[(j / LOD1) * this.nlx + i / LOD1];
      // 粗い格子は周りの最低値 (道路が地形に埋もれないように)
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
      this.groundColor(kind[j * hf.nx + i], hf.h[j * hf.nx + i], Math.hypot(gx, gz), x, z, c);
      colr[v * 3] = c.r; colr[v * 3 + 1] = c.g; colr[v * 3 + 2] = c.b;
      uv[v * 2] = x / 7; uv[v * 2 + 1] = z / 7;
      v++;
    };
    for (let b = 0; b < H; b++) for (let a = 0; a < W; a++) put(xs[a], zs[b], hAt(xs[a], zs[b]));
    const idx: number[] = [];
    for (let b = 0; b < H - 1; b++) for (let a = 0; a < W - 1; a++) {
      const k = b * W + a;
      idx.push(k, k + W, k + 1, k + 1, k + W, k + W + 1);
    }
    // スカート
    const skirt = step === 1 ? 4 : 10;
    const edge = (list: number[], back: boolean) => {
      const s0 = v;
      for (const k of list) { put(xs[k % W], zs[Math.floor(k / W)], pos[k * 3 + 1] - skirt); }
      for (let n = 0; n < list.length - 1; n++) {
        const a = list[n], b2 = list[n + 1], c2 = s0 + n, d2 = s0 + n + 1;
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
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  private groundColor(k: number, h: number, slope: number, x: number, z: number, out: THREE.Color) {
    const n = (Math.sin(x * 0.031 + z * 0.017) + Math.sin(x * 0.013 - z * 0.029)) * 0.04;
    switch (k) {
      case Ground.Sand: out.copy(PAL.sand); break;
      case Ground.Lot: out.copy(PAL.lot); break;
      case Ground.River: out.copy(PAL.river); break;
      case Ground.Verge: out.copy(PAL.verge); break;
      case Ground.Sea: out.copy(PAL.sea); break;
      case Ground.Rock: out.copy(PAL.rock).lerp(PAL.forest, 0.2); break;
      default: out.copy(PAL.grass).lerp(PAL.forest, Math.min(1, Math.max(0, (h - 30) / 90))).lerp(PAL.rock, Math.min(1, Math.max(0, (slope - 0.55) / 0.4)));
    }
    out.multiplyScalar(1 + n);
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
    const WALK = col(0xb3aea4), WHITE = col(0xe8e8e2), YELLOW = col(0xe0a92a), VERGE = col(0x8a8578), CONC = col(0xb4b2aa), CURB = col(0xa8a69e), METAL = col(0xc9ccd0), POST = col(0x8d9196);

    for (const r of net.roads) {
      const lift = r.rank * 0.004;     // 交差点で順位の高い道路が上に見える
      const sec = r.sec, hw = r.hw;
      const P = (i: number, off: number, dy = 0) => [r.x[i] - r.tz[i] * off, r.surfaceH(i, 0, off) + lift + dy, r.z[i] + r.tx[i] * off];
      // 区画線の位置 [offset, 実線?, 色, 種類]
      const lines: { off: number; solid: boolean; color: THREE.Color; dash: number; gap: number }[] = [];
      const carriage = sec.lanesPerSide * sec.laneWidth, inner = sec.median / 2 + sec.innerShoulder;
      const gen = { dash: SCALE.line.dash, gap: SCALE.line.gap }, exp = { dash: SCALE.line.expDash, gap: SCALE.line.expGap };
      for (const s of [-1, 1]) {
        if (sec.edgeLine) lines.push({ off: s * (inner + carriage), solid: true, color: WHITE, ...gen });
        if (sec.median > 0) lines.push({ off: s * inner, solid: true, color: r.type === 'expressway' ? WHITE : YELLOW, ...gen });
        for (let k = 1; k < sec.lanesPerSide; k++) lines.push({ off: s * (inner + k * sec.laneWidth), solid: false, color: WHITE, ...(sec.laneLine === 'expressway' ? exp : gen) });
      }
      if (sec.median === 0 && sec.centerLine !== 'none') lines.push({ off: 0, solid: sec.centerLine === 'yellow', color: sec.centerLine === 'yellow' ? YELLOW : WHITE, ...gen });

      if (r.type === 'railway') { this.buildTrack(r, bucket); continue; }
      const sw = sec.sidewalk, hc = SCALE.curb;
      for (let i = 0; i < r.n - 1; i++) {
        const mx = (r.x[i] + r.x[i + 1]) / 2, mz = (r.z[i] + r.z[i + 1]) / 2;
        const b = bucket(mx, mz);
        const s0 = r.s[i], s1 = r.s[i + 1];
        // 舗装 (UV はメートル / 6)
        b.asphalt.quad(P(i, -hw), P(i, hw), P(i + 1, hw), P(i + 1, -hw), null, [-hw / 6, s0 / 6, hw / 6, s0 / 6, hw / 6, s1 / 6, -hw / 6, s1 / 6]);
        if (sw > 0) {
          // 歩道 (縁石 15 cm)。交差する道路の上では切る
          for (const s of [-1, 1]) {
            const o0 = s * hw, o1 = s * (hw + sw);
            const ex = mx - r.tz[i] * s * (hw + sw / 2), ez = mz + r.tx[i] * s * (hw + sw / 2);
            if (net.onOtherRoad(r, ex, ez, 0.3)) continue;
            const [lo, hi] = s < 0 ? [o1, o0] : [o0, o1];
            b.misc.quad(P(i, lo, hc), P(i, hi, hc), P(i + 1, hi, hc), P(i + 1, lo, hc), WALK);
            if (s < 0) b.misc.quad(P(i + 1, o0, 0), P(i + 1, o0, hc), P(i, o0, hc), P(i, o0, 0), CURB);
            else b.misc.quad(P(i, o0, 0), P(i, o0, hc), P(i + 1, o0, hc), P(i + 1, o0, 0), CURB);
          }
        } else {
          // 路肩の外の砂利帯 (近くだけ描く)
          b.line.quad(P(i, -hw - SCALE.verge, 0.02), P(i, -hw, 0.02), P(i + 1, -hw, 0.02), P(i + 1, -hw - SCALE.verge, 0.02), VERGE);
          b.line.quad(P(i, hw, 0.02), P(i, hw + SCALE.verge, 0.02), P(i + 1, hw + SCALE.verge, 0.02), P(i + 1, hw, 0.02), VERGE);
        }
        // 大通りの中央分離帯 (縁石で囲った帯。M1 で植栽)
        if (r.type === 'avenue') {
          const m = sec.median / 2, hc = SCALE.curb;
          b.misc.quad(P(i, -m, hc), P(i, m, hc), P(i + 1, m, hc), P(i + 1, -m, hc), CURB);
          b.misc.quad(P(i, -m, 0), P(i, -m, hc), P(i + 1, -m, hc), P(i + 1, -m, 0), CURB);
          b.misc.quad(P(i, m, hc), P(i, m, 0), P(i + 1, m, 0), P(i + 1, m, hc), CURB);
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
          if (L.solid) { seg(0, 1); continue; }
          // 破線: 区間 [s0,s1] と重なる線の部分だけ
          const per = L.dash + L.gap;
          for (let d0 = Math.floor(s0 / per) * per; d0 < s1; d0 += per) {
            const a0 = Math.max(s0, d0), a1 = Math.min(s1, d0 + L.dash);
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
    // 橋: 床版 (厚さ 1 m) と高欄
    const BR = SCALE.bridge;
    for (const br of this.stage.town.bridges) {
      const r = br.road, lift = r.rank * 0.004, H = br.half;
      const Pb = (i: number, off: number, dy: number) => [r.x[i] - r.tz[i] * off, r.surfaceH(i, 0, Math.sign(off) * Math.min(Math.abs(off), r.hw)) + lift + dy, r.z[i] + r.tx[i] * off];
      for (let i = br.i0; i < br.i1; i++) {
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
    const BAL = col(0x8a8378), SLP = col(0x9b968c), STEEL = col(0x6e6a66);
    const P = (i: number, u: number, off: number, dy: number) => {
      const j = Math.min(i + 1, r.n - 1);
      const x = r.x[i] + (r.x[j] - r.x[i]) * u, z = r.z[i] + (r.z[j] - r.z[i]) * u;
      return [x - r.tz[i] * off, r.surfaceH(i, u, 0) + lift + dy, z + r.tx[i] * off];
    };
    const tracks = [-R.trackSpacing / 2, R.trackSpacing / 2];
    let acc = 0;
    for (let i = 0; i < r.n - 1; i++) {
      const mx = (r.x[i] + r.x[i + 1]) / 2, mz = (r.z[i] + r.z[i + 1]) / 2, b = bucket(mx, mz);
      const crossing = net.onOtherRoad(r, mx, mz, 0.5);
      const top = crossing ? 0.02 : 0.22, L = r.s[i + 1] - r.s[i];
      if (!crossing) {
        // バラスト (台形断面)
        b.misc.quad(P(i, 0, -hw, 0), P(i, 0, -hw + 1.2, top), P(i + 1, 0, -hw + 1.2, top), P(i + 1, 0, -hw, 0), BAL);
        b.misc.quad(P(i, 0, -hw + 1.2, top), P(i, 0, hw - 1.2, top), P(i + 1, 0, hw - 1.2, top), P(i + 1, 0, -hw + 1.2, top), BAL);
        b.misc.quad(P(i, 0, hw - 1.2, top), P(i, 0, hw, 0), P(i + 1, 0, hw, 0), P(i + 1, 0, hw - 1.2, top), BAL);
        // 枕木
        for (let s = R.sleeperSpacing - acc; s < L; s += R.sleeperSpacing) {
          const u0 = Math.max(0, (s - 0.1) / L), u1 = Math.min(1, (s + 0.1) / L);
          for (const t of tracks) b.rail.quad(P(i, u0, t - 1.0, top + 0.04), P(i, u0, t + 1.0, top + 0.04), P(i, u1, t + 1.0, top + 0.04), P(i, u1, t - 1.0, top + 0.04), SLP);
        }
      }
      acc = (acc + L) % R.sleeperSpacing;
      // レール
      for (const t of tracks) for (const g of [-R.gauge / 2, R.gauge / 2]) {
        const o = t + g, y0 = top + (crossing ? 0 : 0.04), y1 = y0 + (crossing ? 0.01 : R.railHeight), w = 0.035;
        b.rail.quad(P(i, 0, o - w, y1), P(i, 0, o + w, y1), P(i + 1, 0, o + w, y1), P(i + 1, 0, o - w, y1), STEEL);
        if (!crossing) for (const e of [-w, w]) b.rail.quad(P(i, 0, o + e, y0), P(i + 1, 0, o + e, y0), P(i + 1, 0, o + e, y1), P(i, 0, o + e, y1), STEEL);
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
    for (const bd of this.stage.town.buildings) {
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

  /** 川の水面 (下流ほど低い) */
  private buildRiver() {
    const R = this.stage.layout.river, lv = this.stage.terrain.riverLevel, W = 15;
    const pos: number[] = [], idx: number[] = [];
    for (let i = 0; i < R.length; i++) {
      const a = R[Math.max(0, i - 1)], b = R[Math.min(R.length - 1, i + 1)];
      let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      pos.push(R[i][0] + tz * W, lv[i], R[i][1] - tx * W, R[i][0] - tz * W, lv[i], R[i][1] + tx * W);
      if (i) { const k = (i - 1) * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    // 法線を上向きに揃える (向きの判定ミスで裏返らないように)
    const n = g.getAttribute('normal'); for (let k = 0; k < n.count; k++) n.setXYZ(k, 0, 1, 0);
    const m = new THREE.Mesh(g, this.riverMat); m.receiveShadow = true;
    this.riverMat.side = THREE.DoubleSide;
    this.group.add(m);
  }

  private buildSea() {
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(30000, 30000).rotateX(-Math.PI / 2), this.seaMat);
    sea.position.y = 0;
    sea.renderOrder = -1;
    this.group.add(sea);
  }

  /** 地図の外の山 (道路なし・粗い)。地図の内側は下げて、細かい地形の下に隠す */
  private buildOuter() {
    const hf = this.stage.terrain.hf, S = 250, X0 = -7500, X1 = 7500, Z0 = -7000, Z1 = 7000;
    const nx = (X1 - X0) / S + 1, nz = (Z1 - Z0) / S + 1;
    const pos: number[] = [], colr: number[] = [], idx: number[] = [];
    const c = new THREE.Color();
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const x = X0 + i * S, z = Z0 + j * S;
      const inside = x > -2500 && x < 2500 && z > -2000 && z < 2000;
      const onEdge = !inside && x >= -2500 && x <= 2500 && z >= -2000 && z <= 2000;
      let y = onEdge ? hf.sample(x, z) - 2 : naturalHeight(x, z);
      if (inside) y = hf.sample(x, z) - 40;
      pos.push(x, y, z);
      if (y < 0) c.copy(PAL.sea); else c.copy(PAL.grass).lerp(PAL.forest, Math.min(1, Math.max(0, (y - 30) / 90)));
      colr.push(c.r, c.g, c.b);
    }
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const k = j * nx + i; idx.push(k, k + nx, k + 1, k + 1, k + nx, k + nx + 1); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3));
    g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
    this.group.add(m);
  }

  setDetail(d: Detail) { this.detail = d; }
  setTier(t: Tier) { this.setDetail({ drawDist: t.drawDist, nearDist: t.nearDist, detailDist: t.detailDist }); this.props.setRadius(t.detailDist); }
  /** 夜: 窓と店の明かり、街灯・防犯灯と路面の灯りの輪 */
  applyTod(windows: number, lamps: number) {
    this.buildingMat.emissiveIntensity = windows * 0.38;
    this.props.setNight(lamps);
  }
  /** 描画距離で霧がほぼ濃くなりきるように (地形の切れ目を見せない) */
  fogDensityMin() { return 1.45 / this.detail.drawDist; }
  setEnvMap(env: THREE.Texture | null) {
    this.seaMat.envMap = env; this.seaMat.needsUpdate = true;
    this.riverMat.envMap = env; this.riverMat.needsUpdate = true;
  }

  /**
   * 毎フレーム: 描画距離・詳細度の切り替え。地形は 近く 4 m / 中間 8 m / 遠く 16 m。
   * 細かい地形は必要になったら作り (1フレーム2つまで)、遠くなったら捨てる
   */
  update(cam: THREE.Vector3, force = false) {
    const D = this.detail;
    this.props.update(cam, performance.now());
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
    return { tris, calls };
  }
}

export type { Road };

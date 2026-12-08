/**
 * 擁壁 (B) の描画: コンクリートの壁面・天端、掘割の上の 転落防止柵、盛土の上の 高欄、
 * 壁の両側の帯 (抜いた地形の格子を ふさぐ: 道路側は 側溝、外は 天端の舗装)
 */
import * as THREE from 'three';
import type { Heightfield } from '../terrain';
import { RET, type RetWall } from '../retaining';

const C_FACE = 0xb9b5ab, C_CAP = 0xa7a399, C_BAND = 0x9e9b93, C_GUTTER = 0x8c8982, C_RAIL = 0x56655a;

export class RetainingScene {
  readonly group = new THREE.Group();
  readonly tris: number;

  constructor(walls: RetWall[], hf: Heightfield) {
    const pos: number[] = [], col: number[] = [];
    const c = new THREE.Color();
    const tri = (a: number[], b: number[], d: number[], hex: number) => {
      pos.push(...a, ...b, ...d); c.set(hex);
      for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b);
    };
    const quad = (a: number[], b: number[], d: number[], e: number[], hex: number) => { tri(a, b, d, hex); tri(a, d, e, hex); };

    for (const w of walls) {
      const r = w.road, P = w.pts;
      // 点ごとの 外向き (道路から 街へ) の単位ベクトル
      const nrm = P.map((p, k) => { const i = w.i0 + k, dx = p.x - r.x[i], dz = p.z - r.z[i], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; });
      const at = (k: number, o: number, y: number) => [P[k].x + nrm[k][0] * o, y, P[k].z + nrm[k][1] * o];
      const inner = -(w.W - r.hw - 0.2);       // 側溝の帯の 内側の端 (歩道の下へ)
      let postAcc = 0;
      for (let k = 0; k + 1 < P.length; k++) {
        const a = P[k], b = P[k + 1], cut = a.yOut + b.yOut > a.yIn + b.yIn;
        const footA = Math.min(a.yIn, a.yOut) - 0.6, footB = Math.min(b.yIn, b.yOut) - 0.6;
        if (cut) {
          // 掘割: 道路側の面 (壁の線)、天端、外の帯、上の柵
          quad(at(k, 0, footA), at(k + 1, 0, footB), at(k + 1, 0, b.top), at(k, 0, a.top), C_FACE);
          quad(at(k, 0, a.top), at(k + 1, 0, b.top), at(k + 1, RET.thick, b.top), at(k, RET.thick, a.top), C_CAP);
          if (a.over || b.over) {
            // 上を 橋・街の道路が渡る所: 帯は 平らに (床版・舗装の下に隠れる高さ)。抜いた格子を ふさぐ
            const ya = Math.min(a.top, a.yOut) - 0.05, yb = Math.min(b.top, b.yOut) - 0.05;
            quad(at(k, RET.thick, ya), at(k + 1, RET.thick, yb), at(k + 1, RET.band, yb), at(k, RET.band, ya), C_BAND);
          } else {
            quad(at(k, RET.thick, a.top + 0.02), at(k + 1, RET.thick, b.top + 0.02),
              at(k + 1, RET.band, hf.meshSample(at(k + 1, RET.band, 0)[0], at(k + 1, RET.band, 0)[2]) + 0.06),
              at(k, RET.band, hf.meshSample(at(k, RET.band, 0)[0], at(k, RET.band, 0)[2]) + 0.06), C_BAND);
            // 転落防止柵: 横の桟 2 本 (両面)
            const o = RET.thick * 0.5;
            for (const [y0, y1] of [[0.5, 0.58], [RET.rail - 0.08, RET.rail]]) quad(at(k, o, a.top + y0), at(k + 1, o, b.top + y0), at(k + 1, o, b.top + y1), at(k, o, a.top + y1), C_RAIL);
            // 支柱 (2.5 m おき)
            const len = Math.hypot(b.x - a.x, b.z - a.z);
            for (postAcc += len; postAcc >= 2.5; postAcc -= 2.5) {
              const f = 1 - (postAcc - 2.5) / len, f2 = Math.min(1, f + 0.08 / len);
              const lerp = (u: number, y: number) => { const p = at(k, o, y), q = at(k + 1, o, y); return [p[0] + (q[0] - p[0]) * u, y, p[2] + (q[2] - p[2]) * u]; };
              const yb = a.top + (b.top - a.top) * f;
              quad(lerp(f, yb), lerp(f2, yb), lerp(f2, yb + RET.rail), lerp(f, yb + RET.rail), C_RAIL);
            }
          }
        } else {
          // 盛土: 外の面 (壁の線 = 高欄の外面)、高欄の内面と天端、外の帯
          const hA = a.yIn + RET.rail, hB = b.yIn + RET.rail;
          quad(at(k, 0, footA), at(k + 1, 0, footB), at(k + 1, 0, hB), at(k, 0, hA), C_FACE);
          quad(at(k, -RET.thick, a.yIn - 0.1), at(k + 1, -RET.thick, b.yIn - 0.1), at(k + 1, -RET.thick, hB), at(k, -RET.thick, hA), C_FACE);
          quad(at(k, -RET.thick, hA), at(k + 1, -RET.thick, hB), at(k + 1, 0, hB), at(k, 0, hA), C_CAP);
          quad(at(k, 0, a.yOut + 0.06), at(k + 1, 0, b.yOut + 0.06),
            at(k + 1, RET.band, hf.meshSample(at(k + 1, RET.band, 0)[0], at(k + 1, RET.band, 0)[2]) + 0.06),
            at(k, RET.band, hf.meshSample(at(k, RET.band, 0)[0], at(k, RET.band, 0)[2]) + 0.06), C_BAND);
        }
        // 道路側の帯 (側溝。歩道の下から 壁まで)
        const gIn = cut ? 0 : -RET.thick;
        quad(at(k, inner, a.yIn + 0.05), at(k + 1, inner, b.yIn + 0.05), at(k + 1, gIn, b.yIn + 0.05), at(k, gIn, a.yIn + 0.05), C_GUTTER);
      }
      // 壁の両端: 小口 (厚さぶんの 縦の面)
      for (const k of [0, P.length - 1]) {
        const p = P[k], top = p.yOut > p.yIn ? p.top : p.yIn + RET.rail, foot = Math.min(p.yIn, p.yOut) - 0.6, o0 = p.yOut > p.yIn ? 0 : -RET.thick, o1 = p.yOut > p.yIn ? RET.thick : 0;
        quad(at(k, o0, foot), at(k, o1, foot), at(k, o1, top), at(k, o0, top), C_FACE);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    this.tris = pos.length / 9;
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide }));
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }
}

/**
 * 電車の車体 (架空の 通勤形 4 両編成を、日本の車両の寸法で): 先頭車 2 + 中間のモーター車 2。
 * ローカル座標: y = 0 がレールの頭、x が車幅、前が −z。1 両は 20 m (ボギーの間隔 14 m、軸距 2.1 m)。
 * 部品ごとに 3 つの材質のグループ: 0 = 車体 (塗装・屋根・床下、Standard)、1 = 窓 (夜は車内の灯りで光る)、2 = 灯火 (前照灯・尾灯・行先表示)。
 * 実在の形式の名前・ロゴ・帯の配色は使わない。
 */
import * as THREE from 'three';
import { SCALE } from '../scale';
import { Buf } from './buf';

export const CAR = {
  pitch: 20.0, body: 19.7, width: 2.95, roof: 3.66, floor: 0.98, bogie: 7.0, wheelbase: 2.1, wheelR: 0.43,
  consists: 4, wire: 5.2, panto: 5.05,
} as const;

const c = (h: number) => new THREE.Color(h);
const BODY = c(0xdfe3e6), STRIPE = c(0x1a62b0), STRIPE2 = c(0x7cc0ea), DOORC = c(0xc4cacf), DOORLINE = c(0x59606a);
const ROOF = c(0xb9bec3), AC = c(0xcfd3d6), UNDER = c(0x2c2f34), SKIRT = c(0x4a4f56), HOOD = c(0x1d2024), BLACK = c(0x14181c);
const WHITE = c(0xffffff), LAMPW = c(0xfff4d6), LAMPR = c(0xff2c1c), SIGN = c(0xffb25a);

// 断面 (右半分、下から上へ): [x, y]。左は鏡
const SEC: [number, number][] = [[1.32, 0.98], [1.475, 1.15], [1.475, 2.55], [1.44, 3.0], [1.3, 3.38], [0.95, 3.58], [0.5, 3.645], [0, 3.66]];
const HW = 1.475;

type V3 = [number, number, number];

/** 太さのある棒 (2 点の間の 4 角柱、端は閉じない) */
function bar(b: Buf, p: V3, q: V3, t: number, col: THREE.Color) {
  const d = new THREE.Vector3(q[0] - p[0], q[1] - p[1], q[2] - p[2]).normalize();
  const up = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(d, up).normalize().multiplyScalar(t / 2), v = new THREE.Vector3().crossVectors(d, u).normalize().multiplyScalar(t / 2);
  const C: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const pt = (o: V3, a: number, bb: number): V3 => [o[0] + u.x * a + v.x * bb, o[1] + u.y * a + v.y * bb, o[2] + u.z * a + v.z * bb];
  for (let k = 0; k < 4; k++) { const [a1, b1] = C[k], [a2, b2] = C[(k + 1) % 4]; b.quad(pt(p, a1, b1), pt(q, a1, b1), pt(q, a2, b2), pt(p, a2, b2), col); }
}

/** 軸にそろった箱 */
function cube(b: Buf, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, col: THREE.Color) {
  b.box([(x0 + x1) / 2, 0, (z0 + z1) / 2], 0, 1, (z1 - z0) / 2, (x1 - x0) / 2, y0, y1, col);
}

export interface CarGeos { lead: THREE.BufferGeometry; tail: THREE.BufferGeometry; mid: THREE.BufferGeometry; bogie: THREE.BufferGeometry; wheel: THREE.BufferGeometry }

/** 1 つの Buf の三角形を [body, glass, lamp] のグループつきのジオメトリにまとめる */
function merge(parts: Buf[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry(), pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
  let off = 0;
  const groups: { start: number; count: number; materialIndex: number }[] = [];
  parts.forEach((p, m) => {
    pos.push(...p.pos); nor.push(...p.nor); col.push(...p.col);
    const start = idx.length;
    for (const i of p.idx) idx.push(i + off);
    off += p.count;
    groups.push({ start, count: idx.length - start, materialIndex: m });
  });
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  for (const gr of groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  g.computeBoundingSphere();
  return g;
}

const NOSE_Z = -9.85, RAKE = 0.16, NOSE_W = 0.93;

function carBody(head: 'lead' | 'tail' | null, motor: boolean): THREE.BufferGeometry {
  const body = new Buf(), glass = new Buf(), lamp = new Buf();
  const z0 = head ? NOSE_Z : -CAR.body / 2, z1 = CAR.body / 2;
  // --- 車体 (輪切りをつなぐ) ---
  const full = (z: number | ((y: number) => number), w = 1): V3[] => {
    const f = typeof z === 'number' ? () => z : z;
    const r = SEC.map(([x, y]): V3 => [x * w, y, f(y)]);
    const l = SEC.slice().reverse().map(([x, y]): V3 => [-x * w, y, f(y)]);
    return [...r, ...l];
  };
  const rings: V3[][] = [];
  if (head) {
    // 前面 (傾いた平面。上ほど後ろ、幅は絞り、屋根は低く) → 丸みをつなぐ 2 段 → 本体
    const shape = (z: (y: number) => number, w: number, hf: number): V3[] => {
      const ring = full(z, 1);
      for (const p of ring) { if (p[1] > 1.2) p[0] *= w; if (p[1] > 2.9) p[1] = 2.9 + (p[1] - 2.9) * hf; }
      return ring;
    };
    rings.push(shape((y) => NOSE_Z + (y - 0.98) * RAKE, NOSE_W, 0.8), shape(() => -9.3, 0.975, 0.93), shape(() => -8.4, 1, 1), full(z1));
  } else rings.push(full(-CAR.body / 2), full(z1));
  // 側面と屋根 (色は 側面の腰から下だけ少し濃い)
  for (let r = 0; r < rings.length - 1; r++) {
    const A = rings[r], B = rings[r + 1];
    for (let k = 0; k < A.length - 1; k++) body.quad(A[k], B[k], B[k + 1], A[k + 1], k >= 4 && k < SEC.length * 2 - 5 ? BODY : k >= SEC.length - 1 && k <= SEC.length ? ROOF : BODY);
  }
  // 床下の底
  body.quad([-1.32, 0.98, z0 + 0.1], [1.32, 0.98, z0 + 0.1], [1.32, 0.98, z1], [-1.32, 0.98, z1], UNDER);
  // 端の面 (後ろ・中間車の前)
  const cap = (ring: V3[], flip: boolean, col: THREE.Color) => {
    for (let k = 1; k < ring.length - 1; k++) {
      if (flip) body.tri(ring[0], ring[k + 1], ring[k], col); else body.tri(ring[0], ring[k], ring[k + 1], col);
    }
  };
  cap(rings[rings.length - 1], false, BODY);
  if (head) cap(rings[0], true, BODY); else cap(rings[0], true, BODY);

  // --- 側面: 帯・扉・窓 ---
  const wz = (zc: number, w: number) => [zc - w / 2, zc + w / 2] as const;
  const doors = [-6.2, 0, 6.2];
  const slot = (a: number, b: number, n: number) => { const w = 1.4, gap = ((b - a) - n * w) / (n + 1); return Array.from({ length: n }, (_, i) => a + gap * (i + 1) + w * (i + 0.5)); };
  const wins = [...slot(-9.45, -6.85, 1), ...slot(-5.55, -0.65, 3), ...slot(0.65, 5.55, 3), ...slot(6.85, 9.45, 1)];
  for (const sd of [-1, 1]) {
    const X = (o: number) => sd * (HW + o);
    const rect = (buf: Buf, za: number, zb: number, ya: number, yb: number, o: number, col: THREE.Color) => {
      // x = 側面の外 o。法線が外を向く向きに
      if (sd > 0) buf.quad([X(o), ya, zb], [X(o), ya, za], [X(o), yb, za], [X(o), yb, zb], col);
      else buf.quad([X(o), ya, za], [X(o), ya, zb], [X(o), yb, zb], [X(o), yb, za], col);
    };
    // 帯 (先頭車は 前面の下まで)
    const sa = head === 'lead' || head === 'tail' ? NOSE_Z + 1.3 : z0;
    rect(body, sa, z1, 1.30, 1.56, 0.006, STRIPE);
    rect(body, sa, z1, 1.60, 1.66, 0.006, STRIPE2);
    for (const dz of doors) {
      const [a, b] = wz(dz, 1.3);
      rect(body, a, b, 1.08, 2.95, 0.012, DOORC);
      rect(body, dz - 0.015, dz + 0.015, 1.08, 2.95, 0.014, DOORLINE);
      for (const lz of [dz - 0.36, dz + 0.36]) { const [wa, wb] = wz(lz, 0.46); rect(glass, wa, wb, 1.72, 2.75, 0.02, WHITE); }
    }
    for (const wzc of wins) { const [a, b] = wz(wzc, 1.4); rect(glass, a, b, 1.66, 2.72, 0.014, WHITE); }
    // 窓の上のレール (雨どい) の細い影
    rect(body, sa, z1, 2.97, 3.01, 0.004, ROOF);
  }

  // --- 幌 (車両の端のつなぎ) ---
  const hz = [[z1, z1 + 0.18]];
  if (!head) hz.push([-CAR.body / 2 - 0.18, -CAR.body / 2]);
  for (const [a, b] of hz) cube(body, -1.0, 1.0, 1.25, 2.8, a, b, HOOD);

  // --- 先頭の面 ---
  if (head) {
    const f = (y: number) => NOSE_Z + (y - 0.98) * RAKE - 0.006;
    const fy = (x: number, y: number, o = 0.004): V3 => [x, y, f(y) - o * 4];
    // 前面ガラス (黒い縁つき) と 貫通扉
    body.quad(fy(-1.0, 1.95), fy(1.0, 1.95), fy(0.96, 3.12), fy(-0.96, 3.12), BLACK);
    // 面は前を向く (−z): 反時計回りで外向き
    body.quad(fy(-0.35, 1.2, 0.01), fy(0.35, 1.2, 0.01), fy(0.35, 3.0, 0.01), fy(-0.35, 3.0, 0.01), DOORC);   // 非常用の扉 (前面ガラスの上に重ねる枠のため幅を細く)
    body.quad(fy(-0.33, 1.45, 0.016), fy(0.33, 1.45, 0.016), fy(0.33, 2.95, 0.016), fy(-0.33, 2.95, 0.016), BLACK);
    // 前面の帯
    body.quad(fy(1.4, 1.3, 0.02), fy(-1.4, 1.3, 0.02), fy(-1.4, 1.56, 0.02), fy(1.4, 1.56, 0.02), STRIPE);
    // 行先表示 (窓の上) と 灯火
    const L = lamp, tailSide = head === 'tail';
    L.quad(fy(0.7, 3.2, 0.01), fy(-0.7, 3.2, 0.01), fy(-0.7, 3.42, 0.012), fy(0.7, 3.42, 0.012), SIGN);
    for (const sx of [-1, 1]) {
      const x = sx * 1.12;
      L.quad(fy(x + 0.15, 1.0, 0.012), fy(x - 0.15, 1.0, 0.012), fy(x - 0.15, 1.2, 0.012), fy(x + 0.15, 1.2, 0.012), tailSide ? LAMPR : LAMPW);
      L.quad(fy(x + 0.12, 3.18, 0.01), fy(x - 0.12, 3.18, 0.01), fy(x - 0.12, 3.32, 0.01), fy(x + 0.12, 3.32, 0.01), tailSide ? LAMPR : LAMPW);
    }
  }

  // --- 屋根: 冷房装置・アンテナ・パンタグラフ ---
  for (const zc of [-4.6, 4.6]) {
    cube(body, -0.65, 0.65, 3.55, 3.93, zc - 1.8, zc + 1.8, AC);
    cube(body, -0.5, 0.5, 3.93, 3.96, zc - 1.7, zc + 1.7, ROOF);
  }
  cube(body, -0.1, 0.1, 3.6, 3.76, 8.3, 8.6, ROOF);
  if (motor) {
    // 碍子と台枠 → 下の腕 → 上の腕 → すり板
    const zb = 1.4;
    for (const sx of [-0.55, 0.55]) cube(body, sx - 0.07, sx + 0.07, 3.6, 3.82, zb - 0.9, zb - 0.6, c(0xd6d0c0)), cube(body, sx - 0.07, sx + 0.07, 3.6, 3.82, zb + 0.6, zb + 0.9, c(0xd6d0c0));
    cube(body, -0.62, 0.62, 3.82, 3.88, zb - 1.0, zb + 1.0, SKIRT);
    const knee: V3 = [0, 4.75, zb + 0.15], head2: V3 = [0, CAR.panto, zb - 0.55];
    bar(body, [0, 3.88, zb + 0.9], knee, 0.07, SKIRT);
    bar(body, knee, head2, 0.06, SKIRT);
    bar(body, [0, 3.88, zb + 0.95], [0, 4.4, zb + 0.95], 0.04, SKIRT);
    cube(body, -0.95, 0.95, CAR.panto - 0.04, CAR.panto + 0.03, zb - 0.62, zb - 0.48, c(0x3a3a3a));
    cube(body, -0.7, 0.7, CAR.panto + 0.03, CAR.panto + 0.06, zb - 0.58, zb - 0.52, c(0x222222));
  }

  // --- 床下の機器 ---
  const sz0 = head ? -7.6 : -8.6;
  cube(body, -1.05, 1.05, 0.5, 0.97, sz0 + 1.0, sz0 + 4.6, UNDER);
  cube(body, -1.0, 1.0, 0.55, 0.97, 1.4, 4.2, UNDER);
  cube(body, -0.9, 0.9, 0.6, 0.97, 5.6, 7.0, UNDER);
  cube(body, -1.33, 1.33, 0.7, 0.98, -9.3, 9.3, SKIRT);
  // 先頭の排障器 (スカート)
  if (head) cube(body, -1.2, 1.2, 0.3, 0.78, NOSE_Z + 0.02, NOSE_Z + 0.5, SKIRT);

  return merge([body, glass, lamp]);
}

/** 台車: 枠・軸箱・牽引装置。車輪は別 (回すため) */
function bogieGeo(): THREE.BufferGeometry {
  const b = new Buf(), F = c(0x2b2d31), M = c(0x3b3e44);
  const hz = CAR.wheelbase / 2;
  for (const sx of [-1, 1]) {
    cube(b, sx * 0.95 - 0.07, sx * 0.95 + 0.07, 0.42, 0.62, -hz - 0.2, hz + 0.2, F);
    for (const sz of [-1, 1]) cube(b, sx * 0.72 - 0.16, sx * 0.72 + 0.16, 0.3, 0.55, sz * hz - 0.14, sz * hz + 0.14, M);
  }
  cube(b, -0.95, 0.95, 0.45, 0.6, -0.12, 0.12, F);
  cube(b, -0.34, 0.34, 0.34, 0.62, -0.7, -0.3, M);   // 主電動機 (付属車も同じ形で省略)
  cube(b, -0.34, 0.34, 0.34, 0.62, 0.3, 0.7, M);
  return merge([b, new Buf(), new Buf()]);
}

/** 輪軸 (車輪 2 + 車軸): x 軸まわりに回す。中心が軸 */
function wheelGeo(): THREE.BufferGeometry {
  const b = new Buf(), R = CAR.wheelR, N = 14, G = SCALE.rail.gauge, A = c(0x4a4d52), B = c(0x62666c), AX = c(0x35373b);
  const ring = (x: number, r: number, col: (k: number) => THREE.Color, w: number) => {
    for (let k = 0; k < N; k++) {
      const a0 = (k / N) * Math.PI * 2, a1 = ((k + 1) / N) * Math.PI * 2;
      const p = (a: number, xx: number): V3 => [xx, Math.sin(a) * r, Math.cos(a) * r];
      b.quad(p(a0, x - w / 2), p(a1, x - w / 2), p(a1, x + w / 2), p(a0, x + w / 2), col(k));
    }
  };
  for (const sx of [-1, 1]) {
    const x = sx * G / 2;
    ring(x, R, (k) => (k % 2 ? A : B), 0.13);
    ring(x - sx * 0.05, R + 0.025, () => A, 0.03);   // フランジ
    // 側面のディスク (回りがわかる模様: 色が半分ずつ)
    for (let k = 0; k < N; k++) {
      const a0 = (k / N) * Math.PI * 2, a1 = ((k + 1) / N) * Math.PI * 2, xx = x + sx * 0.067;
      b.tri([xx, 0, 0], [xx, Math.sin(a0) * R, Math.cos(a0) * R], [xx, Math.sin(a1) * R, Math.cos(a1) * R], k < N / 2 ? B : A);
    }
  }
  const ax = (x0: number, x1: number) => { for (let k = 0; k < 6; k++) { const a0 = (k / 6) * Math.PI * 2, a1 = ((k + 1) / 6) * Math.PI * 2, r = 0.07; const p = (a: number, xx: number): V3 => [xx, Math.sin(a) * r, Math.cos(a) * r]; b.quad(p(a0, x0), p(a1, x0), p(a1, x1), p(a0, x1), AX); } };
  ax(-G / 2 - 0.35, G / 2 + 0.35);
  return merge([b, new Buf(), new Buf()]);
}

export function buildTrainGeos(): CarGeos {
  return { lead: carBody('lead', false), tail: carBody('tail', false), mid: carBody(null, true), bogie: bogieGeo(), wheel: wheelGeo() };
}

export function trainMaterials() {
  const body = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0, side: THREE.DoubleSide });
  const glass = new THREE.MeshBasicMaterial({ vertexColors: true, color: 0x2b3a49, side: THREE.DoubleSide });
  const lamp = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, side: THREE.DoubleSide });
  const metal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.4, side: THREE.DoubleSide });
  return { body, glass, lamp, metal };
}

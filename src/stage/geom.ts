/** 線形の幾何ユーティリティ (three.js に依存しない。ツールからも使う) */
export type P2 = [number, number];

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const sstep = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 折れ線を等間隔に取り直す。始点と終点はそのまま残す */
export function resample(pts: P2[], step: number): P2[] {
  const out: P2[] = [[pts[0][0], pts[0][1]]];
  let acc = step;
  for (let i = 1; i < pts.length; i++) {
    let ax = pts[i - 1][0], az = pts[i - 1][1];
    const bx = pts[i][0], bz = pts[i][1];
    let seg = Math.hypot(bx - ax, bz - az);
    while (seg >= acc) {
      const t = acc / seg; ax += (bx - ax) * t; az += (bz - az) * t;
      out.push([ax, az]); seg -= acc; acc = step;
    }
    acc -= seg;
  }
  const last = pts[pts.length - 1], tail = out[out.length - 1];
  const d = Math.hypot(last[0] - tail[0], last[1] - tail[1]);
  if (d < step * 0.35 && out.length > 1) out[out.length - 1] = [last[0], last[1]];
  else if (d > 1e-6) out.push([last[0], last[1]]);
  return out;
}

/** 制御点を通る中心化 Catmull-Rom 曲線を step [m] 間隔で */
export function catmull(P: P2[], step: number): P2[] {
  const out: P2[] = [];
  const q = [P[0], ...P, P[P.length - 1]];
  for (let i = 1; i < q.length - 2; i++) {
    const p0 = q[i - 1], p1 = q[i], p2 = q[i + 1], p3 = q[i + 2];
    const d1 = Math.sqrt(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1);
    const d2 = Math.sqrt(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1);
    const d3 = Math.sqrt(Math.hypot(p3[0] - p2[0], p3[1] - p2[1]) || 1);
    const n = Math.max(8, Math.round(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 2));
    for (let k = 0; k < n; k++) {
      const t = k / n, r: P2 = [0, 0];
      for (let a = 0; a < 2; a++) {
        const m1 = (p1[a] - p0[a]) / d1 - (p2[a] - p0[a]) / (d1 + d2) + (p2[a] - p1[a]) / d2;
        const m2 = (p2[a] - p1[a]) / d2 - (p3[a] - p1[a]) / (d2 + d3) + (p3[a] - p2[a]) / d3;
        const c1 = m1 * d2, c2 = -3 * p1[a] + 3 * p2[a] - 2 * m1 * d2 - m2 * d2, c3 = 2 * p1[a] - 2 * p2[a] + m1 * d2 + m2 * d2;
        r[a] = p1[a] + c1 * t + c2 * t * t + c3 * t * t * t;
      }
      out.push(r);
    }
  }
  out.push([P[P.length - 1][0], P[P.length - 1][1]]);
  return resample(out, step);
}

/**
 * 「直線 / 円弧」の組み合わせで線形を作る (タートル)。
 * prims: ['S', 長さ, 勾配%] または ['C', 半径, 角度(度, +=左... 進行方向の回転), 勾配%]
 */
export type Prim = ['S', number, number] | ['C', number, number, number];
export function turtle(x: number, z: number, th: number, prims: Prim[], step: number) {
  const pts: P2[] = [[x, z]], hs = [0];
  for (const p of prims) {
    const len = p[0] === 'S' ? p[1] : (Math.abs(p[2]) * Math.PI / 180) * p[1];
    const n = Math.max(1, Math.round(len / step)), ds = len / n;
    const dth = p[0] === 'S' ? 0 : (p[2] * Math.PI / 180) / n;
    const g = p[0] === 'S' ? p[2] : p[3];
    for (let i = 0; i < n; i++) {
      th += dth / 2; x += Math.cos(th) * ds; z += Math.sin(th) * ds; th += dth / 2;
      pts.push([x, z]); hs.push(hs[hs.length - 1] + (g / 100) * ds);
    }
  }
  return { pts, hs, th };
}
export const primLength = (prims: Prim[]) => prims.reduce((q, p) => q + (p[0] === 'S' ? p[1] : (Math.abs(p[2]) * Math.PI / 180) * p[1]), 0);

export function cumLength(pts: P2[]) {
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return s;
}

/** 最小曲率半径 (win [m] 離れた3点の外接円) */
export function minRadius(pts: P2[], win = 14) {
  const st = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) || 1, k = Math.max(1, Math.round(win / st));
  let best = Infinity, at = 0;
  for (let i = k; i < pts.length - k; i++) {
    const a = pts[i - k], b = pts[i], c = pts[i + k];
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
    const R = area2 < 1e-6 ? Infinity : (ab * bc * ca) / (2 * area2);
    if (R < best) { best = R; at = i; }
  }
  return { R: best, at };
}

/** 最大勾配 [%] (win [m] の区間平均) */
export function maxGrade(hs: ArrayLike<number>, cum: ArrayLike<number>, win = 50) {
  let mx = 0, at = 0, j = 0;
  for (let i = 0; i < hs.length; i++) {
    while (j < i && cum[i] - cum[j] > win) j++;
    if (j > 0 && cum[i] - cum[j - 1] >= win) {
      const g = Math.abs(hs[i] - hs[j - 1]) / (cum[i] - cum[j - 1]) * 100;
      if (g > mx) { mx = g; at = i; }
    }
  }
  return { grade: mx, at };
}

/** 等間隔の配列の移動平均 (端は窓を左右対称に縮める) */
export function movingAverage(v: number[], half: number) {
  const n = v.length, pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + v[i];
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = Math.min(half, i, n - 1 - i);
    out.push((pre[i + k + 1] - pre[i - k]) / (2 * k + 1));
  }
  return out;
}

/** 点と線分の距離 (t は線分上の位置 0..1、side は右側が +) */
export function segProject(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1e-9;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1);
  const cx = ax + dx * t, cz = az + dz * t;
  // 進行方向 (dx,dz) に対する右 = (-dz, dx)
  const side = (px - ax) * -dz + (pz - az) * dx;
  return { t, d: Math.hypot(px - cx, pz - cz), side: side >= 0 ? 1 : -1 };
}

/** 折れ線までの距離 */
export function distToLine(pts: P2[], x: number, z: number) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.min(a[0], b[0]) - best > x || Math.max(a[0], b[0]) + best < x || Math.min(a[1], b[1]) - best > z || Math.max(a[1], b[1]) + best < z) continue;
    best = Math.min(best, segProject(x, z, a[0], a[1], b[0], b[1]).d);
  }
  return best;
}

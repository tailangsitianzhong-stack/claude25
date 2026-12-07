/**
 * 南の水 (F1) と 潮見川 の描画: 川・用水路・溜池の水面、用水路のコンクリート (台形の断面・縁の管理道・堰の段)、
 * 暗渠の口、水門、中洲へ渡る小さな橋、中洲の祠と鳥居。
 * 水面は 1 つ (川の材質)、構造物は 1 つ (頂点色) のメッシュにまとめる。
 */
import * as THREE from 'three';
import { Buf } from './buf';
import { WATER_SPEC, isChannel, type WaterLine } from '../terrain';
import { BANK_H, BANK_W, channelActive, inAnyPond } from './water';
import { distToLine } from '../geom';
import type { TownStage } from './index';
import type { Waterway } from './layout';

const col = (h: number) => new THREE.Color(h);
const C = {
  concrete: col(0x9c998f), wet: col(0x6f6c63), apron: col(0x8e8878), foam: col(0xdfe7e6),
  dark: col(0x1c1d1e), steel: col(0x55606a), red: col(0xb5452e), wood: col(0x6e5038), stone: col(0x8d8a82), roof: col(0x3b3a38),
};

/** 水面の段の幅: 堰の泡を 下の水面に 少し載せる長さ [m] */
const FOAM_LEN = 1.6;


/** bank: 土手を 地形と同じ材質・色で描く (色は (x, z) から) */
export function buildWaterScene(stage: TownStage, waterMat: THREE.Material, bank: { mat: THREE.Material; color: (x: number, z: number, out: THREE.Color) => void }) {
  const L = stage.layout, T = stage.terrain, hf = T.hf;
  const water = new Buf(), st = new Buf(), bk = new Buf();
  const bc = new THREE.Color();
  /** 上を向く四角形 (頂点の順は 自動で そろえる)、地形と同じ色と UV */
  const bankQuad = (a: number[], b: number[], c: number[], d: number[]) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    const ny = uz * vx - ux * vz;
    const q = ny >= 0 ? [a, b, c, d] : [a, d, c, b];
    const k = bk.count;
    bk.quad(q[0], q[1], q[2], q[3], null, q.flatMap((p) => [p[0] / 7, p[2] / 7]));
    for (let n = 0; n < 4; n++) { bank.color(q[n][0], q[n][2], bc); bk.col.push(bc.r, bc.g, bc.b); }
    void k;
  };
  const byId = new Map(L.waterways.map((w, n) => [w.id, n] as const));

  L.waterways.forEach((ww, n) => {
    const line = T.water[n], R = ww.pts, sp = WATER_SPEC[ww.kind];
    const nrm = normals(R);
    if (!isChannel(ww.kind)) {
      // 川: 中心線に沿った 幅 hw×2 の帯 (下流ほど低い)
      const lv = line.levels, W = sp.hw;
      for (let i = 1; i < R.length; i++) {
        const a = i - 1, [ax, az] = nrm[a], [bx, bz] = nrm[i];
        water.quad([R[a][0] - ax * W, lv[a], R[a][1] - az * W], [R[a][0] + ax * W, lv[a], R[a][1] + az * W], [R[i][0] + bx * W, lv[i], R[i][1] + bz * W], [R[i][0] - bx * W, lv[i], R[i][1] - bz * W], null);
      }
      return;
    }
    channel(ww, line, nrm);
  });

  /** この用水路へ流れ込む 用水路: 合流点 at (区間の真ん中)・その少し上流 back・近い点 k・子の底の高さ bed・区間の真ん中からの距離 half */
  function channelInlets(ww: Waterway) {
    const out: { at: [number, number]; back: [number, number]; k: number; bed: number; half: number }[] = [];
    L.waterways.forEach((c, n) => {
      if (!c.into || c.into.id !== ww.id || !isChannel(c.kind)) return;
      const csp = WATER_SPEC[c.kind], cl = T.water[n];
      out.push({ at: c.pts[c.pts.length - 1], back: c.pts[Math.max(0, c.pts.length - 3)], k: c.into.k, bed: cl.levels[cl.levels.length - 1] - csp.depth, half: 3.2 });   // 合流点を 真ん中に含む 区間 1 つ
    });
    return out;
  }

  function channel(ww: Waterway, line: WaterLine, nrm: [number, number][]) {
    const sp = WATER_SPEC[ww.kind], lev = line.levels, b = sp.b, t = sp.t, ap = sp.apron;
    // 分かれる元・流れ込む先の 水の中・暗渠・溜池の中は 描かない (水門・合流・暗渠の口で隠す)
    const from = ww.from ? L.waterways[byId.get(ww.from.id)!] : null, into = ww.into ? L.waterways[byId.get(ww.into.id)!] : null;
    const act = channelActive(L, T, byId.get(ww.id)!);
    // 用水路へ流れ込む所: 最後の区間を 相手の縁 (合流口) まで ちょうど伸ばす
    let R = ww.pts;
    if (into && isChannel(into.kind)) {
      const a = act.lastIndexOf(true), m = a + 1, edge = WATER_SPEC[into.kind].t - 0.05;
      if (a >= 0 && m < R.length && !line.under[m]) {
        let lo = 0, hi = 1;
        const at = (u: number): [number, number] => [R[a][0] + (R[m][0] - R[a][0]) * u, R[a][1] + (R[m][1] - R[a][1]) * u];
        for (let it = 0; it < 30; it++) { const u = (lo + hi) / 2, p = at(u); if (distToLine(into.pts, p[0], p[1]) > edge) lo = u; else hi = u; }
        R = R.slice(); R[m] = at(lo); act[m] = true;
        // 合流口から 相手の水の中まで 水面だけ (この水路の終わりの水面で)
        const e = ww.pts[ww.pts.length - 1], y = lev[a], hw = b + 0.4;
        let tx = e[0] - R[m][0], tz = e[1] - R[m][1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
        water.quad([R[m][0] - tz * hw, y, R[m][1] + tx * hw], [R[m][0] + tz * hw, y, R[m][1] - tx * hw], [e[0] + tz * hw, y, e[1] - tx * hw], [e[0] - tz * hw, y, e[1] + tx * hw], null);
      }
    }
    const inPond = (p: [number, number]) => inAnyPond(L, p[0], p[1]);
    const P = (i: number, off: number, y: number) => [R[i][0] + nrm[i][0] * off, y, R[i][1] + nrm[i][1] * off];
    const O = [-(t + ap), -t, -b, b, t, t + ap];
    const prof = (bed: number, crest: number) => O.map((o) => (Math.abs(o) <= b ? bed : crest));
    // 合流口: ほかの用水路 (子) が この水路へ流れ込む所は、その側の 斜面を 子の底の高さまで下げ、管理道と土手を 開ける
    const opens = channelInlets(ww).map((o) => ({ ...o, side: Math.sign((o.back[0] - o.at[0]) * nrm[o.k][0] + (o.back[1] - o.at[1]) * nrm[o.k][1]) || 1 }));
    // 分かれる元 (川) から 水門までの 取水口: 水面だけ (始まりの水面で)
    if (from && !isChannel(from.kind)) {
      let f = 0; while (f < R.length - 1 && !act[f] && !line.under[f]) f++;
      const y = lev[0], hw = b + 0.6;
      for (let s = 0; s < f; s++) water.quad(P(s, -hw, y), P(s, hw, y), P(s + 1, hw, y), P(s + 1, -hw, y), null);
    }
    for (let s = 0; s < R.length - 1; s++) {
      const i = s, j = s + 1;
      if (!act[i] || !act[j]) continue;
      const bed = lev[s] - sp.depth, Yi = prof(bed, line.crest[i]), Yj = prof(bed, line.crest[j]);
      const mx = (R[i][0] + R[j][0]) / 2, mz = (R[i][1] + R[j][1]) / 2;
      const op = opens.find((o) => Math.hypot(o.at[0] - mx, o.at[1] - mz) < o.half);
      if (op) for (const Y of [Yi, Yj]) for (let q = 0; q < O.length; q++) if (Math.sign(O[q]) === op.side && Math.abs(O[q]) >= t - 1e-6) Y[q] = Math.min(Y[q], op.bed);
      for (let q = 0; q < O.length - 1; q++) {
        const apronQ = q === 0 || q === O.length - 2;
        if (op && apronQ && Math.sign(O[q] + O[q + 1]) === op.side) continue;
        const c = apronQ ? C.apron : q === 2 ? C.wet : C.concrete;
        st.quad(P(i, O[q], Yi[q]), P(i, O[q + 1], Yi[q + 1]), P(j, O[q + 1], Yj[q + 1]), P(j, O[q], Yj[q]), c);
      }
      // 管理道の外の 土手 (下の地面との すき間を隠す)
      for (const e of [0, O.length - 1]) {
        if (op && Math.sign(O[e]) === op.side) continue;
        const o2 = O[e] + Math.sign(O[e]) * BANK_W;
        bankQuad(P(i, O[e], Yi[e]), P(j, O[e], Yj[e]), P(j, o2, Yj[e] - BANK_H), P(i, o2, Yi[e] - BANK_H));
      }
      // 水面: 台形の中で 水面の高さの幅
      const wh = (cr: number) => b + (t - b) * Math.min(1, sp.depth / Math.max(0.01, cr - bed));
      const wi = wh(line.crest[i]), wj = wh(line.crest[j]), y = lev[s];
      water.quad(P(i, -wi, y), P(i, wi, y), P(j, wj, y), P(j, -wj, y), null);
      // 堰: 次の区間が低い → 段の面 (コンクリート) と 落ちる水 (白)
      if (j < R.length - 1 && act[j + 1] && lev[j] < lev[s] - 1e-6) {
        const bed2 = lev[j] - sp.depth, cr = line.crest[j], up = prof(bed, cr), lo = prof(bed2, cr);
        for (let q = 1; q < O.length - 2; q++) st.quad(P(j, O[q], lo[q]), P(j, O[q + 1], lo[q + 1]), P(j, O[q + 1], up[q + 1]), P(j, O[q], up[q]), C.wet);
        const fw = wh(cr), tx = -nrm[j][1], tz = nrm[j][0], dir = Math.sign((R[j + 1][0] - R[j][0]) * tx + (R[j + 1][1] - R[j][1]) * tz) || 1;
        const Q = (off: number, yy: number, f: number) => { const p = P(j, off, yy); return [p[0] + tx * dir * f, yy, p[2] + tz * dir * f]; };
        st.quad(Q(-fw, lev[j] + 0.02, 0.05), Q(fw, lev[j] + 0.02, 0.05), Q(fw, y + 0.03, 0.05), Q(-fw, y + 0.03, 0.05), C.foam);
        st.quad(Q(-fw, lev[j] + 0.02, 0.05), Q(fw, lev[j] + 0.02, 0.05), Q(fw * 0.9, lev[j] + 0.02, FOAM_LEN), Q(-fw * 0.9, lev[j] + 0.02, FOAM_LEN), C.foam);
      }
    }
    // 区間の端 (暗渠の口・水門・合流): 縁から 底まで の壁
    for (let i = 0; i < R.length; i++) {
      const a = act[i];
      const endStart = a && (i === 0 || !act[i - 1]), endStop = a && (i === R.length - 1 || !act[i + 1]);
      if (!endStart && !endStop) continue;
      const k = endStart ? i : i, sgn = endStart ? -1 : 1;
      const s = endStart ? i : Math.max(0, i - 1), bed = lev[s] - sp.depth, cr = line.crest[k];
      const nb = endStart ? Math.min(R.length - 1, i + 1) : Math.max(0, i - 1);
      let tx = R[k][0] - R[nb][0], tz = R[k][1] - R[nb][1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      const c = [R[k][0] + tx * 0.25, 0, R[k][1] + tz * 0.25];
      const isCulvert = (endStart && i > 0 && line.under[i - 1]) || (endStop && i < R.length - 1 && line.under[i + 1]);
      const isGate = endStart && i < R.length / 2 && !!from;
      if (isCulvert) {
        // 暗渠の口: 壁 + 黒い四角
        st.box(c, tx, tz, 0.25, t + 0.6, bed - 0.3, cr + 0.25, C.concrete);
        st.box([c[0] - tx * 0.06, 0, c[2] - tz * 0.06], tx, tz, 0.25, b + 0.5, bed, lev[s] + 0.45, C.dark);
      } else if (isGate) {
        gate(c, tx, tz, bed, cr, lev[s], t);
      } else if (sgn > 0 && into && isChannel(into.kind)) {
        // 用水路への合流: 合流口 (相手の斜面を下げた所) に そのまま つながる
      } else if (sgn > 0 && (into || (i < R.length - 1 && inPond(R[i + 1])))) {
        // 流れ込み: 小さな段
        st.box(c, tx, tz, 0.2, t + 0.3, bed - 0.3, lev[s] + 0.05, C.wet);
      } else {
        st.box(c, tx, tz, 0.25, t + 0.6, bed - 0.3, cr + 0.25, C.concrete);
      }
    }
  }

  /** 水門: 両側の柱、上の桁と歩み板、鋼の扉 (上げてある) */
  function gate(c: number[], tx: number, tz: number, bed: number, crest: number, lvl: number, t: number) {
    const nx = -tz, nz = tx, top = crest + 2.2;
    for (const sd of [-1, 1]) st.box([c[0] + nx * sd * (t + 0.35), 0, c[2] + nz * sd * (t + 0.35)], tx, tz, 0.45, 0.35, bed - 0.3, top, C.concrete);
    st.box(c, tx, tz, 0.5, t + 0.7, top - 0.5, top, C.concrete);
    // 扉は 上げてある (水は下を通る)
    st.box([c[0] - tx * 0.15, 0, c[2] - tz * 0.15], tx, tz, 0.06, t - 0.05, lvl + 0.35, crest + 1.2, C.steel);
    // 扉を上げる 柱と ハンドル台
    for (const sd of [-0.5, 0.5]) st.box([c[0] + nx * sd * t, 0, c[2] + nz * sd * t], tx, tz, 0.08, 0.08, top, top + 1.1, C.steel);
    st.box(c, tx, tz, 0.15, t * 0.6, top + 1.1, top + 1.3, C.steel);
    // 歩み板と 手すり
    st.box([c[0] + tx * 0.9, 0, c[2] + tz * 0.9], tx, tz, 0.5, t + 0.7, crest + 0.1, crest + 0.25, C.concrete);
    for (const sd of [-1, 1]) st.box([c[0] + tx * (0.9 + sd * 0.45), 0, c[2] + tz * (0.9 + sd * 0.45)], tx, tz, 0.03, t + 0.7, crest + 1.05, crest + 1.12, C.steel);
  }

  // ---- 溜池: 楕円の水面 ----
  L.ponds.forEach((p, n) => {
    const lvl = T.pondLevel[n], N = 56, c = Math.cos(p.rot), s = Math.sin(p.rot), k = 1.08;
    const pt = (a: number) => { const u = Math.cos(a) * p.rx * k, v = Math.sin(a) * p.rz * k; return [p.x + u * c - v * s, lvl, p.z + u * s + v * c]; };
    for (let q = 0; q < N; q++) water.tri([p.x, lvl, p.z], pt(((q + 1) / N) * Math.PI * 2), pt((q / N) * Math.PI * 2), null);
  });

  // ---- 中洲: 用水路か余水路を渡る 朱の小橋、祠と鳥居 ----
  const hok = L.pois.find((p) => p.kind === 'hokora');
  if (hok) {
    // 祠にいちばん近い 用水路・余水路の点 (端と暗渠を除く) に橋。堰の段の上でも 縁の高い方に載せる
    let bw = -1, bk = -1, bd = Infinity;
    L.waterways.forEach((w, n) => {
      if (!isChannel(w.kind)) return;
      for (let k = 4; k < w.pts.length - 4; k++) {
        if (T.water[n].under[k]) continue;
        const d = Math.hypot(w.pts[k][0] - hok.x, w.pts[k][1] - hok.z);
        if (d < bd) { bd = d; bk = k; bw = n; }
      }
    });
    const cw = bw >= 0 ? L.waterways[bw] : null;
    if (cw) {
      const cl = T.water[bw], sp = WATER_SPEC[cw.kind];
      const nrm = normals(cw.pts)[bk], px = cw.pts[bk][0], pz = cw.pts[bk][1], half = sp.t + sp.apron + 0.6;
      const y = Math.max(cl.crest[bk - 1], cl.crest[bk], cl.crest[bk + 1]) + 0.35;
      // 橋の向き = 水路を横切る向き (nrm)。橋脚は 両岸の管理道の上
      const ux = nrm[0], uz = nrm[1];
      st.box([px, 0, pz], ux, uz, half, 0.8, y - 0.25, y, C.wood);
      for (const sd of [-1, 1]) st.box([px + ux * sd * (sp.t + 1), 0, pz + uz * sd * (sp.t + 1)], ux, uz, 0.3, 0.7, y - 2.2, y - 0.25, C.wood);
      for (const sd of [-1, 1]) {
        const ox = -uz * sd * 0.75, oz = ux * sd * 0.75;
        st.box([px + ox, 0, pz + oz], ux, uz, half, 0.05, y + 0.85, y + 0.95, C.red);
        for (let q = -2; q <= 2; q++) st.box([px + ox + ux * q * half / 2.2, 0, pz + oz + uz * q * half / 2.2], ux, uz, 0.06, 0.06, y, y + 0.95, C.red);
      }
    }
    // 祠: 石の台・木の社・切妻の屋根。前 (橋の方) に 鳥居
    const g = hf.sample(hok.x, hok.z);
    let fx = 0, fz = 1;
    if (cw) { fx = cw.pts[bk][0] - hok.x; fz = cw.pts[bk][1] - hok.z; const l = Math.hypot(fx, fz) || 1; fx /= l; fz /= l; }
    const sx = -fz, sz = fx;   // 横
    st.box([hok.x, 0, hok.z], fx, fz, 1.0, 1.0, g - 0.5, g + 0.5, C.stone);
    st.box([hok.x, 0, hok.z], fx, fz, 0.6, 0.55, g + 0.5, g + 1.5, C.wood);
    const ry = g + 1.5, rh = 0.75, P = (a: number, b: number, y: number) => [hok.x + fx * a + sx * b, y, hok.z + fz * a + sz * b];
    for (const sd of [-1, 1]) st.quad(P(-0.95, sd * 0.85, ry), P(0.95, sd * 0.85, ry), P(0.95, 0, ry + rh), P(-0.95, 0, ry + rh), C.roof);
    st.tri(P(0.95, -0.85, ry), P(0.95, 0.85, ry), P(0.95, 0, ry + rh), C.wood);
    st.tri(P(-0.95, 0.85, ry), P(-0.95, -0.85, ry), P(-0.95, 0, ry + rh), C.wood);
    const tx0 = hok.x + fx * 6, tz0 = hok.z + fz * 6, tg = hf.sample(tx0, tz0);
    for (const sd of [-1, 1]) st.box([tx0 + sx * sd * 1.2, 0, tz0 + sz * sd * 1.2], fx, fz, 0.13, 0.13, tg - 0.3, tg + 3.0, C.red);
    st.box([tx0, 0, tz0], sx, sz, 1.9, 0.18, tg + 3.0, tg + 3.3, C.roof);
    st.box([tx0, 0, tz0], sx, sz, 1.55, 0.12, tg + 2.45, tg + 2.65, C.red);
  }

  const group = new THREE.Group();
  const wm = new THREE.Mesh(water.geometry(), waterMat);
  // 法線は上向きに揃える (向きの判定ミスで裏返らないように)
  const nr = wm.geometry.getAttribute('normal'); for (let k = 0; k < nr.count; k++) nr.setXYZ(k, 0, 1, 0);
  wm.receiveShadow = true;
  group.add(wm);
  const sm = new THREE.Mesh(st.geometry(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  sm.receiveShadow = true; sm.castShadow = true;
  group.add(sm);
  const bm = new THREE.Mesh(bk.geometry(), bank.mat);
  bm.receiveShadow = true;
  group.add(bm);
  return { group, triangles: (water.idx.length + st.idx.length + bk.idx.length) / 3 };
}

/** 点ごとの 右向きの法線 (x, z) */
function normals(R: [number, number][]): [number, number][] {
  return R.map((_, i) => {
    const a = R[Math.max(0, i - 1)], b = R[Math.min(R.length - 1, i + 1)];
    let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    return [tz, -tx];
  });
}

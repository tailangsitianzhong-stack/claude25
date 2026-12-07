/**
 * 線路ぎわの描画: 架線柱と架線 (接触線・吊架線・ハンガー)、潮見駅 (ホーム・屋根・ベンチ・駅名標・跨線橋と階段・駅舎・前の広場)。
 * 座標は rail-side.ts と同じ (s = 線路の距離、lat = 横位置)。高さは「バラストの上のレールの頭」からの相対。
 */
import * as THREE from 'three';
import { Buf } from './buf';
import { ARM_H, FENCE, FOOT, HOUSE, PLAT, WIRE_H, type RailSide } from './rail-side';
import { railFrame, railNominalY } from './rail-profile';
import { SCALE } from '../scale';
import { buildCityStation } from './city-station-scene';

const c = (h: number) => new THREE.Color(h);
const CONC = c(0xa9a8a2), CONC2 = c(0x8f8e88), YEL = c(0xe0b422), STEEL = c(0x6d7176), STEEL2 = c(0x555a5f), BASE = c(0x9a9890);
const ROOFC = c(0xc9ccd0), FASCIA = c(0x2f6fb0), WOOD = c(0x6b4d33), CREAM = c(0xe7dfc9), ROOFB = c(0x2f4a6d), GLASSC = c(0x5f7e99), WALLB = c(0x8a96a3), PAVE = c(0xb8b3a6);
const LAMPC = c(0xfff0c8), DOORC = c(0x3b3f46);
const NIGHT_GLASS = c(0xffe6b0);

function textTexture(draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, w: number, h: number) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  draw(cv.getContext('2d')!, w, h);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export class RailSideScene {
  readonly group = new THREE.Group();
  private glassMat: THREE.MeshBasicMaterial;
  private lampMat: THREE.MeshBasicMaterial;
  private wireMat: THREE.LineBasicMaterial;

  constructor(private side: RailSide, ground: (x: number, z: number) => number) {
    const R = side.rail, S = side.stationS;
    const F = (s: number, lat: number, dy: number): [number, number, number] => { const f = railFrame(R, s); return [f.x - f.tz * lat, railNominalY(R, s) + dy, f.z + f.tx * lat]; };
    const std = new Buf(), glass = new Buf(), lamp = new Buf(), sign = new Buf(), sign2 = new Buf();
    // 軸にそろった箱: 線路の距離 s0..s1、横位置 lat0..lat1、高さ y0..y1 (レールの頭から)
    const bx = (b: Buf, s0: number, s1: number, lat0: number, lat1: number, y0: number, y1: number, col: THREE.Color) => {
      const sm = (s0 + s1) / 2, lm = (lat0 + lat1) / 2, f = railFrame(R, sm), p = F(sm, lm, 0);
      b.box([p[0], 0, p[2]], f.tx, f.tz, (s1 - s0) / 2, Math.abs(lat1 - lat0) / 2, p[1] + y0, p[1] + y1, col);
    };
    // 面 (線路に直角、向きは +s 側から見て反時計回り): 看板用
    const face = (b: Buf, s: number, lat0: number, lat1: number, y0: number, y1: number, col: THREE.Color | null, uv?: number[]) =>
      b.quad(F(s, lat0, y0), F(s, lat1, y0), F(s, lat1, y1), F(s, lat0, y1), col, uv);

    // ---- 架線柱 ----
    // 外側の線 (4 線の駅) の横位置。なければ 本線のまま
    const half = SCALE.rail.trackSpacing / 2;
    const outer = (s: number) => side.lanes ? Math.abs(side.lanes(-1, 1, s)) : half;
    for (const s of side.poles) {
      const wl = outer(s);
      if (wl > half + 0.7) {
        // 門形の柱 (外側の線の外に 2 本の柱 + 梁)
        const P = wl + 2.4;
        for (const sd of [-1, 1]) {
          bx(std, s - 0.18, s + 0.18, sd * P - 0.18, sd * P + 0.18, -0.4, ARM_H + 0.45, STEEL);
        }
        bx(std, s - 0.1, s + 0.1, -P, P, ARM_H + 0.2, ARM_H + 0.45, STEEL2);
        bx(std, s - 0.08, s + 0.08, -P, P, ARM_H - 0.12, ARM_H + 0.0, STEEL2);
        for (const lat of [-wl, -half, half, wl]) bx(std, s - 0.05, s + 0.05, lat - 0.05, lat + 0.05, ARM_H - 0.45, ARM_H - 0.1, STEEL2);
        continue;
      }
      bx(std, s - 0.3, s + 0.3, -0.3, 0.3, -0.6, 0.0, BASE);
      bx(std, s - 0.16, s + 0.16, -0.16, 0.16, 0, 3.6, STEEL);
      bx(std, s - 0.12, s + 0.12, -0.12, 0.12, 3.6, ARM_H + 0.7, STEEL);
      bx(std, s - 0.08, s + 0.08, -3.1, 3.1, ARM_H - 0.12, ARM_H + 0.05, STEEL2);        // 腕 (両方の線路の上まで)
      bx(std, s - 0.05, s + 0.05, -2.6, 2.6, ARM_H - 0.9, ARM_H - 0.8, STEEL2);          // 斜めの控えの かわり (腕の下の梁)
      for (const lat of [-SCALE.rail.trackSpacing / 2, SCALE.rail.trackSpacing / 2]) bx(std, s - 0.05, s + 0.05, lat - 0.05, lat + 0.05, ARM_H - 0.45, ARM_H - 0.1, STEEL2);   // 吊架線の金具
    }

    // ---- 架線 (接触線 + 吊架線 + ハンガー)。線で描く ----
    const pts: number[] = [];
    const seg = (a: number[], b: number[]) => pts.push(...a, ...b);
    const ps = side.poles;
    // 線: 本線 2 本 (横位置は一定) と、外側の線 2 本 (駅のまわりだけ)
    const lines: { lat: (s: number) => number; outer: boolean }[] = [-1, 1].map((T) => ({ lat: () => T * half, outer: false }));
    if (side.lanes) for (const T of [-1, 1]) lines.push({ lat: (s) => T * outer(s), outer: true });
    for (const line of lines) {
      for (let k = 0; k < ps.length - 1; k++) {
        const a = ps[k], b = ps[k + 1], n = Math.max(2, Math.round((b - a) / 5));
        if (line.outer && Math.max(outer(a), outer(b), outer((a + b) / 2)) < half + 0.05) continue;
        let prevC: number[] | null = null, prevM: number[] | null = null;
        for (let i = 0; i <= n; i++) {
          const f = i / n, s = a + (b - a) * f;
          // 接触線は 柱ごとに左右 14 cm ふる (ジグザグ)
          const lat0 = line.lat(s), lat = lat0 + 0.14 * ((k % 2 ? 1 : -1) * (1 - 2 * f));
          const cw = F(s, lat, WIRE_H), mw = F(s, lat0, WIRE_H + 1.0 + 0.4 * (1 - 4 * f * (1 - f)));
          if (prevC) seg(prevC, cw);
          if (prevM) seg(prevM, mw);
          if (i > 0 && i < n) seg(cw, mw);       // ハンガー
          prevC = cw; prevM = mw;
        }
      }
    }
    const wires = new THREE.BufferGeometry();
    wires.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.wireMat = new THREE.LineBasicMaterial({ color: 0x23262a });
    const wireMesh = new THREE.LineSegments(wires, this.wireMat);
    wireMesh.frustumCulled = false;
    this.group.add(wireMesh);

    if (side.city) buildCityStation(side, F, bx, { std, glass, lamp, sign }, ground);
    else {
    // ---- ホーム ----
    const canopy0 = S - 44, canopy1 = S + 10;
    for (const p of side.platforms) {
      const sd = Math.sign(p.lat0), l0 = p.lat0, l1 = p.lat1;
      bx(std, p.s0, p.s1, Math.min(l0, l1), Math.max(l0, l1), -0.5, PLAT.h, CONC);
      bx(std, p.s0, p.s1, Math.min(l0, l0 + sd * 0.7), Math.max(l0, l0 + sd * 0.7), PLAT.h, PLAT.h + 0.012, YEL);     // 点字ブロックの帯
      bx(std, p.s0, p.s1, Math.min(l0, l0 + sd * 0.1), Math.max(l0, l0 + sd * 0.1), PLAT.h + 0.012, PLAT.h + 0.014, c(0xf2f2ee));
      // 屋根と柱
      const rf = sd * (PLAT.edge + 0.5), rb = sd * (PLAT.edge + PLAT.width + 0.15);
      bx(std, canopy0, canopy1, Math.min(rf, rb), Math.max(rf, rb), 4.0, 4.18, ROOFC);
      bx(std, canopy0, canopy1, Math.min(rf, rf - sd * 0.1), Math.max(rf, rf - sd * 0.1), 3.94, 4.26, FASCIA);
      for (let s = canopy0 + 3; s <= canopy1 - 2; s += 9) {
        const lat = sd * (PLAT.edge + PLAT.width - 0.3);
        bx(std, s - 0.09, s + 0.09, lat - 0.09, lat + 0.09, PLAT.h, 4.0, STEEL);
        // 屋根の下の灯り
        bx(lamp, s - 0.6, s + 0.6, sd * (PLAT.edge + 1.6) - 0.1, sd * (PLAT.edge + 1.6) + 0.1, 3.9, 3.98, LAMPC);
      }
      // ベンチ
      for (const s of [S - 32, S - 14, S - 2]) {
        const lat = sd * (PLAT.edge + 2.3);
        bx(std, s - 0.9, s + 0.9, lat - 0.22, lat + 0.22, PLAT.h + 0.4, PLAT.h + 0.46, WOOD);
        bx(std, s - 0.9, s + 0.9, lat - 0.22, lat - 0.2, PLAT.h + 0.46, PLAT.h + 0.85, WOOD);
        for (const e of [-0.8, 0.8]) bx(std, s + e - 0.04, s + e + 0.04, lat - 0.2, lat + 0.2, PLAT.h, PLAT.h + 0.4, STEEL2);
      }
      // 屋根のない所の灯り (ホームの端の柱)
      for (const s of [S + 22, S + 38]) {
        const lat = sd * (PLAT.edge + PLAT.width - 0.3);
        bx(std, s - 0.06, s + 0.06, lat - 0.06, lat + 0.06, PLAT.h, PLAT.h + 3.0, STEEL);
        bx(lamp, s - 0.25, s + 0.25, lat - 0.2, lat + 0.2, PLAT.h + 3.0, PLAT.h + 3.08, LAMPC);
      }
      // 駅名標 (線路に直角の看板、両面)
      for (const s of [S - 30, S - 8]) {
        const lat = sd * (PLAT.edge + 1.2);
        bx(std, s - 0.05, s + 0.05, lat - 0.05, lat + 0.05, PLAT.h, PLAT.h + 2.9, STEEL);
        face(sign, s, lat - 1.0, lat + 1.0, PLAT.h + 2.1, PLAT.h + 2.9, null, [0, 0, 1, 0, 1, 1, 0, 1]);
        void sd;
      }
    }

    // ---- 跨線橋 (線路とホームの上、架線の上を渡る) と 階段 ----
    const fs = S + FOOT.off, latE = PLAT.edge + PLAT.width + 0.5, hs = FOOT.w / 2;
    bx(std, fs - hs, fs + hs, -latE, latE, FOOT.deck - 0.35, FOOT.deck, c(0xb9bcc0));
    for (const e of [-hs, hs - 0.08]) {
      bx(std, fs + e, fs + e + 0.08, -latE, latE, FOOT.deck, FOOT.deck + 0.9, WALLB);
      bx(glass, fs + e, fs + e + 0.08, -latE, latE, FOOT.deck + 0.9, FOOT.deck + 2.1, c(0xffffff));
    }
    bx(std, fs - hs - 0.1, fs + hs + 0.1, -latE - 0.1, latE + 0.1, FOOT.deck + 2.1, FOOT.deck + 2.25, c(0x7c8186));
    for (const lat of [0, -(PLAT.edge + PLAT.width + 0.2), PLAT.edge + PLAT.width + 0.2]) bx(std, fs - 0.3, fs + 0.3, lat - 0.3, lat + 0.3, -0.6, FOOT.deck - 0.35, CONC2);
    const N = 20, rise = (FOOT.deck - PLAT.h) / N, run = FOOT.stairRun / N;
    for (const sd of [-1, 1]) {
      const lat = sd * (PLAT.edge + PLAT.width / 2);
      for (let k = 0; k < N; k++) {
        const s0 = fs + hs + k * run, top = FOOT.deck - (k + 1) * rise;
        bx(std, s0, s0 + run, lat - FOOT.stairW / 2, lat + FOOT.stairW / 2, PLAT.h, top, CONC);
        for (const e of [-1, 1]) bx(std, s0, s0 + run, lat + e * FOOT.stairW / 2 - 0.04, lat + e * FOOT.stairW / 2 + 0.04, top, top + 0.9, STEEL2);
      }
      // 階段の上の屋根
      bx(std, fs + hs, fs + hs + FOOT.stairRun * 0.55, lat - 1.2, lat + 1.2, FOOT.deck + 1.4, FOOT.deck + 1.5, c(0x7c8186));
    }

    // ---- 駅舎と前の広場 ----
    {
      const hl = HOUSE.len / 2, g0 = ground(F(S, (HOUSE.latIn + HOUSE.latOut) / 2, 0)[0], F(S, (HOUSE.latIn + HOUSE.latOut) / 2, 0)[2]);
      const base = railNominalY(R, S), y0 = g0 - base - 0.4;
      bx(std, S + HOUSE.s - hl, S + HOUSE.s + hl, HOUSE.latOut, HOUSE.latIn, y0, HOUSE.h, CREAM);
      // 切妻の屋根 (棟は線路と平行)
      const latM = (HOUSE.latIn + HOUSE.latOut) / 2, o = 0.6, ridge = HOUSE.h + 1.9;
      const A = S + HOUSE.s - hl - o, B = S + HOUSE.s + hl + o;
      std.quad(F(A, HOUSE.latIn + o, HOUSE.h), F(B, HOUSE.latIn + o, HOUSE.h), F(B, latM, ridge), F(A, latM, ridge), ROOFB);
      std.quad(F(A, latM, ridge), F(B, latM, ridge), F(B, HOUSE.latOut - o, HOUSE.h), F(A, HOUSE.latOut - o, HOUSE.h), ROOFB);
      for (const s of [S + HOUSE.s - hl, S + HOUSE.s + hl]) std.tri(F(s, HOUSE.latIn, HOUSE.h), F(s, HOUSE.latOut, HOUSE.h), F(s, latM, ridge), CREAM);
      // 窓と入口 (広場の側 = latOut、ホームの側 = latIn)
      for (const lat of [HOUSE.latIn, HOUSE.latOut]) {
        const off = lat === HOUSE.latIn ? 0.02 : -0.02;
        for (const s of [-4.2, -1.6, 4.2]) bx(glass, S + s - 0.9, S + s + 0.9, lat + off - 0.01, lat + off + 0.01, 1.3, 2.8, c(0xffffff));
      }
      bx(std, S - 0.8, S + 0.8, HOUSE.latOut - 0.03, HOUSE.latOut + 0.01, -0.3, 2.4, DOORC);
      bx(std, S + 1.4, S + 3.0, HOUSE.latOut - 0.03, HOUSE.latOut + 0.01, -0.3, 2.4, DOORC);
      // 駅名の看板 (広場側の壁の上)
      const sl = HOUSE.latOut - 0.06;
      sign2.quad(F(S + 3.2, sl, 3.0), F(S - 3.2, sl, 3.0), F(S - 3.2, sl, 3.95), F(S + 3.2, sl, 3.95), null, [0, 0, 1, 0, 1, 1, 0, 1]);
      // 広場の舗装
      const pl = (s: number, lat: number) => { const p = F(s, lat, 0); return [p[0], ground(p[0], p[2]) + 0.04, p[2]]; };
      std.quad(pl(S - 11, HOUSE.latOut), pl(S + 11, HOUSE.latOut), pl(S + 11, HOUSE.latOut - 9), pl(S - 11, HOUSE.latOut - 9), PAVE);
    }

    }

    const stdMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide });
    // ---- 柵 (B2): 柱・上の横木・下の横木 (std) と、金網 (透かし模様の板 1 枚) ----
    // 250 m ごとに分けて 遠い所は 描かない (視錐台カリング)
    const chunks = new Map<number, { post: Buf; mesh: Buf }>();
    const chunk = (s: number) => { const k = Math.floor(s / 250); let c = chunks.get(k); if (!c) chunks.set(k, c = { post: new Buf(), mesh: new Buf() }); return c; };
    const GALV = c(0x8f969b), GALV2 = c(0xa8aeb2);
    for (const run of side.fence) {
      const pt = (s: number): [number, number, number, number] => {      // x, 地面の y, z, 柵の向き (tx, tz は別)
        const f = railFrame(R, s), x = f.x - f.tz * run.side * FENCE.lat, z = f.z + f.tx * run.side * FENCE.lat;
        return [x, ground(x, z), z, 0];
      };
      const P = run.s.map(pt);
      for (let k = 0; k < run.s.length; k++) {
        const f = railFrame(R, run.s[k]), end = k === 0 || k === run.s.length - 1, hw = end ? 0.09 : 0.05, hh = FENCE.h + (end ? 0.2 : 0.1);
        const ch = chunk(run.s[k]), std = ch.post, mesh = ch.mesh;
        std.box([P[k][0], 0, P[k][2]], f.tx, f.tz, hw, hw, P[k][1] - 0.3, P[k][1] + hh, end ? GALV2 : GALV);
        if (k === 0) continue;
        const [x0, y0, z0] = P[k - 1], [x1, y1, z1] = P[k], u0 = (run.s[k - 1] % 1000) / 1.2, u1 = u0 + (run.s[k] - run.s[k - 1]) / 1.2, v1 = FENCE.h / 1.2;
        const lo0 = y0 + 0.08, lo1 = y1 + 0.08;
        mesh.quad([x0, lo0, z0], [x1, lo1, z1], [x1, lo1 + FENCE.h, z1], [x0, lo0 + FENCE.h, z0], null, [u0, 0, u1, 0, u1, v1, u0, v1]);
        // 上の横木
        for (const [dy, th] of [[FENCE.h + 0.08, 0.05]] as const) {
          const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, my = (y0 + y1) / 2, L = Math.hypot(x1 - x0, z1 - z0);
          std.box([mx, 0, mz], (x1 - x0) / L, (z1 - z0) / L, L / 2, th, my + dy - th, my + dy + th, GALV);
        }
      }
    }
    this.glassMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: 0x2b3a49, side: THREE.DoubleSide });
    this.lampMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, color: 0x555555 });
    const mk = (b: Buf, m: THREE.Material, shadow = true) => { const mesh = new THREE.Mesh(b.geometry(), m); mesh.castShadow = shadow; mesh.receiveShadow = true; this.group.add(mesh); };
    mk(std, stdMat); mk(glass, this.glassMat, false); mk(lamp, this.lampMat, false);
    if (chunks.size) {
      const cv = document.createElement('canvas'); cv.width = cv.height = 128;
      const g = cv.getContext('2d')!;
      g.strokeStyle = '#c9cfd3'; g.lineWidth = 3;
      for (let k = -2; k <= 4; k++) { g.beginPath(); g.moveTo(k * 32, 0); g.lineTo(k * 32 + 128, 128); g.moveTo(k * 32 + 128, 0); g.lineTo(k * 32, 128); g.stroke(); }
      const tex = new THREE.CanvasTexture(cv); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const fmat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.3 });
      for (const { post, mesh } of chunks.values()) {
        const pm = new THREE.Mesh(post.geometry(), stdMat); pm.receiveShadow = true; this.group.add(pm);
        const fm = new THREE.Mesh(mesh.geometry(), fmat); fm.receiveShadow = true; this.group.add(fm);
      }
    }
    // 看板 (文字の貼り分け: 駅名標と、駅舎の大きな看板)
    const tex1 = textTexture((g, w, h) => {
      g.fillStyle = '#f4f6f7'; g.fillRect(0, 0, w, h); g.fillStyle = '#1f5fa8'; g.fillRect(0, 0, w, 14); g.fillRect(0, h - 14, w, 14);
      g.fillStyle = '#12202c'; g.textAlign = 'center'; g.textBaseline = 'middle';
      const nm = side.city ?? { name: '潮見', kana: 'しおみ', roman: 'Shiomi' };
      g.font = '700 78px "Noto Sans JP", "Hiragino Sans", sans-serif'; g.fillText([...nm.name].join(' '), w / 2, h / 2 + 2);
      g.font = '500 22px "Noto Sans JP", sans-serif'; g.fillText(nm.kana, w * 0.14, h / 2 + 30); g.fillText(nm.roman, w * 0.86, h / 2 + 30);
    }, 512, 160);
    const signMesh = new THREE.Mesh(sign.geometry(), new THREE.MeshBasicMaterial({ map: tex1, side: THREE.DoubleSide }));
    this.group.add(signMesh);
    const tex2 = textTexture((g, w, h) => {
      g.fillStyle = '#1f3f6e'; g.fillRect(0, 0, w, h); g.strokeStyle = '#ffffff'; g.lineWidth = 6; g.strokeRect(8, 8, w - 16, h - 16);
      g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '700 84px "Noto Sans JP", "Hiragino Sans", sans-serif'; g.fillText('潮見駅', w / 2, h / 2 + 4);
    }, 512, 96);
    if (!side.city) this.group.add(new THREE.Mesh(sign2.geometry(), new THREE.MeshBasicMaterial({ map: tex2, side: THREE.DoubleSide })));
  }

  /** 夜の明るさ (0 = 昼): 灯りと窓 */
  setNight(lamps: number) {
    const n = Math.min(1, lamps / 5);
    this.lampMat.color.setScalar(0.45 + 1.1 * n);
    this.glassMat.color.set(0x2b3a49).lerp(NIGHT_GLASS, n);
  }
}

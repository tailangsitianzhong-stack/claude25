/**
 * M2 の描画: トンネル (坑口・覆い・内壁・照明)、高架 (床版・橋脚)、平らな場所 (PA・SA・駐車場・岸壁・防波堤)、
 * 標識 (アトラス 1 枚)、デリニエーター・カーブミラー・コンテナ・クレーン・漁船・消波ブロック・灯台、波打ち際の白波。
 * 動かないものはチャンクごとに 1 つのメッシュにまとめ、数の多い小物はインスタンス描画。
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeCanvas, roadTexture } from '../../textures';
import { SCALE } from '../scale';
import { sstep, type P2 } from '../geom';
import { padAt, padH, type Pad } from './sites';
import { Buf } from './buf';
import { NearInstances } from './near-instances';
import { buildSignAtlas, type SignAtlas } from './signs';
import type { Board } from './roadside';
import type { Road } from '../roads';
import type { TownStage } from './index';

/** チャンク (scene.ts) のうち、ここで使う部分 */
export interface ChunkSink { group: THREE.Group; base: THREE.Object3D[]; detail: THREE.Object3D[] }

const col = (hex: number) => new THREE.Color(hex);
const C = {
  conc: col(0xb7b4ab), concDark: col(0x8f8c84), concOld: col(0xa29f96), deck: col(0x9d9a92), pier: col(0xaeaba2),
  band: col(0x3b3d40), wall: col(0xc4c0b4), arch: col(0x6a6862), archTop: col(0x4e4d49), black: col(0x050505),
  lamp: new THREE.Color(2.2, 2.05, 1.8), grass: col(0x5d7a43), earth: col(0x66834a), earthSide: col(0x56703f), hoodTop: col(0x44602f), islandGrass: col(0x7fae52), curbW: col(0xe4e2da), curb: col(0xbab7ae), padConc: col(0xa5a29a),
};

/** トンネルの断面 (片側の管): 壁 4.6 m、楕円のアーチで天井 8.0 m */
const WALL_H = 4.6, CROWN = 8.0, BAND = 1.2;
/** 坑口の外へ出す長さ (地形の穴が 1 格子ぶん広がる分を覆う) と覆いの奥行き */
const PORTAL_OUT = 6, HOOD_IN = 18, HOOD_SIDE = 9.5, HOOD_TOP = 10.5;

type BinKey = 'conc' | 'tunnel' | 'lamp' | 'padA' | 'padC' | 'sign' | 'green';

export class RoadsideScene {
  readonly group = new THREE.Group();
  private bins = new Map<ChunkSink, Partial<Record<BinKey, Buf>>>();
  private atlas: SignAtlas;
  private mats: Record<BinKey, THREE.Material>;
  private signMat: THREE.MeshStandardMaterial;
  private reflMat: THREE.MeshBasicMaterial;
  private mirrorMat: THREE.MeshStandardMaterial;
  private lanternMat: THREE.MeshBasicMaterial;
  private beamMat: THREE.MeshBasicMaterial;
  private beams: THREE.Group;
  private harbor: { mat: THREE.MeshBasicMaterial; red: boolean; phase: number }[] = [];
  private boats: { hull: THREE.InstancedMesh; top: THREE.InstancedMesh; items: { x: number; z: number; rot: number; s: number }[] } | null = null;
  private foamMat: THREE.MeshBasicMaterial | null = null;
  private night = 0;
  private tunnelRuns: { r: Road; sA: number; sB: number }[] = [];
  /** 地図全体のインスタンスのうち 近くだけ描く (C8) */
  private near = new NearInstances();
  private toCull: [THREE.InstancedMesh, number][] = [];
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(); private v = new THREE.Vector3(); private sc = new THREE.Vector3(1, 1, 1);

  constructor(private stage: TownStage, aniso: number, private sink: (x: number, z: number) => ChunkSink) {
    const rs = stage.roadside;
    const faces = rs.boards.flatMap((b) => (b.back ? [b.face, b.back] : [b.face]));
    this.atlas = buildSignAtlas(faces, aniso);
    const asphalt = roadTexture(aniso);
    this.signMat = new THREE.MeshStandardMaterial({ map: this.atlas.texture, emissiveMap: this.atlas.emissive, emissive: 0x000000, vertexColors: true, roughness: 0.55, metalness: 0.1, side: THREE.DoubleSide });
    this.mats = {
      conc: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }),
      tunnel: new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
      lamp: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
      padA: new THREE.MeshStandardMaterial({ map: asphalt, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -3 }),
      padC: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -3 }),
      sign: this.signMat,
      green: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }),
    };
    this.reflMat = new THREE.MeshBasicMaterial({ color: 0xbbbbbb });
    this.mirrorMat = new THREE.MeshStandardMaterial({ color: 0xe8ecef, metalness: 1, roughness: 0.04 });
    this.lanternMat = new THREE.MeshBasicMaterial({ color: 0x9a9a8c });
    this.beamMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
    this.beams = new THREE.Group();

    for (const t of rs.tunnels) this.buildTunnel(t.road, t.i0, t.i1);
    this.buildViaducts();
    this.buildPads();
    this.buildSigns();
    this.flush();
    this.buildProps();
    this.buildPort();
    this.buildLighthouse();
    this.buildFoam();
    for (const [m, k] of this.toCull) this.near.add(m, k);
  }

  // ------------------------------------------------------------------ バッファの振り分け
  private bin(x: number, z: number, key: BinKey) {
    const s = this.sink(x, z);
    let b = this.bins.get(s); if (!b) { b = {}; this.bins.set(s, b); }
    return (b[key] ??= new Buf());
  }
  private flush() {
    for (const [s, bufs] of this.bins) for (const k of Object.keys(bufs) as BinKey[]) {
      const buf = bufs[k]!; if (!buf.count) continue;
      const mesh = new THREE.Mesh(buf.geometry(), this.mats[k]);
      mesh.receiveShadow = k !== 'tunnel' && k !== 'lamp';
      mesh.castShadow = k === 'conc' || k === 'sign';
      // トンネルの内側はチャンクの描画距離で切らない (奥が抜けて外の山が見えないように)
      if (k === 'tunnel' || k === 'lamp') { this.group.add(mesh); continue; }
      s.group.add(mesh);
      (k === 'sign' ? s.detail : s.base).push(mesh);
    }
    this.bins.clear();
  }

  // ------------------------------------------------------------------ トンネル
  private buildTunnel(r: Road, i0: number, i1: number) {
    const hw = r.hw, out = hw + 0.6;
    // 管の横の範囲 (分離帯があれば左右 2 本。中央の壁は分離帯の壁の上)
    const tubes: [number, number][] = r.sec.median > 0 ? [[-out, -SCALE.barrier.width / 2], [SCALE.barrier.width / 2, out]] : [[-out, out]];
    const prof: { o: number; y: number; c: THREE.Color }[][] = tubes.map(([L, R]) => {
      const cx = (L + R) / 2, a = (R - L) / 2, N = 10, p: { o: number; y: number; c: THREE.Color }[] = [];
      p.push({ o: L, y: -0.6, c: C.band }, { o: L, y: BAND, c: C.wall }, { o: L, y: WALL_H, c: C.arch });
      for (let k = 1; k < N; k++) { const th = Math.PI * k / N; p.push({ o: cx - a * Math.cos(th), y: WALL_H + (CROWN - WALL_H) * Math.sin(th), c: k < N / 2 ? C.arch : C.archTop }); }
      p.push({ o: R, y: WALL_H, c: C.wall }, { o: R, y: BAND, c: C.band }, { o: R, y: -0.6, c: C.band });
      return p;
    });
    // 断面を置く位置: 坑口の外 PORTAL_OUT m から、反対側の坑口の外まで (地図の端は伸ばさない)
    type Ring = { x: number; z: number; tx: number; tz: number; i: number; dy: number };
    const rings: Ring[] = [];
    const grade = (i: number) => { const j = Math.min(r.n - 1, i + 1), k = j === i ? i - 1 : i; return (r.h[j] - r.h[k]) / (r.s[j] - r.s[k] || 1); };
    const openA = i0 > 0, openB = i1 < r.n - 1;
    if (openA) rings.push({ x: r.x[i0] - r.tx[i0] * PORTAL_OUT, z: r.z[i0] - r.tz[i0] * PORTAL_OUT, tx: r.tx[i0], tz: r.tz[i0], i: i0, dy: -grade(i0) * PORTAL_OUT });
    for (let i = i0; i <= i1; i++) rings.push({ x: r.x[i], z: r.z[i], tx: r.tx[i], tz: r.tz[i], i, dy: 0 });
    if (openB) rings.push({ x: r.x[i1] + r.tx[i1] * PORTAL_OUT, z: r.z[i1] + r.tz[i1] * PORTAL_OUT, tx: r.tx[i1], tz: r.tz[i1], i: i1, dy: grade(i1) * PORTAL_OUT });
    const P = (g: Ring, o: number, y: number) => [g.x - g.tz * o, r.surfaceH(g.i, 0, Math.max(-hw, Math.min(hw, o))) + g.dy + y, g.z + g.tx * o];
    // 内壁
    for (let k = 1; k < rings.length; k++) {
      const a = rings[k - 1], b = rings[k], buf = this.bin((a.x + b.x) / 2, (a.z + b.z) / 2, 'tunnel');
      for (const p of prof) for (let q = 0; q < p.length - 1; q++) {
        // 管の内側から見て表になる向き
        buf.quad(P(a, p[q].o, p[q].y), P(b, p[q].o, p[q].y), P(b, p[q + 1].o, p[q + 1].y), P(a, p[q + 1].o, p[q + 1].y), p[q].c);
      }
    }
    // 照明: 両肩に 6 m ごと (長さ 1.2 m)
    {
      const sAt = (g: Ring) => r.s[g.i] + (g === rings[0] && openA ? -PORTAL_OUT : g === rings[rings.length - 1] && openB ? PORTAL_OUT : 0);
      let next = Math.ceil(sAt(rings[0]) / 6) * 6;
      for (let k = 1; k < rings.length; k++) {
        const a = rings[k - 1], b = rings[k], s0 = sAt(a), s1 = sAt(b);
        while (next < s1) {
          const u = (next - s0) / (s1 - s0 || 1);
          const g: Ring = { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u, tx: a.tx, tz: a.tz, i: a.i, dy: a.dy + (b.dy - a.dy) * u + (r.h[b.i] - r.h[a.i]) * u };
          const buf = this.bin(g.x, g.z, 'lamp');
          for (const [L, R] of tubes) for (const o of [L + 1.4, R - 1.4]) {
            const cx = (L + R) / 2, ah = (R - L) / 2, th = Math.acos(Math.max(-1, Math.min(1, (cx - o) / ah)));
            const y = WALL_H + (CROWN - WALL_H) * Math.sin(th) - 0.12, c = P(g, o, y);
            buf.box(c, g.tx, g.tz, 0.6, 0.12, c[1] - 0.1, c[1] + 0.02, C.lamp);
          }
          next += 6;
        }
      }
    }
    // 地図の端: 奥を黒でふさぐ
    for (const [g, open] of [[rings[0], openA], [rings[rings.length - 1], openB]] as const) {
      if (open) continue;
      const buf = this.bin(g.x, g.z, 'tunnel');
      for (const p of prof) { const c = P(g, (p[0].o + p[p.length - 1].o) / 2, 2.5); for (let q = 0; q < p.length; q++) { const n = (q + 1) % p.length; buf.tri(c, P(g, p[q].o, p[q].y), P(g, p[n].o, p[n].y), C.black); } }
    }
    // 坑口: 正面の壁 (管の形に穴) と覆い (地形の穴を上と横からふさぐ)
    for (const [g, open, dir] of [[rings[0], openA, -1], [rings[rings.length - 1], openB, 1]] as const) {
      if (!open) continue;
      const W = hw + HOOD_SIDE, y0 = r.h[g.i] + g.dy;
      const fx = g.tx * dir, fz = g.tz * dir;                // 外向き (覆いは f < 0 = トンネルの奥へ)
      const rx = -g.tz, rz = g.tx;                          // 道路の右
      const W3 = (o: number, y: number, f: number) => [g.x + rx * o + fx * f, y0 + y, g.z + rz * o + fz * f];
      const shape = new THREE.Shape([new THREE.Vector2(-W, -2.5), new THREE.Vector2(W, -2.5), new THREE.Vector2(W, HOOD_TOP + 0.6), new THREE.Vector2(-W, HOOD_TOP + 0.6)]);
      for (const p of prof) shape.holes.push(new THREE.Path(p.map((q) => new THREE.Vector2(q.o, q.y + (r.surfaceH(g.i, 0, Math.max(-hw, Math.min(hw, q.o))) - r.h[g.i]) - (q.y < 0 ? 0.3 : 0)))));
      const sg = new THREE.ShapeGeometry(shape, 6), pos = sg.getAttribute('position'), idx = sg.getIndex()!;
      const buf = this.bin(g.x, g.z, 'conc');
      for (let k = 0; k < idx.count; k += 3) {
        const v = [0, 1, 2].map((j) => { const n = idx.getX(k + j); return W3(pos.getX(n), pos.getY(n), 0); });
        buf.tri(v[0], v[1], v[2], C.concOld);
      }
      sg.dispose();
      // 坑門の上端の笠と、覆いの天板・側壁・奥の壁 (外から 0 → 奥へ HOOD_IN + PORTAL_OUT)
      const D = -(HOOD_IN + PORTAL_OUT), T = HOOD_TOP;
      buf.quad(W3(-W - 0.3, T + 0.6, 0.6), W3(W + 0.3, T + 0.6, 0.6), W3(W + 0.3, T + 0.6, -1.2), W3(-W - 0.3, T + 0.6, -1.2), C.conc);
      buf.quad(W3(-W - 0.3, T + 0.3, 0.6), W3(W + 0.3, T + 0.3, 0.6), W3(W + 0.3, T + 0.6, 0.6), W3(-W - 0.3, T + 0.6, 0.6), C.conc);
      // 天板は 山の地面 (路面 + 10.45 m、terrain の PORTAL_HILL) の 少し下: 地面に隠れ、地形の穴の所だけ 見えて ふさぐ。側壁も 天板まで
      const TP = T - 0.45;
      buf.quad(W3(-W, TP, -1.2), W3(W, TP, -1.2), W3(W, TP, D), W3(-W, TP, D), C.hoodTop);
      for (const s of [-1, 1]) buf.quad(W3(s * W, -2.5, 0), W3(s * W, -2.5, D), W3(s * W, TP, D), W3(s * W, TP, 0), C.earthSide);
      // 管の外側と覆いの側壁の間の床 (下からのぞく穴をふさぐ)
      for (const [L, R] of tubes) for (const [a, b] of [[-W, L], [R, W]]) if (b - a > 0.5) buf.quad(W3(a, -0.4, 0), W3(b, -0.4, 0), W3(b, -0.4, D), W3(a, -0.4, D), C.concDark);
    }
    this.tunnelRuns.push({ r, sA: openA ? r.s[i0] : -Infinity, sB: openB ? r.s[i1] : Infinity });
  }

  /** トンネルの中の暗さ (0 = 外、1 = 坑口から十分入った所) */
  shade(cam: THREE.Vector3) {
    const hit = this.stage.net.query(cam.x, cam.z, 1);
    if (!hit) return 0;
    const run = this.tunnelRuns.find((t) => t.r === hit.road && hit.s > t.sA - PORTAL_OUT && hit.s < t.sB + PORTAL_OUT);
    if (!run || cam.y > hit.h + CROWN - 0.2) return 0;
    const depth = Math.min(hit.s - run.sA, run.sB - hit.s) + PORTAL_OUT;
    return sstep(0, 40, depth);
  }

  // ------------------------------------------------------------------ 高架
  private buildViaducts() {
    const hf = this.stage.terrain.hf, net = this.stage.net;
    for (const r of net.roads) {
      let i = 0;
      while (i < r.n) {
        if (r.struct[i] !== 2) { i++; continue; }
        let j = i; while (j < r.n && r.struct[j] === 2) j++;
        const a0 = Math.max(0, i - 1), a1 = Math.min(r.n - 1, j);       // 両端は 1 点外まで (盛土との継ぎ目を隠す)
        // 高速・ランプは 厚い床版 (2.2 m + 主桁 1.0 m)。歩道のある街の跨線橋は 薄い床版 (1.2 m + 0.5 m) を 歩道の外まで
        const heavy = r.type === 'expressway' || r.type === 'ramp', E = r.hw + (r.sec.sidewalk > 0 ? r.sec.sidewalk + 0.45 : 0.8), DECK = heavy ? 2.2 : 1.2, GIR = heavy ? 1.0 : 0.5;
        const P = (k: number, o: number, dy: number) => [r.x[k] - r.tz[k] * o, r.surfaceH(k, 0, Math.max(-r.hw, Math.min(r.hw, o))) + dy, r.z[k] + r.tx[k] * o];
        for (let k = a0; k < a1; k++) {
          const buf = this.bin((r.x[k] + r.x[k + 1]) / 2, (r.z[k] + r.z[k + 1]) / 2, 'conc');
          buf.quad(P(k, E, -DECK), P(k, -E, -DECK), P(k + 1, -E, -DECK), P(k + 1, E, -DECK), C.deck);        // 床版の下面
          for (const s of [-1, 1]) {
            // ランプの合流・分流で他の道路の舗装と重なる側は、床版がつながっているので側面を作らない
            const sx = (r.x[k] + r.x[k + 1]) / 2 - r.tz[k] * s * E, sz = (r.z[k] + r.z[k + 1]) / 2 + r.tx[k] * s * E;
            if (net.onOtherRoad(r, sx, sz, 0) || net.onOtherRoad(r, sx + r.tz[k] * s * 1.2, sz - r.tx[k] * s * 1.2, 0)) continue;
            buf.quad(P(k, s * E, -DECK), P(k + 1, s * E, -DECK), P(k + 1, s * E, 0.05), P(k, s * E, 0.05), C.conc);   // 側面 (地覆)
            buf.quad(P(k, s * r.hw, 0.02), P(k + 1, s * r.hw, 0.02), P(k + 1, s * E, 0.05), P(k, s * E, 0.05), C.concOld);
          }
          // 床版の下の主桁 (影の線)
          for (const o of [-r.hw * 0.55, 0, r.hw * 0.55]) buf.quad(P(k, o - 0.8, -DECK - GIR), P(k + 1, o - 0.8, -DECK - GIR), P(k + 1, o + 0.8, -DECK - GIR), P(k, o + 0.8, -DECK - GIR), C.concDark);
        }
        // 橋脚: 約 32 m ごと、左右 2 本 + 横梁 (柱の位置を 線路ぎわのデータが決める地図 (瑞都の鉄道) は そちらで描く)
        let next = r.type === 'railway' && this.stage.railSide?.piers ? Infinity : r.s[i] + 16;
        for (let k = i; k < j - 1; k++) {
          while (next < r.s[k + 1]) {
            const u = (next - r.s[k]) / (r.s[k + 1] - r.s[k]);
            const cx = r.x[k] + (r.x[k + 1] - r.x[k]) * u, cz = r.z[k] + (r.z[k + 1] - r.z[k]) * u, cy = r.h[k] + (r.h[k + 1] - r.h[k]) * u;
            next += 32;
            const offs = r.hw > 9 ? [-r.hw * 0.5, r.hw * 0.5] : [0];
            const pts = offs.map((o) => ({ x: cx - r.tz[k] * o, z: cz + r.tx[k] * o }));
            const g = pts.map((p) => hf.sample(p.x, p.z));
            const top = cy - DECK - GIR;
            if (pts.some((p, q) => top - g[q] < 2.5 || net.overOtherRoad(r, p.x, p.z, 2.5) || padAt(this.stage.sites, p.x, p.z))) continue;
            const buf = this.bin(cx, cz, 'conc');
            pts.forEach((p, q) => this.column(buf, p.x, p.z, g[q] - 1.5, top - 1.4, 1.1, C.pier));
            // 横梁 (橋軸方向 2.4 m)
            buf.box([cx, 0, cz], r.tx[k], r.tz[k], 1.2, r.hw - 1, top - 1.6, top, C.pier);
          }
        }
        // 両端の橋台 (床版の下から地面まで)
        for (const [k, dir] of [[a0, -1], [a1, 1]] as const) {
          const buf = this.bin(r.x[k], r.z[k], 'conc');
          const lo = Math.min(...[-E, 0, E].map((o) => hf.sample(r.x[k] - r.tz[k] * o, r.z[k] + r.tx[k] * o))) - 2;
          const pA = P(k, -E, -DECK), pB = P(k, E, -DECK);
          buf.quad([pA[0], lo, pA[2]], [pB[0], lo, pB[2]], pB, pA, C.concDark);
          void dir;
        }
        i = j;
      }
    }
  }

  /** 八角柱 */
  private column(buf: Buf, x: number, z: number, y0: number, y1: number, rad: number, c: THREE.Color, uv?: number[]) {
    const N = 8, uvq = uv ? [uv[0], uv[1], uv[0], uv[1], uv[0], uv[1], uv[0], uv[1]] : undefined;
    for (let k = 0; k < N; k++) {
      const a = (k / N) * Math.PI * 2, b = ((k + 1) / N) * Math.PI * 2;
      const pa = [x + Math.cos(a) * rad, z + Math.sin(a) * rad], pb = [x + Math.cos(b) * rad, z + Math.sin(b) * rad];
      buf.quad([pb[0], y0, pb[1]], [pa[0], y0, pa[1]], [pa[0], y1, pa[1]], [pb[0], y1, pb[1]], c, uvq);
    }
    for (let k = 0; k < N; k++) {
      const a = (k / N) * Math.PI * 2, b = ((k + 1) / N) * Math.PI * 2;
      buf.tri([x, y1, z], [x + Math.cos(b) * rad, y1, z + Math.sin(b) * rad], [x + Math.cos(a) * rad, y1, z + Math.sin(a) * rad], c, uv ? [uv[0], uv[1], uv[0], uv[1], uv[0], uv[1]] : undefined);
    }
  }

  // ------------------------------------------------------------------ 平らな場所
  private buildPads() {
    const sites = this.stage.sites;
    const tri = (poly: P2[], y: (x: number, z: number) => number, buf: Buf, c: THREE.Color | null, uvs: boolean) => {
      const f = THREE.ShapeUtils.triangulateShape(poly.map(([x, z]) => new THREE.Vector2(x, z)), []);
      for (const [a, b, d] of f) {
        const p = [a, b, d].map((k) => [poly[k][0], y(poly[k][0], poly[k][1]), poly[k][1]]);
        // 上向きにそろえる
        const cr = (p[1][0] - p[0][0]) * (p[2][2] - p[0][2]) - (p[1][2] - p[0][2]) * (p[2][0] - p[0][0]);
        const q = cr > 0 ? [p[0], p[2], p[1]] : p;
        buf.tri(q[0], q[1], q[2], c, uvs ? q.flatMap((v) => [v[0] / 6, v[2] / 6]) : undefined);
      }
    };
    const centroid = (poly: P2[]) => { let x = 0, z = 0; for (const p of poly) { x += p[0]; z += p[1]; } return [x / poly.length, z / poly.length]; };
    for (const pad of sites.pads) {
      const [cx, cz] = centroid(pad.poly);
      const asphalt = pad.surface === 'asphalt';
      const top = (x: number, z: number) => padH(pad, x, z) + 0.02;
      tri(pad.poly, top, this.bin(cx, cz, asphalt ? 'padA' : 'padC'), asphalt ? null : C.padConc, asphalt);
      // 縁: 岸壁・防波堤は海底まで、その他は 0.6 m のスカート
      const n = pad.poly.length;
      for (let k = 0; k < n; k++) {
        const a = pad.poly[k], b = pad.poly[(k + 1) % n];
        const sea = pad.standalone || pad.quay.includes(k);
        const ya = top(a[0], a[1]), yb = top(b[0], b[1]);
        const buf = this.bin((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 'conc');
        if (sea) buf.quad([a[0], -5, a[1]], [b[0], -5, b[1]], [b[0], yb, b[1]], [a[0], ya, a[1]], C.concOld);
        else if (!pad.road || !this.alongRoad(pad, a, b)) buf.quad([a[0], ya - 0.7, a[1]], [b[0], yb - 0.7, b[1]], [b[0], yb, b[1]], [a[0], ya, a[1]], C.concDark);
      }
      // 柵・パラペット・車止め (内側へ 0.2〜0.6 m)
      for (const f of pad.fence) {
        const a = pad.poly[f.edge], b = pad.poly[(f.edge + 1) % n];
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 0.5) continue;
        const ux = (b[0] - a[0]) / L, uz = (b[1] - a[1]) / L;
        let nx = -uz, nz = ux; if ((cx - a[0]) * nx + (cz - a[1]) * nz < 0) { nx = -nx; nz = -nz; }
        const mx = (a[0] + b[0]) / 2 + nx * 0.35, mz = (a[1] + b[1]) / 2 + nz * 0.35, y = top(mx, mz);
        const buf = this.bin(mx, mz, 'conc');
        const t = f.height > 0.5 ? 0.35 : 0.25;
        buf.box([mx, 0, mz], ux, uz, L / 2, t, y - 0.3, y + f.height, f.height > 0.5 ? C.conc : C.curb);
      }
    }
    // 島 (縁石 + 植え込み)
    for (const isl of sites.islands) {
      const [cx, cz] = centroid(isl.poly);
      const yAt = (x: number, z: number) => { const p = padAt(sites, x, z); return p ? padH(p, x, z) : this.stage.terrain.hf.sample(x, z); };
      tri(isl.poly, (x, z) => yAt(x, z) + 0.3, this.bin(cx, cz, 'green'), C.islandGrass, false);
      const buf = this.bin(cx, cz, 'conc'), n = isl.poly.length;
      for (let k = 0; k < n; k++) {
        const a = isl.poly[k], b = isl.poly[(k + 1) % n], ya = yAt(a[0], a[1]), yb = yAt(b[0], b[1]);
        buf.quad([a[0], ya - 0.2, a[1]], [b[0], yb - 0.2, b[1]], [b[0], yb + 0.3, b[1]], [a[0], ya + 0.3, a[1]], C.curbW);
      }
    }
  }
  /** 辺が接している道路の舗装に沿っているか (スカートを付けない) */
  private alongRoad(pad: Pad, a: P2, b: P2) {
    const r = pad.road!, m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const hit = this.stage.net.query(m[0], m[1], 2.5);
    return !!hit && hit.road === r;
  }

  // ------------------------------------------------------------------ 標識
  private buildSigns() {
    const rs = this.stage.roadside, A = this.atlas, W = A.white, wuv = [W[0], W[1]];
    const BACK = col(0x8d9298), WHITE = col(0xffffff);
    const face = (buf: Buf, b: Board, sgn: number, key: string | null) => {
      const nx = b.nx * sgn, nz = b.nz * sgn, rx = nz, rz = -nx;
      const cx = b.x + nx * 0.012, cz = b.z + nz * 0.012, hw = b.w / 2, hh = b.h / 2;
      const p = (u: number, v: number) => [cx + rx * u * hw, b.y + v * hh, cz + rz * u * hw];
      const uv = key ? A.uv.get(key) : undefined;
      const uvs = uv ? [uv[0], uv[1], uv[2], uv[1], uv[2], uv[3], uv[0], uv[3]] : [W[0], W[1], W[0], W[1], W[0], W[1], W[0], W[1]];
      buf.quad(p(-1, -1), p(1, -1), p(1, 1), p(-1, 1), uv ? WHITE : BACK, uvs);
    };
    for (const b of rs.boards) {
      const buf = this.bin(b.x, b.z, 'sign');
      face(buf, b, 1, b.face.key);
      face(buf, b, -1, b.back ? b.back.key : null);
    }
    for (const p of rs.posts) this.column(this.bin(p.x, p.z, 'sign'), p.x, p.z, p.y0, p.y1, p.r, col(p.color), wuv);
    for (const bm of rs.beams) {
      const [ax, ay, az] = bm.a, [bx, by, bz] = bm.b;
      const L = Math.hypot(bx - ax, bz - az) || 1, ux = (bx - ax) / L, uz = (bz - az) / L, my = (ay + by) / 2, hh = Math.min(bm.size, 0.8) / 2;
      this.bin((ax + bx) / 2, (az + bz) / 2, 'sign').box([(ax + bx) / 2, 0, (az + bz) / 2], ux, uz, L / 2, bm.size / 2, my - hh, my + hh, col(bm.color), wuv);
    }
  }

  // ------------------------------------------------------------------ 小物 (インスタンス)
  private place(x: number, y: number, z: number, rotY: number, sx = 1, sy = 1, sz = 1) {
    this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, rotY);
    this.m.compose(this.v.set(x, y, z), this.q, this.sc.set(sx, sy, sz));
    return this.m;
  }
  /** cull: カメラの近く (基準の半径 × cull) だけ描く。0 = いつも全部 (動かすもの) */
  private instanced(geo: THREE.BufferGeometry, mat: THREE.Material, n: number, shadow = false, cull = 1) {
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
    mesh.count = n; mesh.frustumCulled = false; mesh.castShadow = shadow; mesh.receiveShadow = false;
    this.group.add(mesh);
    if (cull > 0) this.toCull.push([mesh, cull]);
    return mesh;
  }

  private buildProps() {
    const rs = this.stage.roadside;
    const plain = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.15 });
    // デリニエーター: 柱 (白) + 両面の反射体
    {
      const post = tint(new THREE.CylinderGeometry(0.034, 0.034, 1.05, 6).translate(0, 0.5, 0), 0xe9e9e4);
      const refl = new THREE.CircleGeometry(0.055, 10);
      const front = refl.clone().translate(0, 0.93, 0.036), back = refl.clone().rotateY(Math.PI).translate(0, 0.93, -0.036);
      const n = rs.delineators.length;
      const mp = this.instanced(post, plain, n), mf = this.instanced(front, this.reflMat, n), mb = this.instanced(back, this.reflMat, n);
      const c = new THREE.Color();
      rs.delineators.forEach((d, k) => {
        const m = this.place(d.x, d.y, d.z, Math.atan2(d.dx, d.dz));
        mp.setMatrixAt(k, m); mf.setMatrixAt(k, m); mb.setMatrixAt(k, m);
        mf.setColorAt(k, c.setHex(d.colorF)); mb.setColorAt(k, c.setHex(d.colorB));
      });
    }
    // カーブミラー: 橙の柱と枠 + 鏡 (少し下向き)
    {
      const tilt = new THREE.Matrix4().makeRotationX(0.12);
      const frame = mergeGeometries([
        tint(new THREE.CylinderGeometry(0.045, 0.045, 3.0, 8).translate(0, 1.5, 0), 0xe8731a),
        tint(new THREE.CylinderGeometry(0.44, 0.44, 0.07, 20).rotateX(Math.PI / 2).applyMatrix4(tilt).translate(0, 2.75, 0.08), 0xe8731a),
      ])!;
      const glass = new THREE.CircleGeometry(0.39, 20).applyMatrix4(tilt).translate(0, 2.75, 0.122);
      const n = rs.mirrors.length;
      const mf = this.instanced(frame, plain, n, true), mg = this.instanced(glass, this.mirrorMat, n);
      rs.mirrors.forEach((p, k) => { const m = this.place(p.x, p.y, p.z, Math.atan2(p.dx, p.dz)); mf.setMatrixAt(k, m); mg.setMatrixAt(k, m); });
    }
  }

  private buildPort() {
    const rs = this.stage.roadside;
    // コンテナ (波板のテクスチャ × 色)
    {
      const { c, ctx } = makeCanvas(64, 16);
      for (let x = 0; x < 64; x++) { const v = 200 + 55 * Math.max(0, Math.sin((x / 64) * Math.PI * 2 * 16)); ctx.fillStyle = `rgb(${v},${v},${v})`; ctx.fillRect(x, 0, 1, 16); }
      ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.fillRect(0, 0, 64, 1); ctx.fillRect(0, 15, 64, 1);
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, metalness: 0.2 });
      const geo = new THREE.BoxGeometry(2.44, 2.59, 12.19).translate(0, 1.295, 0);
      const mesh = this.instanced(geo, mat, rs.containers.length, true, 2.5);
      mesh.receiveShadow = true;
      const col2 = new THREE.Color();
      rs.containers.forEach((ct, k) => { mesh.setMatrixAt(k, this.place(ct.x, ct.y, ct.z, ct.rot)); mesh.setColorAt(k, col2.setHex(ct.color)); });
    }
    // 門型クレーン (海側が +z)
    for (const cr of rs.cranes) {
      const b = new Buf(), RED = col(0xc0392b), WH = col(0xe6e6e0), DK = col(0x4a4d52);
      for (const x of [-12, 12]) for (const z of [-8, 8]) b.box([x, 0, z], 0, 1, 0.7, 0.7, 0, 31, RED);
      for (const z of [-8, 8]) b.box([0, 0, z], 1, 0, 12.7, 0.8, 29, 31.5, RED);
      for (const x of [-12, 12]) b.box([x, 0, 0], 0, 1, 8.7, 0.8, 3, 4.2, RED), b.box([x, 0, 0], 0, 1, 8.7, 0.8, 29, 31.5, RED);
      for (const x of [-3, 3]) b.box([x, 0, 10], 0, 1, 42, 0.6, 33, 35.5, WH);       // ブーム (陸側 −32 → 海側 +52)
      b.box([0, 0, 10], 0, 1, 42, 3.6, 35.5, 35.8, WH);
      b.box([0, 0, -18], 0, 1, 5, 3.4, 35.8, 39.5, WH);                               // 機械室
      for (const x of [-3, 3]) b.box([x, 0, -6], 0, 1, 0.5, 0.5, 35.8, 50, RED);     // 頂部の柱
      b.box([0, 0, -6], 1, 0, 3.5, 0.6, 49, 50.5, RED);
      b.box([0, 0, 6], 0, 1, 1.4, 1.2, 30, 33, DK);                                    // 運転室 + トロリー
      const mesh = new THREE.Mesh(b.geometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
      mesh.position.set(cr.x, cr.y, cr.z); mesh.rotation.y = cr.rot; mesh.castShadow = true; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // 漁船 (長さ 12 m の型を伸縮)
    if (rs.boats.length) {
      const hull = new Buf(), top = new Buf(), W = col(0xffffff), DK = col(0x3d3a36), DECK = col(0x8d8577);
      const outline: P2[] = [[-1.9, -6], [1.9, -6], [2.0, 1.5], [0, 6], [-2.0, 1.5]];
      const lo = outline.map(([x, z]) => [x * 0.55, -0.7, z * 0.92]), hi = outline.map(([x, z]) => [x, 1.3, z]);
      for (let k = 0; k < outline.length; k++) { const j = (k + 1) % outline.length; hull.quad(lo[k], lo[j], hi[j], hi[k], W); }
      hull.tri(hi[0], hi[1], hi[2], DECK); hull.tri(hi[0], hi[2], hi[3], DECK); hull.tri(hi[0], hi[3], hi[4], DECK);
      top.box([0, 0, -2.2], 0, 1, 1.8, 1.25, 1.3, 3.4, W);
      top.box([0, 0, -2.2], 0, 1, 1.85, 1.3, 2.6, 2.9, DK);                    // 窓の帯
      top.box([0, 0, 0.6], 0, 1, 0.08, 0.08, 1.3, 7.5, W);                     // マスト
      top.box([0, 0, -2.2], 0, 1, 2.0, 1.35, 3.4, 3.55, DK);
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.05 });
      const n = rs.boats.length;
      const mh = this.instanced(hull.geometry(), mat, n, true, 0), mt = this.instanced(top.geometry(), mat, n, true, 0);
      const c2 = new THREE.Color();
      const items = rs.boats.map((b) => ({ x: b.x, z: b.z, rot: b.rot, s: b.len / 12 }));
      rs.boats.forEach((b, k) => mh.setColorAt(k, c2.setHex(b.color)));
      this.boats = { hull: mh, top: mt, items };
      this.updateBoats(0);
    }
    // 消波ブロック (4 本足)
    if (rs.tetrapods.length) {
      const legs: THREE.BufferGeometry[] = [];
      for (const d of [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]) {
        const dir = new THREE.Vector3(...d).normalize();
        const g = new THREE.CylinderGeometry(0.55, 0.24, 1.3, 7).translate(0, 0.65, 0);
        g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
        legs.push(g);
      }
      const geo = mergeGeometries(legs)!;
      const mesh = this.instanced(geo, new THREE.MeshStandardMaterial({ color: 0xa9a69d, roughness: 0.95 }), rs.tetrapods.length, false, 2);
      mesh.receiveShadow = true;
      rs.tetrapods.forEach((t, k) => {
        this.q.setFromEuler(this.e.set(t.rx, t.ry, t.rz));
        this.m.compose(this.v.set(t.x, t.y, t.z), this.q, this.sc.set(1, 1, 1));
        mesh.setMatrixAt(k, this.m);
      });
    }
    // 防波堤の灯台 (赤・白)
    for (const h of rs.harborLights) {
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 1.0, 8.5, 14).translate(0, 4.25, 0), new THREE.MeshStandardMaterial({ color: h.red ? 0xc9302c : 0xf0f0ea, roughness: 0.5 }));
      tower.position.set(h.x, h.y, h.z); tower.castShadow = true;
      const mat = new THREE.MeshBasicMaterial({ color: 0x555555 });
      const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.9, 12).translate(0, 9.0, 0), mat);
      const cap = new THREE.Mesh(new THREE.ConeGeometry(0.6, 0.6, 12).translate(0, 9.75, 0), new THREE.MeshStandardMaterial({ color: 0x333333 }));
      lamp.position.copy(tower.position); cap.position.copy(tower.position);
      this.group.add(tower, lamp, cap);
      this.harbor.push({ mat, red: h.red, phase: h.red ? 0 : 0.5 });
    }
  }

  private updateBoats(t: number) {
    const b = this.boats; if (!b) return;
    b.items.forEach((it, k) => {
      const ph = t * 0.0011 + k * 1.7;
      this.q.setFromEuler(this.e.set(Math.sin(ph * 0.8) * 0.02, it.rot, Math.sin(ph) * 0.035, 'YXZ'));
      this.m.compose(this.v.set(it.x, Math.sin(ph * 1.3) * 0.06, it.z), this.q, this.sc.set(it.s, it.s, it.s));
      b.hull.setMatrixAt(k, this.m); b.top.setMatrixAt(k, this.m);
    });
    b.hull.instanceMatrix.needsUpdate = true; b.top.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ 岬の灯台
  private buildLighthouse() {
    const L = this.stage.roadside.lighthouse;
    if (!L) return;
    const g = new THREE.Group(); g.position.set(L.x, L.y, L.z);
    const white = new THREE.MeshStandardMaterial({ color: 0xf2f1ec, roughness: 0.5 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2d3033, roughness: 0.6, metalness: 0.3 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, shadow = true) => { const m = new THREE.Mesh(geo, mat); m.castShadow = shadow; m.receiveShadow = true; g.add(m); return m; };
    add(new THREE.BoxGeometry(7, 3.2, 5).translate(0, 1.0, 3.6), white);                           // 付属舎
    add(new THREE.CylinderGeometry(1.55, 2.3, 19, 20).translate(0, 9.0, 0), white);
    add(new THREE.CylinderGeometry(2.25, 2.25, 0.35, 20).translate(0, 18.6, 0), dark);             // 回廊
    add(new THREE.CylinderGeometry(2.2, 2.2, 0.9, 20, 1, true).translate(0, 19.2, 0), dark);        // 手すり
    add(new THREE.CylinderGeometry(1.25, 1.25, 2.4, 14).translate(0, 20.0, 0), this.lanternMat, false);
    add(new THREE.ConeGeometry(1.55, 1.5, 14).translate(0, 22.0, 0), dark);
    // 回る光の帯 (夜だけ)
    const beamGeo = new THREE.CylinderGeometry(16, 0.5, 700, 20, 8, true).rotateZ(-Math.PI / 2).translate(350, 0, 0);
    const pos = beamGeo.getAttribute('position'), colr: number[] = [];
    for (let k = 0; k < pos.count; k++) { const u = Math.max(0, Math.min(1, pos.getX(k) / 700)), a = 0.07 * Math.pow(1 - u, 2.2); colr.push(a, a * 0.95, a * 0.82); }
    beamGeo.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3));
    for (const r of [0, Math.PI]) { const m = new THREE.Mesh(beamGeo, this.beamMat); m.rotation.y = r; m.frustumCulled = false; m.renderOrder = 5; this.beams.add(m); }
    this.beams.position.y = 20.0;
    this.beams.visible = false;
    g.add(this.beams);
    this.group.add(g);
  }

  // ------------------------------------------------------------------ 波打ち際
  private buildFoam() {
    const hf = this.stage.terrain.hf, sites = this.stage.sites;
    const { c, ctx } = makeCanvas(256, 64);
    ctx.clearRect(0, 0, 256, 64);
    for (let k = 0; k < 900; k++) {
      const x = Math.random() * 256, y = Math.pow(Math.random(), 0.7) * 64, a = (1 - y / 64) * 0.55;
      ctx.fillStyle = `rgba(255,255,255,${a})`; ctx.fillRect(x, y, 6 + Math.random() * 24, 1 + Math.random() * 2);
    }
    const g2 = ctx.createLinearGradient(0, 0, 0, 64); g2.addColorStop(0, 'rgba(255,255,255,.75)'); g2.addColorStop(0.25, 'rgba(255,255,255,.25)'); g2.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g2; ctx.fillRect(0, 0, 256, 64);
    const tex = new THREE.CanvasTexture(c); tex.wrapS = THREE.RepeatWrapping; tex.colorSpace = THREE.SRGBColorSpace;
    this.foamMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6 });
    // 岸線: 各 x で海から陸へ進み、地面が 0 を超える所
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    let prev: { x: number; z: number } | null = null, n = 0;
    const BOUNDS = this.stage.def.bounds, coastZ = this.stage.def.coastZ;
    for (let x = BOUNDS.x0 + 4; x <= BOUNDS.x1 - 4; x += 6) {
      let z = coastZ(x) - 160, ok = false;
      if (hf.sample(x, z) > 0) { prev = null; continue; }
      for (; z < coastZ(x) + 200; z += 1) if (hf.sample(x, z) > 0.02) { ok = true; break; }
      if (!ok || padAt(sites, x, z + 1) || padAt(sites, x, z - 6)) { prev = null; continue; }
      if (hf.sample(x, z + 4) - hf.sample(x, z) > 2.5) { prev = null; continue; }     // 崖・岸壁は白波なし
      if (prev && Math.abs(z - prev.z) > 14) prev = null;
      const k = n; n += 2;
      pos.push(x, 0.05, z - 7, x, 0.05, z + 1.2);
      uv.push(x / 24, 0, x / 24, 1);
      if (prev) idx.push(k - 2, k, k - 1, k - 1, k, k + 1);
      prev = { x, z };
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.foamMat); mesh.renderOrder = 1; mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  // ------------------------------------------------------------------ 時間帯・毎フレーム
  applyTod(lamps: number) {
    const k = Math.min(1, lamps / 5);
    this.night = k;
    this.signMat.emissive.setRGB(0.55 * k, 0.55 * k, 0.55 * k);
    this.reflMat.color.setScalar(0.7 + 1.8 * k);
    this.lanternMat.color.setRGB(0.6 + 1.6 * k, 0.6 + 1.5 * k, 0.55 + 1.1 * k);
    this.beams.visible = k > 0.15;
    this.beamMat.opacity = k;
    if (this.foamMat) this.foamMat.color.setScalar(1 - 0.75 * k);
  }
  setEnvMap(env: THREE.Texture | null) { this.mirrorMat.envMap = env; this.mirrorMat.needsUpdate = true; }

  /** 小物を描く半径の基準 (画質の 細部の距離) */
  setRadius(r: number) { this.near.setRadius(r); }
  update(now: number, cam?: THREE.Vector3) {
    if (cam) this.near.update(cam.x, cam.z);
    const t = now / 1000;
    this.beams.rotation.y = -t * (Math.PI * 2 / 12);
    for (const h of this.harbor) {
      // 4 秒ごとに 1 回光る (赤と白は半周期ずらす)
      const on = this.night > 0.15 && ((t / 4 + h.phase) % 1) < 0.22;
      if (on) h.mat.color.setRGB(h.red ? 3 : 2.6, h.red ? 0.35 : 2.6, h.red ? 0.25 : 2.4);
      else h.mat.color.setHex(h.red ? 0x5a2020 : 0x6a6a64);
    }
    this.updateBoats(now);
    if (this.foamMat?.map) this.foamMat.map.offset.set(t * 0.01, 0.12 * Math.sin(t * 0.9));
  }

  stats() { return { near: this.near.stats(), delineators: this.stage.roadside.delineators.length, boards: this.stage.roadside.boards.length, atlasKeys: this.atlas.uv.size }; }
}

/** ジオメトリに頂点色を付ける (結合用) */
function tint(g: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) { a[k * 3] = c.r; a[k * 3 + 1] = c.g; a[k * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

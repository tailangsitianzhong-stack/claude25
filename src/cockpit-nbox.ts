/**
 * 車内 (背の高い軽の箱形ワゴン。ホンダ N-BOX の雰囲気。右ハンドル・CVT・ロゴ類なし)
 *
 * 寸法の基準
 * - 屋根・ピラー・窓・天井の内張りは 外装 (carbody-nbox.ts) のものが見える。ここでは ベルトラインより下 (ダッシュ・ドアの内張り・床・シート) と
 *   ルームミラー・サンバイザーを作る。床は 低く平ら (y0.34)、天井まで 1.3m 以上ある
 * - ドライバー: 身長 175cm。座面が高く 背もたれが立っている (約 20°)。H点 (y0.62, z0.08)、肩 (y1.04, z0.25)、目 (y1.27, z0.20)
 *   = 目の高さが 高く ボンネットが短いので 前の路面が 近くまで見える
 * - ハンドル: 直径 370mm の 3 本スポーク (ウレタン)、傾き 30° (寝かせ気味)、中心は H点の 0.33m 前・0.33m 上
 * - メーター: ダッシュの上 (ハンドルの上から見る) の 横長の液晶。速度の数字・回転の帯・シフト位置・燃料・水温。
 *   ダッシュ中央に 大きな画面 (地図 + 情報)。シフトは ダッシュから突き出た インパネシフト (P R N D)。ペダルは 2 つ
 *
 * 車ローカル座標: x=右, y=上 (地面=0), z=後ろ (前方は -z)。運転席は x=+0.30 (右)
 */
import * as THREE from 'three';
import { makeCanvas } from './textures';
import { type V2, extrudeZY, rbox, mat4 } from './body-kit';
import { type CockpitLike, type CockpitState, Batcher, noiseTex, mergeChildren, solveIK, placeSegment, quad, clamp, v3, UP } from './cockpit';

const DX = 0.30;                                     // 運転席の中心 x (右ハンドル)
export const EYE_NB = new THREE.Vector3(DX, 1.29, 0.2);
const MIRROR_W = 0.2, MIRROR_H = 0.055;
const SHOULDER_L = v3(DX - 0.2, 1.04, 0.25), SHOULDER_R = v3(DX + 0.2, 1.04, 0.25);
const HIP_L = v3(DX - 0.09, 0.62, 0.08), HIP_R = v3(DX + 0.09, 0.62, 0.08);
const UPPER_ARM = 0.32, FOREARM = 0.27, THIGH = 0.44, SHIN = 0.43;
const WRIST_D = 0.085;
const WHEEL_POS = v3(DX, 0.95, -0.25);
const WHEEL_TILT = (30 * Math.PI) / 180;
const WHEEL_R = 0.185;
const PEDAL_Z = -0.74;
const PEDAL_Y = 0.77;
const SEL_PIVOT = v3(0.115, 0.82, -0.545);           // インパネシフトの根元 (センターパネルの中)
const SEL_LEN = 0.11;
const FLOOR = 0.34;
const XW = 0.665;                                    // 内張りの x (左右)
const Z_GATE_IN = 1.72;                              // リアゲートの内側の面 (外装の Z_DECK より少し前)

interface Limb { upper: THREE.Mesh; lower: THREE.Mesh; j0: THREE.Mesh; j1: THREE.Mesh; j2: THREE.Mesh }
interface Pose { p: THREE.Vector3; q: THREE.Quaternion }
const newPose = (): Pose => ({ p: new THREE.Vector3(), q: new THREE.Quaternion() });
/** シフト位置 (P R N D) の段: ギア → 段の角度 */
const slotOf = (g: number) => (g < 0 ? -1 : g === 0 ? 0 : 1);
const SLOT_ANGLE: Record<string, number> = { '-1': -0.3, '0': -0.12, '1': 0.08 };

export class NboxCockpit implements CockpitLike {
  readonly group = new THREE.Group();
  readonly head = new THREE.Group();
  readonly eye = EYE_NB;
  readonly mirror: THREE.Mesh;
  readonly mirrorAssembly = new THREE.Group();
  readonly mirrorCenter = new THREE.Vector3();
  readonly mirrorRight = new THREE.Vector3();
  readonly mirrorUp = new THREE.Vector3();
  readonly mirrorNormal = new THREE.Vector3();
  readonly mirrorW = MIRROR_W;
  readonly mirrorH = MIRROR_H;

  private mats: THREE.MeshStandardMaterial[] = [];
  private envMats: THREE.MeshStandardMaterial[] = [];
  private wheelSpin = new THREE.Group();
  private wheelTilt = new THREE.Group();
  private meter = makeCanvas(768, 224);
  private meterTex: THREE.CanvasTexture;
  private meterKey = '';
  private meterAcc = 0;
  private screen = makeCanvas(512, 320);
  private screenTex: THREE.CanvasTexture;
  private mapImg = makeCanvas(512, 320);
  private lastInfo = '';
  private night = false;
  private pedals = { gas: new THREE.Group(), brake: new THREE.Group() };
  private selector = new THREE.Group();
  private arm: Record<'L' | 'R', Limb>;
  private leg: Record<'L' | 'R', Limb>;
  private hand = { L: new THREE.Group(), R: new THREE.Group() };
  private shoe = { L: new THREE.Group(), R: new THREE.Group() };

  private selAnim = 1;
  private selFrom = 1;
  private selTo = 1;
  private selAngle = SLOT_ANGLE['1'];
  private footOnBrake = 0;
  private water = 0.4;
  private fuel = 0.72;

  constructor(mirrorTex: THREE.Texture) {
    const B = new Batcher();

    // ---------------- 材質 (明るめの灰色と黒の 2 トーン・布のシート) ----------------
    const grain = noiseTex(61, 128, 24);
    const clothTex = noiseTex(63, 130, 40, 256, (ctx, s) => { for (let y = 0; y < s; y += 6) { ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(0, y, s, 2); } });
    const carpetTex = noiseTex(65, 110, 70);
    const urethaneTex = noiseTex(67, 118, 26, 128);
    grain.repeat.set(6, 6); clothTex.repeat.set(3, 3); carpetTex.repeat.set(5, 5);
    const M = (p: THREE.MeshStandardMaterialParameters, fill = true) => {
      const m = new THREE.MeshStandardMaterial(p);
      if (fill) this.mats.push(m);
      return m;
    };
    const dashTop = M({ color: 0x26272a, roughness: 0.85, map: grain });           // 上面 (映り込みを避けて黒)
    const dashLow = M({ color: 0x9c978d, roughness: 0.8, map: grain });            // 下半分 (明るい灰色)
    const trim = M({ color: 0x7a776f, roughness: 0.8, map: grain });               // 内張り
    const trimDark = M({ color: 0x141517, roughness: 0.6 });
    const piano = M({ color: 0x050506, roughness: 0.12, metalness: 0.3 });
    const carpet = M({ color: 0x232325, roughness: 1, map: carpetTex });
    const cloth = M({ color: 0x3b3c40, roughness: 0.95, map: clothTex });
    const clothLight = M({ color: 0x6a6862, roughness: 0.95, map: clothTex });
    const urethane = M({ color: 0x1b1b1d, roughness: 0.7, map: urethaneTex });
    const metal = M({ color: 0xa4aab0, roughness: 0.25, metalness: 0.9 });
    const satin = M({ color: 0x8e949a, roughness: 0.4, metalness: 0.7 });
    const rubber = M({ color: 0x161616, roughness: 0.85 });
    const black = M({ color: 0x0a0a0b, roughness: 0.5 });
    const jacket = M({ color: 0x6b5a48, roughness: 0.85, map: clothTex });
    const jeans = M({ color: 0x2d3a55, roughness: 0.9, map: carpetTex });
    const skin = M({ color: 0xc89a7c, roughness: 0.7 });
    const belt = M({ color: 0x26262a, roughness: 0.8, map: clothTex });
    const shoeM = M({ color: 0x5a4636, roughness: 0.6 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x8fa6b8, roughness: 0.05, transparent: true, opacity: 0.06, depthWrite: false, side: THREE.DoubleSide });
    this.envMats.push(metal, satin, piano, glass);
    const faceTex = (w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) => {
      const { c, ctx } = makeCanvas(w, h); draw(ctx);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
    };

    // ---------------- 床 (低く平ら) ・トーボード・荷室の床 ----------------
    B.add(new THREE.BoxGeometry(2 * XW, 0.02, 2.5), carpet, mat4([0, FLOOR, 0.25]));
    B.add(extrudeZY([[-1.02, FLOOR], [-0.86, FLOOR], [-1.02, 0.64]], -XW, XW), carpet);
    B.add(new THREE.BoxGeometry(2 * XW, 0.02, 0.36), carpet, mat4([0, 0.5, 1.54]));                 // 荷室の床 (後席の後ろ)
    B.add(new THREE.BoxGeometry(2 * XW, 0.16, 0.02), trimDark, mat4([0, 0.42, 1.36]));
    B.add(rbox(0.09, 0.03, 0.2, 0.01), rubber, mat4([DX - 0.24, FLOOR + 0.05, -0.8], [0.5, 0, 0]));    // 左足の フットレスト

    // ---------------- 内張り (ベルトラインより下。ガラスの内側の柱は 外装の黒) ----------------
    for (const s of [-1, 1]) {
      const x0 = s * XW, x1 = s * (XW + 0.03), lo = Math.min(x0, x1), hi = Math.max(x0, x1);
      // 足元の横 (ダッシュの下) と 前席ドア・スライドドア・後ろの壁 (タイヤハウスの出っぱり)
      B.add(extrudeZY([[-1.04, FLOOR], [1.72, FLOOR], [1.72, 1.03], [-1.04, 1.03]], lo, hi), trim);
      B.add(rbox(0.1, 0.2, 0.62, 0.04), trim, mat4([s * (XW - 0.03), 0.47, 1.5]));
      // 前席ドア: 上端のパッド・肘掛け・ドアポケット・取っ手・窓のスイッチ・スピーカー
      B.add(rbox(0.05, 0.04, 1.02, 0.015), dashTop, mat4([s * (XW - 0.01), 1.03, -0.42]));
      B.add(rbox(0.07, 0.045, 0.34, 0.018), clothLight, mat4([s * (XW - 0.035), 0.82, -0.08]));
      B.add(rbox(0.05, 0.1, 0.46, 0.012), trimDark, mat4([s * (XW - 0.03), 0.5, -0.4]));
      B.add(rbox(0.02, 0.03, 0.09, 0.008), satin, mat4([s * (XW - 0.012), 0.92, -0.42]));
      B.add(rbox(0.03, 0.05, 0.13, 0.01), trimDark, mat4([s * (XW - 0.02), 0.92, -0.42]));
      B.add(new THREE.CylinderGeometry(0.075, 0.075, 0.01, 24), black, mat4([s * (XW - 0.004), 0.55, -0.78], [0, 0, Math.PI / 2]));
      for (let i = -2; i <= 2; i++) B.add(new THREE.BoxGeometry(0.004, 0.003, 0.13), trimDark, mat4([s * (XW - 0.01), 0.55 + i * 0.024, -0.78]));
      for (const z of [-0.14, -0.09]) B.add(rbox(0.03, 0.012, 0.04, 0.004), black, mat4([s * (XW - 0.04), 0.85, z]));
      // ドアの境目 (前席ドア / スライドドア)・スライドドアの取っ手と 窓の下のパッド
      B.add(new THREE.BoxGeometry(0.004, 0.68, 0.006), trimDark, mat4([s * (XW - 0.001), 0.69, 0.135]));
      B.add(new THREE.BoxGeometry(0.004, 0.68, 0.006), trimDark, mat4([s * (XW - 0.001), 0.69, 0.99]));
      B.add(rbox(0.04, 0.12, 0.03, 0.012), trimDark, mat4([s * (XW - 0.02), 0.86, 0.24]));
      B.add(rbox(0.05, 0.04, 0.82, 0.015), dashTop, mat4([s * (XW - 0.01), 1.03, 0.57]));
      B.add(rbox(0.05, 0.12, 0.3, 0.02), trimDark, mat4([s * (XW - 0.02), 0.62, 0.62]));
      // B ピラーの内張り (窓の間) と シートベルトの付け根
      B.add(rbox(0.04, 0.66, 0.09, 0.015), trim, mat4([s * (XW - 0.01), 1.37, 0.145]));
      B.add(rbox(0.05, 0.07, 0.04, 0.012), trimDark, mat4([s * (XW - 0.035), 1.48, 0.16]));
      // 天井の 取っ手 (助手席・後席)
      if (s < 0) B.add(rbox(0.03, 0.03, 0.18, 0.01), trimDark, mat4([s * 0.6, 1.66, -0.1]));
    }
    // リアゲートの内側 (ガラスより下)
    B.add(new THREE.BoxGeometry(2 * XW, 0.6, 0.02), trim, mat4([0, 0.82, Z_GATE_IN]));
    B.add(rbox(0.16, 0.04, 0.03, 0.01), trimDark, mat4([0, 1.0, Z_GATE_IN - 0.02]));

    // ---------------- ダッシュボード (平らで 奥行きがある。上は黒・下は明るい灰色) ----------------
    {
      // 上面 (黒): ガラスの根元から 手前の角まで。下 (明るい灰色): 角から下の面。境目は 内側で 共有する
      const top: V2[] = [[-1.06, 1.0], [-0.8, 0.99], ...quad([-0.66, 0.986], [-0.58, 0.985], [-0.56, 0.957]), [-0.555, 0.925]];
      const cut: V2[] = [[-0.62, 0.9], [-1.06, 0.94]];
      const low: V2[] = [[-0.555, 0.925], [-0.53, 0.86], [-0.52, 0.76], ...quad([-0.52, 0.7], [-0.53, 0.64], [-0.6, 0.61]), [-0.86, 0.58], [-1.06, 0.6], [-1.06, 0.94], [-0.62, 0.9]];
      // 運転席の前は 膝の上が えぐれる (柱の下)
      const knee: V2[] = [[-0.555, 0.925], [-0.56, 0.86], [-0.6, 0.78], [-0.66, 0.72], [-0.9, 0.66], [-1.06, 0.66], [-1.06, 0.94], [-0.62, 0.9]];
      B.add(extrudeZY([...top, ...cut], -XW, XW, 0.004), dashTop);
      B.add(extrudeZY(low, -XW, -0.16, 0.003), dashLow);
      B.add(extrudeZY(knee, 0.16, XW, 0.003), dashLow);
      // 助手席の前: 上の トレイ (くぼみ) と アッパーボックスの目地
      B.add(rbox(0.36, 0.008, 0.16, 0.01), trimDark, mat4([-0.36, 1.004, -0.72]));
      B.add(new THREE.BoxGeometry(0.4, 0.004, 0.004), black, mat4([-0.36, 0.905, -0.552]));
      B.add(rbox(0.07, 0.016, 0.014, 0.005), satin, mat4([-0.36, 0.88, -0.55]));
      // デフロスターの吹き出し (ガラスの根元)
      for (let i = 0; i < 12; i++) B.add(new THREE.BoxGeometry(0.07, 0.003, 0.012), black, mat4([-0.55 + i * 0.1, 1.03, -0.93], [-0.12, 0, 0]));
      // 吹き出し口 (左右の端・中央の画面の両脇)
      const vent = (x: number, y: number, z: number, w = 0.1) => {
        B.add(rbox(w, 0.065, 0.03, 0.012), trimDark, mat4([x, y, z]));
        for (let i = 0; i < 4; i++) B.add(new THREE.BoxGeometry(w - 0.012, 0.004, 0.02), dashLow, mat4([x, y - 0.024 + i * 0.016, z + 0.006], [0.2, 0, 0]));
      };
      vent(-0.6, 0.93, -0.55); vent(0.6, 0.93, -0.55); vent(-0.2, 0.93, -0.545, 0.07); vent(0.2, 0.93, -0.545, 0.07);
    }

    // ---------------- センターパネル (画面・エアコン・インパネシフト) ----------------
    {
      B.add(extrudeZY([[-0.62, 0.995], [-0.56, 0.995], [-0.54, 0.86], [-0.5, 0.62], [-0.58, 0.56], [-0.8, 0.6]], -0.16, 0.16, 0.006), dashLow);
      const faceZ = (y: number) => -0.54 + ((0.86 - y) / 0.24) * 0.04;      // パネルの 下半分の面の z
      B.add(rbox(0.26, 0.12, 0.02, 0.01), piano, mat4([0, 0.725, faceZ(0.725) - 0.004], [-0.165, 0, 0]));   // エアコンの 黒い艶の面
      // 中央の画面 (地図 + 情報)。黒い艶の額 (パネルの上から 少し手前に 出る)
      const SZ = -0.53, SY = 0.93;
      B.add(rbox(0.29, 0.17, 0.03, 0.012), piano, mat4([0, SY, SZ - 0.006], [-0.12, 0, 0]));
      this.drawMap();
      this.screenTex = new THREE.CanvasTexture(this.screen.c); this.screenTex.colorSpace = THREE.SRGBColorSpace; this.screenTex.anisotropy = 4;
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.25, 0.156), new THREE.MeshBasicMaterial({ map: this.screenTex, toneMapped: false }));
      scr.position.set(0, SY, SZ + 0.0105); scr.rotation.x = -0.12; this.group.add(scr);
      // エアコン (液晶の帯と ボタン)
      const acTex = faceTex(512, 96, (ctx) => {
        ctx.fillStyle = '#0b0c0e'; ctx.fillRect(0, 0, 512, 96);
        ctx.fillStyle = '#d9e2ea'; ctx.font = 'bold 34px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('25.0', 92, 48); ctx.fillText('AUTO', 256, 48);
        ctx.font = '22px Arial'; ctx.fillText('A/C', 420, 30);
        for (let i = 0; i < 5; i++) { ctx.fillStyle = i < 3 ? '#9fd0ff' : '#3a4048'; ctx.fillRect(372 + i * 20, 62 - i * 4, 14, 12 + i * 4); }
      });
      const ac = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.0375), new THREE.MeshBasicMaterial({ map: acTex, toneMapped: false }));
      const acY = 0.745, acZ = faceZ(acY) + 0.007;
      ac.position.set(0, acY, acZ); ac.rotation.x = -0.165; this.group.add(ac);
      for (const x of [-0.12, 0.12]) B.add(new THREE.CylinderGeometry(0.022, 0.023, 0.02, 20).rotateX(Math.PI / 2), satin, mat4([x, acY, acZ + 0.01]));
      for (let i = 0; i < 4; i++) B.add(rbox(0.04, 0.014, 0.01, 0.004), trimDark, mat4([-0.075 + i * 0.05, 0.69, faceZ(0.69) + 0.008], [-0.165, 0, 0]));
      B.add(rbox(0.03, 0.02, 0.012, 0.005), M({ color: 0xa01a14, roughness: 0.5 }), mat4([-0.08, 0.84, faceZ(0.84) + 0.005]));     // ハザード
      // シフトの案内板 (P R N D)
      const gateTex = faceTex(128, 256, (ctx) => {
        ctx.fillStyle = '#0d0e10'; ctx.fillRect(0, 0, 128, 256);
        ctx.fillStyle = '#050506'; ctx.fillRect(56, 20, 16, 216);
        ctx.fillStyle = '#c9ced4'; ctx.font = 'bold 30px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ['P', 'R', 'N', 'D', 'L'].forEach((t, i) => ctx.fillText(t, 28, 36 + i * 46));
      });
      const gate = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.1), new THREE.MeshStandardMaterial({ map: gateTex, roughness: 0.4 }));
      gate.position.set(SEL_PIVOT.x - 0.01, SEL_PIVOT.y - 0.005, faceZ(SEL_PIVOT.y - 0.005) + 0.002); gate.rotation.x = -0.165; this.group.add(gate);
    }
    // インパネシフト (ダッシュから斜めに突き出た 短いレバー)
    this.selector.position.copy(SEL_PIVOT);
    {
      const lever = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.011, SEL_LEN, 10).rotateX(Math.PI / 2).translate(0, 0, SEL_LEN / 2), metal);
      this.selector.add(lever);
      const knob = new THREE.Mesh(rbox(0.034, 0.06, 0.05, 0.016), urethane); knob.position.set(0, 0.012, SEL_LEN); knob.rotation.x = -0.4; this.selector.add(knob);
      const btn = new THREE.Mesh(rbox(0.014, 0.014, 0.006, 0.003), satin); btn.position.set(0.018, 0.02, SEL_LEN + 0.01); this.selector.add(btn);
    }
    this.selector.rotation.x = this.selAngle;
    this.group.add(this.selector);

    // ---------------- ステアリング (3 本スポーク・ウレタン) とコラム ----------------
    this.wheelTilt.position.copy(WHEEL_POS);
    this.wheelTilt.rotation.x = -WHEEL_TILT;
    this.group.add(this.wheelTilt);
    this.wheelTilt.add(this.wheelSpin);
    this.wheelSpin.add(new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R, 0.016, 14, 64), urethane));
    for (const [deg, w, len] of [[90, 0.05, WHEEL_R - 0.065], [270, 0.05, WHEEL_R - 0.065], [180, 0.06, WHEEL_R - 0.07]] as const) {
      const a = (deg * Math.PI) / 180;
      const sp = new THREE.Mesh(rbox(w, len, 0.014, 0.006), deg === 180 ? trimDark : satin);
      sp.position.set(Math.sin(a) * (WHEEL_R / 2 + 0.03), Math.cos(a) * (WHEEL_R / 2 + 0.03), -0.012);
      sp.rotation.z = -a; this.wheelSpin.add(sp);
    }
    {
      const pad = new THREE.Mesh(rbox(0.16, 0.12, 0.05, 0.035, 4), urethane); pad.position.set(0, -0.012, 0.004); this.wheelSpin.add(pad);
      for (const s of [-1, 1]) { const b = new THREE.Mesh(rbox(0.03, 0.05, 0.01, 0.006), trimDark); b.position.set(s * 0.115, -0.005, 0.004); this.wheelSpin.add(b); }
      this.wheelSpin.traverse((o) => { o.castShadow = true; });
    }
    const col = new THREE.Group(); col.position.copy(WHEEL_POS); col.rotation.x = -WHEEL_TILT; this.group.add(col);
    {
      const shroud = new THREE.Mesh(rbox(0.13, 0.11, 0.3, 0.035), dashTop); shroud.position.set(0, -0.04, -0.19); col.add(shroud);
      for (const s of [-1, 1]) { const st = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.007, 0.13, 8), trimDark); st.rotation.z = (s * Math.PI) / 2; st.position.set(s * 0.1, -0.015, -0.1); col.add(st); }
    }

    // ---------------- メーター (ダッシュの上の 横長の液晶) ----------------
    {
      const PW = 0.27, PH = (PW * 224) / 768;
      const MY = 1.06, MZ = -0.66;
      const pod = new THREE.Group();
      pod.position.set(DX, MY, MZ);
      pod.rotation.x = -Math.atan2(EYE_NB.y - MY, EYE_NB.z - MZ) * 0.6;
      this.group.add(pod);
      this.meterTex = new THREE.CanvasTexture(this.meter.c); this.meterTex.colorSpace = THREE.SRGBColorSpace; this.meterTex.anisotropy = 8;
      const face = new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), new THREE.MeshBasicMaterial({ map: this.meterTex, toneMapped: false }));
      face.position.z = 0.012; pod.add(face);
      const cover = new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), glass); cover.position.z = 0.014; pod.add(cover);
      const box = new THREE.Mesh(rbox(PW + 0.03, PH + 0.03, 0.04, 0.014), dashTop); box.position.z = -0.01; pod.add(box);
      const visor = new THREE.Mesh(rbox(PW + 0.04, 0.012, 0.05, 0.005), dashTop); visor.position.set(0, PH / 2 + 0.014, 0.01); pod.add(visor);
      B.add(rbox(PW + 0.06, 0.05, 0.16, 0.02), dashTop, mat4([DX, 1.02, -0.68]));
    }

    // ---------------- ペダル (ブレーキ・アクセル。吊り下げ式) ----------------
    const pedalDefs: ['brake' | 'gas', number, number, number][] = [['brake', DX - 0.05, 0.11, 0.07], ['gas', DX + 0.11, 0.05, 0.11]];
    for (const [k, x, w, h] of pedalDefs) {
      const p = this.pedals[k];
      p.position.set(x, PEDAL_Y, PEDAL_Z); this.group.add(p);
      const armP = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.3, 0.014), metal); armP.position.set(0, -0.15, 0.03); armP.rotation.x = -0.2; p.add(armP);
      const padP = new THREE.Mesh(rbox(w, h, 0.014, 0.006), rubber); padP.position.set(0, -0.3, 0.07); padP.rotation.x = -0.35; p.add(padP);
    }

    // ---------------- シート (前席は 左右独立 + 間に肘掛け、後席は ベンチ。灰色の布) ----------------
    const seat = (x: number, z: number, w: number, headX: number[]) => {
      const lean = 0.34;
      B.add(rbox(w, 0.12, 0.5, 0.05), cloth, mat4([x, 0.55, z], [0.08, 0, 0]));
      B.add(rbox(w - 0.12, 0.012, 0.36, 0.005), clothLight, mat4([x, 0.613, z - 0.02], [0.08, 0, 0]));
      const back = mat4([x, 0.58, z + 0.23], [lean, 0, 0]);
      B.add(rbox(w - 0.02, 0.6, 0.12, 0.05), cloth, back.clone().multiply(mat4([0, 0.31, 0.04])));
      B.add(rbox(w - 0.14, 0.42, 0.012, 0.005), clothLight, back.clone().multiply(mat4([0, 0.3, -0.023])));
      for (const hx of headX) {
        B.add(rbox(0.26, 0.15, 0.1, 0.045), cloth, back.clone().multiply(mat4([hx, 0.73, 0.05])));
        for (const s of [-1, 1]) B.add(new THREE.CylinderGeometry(0.006, 0.006, 0.1, 8), metal, back.clone().multiply(mat4([hx + s * 0.07, 0.62, 0.05])));
      }
      B.add(new THREE.BoxGeometry(w - 0.06, 0.15, 0.42), trimDark, mat4([x, FLOOR + 0.08, z]));         // 脚
    };
    seat(DX, 0.06, 0.5, [0]); seat(-DX, 0.06, 0.5, [0]);
    B.add(rbox(0.07, 0.05, 0.32, 0.02), clothLight, mat4([DX - 0.29, 0.79, 0.12]));                    // 運転席の 肘掛け (内側)
    seat(0, 1.08, 1.26, [-0.33, 0.33]);

    // ---------------- サンバイザー・ルームランプ・ルームミラー ----------------
    for (const s of [-1, 1]) {
      B.add(rbox(0.32, 0.012, 0.16, 0.006), clothLight, mat4([s * 0.3, 1.695, -0.24], [0.05, 0, 0]));
      B.add(new THREE.CylinderGeometry(0.006, 0.006, 0.32, 8).rotateZ(Math.PI / 2), trimDark, mat4([s * 0.3, 1.70, -0.31]));
    }
    B.add(rbox(0.18, 0.02, 0.09, 0.01), M({ color: 0xd8d6d0, roughness: 0.5 }), mat4([0, 1.71, 0.05]));
    {
      const mir = this.mirrorAssembly;
      mir.position.set(0.0, 1.56, -0.42);
      const n = EYE_NB.clone().sub(mir.position).normalize().add(v3(0, -0.02, 1).normalize()).normalize();
      mir.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(mir.position.clone().add(n), mir.position, UP));
      const housing = new THREE.Mesh(rbox(0.22, 0.07, 0.03, 0.02), black); housing.position.z = -0.005; mir.add(housing);
      mirrorTex.wrapS = THREE.RepeatWrapping; mirrorTex.repeat.x = -1; mirrorTex.offset.x = 1;
      this.mirror = new THREE.Mesh(new THREE.PlaneGeometry(MIRROR_W, MIRROR_H), new THREE.MeshBasicMaterial({ map: mirrorTex, color: 0xd0d0d0 }));
      this.mirror.position.z = 0.0135; mir.add(this.mirror);
      this.group.add(mir);
      mir.updateMatrix();
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.08, 8), black); stem.position.set(0, 0.055, -0.03); stem.rotation.x = -0.4; mir.add(stem);
      this.mirrorCenter.set(0, 0, 0.0135).applyMatrix4(mir.matrix);
      this.mirrorRight.set(1, 0, 0).applyQuaternion(mir.quaternion);
      this.mirrorUp.set(0, 1, 0).applyQuaternion(mir.quaternion);
      this.mirrorNormal.set(0, 0, 1).applyQuaternion(mir.quaternion);
    }

    // ---------------- ドライバー (胴体・ベルト) ----------------
    B.add(rbox(0.38, 0.5, 0.21, 0.08, 3), jacket, mat4([DX, 0.84, 0.2], [0.34, 0, 0]));
    B.add(rbox(0.36, 0.09, 0.17, 0.04, 3), jacket, mat4([DX, 1.06, 0.26], [0.25, 0, 0]));
    B.add(rbox(0.34, 0.14, 0.2, 0.06, 3), jeans, mat4([DX, 0.65, 0.08], [0.1, 0, 0]));
    {
      // 3 点式ベルト: 右肩 (B ピラーの付け根から) → 胸の前 → 左腰、腰ベルト
      const a = v3(DX + 0.17, 1.05, 0.27), b = v3(DX - 0.15, 0.66, 0.03);
      const mid = a.clone().lerp(b, 0.5).add(v3(0, 0, -0.08));
      const strap = (p: THREE.Vector3, q: THREE.Vector3, w = 0.046) =>
        B.add(new THREE.BoxGeometry(w, p.distanceTo(q), 0.004), belt, new THREE.Matrix4().compose(p.clone().lerp(q, 0.5), new THREE.Quaternion().setFromUnitVectors(UP, q.clone().sub(p).normalize()), v3(1, 1, 1)));
      strap(a, mid); strap(mid, b);
      strap(v3(DX - 0.17, 0.66, 0.01), v3(DX + 0.2, 0.67, 0.05));
      strap(a, v3(XW - 0.04, 1.46, 0.17));
      B.add(rbox(0.05, 0.03, 0.012, 0.005), metal, mat4([b.x, b.y, b.z]));
    }

    // 腕・脚 (動的) と手・靴
    const limbMesh = (rRoot: number, rTip: number, m: THREE.Material) => { const g = new THREE.Mesh(new THREE.CylinderGeometry(rTip, rRoot, 1, 14, 1), m); g.castShadow = true; this.group.add(g); return g; };
    const jointMesh = (r: number, m: THREE.Material) => { const j = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), m); j.castShadow = true; this.group.add(j); return j; };
    const mkArm = (): Limb => ({ upper: limbMesh(0.05, 0.042, jacket), lower: limbMesh(0.042, 0.033, jacket), j0: jointMesh(0.054, jacket), j1: jointMesh(0.043, jacket), j2: jointMesh(0.031, skin) });
    const mkLeg = (): Limb => ({ upper: limbMesh(0.075, 0.055, jeans), lower: limbMesh(0.052, 0.04, jeans), j0: jointMesh(0.075, jeans), j1: jointMesh(0.056, jeans), j2: jointMesh(0.04, jeans) });
    this.arm = { L: mkArm(), R: mkArm() };
    this.leg = { L: mkLeg(), R: mkLeg() };
    for (const side of ['L', 'R'] as const) {
      const h = this.hand[side], sI = side === 'L' ? 1 : -1;
      const part = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { const m = new THREE.Mesh(g, skin); m.position.set(x, y, z); h.add(m); return m; };
      part(rbox(0.084, 0.03, 0.1, 0.014, 3), 0, 0.032, 0.05);
      [0.031, 0.0105, -0.0095, -0.029].forEach((fx, i) => {
        const f = new THREE.TorusGeometry(0.0275, i === 3 ? 0.0095 : 0.0107, 7, 12, (190 * Math.PI) / 180);
        f.rotateZ((-100 * Math.PI) / 180).rotateY(Math.PI / 2);
        part(f, sI * fx, 0, 0);
        part(new THREE.SphereGeometry(0.0105, 10, 8), sI * fx, 0.03, 0.004);
        part(new THREE.SphereGeometry(i === 3 ? 0.0095 : 0.0107, 8, 6), sI * fx, -0.0271, 0.0048);
      });
      {
        const A = v3(sI * 0.04, 0.014, 0.072), Bp = v3(sI * 0.05, -0.026, 0.012);
        const th = part(new THREE.CapsuleGeometry(0.0105, A.distanceTo(Bp), 4, 8), 0, 0, 0);
        th.position.copy(A).lerp(Bp, 0.5); th.quaternion.setFromUnitVectors(UP, Bp.clone().sub(A).normalize());
      }
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.038, 0.04, 14).rotateX(Math.PI / 2), jacket); cuff.position.set(0, 0.022, 0.11); h.add(cuff);
      h.traverse((o) => { o.castShadow = true; });
      this.group.add(h);
      const sole = new THREE.Mesh(rbox(0.1, 0.07, 0.27, 0.03), shoeM); sole.position.set(0, 0, -0.08); this.shoe[side].add(sole);
      this.group.add(this.shoe[side]);
    }
    {
      // 頭・首 (追従視点でだけ見える)
      const hc = EYE_NB.clone().add(v3(0, 0.035, 0.07));
      const ell = (rx: number, ry: number, rz: number, m: THREE.Material, p: THREE.Vector3, cap = 1) => {
        const g = new THREE.SphereGeometry(1, 22, 16, 0, Math.PI * 2, 0, Math.PI * cap).scale(rx, ry, rz);
        const o = new THREE.Mesh(g, m); o.position.copy(p); o.castShadow = true; this.head.add(o); return o;
      };
      ell(0.077, 0.104, 0.097, skin, hc);
      ell(0.082, 0.1, 0.103, M({ color: 0x2a1d14, roughness: 0.9 }), hc.clone().add(v3(0, 0.014, 0.008)), 0.56);
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.058, 0.16, 14), skin);
      neck.scale.y = 0.7; neck.position.set(DX, 1.14, 0.28); neck.rotation.x = 0.12; neck.castShadow = true; this.head.add(neck);
      this.group.add(this.head);
    }

    B.build(this.group);
    for (const g of [this.hand.L, this.hand.R, this.wheelSpin, this.head, this.selector]) mergeChildren(g);
    this.drawInfo(['FREE DRIVE', ''], true);
    this.drawMeter({ kmh: 0, rpm: 800, gear: 1, mode: 'normal', fuel: this.fuel, water: this.water, redline: 7000 }, true);
  }

  setLight(k: number) {
    for (const m of this.mats) { m.emissive.copy(m.color); m.emissiveIntensity = k; }
    // 夜は 画面を 夜の配色 (暗い地図) に切り替える (昼の白い地図のままだと 眩しい)
    const night = k < 0.1;
    if (night !== this.night) { this.night = night; this.drawMap(); this.drawInfo(this.lastInfo.split('|'), true); }
  }
  setEnvMap(tex: THREE.Texture | null) {
    for (const m of this.envMats) { m.envMap = tex; m.envMapIntensity = m.transparent ? 1.5 : 0.9; m.needsUpdate = true; }
  }

  // ---------------- 画面 ----------------
  /** 中央の画面の 地図 (一度だけ描く。情報の帯は drawInfo が重ねる) */
  private drawMap() {
    const { ctx } = this.mapImg, W = 512, H = 320, n = this.night;
    ctx.fillStyle = n ? '#1a2030' : '#e8e4da'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = n ? '#1f2c2a' : '#cfe3c4'; ctx.fillRect(300, 20, 150, 110); ctx.fillRect(40, 180, 120, 60);
    ctx.fillStyle = n ? '#162238' : '#b9d6ee'; ctx.beginPath(); ctx.moveTo(0, 250); ctx.quadraticCurveTo(200, 210, 512, 280); ctx.lineTo(512, 320); ctx.lineTo(0, 320); ctx.fill();
    const road = (pts: number[][], w: number, c: string) => { ctx.strokeStyle = c; ctx.lineWidth = w; ctx.lineCap = 'round'; ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke(); };
    for (const [pts, w] of [[[[0, 120], [512, 140]], 10], [[[180, 0], [220, 320]], 10], [[[60, 0], [90, 240]], 6], [[[300, 160], [480, 0]], 6], [[[0, 60], [180, 70], [512, 40]], 5]] as [number[][], number][]) {
      road(pts, w + 4, n ? '#0e131c' : '#b8b2a4'); road(pts, w, n ? '#55607a' : '#ffffff');
    }
    road([[200, 330], [204, 230], [214, 132], [330, 136]], 7, '#3d7cf0');                               // 案内の道
    ctx.fillStyle = '#e0412c'; ctx.beginPath(); ctx.moveTo(204, 236); ctx.lineTo(194, 262); ctx.lineTo(204, 254); ctx.lineTo(214, 262); ctx.fill();
  }

  /** 中央の画面: 地図 + 下の帯に 情報 (タイムなど) */
  drawInfo(lines: string[], force = false) {
    const key = lines.join('|');
    if (!force && key === this.lastInfo) return;
    this.lastInfo = key;
    const { ctx } = this.screen;
    ctx.drawImage(this.mapImg.c, 0, 0);
    ctx.fillStyle = 'rgba(16,20,28,0.88)'; ctx.fillRect(0, 238, 512, 82);
    ctx.fillStyle = '#9fc4ff'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 22px Arial'; ctx.textAlign = 'left'; ctx.fillText(lines[0] ?? '', 16, 262);
    let fs = 40; ctx.font = `bold ${fs}px Arial`;
    const body = lines.slice(1).join(' ');
    while (fs > 18 && ctx.measureText(body).width > 480) { fs -= 2; ctx.font = `bold ${fs}px Arial`; }
    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'right'; ctx.fillText(body, 496, 296);
    this.screenTex.needsUpdate = true;
  }

  /** メーターの液晶: 左に回転の帯、中央に速度の数字、右にシフト位置と 燃料・水温 */
  private drawMeter(s: { kmh: number; rpm: number; gear: number; mode: string; fuel: number; water: number; redline: number }, force = false) {
    const g = s.gear < 0 ? 'R' : s.gear === 0 ? 'N' : s.mode === 'sport' ? 'S' : 'D';
    const key = `${Math.round(s.kmh)}|${Math.round(s.rpm / 100)}|${g}|${Math.round(s.fuel * 20)}|${Math.round(s.water * 20)}`;
    if (!force && key === this.meterKey) return;
    this.meterKey = key;
    const { ctx } = this.meter, W = 768, H = 224;
    const bg = ctx.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#0d1118'); bg.addColorStop(1, '#05070a');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    // 回転の帯 (左から右へ伸びる 弓形のセグメント)
    const N = 28, maxR = 8000;
    for (let i = 0; i < N; i++) {
      const r = ((i + 0.5) / N) * maxR, on = s.rpm >= r - maxR / N / 2;
      const x = 40 + i * 9.6, h = 26 + Math.sin((i / (N - 1)) * Math.PI) * 18;
      ctx.fillStyle = r >= s.redline ? (on ? '#ff4a3a' : '#3a1210') : on ? '#58c8ff' : '#16222e';
      ctx.fillRect(x, 120 - h, 7, h);
    }
    ctx.fillStyle = '#7a8a9a'; ctx.font = '16px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let k = 0; k <= 8; k += 2) ctx.fillText(String(k), 40 + (k / 8) * N * 9.6, 138);
    ctx.fillText('x1000 r/min', 170, 160);
    // 速度
    ctx.fillStyle = '#ffffff'; ctx.font = 'bold 120px Arial'; ctx.textAlign = 'right';
    ctx.fillText(String(Math.round(s.kmh)), 520, 104);
    ctx.fillStyle = '#9aa6b2'; ctx.font = '24px Arial'; ctx.textAlign = 'left'; ctx.fillText('km/h', 528, 136);
    // シフト位置
    ctx.textAlign = 'center';
    ['P', 'R', 'N', 'D'].forEach((t, i) => { const on = t === g || (t === 'D' && g === 'S'); ctx.fillStyle = on ? '#ffffff' : '#3a4552'; ctx.font = on ? 'bold 34px Arial' : '24px Arial'; ctx.fillText(t, 616 + i * 36, 52); });
    if (g === 'S') { ctx.fillStyle = '#ffb02e'; ctx.font = 'bold 26px Arial'; ctx.fillText('S', 724, 92); }
    // 燃料・水温 (小さな帯)
    const bar = (y: number, label: string, v: number, warn: boolean) => {
      ctx.fillStyle = '#7a8a9a'; ctx.font = '16px Arial'; ctx.textAlign = 'left'; ctx.fillText(label, 600, y);
      for (let i = 0; i < 8; i++) { ctx.fillStyle = i < Math.round(v * 8) ? (warn && i > 5 ? '#ff4a3a' : '#c9d3dd') : '#1c2630'; ctx.fillRect(650 + i * 13, y - 7, 10, 14); }
    };
    bar(140, 'FUEL', s.fuel, false); bar(170, 'TEMP', s.water, true);
    // 下の帯: 外気温・時計・燃費の 目安
    ctx.fillStyle = '#1a2230'; ctx.fillRect(0, 194, W, 30);
    ctx.fillStyle = '#9aa6b2'; ctx.font = '18px Arial'; ctx.textAlign = 'left'; ctx.fillText('18°C', 24, 209);
    ctx.textAlign = 'center'; ctx.fillText('ODO 12345 km', 384, 209);
    ctx.textAlign = 'right'; ctx.fillText('ECO', 744, 209);
    ctx.fillStyle = s.rpm < 3200 && s.kmh > 5 ? '#46d27a' : '#22303c'; ctx.fillRect(690, 202, 10, 14);
    this.meterTex.needsUpdate = true;
  }

  // ---------------- 毎フレーム ----------------
  private aimHand(out: Pose, x: THREE.Vector3, shoulder: THREE.Vector3, pole: THREE.Vector3) {
    const z = shoulder.clone().sub(out.p), y = new THREE.Vector3();
    const elbow = new THREE.Vector3(), end = new THREE.Vector3(), wrist = new THREE.Vector3();
    for (let it = 0; it < 3; it++) {
      z.addScaledVector(x, -z.dot(x)).normalize();
      y.crossVectors(z, x);
      wrist.copy(out.p).addScaledVector(z, WRIST_D).addScaledVector(y, 0.022);
      solveIK(shoulder, wrist, UPPER_ARM, FOREARM, pole, elbow, end);
      z.copy(elbow).sub(out.p);
    }
    z.addScaledVector(x, -z.dot(x)).normalize();
    y.crossVectors(z, x);
    out.q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  }
  private gripWheel(theta: number, shoulder: THREE.Vector3, pole: THREE.Vector3, out: Pose) {
    const q = this.wheelTilt.quaternion, sn = Math.sin(theta), cs = Math.cos(theta);
    out.p.set(sn * WHEEL_R, cs * WHEEL_R, 0).applyQuaternion(q).add(WHEEL_POS);
    this.aimHand(out, v3(cs, -sn, 0).applyQuaternion(q), shoulder, pole);
  }
  private gripKnob(knob: THREE.Vector3, shoulder: THREE.Vector3, pole: THREE.Vector3, out: Pose) {
    out.p.copy(knob);
    const x = UP.clone().cross(shoulder.clone().sub(knob)).normalize();
    this.aimHand(out, x, shoulder, pole);
  }
  private placeHand(side: 'L' | 'R', pose: Pose, shoulder: THREE.Vector3, pole: THREE.Vector3) {
    const h = this.hand[side];
    h.position.copy(pose.p); h.quaternion.copy(pose.q);
    const wrist = v3(0, 0.022, WRIST_D).applyQuaternion(pose.q).add(pose.p);
    const elbow = new THREE.Vector3(), end = new THREE.Vector3();
    solveIK(shoulder, wrist, UPPER_ARM, FOREARM, pole, elbow, end);
    const a = this.arm[side];
    placeSegment(a.upper, shoulder, elbow); placeSegment(a.lower, elbow, end);
    a.j0.position.copy(shoulder); a.j1.position.copy(elbow); a.j2.position.copy(end);
  }
  private placeLeg(side: 'L' | 'R', hip: THREE.Vector3, foot: THREE.Vector3) {
    const ankle = foot.clone().add(v3(0, 0.07, 0.09));
    const knee = new THREE.Vector3(), end = new THREE.Vector3();
    solveIK(hip, ankle, THIGH, SHIN, v3(side === 'R' ? 0.15 : -0.15, 1, -0.6).normalize(), knee, end);
    const l = this.leg[side];
    placeSegment(l.upper, hip, knee); placeSegment(l.lower, knee, end);
    l.j0.position.copy(hip); l.j1.position.copy(knee); l.j2.position.copy(end);
    this.shoe[side].position.copy(end).add(v3(0, -0.05, 0));
    this.shoe[side].rotation.set(-0.5, 0, 0);
  }

  update(s: CockpitState) {
    const dt = s.dt;
    this.wheelSpin.rotation.z = -s.wheelAngle;

    // メーター (20 回/秒まで)
    this.water += (0.5 + 0.06 * (s.rpm / 7000) - this.water) * Math.min(1, dt * 0.05);
    this.meterAcc += dt;
    if (this.meterAcc > 0.05) {
      this.meterAcc = 0;
      this.drawMeter({ kmh: s.kmh, rpm: s.rpm, gear: s.gear, mode: s.mode ?? 'normal', fuel: this.fuel, water: this.water, redline: s.redline ?? 7000 });
    }

    // セレクター: R / N / D が変わったときだけ 左手で動かす (CVT なので 走行中の段は動かない)
    const slot = slotOf(s.gear);
    if (slot !== this.selTo) { this.selFrom = this.selTo; this.selTo = slot; this.selAnim = 0; }
    if (this.selAnim < 1) this.selAnim = Math.min(1, this.selAnim + dt / 0.7);
    const k = clamp((this.selAnim - 0.35) / 0.3, 0, 1), e = k * k * (3 - 2 * k);
    this.selAngle = SLOT_ANGLE[String(this.selFrom)] + (SLOT_ANGLE[String(this.selTo)] - SLOT_ANGLE[String(this.selFrom)]) * e;
    this.selector.rotation.x = this.selAngle;
    this.selector.updateMatrix();
    this.pedals.gas.rotation.x = s.throttle * 0.28;
    this.pedals.brake.rotation.x = s.brake * 0.2;

    // ---- 腕: 9時15分で握る。セレクターを動かすときだけ 左手がノブへ ----
    const shift = s.headX * 0.6;
    const SL = SHOULDER_L.clone().setX(SHOULDER_L.x + shift), SR = SHOULDER_R.clone().setX(SHOULDER_R.x + shift);
    const poleR = v3(0.5, -1, 0.1).normalize(), poleL = v3(-0.5, -1, 0.1).normalize();
    const deg = (s.wheelAngle * 180) / Math.PI;
    const poseR = newPose(), poseL = newPose();
    this.gripWheel((clamp(78 + deg, -15, 150) * Math.PI) / 180, SR, poleR, poseR);
    this.gripWheel((clamp(-78 + deg, -150, 15) * Math.PI) / 180, SL, poleL, poseL);
    const reach = this.selAnim < 1 ? Math.sin(Math.PI * clamp(this.selAnim / 0.95, 0, 1)) : 0;
    if (reach > 0) {
      const knob = newPose();
      this.gripKnob(v3(0, 0.02, SEL_LEN + 0.02).applyMatrix4(this.selector.matrix), SL, poleL, knob);
      const r = reach * reach * (3 - 2 * reach);
      poseL.p.lerp(knob.p, r); poseL.q.slerp(knob.q, r);
    }
    this.placeHand('R', poseR, SR, poleR);
    this.placeHand('L', poseL, SL, poleL);

    // ---- 脚: 右足は アクセル/ブレーキ、左足は フットレスト ----
    const wantBrake = s.brake > 0.05 && s.brake >= s.throttle ? 1 : 0;
    this.footOnBrake += clamp(wantBrake - this.footOnBrake, -dt * 6, dt * 6);
    const padPos = (p: THREE.Group) => {
      const a = p.rotation.x;
      return v3(p.position.x, p.position.y - 0.3 * Math.cos(a) - 0.07 * Math.sin(a) + 0.05, p.position.z + 0.07 * Math.cos(a) - 0.3 * Math.sin(a) + 0.03);
    };
    const fb = this.footOnBrake;
    const rFoot = padPos(this.pedals.gas).lerp(padPos(this.pedals.brake), fb);
    rFoot.y += Math.sin(Math.PI * fb) * 0.05;
    this.placeLeg('R', HIP_R, rFoot);
    this.placeLeg('L', HIP_L, v3(DX - 0.24, FLOOR + 0.1, -0.74));
  }
}


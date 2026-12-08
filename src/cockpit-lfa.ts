/**
 * 車内 (レクサス LFA の雰囲気。右ハンドル・ロゴ類なし)
 *
 * 寸法の基準
 * - キャビン: 室内高 約 1.18m (ルーフ 1.22m)、床は y0.15。ドライバーは低く寝た姿勢
 * - ドライバー: 身長 175cm。H点 (y0.28, z0.20)、背もたれ 約 22°、肩 (y0.74, z0.36)、目 (y0.945, z0.30)。頭の天井との余裕 約 10cm
 * - ハンドル: 直径 350mm (下が平らな D 型)、傾き 22°、パドルシフトはコラム固定 (右=アップ / 左=ダウン)
 * - メーター: 中央に大きなタコメーター (針 + デジタル速度) と、左右の小さな燃料・水温のダイヤル。ギア・ドライブモードの表示
 * - 後ろは トランク (V10 は 前 = ボンネットの下)。席の後ろに 荷室と 仕切りの棚
 *
 * 車ローカル座標: x=右, y=上 (地面=0), z=後ろ (前方は -z)。ドライバー席は x=+0.36 (右)
 * 静的な部品は材質ごとに結合。デジタルメーターだけ canvas を 約 20Hz で描き直す。
 */
import * as THREE from 'three';
import { makeCanvas } from './textures';
import { type V2, Batcher, extrudeZY, mat4, rbox } from './body-kit';
import { type CockpitLike, type CockpitState, noiseTex, mergeChildren, solveIK, placeSegment, clamp, v3, UP } from './cockpit';

const DX = 0.36;                                     // 運転席の中心 x (右ハンドル)
export const EYE_LFA = new THREE.Vector3(DX, 0.945, 0.3);
const MIRROR_W = 0.2, MIRROR_H = 0.052;
const SHOULDER_L = v3(DX - 0.2, 0.74, 0.36), SHOULDER_R = v3(DX + 0.2, 0.74, 0.36);
const HIP_L = v3(DX - 0.09, 0.28, 0.2), HIP_R = v3(DX + 0.09, 0.28, 0.2);
const UPPER_ARM = 0.32, FOREARM = 0.27, THIGH = 0.44, SHIN = 0.43;
const WRIST_D = 0.085;
const WHEEL_POS = v3(DX, 0.66, -0.25);
const WHEEL_TILT = (22 * Math.PI) / 180;
const WHEEL_R = 0.175;
const PEDAL_Z = -0.8;

interface Limb { upper: THREE.Mesh; lower: THREE.Mesh; j0: THREE.Mesh; j1: THREE.Mesh; j2: THREE.Mesh }
interface Pose { p: THREE.Vector3; q: THREE.Quaternion }
const newPose = (): Pose => ({ p: new THREE.Vector3(), q: new THREE.Quaternion() });

export class LfaCockpit implements CockpitLike {
  readonly group = new THREE.Group();
  readonly head = new THREE.Group();
  readonly eye = EYE_LFA;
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
  private pedals = { gas: new THREE.Group(), brake: new THREE.Group() };
  private paddle = { up: new THREE.Group(), down: new THREE.Group() };
  private arm: Record<'L' | 'R', Limb>;
  private leg: Record<'L' | 'R', Limb>;
  private hand = { L: new THREE.Group(), R: new THREE.Group() };
  private shoe = { L: new THREE.Group(), R: new THREE.Group() };

  // デジタルメーター
  private tft = makeCanvas(768, 256);
  private tftTex: THREE.CanvasTexture;
  private tftKey = '';
  private tftAcc = 0;
  private fuel = 0.74;
  private water = 0.5;
  // ドライブモードのスイッチの表示
  private modeCv = makeCanvas(256, 64);
  private modeTex: THREE.CanvasTexture;
  private modeKey = '';
  // 中央のディスプレイ
  private lcd = makeCanvas(384, 224);
  private lcdTex: THREE.CanvasTexture;
  private lastInfo = '';

  private lastGear = 1;
  private padAnim = { up: 0, down: 0 };
  private footOnBrake = 0;

  constructor(mirrorTex: THREE.Texture) {
    const B = new Batcher();

    // ---------------- 材質 ----------------
    const grain = noiseTex(13, 128, 22);
    const leatherTex = noiseTex(19, 120, 26, 128);
    const carpetTex = noiseTex(18, 100, 60);
    const alcantara = noiseTex(15, 118, 44, 128, (ctx, s) => { for (let y = 0; y < s; y += 3) { ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(0, y, s, 1); } });
    grain.repeat.set(6, 6); carpetTex.repeat.set(4, 4); alcantara.repeat.set(3, 3);
    const M = (p: THREE.MeshStandardMaterialParameters, fill = true) => {
      const m = new THREE.MeshStandardMaterial(p);
      if (fill) this.mats.push(m);
      return m;
    };
    const dash = M({ color: 0x4d5056, roughness: 0.8, map: grain });
    const dashTop = M({ color: 0x34363a, roughness: 0.95, map: alcantara });
    const trim = M({ color: 0x62666c, roughness: 0.6, map: grain });
    const trimDark = M({ color: 0x0f1011, roughness: 0.55 });
    const carpet = M({ color: 0x3a3a3e, roughness: 1, map: carpetTex });
    const leather = M({ color: 0x2a2b30, roughness: 0.5, map: leatherTex });
    // 革のシート: 細かいシボ (grain) と、ひし形のキルティング + 緑のステッチ。Batcher は UV を捨てるので 個別のメッシュで作る
    const hide = noiseTex(31, 150, 70, 256, (ctx, sz) => {
      for (let i = 0; i < 900; i++) { const x = Math.random() * sz, y = Math.random() * sz; ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.beginPath(); ctx.arc(x, y, 1.1 + Math.random() * 1.2, 0, 7); ctx.fill(); }
    });
    hide.repeat.set(5, 5);
    const quiltTex = (() => {
      const S = 256, { c, ctx } = makeCanvas(S, S);
      ctx.fillStyle = '#8c1a1e'; ctx.fillRect(0, 0, S, S);
      const g = ctx.createRadialGradient(S / 2, S / 2, 6, S / 2, S / 2, S * 0.5);   // ひし形のふくらみ
      g.addColorStop(0, 'rgba(255,255,255,0.12)'); g.addColorStop(1, 'rgba(0,0,0,0.45)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
      ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.beginPath(); ctx.moveTo(S / 2, 0); ctx.lineTo(S, S / 2); ctx.lineTo(S / 2, S); ctx.lineTo(0, S / 2); ctx.closePath(); ctx.stroke();
      ctx.lineWidth = 2.2; ctx.strokeStyle = '#d9dde3'; ctx.setLineDash([9, 6]);
      ctx.beginPath(); ctx.moveTo(S / 2, 2); ctx.lineTo(S - 2, S / 2); ctx.lineTo(S / 2, S - 2); ctx.lineTo(2, S / 2); ctx.closePath(); ctx.stroke();
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
      return t;
    })();
    quiltTex.repeat.set(2, 3);
    const seatM = M({ color: 0x7c1519, roughness: 0.38, metalness: 0.05, map: hide }, false);
    const insert = M({ color: 0xffffff, roughness: 0.4, metalness: 0.05, map: quiltTex, emissive: 0x2a0708 }, false);
    seatM.emissive.set(0x2a0708);
    this.envMats.push(seatM, insert);
    const solid = (geo: THREE.BufferGeometry, m: THREE.Material, mx: THREE.Matrix4) => {
      const o = new THREE.Mesh(geo, m); o.matrixAutoUpdate = false; o.matrix.copy(mx); o.castShadow = o.receiveShadow = true; this.group.add(o);
    };
    const redHide = M({ color: 0x8a1a1e, roughness: 0.42, metalness: 0.05 });
    const green = M({ color: 0xc8ccd2, roughness: 0.4, metalness: 0.6 });
    const metal = M({ color: 0x9aa0a6, roughness: 0.3, metalness: 0.9 });
    const carbon = M({ color: 0x17181c, roughness: 0.3, metalness: 0.45 });
    const rubber = M({ color: 0x151515, roughness: 0.85 });
    const black = M({ color: 0x08080a, roughness: 0.5 });
    const redCover = M({ color: 0xb01810, roughness: 0.35, metalness: 0.2 });
    const jacket = M({ color: 0x4f5766, roughness: 0.85, map: alcantara });
    const jeans = M({ color: 0x2d3a55, roughness: 0.9, map: carpetTex });
    const glove = M({ color: 0x3a2619, roughness: 0.5, map: leatherTex });
    const skin = M({ color: 0xc89a7c, roughness: 0.7 });
    const belt = M({ color: 0x242428, roughness: 0.8 });
    const shoeM = M({ color: 0x202020, roughness: 0.6 });
        const glass = new THREE.MeshStandardMaterial({ color: 0x8fa6b8, roughness: 0.05, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide });
    this.envMats.push(metal, glass, carbon);

    // ---------------- 床・トーボード ----------------
    B.add(new THREE.BoxGeometry(1.5, 0.03, 1.8), carpet, mat4([0, 0.15, -0.05]));
    B.add(extrudeZY([[-1.0, 0.15], [-0.7, 0.15], [-1.0, 0.45]], -0.8, 0.8), carpet);
    // 後ろの隔壁 (エンジンルームとの仕切り) とシートの後ろの棚
    B.add(new THREE.BoxGeometry(1.64, 0.82, 0.04), trimDark, mat4([0, 0.55, 0.68]));
    B.add(new THREE.BoxGeometry(1.5, 0.03, 0.2), carpet, mat4([0, 0.78, 0.58]));

    // ---------------- ダッシュボード ----------------
    const plain: V2[] = [[-1.02, 0.77], [-0.8, 0.8], [-0.6, 0.805], [-0.45, 0.78], [-0.47, 0.56], [-0.62, 0.5], [-0.98, 0.4]];
    B.add(extrudeZY(plain, -0.84, DX - 0.25), dash);
    B.add(extrudeZY(plain, DX + 0.25, 0.84), dash);
    // 運転席の前: メーターフード (ひさし) と メーターを収める くぼみ
    B.add(extrudeZY([[-1.02, 0.77], [-0.8, 0.8], [-0.62, 0.866], [-0.5, 0.866], [-0.5, 0.85], [-0.59, 0.85], [-0.59, 0.64], [-0.47, 0.64], [-0.47, 0.56], [-0.62, 0.5], [-0.98, 0.4]], DX - 0.25, DX + 0.25), dash);
    B.add(new THREE.BoxGeometry(1.64, 0.004, 0.5), dashTop, mat4([0, 0.807, -0.78]));           // 上面のアルカンターラ
    // 左右の端のエアアウトレット (横長)
    for (const x of [-0.7, 0.7]) {
      B.add(rbox(0.11, 0.05, 0.02, 0.01), trimDark, mat4([x, 0.7, -0.455]));
      for (let i = 0; i < 3; i++) B.add(new THREE.BoxGeometry(0.09, 0.004, 0.012), carbon, mat4([x, 0.685 + i * 0.015, -0.45], [0.2, 0, 0]));
    }
    // ダッシュ中央のベント (横長の 1 本)
    B.add(rbox(0.24, 0.05, 0.02, 0.01), trimDark, mat4([0.0, 0.7, -0.46]));
    for (let i = 0; i < 3; i++) B.add(new THREE.BoxGeometry(0.21, 0.004, 0.012), carbon, mat4([0, 0.685 + i * 0.015, -0.452], [0.2, 0, 0]));

    // ---------------- センタースタック・トンネル ----------------
    B.add(extrudeZY([[-0.6, 0.77], [-0.47, 0.76], [-0.3, 0.52], [-0.4, 0.48]], -0.14, 0.14, 0.005), trim);
    const tunnelY = (z: number) => 0.52 + ((z + 0.35) / 0.45) * 0.04;
    B.add(extrudeZY([[-0.5, 0.4], [-0.35, 0.52], [0.1, 0.56], [0.62, 0.58], [0.62, 0.2], [-0.5, 0.2]], -0.16, 0.16, 0.008), trim);
    B.add(new THREE.BoxGeometry(0.3, 0.003, 0.16), carbon, mat4([0, tunnelY(0.0) + 0.002, 0.0]));  // カーボンのパネル
    // スタートボタンの赤いカバー (開閉式を模した 箱とヒンジ)
    B.add(rbox(0.085, 0.016, 0.07, 0.006), redCover, mat4([0, tunnelY(-0.06) + 0.012, -0.06], [-0.06, 0, 0]));
    B.add(new THREE.CylinderGeometry(0.004, 0.004, 0.085, 8), metal, mat4([0, tunnelY(-0.1) + 0.012, -0.1], [0, 0, Math.PI / 2]));
    // ドライブモードのスイッチ (3 つの位置の表示つき)
    B.add(rbox(0.2, 0.012, 0.06, 0.005), trimDark, mat4([0, tunnelY(-0.2) + 0.008, -0.2]));
    B.add(rbox(0.03, 0.02, 0.025, 0.008), metal, mat4([0, tunnelY(-0.2) + 0.022, -0.2]));
    this.modeTex = new THREE.CanvasTexture(this.modeCv.c); this.modeTex.colorSpace = THREE.SRGBColorSpace;
    const modeLabel = new THREE.Mesh(new THREE.PlaneGeometry(0.17, 0.0425), new THREE.MeshBasicMaterial({ map: this.modeTex, toneMapped: false }));
    modeLabel.rotation.x = -Math.PI / 2 + 0.05; modeLabel.position.set(0, tunnelY(-0.29) + 0.004, -0.29); this.group.add(modeLabel);
    // ギアのボタン (A/N/R) とパーキングブレーキのボタン
    for (let i = 0; i < 3; i++) B.add(rbox(0.04, 0.012, 0.035, 0.005), i === 1 ? metal : trimDark, mat4([-0.06 + i * 0.06, tunnelY(0.1) + 0.01, 0.1]));
    B.add(rbox(0.04, 0.014, 0.04, 0.006), trimDark, mat4([0.09, tunnelY(0.26) + 0.01, 0.26]));
    // 小物入れの蓋
    B.add(rbox(0.2, 0.012, 0.16, 0.008), leather, mat4([0, tunnelY(0.4) + 0.006, 0.4]));
    // 中央のディスプレイ (ダッシュの上に立つ。運転席側へ向ける)
    this.lcdTex = new THREE.CanvasTexture(this.lcd.c); this.lcdTex.colorSpace = THREE.SRGBColorSpace;
    const disp = new THREE.Group();
    disp.position.set(0.02, 0.9, -0.66); disp.rotation.set(-0.12, 0.32, 0, 'YXZ'); this.group.add(disp);
    disp.add(new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.0933), new THREE.MeshBasicMaterial({ map: this.lcdTex, toneMapped: false })));
    B.add(rbox(0.18, 0.113, 0.02, 0.008), trimDark, new THREE.Matrix4().compose(disp.position, disp.quaternion, v3(1, 1, 1)).multiply(mat4([0, 0, -0.012])));
    // エアコンのスイッチ列 (センタースタック)
    for (let i = 0; i < 6; i++) B.add(rbox(0.032, 0.014, 0.012, 0.004), i % 3 === 1 ? metal : trimDark, mat4([-0.082 + (i % 3) * 0.082, 0.68 - Math.floor(i / 3) * 0.045, -0.5 + (0.77 - 0.68 + Math.floor(i / 3) * 0.045) * 0.02], [-0.55, 0, 0]));

    // ---------------- ステアリング (D 型) ----------------
    this.wheelTilt.position.copy(WHEEL_POS);
    this.wheelTilt.rotation.x = -WHEEL_TILT;
    this.group.add(this.wheelTilt);
    this.wheelTilt.add(this.wheelSpin);
    {
      const FLAT = 0.78;                                      // 下を平らに切る位置 (半径に対する比)
      const a0 = Math.acos(FLAT);                              // 下の弦の端の角度
      const arc = new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R, 0.0175, 14, 64, Math.PI * 2 - 2 * a0), leather);
      arc.rotation.z = Math.PI / 2 + a0;                       // 弧の開き (下側) を 6 時にそろえる
      this.wheelSpin.add(arc);
      const chord = 2 * WHEEL_R * Math.sin(a0);
      const bottom = new THREE.Mesh(rbox(chord + 0.01, 0.034, 0.034, 0.012), leather);
      bottom.position.set(0, -WHEEL_R * FLAT, 0); this.wheelSpin.add(bottom);
      for (const sgn of [-1, 1]) {                             // 3 本の太いスポーク
        const sp = new THREE.Mesh(rbox(0.07, 0.022, 0.02, 0.006), carbon);
        sp.position.set(sgn * 0.1, 0.0, -0.004); sp.rotation.z = sgn * 0.12; this.wheelSpin.add(sp);
      }
      const hub = new THREE.Mesh(rbox(0.1, 0.09, 0.04, 0.025, 4), leather); hub.position.set(0, -0.006, 0.008); this.wheelSpin.add(hub);
      const hubTop = new THREE.Mesh(rbox(0.07, 0.05, 0.018, 0.012), trimDark); hubTop.position.set(0, -0.006, 0.03); this.wheelSpin.add(hubTop);
      for (const sgn of [-1, 1]) {                             // 左右の赤いボタン (スタート/ストップ・ウインカーの代わり) は緑のスイッチ
        const bt = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.01, 12).rotateX(Math.PI / 2), sgn < 0 ? green : redCover);
        bt.position.set(sgn * 0.065, -0.03, 0.035); this.wheelSpin.add(bt);
      }
      this.wheelSpin.traverse((o) => { o.castShadow = true; });
    }
    // コラムカバーとパドル (パドルはハンドルと一緒に回らない)
    const col = new THREE.Group(); col.position.copy(WHEEL_POS); col.rotation.x = -WHEEL_TILT; this.group.add(col);
    const shroud = new THREE.Mesh(rbox(0.12, 0.1, 0.22, 0.03), dash); shroud.position.set(0, -0.03, -0.15); col.add(shroud);
    for (const k of ['up', 'down'] as const) {
      const sx = k === 'up' ? 1 : -1;                          // 右=アップ、左=ダウン
      const p = this.paddle[k];
      p.position.set(sx * 0.12, 0.07, -0.04); p.rotation.z = -sx * 0.22;
      const blade = new THREE.Mesh(rbox(0.02, 0.085, 0.006, 0.003), trimDark); blade.position.set(0, -0.03, 0); p.add(blade);
      const tab = new THREE.Mesh(rbox(0.024, 0.014, 0.008, 0.003), metal); tab.position.set(0, -0.07, 0.004); p.add(tab);
      col.add(p);
    }
    for (const sgn of [-1, 1]) { const st = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.007, 0.12, 8), trimDark); st.rotation.z = (sgn * Math.PI) / 2; st.position.set(sgn * 0.09, -0.01, -0.07); col.add(st); }

    // ---------------- フルデジタルメーター ----------------
    this.tftTex = new THREE.CanvasTexture(this.tft.c); this.tftTex.colorSpace = THREE.SRGBColorSpace; this.tftTex.anisotropy = 8;
    const PW = 0.42, PH = 0.14;
    const cluster = new THREE.Group();
    const CY = 0.745, CZ = -0.55;
    cluster.position.set(DX, CY, CZ);
    cluster.rotation.x = -Math.atan2(EYE_LFA.y - CY, EYE_LFA.z - CZ);
    this.group.add(cluster);
    cluster.add(new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), new THREE.MeshBasicMaterial({ map: this.tftTex, toneMapped: false })));
    const cover = new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), glass); cover.position.z = 0.004; cluster.add(cover);
    this.drawTft({ kmh: 0, rpm: 1000, gear: 1, mode: 'NORMAL', redline: 9000, gearMax: 6 } as TftState, true);
    this.drawMode('Normal', true);

    // ---------------- ペダル (ブレーキ・アクセル・左足のフットレスト) ----------------
    const pedalDefs: ['brake' | 'gas', number, number, number][] = [['brake', DX - 0.04, 0.12, 0.075], ['gas', DX + 0.095, 0.05, 0.11]];
    for (const [k, x, w, hgt] of pedalDefs) {
      const p = this.pedals[k];
      p.position.set(x, 0.5, PEDAL_Z); this.group.add(p);
      const armP = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.3, 0.014), metal); armP.position.set(0, -0.15, 0.03); armP.rotation.x = -0.2; p.add(armP);
      const padP = new THREE.Mesh(rbox(w, hgt, 0.014, 0.006), rubber); padP.position.set(0, -0.3, 0.07); padP.rotation.x = -0.35; p.add(padP);
      for (let i = 0; i < 3; i++) { const g2 = new THREE.Mesh(new THREE.BoxGeometry(w * 0.8, 0.004, 0.004), metal); g2.position.set(0, -0.3 + (i - 1) * hgt * 0.28, 0.079 - (i - 1) * 0.005); g2.rotation.x = -0.35; p.add(g2); }
    }
    B.add(rbox(0.12, 0.17, 0.02, 0.008), metal, mat4([DX - 0.18, 0.31, PEDAL_Z + 0.07], [-0.75, 0, 0]));    // フットレスト

    // ---------------- シート (バケット型) ----------------
    const seat = (x: number) => {
      solid(rbox(0.5, 0.1, 0.52, 0.04), seatM, mat4([x, 0.22, 0.12], [0.06, 0, 0]));
      solid(rbox(0.3, 0.012, 0.4, 0.005), insert, mat4([x, 0.272, 0.12], [0.06, 0, 0]));                    // 座面のキルティング
      for (const s of [-1, 1]) solid(rbox(0.09, 0.13, 0.48, 0.04), seatM, mat4([x + s * 0.235, 0.265, 0.12], [0.06, 0, 0]));
      const back = mat4([x, 0.26, 0.34], [0.4, 0, 0]);
      solid(rbox(0.38, 0.6, 0.09, 0.035), insert, back.clone().multiply(mat4([0, 0.32, 0.045])));
      for (const s of [-1, 1]) solid(rbox(0.11, 0.58, 0.17, 0.045), seatM, back.clone().multiply(mat4([s * 0.215, 0.31, 0.0], [0, -s * 0.16, 0])));
      solid(rbox(0.3, 0.2, 0.1, 0.045), seatM, back.clone().multiply(mat4([0, 0.7, 0.05])));            // 一体のヘッドレスト
      B.add(new THREE.BoxGeometry(0.4, 0.04, 0.44), trimDark, mat4([x, 0.17, 0.1]));                       // シートレール
    };
    seat(DX); seat(-DX);

    // ---------------- ドア内張り・サイドシル ----------------
    for (const s of [-1, 1]) {
      const x0 = s * 0.8;
      B.add(extrudeZY([[-0.95, 0.2], [0.8, 0.2], [0.8, 0.86], [-0.95, 0.88]], Math.min(x0, x0 + s * 0.05), Math.max(x0, x0 + s * 0.05)), trim);
      B.add(rbox(0.06, 0.04, 1.65, 0.015), dashTop, mat4([s * 0.78, 0.83, -0.12]));                   // 窓の下のスエード
      B.add(rbox(0.07, 0.04, 0.46, 0.02), redHide, mat4([s * 0.74, 0.58, 0.22]));                    // アームレスト (赤い革)
      B.add(rbox(0.014, 0.3, 0.9, 0.01), redHide, mat4([s * 0.795, 0.5, -0.25]));                      // ドアの赤い革のインサート
      B.add(rbox(0.04, 0.03, 0.16, 0.01), trimDark, mat4([s * 0.76, 0.64, -0.12]));                  // ドアプル
      B.add(rbox(0.012, 0.022, 0.08, 0.006), metal, mat4([s * 0.775, 0.76, -0.3]));                  // インナーハンドル
      B.add(new THREE.CylinderGeometry(0.06, 0.06, 0.01, 24), black, mat4([s * 0.78, 0.4, -0.62], [0, 0, Math.PI / 2]));  // スピーカー
      B.add(rbox(0.05, 0.015, 0.1, 0.005), trimDark, mat4([s * 0.74, 0.665, 0.02]));                 // 窓スイッチ
      B.add(rbox(0.1, 0.12, 1.6, 0.02), carpet, mat4([s * 0.75, 0.22, -0.2]));                       // サイドシル
    }

    // ---------------- ルームミラー ----------------
    {
      const mir = this.mirrorAssembly;
      mir.position.set(0.0, 1.065, -0.40);
      const n = EYE_LFA.clone().sub(mir.position).normalize().add(v3(0, -0.02, 1).normalize()).normalize();
      mir.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(mir.position.clone().add(n), mir.position, UP));
      const housing = new THREE.Mesh(rbox(0.22, 0.068, 0.03, 0.018), black); housing.position.z = -0.005; mir.add(housing);
      mirrorTex.wrapS = THREE.RepeatWrapping; mirrorTex.repeat.x = -1; mirrorTex.offset.x = 1;
      this.mirror = new THREE.Mesh(new THREE.PlaneGeometry(MIRROR_W, MIRROR_H), new THREE.MeshBasicMaterial({ map: mirrorTex, color: 0xd0d0d0 }));
      this.mirror.position.z = 0.0135; mir.add(this.mirror);
      this.group.add(mir);
      mir.updateMatrix();
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.08, 8), black); stem.position.set(0, 0.05, -0.025); stem.scale.y = 0.7; mir.add(stem);
      this.mirrorCenter.set(0, 0, 0.0135).applyMatrix4(mir.matrix);
      this.mirrorRight.set(1, 0, 0).applyQuaternion(mir.quaternion);
      this.mirrorUp.set(0, 1, 0).applyQuaternion(mir.quaternion);
      this.mirrorNormal.set(0, 0, 1).applyQuaternion(mir.quaternion);
    }

    // ---------------- 後ろ: 席の後ろの棚とトランク (V10 は 前) ----------------
    B.add(new THREE.BoxGeometry(1.5, 0.03, 0.5), carpet, mat4([0, 0.88, 0.95]));                  // 棚 (リアガラスの下)
    B.add(new THREE.BoxGeometry(1.4, 0.03, 1.0), carpet, mat4([0, 0.5, 1.3]));                      // トランクの床
    B.add(new THREE.BoxGeometry(1.2, 0.03, 0.9), trimDark, mat4([0, 0.54, 1.3]));                   // ボードの下の影
    B.add(rbox(0.5, 0.2, 0.4, 0.03), trim, mat4([-0.4, 0.62, 1.35]));                              // 小さなケース

    // ---------------- ガラス (室内側の薄い反射) ----------------
    const addGlass = (pts: THREE.Vector3[]) => {
      const g = new THREE.BufferGeometry().setFromPoints([pts[0], pts[1], pts[2], pts[0], pts[2], pts[3]]);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, glass); m.renderOrder = 5; this.group.add(m);
    };
    addGlass([v3(-0.8, 0.88, -0.95), v3(0.8, 0.88, -0.95), v3(0.56, 1.17, -0.28), v3(-0.56, 1.17, -0.28)]);

    // ---------------- ドライバー ----------------
    B.add(rbox(0.4, 0.58, 0.22, 0.08, 3), jacket, mat4([DX, 0.55, 0.3], [0.4, 0, 0]));
    B.add(rbox(0.38, 0.09, 0.17, 0.04, 3), jacket, mat4([DX, 0.81, 0.35], [0.3, 0, 0]));          // 肩から首の付け根
    B.add(rbox(0.34, 0.14, 0.2, 0.06, 3), jeans, mat4([DX, 0.32, 0.17], [0.1, 0, 0]));
    {
      const a = v3(DX + 0.17, 0.78, 0.34), b = v3(DX - 0.14, 0.36, 0.12);        // 肩 (ドア側) → 腰 (トンネル側)
      const mid = a.clone().lerp(b, 0.5).add(v3(0, 0, -0.07));
      const strap = (p: THREE.Vector3, q: THREE.Vector3, w = 0.048) =>
        B.add(new THREE.BoxGeometry(w, p.distanceTo(q), 0.004), belt, new THREE.Matrix4().compose(p.clone().lerp(q, 0.5), new THREE.Quaternion().setFromUnitVectors(UP, q.clone().sub(p).normalize()), v3(1, 1, 1)));
      strap(a, mid); strap(mid, b);
      strap(v3(DX - 0.17, 0.36, 0.1), v3(DX + 0.2, 0.37, 0.14));
      B.add(rbox(0.05, 0.03, 0.012, 0.005), metal, mat4([b.x, b.y, b.z]));
    }

    // 腕・脚 (動的) と手・靴
    const limbMesh = (rRoot: number, rTip: number, m: THREE.Material) => { const g = new THREE.Mesh(new THREE.CylinderGeometry(rTip, rRoot, 1, 14, 1), m); g.castShadow = true; this.group.add(g); return g; };
    const jointMesh = (r: number, m: THREE.Material) => { const j = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), m); j.castShadow = true; this.group.add(j); return j; };
    const mkArm = (): Limb => ({ upper: limbMesh(0.05, 0.042, jacket), lower: limbMesh(0.042, 0.033, jacket), j0: jointMesh(0.054, jacket), j1: jointMesh(0.043, jacket), j2: jointMesh(0.031, glove) });
    const mkLeg = (): Limb => ({ upper: limbMesh(0.075, 0.055, jeans), lower: limbMesh(0.052, 0.04, jeans), j0: jointMesh(0.075, jeans), j1: jointMesh(0.056, jeans), j2: jointMesh(0.04, jeans) });
    this.arm = { L: mkArm(), R: mkArm() };
    this.leg = { L: mkLeg(), R: mkLeg() };
    for (const side of ['L', 'R'] as const) {
      const h = this.hand[side], sI = side === 'L' ? 1 : -1;
      const part = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { const m = new THREE.Mesh(g, glove); m.position.set(x, y, z); h.add(m); return m; };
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
      part(new THREE.CylinderGeometry(0.034, 0.036, 0.035, 14).rotateX(Math.PI / 2), 0, 0.022, 0.1);
      h.traverse((o) => { o.castShadow = true; });
      this.group.add(h);
      const sole = new THREE.Mesh(rbox(0.1, 0.07, 0.27, 0.03), shoeM); sole.position.set(0, 0, -0.08); this.shoe[side].add(sole);
      this.group.add(this.shoe[side]);
    }
    {
      const hc = EYE_LFA.clone().add(v3(0, 0.035, 0.07));
      const ell = (rx: number, ry: number, rz: number, m: THREE.Material, p: THREE.Vector3, cap = 1) => {
        const g = new THREE.SphereGeometry(1, 22, 16, 0, Math.PI * 2, 0, Math.PI * cap).scale(rx, ry, rz);
        const o = new THREE.Mesh(g, m); o.position.copy(p); o.castShadow = true; this.head.add(o); return o;
      };
      ell(0.077, 0.104, 0.097, skin, hc);
      ell(0.082, 0.1, 0.103, M({ color: 0x1b1612, roughness: 0.9 }), hc.clone().add(v3(0, 0.014, 0.008)), 0.56);
      const shades = new THREE.Mesh(rbox(0.15, 0.032, 0.02, 0.008), M({ color: 0x050506, roughness: 0.1, metalness: 0.5 }));
      shades.position.copy(EYE_LFA).add(v3(0, 0.004, -0.028)); this.head.add(shades);
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.058, 0.16, 14), skin);
      neck.scale.y = 0.6; neck.position.set(DX, 0.85, 0.365); neck.rotation.x = 0.15; neck.castShadow = true; this.head.add(neck);
      this.group.add(this.head);
    }

    B.build(this.group);
    for (const g of [this.hand.L, this.hand.R, this.wheelSpin, this.head]) mergeChildren(g);
    this.drawInfo(['FREE DRIVE', ''], true);
  }

  setLight(k: number) { for (const m of this.mats) { m.emissive.copy(m.color); m.emissiveIntensity = k; } }
  setEnvMap(tex: THREE.Texture | null) {
    for (const m of this.envMats) { m.envMap = tex; m.envMapIntensity = m.transparent ? 1.5 : 0.9; m.needsUpdate = true; }
  }

  // ---------------- デジタルメーター ----------------
  private drawTft(s: TftState, force = false) {
    const rpmQ = Math.round(s.rpm / 40), kmhQ = Math.round(s.kmh), key = `${rpmQ}|${kmhQ}|${s.gear}|${s.mode}|${Math.round(this.fuel * 100)}`;
    if (!force && key === this.tftKey) return;
    this.tftKey = key;
    const { ctx } = this.tft, W = 768, H = 256;
    ctx.fillStyle = '#030405'; ctx.fillRect(0, 0, W, H);
    const cx = 384, cy = 132, R = 118, a0 = Math.PI * 0.75, sweep = Math.PI * 1.5, max = 10000;
    const red = s.redline ?? 9000;
    const ang = (v: number) => a0 + (v / max) * sweep;
    // 中央の大きなタコメーター: 目盛り・数字・針
    for (let v = 0; v <= max; v += 250) {
      const big = v % 1000 === 0, a = ang(v), r0 = R * (big ? 0.84 : 0.92);
      ctx.strokeStyle = v >= red ? '#ff4a3a' : '#d9dee4'; ctx.lineWidth = big ? 3 : 1.2;
      ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); ctx.stroke();
      if (big) { ctx.fillStyle = v >= red ? '#ff6a5a' : '#eef2f6'; ctx.font = 'bold 18px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(v / 1000), cx + Math.cos(a) * R * 0.7, cy + Math.sin(a) * R * 0.7); }
    }
    const e = ang(clamp(s.rpm, 0, max));
    ctx.lineCap = 'butt';
    for (const [from, to, col] of [[0, red - 1500, '#47b8e8'], [red - 1500, red, '#f2c230'], [red, max, '#ff3b2a']] as [number, number, string][]) {
      const lo = ang(from), hi = Math.min(ang(to), e);
      if (hi <= lo) continue;
      ctx.strokeStyle = col; ctx.lineWidth = 8;
      ctx.beginPath(); ctx.arc(cx, cy, R * 1.07, lo, hi); ctx.stroke();
    }
    ctx.strokeStyle = '#ff8a2a'; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx + Math.cos(e) * R * 0.52, cy + Math.sin(e) * R * 0.52); ctx.lineTo(cx + Math.cos(e) * R * 0.97, cy + Math.sin(e) * R * 0.97); ctx.stroke();
    ctx.lineCap = 'butt';
    // 速度 (デジタル) とギア
    ctx.fillStyle = '#f4f7fa'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 58px "Helvetica Neue", Arial, sans-serif'; ctx.fillText(String(Math.round(s.kmh)), cx, cy + 4);
    ctx.fillStyle = '#8c96a1'; ctx.font = '16px Arial'; ctx.fillText('km/h', cx, cy + 40);
    const g = s.gear === -1 ? 'R' : s.gear === 0 ? 'N' : String(s.gear);
    ctx.fillStyle = s.gear === -1 ? '#ff6a5a' : '#f4f7fa'; ctx.font = 'bold 54px Arial'; ctx.fillText(g, cx, cy - 58);
    // 左: ドライブモード / 右: 燃料と水温の小さなダイヤル
    const mc = s.mode === 'SPORT' ? '#f2a22a' : s.mode === 'WET' ? '#47b8e8' : '#e8edf2';
    ctx.fillStyle = mc; ctx.font = 'bold 28px Arial'; ctx.fillText(s.mode, 118, 112);
    ctx.fillStyle = '#8c96a1'; ctx.font = '15px Arial'; ctx.fillText('DRIVE MODE', 118, 142);
    ctx.fillStyle = '#8c96a1'; ctx.font = 'bold 16px Arial'; ctx.fillText('AUTO', 118, 178);
    const dial = (x: number, y: number, v: number, label: string) => {
      const r = 34;
      ctx.strokeStyle = '#2a2f35'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(x, y, r, Math.PI * 0.8, Math.PI * 2.2); ctx.stroke();
      ctx.strokeStyle = '#e8edf2'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(x, y, r, Math.PI * 0.8, Math.PI * (0.8 + 1.4 * v)); ctx.stroke();
      ctx.fillStyle = '#8c96a1'; ctx.font = '14px Arial'; ctx.fillText(label, x, y + 4);
    };
    dial(640, 92, this.fuel, 'FUEL'); dial(640, 178, this.water, 'TEMP');
    // 上のシフトランプ (レッドライン近くで点灯)
    const n = 14, lit = clamp((s.rpm - (red - 1500)) / 1500, 0, 1) * n;
    for (let i = 0; i < n; i++) {
      const k = i < n / 2 ? i : n - 1 - i;
      ctx.fillStyle = k + 1 <= lit / 2 ? (k > 4 ? '#ff3b2a' : '#f2c230') : '#14171a';
      ctx.fillRect(cx - 110 + i * 16, 8, 12, 7);
    }
    this.tftTex.needsUpdate = true;
  }
  private drawMode(mode: string, force = false) {
    if (!force && mode === this.modeKey) return;
    this.modeKey = mode;
    const { ctx } = this.modeCv;
    ctx.fillStyle = '#0a0b0c'; ctx.fillRect(0, 0, 256, 64);
    ['NORMAL', 'SPORT', 'WET'].forEach((m, i) => {
      const on = m === mode.toUpperCase(), x = 14 + i * 84;
      ctx.fillStyle = on ? (m === 'SPORT' ? '#f2a22a' : m === 'WET' ? '#47b8e8' : '#e8edf2') : '#3a3e44';
      ctx.font = `bold ${on ? 22 : 20}px Arial`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(m[0] + m.slice(1).toLowerCase(), x, 32);
      if (on) { ctx.fillRect(x, 54, 66, 4); }
    });
    this.modeTex.needsUpdate = true;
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
    this.shoe[side].rotation.set(-0.55, 0, 0);
  }

  update(s: CockpitState) {
    const dt = s.dt;
    this.wheelSpin.rotation.z = -s.wheelAngle;

    // メーター (約 20Hz)
    this.tftAcc += dt;
    this.water += ((0.45 + 0.08 * (s.rpm / 9000) - this.water) * Math.min(1, dt * 0.05));
    if (this.tftAcc > 0.05) {
      this.tftAcc = 0;
      const name = (s.mode ?? 'NORMAL').toUpperCase();
      this.drawTft({ kmh: s.kmh, rpm: s.rpm, gear: s.gear, mode: name, redline: s.redline ?? 9000, gearMax: s.gearMax ?? 6 });
      this.drawMode(name[0] + name.slice(1).toLowerCase());
    }

    // パドル: ギアが変わった向きの側を引く
    if (s.gear !== this.lastGear) {
      if (s.gear > this.lastGear) this.padAnim.up = 1; else if (s.gear < this.lastGear) this.padAnim.down = 1;
      this.lastGear = s.gear;
    }
    for (const k of ['up', 'down'] as const) {
      this.padAnim[k] = Math.max(0, this.padAnim[k] - dt / 0.22);
      this.paddle[k].rotation.x = -Math.sin(Math.PI * this.padAnim[k]) * 0.3;
    }
    this.pedals.gas.rotation.x = s.throttle * 0.28;
    this.pedals.brake.rotation.x = s.brake * 0.2;

    // ---- 腕: 9時 3時の位置で握る ----
    const shift = s.headX * 0.6;
    const SL = SHOULDER_L.clone().setX(SHOULDER_L.x + shift), SR = SHOULDER_R.clone().setX(SHOULDER_R.x + shift);
    const poleR = v3(0.5, -1, 0.1).normalize(), poleL = v3(-0.5, -1, 0.1).normalize();
    const deg = (s.wheelAngle * 180) / Math.PI;
    const poseR = newPose(), poseL = newPose();
    this.gripWheel((clamp(75 + deg, -15, 150) * Math.PI) / 180, SR, poleR, poseR);
    this.gripWheel((clamp(-75 + deg, -150, 15) * Math.PI) / 180, SL, poleL, poseL);
    this.placeHand('R', poseR, SR, poleR);
    this.placeHand('L', poseL, SL, poleL);

    // ---- 脚: 右足はアクセル/ブレーキ、左足はフットレスト ----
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
    this.placeLeg('L', HIP_L, v3(DX - 0.18, 0.28, PEDAL_Z + 0.2));
  }

  /** 中央のディスプレイに表示 (ラップ・タイム・走行距離など) */
  drawInfo(lines: string[], force = false) {
    const key = lines.join('|');
    if (!force && key === this.lastInfo) return;
    this.lastInfo = key;
    const { ctx } = this.lcd;
    ctx.fillStyle = '#05090c'; ctx.fillRect(0, 0, 384, 224);
    ctx.fillStyle = '#0f1a20'; ctx.fillRect(0, 0, 384, 36);
    ctx.fillStyle = '#47b8e8'; ctx.font = 'bold 18px Arial'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(lines[0] ?? '', 14, 18);
    ctx.fillStyle = '#e8f0f6'; ctx.font = 'bold 44px "Helvetica Neue", Arial, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(lines.slice(1).join(' '), 192, 120);
    ctx.fillStyle = '#4a5560'; ctx.font = '14px Arial'; ctx.fillText('NAVI  ·  MEDIA  ·  CAR', 192, 196);
    this.lcdTex.needsUpdate = true;
  }
}

interface TftState { kmh: number; rpm: number; gear: number; mode: string; redline: number; gearMax: number }

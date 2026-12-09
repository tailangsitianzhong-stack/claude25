"""
R33 GT-R の 外装を Blender (bpy) で組み立てて glTF に書き出す。
使い方: <bpy の python> tools/blender/r33/build.py <出力.glb> [render.png]
  形は shape.py の表 + fit_result.json (写真に合わせた ずらし量)。部品:
  車体 (外板・ホイールハウス・下回り) / 窓 (サイドは メッシュの線に沿って、前後は 面に投影した パッチ) /
  ライト・グリル・開口 (正面・背面から 面に投影した パッチ) / パネルの隙間 (面に沿う 細い帯) /
  ウイング・ミラー・ドアハンドル・マフラー / ホイール 4 本 (回る部分 wheel_* と 回らないキャリパー caliper_*)
座標は Blender (X 右・Y 前・Z 上)。glTF では Y 上・-Z 前 になる (ゲームの車と同じ向き)。
"""
import sys, os, json, math
import numpy as np
import bpy, bmesh
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import shape, opt, interior

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
OUT = argv[0] if argv else '/tmp/r33.glb'
RENDER = argv[1] if len(argv) > 1 else None

# ------------------------------------------------------------------ 形 (写真に合わせた ずらし を 足す)
FIT = json.load(open(os.path.join(HERE, 'fit_result.json')))
P, END, WING = opt.apply(np.array(FIT['x']))
shape.END.clear(); shape.END.update(END); shape.WING.update(WING)
F_ = {k: shape.tab(v) for k, v in P.items() if isinstance(v, list)}


def zg(y): return float(F_['zg'](y))
def zsh(y): return float(F_['zsh'](y))
def ztop(y): return float(F_['ztop'](y))


ys = np.linspace(0.2, 0.9, 701)
gl = np.array([zg(y) - zsh(y) for y in ys]) > 0.03
DLO_REAR = -1.28                     # 後席の三角窓の 後端 (側面写真の 実測)
DLO_FRONT = float(ys[len(ys) - 1 - np.argmax(gl[::-1])])
B_PIL = (-0.545, -0.515)            # 後席の三角窓と ドアガラスの 境 (黒い 縦の帯)
COUNTS = [5, 4, 9, 11, 12, 20]
KEYS = [DLO_REAR, DLO_FRONT, *B_PIL]

# ------------------------------------------------------------------ 材質
def mat(name, color, metal=0.0, rough=0.5, coat=0.0, alpha=1.0, emit=None):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Metallic'].default_value = metal
    b.inputs['Roughness'].default_value = rough
    if coat:
        b.inputs['Coat Weight'].default_value = coat; b.inputs['Coat Roughness'].default_value = 0.05
    if alpha < 1:
        b.inputs['Alpha'].default_value = alpha
        m.surface_render_method = 'BLENDED'
    if emit:
        b.inputs['Emission Color'].default_value = (*emit, 1); b.inputs['Emission Strength'].default_value = 0.0
    return m


def srgb(h):
    c = [(h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


bpy.ops.wm.read_factory_settings(use_empty=True)
M = dict(
    paint=mat('paint', srgb(0x1b47a6), 0.45, 0.32, coat=1.0),
    under=mat('under', srgb(0x101113), 0, 0.9),
    liner=mat('liner', srgb(0x0c0c0d), 0, 0.85),
    trim=mat('trim', srgb(0x0b0c0d), 0, 0.45),
    black=mat('black', srgb(0x08090a), 0, 0.7),
    plastic=mat('plastic', srgb(0x17181a), 0, 0.6),
    grille=mat('grille', srgb(0x0a0b0c), 0.1, 0.75),
    intercooler=mat('intercooler', srgb(0x6a6e74), 0.8, 0.5),   # バンパーの 開口の 奥の 熱交換器 (銀の 網)
    gap=mat('gap', srgb(0x020203), 0, 0.9),
    glass=mat('glass', srgb(0x0d1418), 0.2, 0.04, alpha=0.40),     # 内装が 透けて 見える 濃さ
    frit=mat('frit', srgb(0x050505), 0, 0.25),
    chrome=mat('chrome', srgb(0xc9ced4), 1.0, 0.12),
    darkchrome=mat('darkchrome', srgb(0x55595f), 0.9, 0.25),
    headlamp=mat('headlamp', srgb(0xaab1b8), 0.8, 0.28, emit=srgb(0xfff3dc)),   # 反射鏡 (銀)
    hl_lens=mat('hl_lens', srgb(0xffffff), 0, 0.02, alpha=0.18),
    foglamp=mat('foglamp', srgb(0x39434b), 0.7, 0.04, emit=srgb(0xfff0c8)),
    taillamp=mat('taillamp', srgb(0xa3140f), 0.1, 0.18, emit=srgb(0xff1a0e)),
    amber=mat('amber', srgb(0xd8780e), 0, 0.2, emit=srgb(0x5a2600)),
    plate=mat('plate', srgb(0xd9d9d2), 0, 0.5),
    mirror=mat('mirror', srgb(0xd0d6dc), 1.0, 0.03),
    tire=mat('tire', srgb(0x161617), 0, 0.85),
    rim=mat('rim', srgb(0xc9cdd2), 0.55, 0.33),          # 銀の 塗装 (鏡の 金属だと 真横で 地面だけ 映って 黒く見える)
    disc=mat('disc', srgb(0x6a6d72), 0.9, 0.45),
    caliper=mat('caliper', srgb(0x2a2c30), 0.3, 0.5),
    # 内装 (色は ゲームの 運転席 cockpit.ts に 近づける)
    carpet=mat('carpet', srgb(0x161718), 0, 0.95),
    dash=mat('dash', srgb(0x2a2b2e), 0, 0.82),
    door_card=mat('door_card', srgb(0x2e2f33), 0, 0.85),
    headliner=mat('headliner', srgb(0x86878a), 0, 0.95),
    fabric=mat('fabric', srgb(0x303237), 0, 0.92),
    bolster=mat('bolster', srgb(0x1d1e21), 0, 0.8),
    gauge=mat('gauge', srgb(0x060607), 0, 0.3),
    hole=mat('hole', (1, 0, 1), 0, 1),              # 消す 面の しるし (書き出しには 残らない)
)
MI = {k: i for i, k in enumerate(M)}


def new_obj(name, bm):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    for m in M.values(): me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def smooth(ob, angle=40, by_mat=True):
    """なめらかに。角度が angle を超える 辺 (by_mat なら 材質の 境も) は 角 (glTF で 法線が分かれる)"""
    bm = bmesh.new(); bm.from_mesh(ob.data)
    for f in bm.faces: f.smooth = True
    thr = math.radians(angle)
    for e in bm.edges:
        lf = e.link_faces
        e.smooth = not (len(lf) == 2 and (lf[0].normal.angle(lf[1].normal, 0) > thr or (by_mat and lf[0].material_index != lf[1].material_index)))
    bm.to_mesh(ob.data); bm.free()


def compact_materials(ob):
    """使っていない 材質を 外す (番号を 付け直す)"""
    me = ob.data
    idx = np.zeros(len(me.polygons), np.int32); me.polygons.foreach_get('material_index', idx)
    used = sorted(set(idx.tolist())); mats = [me.materials[i] for i in used]
    remap = {o: k for k, o in enumerate(used)}
    me.materials.clear()
    for m_ in mats: me.materials.append(m_)
    me.polygons.foreach_set('material_index', np.array([remap[i] for i in idx], np.int32))


# ------------------------------------------------------------------ 車体 (外板)
V, Fq, info = shape.build(P, n_st=170, counts=COUNTS, keys=KEYS)
R, n, m, Ys, seg = info['rings'], info['n'], info['m'], info['Ys'], info['seg']
half = info['M']                     # 半断面の点数 (右半分 0..half-1、左半分は その先)


def band(j):
    """1 周の番号 j の 四角形 (j→j+1) が どの区間か (0..5)。左半分は 鏡。"""
    jj = j if j < half - 1 else (m - 1 - j)
    return int(np.searchsorted(seg, jj, side='right') - 1)


bm = bmesh.new()
LOFT = {}                            # (断面の番号 i, 周の番号 j) → (頂点, 材質): 内装の 内張りが 使う
vs = [bm.verts.new(v) for v in V]
bm.verts.ensure_lookup_table()
for (a, b, c, d) in Fq:
    ids = list(dict.fromkeys((a, b, c, d)))
    if len(ids) < 3: continue
    try: f = bm.faces.new([vs[i] for i in ids])
    except ValueError: continue
    f.material_index = MI['paint']
    off = info['off']
    if off <= a < off + (n - 1) * m and d < len(V) - 2:    # ロフトの 四角形: 区間と 前後位置で 材質
        i, j = divmod(a - off, m)
        bnd = band(j)
        yc = 0.5 * (Ys[i] + Ys[min(i + 1, n - 1)])
        if bnd == 0: f.material_index = MI['under']
        elif bnd == 4 and DLO_REAR <= yc <= DLO_FRONT:
            jj = j if j < half - 1 else (m - 2 - j)
            first, last = seg[4], seg[5] - 1
            if B_PIL[0] <= yc <= B_PIL[1]: f.material_index = MI['trim']
            elif jj == first or jj == last: f.material_index = MI['trim']     # 窓の 上下の 黒いモール
            else: f.material_index = MI['glass']
        LOFT[(i, j)] = (ids, f.material_index)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
body = new_obj('body', bm)

def bvh_of(ob):
    bm = bmesh.new(); bm.from_mesh(ob.data); bm.faces.ensure_lookup_table()
    return BVHTree.FromBMesh(bm), bm


BVH0, _ = bvh_of(body)      # くり抜く前の 外板 (ガラス・レンズの 位置)
BVH = BVH0


def surface_normals(ob, angle):
    """くり抜く前の 外板の 角ごとの 法線 (角の 辺は 分ける) と、それを 引く BVH (三角形の 番号 = loop_triangles)"""
    src = ob.copy(); src.data = ob.data.copy(); bpy.context.scene.collection.objects.link(src)
    smooth(src, angle, by_mat=False)    # 材質の 境では 分けない (窓の 縁で 反対側の 法線を 拾わない)
    me = src.data
    cn = np.zeros(len(me.loops) * 3); me.corner_normals.foreach_get('vector', cn); cn = cn.reshape(-1, 3)
    co = np.zeros(len(me.vertices) * 3); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    lt = me.loop_triangles
    tv = np.zeros(len(lt) * 3, np.int32); lt.foreach_get('vertices', tv); tv = tv.reshape(-1, 3)
    tl = np.zeros(len(lt) * 3, np.int32); lt.foreach_get('loops', tl); tl = tl.reshape(-1, 3)
    bvh = BVHTree.FromPolygons([tuple(v) for v in co], [tuple(t) for t in tv.tolist()])
    bpy.data.objects.remove(src)
    return bvh, co, tv, cn[tl]


SRC_N = surface_normals(body, 35)


def transfer_normals(ob, src, tol=0.0008):
    """くり抜いた後の 外板に、くり抜く前の なめらかな 面の 法線を 移す。
    開口の 縁の 細長い 三角形で 映り込みが 乱れるのを 防ぐ (凹みの 壁など 元の面に ない 面は そのまま)"""
    from mathutils.interpolate import poly_3d_calc
    bvh, co, tv, tn = src
    me = ob.data
    cn = np.zeros(len(me.loops) * 3); me.corner_normals.foreach_get('vector', cn); cn = cn.reshape(-1, 3)
    vco = np.zeros(len(me.vertices) * 3); me.vertices.foreach_get('co', vco); vco = vco.reshape(-1, 3)
    lv = np.zeros(len(me.loops), np.int32); me.loops.foreach_get('vertex_index', lv)
    moved = 0
    for poly in me.polygons:
        hit = bvh.find_nearest(poly.center)
        if hit[0] is None or hit[3] > tol: continue
        for li in poly.loop_indices:
            p = Vector(vco[lv[li]])
            loc, _, ti, dist = bvh.find_nearest(p)
            if loc is None or dist > tol: continue
            w = poly_3d_calc([Vector(co[k]) for k in tv[ti]], loc)
            nv = sum((Vector(tn[ti][k]) * w[k] for k in range(3)), Vector())
            if nv.length > 1e-6 and nv.normalized().dot(Vector(cn[li])) > 0.5:     # 角の 反対側の 面を 拾わない
                cn[li] = nv.normalized(); moved += 1
    me.normals_split_custom_set([tuple(v) for v in cn])
    return moved


# ------------------------------------------------------------------ 面に投影する 道具
def frame(d):
    d = Vector(d).normalized()
    up = Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((0, 1, 0))
    e1 = up.cross(d).normalized(); e2 = d.cross(e1).normalized()
    return d, e1, e2


def resample(poly, N):
    P_ = np.array(list(poly) + [poly[0]], float)
    L = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P_, axis=0), axis=1))]
    s = np.linspace(0, L[-1], N, endpoint=False)
    return np.c_[np.interp(s, L, P_[:, 0]), np.interp(s, L, P_[:, 1])]


def offset_poly(p, dist):
    """内側へ dist"""
    n_ = len(p); out = []
    area = 0.5 * np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1])
    sgn = 1 if area > 0 else -1
    for i in range(n_):
        a, b, c = p[i - 1], p[i], p[(i + 1) % n_]
        t1 = (b - a) / (np.linalg.norm(b - a) + 1e-12); t2 = (c - b) / (np.linalg.norm(c - b) + 1e-12)
        n1 = np.array([-t1[1], t1[0]]) * sgn; n2 = np.array([-t2[1], t2[0]]) * sgn
        nb = n1 + n2; nb /= (np.linalg.norm(nb) + 1e-12)
        k = 1 / max(0.3, float(np.dot(nb, n1)))
        out.append(b + nb * dist * k)
    return np.array(out)


def cast(uv, d, e1, e2, c0, bvh=None):
    bvh = bvh or BVH
    o = Vector(c0) + e1 * float(uv[0]) + e2 * float(uv[1]) - d * 4.0
    loc, nor, idx, dist = bvh.ray_cast(o, d, 8.0)
    if loc is not None and nor.dot(d) > 0: nor = -nor
    return loc, nor


def circle(cx, cz, r, n_=24):
    return [(cx + r * math.cos(a), cz + r * math.sin(a)) for a in np.linspace(0, 2 * math.pi, n_, endpoint=False)]


def rrect(x0, z0, x1, z1, r, n_=6):
    pts = []
    for (cx, cz, a0) in ((x1 - r, z0 + r, -90), (x1 - r, z1 - r, 0), (x0 + r, z1 - r, 90), (x0 + r, z0 + r, 180)):
        for a in np.linspace(a0, a0 + 90, n_):
            pts.append((cx + r * math.cos(math.radians(a)), cz + r * math.sin(math.radians(a))))
    return pts


def plane_outline(pts3, d, c0):
    d, e1, e2 = frame(d)
    return [((Vector(p) - Vector(c0)).dot(e1), (Vector(p) - Vector(c0)).dot(e2)) for p in pts3]


DIRS = {'front': (0, -1, 0), 'rear': (0, 1, 0)}


def views(kind, poly, sym=True):
    """正面 / 背面 (X,Z) か 横 (Y,Z) の 輪郭 → [(uv, d, c0)] (左右に 2 つ)"""
    out = []
    for sx in ((1, -1) if sym else (1,)):
        if kind == 'side':
            d = Vector((-sx, 0, 0)); _, e1, e2 = frame(d)
            uv = [(Vector((0, y, z)).dot(e1), Vector((0, y, z)).dot(e2)) for y, z in poly]
        else:
            d = Vector(DIRS[kind]); _, e1, e2 = frame(d)
            uv = [(Vector((sx * x, 0, z)).dot(e1), Vector((sx * x, 0, z)).dot(e2)) for x, z in poly]
        out.append((uv, d, (0, 0, 0)))
    return out


# ------------------------------------------------------------------ くり抜き (開口・灯火の 凹み・窓の下地・ホイールハウス)
CUT_BM = bmesh.new()


def add_cutter(uv, d, c0, depth, matname, N=72, K=4):
    """輪郭を d の向きに 面へ投影して、外 (15 cm 手前) から 面の depth 奥までの 柱。車体から 引くと きれいな凹みになる"""
    d, e1, e2 = frame(d)
    poly = resample(uv, N); cen = poly.mean(0)
    bm = CUT_BM; mi = MI[matname]

    def hit(p):
        loc, nor = cast(p, d, e1, e2, c0, BVH0)
        if loc is None: loc = Vector(c0) + e1 * float(p[0]) + e2 * float(p[1])
        return loc
    top = [bm.verts.new(hit(p) - d * 0.15) for p in poly]
    rings = []
    for k in range(K):
        s = 1 - k / K
        rings.append([bm.verts.new(hit(cen + (p - cen) * s) + d * depth) for p in poly])
    ctop = bm.verts.new(hit(cen) - d * 0.15); cbot = bm.verts.new(hit(cen) + d * depth)
    for i in range(N):
        j = (i + 1) % N
        bm.faces.new([top[i], top[j], rings[0][j], rings[0][i]]).material_index = mi
        bm.faces.new([ctop, top[j], top[i]]).material_index = mi
        for k in range(K - 1):
            bm.faces.new([rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i]]).material_index = mi
        bm.faces.new([rings[-1][i], rings[-1][j], cbot]).material_index = mi


def add_arch(yc, r, x0, x1, seg_=64):
    bm = CUT_BM
    ring = lambda x: [bm.verts.new((x, yc + r * math.cos(a), shape.WHEEL_Z + 0.015 + r * math.sin(a)))
                      for a in np.linspace(0, 2 * math.pi, seg_, endpoint=False)]
    A, B = ring(x0), ring(x1)
    for k in range(seg_):
        bm.faces.new([A[k], A[(k + 1) % seg_], B[(k + 1) % seg_], B[k]]).material_index = MI['liner']
    bm.faces.new(A[::-1]).material_index = MI['liner']; bm.faces.new(B).material_index = MI['liner']


ARCH = [(shape.Y_F, 0.372), (shape.Y_R, 0.352)]
for yc, r in ARCH:
    add_arch(yc, r, 0.50, 1.3); add_arch(yc, r, -1.3, -0.50)

# 前窓・後ろ窓: 輪郭 (3D の点 → 面の法線方向の 平面)
def wg_at(y): return float(F_['wsh'](y) - max(0.05, P['tumble'] * (zg(y) - zsh(y))))


def a_pillar(inset):
    return [(wg_at(y) - inset, y, zg(y) + 0.01) for y in np.linspace(DLO_FRONT - 0.01, -0.05, 9)]


ws_n = Vector((0, -0.48, -0.88)).normalized()
apl = a_pillar(0.035)
ycowl = 0.80 + float(FIT['x'][FIT['names'].index('dy_ws')])
ws_pts = apl + [(0.45, -0.07, ztop(-0.07) - 0.035), (0.0, -0.09, ztop(-0.09) - 0.03), (-0.45, -0.07, ztop(-0.07) - 0.035)] \
    + [(-x, y, z) for x, y, z in apl[::-1]] + [(-0.55, ycowl - 0.08, 0.93), (0.0, ycowl, 0.925), (0.55, ycowl - 0.08, 0.93)]
ws_c0 = (0, 0.35, 1.1)
WS = plane_outline(ws_pts, ws_n, ws_c0)
rw_n = Vector((0, 0.40, -0.92)).normalized()
y_rt = -1.00 + float(FIT['x'][FIT['names'].index('dy_rw')]) * 0.3
y_rb = -1.80 + float(FIT['x'][FIT['names'].index('dy_rw')]) * 0.8
rw_pts = [(0.50, y_rt, 1.3), (0.0, y_rt - 0.01, 1.32), (-0.50, y_rt, 1.3), (-0.60, y_rb, 1.0), (0.0, y_rb - 0.02, 1.0),
          (0.60, y_rb, 1.0)]
rw_c0 = (0, (y_rt + y_rb) / 2, 1.15)
RW = plane_outline(rw_pts, rw_n, rw_c0)
add_cutter(WS, ws_n, ws_c0, 0.03, 'hole', N=96)     # 前後の 窓は 穴 (くり抜いた 後で 壁と 底を 消す → 内装が 見える)
add_cutter(RW, rw_n, rw_c0, 0.03, 'hole', N=96)

# 正面・背面の 部品の 位置: 写真の 画素 (features.json) を カメラ (cams.json) から 外板へ 逆投影
CAMS = json.load(open(os.path.join(HERE, 'cams.json')))
FEAT = json.load(open(os.path.join(HERE, 'features.json')))


def ray_of(view, x, y, W=549, H=364):
    c = CAMS[view]
    pos = Vector(c[0:3]); d = (Vector(c[3:6]) - pos).normalized()
    r = d.cross(Vector((0, 0, 1))).normalized(); u = r.cross(d)
    roll = c[7] if len(c) > 7 else 0.0
    r, u = r * math.cos(roll) + u * math.sin(roll), -r * math.sin(roll) + u * math.cos(roll)
    return pos, (d + r * ((x - W / 2) / c[6]) + u * ((H / 2 - y) / c[6])).normalized()


def bp(view, x, y):
    pos, dv = ray_of(view, x, y)
    loc, nor, _, _ = BVH0.ray_cast(pos, dv, 30.0)
    return loc


def bp_poly(view, key):
    """多角形 → (|X|, Z) (片側の部品)"""
    return [(abs(p.x), p.z) for p in (bp(view, x, y) for x, y in FEAT[view][key]) if p is not None]


def bp_round(view, key):
    x, y, r = FEAT[view][key]
    c = bp(view, x, y); rr = [(bp(view, x + dx, y + dy) - c).length for dx, dy in ((r, 0), (-r, 0), (0, r), (0, -r))
                              if bp(view, x + dx, y + dy) is not None]
    return abs(c.x), c.z, float(np.mean(rr))


def bp_center(view, key):
    """中央を またぐ 部品 → 左右対称の 角丸の四角 (半幅は 両端の |X| の平均)"""
    P3 = [bp(view, x, y) for x, y in FEAT[view][key]]
    xs = [abs(p.x) for p in P3 if p is not None]; zs = [p.z for p in P3 if p is not None]
    hw = float(np.mean(xs)); return -hw, min(zs), hw, max(zs)


HL = bp_poly('front34', 'hl')
PROJ = bp_round('front34', 'proj')
gx0, gz0, gx1, gz1 = bp_center('front34', 'grille')
GR = [(gx0, gz0), (gx1, gz0), (gx1 + 0.01, (gz0 + gz1) / 2), (gx1, gz1), (0.0, gz1 + 0.006), (gx0, gz1), (gx0 - 0.01, (gz0 + gz1) / 2)]
HL = [(max(x, gx1 + 0.012), z) for x, z in HL]   # 前照灯は グリルの 端で 終わる (重なると レンズが グリルに かぶる)
ix0, iz0, ix1, iz1 = bp_center('front34', 'intake')
INT = rrect(ix0, iz0, ix1, iz1, 0.03)
px0, pz0, px1, pz1 = bp_center('front34', 'plate')
SLOT = bp_poly('front34', 'slot'); SIDE = bp_poly('front34', 'side_intake'); LIP = bp_poly('front34', 'lip')
FOG = bp_round('front34', 'fog')
LO = bp_round('rear34', 'lamp_o'); LI = bp_round('rear34', 'lamp_i')
TAIL = [(LO[0], LO[2], LO[1]), (LI[0], LI[2], LI[1])]
LAMP_H = bp_poly('rear34', 'housing'); GARN = bp_poly('rear34', 'garnish')
qx0, qz0, qx1, qz1 = bp_center('rear34', 'plate')
print('FEATURES hl', [tuple(round(v, 3) for v in p) for p in HL])
print('FEATURES tail', [tuple(round(v, 3) for v in t) for t in TAIL], 'fog', [round(v, 3) for v in FOG], 'proj', [round(v, 3) for v in PROJ])
print('FEATURES grille', round(gx1, 3), round(gz0, 3), round(gz1, 3), 'intake', round(ix1, 3), round(iz0, 3), round(iz1, 3))
for uv, d, c0 in views('front', HL): add_cutter(uv, d, c0, 0.03, 'headlamp')
for uv, d, c0 in views('front', GR, sym=False): add_cutter(uv, d, c0, 0.035, 'grille')
for uv, d, c0 in views('front', INT, sym=False): add_cutter(uv, d, c0, 0.08, 'grille')
for uv, d, c0 in views('front', SIDE): add_cutter(uv, d, c0, 0.06, 'grille')
for uv, d, c0 in views('front', LIP): add_cutter(uv, d, c0, 0.04, 'black', K=1)
for uv, d, c0 in views('front', SLOT): add_cutter(uv, d, c0, 0.035, 'black', K=1)
# 背面
# 尾灯の 凹み: 2 つの 丸を 包む 角丸 (実車は 周りが 車体色。黒いのは 灯火の すぐ周り だけ)
_m = 0.014; _r = max(LO[2], LI[2]) + _m
LAMP_BOX = rrect(LI[0] - LI[2] - _m, min(LO[1], LI[1]) - _r, LO[0] + LO[2] + _m, max(LO[1], LI[1]) + _r, _r - 0.002, n_=10)
for uv, d, c0 in views('rear', LAMP_BOX): add_cutter(uv, d, c0, 0.018, 'black')
for uv, d, c0 in views('rear', rrect(qx0 - 0.01, qz0 - 0.01, qx1 + 0.01, qz1 + 0.01, 0.008), sym=False): add_cutter(uv, d, c0, 0.014, 'black', K=1)
# 横
for uv, d, c0 in views('side', rrect(-0.62, 0.745, -0.45, 0.772, 0.01)): add_cutter(uv, d, c0, 0.014, 'black', K=1)

bmesh.ops.recalc_face_normals(CUT_BM, faces=CUT_BM.faces)
def nonmanifold(ob):
    bm = bmesh.new(); bm.from_mesh(ob.data)
    n_ = sum(1 for e in bm.edges if not e.is_manifold); bm.free(); return n_


cut_ob = new_obj('cutters', CUT_BM)
print('NONMANIFOLD body', nonmanifold(body), 'cutters', nonmanifold(cut_ob), 'faces', len(body.data.polygons))
mod = body.modifiers.new('cut', 'BOOLEAN'); mod.operation = 'DIFFERENCE'; mod.object = cut_ob
mod.solver = 'EXACT'; mod.material_mode = 'TRANSFER'; mod.use_self = True
with bpy.context.temp_override(object=body, active_object=body, selected_objects=[body]):
    bpy.ops.object.modifier_apply(modifier=mod.name)
bpy.data.objects.remove(cut_ob)
bm_ = bmesh.new(); bm_.from_mesh(body.data)
bmesh.ops.delete(bm_, geom=[f for f in bm_.faces if f.material_index == MI['hole']], context='FACES')
bm_.to_mesh(body.data); bm_.free()
print('AFTER CUT faces', len(body.data.polygons))
BVH, BVH_BM = bvh_of(body)       # くり抜いた後 (凹みの 底に 置く部品・内装の 内張り)


# ------------------------------------------------------------------ 面に貼る 部品 (レンズ・灯火・ナンバー・ガラス)
def patch(name, outline, d, c0, rings, fill_mat, fill_depth=0.0, dome=0.0, N=72, K=4, bvh=None):
    """outline: (u,v) の 多角形 (d に垂直な面の 座標、原点 c0)。rings: 外から内へ [(内側への幅, 面からの高さ, その内側までの帯の材質)]。
    中は fill_mat で 中心へ (高さ fill_depth、dome で ふくらみ)。"""
    d, e1, e2 = frame(d)
    poly = resample(outline, N)
    loops = [(poly, rings[0][1])]
    cur = poly
    for k in range(1, len(rings)):
        cur = offset_poly(cur, rings[k][0]); loops.append((cur, rings[k][1]))
    inner = cur; cen = inner.mean(0)
    for k in range(1, K + 1):
        s = 1 - k / (K + 1)
        loops.append((cen + (inner - cen) * s, fill_depth + dome * (1 - s * s)))
    bm = bmesh.new()
    vl = []
    for pts, h in loops:
        row = []
        for uv in pts:
            loc, nor = cast(uv, d, e1, e2, c0, bvh)
            if loc is None: loc, nor = Vector(c0) + e1 * float(uv[0]) + e2 * float(uv[1]), -d
            row.append(bm.verts.new(loc + nor * h))
        vl.append(row)
    loc, nor = cast(cen, d, e1, e2, c0, bvh)
    center = bm.verts.new((loc if loc is not None else Vector(c0)) + (nor if nor is not None else -d) * (fill_depth + dome))
    mats = [r[2] for r in rings[1:]] + [fill_mat] * (K + 1)
    for k in range(len(vl) - 1):
        for i in range(N):
            f = bm.faces.new([vl[k][i], vl[k][(i + 1) % N], vl[k + 1][(i + 1) % N], vl[k + 1][i]])
            f.material_index = MI[mats[k] if k < len(mats) else fill_mat]
    for i in range(N):
        bm.faces.new([vl[-1][i], vl[-1][(i + 1) % N], center]).material_index = MI[fill_mat]
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    fsum = sum((f.normal for f in bm.faces), Vector())
    if fsum.dot(d) > 0: bmesh.ops.reverse_faces(bm, faces=bm.faces)
    return new_obj(name, bm)


def put(kind, name, poly, rings, fill, depth=0.0, dome=0.0, sym=True, **kw):
    return [patch(name, uv, d, c0, rings, fill, depth, dome, **kw) for uv, d, c0 in views(kind, poly, sym)]


# 窓ガラス (縁は 黒い セラミック) — くり抜く前の 面に 4 mm 浮かせる
patch('windshield', WS, ws_n, ws_c0, [(0, 0.004, ''), (0.07, 0.004, 'frit')], 'glass', fill_depth=0.004, N=96, bvh=BVH0)
patch('rear_window', RW, rw_n, rw_c0, [(0, 0.004, ''), (0.06, 0.004, 'frit')], 'glass', fill_depth=0.004, N=96, bvh=BVH0)
# 前照灯: 凹み (底は 反射鏡) に 丸い プロジェクター 2 つ、表に 透明な レンズ
for cx, k, ring in ((PROJ[0], 0.75, 'chrome'), (PROJ[0] - 0.13, 1.15, 'darkchrome')):
    put('front', 'projector', circle(cx, PROJ[1], PROJ[2] * k), [(0, 0.002, ''), (0.008, 0.0, ring)], 'foglamp',
        0.004, 0.008, K=2)
put('front', 'hl_lens', HL, [(0, 0.002, '')], 'hl_lens', 0.002, K=2, bvh=BVH0)
put('front', 'foglamp', circle(FOG[0], FOG[1], FOG[2]), [(0, 0.004, ''), (0.006, 0.002, 'chrome')], 'foglamp', 0.004, 0.008, K=2)
put('front', 'intercooler', rrect(ix0 + 0.015, iz0 + 0.015, ix1 - 0.015, iz1 - 0.015, 0.02), [(0, 0.003, '')], 'intercooler',
    sym=False, K=1)
# 前の ナンバーは 開口の 前に ステーで 付くので くり抜く前の 面 (BVH0) から 1.2 cm 浮かせる
put('front', 'plate_f', rrect(px0, pz0, px1, pz1, 0.006), [(0, 0.012, '')], 'plate', 0.012, sym=False, K=1, bvh=BVH0)
# 背面: 丸 4 灯 (枠は クローム)・下の 帯・ナンバー・反射板
for cx, r_, cz in TAIL:
    put('rear', 'taillamp', circle(cx, cz, r_, 40), [(0, 0.004, ''), (0.010, 0.006, 'chrome')], 'taillamp', 0.008, 0.02, K=3)
put('rear', 'garnish', GARN, [(0, 0.003, '')], 'darkchrome', 0.003, K=1, bvh=BVH0)
put('rear', 'plate_r', rrect(qx0, qz0, qx1, qz1, 0.006), [(0, 0.004, '')], 'plate', 0.004, sym=False, K=1)
# 横: 前フェンダーの マーカー・ドアハンドル (凹みの 中の 取っ手)
put('side', 'marker', rrect(0.745, 0.548, 0.815, 0.572, 0.008), [(0, 0.003, '')], 'amber', 0.003, K=1, bvh=BVH0)
put('side', 'door_handle', rrect(-0.60, 0.752, -0.47, 0.765, 0.005), [(0, 0.006, '')], 'trim', 0.006, K=1)


# ------------------------------------------------------------------ パネルの隙間 (面に沿う 細い帯)
def ribbon(name, pts3, d, width=0.0035, lift=0.0008, bvh=None):
    """pts3 の 近くの 面の点 (d の向きに 投影) を つなぐ 細い帯"""
    d = Vector(d).normalized(); bvh = bvh or BVH
    bm = bmesh.new(); prev = None; rows = []
    P3 = [Vector(p) for p in pts3]
    for i, p in enumerate(P3):
        loc, nor, _, _ = bvh.ray_cast(p - d * 2.0, d, 4.0)
        if loc is None: rows.append(None); continue
        t = (P3[min(i + 1, len(P3) - 1)] - P3[max(i - 1, 0)]).normalized()
        side_ = nor.cross(t).normalized() * width / 2
        a = bm.verts.new(loc + nor * lift + side_); b = bm.verts.new(loc + nor * lift - side_)
        rows.append((a, b))
    for r0, r1 in zip(rows, rows[1:]):
        if r0 is None or r1 is None: continue
        f = bm.faces.new([r0[0], r1[0], r1[1], r0[1]]); f.material_index = MI['gap']
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return new_obj(name, bm)


def line(a, b, n_=24):
    return [tuple(np.array(a) + (np.array(b) - np.array(a)) * t) for t in np.linspace(0, 1, n_)]


gaps = []
for sx in (1, -1):
    dx = (-sx, 0, 0)
    gaps += [ribbon('gap', line((sx, 0.585, 0.40), (sx, 0.600, 0.875)), dx),          # ドアの前
             ribbon('gap', line((sx, -0.690, 0.40), (sx, -0.672, 0.905)), dx),        # ドアの後ろ
             ribbon('gap', line((sx, -0.690, 0.402), (sx, 0.585, 0.402), 40), dx),     # ドアの下
             ribbon('gap', line((sx, 1.86, 0.33), (sx, 1.80, 0.62)), dx),              # 前バンパーと フェンダー
             ribbon('gap', line((sx, -2.08, 0.30), (sx, -2.02, 0.70)), dx)]            # 後ろバンパー
# ボンネット (上から): 後ろの線 と 両脇
yh0 = ycowl + 0.05     # 前窓の 下端より 前 (y は 前が +)。名前は ゲームが カウルの 位置として 読む
gaps.append(ribbon('gap_hood', [(x, yh0 + 0.02 * (1 - (x / 0.7) ** 2), 2) for x in np.linspace(-0.70, 0.70, 40)], (0, 0, -1)))
for sx in (1, -1):
    gaps.append(ribbon('gap', [(sx * (0.70 - 0.10 * max(0, (y - 1.6) / 0.5)), y, 2) for y in np.linspace(yh0, 2.12, 40)],
                       (0, 0, -1)))
# カウル (前窓と ボンネットの 間): 黒い 樹脂の 板 (上から 貼る。後ろの 端は ガラスの 下へ 1 cm)
def cowl_panel(nx=40, nr=4, lift=0.0025):
    """前窓の 下端 (ガラスの 下へ 1 cm) と ボンネットの 後ろの 線の 間の 帯。上から くり抜く前の 面へ 落とす"""
    bm_c = bmesh.new(); rows = []
    for x in np.linspace(-0.66, 0.66, nx):
        y_ws = ycowl - 0.08 * (x / 0.55) ** 2 - 0.01; y_h = yh0 + 0.02 * (1 - (x / 0.7) ** 2) - 0.004
        col = []
        for t in np.linspace(0, 1, nr):
            loc, nor, _, _ = BVH0.ray_cast(Vector((x, y_ws + (y_h - y_ws) * t, 3.0)), Vector((0, 0, -1)), 6.0)
            col.append(bm_c.verts.new(loc + nor * lift))
        rows.append(col)
    for c0, c1 in zip(rows, rows[1:]):
        for k in range(nr - 1):
            f = bm_c.faces.new([c0[k], c1[k], c1[k + 1], c0[k + 1]]); f.material_index = MI['trim']
            f.normal_update()
            if f.normal.z < 0: f.normal_flip()
    return new_obj('cowl', bm_c)


cowl_panel()
# トランク: 前の線 と 両脇 (上から)、後ろの端 (後ろから)
yt0 = y_rb - 0.04
gaps.append(ribbon('gap', [(x, yt0, 2) for x in np.linspace(-0.62, 0.62, 30)], (0, 0, -1), bvh=BVH0))   # 後ろ窓の 穴に 落ちない
for sx in (1, -1):
    gaps.append(ribbon('gap', [(sx * 0.64, y, 2) for y in np.linspace(yt0, -2.36, 30)], (0, 0, -1)))
gaps.append(ribbon('gap', [(x, -3, 0.962) for x in np.linspace(-0.66, 0.66, 30)], (0, 1, 0)))


# ------------------------------------------------------------------ ウイング・ミラー・マフラー
def from_parts(name, parts, matname):
    bm = bmesh.new()
    for _, Vp, Fp in parts:
        vv = [bm.verts.new(v) for v in Vp]
        for f in Fp:
            ids = list(dict.fromkeys(f))
            if len(ids) >= 3:
                try: bm.faces.new([vv[i] for i in ids]).material_index = MI[matname]
                except ValueError: pass
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return new_obj(name, bm)


wing = from_parts('wing', shape.wing(), 'paint')
mirrors = from_parts('mirrors', shape.mirrors(), 'paint')
# 鏡面 (後ろ向きの 面) と 根元
bm = bmesh.new()
mr = shape.MIRROR
for sx in (1, -1):
    xs_ = np.linspace(mr['x0'] + 0.03, mr['x1'] - 0.012, 6)
    zc, hz, yb = (mr['z0'] + mr['z1']) / 2, (mr['z1'] - mr['z0']) / 2 * 0.82, mr['y0'] + 0.03
    ring = [bm.verts.new((sx * x, yb - 0.002, zc + hz * s)) for x in xs_ for s in (-1, 1)]
    for k in range(len(xs_) - 1):
        f = bm.faces.new([ring[2 * k], ring[2 * k + 2], ring[2 * k + 3], ring[2 * k + 1]]); f.material_index = MI['mirror']
    b0 = bmesh.ops.create_cube(bm, size=1.0)['verts']
    bmesh.ops.scale(bm, vec=(0.10, 0.06, 0.03), verts=b0)
    bmesh.ops.translate(bm, vec=(sx * (mr['x0'] - 0.03), (mr['y0'] + mr['y1']) / 2, mr['z0'] + 0.01), verts=b0)
    for f in {f for v in b0 for f in v.link_faces}: f.material_index = MI['paint']
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
new_obj('mirror_glass', bm)

bm = bmesh.new()
r = bmesh.ops.create_cone(bm, cap_ends=True, segments=24, radius1=0.045, radius2=0.045, depth=0.16)
bmesh.ops.rotate(bm, verts=r['verts'], cent=(0, 0, 0), matrix=__import__('mathutils').Matrix.Rotation(math.pi / 2, 3, 'X'))
bmesh.ops.translate(bm, verts=r['verts'], vec=(-0.42, -2.42, 0.28))
for f in bm.faces: f.material_index = MI['chrome']
new_obj('exhaust', bm)


# ------------------------------------------------------------------ ホイール (17 インチ・5 本 ツインスポーク)・タイヤ 245/45R17
def revolve(bm, prof, seg_, matname, x0=0.0):
    """prof: [(x, r)] を X 軸まわりに 回す"""
    rings_ = []
    for x, rr in prof:
        rings_.append([bm.verts.new((x0 + x, rr * math.cos(a), rr * math.sin(a)))
                       for a in np.linspace(0, 2 * math.pi, seg_, endpoint=False)])
    for k in range(len(rings_) - 1):
        for i in range(seg_):
            f = bm.faces.new([rings_[k][i], rings_[k][(i + 1) % seg_], rings_[k + 1][(i + 1) % seg_], rings_[k + 1][i]])
            f.material_index = MI[matname]


def wheel(name, side_):
    """side_=+1: 右 (外側が +X)。原点は ハブの中心。"""
    bm = bmesh.new()
    s = side_
    rr, wt = 0.2159, 0.122           # リム半径 (17")・タイヤ幅の半分
    tire = [(-0.100, rr + 0.004), (-0.112, rr + 0.03), (-0.120, rr + 0.065), (-0.116, 0.284), (-0.100, 0.300),
            (-0.07, 0.3055), (0.0, 0.3062), (0.07, 0.3055), (0.100, 0.300), (0.116, 0.284), (0.120, rr + 0.065),
            (0.112, rr + 0.03), (0.100, rr + 0.004)]
    revolve(bm, [(x * s, r_) for x, r_ in tire], 56, 'tire')
    # リムの 外周 と 内側の 筒
    lip = [(0.098, rr - 0.006), (0.104, rr + 0.006), (0.096, rr + 0.012), (0.086, rr - 0.004), (0.080, rr - 0.016),
           (-0.09, rr - 0.016), (-0.10, rr)]
    revolve(bm, [(x * s, r_) for x, r_ in lip], 56, 'rim')
    spokes = []                      # (面, その区間の 中心): 開いた 筒は 向きの 自動修正で 裏返るので 後で 外向きに そろえる
    # スポーク: 5 組 × 2 本。ハブ (r 0.07) から リム (r 0.20) へ、外側が 少し くぼむ
    for k in range(5):
        for off in (-0.085, 0.085):
            a0 = 2 * math.pi * k / 5 + off
            prof = []
            for t in np.linspace(0, 1, 6):
                rad = 0.068 + t * (0.203 - 0.068)
                x = 0.070 - 0.018 * math.sin(math.pi * t) - 0.012 * t
                wdt = 0.017 + 0.006 * t
                ang = a0 + (off * -0.55) * t
                prof.append((x, rad, ang, wdt / max(rad, 0.05)))
            vv = []
            for x, rad, ang, dw in prof:
                for da, dx in ((-dw, 0.0), (dw, 0.0), (dw, -0.022), (-dw, -0.022)):
                    vv.append(bm.verts.new((s * (x + dx), rad * math.cos(ang + da), rad * math.sin(ang + da))))
            for i in range(len(prof) - 1):
                cen = sum((v.co for v in vv[4 * i:4 * i + 8]), Vector()) / 8
                for q in range(4):
                    a, b = 4 * i + q, 4 * i + (q + 1) % 4
                    f = bm.faces.new([vv[a], vv[b], vv[b + 4], vv[a + 4]]); f.material_index = MI['rim']
                    spokes.append((f, cen))
    # ハブ・センターキャップ・ナット
    revolve(bm, [(0.050 * s, 0.0), (0.072 * s, 0.035), (0.074 * s, 0.075), (0.060 * s, 0.080), (0.040 * s, 0.075)], 32, 'rim')
    for k in range(5):
        a = 2 * math.pi * (k + 0.5) / 5
        c = bmesh.ops.create_cone(bm, cap_ends=True, segments=6, radius1=0.011, radius2=0.011, depth=0.02)
        bmesh.ops.rotate(bm, verts=c['verts'], cent=(0, 0, 0),
                         matrix=__import__('mathutils').Matrix.Rotation(math.pi / 2, 3, 'Y'))
        bmesh.ops.translate(bm, verts=c['verts'], vec=(s * 0.073, 0.052 * math.cos(a), 0.052 * math.sin(a)))
        for f in {f for v in c['verts'] for f in v.link_faces}: f.material_index = MI['chrome']
    # ブレーキディスク
    revolve(bm, [(-0.01 * s, 0.08), (-0.01 * s, 0.162), (0.012 * s, 0.162), (0.012 * s, 0.08)], 40, 'disc')
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f, cen in spokes:
        f.normal_update()
        if f.normal.dot(f.calc_center_median() - cen) < 0: f.normal_flip()
    return new_obj(name, bm)


def caliper(name, side_, front_):
    bm = bmesh.new()
    c = bmesh.ops.create_cube(bm, size=1.0)['verts']
    bmesh.ops.scale(bm, vec=(0.07, 0.12, 0.06), verts=c)
    a = math.radians(35 if front_ else 145)
    bmesh.ops.translate(bm, vec=(side_ * 0.004, 0.155 * math.cos(a), 0.155 * math.sin(a)), verts=c)
    for f in bm.faces: f.material_index = MI['caliper']
    return new_obj(name, bm)


wheel_objs = []
WHEEL0 = wheel('wheel_FR', 1)       # 4 本で 1 つの 形を 共有 (左は X を 反転)。AO も 1 枚で 済む
for nm, yc, tr in (('F', shape.Y_F, shape.TRACK_F), ('R', shape.Y_R, shape.TRACK_R)):
    for sd, sx in (('L', -1), ('R', 1)):
        if nm + sd == 'FR': w = WHEEL0
        else:
            w = bpy.data.objects.new('wheel_' + nm + sd, WHEEL0.data); bpy.context.scene.collection.objects.link(w)
            w.scale = (sx, 1, 1)
        w.location = (sx * tr / 2, yc, shape.WHEEL_Z)
        cl = caliper('caliper_' + nm + sd, sx, nm == 'F'); cl.location = w.location
        wheel_objs += [w, cl]

# ------------------------------------------------------------------ 仕上げ・書き出し
for ob in bpy.context.scene.objects:
    if ob.type == 'MESH':
        smooth(ob, 35 if ob.name.startswith(('body', 'wing', 'mirror')) else 30)
        if ob.name == 'body': print('NORMALS moved', transfer_normals(ob, SRC_N), 'of', len(ob.data.loops))
        compact_materials(ob)


def unwrap(ob, margin=0.004):
    for o in bpy.context.scene.objects: o.select_set(o == ob)
    bpy.context.view_layer.objects.active = ob
    with bpy.context.temp_override(object=ob, active_object=ob, edit_object=ob, selected_objects=[ob]):
        bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=margin)
        bpy.ops.object.mode_set(mode='OBJECT')


def ao_group():
    """glTF の 書き出しが 遮蔽 (occlusionTexture) を 読む ノード群"""
    g = bpy.data.node_groups.get('glTF Material Output')
    if g is None:
        g = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
        g.interface.new_socket('Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
    return g


def bake_ao(ob, size, dist, samples, suffix, ground=True, alone=False):
    """周りの 部品も 含めた 遮蔽 (AO) を テクスチャに 焼き、ob の 材質 (ob 専用の 複製) の occlusion に つなぐ。
    three.js では aoMap: 空・映り込みの 光だけ 暗くなり、日差しは そのまま。"""
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = samples
    if sc.world is None: sc.world = bpy.data.worlds.new('w')
    sc.world.light_settings.distance = dist
    unwrap(ob)
    img = bpy.data.images.new(ob.name + '_ao', size, size, alpha=False)
    img.colorspace_settings.name = 'Non-Color'
    g = ao_group()
    for i, m in enumerate(list(ob.data.materials)):
        if m.name in ('glass',): continue          # ガラスの 映り込みは 暗くしない
        m2 = m.copy(); m2.name = m.name + suffix; ob.data.materials[i] = m2
        nt = m2.node_tree
        tex = nt.nodes.new('ShaderNodeTexImage'); tex.image = img; nt.nodes.active = tex
        sep = nt.nodes.new('ShaderNodeSeparateColor'); nt.links.new(tex.outputs['Color'], sep.inputs['Color'])
        gn = nt.nodes.new('ShaderNodeGroup'); gn.node_tree = g; nt.links.new(sep.outputs['Red'], gn.inputs['Occlusion'])
    for o in bpy.context.scene.objects: o.select_set(o == ob)
    bpy.context.view_layer.objects.active = ob
    sc.render.bake.margin = 6
    hidden = [o for o in sc.objects if alone and o != ob and not o.hide_render]
    for o in hidden: o.hide_render = True                   # alone: 自分だけで 焼く (回る 車輪に 車体の 影を 入れない)
    gob = None
    if ground:                                               # 焼く間だけ 地面 (下回り・車体の 下側を 暗く)
        gme = bpy.data.meshes.new('bake_ground')
        gme.from_pydata([(-20, -20, 0), (20, -20, 0), (20, 20, 0), (-20, 20, 0)], [], [(0, 1, 2, 3)])
        gob = bpy.data.objects.new('bake_ground', gme); sc.collection.objects.link(gob)
    bpy.ops.object.bake(type='AO')
    if gob: bpy.data.objects.remove(gob)
    for o in hidden: o.hide_render = False
    a = np.zeros(size * size * 4, np.float32); img.pixels.foreach_get(a)
    print('AO', ob.name, size, 'mean', round(float(a[0::4].mean()), 3), 'min', round(float(a[0::4].min()), 3))


# ------------------------------------------------------------------ 内装 (窓ごしに 見える 部分。寸法は ゲームの 運転席と 同じ)
SHELL_FIX = [0]


def inner_shell(inset=0.025):
    """内張り: 車体の ロフトの 四角形を 内側へ inset ずらした 面。窓 (ガラスの 帯)・前後の 窓の 穴・床下は 空ける。
    ロフトの 線に 沿うので 窓の 縁と ぴったり そろう"""
    bm_i = bmesh.new(); vmap = {}

    def vin(k):
        if k not in vmap:
            p = Vector(V[k]); loc, nor, _, _ = BVH0.find_nearest(p)
            q = p - nor * inset
            for _ in range(4):        # 角の 近くで 隣の 面の 外へ 出たら その面の 内側へ 戻す
                l2, n2, _, _ = BVH0.find_nearest(q)
                if (q - l2).dot(n2) > -0.5 * inset: q = l2 - n2 * inset; SHELL_FIX[0] += 1
                else: break
            vmap[k] = bm_i.verts.new(q)
        return vmap[k]
    for (i, j), (ids, mi) in LOFT.items():
        if not (interior.Y_REAR <= Ys[i] <= interior.Y_FRONT) or mi in (MI['glass'], MI['under']): continue
        cen = sum((Vector(V[k]) for k in ids), Vector()) / len(ids)
        if BVH.find_nearest(cen)[3] > 0.002: continue      # 前後の 窓の 穴 (縁を またぐ 面は 残す: 柱の 裏の 塗装を 隠す。はみ出しは ガラスの 黒い帯が 隠す)
        zc = float(np.mean([V[k][2] for k in ids]))
        if zc < interior.FLOOR_Z + 0.03: continue
        f = bm_i.faces.new([vin(k) for k in ids])
        f.material_index = MI['headliner' if (band(j) == 5 or zc > 1.06) else 'door_card']
    for f in bm_i.faces:                                      # 面は 車室の 中心 (縦の 軸) を 向く (AO を 焼く 向き)
        f.normal_update(); c = f.calc_center_median()
        if f.normal.dot(Vector((0.0, c.y, 0.7)) - c) < 0: f.normal_flip()
    return bm_i


SHELL = new_obj('interior_shell', inner_shell())
print('SHELL fixed', SHELL_FIX[0])       # 内張りは 運転席視点でも 使う (車体の 裏を 隠す) ので 別の 部品
_ibm, _sw = interior.build(interior.Ctx(MI, BVH, BVH_BM), bmesh.new())
INTERIOR = new_obj('interior', _ibm)
STEERING = new_obj('steering', _sw)


def facing_check():
    """面の 向きの 点検: 車体の 近く (5 cm 以内) の 面が 車体の 面と 逆を 向いている 割合 (部品ごと)"""
    bad = []
    for ob in bpy.context.scene.objects:
        if ob.type != 'MESH' or ob.name.startswith(('body', 'wheel', 'caliper', 'interior', 'steering')): continue
        mw = ob.matrix_world; n_in = n_all = 0
        for p_ in ob.data.polygons:
            c = mw @ p_.center
            loc, nor, _, d = BVH0.find_nearest(c)
            if loc is None or d > 0.05: continue
            fn = (mw.to_3x3() @ p_.normal).normalized()
            n_all += 1; n_in += fn.dot(nor) < -0.3
        if n_all and n_in / n_all > 0.2: bad.append((ob.name, n_in, n_all))
    print('FACING inward-heavy parts', bad)


facing_check()
AO = int(os.environ.get('AO', '1024'))
if AO:
    bake_ao(body, AO, 0.6, int(os.environ.get('AO_SAMPLES', '48')), '_body')
    bake_ao(INTERIOR, AO // 2, 0.3, int(os.environ.get('AO_SAMPLES', '48')), '_int', ground=False)
    bake_ao(SHELL, AO // 2, 0.3, int(os.environ.get('AO_SAMPLES', '48')), '_shell', ground=False)
    bake_ao(WHEEL0, AO // 2, 0.15, int(os.environ.get('AO_SAMPLES', '48')), '_wheel', ground=False, alone=True)

stats = {ob.name: len(ob.data.polygons) for ob in bpy.context.scene.objects if ob.type == 'MESH'}
tris = 0
for ob in bpy.context.scene.objects:
    if ob.type == 'MESH': tris += sum(len(p.vertices) - 2 for p in ob.data.polygons)
print('OBJECTS', len(stats), 'TRIS', tris, 'DLO', round(DLO_REAR, 3), round(DLO_FRONT, 3))
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_apply=True, export_yup=True,
                          export_image_format='JPEG', export_jpeg_quality=88)
print('WROTE', OUT)

if RENDER:
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'; sc.cycles.samples = 48; sc.cycles.device = 'CPU'
    sc.render.resolution_x, sc.render.resolution_y = 1100, 620
    w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True
    nt = w.node_tree; bg = nt.nodes['Background']; bg.inputs['Strength'].default_value = float(os.environ.get('SKY', '0.6'))
    try:
        sky = nt.nodes.new('ShaderNodeTexSky'); nt.links.new(sky.outputs['Color'], bg.inputs['Color'])
    except Exception:
        bg.inputs['Color'].default_value = (0.55, 0.6, 0.66, 1)
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); sc.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(40), 0, math.radians(30)); sun.data.energy = 3.5
    bpy.ops.mesh.primitive_plane_add(size=40); bpy.context.object.data.materials.append(mat('ground', (0.22, 0.22, 0.22), 0, 0.7))
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); sc.collection.objects.link(cam); sc.camera = cam
    cam.data.sensor_fit = 'HORIZONTAL'; cam.data.sensor_width = 36
    base, ext = os.path.splitext(RENDER)
    pc = os.environ.get('PHOTOCAMS')
    if pc:   # 写真と 同じカメラ (fit.py の cams.json: 位置・注視点・焦点距離 px・回転)
        W_, H_ = 549, 364
        sc.render.resolution_x, sc.render.resolution_y = W_ * 2, H_ * 2
        views = []
        for k, c in json.load(open(pc)).items():
            views.append((k, c[0:3], c[3:6], c[6] / W_ * 36, c[7] if len(c) > 7 else 0.0))
    else:
        views = [(str(k), v[0:3], v[3:6], v[6], 0.0) for k, v in enumerate(json.loads(os.environ.get('VIEWS', '[[4.6,4.8,1.3,0,0,0.55,35]]')))]
    for k, pos, tgt, lens, roll in views:
        cam.location = pos; cam.data.lens = lens
        dvec = Vector(tgt) - Vector(pos)
        q = dvec.to_track_quat('-Z', 'Y')
        from mathutils import Quaternion
        q = q @ Quaternion((0, 0, 1), -roll)
        cam.rotation_euler = q.to_euler()
        sc.render.filepath = base + '_' + k + ext
        bpy.ops.render.render(write_still=True)
    print('RENDERED')

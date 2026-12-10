"""
R33 の 内装 (外から 窓ごしに 見える 部分)。寸法は ゲームの 運転席 (src/cockpit.ts) に そろえる。
three (y 上・+z 後ろ) の (x, y, z) は Blender (Z 上・+Y 前) の (x, -z, y)。X 軸まわりの 回転角は 同じ。運転席は 右 (+X)。
部品: 床 / ダッシュボード (メーターフード) /
センターコンソール・シフト / ハンドル (コラム) / 前席 2 脚・後席 / リアトレイ / ルームミラー・サンバイザー / ドアの 肘掛け
build(ctx, bm) は 内張り (build.py が 車体の ロフトから 作る) の bm に 部品を 足して (bm, ハンドルの bm) を 返す (ctx: MI, BVH (くり抜いた 後の 車体))。
"""
import math
import numpy as np
import bmesh
from mathutils import Vector, Matrix

DX = 0.36                                   # 運転席の 中心 x (cockpit.ts と 同じ)
WHEEL_C = Vector((DX, 0.29, 0.775))         # ハンドルの 中心 (three: DX, 0.775, -0.29)
WHEEL_TILT = math.radians(24)
WHEEL_R = 0.185
SHIFT = Vector((0.04, 0.07, 0.43))          # シフトの 支点 (three: 0.04, 0.43, -0.07)
FLOOR_Z = 0.16
Y_FRONT, Y_REAR = 0.80, -1.93               # 内張りの 範囲 (フロントガラスの 下端 〜 リアガラスの 下端)
SHELF_Z = 1.0                               # リアトレイの 高さ


def T(x, y, z):
    """three の 座標 → Blender"""
    return Vector((x, -z, y))


class Ctx:
    def __init__(self, MI, bvh, bvh_bm):
        self.MI, self.bvh, self.bm_ = MI, bvh, bvh_bm


def _face(bm, vs, mat, MI):
    f = bm.faces.new(vs); f.material_index = MI[mat]; return f


def rbox(bm, MI, c, size, mat, r=0.02, rot_x=0.0, rot_z=0.0):
    """角を 丸めた 箱 (中心 c、大きさ size、X 軸まわり rot_x・Z 軸まわり rot_z)"""
    tmp = bmesh.new()
    vs = bmesh.ops.create_cube(tmp, size=1.0)['verts']
    bmesh.ops.scale(tmp, vec=size, verts=vs)
    if r > 0:
        bmesh.ops.bevel(tmp, geom=list(tmp.edges), offset=min(r, min(size) * 0.45), segments=2, affect='EDGES', profile=0.5)
    R = Matrix.Rotation(rot_x, 3, 'X') @ Matrix.Rotation(rot_z, 3, 'Z')     # 先に Z (局所の 上まわり)、次に X
    bmesh.ops.rotate(tmp, verts=tmp.verts, cent=(0, 0, 0), matrix=R)
    bmesh.ops.translate(tmp, verts=tmp.verts, vec=c)
    _merge(bm, tmp, mat, MI)


def _merge(bm, tmp, mat, MI):
    vm = {v: bm.verts.new(v.co) for v in tmp.verts}
    for f in tmp.faces:
        _face(bm, [vm[v] for v in f.verts], mat, MI)
    tmp.free()


def prism(bm, MI, prof, x0, x1, mat):
    """(Y, Z) の 多角形を X 方向に x0〜x1 へ 押し出す"""
    tmp = bmesh.new()
    a = [tmp.verts.new((x0, y, z)) for y, z in prof]
    b = [tmp.verts.new((x1, y, z)) for y, z in prof]
    n = len(prof)
    tmp.faces.new(a[::-1]); tmp.faces.new(b)
    for i in range(n):
        j = (i + 1) % n
        tmp.faces.new([a[i], a[j], b[j], b[i]])
    bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
    _merge(bm, tmp, mat, MI)


def torus(bm, MI, c, normal, R, r, mat, n=40, m=10):
    tmp = bmesh.new()
    nrm = Vector(normal).normalized()
    u = nrm.orthogonal().normalized(); v = nrm.cross(u)
    rings = []
    for i in range(n):
        a = 2 * math.pi * i / n
        d = u * math.cos(a) + v * math.sin(a)
        rings.append([tmp.verts.new(Vector(c) + d * (R + r * math.cos(b)) + nrm * (r * math.sin(b)))
                      for b in (2 * math.pi * k / m for k in range(m))])
    for i in range(n):
        for k in range(m):
            tmp.faces.new([rings[i][k], rings[(i + 1) % n][k], rings[(i + 1) % n][(k + 1) % m], rings[i][(k + 1) % m]])
    bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
    _merge(bm, tmp, mat, MI)


def cyl(bm, MI, p0, p1, r, mat, n=16):
    tmp = bmesh.new()
    d = Vector(p1) - Vector(p0); L = d.length
    res = bmesh.ops.create_cone(tmp, cap_ends=True, segments=n, radius1=r, radius2=r, depth=L)
    q = Vector((0, 0, 1)).rotation_difference(d.normalized())
    bmesh.ops.rotate(tmp, verts=tmp.verts, cent=(0, 0, 0), matrix=q.to_matrix())
    bmesh.ops.translate(tmp, verts=tmp.verts, vec=(Vector(p0) + Vector(p1)) / 2)
    _merge(bm, tmp, mat, MI)


def half_width(ctx, y, z, inset=0.03):
    hit = ctx.bvh.ray_cast(Vector((0.0, y, z)), Vector((1.0, 0, 0)), 2.0)
    return (hit[0].x - inset) if hit[0] is not None else 0.7


def build(ctx, bm):
    """bm: 内張り (build.py が 車体の ロフトから 作る) に 内装の 部品を 足して 返す"""
    MI = ctx.MI
    # 床 (カーペット)・トーボード・トンネル (cockpit.ts と 同じ 形)
    rbox(bm, MI, T(0, FLOOR_Z, 0.45), (1.50, 2.25, 0.03), 'carpet', r=0)
    prism(bm, MI, [(0.98, 0.16), (0.70, 0.16), (0.98, 0.50)], -0.72, 0.72, 'carpet')
    prism(bm, MI, [(0.45, 0.16), (-0.55, 0.16), (-0.55, 0.36), (0.45, 0.33)], -0.13, 0.13, 'carpet')
    # ダッシュボード: 助手席側・運転席側 (メーターフード)・右端
    lower = [(0.45, 0.66), (0.47, 0.58), (0.56, 0.57), (0.95, 0.50), (0.95, 0.80)]
    plain = [(0.80, 0.895), (0.62, 0.91), (0.44, 0.905), (0.43, 0.85)] + lower
    prism(bm, MI, plain, -0.72, 0.12, 'dash')
    prism(bm, MI, [(0.80, 0.895), (0.68, 0.932), (0.42, 0.936), (0.405, 0.912), (0.42, 0.898), (0.50, 0.895),
                   (0.565, 0.89), (0.565, 0.74), (0.47, 0.735), (0.455, 0.70)] + lower, 0.12, 0.60, 'dash')
    prism(bm, MI, plain, 0.60, 0.72, 'dash')
    for cx in (DX - 0.09, DX + 0.09):          # メーター 2 つ (黒い 盤)
        tmp = bmesh.new()
        bmesh.ops.create_circle(tmp, cap_ends=True, segments=24, radius=0.062)
        bmesh.ops.rotate(tmp, verts=tmp.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, 'X'))
        bmesh.ops.translate(tmp, verts=tmp.verts, vec=(cx, 0.562, 0.815))
        _merge(bm, tmp, 'gauge', MI)
    # センタースタック・コンソール・シフト
    prism(bm, MI, [(0.47, 0.88), (0.415, 0.875), (0.395, 0.42), (0.50, 0.38), (0.60, 0.50)], -0.135, 0.135, 'dash')
    prism(bm, MI, [(0.50, 0.38), (0.40, 0.43), (-0.15, 0.45), (-0.55, 0.47), (-0.60, 0.30), (0.50, 0.30)], -0.13, 0.13, 'dash')
    cyl(bm, MI, SHIFT, SHIFT + Vector((0, 0.01, 0.15)), 0.007, 'chrome', n=8)
    rbox(bm, MI, SHIFT + Vector((0, 0.01, 0.16)), (0.045, 0.045, 0.04), 'black', r=0.018)
    # ハンドル: 輪・3 本の スポーク・コラム
    nrm = Vector((0, -math.cos(WHEEL_TILT), math.sin(WHEEL_TILT)))       # 運転者側・やや上
    sw = bmesh.new()                 # ハンドルは 別の 部品 (ゲームは 運転手の 手と 一緒に 回る cockpit.ts の ハンドルを 使い、これは 隠す)
    torus(sw, MI, WHEEL_C, nrm, WHEEL_R, 0.016, 'black')
    up = Vector((0, math.sin(WHEEL_TILT), math.cos(WHEEL_TILT)))          # 輪の 面内の 上
    side = Vector((1, 0, 0))
    for d in (side, -side, -up):
        cyl(sw, MI, WHEEL_C + d * 0.05, WHEEL_C + d * (WHEEL_R - 0.01), 0.012, 'black', n=8)
    rbox(sw, MI, WHEEL_C - nrm * 0.02, (0.13, 0.05, 0.11), 'black', r=0.02, rot_x=-WHEEL_TILT)
    cyl(bm, MI, WHEEL_C - nrm * 0.04, WHEEL_C - nrm * 0.30, 0.035, 'dash', n=12)
    # 前席 (cockpit.ts の seat と 同じ 寸法)
    for x in (DX, -DX):
        rbox(bm, MI, T(x, 0.31, -0.02), (0.50, 0.50, 0.10), 'fabric', r=0.04, rot_x=0.08)
        for s in (-1, 1):
            rbox(bm, MI, T(x + s * 0.23, 0.36, -0.02), (0.08, 0.46, 0.10), 'bolster', r=0.035, rot_x=0.08)
        # 背もたれ: three の 回転 0.38 (後ろへ 倒す) = Blender の X 軸まわり -0.38 … 支点 (x, 0.33, 0.25)
        piv = T(x, 0.33, 0.25)
        R = Matrix.Rotation(0.38, 3, 'X')
        def at(lx, ly, lz):          # 背もたれの 局所 (three の 局所 x, y, z) → Blender
            return piv + R @ Vector((lx, -lz, ly))
        rbox(bm, MI, at(0, 0.33, 0.04), (0.46, 0.10, 0.60), 'fabric', r=0.04, rot_x=0.38)
        for s in (-1, 1):
            rbox(bm, MI, at(s * 0.235, 0.31, 0.0), (0.09, 0.17, 0.55), 'bolster', r=0.04, rot_x=0.38, rot_z=-s * 0.18)
        rbox(bm, MI, at(0, 0.80, 0.05), (0.27, 0.10, 0.20), 'bolster', r=0.04, rot_x=0.38)
        rbox(bm, MI, T(x, 0.22, 0.0), (0.42, 0.42, 0.04), 'black', r=0)
    # 後席 (ベンチ)
    hw = half_width(ctx, -1.0, 0.45) - 0.02
    rbox(bm, MI, Vector((0, -0.98, 0.36)), (2 * hw, 0.48, 0.14), 'fabric', r=0.05, rot_x=0.06)
    hb = half_width(ctx, -1.28, 0.75) - 0.02
    rbox(bm, MI, Vector((0, -1.27, 0.66)), (2 * hb, 0.13, 0.58), 'fabric', r=0.05, rot_x=0.42)
    # リアトレイ: 後席の 上端から リアガラスの 下端まで (幅は 内張りに 合わせる)
    ys = np.linspace(-1.30, Y_REAR, 12)
    tmp = bmesh.new()
    L = [tmp.verts.new((-half_width(ctx, y, SHELF_Z, 0.025), y, SHELF_Z)) for y in ys]
    Rr = [tmp.verts.new((half_width(ctx, y, SHELF_Z, 0.025), y, SHELF_Z)) for y in ys]
    for i in range(len(ys) - 1):
        tmp.faces.new([L[i], L[i + 1], Rr[i + 1], Rr[i]])
    _merge(bm, tmp, 'carpet', MI)
    # ドアの 肘掛け・内側の 取っ手
    for s in (-1, 1):
        for y, z, ln in ((-0.18, 0.60, 0.50), (-1.05, 0.62, 0.30)):
            x = half_width(ctx, y, z, 0.06)
            rbox(bm, MI, Vector((s * x, y, z)), (0.07, ln, 0.045), 'bolster', r=0.02)
    # ルームミラー・サンバイザー
    rbox(bm, MI, Vector((0, 0.02, 1.16)), (0.25, 0.03, 0.068), 'black', r=0.015)
    cyl(bm, MI, Vector((0, 0.03, 1.19)), Vector((0, 0.0, 1.235)), 0.008, 'black', n=8)
    for x in (DX, -DX):              # サンバイザー: 天井に 沿わせる (フロントガラスの 上端より 後ろ)
        hit = ctx.bvh.ray_cast(Vector((x, -0.2, 0.9)), Vector((0, 0, 1)), 1.0)
        z = (hit[0].z if hit[0] is not None else 1.33) - 0.025 - 0.016
        rbox(bm, MI, Vector((x, -0.2, z)), (0.38, 0.17, 0.02), 'headliner', r=0.008, rot_x=0.12)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    return bm, sw

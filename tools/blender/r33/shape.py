"""
R33 GT-R の外装の 形 (数値だけ。bpy なしで動く)。座標は Blender: X 右 / Y 前 / Z 上、単位 m、地面 Z=0。
前車軸 Y=+1.25・後車軸 Y=-1.47 (ゲームの AXLE_F -1.25 に合わせる。glTF にすると -Z が前)。

作り方: 前後方向に並べた 断面 (半分) を つないだ ロフト。断面は 7 点 (下中央 → サイドシル → スカートの稜線 →
最大幅の線 → 肩 (ベルトライン) → 屋根の縁 / ボンネットの縁 → 屋根 / ボンネットの中央) を 角の丸み と 面のふくらみ で
なめらかにつなぐ。点の高さ・幅は 前後位置ごとの表 (単調 3 次補間)。前後の端は 断面を 面の中心へ すぼめて 閉じ、
横から見た 端の形 と 上から見た 角の丸み で 押し引きする。

数値は 側面・斜め前・斜め後ろ の 写真 (カメラの位置を 車輪と 公称寸法から 求めたもの) と 公称値
(全長 4675・全幅 1780・全高 1360・軸距 2720・トレッド 1480/1490 mm) から。
"""
import numpy as np

Y_F, Y_R = 1.25, -1.47          # 車軸
WHEEL_Z, TIRE_R, TIRE_W = 0.300, 0.305, 0.245
TRACK_F, TRACK_R = 1.480, 1.490
Y_FRONT, Y_REAR = 2.205, -2.470  # 前後端 (全長 4.675)


def pchip(xs, ys):
    xs = np.asarray(xs, float); ys = np.asarray(ys, float)
    h = np.diff(xs); d = np.diff(ys) / h; n = len(xs); m = np.zeros(n)
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, n - 1):
        if d[i - 1] * d[i] <= 0: m[i] = 0
        else:
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])

    def f(x):
        x = np.clip(np.asarray(x, float), xs[0], xs[-1])
        i = np.clip(np.searchsorted(xs, x) - 1, 0, n - 2)
        t = (x - xs[i]) / h[i]; t2, t3 = t * t, t * t * t
        return ((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i]
                + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1])
    return f


def tab(rows):
    rows = sorted(rows)
    return pchip([r[0] for r in rows], [r[1] for r in rows])


# ------------------------------------------------------------------ 表 (Y → 値)
P = dict(
    # 中央の 屋根・ガラス・ボンネット・トランクの 高さ
    ztop=[(-2.47, 0.80), (-2.40, 0.96), (-2.33, 0.995), (-2.15, 1.005), (-1.92, 1.010), (-1.75, 1.06), (-1.55, 1.15),
          (-1.30, 1.245), (-1.08, 1.320), (-0.85, 1.356), (-0.60, 1.360), (-0.25, 1.352), (0.05, 1.330), (0.18, 1.300),
          (0.40, 1.190), (0.62, 1.040), (0.86, 0.905), (1.10, 0.880), (1.45, 0.850), (1.75, 0.805), (2.00, 0.750),
          (2.12, 0.700), (2.205, 0.640)],
    # 屋根の縁 (サイドガラス上端) の 高さ と 半幅。ガラスのない所 (ボンネット・トランク) は 肩の少し内側・上
    zg=[(-2.47, 0.86), (-2.36, 0.985), (-2.15, 0.995), (-1.90, 1.000), (-1.60, 0.985), (-1.40, 0.965), (-1.28, 0.945),
        (-1.20, 1.020), (-1.05, 1.118), (-0.86, 1.167), (-0.60, 1.215), (-0.30, 1.240), (-0.08, 1.244), (0.11, 1.167),
        (0.21, 1.110), (0.31, 1.030), (0.40, 0.953), (0.47, 0.905), (0.62, 0.893), (0.88, 0.887), (1.10, 0.865),
        (1.45, 0.838), (1.80, 0.795), (2.05, 0.735), (2.205, 0.650)],
    # 屋根の縁の 半幅: 窓のある所は 肩から 傾き (タンブルホーム) で 内へ、ほかは 肩の 少し内側
    wg=None,
    # 肩 (ベルトライン・フェンダーの上の稜線)
    zsh=[(-2.47, 0.84), (-2.36, 0.955), (-2.10, 0.975), (-1.80, 0.975), (-1.45, 0.950), (-1.20, 0.915),
         (-0.80, 0.885), (0.00, 0.878), (0.85, 0.870), (1.20, 0.845), (1.60, 0.800), (1.95, 0.735), (2.205, 0.640)],
    wsh=[(-2.47, 0.70), (-2.35, 0.78), (-2.10, 0.825), (-1.70, 0.840), (-1.40, 0.830), (-1.00, 0.800), (0.00, 0.795),
         (0.80, 0.800), (1.30, 0.815), (1.80, 0.800), (2.05, 0.760), (2.205, 0.640)],
    # 最大幅の線
    zm=[(-2.47, 0.62), (-2.30, 0.640), (-1.50, 0.630), (0.00, 0.620), (1.50, 0.610), (2.205, 0.560)],
    wm=[(-2.47, 0.790), (-2.38, 0.845), (-2.20, 0.878), (-1.90, 0.890), (-1.47, 0.890), (0.00, 0.885), (1.25, 0.890),
        (1.80, 0.880), (2.05, 0.850), (2.205, 0.770)],
    # スカートの稜線 と 下端
    zsk=[(-2.47, 0.33), (-2.10, 0.360), (-1.80, 0.390), (0.00, 0.390), (1.80, 0.370), (2.205, 0.330)],
    wsk=[(-2.47, 0.770), (-2.20, 0.850), (-1.90, 0.872), (0.00, 0.872), (1.80, 0.860), (2.05, 0.835), (2.205, 0.750)],
    zb=[(-2.47, 0.290), (-2.20, 0.270), (-1.90, 0.230), (-1.60, 0.200), (0.00, 0.190), (1.70, 0.170), (2.0, 0.150),
        (2.205, 0.150)],
    wb=[(-2.47, 0.720), (-2.20, 0.800), (-1.90, 0.840), (0.00, 0.845), (1.80, 0.830), (2.10, 0.800), (2.205, 0.720)],
)
# 角の丸み (P1..P5) と 面のふくらみ (区間 0..5)
RADII = [0.02, 0.025, 0.07, 0.05, 0.05]
BULGE = [0.0, 0.004, -0.004, 0.022, 0.030, 0.0]
COUNTS = [5, 3, 7, 8, 10, 12]     # 区間ごとの 分割数 (全断面で同じ = メッシュの線が 稜線に沿う)

# 前後の端: すぼめる範囲・面の中心の高さ・横から見た端の形 (高さ → 前後のずれ)・上から見た角の後退
END = dict(
    front=dict(y0=1.98, zc=0.42, n=3.0, sx_end=0.80, sz_end=0.94,
               side=[(0.10, 0.02), (0.18, 0.025), (0.30, 0.0), (0.45, 0.0), (0.58, -0.03), (0.68, -0.08), (0.80, -0.16)],
               plan=0.13, push0=1.70),
    rear=dict(y0=-2.24, zc=0.62, n=3.0, sx_end=0.86, sz_end=0.95,
              side=[(0.20, -0.05), (0.30, 0.0), (0.45, 0.02), (0.62, 0.0), (0.80, -0.015), (0.95, -0.035), (1.05, -0.06)],
              plan=0.10, push0=-2.05),
)
# push0: 端の 押し引きを 始める 位置。すぼめ (y0) より 手前から 始めて 勾配を 緩める
# (押し引きの 勾配が 断面の 間隔より 急だと 断面が 前後に 折り重なって 角に しわが 出る)


def _q(a, c, b, t):  # quadratic bezier
    t = t[:, None]
    return (1 - t) ** 2 * a + 2 * (1 - t) * t * c + t * t * b


def _resample(pts, n):
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))]
    if d[-1] < 1e-9: return np.repeat(pts[:1], n, axis=0)
    s = np.linspace(0, d[-1], n)
    return np.c_[np.interp(s, d, pts[:, 0]), np.interp(s, d, pts[:, 1])]


def section(pts, radii=RADII, bulge=BULGE, counts=COUNTS, ctrl_last=0.55):
    """7 点の 半断面 → 区間ごとに決まった数の点 (先頭は 下中央、最後は 上中央)。"""
    pts = [np.asarray(p, float) for p in pts]
    K = len(pts)
    A, B = [None] * K, [None] * K
    for i in range(1, K - 1):
        u = pts[i - 1] - pts[i]; v = pts[i + 1] - pts[i]
        lu, lv = np.linalg.norm(u), np.linalg.norm(v)
        r = min(radii[i - 1], 0.45 * lu, 0.45 * lv) if lu > 1e-6 and lv > 1e-6 else 0.0
        A[i] = pts[i] + (u / lu * r if lu > 1e-6 else 0)
        B[i] = pts[i] + (v / lv * r if lv > 1e-6 else 0)
    T = np.linspace(0, 1, 40)
    out = []
    for k in range(K - 1):
        seg = []
        a = pts[k] if k == 0 else B[k]
        b = pts[k + 1] if k + 1 == K - 1 else A[k + 1]
        if k > 0:  # 角 k の 後半
            seg.append(_q(A[k], pts[k], B[k], np.linspace(0.5, 1, 12)))
        if k == K - 2:  # 最後 (屋根 / ボンネットの 冠): 中央で 水平になる
            c = np.array([pts[-1][0] + (a[0] - pts[-1][0]) * ctrl_last, pts[-1][1]])
            seg.append(_q(a, c, b, T))
        else:
            mid = (a + b) / 2; dv = b - a; L = np.linalg.norm(dv)
            nrm = np.array([dv[1], -dv[0]]) / L if L > 1e-9 else np.zeros(2)
            seg.append(_q(a, mid + nrm * bulge[k] * 2, b, T))
        if k + 1 < K - 1:  # 角 k+1 の 前半
            seg.append(_q(A[k + 1], pts[k + 1], B[k + 1], np.linspace(0, 0.5, 12)))
        seg = np.concatenate(seg)
        r = _resample(seg, counts[k] + 1)
        out.append(r if k == 0 else r[1:])
    return np.concatenate(out)


def stations(n=150, keys=()):
    """前後の 断面の位置。端に 密に。keys (窓の端・ドアの線 など) は 必ず 断面にする (近い断面を 置き換える)。"""
    t = np.linspace(0, 1, n)
    s = t - 0.06 * np.sin(2 * np.pi * t)   # 両端で 間隔が狭い
    Ys = Y_REAR + (Y_FRONT - Y_REAR) * s
    for k in keys:
        i = int(np.argmin(np.abs(Ys[1:-1] - k))) + 1
        Ys[i] = k
    return np.sort(Ys)


def build(params=None, n_st=150, counts=COUNTS, keys=()):
    """外板 (閉じたメッシュ): V (N,3), F (M,4) の 4 角形 (端は 3 角形を 4 角形の 重複点で表す)。
    info: rings (n_st, 2M-2, 3)・M (半断面の点数)・Ys・seg (半断面での 各区間の 始まりの番号)"""
    p = {k: v for k, v in P.items() if v is not None}; p.update(params or {})
    f = {k: tab(v) for k, v in p.items() if isinstance(v, list)}
    if 'wg' not in f:
        tumble = p.get('tumble', 0.45); inset = p.get('wg_inset', 0.05)
        f['wg'] = lambda y: f['wsh'](y) - np.maximum(inset, tumble * (f['zg'](y) - f['zsh'](y)))
    Ys = stations(n_st, keys)
    rings = []
    for y in Ys:
        pts = [(0, f['zb'](y)), (f['wb'](y), f['zb'](y)), (f['wsk'](y), f['zsk'](y)), (f['wm'](y), f['zm'](y)),
               (f['wsh'](y), f['zsh'](y)), (f['wg'](y), f['zg'](y)), (0, f['ztop'](y))]
        half = section(pts, counts=counts)
        rings.append(half)
    rings = np.array(rings)            # (n_st, M, 2)
    # 端を 丸める (超楕円): 幅 (X) は 大きく、高さ (Z) は 少し 面の中心へ。最後の断面は 平らな ふたで 閉じる
    for key, sgn in (('front', 1), ('rear', -1)):
        e = END[key]
        yend = Y_FRONT if sgn > 0 else Y_REAR
        for i, y in enumerate(Ys):
            t = (y - e['y0']) / (yend - e['y0'])
            if t <= 0: continue
            t = min(t, 1.0)
            q = (1 - t ** e['n']) ** (1 / e['n'])
            sx = e['sx_end'] + (1 - e['sx_end']) * q
            sz = e['sz_end'] + (1 - e['sz_end']) * q
            rings[i][:, 0] *= sx
            rings[i][:, 1] = e['zc'] + (rings[i][:, 1] - e['zc']) * sz
    M = rings.shape[1]
    # 3D: 右半分 (X>=0) と 左半分 (鏡) で 1 周
    ring_full = []
    for i, y in enumerate(Ys):
        h = rings[i]
        right = np.c_[h[:, 0], np.full(M, y), h[:, 1]]
        left = np.c_[-h[::-1, 0], np.full(M, y), h[::-1, 1]][1:-1]   # 中央の 2 点は 共有
        ring_full.append(np.concatenate([right, left]))
    R = np.array(ring_full)            # (n_st, 2M-2, 3)
    # ふた: 最後の輪を 面の中心へ 縮めた 輪を 重ねる (平らな 端の面)
    KC = 6
    caps = {}
    for key, idx in (('front', -1), ('rear', 0)):
        e = END[key]; last = R[idx]; c = np.array([0.0, last[0, 1], e['zc']])
        caps[key] = [c + (last - c) * (1 - k / KC) for k in range(1, KC)] + [None]
    n, m = R.shape[:2]
    # 頂点: 輪 (後ろの ふた 逆順 → ロフト → 前の ふた)
    rear_caps = [r for r in caps['rear'][:-1]][::-1]
    front_caps = [r for r in caps['front'][:-1]]
    allR = np.array(rear_caps + list(R) + front_caps)
    # 端の 押し引き (横から見た形・上から見た角)
    for key, sgn in (('front', 1), ('rear', -1)):
        e = END[key]
        yend = Y_FRONT if sgn > 0 else Y_REAR
        side = tab(e['side'])
        y0 = e.get('push0', e['y0'])
        w = np.clip((allR[..., 1] - y0) / (yend - y0), 0, 1)
        w = w * w * (3 - 2 * w)
        x = allR[..., 0]
        allR[..., 1] += w * sgn * (side(allR[..., 2]) - e['plan'] * (x / 0.85) ** 2)
    nR = allR.shape[0]
    V = allR.reshape(-1, 3)
    F = []
    for i in range(nR - 1):
        for j in range(m):
            a, b = i * m + j, i * m + (j + 1) % m
            F.append((a, b, b + m, a + m))
    cr = np.array([0.0, Y_REAR, END['rear']['zc']]); cf = np.array([0.0, Y_FRONT, END['front']['zc']])
    for c, key, sgn in ((cr, 'rear', -1), (cf, 'front', 1)):
        e = END[key]; side = tab(e['side']); c = c.copy(); c[1] += sgn * side(c[2])
        V = np.vstack([V, c])
    c0, c1 = len(V) - 2, len(V) - 1
    for j in range(m):
        F.append((c0, (j + 1) % m, j, j))
        F.append((c1, (nR - 1) * m + j, (nR - 1) * m + (j + 1) % m, (nR - 1) * m + j))
    n_rc = len(rear_caps)
    seg = np.r_[0, np.cumsum(counts)]
    return V, np.array(F), dict(rings=R, M=M, Ys=Ys, seg=seg, n=n, m=m, off=n_rc * m)


def wheels(seg=48):
    """4 輪の タイヤ (円柱) — 輪郭の比較用。"""
    Vs, Fs = [], []
    for yc, tr in ((Y_F, TRACK_F), (Y_R, TRACK_R)):
        for sx in (1, -1):
            xc = sx * tr / 2
            a = np.linspace(0, 2 * np.pi, seg, endpoint=False)
            base = len(sum((list(v) for v in Vs), []))
            for xo in (xc - TIRE_W / 2, xc + TIRE_W / 2):
                Vs.append(np.c_[np.full(seg, xo), yc + TIRE_R * np.cos(a), WHEEL_Z + TIRE_R * np.sin(a)])
            for j in range(seg):
                Fs.append((base + j, base + (j + 1) % seg, base + seg + (j + 1) % seg, base + seg + j))
            Fs.append(tuple(base + j for j in range(seg)))
            Fs.append(tuple(base + seg + j for j in range(seg)))
    return np.concatenate(Vs), Fs


# ------------------------------------------------------------------ 付属の部品 (輪郭に効くもの)
def _box_loft(sections):
    """断面 (同じ点数の 閉じた多角形 3D) を つなぐ。両端は ふた。"""
    S = np.array(sections); n, m = S.shape[:2]
    V = S.reshape(-1, 3); F = []
    for i in range(n - 1):
        for j in range(m):
            a, b = i * m + j, i * m + (j + 1) % m
            F.append((a, b, b + m, a + m))
    F.append(tuple(range(m))[::-1]); F.append(tuple((n - 1) * m + j for j in range(m)))
    return V, F


WING = dict(span=0.71, y_le=-2.08, y_te=-2.43, z_le=1.045, z_te=1.125, t=0.034, tip=0.10, tip_up=0.045,
            fin=[(-1.80, 0.990), (-1.95, 1.012), (-2.08, 1.030)], fin_x=0.585, fin_t=0.055, fin_z0=0.975)


def _airfoil(le, te, t, n=12, camber=0.012):
    """前縁 le から 後縁 te の 翼断面 (上面 → 下面 の 閉じた 多角形、YZ 平面)。厚さの 分布は NACA 4 桁"""
    s = (1 - np.cos(np.linspace(0, np.pi, n))) / 2
    th = 5 * t * (0.2969 * np.sqrt(s) - 0.126 * s - 0.3516 * s ** 2 + 0.2843 * s ** 3 - 0.1036 * s ** 4)
    cb = camber * 4 * s * (1 - s)
    c = te - le; L = np.linalg.norm(c); u = c / L; nrm = np.array([-u[1], u[0]])
    if nrm[1] < 0: nrm = -nrm
    up = [le + u * L * si + nrm * (cbi + ti) for si, ti, cbi in zip(s, th, cb)]
    lo = [le + u * L * si + nrm * (cbi - ti) for si, ti, cbi in zip(s, th, cb)]
    return up[:-1] + lo[::-1][:-1]             # 後縁は 上下の 間 (閉じる)


MIRROR = dict(x0=0.80, x1=0.985, y0=0.26, y1=0.44, z0=0.905, z1=1.03)


def wing_lower(w, y):
    """翼の 下面の 高さ (翼弦の 範囲の Y で)"""
    t = (y - w['y_le']) / (w['y_te'] - w['y_le'])
    return w['z_le'] + (w['z_te'] - w['z_le']) * t - 0.004


def wing():
    """翼 (先端 tip の 幅で 上へ 反る) と 支柱 2 本 (トランクの 上から 後ろへ 立ち上がり 翼の 下面に 付く)"""
    w = WING; secs = []
    for x in np.linspace(-w['span'], w['span'], 31):
        k = max(0.0, (abs(x) - (w['span'] - w['tip'])) / w['tip'])
        dz = w['tip_up'] * k * k
        le = np.array([w['y_le'] - 0.01 * k, w['z_le'] + dz]); te = np.array([w['y_te'], w['z_te'] + dz])
        secs.append([np.array([x, p[0], p[1]]) for p in _airfoil(le, te, w['t'])])
    parts = [('wing', *_box_loft(secs))]
    # 支柱: 横から 見た 上の線 (翼の 前は fin、翼の 下は 下面) と 一定の 下の線 (車体に 埋まる)。断面は 角の丸い 板
    ys = np.linspace(w['fin'][0][0], w['y_te'] + 0.01, 18)
    top_f = tab(w['fin'] + [(w['y_le'] + 0.005, wing_lower(w, w['y_le'] + 0.005))])
    for sx in (1, -1):
        secs = []
        for y in ys:
            zt = float(top_f(y)) if y > w['y_le'] else wing_lower(w, y) + 0.01
            h = (w['fin_t'] / 2) * (0.75 + 0.25 * min(1, (zt - w['fin_z0']) / 0.12))
            a = np.linspace(0, 2 * np.pi, 10, endpoint=False)
            zc, hz = (zt + w['fin_z0']) / 2, (zt - w['fin_z0']) / 2
            secs.append([np.array([sx * w['fin_x'] + h * np.cos(q), y, zc + hz * np.clip(np.sin(q) * 1.6, -1, 1)]) for q in a])
        parts.append(('wing_fin', *_box_loft(secs)))
    return parts


def mirrors():
    m = MIRROR; parts = []
    for sx in (1, -1):
        secs = []
        for x in np.linspace(m['x0'], m['x1'], 5):
            t = (x - m['x0']) / (m['x1'] - m['x0'])
            k = 0.55 + 0.45 * np.sin(np.pi * min(1, t * 0.8 + 0.2))   # 根元と 先端を 細く
            yc, zc = (m['y0'] + m['y1']) / 2, (m['z0'] + m['z1']) / 2
            hy, hz = (m['y1'] - m['y0']) / 2 * k, (m['z1'] - m['z0']) / 2 * k
            a = np.linspace(0, 2 * np.pi, 12, endpoint=False)
            secs.append(np.c_[np.full(12, sx * x), yc + hy * np.cos(a), zc + hz * np.sin(a)])
        parts.append(('mirror', *_box_loft(secs)))
    return parts

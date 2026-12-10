"""
写真の 車の輪郭 (マスク) と モデルの 輪郭 を 重ねて比べる。カメラ (位置・向き・焦点距離) は 輪郭が 一番合うように 求める。
使い方: python fit.py <作業フォルダ> [fitcam]
  作業フォルダに side.jpg / front34.jpg / rear34.jpg と *_mask.npy (切り抜き) を置く。写真は リポジトリに入れない。
  fitcam を付けると カメラを 求め直して cams.json に保存。出力: overlay_*.png (赤 = 写真だけ・青 = モデルだけ)、数値。
"""
import sys, json, os
import numpy as np
import cv2
from scipy.optimize import minimize
sys.path.insert(0, os.path.dirname(__file__))
import shape

WD = sys.argv[1] if len(sys.argv) > 1 else '.'
VIEWS = ['side', 'front34', 'rear34']
INIT = {   # 位置 (X,Y,Z)・注視点・焦点距離 (px)
    'side': [-4.86, -0.13, 0.74, 0.0, -0.13, 0.74, 430],
    'front34': [3.0, 5.2, 1.05, 0.0, 0.3, 0.6, 520],
    'rear34': [-3.4, -5.4, 1.05, 0.0, -0.5, 0.6, 520],
}


def cam_basis(c):
    pos = np.array(c[0:3]); tgt = np.array(c[3:6]); f = c[6]; roll = c[7] if len(c) > 7 else 0.0
    d = tgt - pos; d /= np.linalg.norm(d)
    r = np.cross(d, [0, 0, 1.0]); r /= np.linalg.norm(r)
    u = np.cross(r, d)
    cr, sr = np.cos(roll), np.sin(roll)
    r, u = r * cr + u * sr, -r * sr + u * cr
    return pos, d, r, u, f


def project(V, c, W, H):
    pos, d, r, u, f = cam_basis(c)
    q = V - pos
    z = q @ d
    x = W / 2 + f * (q @ r) / z
    y = H / 2 - f * (q @ u) / z
    return np.c_[x, y], z


def raster(V, F, c, W, H, ss=2):
    xy, z = project(V, c, W, H)
    img = np.zeros((H * ss, W * ss), np.uint8)
    pts = np.round(xy * ss * 16).astype(np.int32)
    for f in F:
        poly = pts[list(dict.fromkeys(f))]
        if len(poly) >= 3: cv2.fillPoly(img, [poly], 1, lineType=cv2.LINE_8, shift=4)
    return cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA) > 0


def model(params=None):
    V, F, _ = shape.build(params, n_st=90)
    Vw, Fw = shape.wheels(24)
    extra = shape.wing() + shape.mirrors()
    return V, list(map(tuple, F)), Vw, Fw, extra


def sil(mdl, c, W, H):
    V, F, Vw, Fw, extra = mdl
    m = raster(V, F, c, W, H) | raster(Vw, Fw, c, W, H)
    for _, Ve, Fe in extra: m |= raster(Ve, Fe, c, W, H)
    return m


def iou(a, b):
    return (a & b).sum() / max(1, (a | b).sum())


def contour_err(a, b):
    """輪郭の ずれ (px): 写真の輪郭の各点から モデルの輪郭までの距離 の 平均と 90%点"""
    ea = cv2.Canny(a.astype(np.uint8) * 255, 50, 150) > 0
    eb = cv2.Canny(b.astype(np.uint8) * 255, 50, 150) > 0
    dt = cv2.distanceTransform((~eb).astype(np.uint8), cv2.DIST_L2, 3)
    d = dt[ea]
    return float(d.mean()), float(np.percentile(d, 90))


def fit_cam(view, mdl, mask, c0):
    H, W = mask.shape

    def loss(x):
        return 1 - iou(sil(mdl, x, W, H), mask)
    x = np.r_[c0, 0.0] if len(c0) == 7 else np.array(c0)
    step = np.array([0.3, 0.3, 0.15, 0.15, 0.15, 0.1, 40, 0.02])
    for it in range(3):
        sim = np.array([x] + [x + np.eye(8)[i] * step[i] for i in range(8)])
        res = minimize(loss, x, method='Nelder-Mead', options=dict(initial_simplex=sim, maxiter=500, xatol=1e-3, fatol=1e-5))
        x = res.x; step = step * 0.4
    return list(map(float, x)), 1 - res.fun


def overlay(view, m, s, path):
    img = cv2.imread(os.path.join(WD, view + '.jpg'))
    o = (img * 0.55).astype(np.uint8)
    o[m & ~s] = (0.4 * o[m & ~s] + [0, 0, 150]).astype(np.uint8)   # 写真だけ: 赤
    o[s & ~m] = (0.4 * o[s & ~m] + [150, 60, 0]).astype(np.uint8)   # モデルだけ: 青
    es = cv2.Canny(s.astype(np.uint8) * 255, 50, 150) > 0
    o[es] = (255, 255, 0)
    cv2.imwrite(path, cv2.resize(o, None, fx=2, fy=2, interpolation=cv2.INTER_NEAREST))


def main():
    fitcam = 'fitcam' in sys.argv
    cams_path = os.path.join(WD, 'cams.json')
    cams = json.load(open(cams_path)) if os.path.exists(cams_path) else {}
    mdl = model()
    rep = {}
    for v in VIEWS:
        mask = np.load(os.path.join(WD, v + '_mask.npy'))
        H, W = mask.shape
        c = cams.get(v, INIT[v])
        if fitcam:
            best = None
            starts = [c] if v in cams else [INIT[v], [-INIT[v][0]] + INIT[v][1:]]
            for s0 in starts:
                cc, sc = fit_cam(v, mdl, mask, s0)
                if best is None or sc > best[1]: best = (cc, sc)
            c = best[0]; cams[v] = c
        s = sil(mdl, c, W, H)
        e = contour_err(mask, s)
        rep[v] = dict(iou=round(iou(s, mask), 4), mean_px=round(e[0], 2), p90_px=round(e[1], 2))
        overlay(v, mask, s, os.path.join(WD, 'overlay_' + v + '.png'))
    if fitcam: json.dump(cams, open(cams_path, 'w'), indent=1)
    print(json.dumps(rep))
    print(json.dumps({k: [round(x, 3) for x in v] for k, v in cams.items()}))


if __name__ == '__main__':
    main()

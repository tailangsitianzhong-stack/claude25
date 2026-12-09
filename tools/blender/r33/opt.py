"""
形の 数値 (少数の ずらし量) と 3 枚の写真のカメラを 交互に合わせる。使い方: python opt.py <作業フォルダ> [回数]
結果は 作業フォルダの shape_fit.json (ずらし量) と cams.json。shape.py の表は そのまま、ずらしを 上から足す。
"""
import sys, os, json
import numpy as np, cv2
from scipy.optimize import minimize
sys.path.insert(0, os.path.dirname(__file__))
import shape, fit

IGN = {'side': [[(166, 248), (390, 248), (390, 266), (166, 266)]],
       'front34': [[(398, 262), (520, 232), (540, 232), (540, 320), (398, 320)]], 'rear34': []}
NAMES = ['tumble', 'dy_ap', 'dzg', 'dy_ws', 'dz_nose', 'plan_f', 'plan_r', 'dwsh_r', 'dz_deck', 'wing_span',
         'wing_yte', 'dz_bot', 'dwm', 'dy_rw', 'n_f', 'n_r']
STEP = np.array([0.08, 0.03, 0.03, 0.05, 0.03, 0.04, 0.04, 0.02, 0.03, 0.04, 0.04, 0.02, 0.015, 0.05, 0.0, 0.0])
LIM = np.array([0.20, 0.08, 0.06, 0.15, 0.02, 0.12, 0.12, 0.05, 0.06, 0.10, 0.10, 0.05, 0.02, 0.15, 4.0, 4.0])


def ramp(y, a, b):  # a..b で 0→1
    return np.clip((y - a) / (b - a), 0, 1)


def apply(x):
    """ずらし量 → shape.P / END / WING の 上書き"""
    d = dict(zip(NAMES, x)); d.update({k: 0.0 for k in NAMES[len(x):]})
    P = {k: [list(r) for r in v] for k, v in shape.P.items() if v is not None}
    P['tumble'] = 0.45 + d['tumble']
    def edit(key, fn):
        P[key] = [[y, v + fn(y)] for y, v in P[key]]
    cab = lambda y: ramp(y, -2.2, -1.6) * (1 - ramp(y, 0.6, 1.0))
    edit('zg', lambda y: d['dzg'] * ramp(y, -1.8, -1.2) * (1 - ramp(y, 0.1, 0.6)) + d['dz_nose'] * ramp(y, 1.5, 2.2)
         + d['dz_deck'] * (1 - ramp(y, -1.9, -1.5)))
    edit('ztop', lambda y: d['dz_nose'] * ramp(y, 1.5, 2.2) + d['dz_deck'] * (1 - ramp(y, -1.95, -1.6)))
    edit('zsh', lambda y: d['dz_nose'] * ramp(y, 1.5, 2.2) * 0.6)
    edit('wsh', lambda y: d['dwsh_r'] * (1 - ramp(y, -1.5, -1.0)))
    edit('zb', lambda y: d['dz_bot'])
    edit('wm', lambda y: d['dwm']); edit('wsk', lambda y: d['dwm']); edit('wb', lambda y: d['dwm'])
    # 前窓・後ろ窓の 前後位置: 表の Y を ずらす (ztop と zg の 窓の範囲)
    P['ztop'] = [[y + d['dy_ws'] * ramp(y, -0.2, 0.3) * (1 - ramp(y, 0.95, 1.2)) + d['dy_rw'] * ramp(y, -1.9, -1.6)
                  * (1 - ramp(y, -1.1, -0.8)), v] for y, v in P['ztop']]
    P['zg'] = [[y + d['dy_ap'] * ramp(y, -0.2, 0.0) * (1 - ramp(y, 0.5, 0.7)), v] for y, v in P['zg']]
    end = {k: dict(v) for k, v in shape.END.items()}
    end['front']['plan'] = shape.END['front']['plan'] + d['plan_f']
    end['rear']['plan'] = shape.END['rear']['plan'] + d['plan_r']
    end['front']['n'] = shape.END['front']['n'] + d.get('n_f', 0); end['rear']['n'] = shape.END['rear']['n'] + d.get('n_r', 0)
    wing = dict(shape.WING); wing['span'] += d['wing_span']; wing['y_te'] += d['wing_yte']
    return P, end, wing


def model_x(x):
    P, end, wing = apply(x)
    shape.END.clear(); shape.END.update(end); w0 = dict(shape.WING); shape.WING.update(wing)
    V, F, _ = shape.build(P, n_st=80)
    Vw, Fw = shape.wheels(20)
    extra = shape.wing() + shape.mirrors()
    shape.WING.update(w0)
    return V, list(map(tuple, F)), Vw, Fw, extra


def main():
    WD = sys.argv[1]; ROUNDS = int(sys.argv[2]) if len(sys.argv) > 2 else 3
    END0 = {k: dict(v) for k, v in shape.END.items()}
    cams = json.load(open(os.path.join(WD, 'cams.json')))
    masks, ign = {}, {}
    for v in fit.VIEWS:
        m = np.load(os.path.join(WD, v + '_mask.npy')); masks[v] = m
        g = np.zeros(m.shape, np.uint8)
        for poly in IGN[v]: cv2.fillPoly(g, [np.array(poly, np.int32)], 1)
        ign[v] = g > 0
    def score(x, views=fit.VIEWS):
        shape.END.clear(); shape.END.update({k: dict(v) for k, v in END0.items()})
        mdl = model_x(x); tot = 0
        for v in views:
            H, W = masks[v].shape
            s = fit.sil(mdl, cams[v], W, H)
            k = ~ign[v]
            tot += 1 - ((s & masks[v] & k).sum() / max(1, ((s | masks[v]) & k).sum()))
        return tot / len(views) + 0.02 * np.sum((np.maximum(np.abs(x) - LIM, 0) / LIM) ** 2)
    fp = os.path.join(WD, 'shape_fit.json')
    x = np.zeros(len(NAMES))
    if os.path.exists(fp):
        old = json.load(open(fp)); x[:len(old['x'])] = old['x']
    print('start', round(score(x), 4))
    for r in range(ROUNDS):
        sim = np.array([x] + [x + np.eye(len(x))[i] * STEP[i] for i in range(len(x))])
        res = minimize(score, x, method='Nelder-Mead', options=dict(initial_simplex=sim, maxiter=600, fatol=1e-5))
        x = res.x
        print('shape', r, round(res.fun, 4), dict(zip(NAMES, np.round(x, 3))))
        shape.END.clear(); shape.END.update({k: dict(v) for k, v in END0.items()})
        mdl = model_x(x)
        for v in fit.VIEWS:
            cams[v], sc = fit.fit_cam(v, mdl, masks[v], cams[v])
        print('cams', r, round(score(x), 4))
        json.dump(dict(x=list(map(float, x)), names=NAMES), open(fp, 'w'), indent=1)
        json.dump(cams, open(os.path.join(WD, 'cams.json'), 'w'), indent=1)


if __name__ == '__main__':
    main()

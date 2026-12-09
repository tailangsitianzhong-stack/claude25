"""写真から 車の切り抜き (GrabCut)。使い方: cd <作業フォルダ> && python masks.py  (side.jpg / front34.jpg / rear34.jpg → *_mask.npy)
前景・背景の 手がかり (多角形) は この 3 枚の写真 用。"""
import cv2, numpy as np
from PIL import Image
def gc(fn, rect, fg=[], bg=[]):
    img=cv2.imread(fn); m=np.zeros(img.shape[:2],np.uint8)
    bgd=np.zeros((1,65),np.float64); fgd=np.zeros((1,65),np.float64)
    cv2.grabCut(img,m,rect,bgd,fgd,6,cv2.GC_INIT_WITH_RECT)
    for poly in fg: cv2.fillPoly(m,[np.array(poly,np.int32)],cv2.GC_FGD)
    for poly in bg: cv2.fillPoly(m,[np.array(poly,np.int32)],cv2.GC_BGD)
    if fg or bg: cv2.grabCut(img,m,None,bgd,fgd,6,cv2.GC_INIT_WITH_MASK)
    r=((m==1)|(m==3)).astype(np.uint8)
    n,lab,st,_=cv2.connectedComponentsWithStats(r); k=1+np.argmax(st[1:,4]); r=(lab==k).astype(np.uint8)
    return r
out={}
# side: ground below y=263 is background; sky/trees above roof
out['side']=gc('side.jpg',(34,125,482,142),fg=[[(60,170),(500,190),(500,230),(60,225)],[(150,140),(300,138),(300,165),(150,165)]],bg=[[(0,266),(549,266),(549,364),(0,364)],[(0,0),(549,0),(549,126),(0,126)],[(515,0),(549,0),(549,364),(515,364)],[(166,251),(390,251),(390,266),(166,266)]])
out['front34']=gc('front34.jpg',(2,85,540,240),fg=[[(40,200),(480,200),(480,290),(40,290)],[(230,110),(430,105),(430,180),(230,180)]],bg=[[(0,85),(160,85),(140,145),(60,160),(0,180)],[(0,0),(549,0),(549,85),(0,85)],[(0,330),(549,330),(549,365),(0,365)]])
out['rear34']=gc('rear34.jpg',(5,88,535,250),fg=[[(60,160),(480,170),(480,250),(60,250)],[(200,110),(330,110),(330,150),(200,150)]],bg=[[(0,0),(549,0),(549,85),(0,85)],[(300,318),(545,282),(545,365),(300,365)],[(0,330),(150,330),(150,365),(0,365)]])
for k,r in out.items():
    np.save(k+'_mask.npy',r.astype(bool))
    im=cv2.imread(k+'.jpg'); ov=im.copy(); ov[r==0]=(ov[r==0]*0.25).astype(np.uint8)
    cnts,_=cv2.findContours(r,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE); cv2.drawContours(ov,cnts,-1,(0,0,255),1)
    cv2.imwrite(k+'_gc.png',cv2.resize(ov,None,fx=2,fy=2))

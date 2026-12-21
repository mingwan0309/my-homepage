# 민관손글씨 ttf → 획 데이터 JSON (질의응답 손글씨 영상용)
# 결과(손글씨폰트/minkwan_hand_strokes.json)는 선생님 글씨라 공개 저장소에 올리지 않음.
# Apps Script가 드라이브에서 파일 이름으로 찾아 영상에 쓰인 글자만 꺼내 씀.
import json,re,sys,os
import numpy as np
from concurrent.futures import ProcessPoolExecutor
from PIL import Image,ImageDraw,ImageFont
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
HERE=os.path.dirname(os.path.abspath(__file__)); TTF=os.path.join(HERE,'민관손글씨_시험판.ttf')
src=open(os.path.join(HERE,'..','영상','손글씨풀이','r.py'),encoding='utf-8').read()
import functools; exec(src[src.index('def thin(m)'):src.index('@functools.lru_cache')])   # thin, order 재사용
PX=170; AS=900
def rdp(p,e):
    if len(p)<3: return p
    a,b=np.array(p[0],float),np.array(p[-1],float); q=np.array(p,float); d=b-a; n=np.hypot(*d)
    h=np.abs(d[0]*(q[:,1]-a[1])-d[1]*(q[:,0]-a[0]))/n if n>0 else np.hypot(*(q-a).T)
    i=int(h.argmax())
    return rdp(p[:i+1],e)[:-1]+rdp(p[i:],e) if h[i]>e else [p[0],p[-1]]
def one(cp):
    ch=chr(cp); f=ImageFont.truetype(TTF,PX); pad=20; k=1000/PX
    im=Image.new('L',(int(f.getlength(ch))+pad*2+20,int(PX*1.5)))
    ImageDraw.Draw(im).text((pad,int(PX*.2)+AS/k),ch,font=f,fill=255,anchor='ls')
    m=np.asarray(im)>127
    if not m.any(): return ch,[]
    by=int(PX*.2)+AS/k
    return ch,[[int(round(v)) for y,x in rdp(q,1.1) for v in ((x-pad)*k,(by-y)*k)] for q in order(thin(m),'가'<=ch<='힣')]
if __name__=='__main__':
    font=TTFont(TTF); cm=font.getBestCmap(); gs=font.getGlyphSet(); out={}
    with ProcessPoolExecutor(8) as ex: st=dict(ex.map(one,sorted(cm),chunksize=12))
    for cp in sorted(cm):
        ch=chr(cp); pen=SVGPathPen(gs,ntos=lambda v:str(int(round(v)))); gs[cm[cp]].draw(pen)
        out[ch]={'a':int(round(gs[cm[cp]].width)),'p':pen.getCommands(),'s':st[ch]}
    o=os.path.join(HERE,'minkwan_hand_strokes.json'); json.dump({'v':1,'upm':1000,'g':out},open(o,'w',encoding='utf-8'),ensure_ascii=False,separators=(',',':'))
    L=[len(json.dumps(v)) for v in out.values()]; print(len(out),'자',os.path.getsize(o)//1024,'KB 글자당',int(np.mean(L)),'최대',max(L))

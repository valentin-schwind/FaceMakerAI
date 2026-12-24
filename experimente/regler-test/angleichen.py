"""Rückt den Mund des KI-Gesichts auf die Landmarken des FaceMaker-Renderings.

Das Bildmodell zieht extreme Münder zum üblichen Mund zurück. Hier werden die Lippenpunkte beider Bilder verglichen
und das KI-Bild weich verzerrt, bis sie übereinstimmen. Nase, Kinn, Wangen und Augen halten es fest.
"""
import cv2,numpy as np
import mediapipe as mp
from mediapipe.tasks.python import vision,BaseOptions
from PIL import Image
from scipy.interpolate import RBFInterpolator

AUSSEN=[61,146,91,181,84,17,314,405,321,375,291,185,40,39,37,0,267,269,270,409]
INNEN_O=[191,80,81,82,13,312,311,310,415];INNEN_U=[95,88,178,87,14,317,402,318,324]   # Paare: oben, unten
LIPPEN=AUSSEN+[78,308]+INNEN_O+INNEN_U
OVAL=[10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109]
FEST=OVAL+[1,2,98,327,129,358,33,133,362,263,159,145,386,374,50,280,199]

class Finder:
    def __init__(self,modell='fl.task'):
        self.d=vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(base_options=BaseOptions(model_asset_path=modell)))
    def __call__(self,bild):
        a=np.ascontiguousarray(np.array(bild.convert('RGB')));r=self.d.detect(mp.Image(image_format=mp.ImageFormat.SRGB,data=a))
        return np.array([[p.x*bild.width,p.y*bild.height] for p in r.face_landmarks[0]]) if r.face_landmarks else None

def verzerre(bilder,von,nach,fest,raster=8):
    """Bewegt die Punkte `von` nach `nach`, `fest` und der Bildrand bleiben. Würde sich das Bild falten, geht es nur einen Teil des Wegs."""
    w,h=bilder[0].size;rand=np.array([[x,y] for x in np.linspace(0,w,5) for y in np.linspace(0,h,5) if x in(0,w) or y in(0,h)])
    gx,gy=np.meshgrid(np.arange(0,w+raster,raster),np.arange(0,h+raster,raster));punkte=np.c_[gx.ravel(),gy.ravel()]
    for anteil in(1,.8,.6,.4,.2):
        z=von+anteil*(nach-von);ziel=np.vstack([z,fest,rand]);weg=np.vstack([von-z,np.zeros((len(fest)+len(rand),2))])
        f=RBFInterpolator(ziel,weg,kernel='thin_plate_spline',smoothing=1.0)(punkte).reshape(*gx.shape,2)
        dy,dx=np.gradient(f,raster,axis=(0,1));det=(1+dx[...,0])*(1+dy[...,1])-dx[...,1]*dy[...,0]
        if det.min()>.15:break
    else:return list(bilder)
    X,Y=np.meshgrid(np.arange(w,dtype=np.float32),np.arange(h,dtype=np.float32));f=cv2.remap(f.astype(np.float32),X/raster,Y/raster,cv2.INTER_LINEAR)
    return [Image.fromarray(cv2.remap(np.array(b),X+f[...,0],Y+f[...,1],cv2.INTER_CUBIC,borderMode=cv2.BORDER_REFLECT)) for b in bilder]

def mund(ki,Lk,Lr,spalt=.4):
    """Setzt die Lippen des KI-Bilds auf die des Renderings. Ein geöffneter Mund wird enger, aber nicht umgestülpt."""
    Z=Lr.copy();o,u=Lk[INNEN_O],Lk[INNEN_U];mitte=(Lr[INNEN_O]+Lr[INNEN_U])/2;d=(u-o)*spalt/2;Z[INNEN_O]=mitte-d;Z[INNEN_U]=mitte+d
    return verzerre([ki],Lk[LIPPEN],Z[LIPPEN],Lk[FEST])[0]

UEBLICH=(.36,.46)   # Mundbreite im Verhältnis zur Gesichtsbreite, die das Bildmodell noch sauber zeichnet
def ueblicher_mund(bild,tiefe,L):
    """Bringt extrem schmale oder breite Münder vor dem Bildmodell auf eine übliche Breite."""
    b=breite(L);z=min(max(b,UEBLICH[0]),UEBLICH[1])
    if abs(z-b)<.005:return bild,tiefe
    m=L[[61,291]].mean(0);n=L[LIPPEN].copy();n[:,0]=m[0]+(n[:,0]-m[0])*z/b
    return tuple(verzerre([bild,tiefe],L[LIPPEN],n,L[FEST]))
def breite(L):return np.linalg.norm(L[61]-L[291])/np.linalg.norm(L[234]-L[454])

def haare(ki,render,maske):
    """Neben dunkler Haut hellt das Bildmodell Haare stark auf. Sie werden höchstens so hell wie im Rendering und bekommen dann auch dessen Farbton."""
    lab=lambda b:cv2.cvtColor(np.array(b.convert('RGB')).astype(np.float32)/255,cv2.COLOR_RGB2LAB)
    R,K=lab(render),lab(ki);a=np.array(maske.convert('L')).astype(np.float32)/255;m=a>.9
    if m.sum()<200:return ki
    r,k=R[m].mean(0),K[m].mean(0)
    if k[0]<=r[0]:return ki
    N=K.copy();N[...,0]*=max(r[0],1)/k[0];N[...,1:]+=(r-k)[1:]
    a=cv2.GaussianBlur(a,(0,0),1.5)[...,None]
    return Image.fromarray((np.clip(cv2.cvtColor(K+(N-K)*a,cv2.COLOR_LAB2RGB),0,1)*255).round().astype(np.uint8))

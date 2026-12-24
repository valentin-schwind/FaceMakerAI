# Wirkung aller Formregler: Landmarken-Verschiebung (0 -> 1) im Rendering gegen die im KI-Bild, dazu Identitaet (SFace).
# uebertragung = Projektion der KI-Verschiebung auf die FaceMaker-Verschiebung, richtung = Kosinus zwischen beiden.
# Aufruf (fl.task und sface.onnx im Arbeitsordner): python messen_alle.py <Renderordner> <KI-Ordner> <Ausgabe.json>
import sys,json,os,glob,numpy as np,cv2
from landmarken import lms
A,B,O=sys.argv[1:4]
net=cv2.FaceRecognizerSF.create('sface.onnx','')
def pts(p):
    L,im=lms(p);return None if L is None else L/im.shape[1]*100   # Prozent der Bildbreite
def emb(p,L):
    im=cv2.imread(p);q=L*im.shape[1]/100
    f=net.feature(net.alignCrop(im,np.concatenate([[0,0,1,1],q[468],q[473],q[1],q[61],q[291],[1]]).astype(np.float32)[None])).ravel();return f/np.linalg.norm(f)
N=sorted(os.path.basename(x)[:-4] for x in glob.glob(B+'/P*.png'))
La={n:pts(f'{A}/{n}.png') for n in N};Lb={n:pts(f'{B}/{n}.png') for n in N};E={n:emb(f'{B}/{n}.png',Lb[n]) for n in N if Lb[n] is not None}
print('kein Gesicht erkannt:',[n for n in N if La[n] is None or Lb[n] is None])
G=sorted({n.split('_')[0] for n in N});R={}
for s in sorted({n.split('_')[1] for n in N}-{'base'}):
    for g in G:
        a,b=f'{g}_{s}_0' if f'{g}_{s}_0' in N else f'{g}_base',f'{g}_{s}_1'
        if any(x not in N or La[x] is None or Lb[x] is None for x in(a,b)):continue
        x,y=(La[b]-La[a]).ravel(),(Lb[b]-Lb[a]).ravel();nx,ny=np.linalg.norm(x),np.linalg.norm(y)
        R.setdefault(s,{})[g]=dict(staerke=float(np.sqrt((x**2).reshape(-1,2).sum(1)).max()),uebertragung=float(x@y/nx**2),richtung=float(x@y/nx/ny),ident=[float(E[g+'_base']@E[k]) for k in(a,b) if not k.endswith('base')])
fr=[float(E[a+'_base']@E[b+'_base']) for i,a in enumerate(G) for b in G[i+1:]]
json.dump(dict(regler=R,fremd=fr),open(O,'w'),indent=1)
print('verschiedene Personen:',np.round(fr,2))
print(f"{'Regler':15}{'max. Weg %':>10}{'Uebertr.':>9}  je Gesicht{'':13}{'Richtung':>9}{'Ident min':>10}")
for s,r in sorted(R.items(),key=lambda t:-np.mean([q['uebertragung'] for q in t[1].values()])):
    q=list(r.values());print(f"{s:15}{np.mean([k['staerke'] for k in q]):10.2f}{np.mean([k['uebertragung'] for k in q])*100:8.0f}%  "+' '.join(f"{k['uebertragung']*100:4.0f}" for k in q)+f"{'':5}{np.mean([k['richtung'] for k in q]):9.2f}{min(min(k['ident']) for k in q):10.2f}")

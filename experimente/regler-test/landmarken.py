# Landmarken je Rendering + Reglerwirkung (mm-frei, in Augenabstaenden)
import sys,glob,os,json,numpy as np,cv2,mediapipe as mp
from mediapipe.tasks.python import vision,BaseOptions
det=vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(base_options=BaseOptions(model_asset_path='fl.task')))
def lms(p):
    im=cv2.cvtColor(cv2.imread(p),cv2.COLOR_BGR2RGB);r=det.detect(mp.Image(image_format=mp.ImageFormat.SRGB,data=np.ascontiguousarray(im)))
    if not r.face_landmarks:return None,im
    h,w=im.shape[:2];return np.array([[q.x*w,q.y*h] for q in r.face_landmarks[0]]),im
def meas(L,im):
    e=np.linalg.norm(L[468]-L[473])
    d=lambda a,b:np.linalg.norm(L[a]-L[b])/e
    S=min(im.shape[:2])/768
    lab=cv2.cvtColor(im,cv2.COLOR_RGB2LAB).astype(float);k=[]
    for i in(50,280,151):
        x,y=L[i].astype(int);r=int(12*S);k.append(lab[y-r:y+r,x-r:x+r].reshape(-1,3).mean(0))
    return dict(nose=d(129,358),jaw=d(172,397),skin=np.mean(k,0)[0]/2.55,eye=e/im.shape[1])
if __name__=='__main__':
    R={}
    for p in sorted(glob.glob(sys.argv[1]+'/*.png')):
        if p.endswith(('_d.png','_h.png')):continue
        L,im=lms(p);n=os.path.basename(p)[:-4]
        if L is None:print('KEIN GESICHT',n);continue
        R[n]=dict(meas(L,im),L=L.tolist())
    json.dump(R,open(sys.argv[2],'w'))
    for f in sorted({n[0] for n in R}):
        for s in('nose','jaw','skin'):
            ks=[f'{f}_{s}_0',f'{f}_{s}_0.25',f'{f}_base_0.5',f'{f}_{s}_0.75',f'{f}_{s}_1']
            print(f,s,*[f"{R[k][s]:.3f}" if k in R else '-' for k in ks],'| Rest', *[f"{o}:{max(abs(R[k][o]/R[ks[2]][o]-1) for k in ks if k in R)*100:.1f}%" for o in('nose','jaw','skin') if o!=s])

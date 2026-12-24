# Identitaet: Cosinus-Aehnlichkeit (SFace) jeder Reglerstufe zum eigenen Grundgesicht, ausgerichtet an 5 MediaPipe-Punkten
import sys,json,cv2,numpy as np,glob,os
net=cv2.FaceRecognizerSF.create('sface.onnx','')
def emb(d,n,R):
    im=cv2.imread(f'{d}/{n}.png');L=np.array(R[n]['L'])
    row=np.concatenate([[0,0,1,1],L[468],L[473],L[1],L[61],L[291],[1]]).astype(np.float32)[None]
    f=net.feature(net.alignCrop(im,row)).ravel();return f/np.linalg.norm(f)
if __name__=='__main__':
    d,R=sys.argv[1],json.load(open(sys.argv[2]));E={n:emb(d,n,R) for n in R}
    for f in 'ABC':
        b=E.get(f+'_base_0.5')
        if b is None:continue
        for s in('nose','jaw','skin'):print(f,s,*[f"{b@E[f'{f}_{s}_{v}']:.2f}" if f'{f}_{s}_{v}' in E else '-' for v in('0','0.25','0.75','1')])
    B=[E[f+'_base_0.5'] for f in 'ABC' if f+'_base_0.5' in E]
    print('verschiedene Personen:',*[f'{a@c:.2f}' for i,a in enumerate(B) for c in B[i+1:]])

# Rendering + Tiefenkarte -> realistisches Gesicht. Nutzt CUDA, sonst CPU mit bfloat16.
# Zwei Vorgaben: Tiefe (Form) und Kanten des Renderings (Mund, Brauen, Lider). KANTEN=0 schaltet die Kanten ab.
# Danach rückt angleichen.py den Mund auf die Landmarken des Renderings und hält die Haare neben dunkler Haut dunkel genug.
# Aufruf: python gen_alle.py <gesichter.json> <Renderordner> <Ausgabe> [Namensmuster ...]
import sys,glob,os,time,json,fnmatch,torch,cv2,numpy as np
from PIL import Image
import angleichen as an
from diffusers import StableDiffusionControlNetImg2ImgPipeline as P,ControlNetModel,AutoencoderKL,LCMScheduler
KANTEN=float(os.environ.get('KANTEN','1.0'));TIEFE=float(os.environ.get('TIEFE','1.3'))
GPU=torch.cuda.is_available();T=torch.float16 if GPU else torch.bfloat16
def laden():
    cn=ControlNetModel.from_pretrained("lllyasviel/control_v11f1p_sd15_depth",variant="fp16",torch_dtype=torch.float32)
    if KANTEN:cn=[cn,ControlNetModel.from_pretrained("lllyasviel/control_v11p_sd15_canny",variant="fp16",torch_dtype=torch.float32)]
    vae=AutoencoderKL.from_pretrained("stabilityai/sd-vae-ft-mse",torch_dtype=torch.float32)
    p=P.from_pretrained("SG161222/Realistic_Vision_V5.1_noVAE",controlnet=cn,vae=vae,safety_checker=None,requires_safety_checker=False,torch_dtype=torch.float32)
    p.load_lora_weights("latent-consistency/lcm-lora-sdv1-5",weight_name="pytorch_lora_weights.safetensors");p.fuse_lora();p.unload_lora_weights()
    p.scheduler=LCMScheduler.from_config(p.scheduler.config);p.set_progress_bar_config(disable=True)
    p.to("cuda" if GPU else "cpu",T);p.unet.to(memory_format=torch.channels_last);return p
FINDER=None
def bild(p,wer,render,tiefe,maske=None,strength=.4,seed=7,schritte=6):
    q=lambda im:im.convert('RGB').resize((512,512),Image.LANCZOS)
    global FINDER;FINDER=FINDER or an.Finder()
    r0,t=q(render),q(tiefe);L=FINDER(r0);r,t=an.ueblicher_mund(r0,t,L) if L is not None else (r0,t);k=Image.fromarray(cv2.Canny(cv2.GaussianBlur(np.array(r.convert('L')),(5,5),0),25,60)).convert('RGB')
    ki=p(prompt=f"RAW photo, portrait of {wer}, neutral expression, mouth closed, natural skin texture, pores, grey t-shirt, plain grey background, soft daylight, 85mm, photorealistic",
      image=r,control_image=[t,k] if KANTEN else t,strength=strength,num_inference_steps=max(4,round(schritte/strength)),guidance_scale=1.0,controlnet_conditioning_scale=[TIEFE,KANTEN] if KANTEN else TIEFE,generator=torch.Generator().manual_seed(seed)).images[0]
    M=FINDER(ki) if L is not None else None
    if M is not None:ki=an.mund(ki,M,L)
    return an.haare(ki,r0,q(maske)) if maske else ki
if __name__=='__main__':
    G=json.load(open(sys.argv[1]));src,out=sys.argv[2:4];mu=sys.argv[4:] or ['*'];os.makedirs(out,exist_ok=True);p=laden()
    N=sorted((os.path.basename(x)[:-4] for x in glob.glob(src+'/*.png') if not x.endswith(('_d.png','_h.png'))),key=lambda n:(not n.endswith('base'),n))
    for n in N:
        o=f'{out}/{n}.png'
        if os.path.exists(o) or not any(fnmatch.fnmatch(n,m) for m in mu):continue
        t=time.time();bild(p,G[n.split('_')[0]]['prompt'],Image.open(f'{src}/{n}.png'),Image.open(f'{src}/{n}_d.png'),Image.open(f'{src}/{n}_h.png')).save(out+'/.tmp.png');os.replace(out+'/.tmp.png',o);print(n,f'{time.time()-t:.1f}s',flush=True)

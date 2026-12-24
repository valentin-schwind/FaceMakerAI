# FaceMaker-Rendering -> realistisches Gesicht (SD1.5 + Depth-ControlNet + LCM, img2img)
# Aufruf: python gen.py <Renderordner> <Ausgabeordner> <strength> <controlnet_scale> [Namen ...]
import sys,glob,os,time,torch
from PIL import Image
from diffusers import StableDiffusionControlNetImg2ImgPipeline as P,ControlNetModel,AutoencoderKL,LCMScheduler
torch.set_num_threads(4)
cn=ControlNetModel.from_pretrained("lllyasviel/control_v11f1p_sd15_depth",variant="fp16",torch_dtype=torch.float32)
vae=AutoencoderKL.from_pretrained("stabilityai/sd-vae-ft-mse",torch_dtype=torch.float32)
p=P.from_pretrained("SG161222/Realistic_Vision_V5.1_noVAE",controlnet=cn,vae=vae,safety_checker=None,requires_safety_checker=False,torch_dtype=torch.float32)
p.load_lora_weights("latent-consistency/lcm-lora-sdv1-5",weight_name="pytorch_lora_weights.safetensors");p.fuse_lora()
p.scheduler=LCMScheduler.from_config(p.scheduler.config);p.set_progress_bar_config(disable=True)
WHO={'A':'an adult woman, 30 years old, short hair combed back','B':'an adult man, 30 years old, short brown hair','C':'an adult androgynous person, 30 years old, short black hair'}
def run(name,strength,out,src,scale):
    os.makedirs(out,exist_ok=True);o=f'{out}/{name}.png'
    if os.path.exists(o):return
    t=time.time();im=Image.open(f'{src}/{name}.png').convert('RGB').resize((512,512),Image.LANCZOS);d=Image.open(f'{src}/{name}_d.png').convert('RGB').resize((512,512),Image.LANCZOS)
    r=p(prompt=f"RAW photo, passport portrait of {WHO[name[0]]}, neutral expression, natural skin texture, pores, grey t-shirt, plain grey background, soft daylight, 85mm, photorealistic",
        image=im,control_image=d,strength=strength,num_inference_steps=max(4,round(6/strength)),guidance_scale=1.0,controlnet_conditioning_scale=scale,generator=torch.Generator().manual_seed(7)).images[0]
    r.save(o+'.tmp.png');os.replace(o+'.tmp.png',o);print(name,strength,f'{time.time()-t:.0f}s',flush=True)
if __name__=='__main__':
    src,out,st,sc=sys.argv[1],sys.argv[2],float(sys.argv[3]),float(sys.argv[4])
    for n in sys.argv[5:] or sorted(os.path.basename(x)[:-4] for x in glob.glob(src+'/*.png') if not x.endswith('_d.png')):run(n,st,out,src,sc)

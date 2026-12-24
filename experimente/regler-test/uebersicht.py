import json;from PIL import Image,ImageDraw,ImageFont
F=lambda s:ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',s)
N=dict(faceGender=('Geschlecht','weiblich','männlich'),faceStyle=('Stil','real','Cartoon'),eyeShape=('Augenform','hängend','asiatisch'),eyeOpening=('Augenöffnung','schmal','weit'),eyeSize=('Augengröße','klein','groß'),eyeHeight=('Augenhöhe','oben','unten'),eyeDistance=('Augenabstand','eng','weit'),eyeDepth=('Augentiefe','vorstehend','tief'),eyeRotation=('Augendrehung','innen','außen'),eyebrowsShape=('Brauenform','spitz','gebogen'),noseShape=('Nasenform','Stupsnase','Hakennase'),noseLength=('Nasenlänge','kurz','lang'),noseWidth=('Nasenbreite','schmal','breit'),noseBridge=('Nasenrücken','schmal','breit'),noseCartilage=('Nasenknorpel','rund','flach'),foreheadHeight=('Stirnhöhe','niedrig','hoch'),earSize=('Ohren','klein','groß'),throatSize=('Hals','dünn','dick'),cheeksBone=('Wangen','voll','hager'),jawShape=('Kieferform','dreieckig','eckig'),jawChin=('Kinnform','spitz','gespalten'),jawLength=('Kinnlänge','kurz','lang'),mouthVolume=('Lippenfülle','dünn','voll'),lipRatio=('Lippenverhältnis','Oberlippe','Unterlippe'),mouthWidth=('Mundbreite','breit','schmal'),mouthHeight=('Mundhöhe','oben','unten'),mouthDepth=('Mundtiefe','zurück','vor'),mouthOverlap=('Mundform','unten','oben'))
W=230;X=150;H=W+30;K=list(N);C=2
for g in('P1','P2','P3','P4'):
    r=(len(K)+1)//2;S=Image.new('RGB',(C*(4*W+X+20),50+r*H),'white');d=ImageDraw.Draw(S);d.text((10,10),f'Gesicht {g[1]}: jeder Regler ganz links und ganz rechts, je FaceMaker und KI',font=F(22),fill='#111')
    for i,s in enumerate(K):
        x,y=(i//r)*(4*W+X+20),50+(i%r)*H;n,a,b=N[s];d.text((x+10,y+100),n,font=F(16),fill='#111')
        for j,(o,v,t) in enumerate((('renderings',0,a),('ki',0,a),('renderings',1,b),('ki',1,b))):
            m=f'{g}_base' if s=='faceStyle' and v==0 else f'{g}_{s}_{v}'
            S.paste(Image.open(f'{o}/{m}.png').convert('RGB').resize((W,W),Image.LANCZOS),(x+X+j*W,y));d.text((x+X+j*W+4,y+W+3),f"{'FaceMaker' if o=='renderings' else 'KI'}: {t}",font=F(14),fill='#444')
    S.save(f'alle-regler-gesicht-{g[1]}.jpg',quality=88)

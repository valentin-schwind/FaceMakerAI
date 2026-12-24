// Rendert FaceMaker mit seinen eigenen Regler-Funktionen (alle 37 Regler, Werte 0..1) plus Tiefenkarte (_d) und Haarmaske (_h).
// Aufruf: FACEMAKER=<altes Repo> node render_alle.js <Ausgabe> <gesichter.json> [Regler,Regler] [Gesicht,Gesicht]
const http=require('http'),fs=require('fs'),path=require('path');const {chromium}=require('playwright');
const [out,cfg,only,who]=process.argv.slice(2);
const root=path.resolve(process.env.FACEMAKER||'facemaker','web');if(!fs.existsSync(root+'/faceMaker.html'))throw Error('FACEMAKER zeigt nicht auf das alte Repo: '+root);
fs.mkdirSync(out,{recursive:true});
const FORM=['faceGender','faceStyle','eyeDepth','eyeDistance','eyeHeight','eyeSize','eyeOpening','eyeShape','eyeRotation','noseShape','noseLength','noseWidth','noseBridge','noseCartilage','eyebrowsShape','foreheadHeight','earSize','throatSize','cheeksBone','jawShape','jawChin','jawLength','mouthVolume','lipRatio','mouthWidth','mouthHeight','mouthDepth','mouthOverlap'];
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.xml':'text/xml'};
const srv=http.createServer((q,s)=>{const u=decodeURIComponent(q.url.split('?')[0]);if(u.endsWith('.php'))return s.end('A');
 const f=path.join(root,path.normalize(u));fs.readFile(f,(e,d)=>{if(e){s.statusCode=404;return s.end()}s.setHeader('content-type',mime[path.extname(f)]||'application/octet-stream');s.end(d)})});
(async()=>{await new Promise(r=>srv.listen(0,r));
const b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']});
const p=await b.newPage({viewport:{width:768,height:768}});p.on('pageerror',e=>console.log('FEHLER',e.message));
await p.route(u=>u.hostname!='localhost',r=>r.abort());await p.goto(`http://localhost:${srv.address().port}/faceMaker.html`);
await p.waitForFunction(()=>window.faceMorphingVerts&&['face','lashes','eyes','shirt'].every(k=>faceMorphingVerts[k].length==faceMorphingFiles[k].length),null,{timeout:60000,polling:300});
await p.waitForTimeout(3000);
const names=await p.evaluate(()=>{window.requestAnimationFrame=()=>0;
 document.querySelectorAll('body *').forEach(e=>{if(!e.closest('#container3D')&&!e.querySelector('#container3D'))e.style.display='none'});
 renderer.setSize(768,768);
 // Regler-Funktionen der alten Seite abgreifen
 window.H={};const old=$.fn.ionRangeSlider;$.fn.ionRangeSlider=function(o){if(o&&o.onChange)H[this.selector.replace('#slider_','')]=o.onChange;return this};transformSliders();$.fn.ionRangeSlider=old;
 window.DEF={};for(const g of sliderCollection)for(const s of g)DEF[s[1]]=s[3]/s[2];
 const M=computeMorphing,B=computeBlending;window.setDataCookie=window.increaseCountOf=()=>{};
 window.shot=r=>{window.computeMorphing=window.computeBlending=()=>{};
  const v=Object.assign({},DEF,r);for(const k in v)if(H[k])H[k]({fromPers:v[k]*100});
  M('all');B('all');
  camera.aspect=1;camera.position.set(0,0,1000);camera.fov=6;camera.updateProjectionMatrix();camera.lookAt(new THREE.Vector3(0,-12,0));camera.updateMatrixWorld();
  renderer.setClearColor(0x9a9a9a,1);renderer.clear();composerBeckmann.render();renderer.clear();renderer.render(scene,camera);const img=renderer.domElement.toDataURL('image/png');
  scene.overrideMaterial=new THREE.ShaderMaterial({vertexShader:'varying float z;void main(){vec4 p=modelViewMatrix*vec4(position,1.);z=-p.z;gl_Position=projectionMatrix*p;}',fragmentShader:'varying float z;void main(){gl_FragColor=vec4(vec3(clamp((1100.-z)/135.,0.,1.)),1.);}'});
  renderer.setClearColor(0,1);renderer.clear();renderer.render(scene,camera);const d=renderer.domElement.toDataURL('image/png');scene.overrideMaterial=null;
  // Haarmaske: Deckkraft der Haartextur, weiß auf schwarz; alles andere verdeckt schwarz
  const c=document.createElement('canvas');c.width=c.height=faceMaps.face.width;const x=c.getContext('2d');x.drawImage(faceMaps.face[5].img,0,0);x.globalCompositeOperation='source-in';x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.globalCompositeOperation='destination-over';x.fillStyle='#000';x.fillRect(0,0,c.width,c.height);
  const t=new THREE.Texture(c);t.needsUpdate=true;const alt=scene.children.filter(o=>o.material).map(o=>[o,o.material]);
  for(const [o,m] of alt)o.material=m===materials.face?new THREE.MeshBasicMaterial({map:t}):m===materials.lashes?new THREE.MeshBasicMaterial({transparent:true,opacity:0}):new THREE.MeshBasicMaterial({color:0});
  renderer.clear();renderer.render(scene,camera);const h=renderer.domElement.toDataURL('image/png');for(const [o,m] of alt)o.material=m;return [img,d,h]};
 return [Object.keys(DEF).filter(k=>!H[k]),Object.keys(H).length]});
console.log('Regler ohne Funktion:',names[0],'gefunden:',names[1]);
const G=JSON.parse(fs.readFileSync(cfg));
for(const g of who?who.split(','):Object.keys(G)){
 const jobs=[['base',null]];for(const s of only?only.split(','):FORM)for(const v of s=='faceStyle'?[1]:[0,1])jobs.push([s,v]);
 for(const [s,v] of jobs){const r=Object.assign({},G[g].regler);if(v!==null)r[s]=v;
  const [i,d,h]=await p.evaluate(r=>shot(r),r),n=`${out}/${g}_${s}${v===null?'':'_'+v}`;
  fs.writeFileSync(n+'.png',Buffer.from(i.split(',')[1],'base64'));fs.writeFileSync(n+'_d.png',Buffer.from(d.split(',')[1],'base64'));fs.writeFileSync(n+'_h.png',Buffer.from(h.split(',')[1],'base64'))}}
await b.close();srv.close()})();

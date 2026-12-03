const LOCAL_ORT_BASE = new URL('./vendor/onnxruntime-web/', self.location.href).href;
const ORT_CDN_BASES = [
  LOCAL_ORT_BASE,
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/',
  'https://unpkg.com/onnxruntime-web@1.31.1/dist/'
];
let ort = null;
let runtimeBase = null;
let runtimeLoadError = null;
for (const base of ORT_CDN_BASES) {
  try {
    importScripts(base + 'ort.webgpu.min.js');
    ort = self.ort || null;
    if (ort) { runtimeBase = base; break; }
    runtimeLoadError = new Error('The ONNX Runtime Web bundle loaded without exposing its runtime.');
  } catch (error) {
    runtimeLoadError = error;
  }
}
if (ort) {
  try {
    ort.env.wasm.wasmPaths = runtimeBase;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2)) : 1;
    ort.env.logLevel = 'error';
  } catch (error) {
    runtimeLoadError = error;
    ort = null;
  }
}
const MODEL_URLS = [
  new URL('./models/realesr-general-x4v3-static384.onnx', self.location.href).href,
  'https://huggingface.co/Saimon8420/realesr-general-x4v3-web/resolve/a09f86b0a5f8e3c2f2c9a0e40a65564bfc9214c1/realesr-general-x4v3-static384.onnx'
];
const MODEL_SHA256 = '85ff534471b543c25d65079838763531070e18951e441d43edeed45f82ce320a';
const MODEL_CACHE = 'restoremyphoto-models-v1';
const TILE = 384;
const STRIDE = 320;
const CONTEXT = 32;
const SCALE = 4;
let sessionPromise = null;
let activeJob = 0;
let cancelRequested = false;

function hex(buffer) {
  return [...new Uint8Array(buffer)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
async function sha256(buffer) {
  return hex(await crypto.subtle.digest('SHA-256',buffer));
}

async function getModelBuffer() {
  const cache = await caches.open(MODEL_CACHE);
  for (const url of MODEL_URLS) {
    const cachedResponse = await cache.match(url);
    if (cachedResponse) {
      const cached = await cachedResponse.arrayBuffer();
      if (await sha256(cached) === MODEL_SHA256) return cached;
      await cache.delete(url);
    }
  }

  self.postMessage({type:'progress',progress:1,message:'Loading the 4.9 MB AI model…'});
  let lastError = null;
  for (const url of MODEL_URLS) {
    try {
      const response = await fetch(url, {mode:'cors',cache:'force-cache'});
      if (!response.ok) throw new Error(`Model download failed (${response.status}).`);
      const buffer = await response.arrayBuffer();
      const digest = await sha256(buffer);
      if (digest !== MODEL_SHA256) throw new Error('The downloaded model did not pass its SHA-256 integrity check.');
      await cache.put(url, new Response(buffer.slice(0), {headers:{'Content-Type':'application/octet-stream'}}));
      return buffer;
    } catch (error) {
      lastError = error;
      console.warn('Could not load the local or fallback photo model from', url, error);
    }
  }
  throw new Error('The photo AI model could not be downloaded from the site or fallback mirror. ' + (lastError?.message || 'Check the connection and retry.'));
}
async function createWasmSession(model) {
  try {
    const session = await ort.InferenceSession.create(model, {executionProviders:['wasm'], graphOptimizationLevel:'all'});
    return {session,backend:'wasm'};
  } catch (firstError) {
    const alternateBase = ORT_CDN_BASES.find(base=>base!==runtimeBase);
    if (!alternateBase) throw firstError;
    ort.env.wasm.wasmPaths = alternateBase;
    runtimeBase = alternateBase;
    const session = await ort.InferenceSession.create(model, {executionProviders:['wasm'], graphOptimizationLevel:'all'});
    return {session,backend:'wasm'};
  }
}

async function getSession(preferWebGPU) {
  if (!ort) throw new Error('ONNX Runtime Web could not be loaded from the site or fallback CDNs. ' + (runtimeLoadError?.message || 'Check the network and try again.'));
  if (sessionPromise) return sessionPromise;
  sessionPromise = (async()=>{
    const model = await getModelBuffer();
    if (preferWebGPU && self.navigator.gpu) {
      try {
        const session = await ort.InferenceSession.create(model, {executionProviders:['webgpu'], graphOptimizationLevel:'all'});
        return {session,backend:'webgpu'};
      } catch (error) {
        console.warn('WebGPU session creation failed; falling back to WASM.',error);
      }
    }
    return await createWasmSession(model);
  })().catch(error=>{sessionPromise=null;throw error;});
  return sessionPromise;
}

function clamp(v,min,max){return Math.max(min,Math.min(max,v));}

async function runRestore(message, jobId) {
  let {width,height,pixels,preferWebGPU}=message;
  const {session,backend}=await getSession(preferWebGPU);
  if (jobId !== activeJob || cancelRequested) return;
  let source = new Uint8ClampedArray(pixels);
  if (backend==='wasm' && Math.max(width,height)>640) {
    const originalCanvas=new OffscreenCanvas(width,height);
    originalCanvas.getContext('2d').putImageData(new ImageData(source,width,height),0,0);
    const scale=640/Math.max(width,height);
    const smallerWidth=Math.max(1,Math.round(width*scale));
    const smallerHeight=Math.max(1,Math.round(height*scale));
    const smallerCanvas=new OffscreenCanvas(smallerWidth,smallerHeight);
    const smallerContext=smallerCanvas.getContext('2d',{willReadFrequently:true});
    smallerContext.drawImage(originalCanvas,0,0,smallerWidth,smallerHeight);
    source=smallerContext.getImageData(0,0,smallerWidth,smallerHeight).data;
    width=smallerWidth; height=smallerHeight;
  }
  self.postMessage({type:'ready',backend});
  const outputWidth = width*SCALE;
  const outputHeight = height*SCALE;
  const outputCanvas = new OffscreenCanvas(outputWidth,outputHeight);
  const outputContext = outputCanvas.getContext('2d');
  const tileCanvas = new OffscreenCanvas(TILE,TILE);
  const tileContext = tileCanvas.getContext('2d',{willReadFrequently:true});
  const tilePixels = tileContext.createImageData(TILE,TILE);
  const outputTileCanvas = new OffscreenCanvas(TILE*SCALE,TILE*SCALE);
  const outputTileContext = outputTileCanvas.getContext('2d');
  const totalX = Math.ceil(width/STRIDE);
  const totalY = Math.ceil(height/STRIDE);
  const total = totalX*totalY;
  let completed=0;
  const inputName=session.inputNames[0];
  const outputName=session.outputNames[0];

  for (let tileY=0;tileY<height;tileY+=STRIDE) {
    for (let tileX=0;tileX<width;tileX+=STRIDE) {
      if (jobId !== activeJob || cancelRequested) return;
      const originX=Math.max(0,tileX-CONTEXT);
      const originY=Math.max(0,tileY-CONTEXT);
      const localX=tileX-originX;
      const localY=tileY-originY;
      for(let y=0;y<TILE;y++){
        const sy=clamp(originY+y,0,height-1);
        for(let x=0;x<TILE;x++){
          const sx=clamp(originX+x,0,width-1);
          const si=(sy*width+sx)*4;
          const di=(y*TILE+x)*4;
          tilePixels.data[di]=source[si];
          tilePixels.data[di+1]=source[si+1];
          tilePixels.data[di+2]=source[si+2];
          tilePixels.data[di+3]=255;
        }
      }
      tileContext.putImageData(tilePixels,0,0);
      const tensorData=new Float32Array(3*TILE*TILE);
      const rgba=tilePixels.data;
      const plane=TILE*TILE;
      for(let i=0;i<plane;i++){
        const p=i*4;
        tensorData[i]=rgba[p]/255;
        tensorData[plane+i]=rgba[p+1]/255;
        tensorData[plane*2+i]=rgba[p+2]/255;
      }
      const input=new ort.Tensor('float32',tensorData,[1,3,TILE,TILE]);
      const result=await session.run({[inputName]:input});
      const output=result[outputName].data;
      const copyWidth=Math.min(STRIDE,width-tileX);
      const copyHeight=Math.min(STRIDE,height-tileY);
      const sourceCropX=localX*SCALE;
      const sourceCropY=localY*SCALE;
      const targetCropWidth=copyWidth*SCALE;
      const targetCropHeight=copyHeight*SCALE;
      const cropImage=outputTileContext.createImageData(targetCropWidth,targetCropHeight);
      const cropData=cropImage.data;
      const outputPlane=(TILE*SCALE)*(TILE*SCALE);
      for(let y=0;y<targetCropHeight;y++){
        const sourceRow=(sourceCropY+y)*(TILE*SCALE)+sourceCropX;
        const destRow=y*targetCropWidth;
        for(let x=0;x<targetCropWidth;x++){
          const si=sourceRow+x;
          const di=(destRow+x)*4;
          cropData[di]=Math.round(clamp(output[si],0,1)*255);
          cropData[di+1]=Math.round(clamp(output[outputPlane+si],0,1)*255);
          cropData[di+2]=Math.round(clamp(output[outputPlane*2+si],0,1)*255);
          cropData[di+3]=255;
        }
      }
      outputTileContext.clearRect(0,0,TILE*SCALE,TILE*SCALE);
      outputTileContext.putImageData(cropImage,0,0);
      outputContext.drawImage(outputTileCanvas,0,0,targetCropWidth,targetCropHeight,tileX*SCALE,tileY*SCALE,targetCropWidth,targetCropHeight);
      completed++;
      self.postMessage({type:'progress',progress:Math.min(98,2+(completed/total)*96),message:`Enhancing tile ${completed} of ${total} · ${backend.toUpperCase()}`});
      await new Promise(resolve=>setTimeout(resolve,0));
    }
  }
  if (jobId !== activeJob || cancelRequested) return;
  const blob=await outputCanvas.convertToBlob({type:'image/png'});
  const buffer=await blob.arrayBuffer();
  self.postMessage({type:'done',buffer,width:outputWidth,height:outputHeight},[buffer]);
}

self.onmessage=async(event)=>{
  const message=event.data || {};
  if(message.type==='cancel'){
    cancelRequested=true;
    activeJob++;
    self.postMessage({type:'cancelled'});
    return;
  }
  if(message.type==='restore'){
    cancelRequested=false;
    const jobId=++activeJob;
    try{
      await runRestore(message,jobId);
    }catch(error){
      console.error(error);
      self.postMessage({type:'error',message:error?.message || 'The local AI model could not run in this browser.'});
    }
  }
};

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const state = {
    sourceCanvas: null,
    corners: [],
    cornersReviewed: false,
    rectifiedCanvas: null,
    adjustedCanvas: null,
    aiCanvas: null,
    currentCanvas: null,
    worker: null,
    detectBusy: false,
    detectJobId: 0,
    aiBusy: false,
    activeDrag: -1,
    lastObjectUrl: null,
  };

  const statusBox = $('statusMessage');
  const uploadCard = $('uploadCard');
  const scanEditor = $('scanEditor');
  const restoreEditor = $('restoreEditor');
  const scanCanvas = $('scanCanvas');
  const overlay = $('cornerOverlay');
  const ratioSelect = $('ratioSelect');

  function status(message, type = 'info') {
    statusBox.textContent = message;
    statusBox.className = `status-message ${type}`;
    statusBox.classList.remove('hidden');
  }
  function clearStatus() {
    statusBox.classList.add('hidden');
    statusBox.textContent = '';
  }
  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
  function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function defaultCorners(width, height) {
    const mx = width * 0.035, my = height * 0.035;
    return [{x:mx,y:my},{x:width-mx,y:my},{x:width-mx,y:height-my},{x:mx,y:height-my}];
  }

  function openPicker(input) { input.click(); }
  $('chooseFile').addEventListener('click', () => openPicker($('filePicker')));
  $('heroChoose').addEventListener('click', () => { openPicker($('filePicker')); $('workspace').scrollIntoView({behavior:'smooth'}); });
  $('takePhoto').addEventListener('click', () => openPicker($('cameraPicker')));
  $('filePicker').addEventListener('change', (event) => handleFile(event.target.files?.[0]));
  $('cameraPicker').addEventListener('change', (event) => handleFile(event.target.files?.[0]));
  $('replacePhoto').addEventListener('click', () => openPicker($('filePicker')));

  async function handleFile(file) {
    if (!file) return;
    cancelAutoDetect(false);
    cancelEdgeDetection(false);
    clearStatus();
    if (!file.type.startsWith('image/')) {
      status('Please choose an image file (JPG, PNG or WebP).', 'error');
      return;
    }
    try {
      let bitmap;
      try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
      catch { bitmap = await createImageBitmap(file); }
      const smallDevice = window.matchMedia('(max-width: 700px)').matches || (navigator.deviceMemory && navigator.deviceMemory <= 4);
      const maxSide = smallDevice ? 2000 : 3200;
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0, width, height);
      bitmap.close?.();
      state.sourceCanvas = canvas;
      state.corners = defaultCorners(width, height);
      state.cornersReviewed = false;
      state.rectifiedCanvas = null;
      state.adjustedCanvas = null;
      state.aiCanvas = null;
      state.currentCanvas = null;
      drawScanCanvas();
      uploadCard.classList.add('hidden');
      restoreEditor.classList.add('hidden');
      scanEditor.classList.remove('hidden');
      $('sourceDimensions').textContent = `${width.toLocaleString()} × ${height.toLocaleString()} px`;
      $('detectStatus').textContent = 'Tap auto-detect, then check all four corners. You can always adjust them by hand.';
      status('Photo loaded locally. It has not been uploaded.', 'info');
      $('workspace').scrollIntoView({behavior:'smooth', block:'start'});
    } catch (error) {
      console.error(error);
      status('This browser could not read that image. Try a JPG or PNG copy of the photo.', 'error');
    }
  }

  function drawScanCanvas() {
    if (!state.sourceCanvas) return;
    const previewScale = Math.min(1, 1600 / Math.max(state.sourceCanvas.width, state.sourceCanvas.height));
    scanCanvas.width = Math.max(1, Math.round(state.sourceCanvas.width * previewScale));
    scanCanvas.height = Math.max(1, Math.round(state.sourceCanvas.height * previewScale));
    scanCanvas.getContext('2d').drawImage(state.sourceCanvas, 0, 0, scanCanvas.width, scanCanvas.height);
    overlay.setAttribute('viewBox', `0 0 ${state.sourceCanvas.width} ${state.sourceCanvas.height}`);
    overlay.setAttribute('preserveAspectRatio', 'none');
    drawCorners();
  }

  function drawCorners() {
    if (!state.sourceCanvas || state.corners.length !== 4) return;
    const ns = 'http://www.w3.org/2000/svg';
    overlay.replaceChildren();
    const polygon = document.createElementNS(ns, 'polygon');
    polygon.setAttribute('points', state.corners.map(p => `${p.x},${p.y}`).join(' '));
    overlay.appendChild(polygon);
    const radius = Math.max(18, Math.min(state.sourceCanvas.width, state.sourceCanvas.height) * 0.018);
    state.corners.forEach((point, index) => {
      const circle = document.createElementNS(ns, 'circle');
      circle.setAttribute('cx', point.x); circle.setAttribute('cy', point.y);
      circle.setAttribute('r', radius); circle.setAttribute('data-index', index);
      overlay.appendChild(circle);
    });
  }

  function eventToImagePoint(event) {
    const matrix = overlay.getScreenCTM();
    if (!matrix) return null;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x: clamp(p.x, 0, state.sourceCanvas.width - 1), y: clamp(p.y, 0, state.sourceCanvas.height - 1) };
  }
  overlay.addEventListener('pointerdown', (event) => {
    const handle = event.target.closest('circle[data-index]');
    if (!handle) return;
    state.activeDrag = Number(handle.getAttribute('data-index'));
    overlay.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  overlay.addEventListener('pointermove', (event) => {
    if (state.activeDrag < 0) return;
    const point = eventToImagePoint(event);
    if (!point) return;
    state.corners[state.activeDrag] = point;
    state.cornersReviewed = true;
    drawCorners();
  });
  function stopDrag() { state.activeDrag = -1; }
  overlay.addEventListener('pointerup', stopDrag);
  overlay.addEventListener('pointercancel', stopDrag);

  function resetAutoDetectButton() {
    const button = $('autoDetect');
    button.disabled = false;
    button.innerHTML = '<svg viewBox="0 0 20 20"><path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4"/><path d="m6 10 2.2 2.2L14 6.5"/></svg> Auto-detect photo edges';
  }

  function cancelAutoDetect(showMessage = true) {
    if (!state.detectBusy) return;
    state.detectJobId += 1;
    state.detectBusy = false;
    resetAutoDetectButton();
    if (showMessage) {
      $('detectStatus').textContent = 'Detection cancelled. You can try again or adjust the four corners manually.';
      status('Boundary detection cancelled. Manual adjustment remains available.', 'info');
    }
  }

  function loadOpenCV() {
    if (window.cv && window.cv.Mat) return Promise.resolve({ cv: window.cv });
    if (state.cvPromise) return state.cvPromise;

    state.cvPromise = new Promise((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => finish(new Error('OpenCV initialization timed out')), 60000);
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) reject(error);
        else resolve(result); // Wrap cv: OpenCV's Module is thenable; never resolve it directly.
      };

      const script = document.createElement('script');
      script.async = true;
      script.src = './vendor/opencv/opencv.js';
      script.onload = () => {
        const candidate = window.cv;
        if (!candidate) {
          finish(new Error('OpenCV did not expose its runtime'));
          return;
        }
        if (candidate.Mat) {
          finish(null, { cv: candidate });
          return;
        }

        const previous = candidate.onRuntimeInitialized;
        candidate.onRuntimeInitialized = () => {
          try {
            if (typeof previous === 'function') previous();
            finish(null, { cv: candidate });
          } catch (error) {
            finish(error);
          }
        };

        // Register OpenCV's thenable callback as a second readiness signal.
        // The resolved value is always a plain wrapper, not the thenable itself.
        if (typeof candidate.then === 'function') {
          candidate.then(
            () => finish(null, { cv: candidate }),
            error => finish(error)
          );
        }
      };
      script.onerror = () => finish(new Error('Could not load the local photo edge detector'));
      document.head.appendChild(script);
    }).catch(error => {
      state.cvPromise = null;
      throw error;
    });

    return state.cvPromise;
  }

  function sortQuad(points) {
    const cx = points.reduce((sum, point) => sum + point.x, 0) / 4;
    const cy = points.reduce((sum, point) => sum + point.y, 0) / 4;
    const sorted = [...points].sort((a, b) =>
      Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
    );

    let start = 0;
    for (let i = 1; i < 4; i++) {
      if (sorted[i].x + sorted[i].y < sorted[start].x + sorted[start].y) start = i;
    }

    const ordered = sorted.slice(start).concat(sorted.slice(0, start));
    const cross =
      (ordered[1].x - ordered[0].x) * (ordered[2].y - ordered[1].y) -
      (ordered[1].y - ordered[0].y) * (ordered[2].x - ordered[1].x);

    return cross < 0
      ? [ordered[0], ordered[3], ordered[2], ordered[1]]
      : ordered;
  }

  async function autoDetect() {
    if (state.detectBusy) {
      cancelAutoDetect(true);
      return;
    }
    if (!state.sourceCanvas) return;

    const jobId = ++state.detectJobId;
    const sourceCanvas = state.sourceCanvas;
    state.detectBusy = true;
    state.cornersReviewed = false;

    const button = $('autoDetect');
    button.disabled = false;
    button.textContent = 'Cancel detection';
    $('detectStatus').textContent = 'Preparing the local edge detector. The page remains interactive while it loads…';

    const resources = [];
    try {
      const { cv } = await loadOpenCV();
      if (jobId !== state.detectJobId || state.sourceCanvas !== sourceCanvas) return;

      $('detectStatus').textContent = 'Preparing a smaller preview for edge detection…';
      const maxSide = 850;
      const scale = Math.min(1, maxSide / Math.max(sourceCanvas.width, sourceCanvas.height));
      const small = document.createElement('canvas');
      small.width = Math.max(1, Math.round(sourceCanvas.width * scale));
      small.height = Math.max(1, Math.round(sourceCanvas.height * scale));
      small.getContext('2d', { willReadFrequently: true }).drawImage(
        sourceCanvas, 0, 0, small.width, small.height
      );
      const scaleX = small.width / sourceCanvas.width;
      const scaleY = small.height / sourceCanvas.height;

      $('detectStatus').textContent = 'Finding the printed photo boundary…';
      const src = cv.imread(small); resources.push(src);
      const gray = new cv.Mat(); resources.push(gray);
      const blur = new cv.Mat(); resources.push(blur);
      const edges = new cv.Mat(); resources.push(edges);
      const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)); resources.push(kernel);
      const contours = new cv.MatVector(); resources.push(contours);
      const hierarchy = new cv.Mat(); resources.push(hierarchy);

      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      await new Promise(requestAnimationFrame);
      if (jobId !== state.detectJobId) return;

      cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
      cv.Canny(blur, edges, 35, 110);
      await new Promise(requestAnimationFrame);
      if (jobId !== state.detectJobId) return;

      cv.dilate(edges, edges, kernel, new cv.Point(-1, -1), 1);
      cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

      let best = null;
      let bestArea = 0;
      const imageArea = small.width * small.height;
      const contourCount = contours.size();

      for (let i = 0; i < contourCount; i++) {
        if (jobId !== state.detectJobId) return;

        const contour = contours.get(i);
        let approx = null;
        try {
          const area = Math.abs(cv.contourArea(contour));
          if (area < imageArea * 0.10 || area <= bestArea) continue;

          const perimeter = cv.arcLength(contour, true);
          approx = new cv.Mat();
          cv.approxPolyDP(contour, approx, 0.018 * perimeter, true);

          if (approx.rows === 4 && cv.isContourConvex(approx)) {
            const values = approx.data32S;
            const points = [];
            for (let j = 0; j < 4; j++) {
              points.push({ x: values[j * 2], y: values[j * 2 + 1] });
            }
            best = sortQuad(points);
            bestArea = area;
          }
        } finally {
          if (approx) approx.delete();
          contour.delete();
        }

        if (i > 0 && i % 40 === 0) {
          $('detectStatus').textContent = `Checking photo edges… ${Math.round((i / Math.max(1, contourCount)) * 100)}%`;
          await new Promise(requestAnimationFrame);
        }
      }

      if (jobId !== state.detectJobId) return;

      if (!best) {
        state.corners = defaultCorners(sourceCanvas.width, sourceCanvas.height);
        state.cornersReviewed = false;
        drawCorners();
        $('detectStatus').textContent = 'No clear four-edge boundary found. Drag the handles to the four corners of the print.';
        status('Automatic detection could not confidently find all four edges. Manual corner adjustment is ready.', 'info');
      } else {
        state.corners = best.map(point => ({
          x: clamp(point.x / scaleX, 0, sourceCanvas.width - 1),
          y: clamp(point.y / scaleY, 0, sourceCanvas.height - 1)
        }));
        state.cornersReviewed = true;
        drawCorners();
        $('detectStatus').textContent = 'Photo boundary found. Check all four handles before straightening.';
        status('Photo edges detected. Review the four handles before straightening.', 'info');
      }
    } catch (error) {
      if (jobId !== state.detectJobId) return;
      console.error(error);
      $('detectStatus').textContent = 'Automatic detection stopped. You can still drag the four handles manually or try again.';
      status(`Automatic detection could not finish: ${error.message || 'unknown error'}. Manual adjustment is still available.`, 'info');
    } finally {
      for (const resource of resources.reverse()) {
        if (resource && typeof resource.delete === 'function') {
          try { resource.delete(); } catch (_) {}
        }
      }
      if (jobId === state.detectJobId) {
        state.detectBusy = false;
        resetAutoDetectButton();
      }
    }
  }

  $('autoDetect').addEventListener('click', autoDetect);

  function estimatedAspect(points) {
    const width = (distance(points[0],points[1]) + distance(points[3],points[2]))/2;
    const height = (distance(points[0],points[3]) + distance(points[1],points[2]))/2;
    return width / Math.max(1,height);
  }
  function selectedAspect(points) {
    const estimated = estimatedAspect(points);
    const landscape = estimated >= 1;
    const preset = ratioSelect.value;
    if (preset === 'auto') return estimated;
    let ratio = 1;
    if (preset === '3:2') ratio = 3/2;
    if (preset === '4:3') ratio = 4/3;
    if (preset === '5:4') ratio = 5/4;
    if (preset === '16:9') ratio = 16/9;
    if (preset === '1:1') ratio = 1;
    return landscape ? ratio : 1/ratio;
  }

  function solveLinearSystem(matrix, vector) {
    const n = vector.length;
    const a = matrix.map((row,i)=>[...row,vector[i]]);
    for (let col=0;col<n;col++) {
      let pivot=col;
      for (let row=col+1;row<n;row++) if (Math.abs(a[row][col])>Math.abs(a[pivot][col])) pivot=row;
      if (Math.abs(a[pivot][col])<1e-10) throw new Error('The selected corners are too close together.');
      [a[col],a[pivot]]=[a[pivot],a[col]];
      const divisor=a[col][col];
      for (let j=col;j<=n;j++) a[col][j]/=divisor;
      for (let row=0;row<n;row++) {
        if (row===col) continue;
        const factor=a[row][col];
        for (let j=col;j<=n;j++) a[row][j]-=factor*a[col][j];
      }
    }
    return a.map(row=>row[n]);
  }

  function inverseHomography(points, outWidth, outHeight) {
    const destinations = [[0,0],[outWidth-1,0],[outWidth-1,outHeight-1],[0,outHeight-1]];
    const matrix=[], vector=[];
    for (let i=0;i<4;i++) {
      const [u,v]=destinations[i], {x,y}=points[i];
      matrix.push([u,v,1,0,0,0,-x*u,-x*v]); vector.push(x);
      matrix.push([0,0,0,u,v,1,-y*u,-y*v]); vector.push(y);
    }
    return solveLinearSystem(matrix,vector);
  }

  function validateQuad(points) {
    if (points.length !== 4) throw new Error('Please mark all four corners of the printed photo.');
    let direction = 0;
    let twiceArea = 0;
    for (let i=0;i<4;i++) {
      const a=points[i], b=points[(i+1)%4], c=points[(i+2)%4];
      const cross=(b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x);
      if (Math.abs(cross)<1) throw new Error('Two corner handles are too close. Move them to the actual photo corners.');
      const sign=Math.sign(cross);
      if (direction && sign!==direction) throw new Error('The four handles must follow the photo edge in order. Move each handle to its matching corner.');
      direction=sign;
      twiceArea += a.x*b.y-b.x*a.y;
      if (distance(a,b)<12) throw new Error('The selected photo edge is too short. Check the corner handles.');
    }
    const area=Math.abs(twiceArea)/2;
    if (area < state.sourceCanvas.width*state.sourceCanvas.height*0.025) {
      throw new Error('The selected area is too small. Move the handles around the printed photo.');
    }
  }

  function cropToAspect(source,targetAspect) {
    const currentAspect=source.width/source.height;
    if (Math.abs(currentAspect-targetAspect)<0.005) return source;
    let sx=0, sy=0, sw=source.width, sh=source.height;
    if (currentAspect>targetAspect) {
      sw=Math.max(1,Math.round(source.height*targetAspect));
      sx=Math.round((source.width-sw)/2);
    } else {
      sh=Math.max(1,Math.round(source.width/targetAspect));
      sy=Math.round((source.height-sh)/2);
    }
    const cropped=document.createElement('canvas');
    cropped.width=sw; cropped.height=sh;
    cropped.getContext('2d').drawImage(source,sx,sy,sw,sh,0,0,sw,sh);
    return cropped;
  }

  async function rectifyPerspective() {
    if (!state.sourceCanvas || state.corners.length!==4) return;
    if (!state.cornersReviewed) {
      status('First tap “Auto-detect photo edges” or drag the four handles to the printed photo corners.', 'info');
      return;
    }
    const button=$('rectifyButton');
    button.disabled=true; button.textContent='Straightening…';
    try {
      validateQuad(state.corners);
      const aspect=estimatedAspect(state.corners);
      const maxSide=Math.min(3200,Math.max(state.sourceCanvas.width,state.sourceCanvas.height));
      let outWidth, outHeight;
      if (aspect>=1) { outWidth=maxSide; outHeight=Math.max(1,Math.round(maxSide/aspect)); }
      else { outHeight=maxSide; outWidth=Math.max(1,Math.round(maxSide*aspect)); }
      const srcCtx=state.sourceCanvas.getContext('2d',{willReadFrequently:true});
      const source=srcCtx.getImageData(0,0,state.sourceCanvas.width,state.sourceCanvas.height);
      const transform=inverseHomography(state.corners,outWidth,outHeight);
      const output=new ImageData(outWidth,outHeight);
      const src=source.data, dst=output.data, sw=source.width, sh=source.height;
      for (let y=0;y<outHeight;y++) {
        const row=y*outWidth*4;
        for (let x=0;x<outWidth;x++) {
          const denominator=transform[6]*x+transform[7]*y+1;
          const sx=clamp((transform[0]*x+transform[1]*y+transform[2])/denominator,0,sw-1.001);
          const sy=clamp((transform[3]*x+transform[4]*y+transform[5])/denominator,0,sh-1.001);
          const x0=Math.floor(sx),y0=Math.floor(sy),x1=Math.min(sw-1,x0+1),y1=Math.min(sh-1,y0+1);
          const fx=sx-x0,fy=sy-y0;
          const i00=(y0*sw+x0)*4,i10=(y0*sw+x1)*4,i01=(y1*sw+x0)*4,i11=(y1*sw+x1)*4;
          const oi=row+x*4;
          for(let c=0;c<4;c++){
            const top=src[i00+c]*(1-fx)+src[i10+c]*fx;
            const bottom=src[i01+c]*(1-fx)+src[i11+c]*fx;
            dst[oi+c]=top*(1-fy)+bottom*fy;
          }
        }
        if (y%48===0) await new Promise(requestAnimationFrame);
      }
      const result=document.createElement('canvas');
      result.width=outWidth; result.height=outHeight;
      result.getContext('2d').putImageData(output,0,0);
      state.rectifiedCanvas=ratioSelect.value==='auto' ? result : cropToAspect(result,selectedAspect(state.corners));
      state.aiCanvas=null;
      createAdjustedCanvas();
      showRestoreEditor();
      status(`Straightened to a rectangular photo (${outWidth.toLocaleString()} × ${outHeight.toLocaleString()} px). The original phone photo remains unchanged.`, 'info');
    } catch(error) {
      console.error(error);
      status(error.message || 'Could not straighten this photo. Move the corner handles slightly and try again.', 'error');
    } finally {
      button.disabled=false; button.innerHTML='Straighten & continue <span aria-hidden="true">→</span>';
    }
  }
  $('rectifyButton').addEventListener('click',rectifyPerspective);

  function createAdjustedCanvas() {
    if (!state.rectifiedCanvas) return;
    const canvas=document.createElement('canvas');
    canvas.width=state.rectifiedCanvas.width; canvas.height=state.rectifiedCanvas.height;
    state.adjustedCanvas=canvas;
    applyAdjustments();
  }
  function applyAdjustments() {
    if (!state.rectifiedCanvas || !state.adjustedCanvas) return;
    const brightness=Number($('brightness').value);
    const contrast=Number($('contrast').value);
    const saturation=Number($('saturation').value);
    $('brightnessValue').textContent=brightness>0?`+${brightness}`:`${brightness}`;
    $('contrastValue').textContent=`${contrast}%`;
    $('saturationValue').textContent=`${saturation}%`;
    const ctx=state.adjustedCanvas.getContext('2d');
    ctx.clearRect(0,0,state.adjustedCanvas.width,state.adjustedCanvas.height);
    ctx.filter=`brightness(${100+brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
    ctx.drawImage(state.rectifiedCanvas,0,0);
    ctx.filter='none';
    state.currentCanvas=state.adjustedCanvas;
    state.aiCanvas=null;
    $('downloadButton').textContent='Download photo';
    updateComparison(state.rectifiedCanvas,state.adjustedCanvas);
    $('resultDimensions').textContent=`${state.adjustedCanvas.width.toLocaleString()} × ${state.adjustedCanvas.height.toLocaleString()} px`;
  }
  ['brightness','contrast','saturation'].forEach(id=>$(id).addEventListener('input',applyAdjustments));
  $('resetAdjustments').addEventListener('click',()=>{
    $('brightness').value=0; $('contrast').value=100; $('saturation').value=100; applyAdjustments();
  });

  function updateComparison(before,after) {
    const beforeCanvas=$('compareBefore'),afterCanvas=$('compareAfter');
    const previewScale=Math.min(1,1400/Math.max(before.width,before.height,after.width,after.height));
    const previewWidth=Math.max(1,Math.round(before.width*previewScale));
    const previewHeight=Math.max(1,Math.round(before.height*previewScale));
    beforeCanvas.width=previewWidth; beforeCanvas.height=previewHeight;
    afterCanvas.width=previewWidth; afterCanvas.height=previewHeight;
    beforeCanvas.getContext('2d').drawImage(before,0,0,previewWidth,previewHeight);
    afterCanvas.getContext('2d').drawImage(after,0,0,previewWidth,previewHeight);
    $('compareStage').style.setProperty('--compare',`${$('compareSlider').value}%`);
  }
  $('compareSlider').addEventListener('input',()=>$('compareStage').style.setProperty('--compare',`${$('compareSlider').value}%`));

  function showRestoreEditor() {
    scanEditor.classList.add('hidden');
    restoreEditor.classList.remove('hidden');
    $('compareSlider').value=50;
    $('compareStage').style.setProperty('--compare','50%');
    $('workspace').scrollIntoView({behavior:'smooth',block:'start'});
  }
  $('backToCorners').addEventListener('click',()=>{
    restoreEditor.classList.add('hidden'); scanEditor.classList.remove('hidden');
    $('workspace').scrollIntoView({behavior:'smooth',block:'start'});
  });

  function makeWorker() {
    if (state.worker) return state.worker;
    state.worker=new Worker('./restore-worker.js?v=20261203-4');
    state.worker.addEventListener('message',onWorkerMessage);
    state.worker.addEventListener('error',(event)=>{
      console.error(event);
      const detail=event.message ? ` (${event.message}${event.filename ? ` — ${event.filename}:${event.lineno}` : ''})` : '';
      finishAI(false,'The local AI worker stopped unexpectedly'+detail+'. You can still download the straightened photo.');
    });
    return state.worker;
  }

  function setAIProgress(percent,label) {
    $('aiProgress').classList.remove('hidden');
    $('progressBar').style.width=`${percent}%`;
    $('progressPercent').textContent=`${Math.round(percent)}%`;
    $('progressLabel').textContent=label;
  }

  function onWorkerMessage(event) {
    const message=event.data || {};
    if (message.type==='progress') {
      setAIProgress(message.progress || 0,message.message || 'Enhancing photo…');
    } else if (message.type==='ready') {
      setAIProgress(2,`AI model ready · ${message.backend.toUpperCase()}`);
    } else if (message.type==='done') {
      const blob=new Blob([message.buffer],{type:'image/png'});
      const url=URL.createObjectURL(blob);
      if (state.lastObjectUrl) URL.revokeObjectURL(state.lastObjectUrl);
      state.lastObjectUrl=url;
      const image=new Image();
      image.onload=()=>{
        const canvas=document.createElement('canvas');
        canvas.width=image.naturalWidth; canvas.height=image.naturalHeight;
        canvas.getContext('2d').drawImage(image,0,0);
        state.aiCanvas=canvas; state.currentCanvas=canvas;
        updateComparison(state.adjustedCanvas,canvas);
        $('resultDimensions').textContent=`${canvas.width.toLocaleString()} × ${canvas.height.toLocaleString()} px · AI 4×`;
        $('downloadButton').textContent='Download AI-enhanced photo';
        finishAI(true,`AI enhancement complete. Your ${canvas.width.toLocaleString()} × ${canvas.height.toLocaleString()} px result is ready to download.`);
      };
      image.onerror=()=>finishAI(false,'The AI result could not be opened. Please try again.');
      image.src=url;
    } else if (message.type==='error') {
      finishAI(false,message.message || 'AI enhancement failed.');
    } else if (message.type==='cancelled') {
      if (state.adjustedCanvas) finishAI(false,'AI enhancement cancelled. Your straightened photo is still available.');
      else { state.aiBusy=false; $('aiButton').disabled=false; $('aiButton').innerHTML='Enhance with AI <span aria-hidden="true">✦</span>'; $('aiProgress').classList.add('hidden'); }
    }
  }

  function finishAI(success,message) {
    state.aiBusy=false;
    $('aiButton').disabled=false;
    $('aiButton').innerHTML='Enhance with AI <span aria-hidden="true">✦</span>';
    $('aiProgress').classList.add('hidden');
    $('cancelAI').classList.add('hidden');
    ['brightness','contrast','saturation','resetAdjustments','backToCorners'].forEach(id=>$(id).disabled=false);
    if (!success) {
      state.currentCanvas=state.adjustedCanvas;
      updateComparison(state.rectifiedCanvas,state.adjustedCanvas);
      $('downloadButton').textContent='Download photo';
      status(message,'info');
    } else {
      status(message,'info');
    }
  }

  async function startAI() {
    if (!state.adjustedCanvas || state.aiBusy) return;
    if (!('Worker' in window) || !('OffscreenCanvas' in window)) {
      status('This browser does not support the local AI worker required for upscaling. Straightening and tone adjustments still work.', 'error');
      return;
    }
    state.aiBusy=true;
    $('aiButton').disabled=true;
    $('aiButton').textContent='Preparing AI…';
    $('cancelAI').classList.remove('hidden');
    ['brightness','contrast','saturation','resetAdjustments','backToCorners'].forEach(id=>$(id).disabled=true);
    setAIProgress(0,'Preparing a local AI model…');
    try {
      const preferWebGPU=!!navigator.gpu;
      const smallDevice=window.matchMedia('(max-width: 700px)').matches || (navigator.deviceMemory && navigator.deviceMemory <= 4);
      const maxSide=preferWebGPU?(smallDevice?768:1280):640;
      const scale=Math.min(1,maxSide/Math.max(state.adjustedCanvas.width,state.adjustedCanvas.height));
      const width=Math.max(1,Math.round(state.adjustedCanvas.width*scale));
      const height=Math.max(1,Math.round(state.adjustedCanvas.height*scale));
      const inputCanvas=document.createElement('canvas');
      inputCanvas.width=width; inputCanvas.height=height;
      inputCanvas.getContext('2d',{willReadFrequently:true}).drawImage(state.adjustedCanvas,0,0,width,height);
      const imageData=inputCanvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,width,height);
      const pixels=imageData.data.buffer.slice(0);
      makeWorker().postMessage({type:'restore',width,height,pixels,preferWebGPU},[pixels]);
      status('AI processing is running locally. Your photo pixels are not sent to a server.', 'info');
    } catch(error) {
      console.error(error);
      finishAI(false,'Could not start local AI processing: '+error.message);
    }
  }
  $('aiButton').addEventListener('click',startAI);
  $('cancelAI').addEventListener('click',()=>{
    if (state.worker) state.worker.postMessage({type:'cancel'});
  });

  function downloadCurrent() {
    const canvas=state.currentCanvas || state.adjustedCanvas;
    if (!canvas) return;
    canvas.toBlob((blob)=>{
      if (!blob) { status('Could not create the download. Try again.', 'error'); return; }
      const url=URL.createObjectURL(blob);
      const link=document.createElement('a');
      link.href=url; link.download=state.aiCanvas?'restored-photo-ai-4x.png':'straightened-photo.jpg';
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1500);
    },state.aiCanvas?'image/png':'image/jpeg',0.96);
  }
  $('downloadButton').addEventListener('click',downloadCurrent);

  function resetAll() {
    if (state.worker) { state.worker.terminate(); state.worker=null; }
    state.aiBusy=false;
    if (state.lastObjectUrl) URL.revokeObjectURL(state.lastObjectUrl);
    state.sourceCanvas=null; state.corners=[]; state.cornersReviewed=false; state.rectifiedCanvas=null; state.adjustedCanvas=null; state.aiCanvas=null; state.currentCanvas=null;
    $('filePicker').value=''; $('cameraPicker').value='';
    $('brightness').value=0; $('contrast').value=100; $('saturation').value=100;
    ['brightness','contrast','saturation','resetAdjustments','backToCorners'].forEach(id=>$(id).disabled=false);
    $('aiButton').disabled=false; $('aiButton').innerHTML='Enhance with AI <span aria-hidden="true">✦</span>';
    $('aiProgress').classList.add('hidden'); $('cancelAI').classList.add('hidden');
    $('progressBar').style.width='0%'; $('progressPercent').textContent='0%';
    scanEditor.classList.add('hidden'); restoreEditor.classList.add('hidden'); uploadCard.classList.remove('hidden'); clearStatus();
    $('downloadButton').textContent='Download photo';
    $('workspace').scrollIntoView({behavior:'smooth',block:'start'});
  }
  $('restartButton').addEventListener('click',resetAll);

  // Keep a dropped file workflow available on desktop without interfering with the buttons.
  uploadCard.addEventListener('dragover',(event)=>{event.preventDefault();uploadCard.classList.add('drag-over');});
  uploadCard.addEventListener('dragleave',()=>uploadCard.classList.remove('drag-over'));
  uploadCard.addEventListener('drop',(event)=>{event.preventDefault();uploadCard.classList.remove('drag-over');handleFile(event.dataTransfer.files?.[0]);});
})();

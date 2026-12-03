'use strict';

let cvPromise = null;

function loadOpenCV() {
  if (self.cv && self.cv.Mat) return Promise.resolve({ cv: self.cv });
  if (cvPromise) return cvPromise;

  cvPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('OpenCV initialization timed out')), 45000);
    const finish = (error, cv) => {
      clearTimeout(timeout);
      if (error) reject(error);
      else if (cv && cv.Mat) resolve({ cv });
      else reject(new Error('OpenCV initialized without its matrix API'));
    };

    try {
      importScripts('./vendor/opencv/opencv.js');
      const candidate = self.cv;
      if (!candidate) {
        finish(new Error('OpenCV script did not expose its runtime'));
      } else if (candidate.Mat) {
        finish(null, candidate);
      } else if (typeof candidate.then === 'function') {
        candidate.then(cv => finish(null, cv), error => finish(error));
      } else {
        const previous = candidate.onRuntimeInitialized;
        candidate.onRuntimeInitialized = () => {
          if (typeof previous === 'function') previous();
          finish(null, candidate);
        };
      }
    } catch (error) {
      finish(error);
    }
  }).catch(error => {
    cvPromise = null;
    throw error;
  });

  return cvPromise;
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

self.onmessage = async event => {
  const message = event.data || {};
  if (message.type !== 'detect') return;

  const { jobId, width, height, pixels } = message;
  const startedAt = Date.now();
  let src = null;
  let gray = null;
  let blur = null;
  let edges = null;
  let kernel = null;
  let contours = null;
  let hierarchy = null;

  const sendStatus = text => self.postMessage({ type: 'status', jobId, message: text });

  try {
    sendStatus('Loading the edge detector in the background…');
    const loaded = await loadOpenCV();
    const cv = loaded.cv;

    if (!pixels || !width || !height || pixels.byteLength !== width * height * 4) {
      throw new Error('The preview image could not be read. Please try another photo.');
    }

    sendStatus('Detecting the four photo edges…');

    src = new cv.Mat(height, width, cv.CV_8UC4);
    src.data.set(new Uint8Array(pixels));

    gray = new cv.Mat();
    blur = new cv.Mat();
    edges = new cv.Mat();
    kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    contours = new cv.MatVector();
    hierarchy = new cv.Mat();

    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    cv.Canny(blur, edges, 35, 110);
    cv.dilate(edges, edges, kernel, new cv.Point(-1, -1), 1);
    cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    let best = null;
    let bestArea = 0;
    const imageArea = width * height;
    const contourCount = contours.size();

    for (let i = 0; i < contourCount; i++) {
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

      if (i > 0 && i % 500 === 0) {
        sendStatus(`Checking photo edges… ${Math.round((i / Math.max(1, contourCount)) * 100)}%`);
      }
    }

    self.postMessage({
      type: 'result',
      jobId,
      corners: best,
      contourCount,
      elapsedMs: Date.now() - startedAt
    });
  } catch (error) {
    self.postMessage({
      type: 'error',
      jobId,
      message: error && error.message ? error.message : 'The edge detector could not process this photo.'
    });
  } finally {
    for (const mat of [src, gray, blur, edges, kernel, contours, hierarchy]) {
      if (mat && typeof mat.delete === 'function') {
        try { mat.delete(); } catch (_) {}
      }
    }
  }
};

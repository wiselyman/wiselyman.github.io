'use strict';

function angleDistance(a, b) {
  const difference = Math.abs(a - b) % 180;
  return Math.min(difference, 180 - difference);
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

function lineIntersection(first, second) {
  const a1 = Math.cos(first.theta * Math.PI / 180);
  const b1 = Math.sin(first.theta * Math.PI / 180);
  const a2 = Math.cos(second.theta * Math.PI / 180);
  const b2 = Math.sin(second.theta * Math.PI / 180);
  const determinant = a1 * b2 - a2 * b1;
  if (Math.abs(determinant) < 0.08) return null;

  return {
    x: (first.rho * b2 - second.rho * b1) / determinant,
    y: (a1 * second.rho - a2 * first.rho) / determinant
  };
}

function polygonArea(points) {
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const a = points[i];
    const b = points[(i + 1) % 4];
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) / 2;
}

function isConvex(points) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = points[i];
    const b = points[(i + 1) % 4];
    const c = points[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1) return false;
    const current = Math.sign(cross);
    if (sign && current !== sign) return false;
    sign = current;
  }
  return true;
}

function sideSupport(a, b, magnitude, width, height) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.max(2, Math.ceil(length / 4));
  let supported = 0;

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = Math.round(a.x + (b.x - a.x) * t);
    const y = Math.round(a.y + (b.y - a.y) * t);
    let strongest = 0;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const px = x + dx;
        const py = y + dy;
        if (px < 1 || py < 1 || px >= width - 1 || py >= height - 1) continue;
        strongest = Math.max(strongest, magnitude[py * width + px]);
      }
    }
    if (strongest >= 28) supported++;
  }

  return supported / (steps + 1);
}

function detectPhotoBoundary(pixels, width, height, sendStatus) {
  const pixelCount = width * height;
  const gray = new Uint8Array(pixelCount);
  const magnitude = new Uint8Array(pixelCount);
  const histogram = new Uint32Array(256);

  sendStatus('Analysing photo contrast…');

  for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
    gray[i] = Math.round(
      pixels[p] * 0.299 + pixels[p + 1] * 0.587 + pixels[p + 2] * 0.114
    );
    if (i > 0 && i % 30000 === 0) sendStatus('Grayscale ' + i + '/' + pixelCount);
  }

  sendStatus('Converting pixels to grayscale…');
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      const gx =
        -gray[i - width - 1] + gray[i - width + 1] -
        2 * gray[i - 1] + 2 * gray[i + 1] -
        gray[i + width - 1] + gray[i + width + 1];
      const gy =
        -gray[i - width - 1] - 2 * gray[i - width] - gray[i - width + 1] +
        gray[i + width - 1] + 2 * gray[i + width] + gray[i + width + 1];
      const strength = Math.min(255, (Math.abs(gx) + Math.abs(gy)) >> 3);
      magnitude[i] = strength;
      histogram[strength]++;
    }
  }

  sendStatus('Building the edge map…');

  sendStatus('Gradient map ready. Selecting edge points…');
  let threshold = 30;
  let pointCount = 0;
  for (; threshold < 180; threshold += 8) {
    pointCount = 0;
    for (let value = threshold; value < 256; value++) pointCount += histogram[value];
    if (pointCount <= 18000) break;
  }
  if (pointCount < 120) {
    threshold = 18;
    pointCount = 0;
    for (let value = threshold; value < 256; value++) pointCount += histogram[value];
  }
  if (pointCount < 40) return null;

  sendStatus('Selecting the strongest edge pixels…');
  const sampleStep = Math.max(1, Math.ceil(pointCount / 8000));
  const xs = new Int16Array(Math.ceil(pointCount / sampleStep));
  const ys = new Int16Array(xs.length);
  let seen = 0;
  let stored = 0;

  for (let y = 2; y < height - 2; y++) {
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      if (magnitude[row + x] < threshold) continue;
      if (seen % sampleStep === 0 && stored < xs.length) {
        xs[stored] = x;
        ys[stored] = y;
        stored++;
      }
      seen++;
    }
  }

  sendStatus(`Voting for straight edges using ${stored.toLocaleString()} samples…`);

  const diagonal = Math.ceil(Math.hypot(width, height));
  const rhoCount = diagonal * 2 + 1;
  const accumulator = new Uint32Array(180 * rhoCount);
  const cosines = new Float32Array(180);
  const sines = new Float32Array(180);

  for (let theta = 0; theta < 180; theta++) {
    const radians = theta * Math.PI / 180;
    cosines[theta] = Math.cos(radians);
    sines[theta] = Math.sin(radians);
  }

  for (let p = 0; p < stored; p++) {
    const x = xs[p], y = ys[p];
    for (let theta = 0; theta < 180; theta++) {
      const rho = Math.round(x * cosines[theta] + y * sines[theta]) + diagonal;
      accumulator[theta * rhoCount + rho]++;
    }
  }

  const minVotes = Math.max(24, Math.round(Math.min(width, height) * 0.16));
  sendStatus('Collecting the strongest line candidates…');
  const rawPeaks = [];

  for (let theta = 0; theta < 180; theta++) {
    const base = theta * rhoCount;
    for (let rho = 4; rho < rhoCount - 4; rho++) {
      const votes = accumulator[base + rho];
      if (votes < minVotes) continue;

      let localMaximum = true;
      for (let dt = -2; dt <= 2 && localMaximum; dt++) {
        let neighbourTheta = theta + dt;
        let neighbourRho = rho - diagonal;
        if (neighbourTheta < 0) {
          neighbourTheta += 180;
          neighbourRho = -neighbourRho;
        } else if (neighbourTheta >= 180) {
          neighbourTheta -= 180;
          neighbourRho = -neighbourRho;
        }
        const neighbourBase = neighbourTheta * rhoCount;
        const centre = Math.round(neighbourRho) + diagonal;
        for (let dr = -4; dr <= 4; dr++) {
          const candidateRho = centre + dr;
          if (candidateRho < 0 || candidateRho >= rhoCount) continue;
          if (accumulator[neighbourBase + candidateRho] > votes) {
            localMaximum = false;
            break;
          }
        }
      }

      if (localMaximum) rawPeaks.push({ theta, rho: rho - diagonal, votes });
    }
  }

  rawPeaks.sort((a, b) => b.votes - a.votes);
  const lines = [];

  for (const candidate of rawPeaks) {
    const duplicate = lines.some(line => {
      const difference = Math.abs(candidate.theta - line.theta);
      const alignedRho = difference > 90 ? -candidate.rho : candidate.rho;
      return angleDistance(candidate.theta, line.theta) < 7 &&
        Math.abs(alignedRho - line.rho) < 18;
    });
    if (!duplicate) lines.push(candidate);
    if (lines.length >= 32) break;
  }

  if (lines.length < 4) return null;

  const linePairs = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const first = lines[i];
      const second = lines[j];
      let secondTheta = second.theta;
      let secondRho = second.rho;
      const difference = secondTheta - first.theta;

      if (difference > 90) {
        secondTheta -= 180;
        secondRho = -secondRho;
      } else if (difference < -90) {
        secondTheta += 180;
        secondRho = -secondRho;
      }

      const separation = Math.abs(first.rho - secondRho);
      if (separation < Math.min(width, height) * 0.22 ||
          separation > diagonal * 1.65) continue;

      linePairs.push({
        first,
        second,
        orientation: ((first.theta + secondTheta) / 2 + 180) % 180,
        votes: first.votes + second.votes
      });
    }
  }

  linePairs.sort((a, b) => b.votes - a.votes);
  const pairs = linePairs.slice(0, 80);
  sendStatus('Checking candidate photo rectangles…');

  let best = null;
  let bestScore = 0;
  const imageArea = width * height;

  for (let i = 0; i < pairs.length; i++) {
    const pairA = pairs[i];
    for (let j = i + 1; j < pairs.length; j++) {
      const pairB = pairs[j];
      if (angleDistance(pairA.orientation, pairB.orientation) < 65 ||
          angleDistance(pairA.orientation, pairB.orientation) > 115) continue;

      const used = [
        pairA.first, pairA.second, pairB.first, pairB.second
      ];
      if (new Set(used).size !== 4) continue;

      const intersections = [
        lineIntersection(pairA.first, pairB.first),
        lineIntersection(pairA.first, pairB.second),
        lineIntersection(pairA.second, pairB.second),
        lineIntersection(pairA.second, pairB.first)
      ];
      if (intersections.some(point => !point)) continue;

      const quad = sortQuad(intersections);
      if (!isConvex(quad)) continue;
      if (quad.some(point =>
        point.x < -width * 0.04 || point.x > width * 1.04 ||
        point.y < -height * 0.04 || point.y > height * 1.04
      )) continue;

      const clamped = quad.map(point => ({
        x: Math.max(0, Math.min(width - 1, point.x)),
        y: Math.max(0, Math.min(height - 1, point.y))
      }));
      const area = polygonArea(clamped);
      const areaRatio = area / imageArea;
      if (areaRatio < 0.10 || areaRatio > 0.98) continue;

      const lengths = clamped.map((point, index) => {
        const next = clamped[(index + 1) % 4];
        return Math.hypot(next.x - point.x, next.y - point.y);
      });
      if (lengths.some(length => length < Math.min(width, height) * 0.16)) continue;

      const aspect = Math.max(lengths[0], lengths[1]) /
        Math.max(1, Math.min(lengths[0], lengths[1]));
      if (aspect > 3.8) continue;

      const supports = clamped.map((point, index) =>
        sideSupport(point, clamped[(index + 1) % 4], magnitude, width, height)
      );
      const minimumSupport = Math.min(...supports);
      const averageSupport = supports.reduce((sum, value) => sum + value, 0) / 4;
      if (minimumSupport < 0.12 || averageSupport < 0.24) continue;

      const voteDensity = (pairA.votes + pairB.votes) /
        Math.max(1, lengths.reduce((sum, value) => sum + value, 0));
      const score = (minimumSupport * 0.55 + averageSupport * 0.45) *
        voteDensity * Math.sqrt(areaRatio);

      if (score > bestScore) {
        bestScore = score;
        best = clamped;
      }
    }
  }

  return best;
}

self.onmessage = event => {
  const message = event.data || {};
  if (message.type !== 'detect') return;

  const { jobId, width, height, pixels } = message;
  const startedAt = Date.now();
  const sendStatus = text => self.postMessage({ type: 'status', jobId, message: text });

  try {
    if (!pixels || !width || !height || pixels.byteLength !== width * height * 4) {
      throw new Error('The preview image could not be read. Please try another photo.');
    }

    const corners = detectPhotoBoundary(new Uint8ClampedArray(pixels), width, height, sendStatus);
    self.postMessage({
      type: 'result',
      jobId,
      corners,
      elapsedMs: Date.now() - startedAt
    });
  } catch (error) {
    self.postMessage({
      type: 'error',
      jobId,
      message: error && error.message ? error.message : 'The edge detector could not process this photo.'
    });
  }
};

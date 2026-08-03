// Chroma AI — client-side deconstruction engine.
//
// Everything here runs in the UI thread because it needs <canvas> pixel access,
// which the Figma sandbox cannot do. Implements the PRD's "AI Deconstruction
// Engine": K-Means palette extraction, geometry classification, Sobel-based
// direction, and grain sampling — all locally, no network.

import {
  clamp,
  deltaE2000,
  nameColor,
  rgbToHsl,
  rgbToLab,
  type RGB,
} from "./color";
import type { GradientModel, GradientType, Geometry, MeshBlob, Stop } from "../shared/types";

/** Longest edge we ever analyze. PRD: downsample >4K images to 512px max. */
const MAX_INPUT = 512;
/** Small grid used for spatial/geometry stats — keeps analysis well under budget. */
const GRID = 96;

export interface Cluster {
  color: RGB;
  weight: number; // fraction of pixels 0..1
  cx: number; // spatial centroid, normalized 0..1
  cy: number;
  spread: number; // avg normalized distance of members from (cx,cy)
  pos: number; // mean projected position along the detected axis, 0..1
}

// ---------------------------------------------------------------------------
// Image loading + downsampling
// ---------------------------------------------------------------------------

export async function bytesToImage(bytes: Uint8Array): Promise<HTMLImageElement> {
  // Copy into a fresh ArrayBuffer-backed view so the Blob part type is exact.
  const buf = new Uint8Array(bytes.length);
  buf.set(bytes);
  return blobToImage(new Blob([buf.buffer]));
}

export function blobToImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image"));
    };
    img.src = url;
  });
}

/** Draw the image into a downsampled ImageData, longest edge <= MAX_INPUT. */
export function toImageData(img: HTMLImageElement, maxDim = MAX_INPUT): ImageData {
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

// ---------------------------------------------------------------------------
// K-Means palette extraction
// ---------------------------------------------------------------------------

interface Sample {
  rgb: RGB;
  lab: [number, number, number];
  x: number; // 0..1
  y: number; // 0..1
}

function sampleGrid(data: ImageData): Sample[] {
  const { width, height, data: px } = data;
  const stepX = Math.max(1, Math.floor(width / GRID));
  const stepY = Math.max(1, Math.floor(height / GRID));
  const out: Sample[] = [];
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const i = (y * width + x) * 4;
      if (px[i + 3] < 24) continue; // skip near-transparent pixels
      const rgb = { r: px[i], g: px[i + 1], b: px[i + 2] };
      out.push({ rgb, lab: rgbToLab(rgb), x: x / (width - 1 || 1), y: y / (height - 1 || 1) });
    }
  }
  return out;
}

/** Weighted k-means in Lab space (perceptually uniform). */
function kmeans(samples: Sample[], k: number, iterations = 12): number[][] {
  // Seed with k-means++ for stable palettes.
  const centers: number[][] = [labOf(samples[0])];
  while (centers.length < k) {
    let best = samples[0];
    let bestD = -1;
    for (const s of samples) {
      const d = Math.min(...centers.map((c) => labDist(labOf(s), c)));
      if (d > bestD) {
        bestD = d;
        best = s;
      }
    }
    centers.push(labOf(best));
  }

  for (let it = 0; it < iterations; it++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (const s of samples) {
      let bi = 0;
      let bd = Infinity;
      const l = labOf(s);
      for (let c = 0; c < centers.length; c++) {
        const d = labDist(l, centers[c]);
        if (d < bd) {
          bd = d;
          bi = c;
        }
      }
      sums[bi][0] += l[0];
      sums[bi][1] += l[1];
      sums[bi][2] += l[2];
      sums[bi][3] += 1;
    }
    for (let c = 0; c < centers.length; c++) {
      if (sums[c][3] > 0) {
        centers[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]];
      }
    }
  }
  return centers;
}

const labOf = (s: Sample) => s.lab;
const labDist = (a: number[], b: number[]) =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

// ---------------------------------------------------------------------------
// Geometry classification (Sobel direction + radial/angular correlation)
// ---------------------------------------------------------------------------

interface Geo {
  geometry: Geometry;
  type: GradientType;
  angle: number;
  /** projector: maps a sample position to axis coordinate 0..1 (pre-normalized) */
  project: (s: Sample) => number;
}

function luminanceField(data: ImageData): { L: number[]; w: number; h: number } {
  const scale = Math.min(1, GRID / Math.max(data.width, data.height));
  const w = Math.max(2, Math.round(data.width * scale));
  const h = Math.max(2, Math.round(data.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const src = imageDataToCanvas(data);
  ctx.drawImage(src, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const L: number[] = new Array(w * h);
  for (let i = 0; i < w * h; i++) {
    L[i] = 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2];
  }
  return { L, w, h };
}

function imageDataToCanvas(data: ImageData): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = data.width;
  c.height = data.height;
  c.getContext("2d")!.putImageData(data, 0, 0);
  return c;
}

function classify(data: ImageData, samples: Sample[]): Geo {
  const { L, w, h } = luminanceField(data);

  // --- Sobel: accumulate a weighted mean gradient vector + directional consistency
  let sumGx = 0;
  let sumGy = 0;
  let sumMag = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gx =
        -L[idx(x - 1, y - 1, w)] - 2 * L[idx(x - 1, y, w)] - L[idx(x - 1, y + 1, w)] +
        L[idx(x + 1, y - 1, w)] + 2 * L[idx(x + 1, y, w)] + L[idx(x + 1, y + 1, w)];
      const gy =
        -L[idx(x - 1, y - 1, w)] - 2 * L[idx(x, y - 1, w)] - L[idx(x + 1, y - 1, w)] +
        L[idx(x - 1, y + 1, w)] + 2 * L[idx(x, y + 1, w)] + L[idx(x + 1, y + 1, w)];
      const mag = Math.hypot(gx, gy);
      sumGx += gx;
      sumGy += gy;
      sumMag += mag;
    }
  }
  const meanMag = Math.hypot(sumGx, sumGy);
  // Consistency: 1 => every edge points the same way (pure linear); ~0 => chaotic.
  const consistency = sumMag > 1e-3 ? meanMag / sumMag : 0;
  const angle = normalizeAngle((Math.atan2(sumGy, sumGx) * 180) / Math.PI);

  // --- radial & angular correlation about the brightness centroid
  const { cx, cy } = brightnessCentroid(L, w, h);
  const radial = correlation(samples, (s) => Math.hypot(s.x - cx, s.y - cy));
  const angular = correlation(samples, (s) => (Math.atan2(s.y - cy, s.x - cx) + Math.PI) / (2 * Math.PI));

  // --- overall perceptual spread; near-zero => solid color
  const spread = perceptualSpread(samples);
  if (spread < 0.5) {
    return { geometry: "solid", type: "GRADIENT_LINEAR", angle: 0, project: () => 0 };
  }

  const dir = { x: Math.cos((angle * Math.PI) / 180), y: Math.sin((angle * Math.PI) / 180) };
  const projectLinear = (s: Sample) => (s.x - 0.5) * dir.x + (s.y - 0.5) * dir.y + 0.5;
  const projectRadial = (s: Sample) => clamp(Math.hypot(s.x - cx, s.y - cy) / 0.7071, 0, 1);
  const projectAngular = (s: Sample) =>
    (Math.atan2(s.y - cy, s.x - cx) + Math.PI) / (2 * Math.PI);

  if (consistency > 0.45 && consistency >= radial) {
    return { geometry: "linear", type: "GRADIENT_LINEAR", angle, project: projectLinear };
  }
  if (radial > 0.55 && radial >= angular) {
    return { geometry: "radial", type: "GRADIENT_RADIAL", angle: 0, project: projectRadial };
  }
  if (angular > 0.5) {
    return { geometry: "angular", type: "GRADIENT_ANGULAR", angle, project: projectAngular };
  }
  // Multi-directional, no single axis dominates → organic mesh.
  return { geometry: "mesh", type: "GRADIENT_LINEAR", angle, project: projectLinear };
}

const idx = (x: number, y: number, w: number) => y * w + x;

function normalizeAngle(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function brightnessCentroid(L: number[], w: number, h: number) {
  let sx = 0;
  let sy = 0;
  let s = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = L[idx(x, y, w)];
      sx += x * l;
      sy += y * l;
      s += l;
    }
  }
  return s > 0 ? { cx: sx / s / (w - 1), cy: sy / s / (h - 1) } : { cx: 0.5, cy: 0.5 };
}

/** |Pearson correlation| between a scalar field over samples and luminance. */
function correlation(samples: Sample[], f: (s: Sample) => number): number {
  const n = samples.length;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const s of samples) {
    const x = f(s);
    const y = s.lab[0]; // L*
    sx += x;
    sy += y;
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
  }
  const cov = sxy / n - (sx / n) * (sy / n);
  const vx = sxx / n - (sx / n) ** 2;
  const vy = syy / n - (sy / n) ** 2;
  const denom = Math.sqrt(vx * vy);
  return denom > 1e-6 ? Math.abs(cov / denom) : 0;
}

/** Mean ΔE2000 of samples from the overall mean color — a solid-color detector. */
function perceptualSpread(samples: Sample[]): number {
  const mean = samples.reduce(
    (acc, s) => ({ r: acc.r + s.rgb.r, g: acc.g + s.rgb.g, b: acc.b + s.rgb.b }),
    { r: 0, g: 0, b: 0 },
  );
  const n = samples.length;
  const avg: RGB = { r: mean.r / n, g: mean.g / n, b: mean.b / n };
  let sum = 0;
  const stride = Math.max(1, Math.floor(n / 400));
  let count = 0;
  for (let i = 0; i < n; i += stride) {
    sum += deltaE2000(samples[i].rgb, avg);
    count++;
  }
  return sum / count;
}

// ---------------------------------------------------------------------------
// Noise / grain sampling
// ---------------------------------------------------------------------------

/** Estimate high-frequency grain as a 0..25% density, per the PRD range. */
function estimateGrain(data: ImageData): number {
  const { width: w, height: h, data: px } = data;
  let energy = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const i = (y * w + x) * 4;
      const lap =
        4 * px[i] -
        px[i - 4] -
        px[i + 4] -
        px[(y - 1) * w * 4 + x * 4] -
        px[(y + 1) * w * 4 + x * 4];
      energy += Math.abs(lap);
      count++;
    }
  }
  const avg = count > 0 ? energy / count : 0;
  return clamp((avg / 40) * 25, 0, 25);
}

// ---------------------------------------------------------------------------
// Assemble clusters (spatial stats + projected positions)
// ---------------------------------------------------------------------------

function assembleClusters(samples: Sample[], centers: number[][], geo: Geo): Cluster[] {
  const acc = centers.map(() => ({
    r: 0,
    g: 0,
    b: 0,
    n: 0,
    sx: 0,
    sy: 0,
    pos: 0,
  }));
  for (const s of samples) {
    let bi = 0;
    let bd = Infinity;
    for (let c = 0; c < centers.length; c++) {
      const d = labDist(s.lab, centers[c]);
      if (d < bd) {
        bd = d;
        bi = c;
      }
    }
    const a = acc[bi];
    a.r += s.rgb.r;
    a.g += s.rgb.g;
    a.b += s.rgb.b;
    a.sx += s.x;
    a.sy += s.y;
    a.pos += clamp(geo.project(s), 0, 1);
    a.n += 1;
  }

  let clusters: Cluster[] = acc
    .filter((a) => a.n > 0)
    .map((a) => ({
      color: { r: a.r / a.n, g: a.g / a.n, b: a.b / a.n },
      weight: a.n / samples.length,
      cx: a.sx / a.n,
      cy: a.sy / a.n,
      pos: a.pos / a.n,
      spread: 0,
    }));

  // second pass: spatial spread of each cluster (for mesh blob radius)
  const spreadAcc = clusters.map(() => ({ d: 0, n: 0 }));
  for (const s of samples) {
    let bi = 0;
    let bd = Infinity;
    clusters.forEach((c, ci) => {
      const d = (s.rgb.r - c.color.r) ** 2 + (s.rgb.g - c.color.g) ** 2 + (s.rgb.b - c.color.b) ** 2;
      if (d < bd) {
        bd = d;
        bi = ci;
      }
    });
    spreadAcc[bi].d += Math.hypot(s.x - clusters[bi].cx, s.y - clusters[bi].cy);
    spreadAcc[bi].n += 1;
  }
  clusters = clusters.map((c, i) => ({
    ...c,
    spread: spreadAcc[i].n > 0 ? spreadAcc[i].d / spreadAcc[i].n : 0.2,
  }));

  // Merge perceptually-identical clusters (ΔE < 3) so we don't emit dupes.
  clusters = mergeSimilar(clusters);
  return clusters;
}

function mergeSimilar(clusters: Cluster[]): Cluster[] {
  const out: Cluster[] = [];
  for (const c of clusters.sort((a, b) => b.weight - a.weight)) {
    const near = out.find((o) => deltaE2000(o.color, c.color) < 3);
    if (near) {
      const total = near.weight + c.weight;
      near.color = {
        r: (near.color.r * near.weight + c.color.r * c.weight) / total,
        g: (near.color.g * near.weight + c.color.g * c.weight) / total,
        b: (near.color.b * near.weight + c.color.b * c.weight) / total,
      };
      near.weight = total;
    } else {
      out.push({ ...c });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function analyze(img: HTMLImageElement): GradientModel {
  const data = toImageData(img);
  const samples = sampleGrid(data);
  if (samples.length === 0) {
    return solidFallback({ r: 128, g: 128, b: 128 });
  }

  const geo = classify(data, samples);

  if (geo.geometry === "solid") {
    const avg = averageColor(samples);
    return solidFallback(avg);
  }

  // Choose k adaptively: more clusters for mesh, fewer for clean linear ramps.
  const k = geo.geometry === "mesh" ? 6 : 5;
  const centers = kmeans(samples, Math.min(k, Math.max(2, samples.length)));
  const clusters = assembleClusters(samples, centers, geo);

  const stops = buildStops(clusters);
  const blobs = buildBlobs(clusters);
  const grain = estimateGrain(data);

  return {
    geometry: geo.geometry,
    type: geo.type,
    angle: Math.round(geo.angle),
    stops,
    blobs,
    grain: Math.round(grain * 10) / 10,
    blur: meshBlur(clusters),
    suggestedName: suggestName(stops, geo.geometry),
  };
}

function averageColor(samples: Sample[]): RGB {
  const n = samples.length;
  const s = samples.reduce(
    (a, x) => ({ r: a.r + x.rgb.r, g: a.g + x.rgb.g, b: a.b + x.rgb.b }),
    { r: 0, g: 0, b: 0 },
  );
  return { r: s.r / n, g: s.g / n, b: s.b / n };
}

function solidFallback(color: RGB): GradientModel {
  const stop: Stop = { position: 0, color: { r: color.r / 255, g: color.g / 255, b: color.b / 255, a: 1 } };
  const stop2: Stop = { ...stop, position: 1 };
  return {
    geometry: "solid",
    type: "GRADIENT_LINEAR",
    angle: 0,
    stops: [stop, stop2],
    blobs: [],
    grain: 0,
    blur: 0,
    suggestedName: `Solid/${nameColor(color)}`,
  };
}

function buildStops(clusters: Cluster[]): Stop[] {
  const sorted = clusters
    .filter((c) => c.weight > 0.02) // drop trivial specks
    .sort((a, b) => a.pos - b.pos)
    .slice(0, 8); // PRD: up to 8 dominant color nodes

  if (sorted.length === 1) sorted.push(sorted[0]);
  const n = sorted.length;
  return sorted.map((c, i) => ({
    // spread stops evenly by rank while nudging toward measured positions
    position: n === 1 ? 0 : clamp((i / (n - 1)) * 0.5 + c.pos * 0.5, 0, 1),
    color: { r: c.color.r / 255, g: c.color.g / 255, b: c.color.b / 255, a: 1 },
  })).sort((a, b) => a.position - b.position);
}

function buildBlobs(clusters: Cluster[]): MeshBlob[] {
  return clusters
    .filter((c) => c.weight > 0.03)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 6) // PRD edge case: cap mesh nodes at 6
    .map((c) => ({
      cx: c.cx,
      cy: c.cy,
      radius: clamp(0.25 + c.spread * 0.9, 0.18, 0.6),
      color: { r: c.color.r / 255, g: c.color.g / 255, b: c.color.b / 255, a: 0.9 },
      blur: clamp(40 + c.spread * 200, 30, 120),
    }));
}

function meshBlur(clusters: Cluster[]): number {
  const avgSpread = clusters.reduce((a, c) => a + c.spread, 0) / (clusters.length || 1);
  return Math.round(clamp(40 + avgSpread * 160, 30, 120));
}

function suggestName(stops: Stop[], geometry: Geometry): string {
  const picks = stops.length <= 2 ? stops : [stops[0], stops[Math.floor(stops.length / 2)], stops[stops.length - 1]];
  const names: string[] = [];
  for (const s of picks) {
    const rgb: RGB = { r: s.color.r * 255, g: s.color.g * 255, b: s.color.b * 255 };
    const name = nameColor(rgb);
    if (!names.includes(name)) names.push(name);
  }
  const glow = geometry === "mesh" || geometry === "radial";
  return `Gradient/${names.join("-")}${glow ? "-Glow" : ""}`;
}

export { rgbToHsl };

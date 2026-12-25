import type { RoiSample } from "@/lib/crt-engine";
 
/** Share of the visible frame (the round loupe) that the ring measures. */
export const ROI_FRACTION = 0.42;
 
const SAMPLE = 36;
 
function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance =
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}
 
function trimmedMean(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const from = Math.floor(sorted.length * 0.12);
  const to = Math.max(from + 1, Math.ceil(sorted.length * 0.88));
  let sum = 0;
  let count = 0;
  for (let i = from; i < to; i += 1) {
    sum += sorted[i] ?? 0;
    count += 1;
  }
  return count ? sum / count : 0;
}
 
export function summarizeRoi(data: Uint8ClampedArray, size: number): RoiSample | null {
  const radius = size / 2;
  const reds: number[] = [];
  const greens: number[] = [];
  const blues: number[] = [];
  const lumas: number[] = [];
 
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = x + 0.5 - radius;
      const dy = y + 0.5 - radius;
      if (dx * dx + dy * dy > radius * radius) continue;
      const index = (y * size + x) * 4;
      const r = data[index] ?? 0;
      const g = data[index + 1] ?? 0;
      const b = data[index + 2] ?? 0;
      reds.push(r);
      greens.push(g);
      blues.push(b);
      lumas.push(0.2126 * r + 0.7152 * g + 0.0722 * b);
    }
  }
 
  if (reds.length < 20) return null;
  const uniformity = Math.max(0, Math.min(1, 1 - stdev(lumas) / 48));
  return {
    r: trimmedMean(reds),
    g: trimmedMean(greens),
    b: trimmedMean(blues),
    uniformity,
  };
}
 
function visibleSource(video: HTMLVideoElement): { sx: number; sy: number; sw: number; sh: number } | null {
  const frameWidth = video.videoWidth;
  const frameHeight = video.videoHeight;
  const viewWidth = video.clientWidth;
  const viewHeight = video.clientHeight;
  if (!frameWidth || !frameHeight || !viewWidth || !viewHeight) return null;
 
  const frameAspect = frameWidth / frameHeight;
  const viewAspect = viewWidth / viewHeight;
  if (frameAspect > viewAspect) {
    const sh = frameHeight;
    const sw = frameHeight * viewAspect;
    return { sx: (frameWidth - sw) / 2, sy: 0, sw, sh };
  }
  const sw = frameWidth;
  const sh = frameWidth / viewAspect;
  return { sx: 0, sy: (frameHeight - sh) / 2, sw, sh };
}
 
/** Sample the same circle the loupe ring draws, after object-fit: cover cropping. */
export function sampleVideoFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  spot: { x: number; y: number } = { x: 0.5, y: 0.5 },
): RoiSample | null {
  if (video.readyState < 2) return null;
  const source = visibleSource(video);
  if (!source) return null;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
 
  const diameter = ROI_FRACTION * Math.min(source.sw, source.sh);
  const sx = source.sx + source.sw * spot.x - diameter / 2;
  const sy = source.sy + source.sh * spot.y - diameter / 2;
  if (canvas.width !== SAMPLE || canvas.height !== SAMPLE) {
    canvas.width = SAMPLE;
    canvas.height = SAMPLE;
  }
  context.drawImage(video, sx, sy, diameter, diameter, 0, 0, SAMPLE, SAMPLE);
  return summarizeRoi(context.getImageData(0, 0, SAMPLE, SAMPLE).data, SAMPLE);
}

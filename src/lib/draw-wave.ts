export function drawWave(
  canvas: HTMLCanvasElement,
  series: { t: number; redness: number }[],
  baseline: number | null,
) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width < 2 || height < 2) return;
 
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.floor(width * dpr);
  const pixelHeight = Math.floor(height * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
 
  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);
  if (series.length < 2) return;
 
  const end = series[series.length - 1]!.t;
  const start = end - 8000;
  const points = series.filter((point) => point.t >= start);
  if (points.length < 2) return;
 
  let min = points[0]!.redness;
  let max = min;
  for (const point of points) {
    if (point.redness < min) min = point.redness;
    if (point.redness > max) max = point.redness;
  }
  if (baseline != null) {
    min = Math.min(min, baseline);
    max = Math.max(max, baseline);
  }
  if (max - min < 6) {
    const mid = (max + min) / 2;
    min = mid - 3;
    max = mid + 3;
  } else {
    const pad = (max - min) * 0.18;
    min -= pad;
    max += pad;
  }
 
  const span = Math.max(0.001, max - min);
  const xOf = (t: number) => ((t - start) / 8000) * width;
  const yOf = (value: number) => height - ((value - min) / span) * (height - 8) - 4;
 
  if (baseline != null) {
    context.save();
    context.strokeStyle = "rgba(163, 174, 166, 0.55)";
    context.setLineDash([3, 4]);
    context.beginPath();
    context.moveTo(0, yOf(baseline));
    context.lineTo(width, yOf(baseline));
    context.stroke();
    context.restore();
  }
 
  const trace = () => {
    context.beginPath();
    points.forEach((point, index) => {
      const x = xOf(point.t);
      const y = yOf(point.redness);
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
  };
 
  trace();
  context.lineTo(xOf(points[points.length - 1]!.t), height);
  context.lineTo(xOf(points[0]!.t), height);
  context.closePath();
  context.fillStyle = "rgba(225, 91, 72, 0.16)";
  context.fill();
 
  trace();
  context.strokeStyle = "#e15b48";
  context.lineWidth = 2;
  context.lineJoin = "round";
  context.lineCap = "round";
  context.stroke();
}

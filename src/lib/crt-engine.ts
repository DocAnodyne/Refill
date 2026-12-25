export type Phase =
  | "aiming"
  | "calibrating"
  | "ready"
  | "pressing"
  | "blanched"
  | "refilling"
  | "done"
  | "weak"
  | "inconclusive";
 
export type RoiSample = {
  r: number;
  g: number;
  b: number;
  /** 0–1. 1 means the ring is one even color. */
  uniformity: number;
};
 
export type Band = "usual" | "slow" | "delayed";
 
export type CrtResult = {
  seconds: number;
  band: Band;
  confidence: "high" | "low";
  manual: boolean;
};
 
export type CrtSnapshot = {
  phase: Phase;
  redness: number;
  luma: number;
  baseline: number | null;
  nadir: number | null;
  elapsed: number | null;
  result: CrtResult | null;
  message: string;
  light: "ok" | "dark" | "bright";
  assist: "none" | "release" | "returned";
};
 
export const BAND_LABEL: Record<Band, string> = {
  usual: "Usual",
  slow: "Slower",
  delayed: "Delayed",
};
 
const EMA = 0.38;
const CAL_MIN_MS = 900;
const STABLE_RED = 1.15;
const STABLE_LUMA = 14;
const MIN_UNIFORMITY = 0.12;
const BLANCH_HOLD_MS = 260;
const RELEASE_HOLD_MS = 110;
const RECOVER_HOLD_MS = 140;
const RECOVER_FRAC = 0.9;
const ARM_TIMEOUT_MS = 16000;
const REFILL_TIMEOUT_MS = 10000;
const FLOOR = 0.28;
 
type Baseline = { redness: number; luma: number; noise: number };
 
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}
 
function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance =
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}
 
/** Red-versus-green balance, scaled so a pink nail sits well above a pale one. */
export function rednessOf(r: number, g: number, b: number): number {
  const sum = r + g + b;
  if (sum < 1) return 0;
  return ((r - g) / sum) * 100;
}
 
export function lumaOf(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
 
export function bandFor(seconds: number): Band {
  if (seconds < 2) return "usual";
  if (seconds < 3) return "slow";
  return "delayed";
}
 
const BAND_PHRASE: Record<Band, string> = {
  usual: "in the usual range for adults",
  slow: "slower than the usual adult range",
  delayed: "delayed past the usual adult range",
};
 
export function demoSample(elapsedMs: number): RoiSample {
  const rest = { r: 208, g: 142, b: 132 };
  const pale = { r: 226, g: 216, b: 208 };
  const mix = (from: typeof rest, to: typeof rest, amount: number) => {
    const k = Math.min(1, Math.max(0, amount));
    return {
      r: from.r + (to.r - from.r) * k,
      g: from.g + (to.g - from.g) * k,
      b: from.b + (to.b - from.b) * k,
    };
  };
 
  let color = rest;
  if (elapsedMs < 1400) color = rest;
  else if (elapsedMs < 2000) color = mix(rest, pale, (elapsedMs - 1400) / 600);
  else if (elapsedMs < 2800) color = pale;
  else if (elapsedMs < 4500) color = mix(pale, rest, (elapsedMs - 2800) / 1700);
  else color = rest;
 
  const wobble = Math.sin(elapsedMs * 0.031) * 0.8;
  return {
    r: color.r + wobble,
    g: color.g + wobble * 0.35,
    b: color.b + wobble * 0.2,
    uniformity: 0.9,
  };
}
 
export function createCrtEngine() {
  let phase: Phase = "aiming";
  let emaRed: number | null = null;
  let emaLuma: number | null = null;
  let cal: { t: number; redness: number; luma: number }[] = [];
  let calBegan = -1;
  let lastGood = 0;
  let baseline: Baseline | null = null;
  let readyAt = 0;
  let paleSince: number | null = null;
  let nadir = 0;
  let nadirAt = 0;
  let haveNadir = false;
  let releaseSince: number | null = null;
  let t0: number | null = null;
  let recoverSince: number | null = null;
  let frozenElapsed: number | null = null;
  let result: CrtResult | null = null;
  let reversals = 0;
  let prevRed = 0;
  let manualClock = false;
  let weakSignal = false;
  let holdIssue: "dark" | "bright" | "glare" | "move" | null = null;
  const series: { t: number; redness: number }[] = [];
  /** Frames collected after the user taps a spot; null when no tap is pending. */
  let pick: { redness: number; luma: number }[] | null = null;
 
  function gate(): number {
    if (!baseline) return 3;
    return Math.max(1.55, baseline.redness * 0.32, baseline.noise * 3.6);
  }
 
  function clearSeries() {
    series.splice(0, series.length);
  }
 
  function resetMeasure() {
    cal = [];
    calBegan = -1;
    lastGood = 0;
    baseline = null;
    paleSince = null;
    haveNadir = false;
    releaseSince = null;
    t0 = null;
    recoverSince = null;
    frozenElapsed = null;
    result = null;
    reversals = 0;
    manualClock = false;
    weakSignal = false;
    holdIssue = null;
    pick = null;
    clearSeries();
  }
 
  function finish(at: number, manual: boolean) {
    if (t0 == null || !baseline) return;
    const seconds = Math.max(0, (at - t0) / 1000);
    const span = baseline.redness - nadir;
    const confidence: CrtResult["confidence"] =
      !manual && !weakSignal && span >= gate() * 1.25 && reversals < 5 ? "high" : "low";
    result = { seconds, band: bandFor(seconds), confidence, manual };
    frozenElapsed = seconds;
    phase = "done";
  }
 
  function messageFor(): string {
    if (phase === "calibrating") {
      if (holdIssue === "dark")
        return "Too dark to read the nail. Add light, or turn on the torch.";
      if (holdIssue === "bright" || holdIssue === "glare")
        return "That spot is blown out. Tilt the nail slightly off the light.";
      if (holdIssue === "move") return "Hold still so the resting color can settle.";
      return "Hold still. Learning the resting color. Or tap the nail bed to set it now.";
    }
 
    switch (phase) {
      case "aiming":
        return "Tap the nail bed to take its color, or press Begin.";
      case "ready":
        return "Press the nail bed until the skin pales.";
      case "pressing":
        return "Keep pressing. The color is starting to leave.";
      case "blanched":
        return "Pale enough. Let go in one clean motion.";
      case "refilling":
        return manualClock && weakSignal
          ? "Timer running. Tap when the color looks restored."
          : "Watching the color come back.";
      case "done": {
        if (!result) return "Timed.";
        const seconds = result.seconds.toFixed(1);
        if (result.manual) return `${seconds} seconds, marked by hand.`;
        const phrase = BAND_PHRASE[result.band];
        if (result.confidence === "low") {
          return `${seconds} seconds, ${phrase}. The shift was muddy — a firmer press in even light reads more clearly.`;
        }
        return `${seconds} seconds, ${phrase}. Counted from the palest point until the color returned.`;
      }
      case "weak":
        return "The nail did not pale enough to time. Press more firmly, in warmer light.";
      case "inconclusive":
        return "The color had not returned after 10 seconds, so this pass is unclear.";
      default:
        return "";
    }
  }
 
  function snapshot(t: number): CrtSnapshot {
    const luma = emaLuma ?? 0;
    const light: CrtSnapshot["light"] = luma < 42 ? "dark" : luma > 232 ? "bright" : "ok";
    let elapsed: number | null = null;
    if ((phase === "done" || phase === "inconclusive") && result) elapsed = result.seconds;
    else if (phase === "refilling" && t0 != null) {
      elapsed = frozenElapsed ?? (t - t0) / 1000;
    }
    let assist: CrtSnapshot["assist"] = "none";
    if (phase === "ready" || phase === "pressing" || phase === "blanched") assist = "release";
    else if (phase === "refilling") assist = "returned";
 
    return {
      phase,
      redness: emaRed ?? 0,
      luma,
      baseline: baseline?.redness ?? null,
      nadir: haveNadir ? nadir : null,
      elapsed,
      result,
      message: messageFor(),
      light,
      assist,
    };
  }
 
  return {
    series,
    start() {
      resetMeasure();
      phase = "calibrating";
    },
    /** Take the resting color from the spot just tapped, without waiting for it to settle. */
    pickColor() {
      resetMeasure();
      emaRed = null;
      emaLuma = null;
      pick = [];
      phase = "calibrating";
    },
    cancel() {
      resetMeasure();
      phase = "aiming";
    },
    mark(t: number) {
      if (phase === "ready" || phase === "pressing" || phase === "blanched") {
        if (!haveNadir) {
          nadir = emaRed ?? 0;
          nadirAt = t;
          haveNadir = true;
        }
        const span = baseline ? baseline.redness - nadir : 0;
        weakSignal = !baseline || span < gate() * 0.85;
        manualClock = true;
        t0 = t;
        recoverSince = null;
        frozenElapsed = null;
        reversals = 0;
        prevRed = emaRed ?? nadir;
        phase = "refilling";
        return;
      }
      if (phase === "refilling") finish(t, true);
    },
    push(sample: RoiSample, t: number): CrtSnapshot {
      const rawRed = rednessOf(sample.r, sample.g, sample.b);
      const rawLuma = lumaOf(sample.r, sample.g, sample.b);
      emaRed = emaRed == null ? rawRed : emaRed + EMA * (rawRed - emaRed);
      emaLuma = emaLuma == null ? rawLuma : emaLuma + EMA * (rawLuma - emaLuma);
      const red = emaRed;
      const luma = emaLuma;
 
      if (phase !== "aiming") {
        series.push({ t, redness: red });
        const cutoff = t - 10000;
        while (series.length > 2 && series[0]!.t < cutoff) series.shift();
      }
 
      if (
        phase === "aiming" ||
        phase === "done" ||
        phase === "weak" ||
        phase === "inconclusive"
      ) {
        return snapshot(t);
      }
 
      if (phase === "calibrating" && pick) {
        if (luma < 42 || luma > 232) {
          holdIssue = luma < 42 ? "dark" : "bright";
          pick = [];
          return snapshot(t);
        }
        holdIssue = null;
        pick.push({ redness: rawRed, luma: rawLuma });
        if (pick.length >= 6) {
          const reds = pick.map((point) => point.redness);
          baseline = {
            redness: median(reds),
            luma: median(pick.map((point) => point.luma)),
            noise: stdev(reds),
          };
          pick = null;
          readyAt = t;
          phase = "ready";
        }
        return snapshot(t);
      }

      if (phase === "calibrating") {
        if (calBegan < 0) calBegan = t;
        const lightOk = luma >= 42 && luma <= 232;
        const even = sample.uniformity >= MIN_UNIFORMITY;
        if (!lightOk || !even) {
          if (!lightOk) holdIssue = luma < 42 ? "dark" : "bright";
          else holdIssue = luma > 190 ? "glare" : "move";
          if (!lightOk && lastGood && t - lastGood > 500) cal = [];
          return snapshot(t);
        }
        holdIssue = null;
        lastGood = t;
        cal.push({ t, redness: red, luma });
        const windowStart = t - CAL_MIN_MS;
        while (cal.length && cal[0]!.t < windowStart) cal.shift();
        const span = cal.length > 1 ? t - cal[0]!.t : 0;
        const loosen = t - calBegan > 3500 ? 1.85 : 1;
        const force = t - calBegan > 7000 && cal.length >= 12;
        if ((span >= CAL_MIN_MS - 50 && cal.length >= 12) || force) {
          const reds = cal.map((point) => point.redness);
          const lumas = cal.map((point) => point.luma);
          const noise = stdev(reds);
          const lumaNoise = stdev(lumas);
          if (
            force ||
            (noise <= STABLE_RED * loosen && lumaNoise <= STABLE_LUMA * loosen)
          ) {
            baseline = { redness: median(reds), luma: median(lumas), noise };
            readyAt = t;
            paleSince = null;
            phase = "ready";
          }
        }
        return snapshot(t);
      }
 
      if (!baseline) return snapshot(t);
 
      const drop = baseline.redness - red;
      const limit = gate();
 
      if (phase === "ready" || phase === "pressing") {
        if (t - readyAt > ARM_TIMEOUT_MS && drop < limit) {
          phase = "weak";
          return snapshot(t);
        }
        if (drop > limit * 0.4) {
          if (phase !== "pressing") {
            phase = "pressing";
            nadir = red;
            nadirAt = t;
            haveNadir = true;
          }
        } else if (phase === "pressing" && drop < limit * 0.22) {
          phase = "ready";
          paleSince = null;
          haveNadir = false;
        }
        if (drop > limit) {
          if (paleSince == null) paleSince = t;
          if (t - paleSince >= BLANCH_HOLD_MS) phase = "blanched";
        } else {
          paleSince = null;
        }
      }
 
      if ((phase === "pressing" || phase === "blanched") && haveNadir) {
        if (red <= nadir + FLOOR) {
          if (red < nadir) nadir = red;
          nadirAt = t;
        }
      }
 
      if (phase === "blanched") {
        const span = baseline.redness - nadir;
        const delta = Math.max(0.65, span * 0.08);
        if (red > nadir + delta) {
          if (releaseSince == null) releaseSince = t;
          if (t - releaseSince >= RELEASE_HOLD_MS) {
            if (span < limit * 0.85) {
              phase = "weak";
              return snapshot(t);
            }
            weakSignal = false;
            manualClock = false;
            t0 = nadirAt;
            recoverSince = null;
            frozenElapsed = null;
            reversals = 0;
            prevRed = red;
            phase = "refilling";
          }
        } else {
          releaseSince = null;
        }
      }
 
      if (phase === "refilling" && t0 != null && baseline) {
        if (red + 0.45 < prevRed) reversals += 1;
        prevRed = red;
        const span = baseline.redness - nadir;
        const fraction = span > 0.3 ? (red - nadir) / span : 0;
        if (t - t0 > REFILL_TIMEOUT_MS) {
          result = {
            seconds: (t - t0) / 1000,
            band: "delayed",
            confidence: "low",
            manual: manualClock,
          };
          phase = "inconclusive";
          return snapshot(t);
        }
        const canAuto = !(manualClock && span < limit * 0.85);
        if (canAuto && fraction >= RECOVER_FRAC && t - t0 >= 120) {
          if (recoverSince == null) recoverSince = t;
          frozenElapsed = (recoverSince - t0) / 1000;
          if (t - recoverSince >= RECOVER_HOLD_MS) finish(recoverSince, false);
        } else {
          recoverSince = null;
          frozenElapsed = null;
        }
      }
 
      return snapshot(t);
    },
  };
}
 
export type CrtEngine = ReturnType<typeof createCrtEngine>;

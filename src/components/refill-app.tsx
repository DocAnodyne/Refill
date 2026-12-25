import { useEffect, useRef, useState, type RefObject } from "react";
import {
  Camera,
  Flashlight,
  SwitchCamera,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  BAND_LABEL,
  createCrtEngine,
  demoSample,
  type Band,
  type CrtEngine,
  type CrtSnapshot,
  type Phase,
  type RoiSample,
} from "@/lib/crt-engine";
import { drawWave } from "@/lib/draw-wave";
import { downloadRefillLog } from "@/lib/excel";
import { clearHistory, loadHistory, loadPatientId, saveReading, storePatientId, updatePatientId, type SavedReading } from "@/lib/history";
import { ROI_FRACTION, sampleVideoFrame } from "@/lib/roi";
 
type Mode = "intro" | "live" | "demo";
type Facing = "user" | "environment";
 
const INITIAL: CrtSnapshot = {
  phase: "aiming",
  redness: 0,
  luma: 0,
  baseline: null,
  nadir: null,
  elapsed: null,
  result: null,
  message: "Tap the nail bed to take its color, or press Begin.",
  light: "ok",
  assist: "none",
};
 
const KICKER: Record<Phase, string> = {
  aiming: "Ready",
  calibrating: "Calibrating",
  ready: "Press",
  pressing: "Pressing",
  blanched: "Release",
  refilling: "Returning",
  done: "Result",
  weak: "Try again",
  inconclusive: "Unclear",
};
 
const CENTER = { x: 0.5, y: 0.5 };

const primaryBtn =
  "inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-coral px-5 text-base font-medium text-on-coral transition-transform duration-150 active:scale-95 disabled:opacity-40";
const ghostBtn =
  "inline-flex h-12 w-full items-center justify-center gap-2 rounded-full border border-line bg-transparent px-5 text-base font-medium text-fg transition-transform duration-150 active:scale-95 disabled:opacity-40";
const textBtn =
  "inline-flex min-h-11 items-center justify-center px-2 text-sm font-medium text-muted underline decoration-line underline-offset-4";
const iconBtn =
  "inline-flex size-11 items-center justify-center rounded-full border border-line bg-surface text-fg";
 
export function RefillApp() {
  const [mode, setMode] = useState<Mode>("intro");
  const [ui, setUi] = useState<CrtSnapshot>(INITIAL);
  const [history, setHistory] = useState<SavedReading[]>([]);
  const [patientId, setPatientId] = useState("");
  const [camError, setCamError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [engineReady, setEngineReady] = useState(false);
  const [facing, setFacing] = useState<Facing>("user");
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [torchOn, setTorchOn] = useState(false);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
 
  const videoRef = useRef<HTMLVideoElement>(null);
  const waveRef = useRef<HTMLCanvasElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const chipRef = useRef<HTMLSpanElement>(null);
  const discRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<CrtEngine | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const demoOriginRef = useRef(0);
  const soundOnRef = useRef(true);
  /** Ring centre as a share of the loupe, as seen on screen. */
  const [spot, setSpot] = useState(CENTER);
  const spotRef = useRef(CENTER);
  const patientIdRef = useRef("");
  const audioRef = useRef<AudioContext | null>(null);
  const sigRef = useRef("");
  soundOnRef.current = soundOn;
  patientIdRef.current = patientId;
 
  useEffect(() => {
    setHistory(loadHistory());
    setPatientId(loadPatientId());
    try {
      if (localStorage.getItem("refill.sound") === "0") setSoundOn(false);
    } catch {
      // Storage can be unavailable.
    }
  }, []);
 
  useEffect(() => {
    if (mode === "intro") return;
    const engine = createCrtEngine();
    engineRef.current = engine;
    const grab = document.createElement("canvas");
    let raf = 0;
    let last = 0;
    let prev: Phase = "aiming";
    if (mode === "demo") {
      demoOriginRef.current = performance.now();
      engine.start();
    }
    setEngineReady(true);
    sigRef.current = "";
 
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 32) return;
      last = now;
      const sample =
        mode === "demo"
          ? demoSample(now - demoOriginRef.current)
          : readCameraFrame(videoRef.current, grab, spotRef.current);
      if (!sample) return;
      paintSample(sample, ringRef.current, chipRef.current, discRef.current);
      const snap = engine.push(sample, now);
      if (waveRef.current) drawWave(waveRef.current, engine.series, snap.baseline);
      if (snap.phase !== prev) {
        try {
          onPhaseChange(prev, snap.phase, snap, mode, soundOnRef, audioRef, patientIdRef, setHistory);
        } catch {
          // Tones are optional. A blocked audio device must not stop the timer.
        }
        prev = snap.phase;
      }
      publishSnapshot(snap, setUi, sigRef);
    };
 
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      engineRef.current = null;
      setEngineReady(false);
      setUi(INITIAL);
    };
  }, [mode]);
 
  useEffect(() => {
    if (mode !== "live") return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    attachStream(video, stream);
    const markReady = () => {
      if (video.videoWidth > 0) setVideoReady(true);
    };
    video.addEventListener("loadedmetadata", markReady);
    video.addEventListener("loadeddata", markReady);
    video.addEventListener("playing", markReady);
    if (video.videoWidth) setVideoReady(true);
    const track = stream.getVideoTracks()[0];
    const caps = track?.getCapabilities?.() as { torch?: boolean } | undefined;
    setTorchAvailable(Boolean(caps?.torch));
    return () => {
      video.removeEventListener("loadedmetadata", markReady);
      video.removeEventListener("loadeddata", markReady);
      video.removeEventListener("playing", markReady);
    };
  }, [mode, streamEpoch]);
 
  async function enableCamera() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setCamError("This device cannot open the camera.");
      return;
    }
    const policy = (document as Document & { permissionsPolicy?: { allowsFeature: (name: string) => boolean } })
      .permissionsPolicy;
    if (policy && !policy.allowsFeature("camera")) {
      setCamError("The app is not allowed to use the camera.");
      return;
    }
    setStarting(true);
    setCamError(null);
    try {
      const stream = await openCamera("user");
      const video = videoRef.current;
      if (!video) throw new Error("Camera view is not ready");
      stopStream(streamRef.current);
      streamRef.current = stream;
      await attachStream(video, stream);
      ensureAudio(audioRef);
      setFacing("user");
      setTorchOn(false);
      setVideoReady(video.videoWidth > 0);
      setStreamEpoch((value) => value + 1);
      setMode("live");
    } catch (error) {
      stopStream(streamRef.current);
      streamRef.current = null;
      setCamError(cameraErrorMessage(error));
    } finally {
      setStarting(false);
    }
  }
 
  function startDemo() {
    ensureAudio(audioRef);
    setCamError(null);
    setMode("demo");
  }
 
  function closeToIntro() {
    engineRef.current?.cancel();
    stopStream(streamRef.current);
    streamRef.current = null;
    setTorchOn(false);
    setTorchAvailable(false);
    resetSpot();
    setMode("intro");
  }
 
  function pickSpot(x: number, y: number) {
    const engine = engineRef.current;
    if (mode !== "live" || !videoReady || !engine) return;
    if (ui.phase === "pressing" || ui.phase === "blanched" || ui.phase === "refilling") return;
    // Keep the whole ring inside the picture.
    const half = ROI_FRACTION / 2;
    const keep = (value: number) => Math.min(1 - half, Math.max(half, value));
    const next = { x: keep(x), y: keep(y) };
    setSpot(next);
    // The front camera preview is mirrored, the frames are not.
    spotRef.current = { x: facing === "user" ? 1 - next.x : next.x, y: next.y };
    ensureAudio(audioRef);
    engine.pickColor();
  }

  function resetSpot() {
    setSpot(CENTER);
    spotRef.current = CENTER;
  }

  function begin() {
    ensureAudio(audioRef);
    if (mode === "demo") demoOriginRef.current = performance.now();
    engineRef.current?.start();
  }
 
  function replay() {
    demoOriginRef.current = performance.now();
    engineRef.current?.start();
  }
 
  function again() {
    if (mode === "demo") replay();
    else begin();
  }
 
  async function flipCamera() {
    const next: Facing = facing === "user" ? "environment" : "user";
    setCamError(null);
    try {
      const stream = await openCamera(next);
      const video = videoRef.current;
      stopStream(streamRef.current);
      streamRef.current = stream;
      if (video) await attachStream(video, stream);
      setFacing(next);
      resetSpot();
      setTorchOn(false);
      setVideoReady(Boolean(video && video.videoWidth > 0));
      setStreamEpoch((value) => value + 1);
      engineRef.current?.cancel();
    } catch (error) {
      setCamError(cameraErrorMessage(error));
    }
  }
 
  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchAvailable(false);
      setTorchOn(false);
    }
  }
 
  function changePatientId(value: string) {
    const next = value.slice(0, 64);
    setPatientId(next);
    storePatientId(next);
  }
 
  function toggleSound() {
    const next = !soundOn;
    setSoundOn(next);
    try {
      localStorage.setItem("refill.sound", next ? "1" : "0");
    } catch {
      // Storage can be unavailable.
    }
    if (next) ensureAudio(audioRef);
  }
 
  const measuring =
    ui.phase === "calibrating" ||
    ui.phase === "ready" ||
    ui.phase === "pressing" ||
    ui.phase === "blanched" ||
    ui.phase === "refilling";
  const finished = ui.phase === "done" || ui.phase === "weak" || ui.phase === "inconclusive";
  const kicker =
    ui.phase === "done" && ui.result
      ? BAND_LABEL[ui.result.band]
      : ui.phase === "inconclusive"
        ? "Delayed"
        : KICKER[ui.phase];
 
  return (
    <main data-phase={mode === "intro" ? "intro" : ui.phase} className="min-h-dvh bg-bg text-fg">
      <div className="h-1 bg-coral" />
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-5 pt-5 pb-28">
        <header className="flex items-start justify-between gap-3">
          <div>
            <p className="font-display text-2xl leading-none italic tracking-tight">Refill</p>
            <p className="mt-1 text-sm text-muted">Capillary refill, timed by color</p>
          </div>
          {mode !== "intro" ? (
            <div className="flex items-center gap-2">
              {mode === "live" && torchAvailable ? (
                <button
                  type="button"
                  className={torchOn ? `${iconBtn} border-transparent bg-coral text-on-coral` : iconBtn}
                  aria-pressed={torchOn}
                  aria-label={torchOn ? "Turn torch off" : "Turn torch on"}
                  onClick={() => void toggleTorch()}
                >
                  <Flashlight className="size-5" aria-hidden="true" />
                </button>
              ) : null}
              {mode === "live" ? (
                <button type="button" className={iconBtn} aria-label="Flip camera" onClick={() => void flipCamera()}>
                  <SwitchCamera className="size-5" aria-hidden="true" />
                </button>
              ) : null}
              <button
                type="button"
                className={iconBtn}
                aria-pressed={soundOn}
                aria-label={soundOn ? "Mute tones" : "Play tones"}
                onClick={toggleSound}
              >
                {soundOn ? (
                  <Volume2 className="size-5" aria-hidden="true" />
                ) : (
                  <VolumeX className="size-5" aria-hidden="true" />
                )}
              </button>
              <button type="button" className={iconBtn} aria-label="Close" onClick={closeToIntro}>
                <X className="size-5" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </header>
        <label className="flex flex-col gap-2">
          <span className="text-xs tracking-widest text-muted uppercase">Patient ID</span>
          <input
            value={patientId}
            onChange={(event) => changePatientId(event.target.value)}
            placeholder="Type an ID before you measure"
            autoComplete="off"
            spellCheck={false}
            maxLength={64}
            className="h-12 w-full rounded-full border border-line bg-surface px-4 text-base text-fg outline-none placeholder:text-muted focus:border-coral"
          />
        </label>
 
        <div className="flex flex-col gap-6 md:grid md:grid-cols-[minmax(0,1.05fr)_22rem] md:items-start md:gap-x-12 md:gap-y-8">
          <section className="flex flex-col gap-5 md:col-start-1 md:row-start-1 md:row-span-2">
            <Loupe mode={mode} facing={facing} videoRef={videoRef} ringRef={ringRef} discRef={discRef} phase={ui.phase} spot={spot} onPick={pickSpot} />
 
            {mode !== "intro" ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-end justify-between gap-3">
                  <p className="text-xs tracking-widest text-muted uppercase">Color signal</p>
                  {ui.light !== "ok" && mode === "live" ? (
                    <p className="text-xs text-sand">{ui.light === "dark" ? "Low light" : "Glare"}</p>
                  ) : (
                    <p className="text-xs text-muted">Dashed line is resting color</p>
                  )}
                </div>
                <canvas ref={waveRef} className="h-16 w-full" aria-hidden="true" />
              </div>
            ) : null}
 
            {mode !== "intro" ? (
              <div className="flex flex-col gap-4">
                <div className="flex items-center gap-3">
                  <span
                    ref={chipRef}
                    className="size-10 shrink-0 rounded-full border border-line bg-surface-2"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p
                      className={`text-xs tracking-widest uppercase ${
                        ui.phase === "done" && ui.result
                          ? bandText(ui.result.band)
                          : ui.phase === "blanched"
                            ? "text-sand"
                            : "text-muted"
                      }`}
                    >
                      {kicker}
                    </p>
                    <p aria-live="polite" className="text-sm text-pretty text-fg">
                      {mode === "demo" && ui.phase === "done"
                        ? "Demo only. These were sample colors, not a finger."
                        : ui.message}
                    </p>
                  </div>
                </div>
                <Clock ui={ui} />
              </div>
            ) : null}
 
            {mode !== "intro" ? (
              <div className="flex flex-col gap-2">
                {mode === "live" && !videoReady ? (
                  <p className="text-sm text-sand">Waiting for the picture. If it stays blank, flip the camera.</p>
                ) : null}
                {camError ? <CameraNotice message={camError} /> : null}
                <MeasureActions
                  mode={mode}
                  phase={ui.phase}
                  assist={ui.assist}
                  finished={finished}
                  measuring={measuring}
                  engineReady={engineReady}
                  onBegin={begin}
                  onAgain={again}
                  onCancel={() => engineRef.current?.cancel()}
                  onMark={() => engineRef.current?.mark(performance.now())}
                />
              </div>
            ) : null}
          </section>
 
          {mode === "intro" ? (
            <div className="flex flex-col gap-5 md:col-start-2 md:row-start-1">
              <IntroCopy />
              <div className="hidden flex-col gap-2 md:flex">
                {camError ? <CameraNotice message={camError} /> : null}
                <IntroActions starting={starting} onCamera={() => void enableCamera()} onDemo={startDemo} />
              </div>
            </div>
          ) : null}
 
          {mode === "intro" ? (
            <div className="flex flex-col gap-2 md:hidden">
              {camError ? <CameraNotice message={camError} /> : null}
              <IntroActions starting={starting} onCamera={() => void enableCamera()} onDemo={startDemo} />
            </div>
          ) : null}
 
          <aside
            className={`flex flex-col gap-6 md:col-start-2 ${mode === "intro" ? "md:row-start-2" : "md:row-start-1"}`}
          >
            <Guide />
            <Scale />
            <HistoryList
              history={history}
              onRename={(id, nextId) => setHistory(updatePatientId(id, nextId))}
              onExport={() => downloadRefillLog(history)}
              onClear={() => {
                clearHistory();
                setHistory([]);
              }}
            />
            <p className="text-xs text-pretty text-muted">
              Refill is a visual timer, not a medical device. Light, skin tone, how hard you press, and the camera
              all change the number. Nothing is uploaded — the picture stays on this device. Do not use it to
              diagnose or decide treatment.
            </p>
          </aside>
        </div>
      </div>
    </main>
  );
}
 
function CameraNotice({ message }: { message: string }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm text-pretty text-sand">{message}</p>
    </div>
  );
}
  function IntroActions({
  starting,
  onCamera,
  onDemo,
}: {
  starting: boolean;
  onCamera: () => void;
  onDemo: () => void;
}) {
  return (
    <>
      <button type="button" className={primaryBtn} disabled={starting} onClick={onCamera}>
        <Camera className="size-5" aria-hidden="true" />
        {starting ? "Opening camera…" : "Use camera"}
      </button>
      <button type="button" className={ghostBtn} onClick={onDemo}>
        Watch a color demo
      </button>
    </>
  );
}
 
function MeasureActions({
  mode,
  phase,
  assist,
  finished,
  measuring,
  engineReady,
  onBegin,
  onAgain,
  onCancel,
  onMark,
}: {
  mode: Mode;
  phase: Phase;
  assist: CrtSnapshot["assist"];
  finished: boolean;
  measuring: boolean;
  engineReady: boolean;
  onBegin: () => void;
  onAgain: () => void;
  onCancel: () => void;
  onMark: () => void;
}) {
  return (
    <>
      {phase === "aiming" ? (
        <button
          type="button"
          className={primaryBtn}
          disabled={!engineReady}
          onClick={onBegin}
        >
          Begin
        </button>
      ) : null}
      {finished ? (
        <button type="button" className={primaryBtn} onClick={onAgain}>
          {mode === "demo" ? "Replay demo" : "Measure again"}
        </button>
      ) : null}
      {measuring ? (
        <button type="button" className={ghostBtn} onClick={onCancel}>
          Cancel
        </button>
      ) : null}
      {assist === "release" ? (
        <button type="button" className={textBtn} onClick={onMark}>
          Already let go?
        </button>
      ) : null}
      {assist === "returned" ? (
        <button type="button" className={textBtn} onClick={onMark}>
          Color is back
        </button>
      ) : null}
    </>
  );
}
  function IntroCopy() {
  return (
    <div className="flex flex-col gap-3">
      <h1 className="font-display text-4xl leading-none tracking-tight sm:text-5xl">See the color return.</h1>
      <p className="max-w-prose text-base text-pretty text-muted">
        Press a nail bed until it pales, let go, and Refill times how long the color takes to come back — from the
        camera, not a stopwatch tap.
      </p>
    </div>
  );
}
 
function Loupe({
  mode,
  facing,
  videoRef,
  ringRef,
  discRef,
  phase,
  spot,
  onPick,
}: {
  mode: Mode;
  facing: Facing;
  videoRef: RefObject<HTMLVideoElement | null>;
  ringRef: RefObject<HTMLDivElement | null>;
  discRef: RefObject<HTMLDivElement | null>;
  phase: Phase;
  spot: { x: number; y: number };
  onPick: (x: number, y: number) => void;
}) {
  const ring = `${ROI_FRACTION * 100}%`;
  return (
    <div
      className="loupe relative mx-auto aspect-square w-full max-w-72 overflow-hidden rounded-full md:max-w-sm"
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        onPick((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
      }}
    >
      <video
        ref={videoRef}
        className={`absolute inset-0 h-full w-full object-cover ${facing === "user" ? "mirror-cam" : ""} ${mode === "live" ? "" : "invisible"}`}
        playsInline
        muted
        autoPlay
        aria-label="Camera view of the nail bed"
      />
      {mode === "demo" ? <div ref={discRef} className="absolute inset-0 h-full w-full bg-surface-2" aria-hidden="true" /> : null}
      {mode === "intro" ? (
        <div className="intro-loupe relative h-full w-full" aria-hidden="true">
          <div className="intro-nail absolute top-[46%] left-1/2 h-[58%] w-[46%] -translate-x-1/2 -translate-y-1/2 rounded-[50%]" />
        </div>
      ) : null}
      <div className="pointer-events-none absolute inset-[9%]" aria-hidden="true">
        <span className="absolute top-0 left-1/2 h-3 w-px -translate-x-1/2 bg-fg/70" />
        <span className="absolute bottom-0 left-1/2 h-3 w-px -translate-x-1/2 bg-fg/70" />
        <span className="absolute top-1/2 left-0 h-px w-3 -translate-y-1/2 bg-fg/70" />
        <span className="absolute top-1/2 right-0 h-px w-3 -translate-y-1/2 bg-fg/70" />
      </div>
      <div className="pointer-events-none absolute inset-0">
        <div
          ref={ringRef}
          className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-fg/80 ${phase === "calibrating" ? "breathe" : ""}`}
          style={{ width: ring, height: ring, left: `${spot.x * 100}%`, top: `${spot.y * 100}%`, boxShadow: "0 0 0 2px rgba(243,238,230,0.9), 0 0 0 4px rgba(16,22,20,0.6)" }}
        />
      </div>
      {mode === "demo" ? (
        <p className="absolute top-[14%] left-1/2 -translate-x-1/2 rounded-full bg-bg/80 px-3 py-1 text-xs tracking-widest text-fg uppercase">
          Demo
        </p>
      ) : null}
    </div>
  );
}
 
function Clock({ ui }: { ui: CrtSnapshot }) {
  if (ui.phase === "inconclusive") {
    return (
      <p className="font-display text-6xl leading-none tracking-tight text-coral tabular-nums sm:text-7xl">10+</p>
    );
  }
  const show = ui.elapsed != null && (ui.phase === "refilling" || ui.phase === "done");
  if (!show || ui.elapsed == null) {
    return (
      <p className="font-display text-6xl leading-none tracking-tight text-muted tabular-nums sm:text-7xl">—</p>
    );
  }
  const tone = ui.phase === "done" && ui.result ? bandText(ui.result.band) : "text-fg";
  return (
    <p className={`font-display text-6xl leading-none tracking-tight tabular-nums sm:text-7xl ${tone}`}>
      {ui.elapsed.toFixed(1)}
      <span className="ml-1 font-sans text-2xl text-muted">s</span>
    </p>
  );
}
 
function Guide() {
  const steps = [
    ["Frame", "Hold the nail bed in view, in warm even light. Tap it to move the ring there and take its color."],
    ["Blanch", "Press until the skin pales, then let go cleanly. Do not rub."],
    ["Return", "The clock starts at the palest moment and stops when the color comes back."],
  ];
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-xs tracking-widest text-muted uppercase">How to measure</h2>
      <ol className="flex flex-col gap-3">
        {steps.map(([title, body], index) => (
          <li key={title} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-3">
            <span className="font-display text-xl leading-none text-coral">{index + 1}</span>
            <div>
              <p className="font-medium text-fg">{title}</p>
              <p className="text-sm text-pretty text-muted">{body}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="text-sm text-pretty text-muted">
        Brace the phone and press with a finger from the other hand. The ring reads red against green, which falls
        when blood is pressed out and rises as it returns.
      </p>
    </section>
  );
}
 
function Scale() {
  const rows: { band: Band; range: string; label: string }[] = [
    { band: "usual", range: "<2s", label: "Usual" },
    { band: "slow", range: "2–3s", label: "Slower" },
    { band: "delayed", range: ">3s", label: "Delayed" },
  ];
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-xs tracking-widest text-muted uppercase">Adult guide</h2>
      <ul className="grid grid-cols-3 gap-2">
        {rows.map((row) => (
          <li key={row.band} className="rounded-2xl bg-surface px-2 py-3 text-center">
            <p className={`font-display text-xl leading-none tabular-nums ${bandText(row.band)}`}>{row.range}</p>
            <p className="mt-1 text-xs text-muted">{row.label}</p>
          </li>
        ))}
      </ul>
      <p className="text-xs text-pretty text-muted">A common bedside guide. Not a cutoff for this camera.</p>
    </section>
  );
}
 
function HistoryList({
  history,
  onRename,
  onExport,
  onClear,
}: {
  history: SavedReading[];
  onRename: (id: string, patientId: string) => void;
  onExport: () => void;
  onClear: () => void;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xs tracking-widest text-muted uppercase">Log</h2>
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="text-sm font-medium text-coral underline decoration-coral/40 underline-offset-4 disabled:opacity-40"
            disabled={history.length === 0}
            onClick={onExport}
          >
            Export Excel
          </button>
          {history.length > 0 ? (
            <button type="button" className="text-sm text-muted underline decoration-line underline-offset-4" onClick={onClear}>
              Clear
            </button>
          ) : null}
        </div>
      </div>
      {history.length === 0 ? (
        <p className="text-sm text-muted">No readings yet. Demos are not saved.</p>
      ) : (
        <ul className="max-h-96 divide-y divide-line overflow-y-auto">
          {history.map((item) => (
            <li key={item.id} className="flex flex-col gap-2 py-3">
              <input
                value={item.patientId}
                onChange={(event) => onRename(item.id, event.target.value)}
                aria-label="Patient ID for this reading"
                placeholder="Patient ID"
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
                className="h-10 w-full rounded-full border border-line bg-bg px-3 text-base text-fg outline-none placeholder:text-muted focus:border-coral"
              />
              <div className="flex items-baseline gap-3">
                <span className={`font-display text-2xl leading-none tabular-nums ${bandText(item.band)}`}>
                  {item.seconds.toFixed(1)}
                  <span className="font-sans text-sm text-muted">s</span>
                </span>
                <span className="text-sm text-fg">
                  {BAND_LABEL[item.band]}
                  {item.manual ? <span className="text-muted"> · Hand</span> : null}
                </span>
                <span className="ml-auto text-right text-sm text-muted tabular-nums">
                  {formatDate(item.at)}
                  <span className="block">{formatTime(item.at)}</span>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
 
function bandText(band: Band): string {
  if (band === "usual") return "text-sage";
  if (band === "slow") return "text-sand";
  return "text-coral";
}
 
function formatDate(at: number): string {
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" }).format(at);
}
 
function formatTime(at: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(at);
}
 
function publishSnapshot(
  snap: CrtSnapshot,
  setUi: (snap: CrtSnapshot) => void,
  sigRef: RefObject<string>,
) {
  const elapsed = snap.elapsed == null ? "" : snap.elapsed.toFixed(1);
  const signature = `${snap.phase}|${snap.message}|${elapsed}|${snap.light}|${snap.assist}|${snap.result?.seconds ?? ""}|${snap.result?.manual ?? ""}`;
  if (signature === sigRef.current) return;
  sigRef.current = signature;
  setUi(snap);
}
 
function onPhaseChange(
  _from: Phase,
  to: Phase,
  snap: CrtSnapshot,
  mode: Mode,
  soundOnRef: RefObject<boolean>,
  audioRef: RefObject<AudioContext | null>,
  patientIdRef: RefObject<string>,
  setHistory: (rows: SavedReading[]) => void,
) {
  if (soundOnRef.current) playCue(audioRef.current, to);
  if (to === "blanched" || to === "done") navigator.vibrate?.(to === "done" ? [12, 40, 12] : 16);
  if (to === "done" && snap.result && mode === "live") {
    setHistory(
      saveReading({
        id: String(Date.now()),
        patientId: patientIdRef.current ?? "",
        seconds: snap.result.seconds,
        band: snap.result.band,
        confidence: snap.result.confidence,
        manual: snap.result.manual,
        at: Date.now(),
      }),
    );
  }
}
 
function paintSample(
  sample: RoiSample,
  ring: HTMLDivElement | null,
  chip: HTMLSpanElement | null,
  disc: HTMLDivElement | null,
) {
  const r = clampChannel(sample.r);
  const g = clampChannel(sample.g);
  const b = clampChannel(sample.b);
  const css = `rgb(${r}, ${g}, ${b})`;
  if (ring) ring.style.borderColor = css;
  if (chip) chip.style.backgroundColor = css;
  if (disc) {
    const hi = `rgb(${Math.min(255, r + 28)}, ${Math.min(255, g + 22)}, ${Math.min(255, b + 18)})`;
    const lo = `rgb(${Math.round(r * 0.62)}, ${Math.round(g * 0.62)}, ${Math.round(b * 0.62)})`;
    disc.style.background = `radial-gradient(circle at 50% 40%, ${hi}, ${css} 58%, ${lo})`;
  }
}
 
function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}
 
function ensureAudio(audioRef: RefObject<AudioContext | null>) {
  if (typeof window === "undefined" || !window.AudioContext) return null;
  if (!audioRef.current) audioRef.current = new AudioContext();
  void audioRef.current.resume();
  return audioRef.current;
}
 
function playCue(audio: AudioContext | null, phase: Phase) {
  if (!audio) return;
  if (phase === "blanched") tone(audio, 440, 0.08);
  else if (phase === "refilling") tone(audio, 620, 0.09);
  else if (phase === "done") {
    tone(audio, 660, 0.1);
    window.setTimeout(() => tone(audio, 880, 0.14), 120);
  } else if (phase === "weak" || phase === "inconclusive") tone(audio, 196, 0.14);
}
 
function tone(audio: AudioContext, frequency: number, duration: number) {
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = "sine";
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0.0001, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.05, audio.currentTime + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + duration);
  oscillator.connect(gain);
  gain.connect(audio.destination);
  oscillator.start();
  oscillator.stop(audio.currentTime + duration + 0.02);
}
 
function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}
 
async function openCamera(prefer: Facing): Promise<MediaStream> {
  const attempts: MediaStreamConstraints[] = [
    { audio: false, video: { facingMode: prefer } },
    { audio: false, video: true },
  ];
  let last: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      last = error;
      if (error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError")) {
        throw error;
      }
    }
  }
  throw last instanceof Error ? last : new Error("Camera failed");
}
 
function cameraErrorMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera permission was blocked. Allow it in your browser or app settings.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No usable camera was found.";
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return "The camera is busy in another app. Close that app and try again.";
  }
  return "The camera did not start. Close the app and try again.";
}

async function attachStream(video: HTMLVideoElement, stream: MediaStream) {
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute("playsinline", "true");
  video.srcObject = stream;
  await video.play();
}
 
function readCameraFrame(
  video: HTMLVideoElement | null,
  canvas: HTMLCanvasElement,
  spot: { x: number; y: number },
): RoiSample | null {
  if (!video) return null;
  try {
    return sampleVideoFrame(video, canvas, spot);
  } catch {
    return null;
  }
}

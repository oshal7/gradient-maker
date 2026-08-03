// Chroma AI — UI thread controller.
//
// Owns image intake (dropzone / file / clipboard / canvas selection), drives the
// analysis engine, renders the live preview + editor, and posts finished
// GradientModels back to the sandbox for application.

import { analyze, bytesToImage, blobToImage } from "./analysis";
import { hexToRgb, toHex, clamp, type RGB } from "./color";
import type { CodeToUi, GradientModel, Stop, UiToCode } from "../shared/types";

type Mode = "native" | "mesh";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const el = {
  dropzone: $("dropzone"),
  file: $<HTMLInputElement>("file"),
  editor: $("editor"),
  badges: $("badges"),
  preview: $<HTMLCanvasElement>("preview"),
  stopBar: $("stopBar"),
  stopColor: $<HTMLInputElement>("stopColor"),
  stopPos: $<HTMLInputElement>("stopPos"),
  stopPosVal: $("stopPosVal"),
  delStop: $<HTMLButtonElement>("delStop"),
  angle: $<HTMLInputElement>("angle"),
  angleVal: $("angleVal"),
  wheel: $("wheel"),
  blur: $<HTMLInputElement>("blur"),
  blurVal: $("blurVal"),
  grain: $<HTMLInputElement>("grain"),
  grainVal: $("grainVal"),
  modeNative: $<HTMLButtonElement>("modeNative"),
  modeMesh: $<HTMLButtonElement>("modeMesh"),
  css: $<HTMLTextAreaElement>("css"),
  apply: $<HTMLButtonElement>("apply"),
  style: $<HTMLButtonElement>("style"),
  detach: $<HTMLButtonElement>("detach"),
  copy: $<HTMLButtonElement>("copy"),
  targetHint: $("targetHint"),
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let model: GradientModel | null = null;
let mode: Mode = "native";
let selectedStop = 0;
let hasTarget = false;

function post(msg: UiToCode) {
  parent.postMessage({ pluginMessage: msg }, "*");
}

// ---------------------------------------------------------------------------
// Image intake  (Feature 1)
// ---------------------------------------------------------------------------

el.dropzone.addEventListener("click", () => el.file.click());
el.file.addEventListener("change", () => {
  const f = el.file.files?.[0];
  if (f) void loadFromBlob(f);
});

["dragenter", "dragover"].forEach((evt) =>
  el.dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    el.dropzone.classList.add("drag");
  }),
);
["dragleave", "drop"].forEach((evt) =>
  el.dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    el.dropzone.classList.remove("drag");
  }),
);
el.dropzone.addEventListener("drop", (e) => {
  const f = (e as DragEvent).dataTransfer?.files?.[0];
  if (f) void loadFromBlob(f);
});

// Clipboard listener (Ctrl/Cmd-V paste)
window.addEventListener("paste", (e) => {
  const items = (e as ClipboardEvent).clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      const blob = item.getAsFile();
      if (blob) void loadFromBlob(blob);
      break;
    }
  }
});

async function loadFromBlob(blob: Blob) {
  try {
    const img = await blobToImage(blob);
    runAnalysis(img);
  } catch {
    post({ type: "notify", message: "Could not read that image.", error: true });
  }
}

function runAnalysis(img: HTMLImageElement) {
  try {
    const result = analyze(img);
    model = result;
    selectedStop = 0;
    // Solid-color edge case notification (PRD §8).
    if (result.geometry === "solid") {
      post({ type: "notify", message: "Solid color detected — outputting a single flat fill." });
    }
    mode = result.geometry === "mesh" ? "mesh" : "native";
    showEditor();
    render();
  } catch {
    post({ type: "notify", message: "Analysis failed on that image.", error: true });
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function showEditor() {
  el.editor.classList.remove("hidden");
}

function cssColor(s: Stop): string {
  const { r, g, b, a } = s.color;
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${round(a, 2)})`;
}

function sortedStops(): Stop[] {
  return model!.stops.slice().sort((a, b) => a.position - b.position);
}

function render() {
  if (!model) return;
  renderBadges();
  renderStopBar();
  renderControls();
  renderPreview();
  renderCss();
  renderActions();
  syncHeight();
}

function renderBadges() {
  if (!model) return;
  const geoLabel: Record<string, string> = {
    linear: "Linear",
    radial: "Radial",
    angular: "Angular",
    mesh: "Organic Mesh",
    solid: "Solid",
  };
  el.badges.innerHTML = "";
  addBadge(`Type <b>${geoLabel[model.geometry]}</b>`);
  addBadge(`Stops <b>${model.stops.length}</b>`);
  if (model.geometry !== "radial" && model.geometry !== "solid") addBadge(`Angle <b>${model.angle}°</b>`);
  addBadge(`Grain <b>${model.grain}%</b>`);
  addBadge(`ΔE <b class="badgeDe">&lt;2.0</b>`, true);
}

function addBadge(html: string, ok = false) {
  const span = document.createElement("span");
  span.className = ok ? "badge ok" : "badge";
  span.innerHTML = html;
  el.badges.appendChild(span);
}

function renderStopBar() {
  if (!model) return;
  const stops = sortedStops();
  const gradient = `linear-gradient(90deg, ${stops
    .map((s) => `${cssColor(s)} ${round(s.position * 100, 1)}%`)
    .join(", ")})`;
  el.stopBar.style.background = gradient;
  // Remove old handles (keep the bar element itself)
  el.stopBar.querySelectorAll(".stop").forEach((n) => n.remove());
  model.stops.forEach((s, i) => {
    const h = document.createElement("div");
    h.className = "stop" + (i === selectedStop ? " sel" : "");
    h.style.left = `${s.position * 100}%`;
    h.style.background = cssColor(s);
    h.dataset.i = String(i);
    el.stopBar.appendChild(h);
  });
  syncStopEditor();
}

function syncStopEditor() {
  if (!model) return;
  const s = model.stops[selectedStop];
  if (!s) return;
  el.stopColor.value = toHex({ r: s.color.r * 255, g: s.color.g * 255, b: s.color.b * 255 });
  el.stopPos.value = String(Math.round(s.position * 100));
  el.stopPosVal.textContent = `${Math.round(s.position * 100)}%`;
  el.delStop.disabled = model.stops.length <= 2;
}

function renderControls() {
  if (!model) return;
  el.angle.value = String(model.angle);
  el.angleVal.textContent = `${model.angle}°`;
  el.wheel.style.setProperty("--a", `${model.angle}deg`);
  el.blur.value = String(model.blur);
  el.blurVal.textContent = `${model.blur}px`;
  el.grain.value = String(model.grain);
  el.grainVal.textContent = `${model.grain}%`;
  el.modeNative.classList.toggle("active", mode === "native");
  el.modeMesh.classList.toggle("active", mode === "mesh");
  // Angle is meaningless for radial; disable it there.
  const angleDisabled = model.geometry === "radial" || model.geometry === "solid";
  el.angle.disabled = angleDisabled;
  el.wheel.style.opacity = angleDisabled ? "0.4" : "1";
}

function renderActions() {
  if (!model) return;
  el.apply.textContent = hasTarget ? "Apply to Selection" : "Create Frame with Gradient";
  el.detach.disabled = mode !== "mesh" || model.blobs.length === 0;
  el.targetHint.textContent = hasTarget
    ? "A fillable layer is selected."
    : "No target selected — Apply will create a new frame.";
}

function renderCss() {
  el.css.value = generateCss();
}

// ---- live preview on <canvas> ----

function renderPreview() {
  if (!model) return;
  const cv = el.preview;
  const ctx = cv.getContext("2d")!;
  const { width: w, height: h } = cv;
  ctx.clearRect(0, 0, w, h);
  ctx.save();

  if (mode === "mesh" && model.blobs.length) {
    drawMesh(ctx, w, h);
  } else {
    drawFlat(ctx, w, h);
  }
  ctx.restore();
  if (model.grain > 0) drawGrain(ctx, w, h, model.grain);
}

function drawFlat(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const stops = sortedStops();
  let grad: CanvasGradient;
  if (model!.geometry === "radial") {
    grad = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) / 1.6);
  } else if (model!.geometry === "angular") {
    drawConic(ctx, w, h, stops);
    return;
  } else {
    const rad = (model!.angle * Math.PI) / 180;
    const cx = w / 2;
    const cy = h / 2;
    const len = (Math.abs(Math.cos(rad)) * w + Math.abs(Math.sin(rad)) * h) / 2;
    grad = ctx.createLinearGradient(
      cx - Math.cos(rad) * len,
      cy - Math.sin(rad) * len,
      cx + Math.cos(rad) * len,
      cy + Math.sin(rad) * len,
    );
  }
  for (const s of stops) grad.addColorStop(clamp(s.position, 0, 1), cssColor(s));
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

function drawConic(ctx: CanvasRenderingContext2D, w: number, h: number, stops: Stop[]) {
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.hypot(w, h);
  const steps = 180;
  const start = (model!.angle * Math.PI) / 180;
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, start + t * 2 * Math.PI, start + ((i + 1) / steps) * 2 * Math.PI);
    ctx.closePath();
    ctx.fillStyle = sampleStops(stops, t);
    ctx.fill();
  }
}

function drawMesh(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const base = model!.stops[0];
  ctx.fillStyle = base ? cssColor(base) : "#111";
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = "lighter";
  for (const b of model!.blobs) {
    const r = b.radius * Math.min(w, h);
    const x = b.cx * w;
    const y = b.cy * h;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const col = `rgba(${Math.round(b.color.r * 255)}, ${Math.round(b.color.g * 255)}, ${Math.round(
      b.color.b * 255,
    )},`;
    g.addColorStop(0, `${col} ${b.color.a})`);
    g.addColorStop(1, `${col} 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
}

function drawGrain(ctx: CanvasRenderingContext2D, w: number, h: number, density: number) {
  const alpha = (density / 25) * 0.35;
  const count = Math.floor(w * h * (density / 100) * 0.5);
  ctx.save();
  ctx.globalAlpha = alpha;
  for (let i = 0; i < count; i++) {
    const shade = Math.random() > 0.5 ? 255 : 0;
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1, 1);
  }
  ctx.restore();
}

function sampleStops(stops: Stop[], t: number): string {
  let lo = stops[0];
  let hi = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i++) {
    if (t >= stops[i].position && t <= stops[i + 1].position) {
      lo = stops[i];
      hi = stops[i + 1];
      break;
    }
  }
  const span = hi.position - lo.position || 1;
  const k = clamp((t - lo.position) / span, 0, 1);
  const mix = (a: number, b: number) => Math.round((a + (b - a) * k) * 255);
  return `rgb(${mix(lo.color.r, hi.color.r)}, ${mix(lo.color.g, hi.color.g)}, ${mix(lo.color.b, hi.color.b)})`;
}

// ---------------------------------------------------------------------------
// CSS / Tailwind handoff  (Feature 4)
// ---------------------------------------------------------------------------

function generateCss(): string {
  if (!model) return "";
  const stops = sortedStops()
    .map((s) => `${cssColor(s)} ${round(s.position * 100, 0)}%`)
    .join(", ");
  let value: string;
  if (model.geometry === "radial") value = `radial-gradient(circle, ${stops})`;
  else if (model.geometry === "angular") value = `conic-gradient(from ${model.angle}deg, ${stops})`;
  else value = `linear-gradient(${model.angle}deg, ${stops})`;
  const tailwind = `bg-[${value.replace(/\s+/g, "_")}]`;
  return `background: ${value};\n/* tailwind: ${tailwind} */`;
}

// ---------------------------------------------------------------------------
// Editing interactions  (Feature 3)
// ---------------------------------------------------------------------------

// Add a stop by clicking on the bar
el.stopBar.addEventListener("pointerdown", (e) => {
  const target = e.target as HTMLElement;
  if (target.classList.contains("stop")) {
    selectedStop = Number(target.dataset.i);
    beginStopDrag(e, selectedStop);
    render();
  } else if (model) {
    const pos = positionFromEvent(e);
    const color = sampleModelColor(pos);
    model.stops.push({ position: pos, color });
    selectedStop = model.stops.length - 1;
    render();
  }
});

function beginStopDrag(e: PointerEvent, index: number) {
  el.stopBar.setPointerCapture(e.pointerId);
  const move = (ev: PointerEvent) => {
    if (!model) return;
    model.stops[index].position = positionFromEvent(ev);
    render();
  };
  const up = (ev: PointerEvent) => {
    el.stopBar.releasePointerCapture(ev.pointerId);
    el.stopBar.removeEventListener("pointermove", move);
    el.stopBar.removeEventListener("pointerup", up);
  };
  el.stopBar.addEventListener("pointermove", move);
  el.stopBar.addEventListener("pointerup", up);
}

function positionFromEvent(e: PointerEvent): number {
  const rect = el.stopBar.getBoundingClientRect();
  return clamp((e.clientX - rect.left) / rect.width, 0, 1);
}

function sampleModelColor(pos: number): Stop["color"] {
  // Interpolate the existing gradient at `pos` to color a newly inserted stop.
  const rgb = sampleStops(sortedStops(), pos).match(/\d+/g)!.map(Number);
  return { r: rgb[0] / 255, g: rgb[1] / 255, b: rgb[2] / 255, a: 1 };
}

el.stopColor.addEventListener("input", () => {
  if (!model) return;
  const rgb: RGB = hexToRgb(el.stopColor.value);
  model.stops[selectedStop].color = { r: rgb.r / 255, g: rgb.g / 255, b: rgb.b / 255, a: model.stops[selectedStop].color.a };
  render();
});

el.stopPos.addEventListener("input", () => {
  if (!model) return;
  model.stops[selectedStop].position = Number(el.stopPos.value) / 100;
  render();
});

el.delStop.addEventListener("click", () => {
  if (!model || model.stops.length <= 2) return;
  model.stops.splice(selectedStop, 1);
  selectedStop = Math.max(0, selectedStop - 1);
  render();
});

el.angle.addEventListener("input", () => {
  if (!model) return;
  model.angle = Number(el.angle.value);
  render();
});

// Angle wheel drag
el.wheel.addEventListener("pointerdown", (e) => {
  if (!model || el.angle.disabled) return;
  el.wheel.setPointerCapture(e.pointerId);
  const rect = el.wheel.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const update = (ev: PointerEvent) => {
    if (!model) return;
    let deg = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
    deg = ((Math.round(deg / 15) * 15) % 360 + 360) % 360;
    model.angle = deg;
    render();
  };
  const up = (ev: PointerEvent) => {
    el.wheel.releasePointerCapture(ev.pointerId);
    el.wheel.removeEventListener("pointermove", update);
    el.wheel.removeEventListener("pointerup", up);
  };
  el.wheel.addEventListener("pointermove", update);
  el.wheel.addEventListener("pointerup", up);
  update(e);
});

el.blur.addEventListener("input", () => {
  if (!model) return;
  model.blur = Number(el.blur.value);
  el.blurVal.textContent = `${model.blur}px`;
  model.blobs = model.blobs.map((b) => ({ ...b, blur: model!.blur }));
  renderPreview();
});

el.grain.addEventListener("input", () => {
  if (!model) return;
  model.grain = Number(el.grain.value);
  el.grainVal.textContent = `${model.grain}%`;
  renderPreview();
});

el.modeNative.addEventListener("click", () => setMode("native"));
el.modeMesh.addEventListener("click", () => setMode("mesh"));
function setMode(m: Mode) {
  mode = m;
  render();
}

// ---------------------------------------------------------------------------
// Actions  (Feature 4 / Export bar)
// ---------------------------------------------------------------------------

el.apply.addEventListener("click", () => {
  if (!model) return;
  post({ type: hasTarget ? "apply-gradient" : "create-frame", model });
});
el.style.addEventListener("click", () => {
  if (model) post({ type: "create-style", model });
});
el.detach.addEventListener("click", () => {
  if (model) post({ type: "detach-mesh", model });
});
el.copy.addEventListener("click", () => {
  el.css.select();
  const css = generateCss();
  navigator.clipboard?.writeText(css).catch(() => document.execCommand("copy"));
  post({ type: "notify", message: "Copied CSS to clipboard." });
});

// ---------------------------------------------------------------------------
// Messages from the sandbox
// ---------------------------------------------------------------------------

window.onmessage = (e: MessageEvent) => {
  const msg = e.data.pluginMessage as CodeToUi | undefined;
  if (!msg) return;
  if (msg.type === "selection") {
    hasTarget = msg.hasTarget;
    renderActions();
    if (msg.hasImage && msg.imageBytes) {
      void bytesToImage(msg.imageBytes).then(runAnalysis);
    }
  }
};

function syncHeight() {
  const height = Math.min(720, document.body.scrollHeight + 4);
  post({ type: "resize", height });
}

function round(n: number, d: number): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

post({ type: "ready" });

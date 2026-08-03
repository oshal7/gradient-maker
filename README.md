# Chroma AI — Image → Gradient for Figma

Turn any raster gradient image (Apple-style mesh, glassmorphism, 3D color
renders) into **100% editable native Figma gradients**, paint styles, and
detached vector mesh groups — in seconds, entirely on-device.

Built from [`Chroma_AI_Figma_Plugin_PRD.pdf`](./docs/PRD.md).

<img src="docs/preview.svg" width="360" alt="Chroma AI plugin panel" />

---

## What it does

| Step | Module | Capability |
| --- | --- | --- |
| 1 | **Input & Sampling** | Drag & drop PNG/JPG/WebP, paste from clipboard, or auto-load the image you have selected on the canvas. |
| 2 | **AI Deconstruction Engine** | K-Means palette extraction (2–8 nodes), geometry classifier (Linear / Radial / Angular / Organic Mesh), Sobel-based direction angle, and grain sampling — all client-side. |
| 3 | **Edit & Preview** | Live canvas preview, draggable color-stop bar, angle wheel (15° snaps), blur & grain controls, Native-Fill ↔ Mesh-Group toggle. |
| 4 | **Export & Action Bar** | Apply to selection, create a Figma paint **style**, **detach** an editable blurred vector mesh group, or copy **CSS / Tailwind**. |

Everything runs inside the plugin sandbox. `manifest.json` declares
`networkAccess: "none"` — no image ever leaves the machine.

> **Note on the architecture.** The PRD describes an optional cloud CV
> microservice. This implementation performs the full analysis
> (K-Means in CIELAB, Sobel direction, CIEDE2000 fidelity math) locally in the
> UI thread instead, which keeps it private, offline, and well under the
> < 2.5 s budget. The UI is written in dependency-free TypeScript rather than
> React + Tailwind to keep the imported bundle tiny for Figma's 360 px iframe.

---

## Install / import into Figma

### Option A — build from source (recommended)

```bash
npm install
npm run build      # produces dist/code.js and dist/ui.html
```

Then in the **Figma desktop app**:

1. **Menu → Plugins → Development → Import plugin from manifest…**
2. Select the [`manifest.json`](./manifest.json) in this repo's root.
3. Run it from **Plugins → Development → Chroma AI — Image to Gradient**.

`manifest.json` is the file Figma imports; it points at the built
`dist/code.js` (sandbox) and `dist/ui.html` (UI iframe).

### Option B — download the packaged zip

Every tagged release (`v*`) ships a `chroma-ai-plugin-*.zip` built by CI (see
[`.github/workflows/build.yml`](.github/workflows/build.yml)). Download it,
unzip, and import the `manifest.json` inside as in Option A. You can also grab
the **chroma-ai-plugin** artifact from any Actions run.

---

## Develop

```bash
npm run watch      # rebuild code.js + ui.html on change
npm run typecheck  # strict TypeScript, no emit
npm run package    # build + zip a distributable bundle
```

### Project layout

```
manifest.json              Figma import descriptor (the file you import)
src/
  code.ts                  Sandbox / main thread — Figma API, selection, apply
  shared/types.ts          Message contract shared by both threads
  ui/
    ui.html                Panel markup + Figma-token theming (light/dark)
    ui.ts                  Intake, editor interactions, live preview, messaging
    analysis.ts            Deconstruction engine (K-Means, geometry, Sobel, grain)
    color.ts               sRGB↔Lab, CIEDE2000, HSL, color naming
build.mjs                  esbuild: bundles code.js and inlines UI into ui.html
scripts/package.mjs        Zips manifest.json + dist/ for release
.github/workflows/build.yml  CI: typecheck → build → package → release asset
dist/                      Built, importable output (checked in for convenience)
```

---

## How the analysis maps to Figma output

- **Linear / Radial / Angular** → a single native `GradientPaint` on the
  target's `fills` array (zero extra layers). The detected angle becomes a
  center-anchored `gradientTransform`.
- **Organic Mesh** → *Detach Mesh* spawns a clipped `FrameNode` of up to 6
  blurred, screen-blended `EllipseNode` blobs (30–120 px `LAYER_BLUR`), each
  independently movable — the "editable vector group" from the PRD.
- **Solid image** (ΔE variance < 0.5) → falls back to a single flat fill with a
  notification, per the PRD's edge-case handling.

## License

MIT

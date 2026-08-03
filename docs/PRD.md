# Product Requirements Document

**Chroma AI — Intelligent Image-to-Gradient Vector Synthesis Plugin for Figma**

| Version | Target Platform | Owner | Target Release |
| --- | --- | --- | --- |
| 1.0.0 (Final Architecture) | Figma Plugin API (Manifest v2) | Lead Product Designer / AI Product Team | Q3 2026 |

> This is a Markdown transcription of the source PRD used to build this plugin.
> See the repository root [`README.md`](../README.md) for how the implementation
> maps onto these requirements.

## 1. Executive Summary & Product Vision

Chroma AI bridges visual inspiration and native digital design assets. Designers
source inspiration from complex organic gradients (Apple mesh aesthetics,
glassmorphism wallpapers, 3D color renders) but face friction replicating them
manually. Chroma AI ingests any image (uploaded or canvas-selected),
reverse-engineers its color transitions, spatial vectors, and blur maps, and
converts them into 100% editable Figma fills, local styles, or detached vector
mesh groups.

**Core value proposition:** transform static raster gradient images into fully
editable native Figma gradient styles, mesh groups, and design-system color
variables in under 3 seconds.

## 2. Goals & KPIs

| Domain | KPI | Target |
| --- | --- | --- |
| Efficiency & Speed | Time to extract and apply gradient | < 2.5 s total |
| Reconstruction Fidelity | Color match (ΔE 2000) | ΔE < 2.0 |
| Workflow Adoption | Extractions saved to Local Variables / Styles | > 40% retention |
| Output Quality | Rating on multi-stop mesh recreation | > 4.7 / 5.0 |

## 3. Information Architecture

Fixed 360 × 560 px panel, three linear steps + overlay config:

1. **Input & Sampling** — canvas selection detector, drag-&-drop dropzone, clipboard listener.
2. **AI Deconstruction Engine** — K-Means palette (2–8 nodes), geometry classifier (Linear / Radial / Angular / Organic Mesh), texture & noise sampler.
3. **Edit & Preview** — interactive canvas preview, color-stop & angle sliders, Native-Fill ↔ Mesh-Group toggle, grain & blur controls.
4. **Export & Action Bar** — Apply to Selected Shape, Create Local Variable / Style, Detach Editable Vector Mesh, Copy CSS / Tailwind.

## 4. System & Technical Architecture

- **Frontend (sandbox):** UI framework with Figma design tokens; accesses
  `figma.currentPage.selection`, executes `figma.createPaintStyle()` / vector
  insertion; HTML5 Canvas 2D for instant local preview.
- **Analysis:** Computer-vision color quantization (OpenCV + K-Means in the
  original spec); infers 2D spatial centroids, opacity masks, and gradient
  direction vectors.

**Dual-engine reconstruction:**

| Complexity | Characteristics | Figma output |
| --- | --- | --- |
| Native Linear / Radial | Single axis, 2–5 stops | Direct `GradientPaint` on `fills`. Zero extra layers. |
| Complex Organic Mesh | Multi-directional, 3+ non-linear blobs / glows | `GroupNode` of auto-positioned vector ellipses with individual fills, Gaussian layer blurs (30–120 px), opacity blend modes. |

## 5. Detailed Feature Specifications

- **F1 — Image Input & Canvas Selection (P0):** auto-detect selected node with
  an `ImagePaint` fill; drag & drop PNG/JPG/WebP; crop-handle region isolation.
- **F2 — AI Color & Direction Analysis (P0):** dominant hex codes, stop
  positions (0–1), alpha; primary gradient vector angle (0–360°, Sobel);
  noise/grain density (0–25%).
- **F3 — Interactive Style Editor (P0):** color-stop bar (add/delete/reorder),
  angle wheel (15° increments or freeform), real-time preview.
- **F4 — Multi-Format Output & Design-System Sync (P1):** apply to selection;
  create named paint style (e.g. `Gradient/Indigo-Violet-Glow`); copy CSS.

## 6. User Stories

- **Fast path:** select an inspiration frame → open plugin → auto-analyzed in
  < 1.5 s → select a target rectangle → *Apply to Selection* → fill updates
  instantly.
- **Power user:** 6-color organic wallpaper → *Mesh Group* mode → *Detach Vector
  Group* → structured frame of vector shapes with layer blurs; individual nodes
  move without pixelation.

## 7. Primary User Flow

1. **Select & Import** — select an image frame → open Chroma AI.
2. **Analyze & Tweak** — K-Means extraction → live gradient preview + angle control.
3. **Apply & Export** — select targets → *Apply to Selection* or *Save as Style* → native paint written.

## 8. Edge Cases & Error Handling

| Scenario | Risk | Mitigation |
| --- | --- | --- |
| Solid / flat image | Zero gradient variance; angle fails | Detect ΔE < 0.5 → "Solid color detected. Outputting single flat fill." |
| Ultra-high-res (> 4K) | Memory / byte-read lag | Downsample to 512 px max dimension client-side first. |
| Complex mesh blur | 10+ high-radius blurs slow canvas | Cap mesh vector nodes to 6; optimize blur radius. |
| No target selected | Apply with nothing selected | Disable primary button; offer "Create New Frame with Gradient". |

## 9. UI/UX & Design Tokens

- **Dimensions:** fixed 360 px wide, 520–640 px tall.
- **Theme:** auto light/dark via `var(--figma-color-*)` tokens.
- **Typography:** Inter — 11 px labels, 12 px body, 14 px headings.

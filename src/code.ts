// Chroma AI — sandbox / main thread.
//
// Runs in Figma's plugin sandbox: full Figma API access, but NO DOM and NO
// <canvas>. All pixel analysis therefore happens in the UI thread; this file
// handles selection detection and writes native paint properties back into the
// document based on the GradientModel the UI produces.

import type {
  CodeToUi,
  GradientModel,
  MeshBlob,
  Stop,
  UiToCode,
} from "./shared/types";

const UI_WIDTH = 360;
const UI_HEIGHT = 560;

figma.showUI(__html__, { width: UI_WIDTH, height: UI_HEIGHT, themeColors: true });

// ---------------------------------------------------------------------------
// Gradient construction helpers
// ---------------------------------------------------------------------------

/**
 * Figma positions a gradient with a 2x3 affine `gradientTransform` that maps
 * layer space into the unit gradient space. For a linear gradient the paint is
 * read along the transformed x-axis. This builds a rotation anchored at the
 * layer center (0.5, 0.5) so `angle` degrees rotates the gradient in place.
 */
function transformForAngle(angleDeg: number): Transform {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [
    [cos, sin, (1 - cos - sin) / 2],
    [-sin, cos, (1 + sin - cos) / 2],
  ];
}

function toStops(stops: Stop[]): ColorStop[] {
  return stops
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((s) => ({
      position: Math.min(1, Math.max(0, s.position)),
      color: s.color,
    }));
}

function buildGradientPaint(model: GradientModel): GradientPaint {
  // Radial / angular / diamond gradients read from center outward, so a plain
  // rotation is the right transform for all of them; only the `type` differs.
  return {
    type: model.type,
    gradientTransform: transformForAngle(model.angle),
    gradientStops: toStops(model.stops),
    visible: true,
    opacity: 1,
  };
}

/** Nodes that expose a writable `fills` array. */
type Fillable = SceneNode & { fills: readonly Paint[] | typeof figma.mixed };

function canHaveFills(node: SceneNode): node is Fillable {
  return "fills" in node;
}

// ---------------------------------------------------------------------------
// Selection detection  (Feature 1: Image Input & Canvas Selection)
// ---------------------------------------------------------------------------

/** First ImagePaint found on a selected node, if any. */
function findImagePaint(): ImagePaint | null {
  for (const node of figma.currentPage.selection) {
    if (!canHaveFills(node)) continue;
    const fills = node.fills;
    if (fills === figma.mixed) continue;
    for (const paint of fills) {
      if (paint.type === "IMAGE" && paint.imageHash) return paint;
    }
  }
  return null;
}

/** Any selected node we could paint a gradient onto. */
function hasApplyTarget(): boolean {
  return figma.currentPage.selection.some(canHaveFills);
}

async function reportSelection(): Promise<void> {
  const imagePaint = findImagePaint();
  let imageBytes: Uint8Array | undefined;
  if (imagePaint?.imageHash) {
    const image = figma.getImageByHash(imagePaint.imageHash);
    if (image) {
      try {
        imageBytes = await image.getBytesAsync();
      } catch {
        imageBytes = undefined;
      }
    }
  }
  post({
    type: "selection",
    hasImage: Boolean(imageBytes),
    hasTarget: hasApplyTarget(),
    imageBytes,
  });
}

// ---------------------------------------------------------------------------
// Actions  (Feature 4: Multi-Format Output & Design System Sync)
// ---------------------------------------------------------------------------

function applyToSelection(model: GradientModel): number {
  const paint = buildGradientPaint(model);
  let applied = 0;
  for (const node of figma.currentPage.selection) {
    if (!canHaveFills(node)) continue;
    node.fills = [paint];
    applied++;
  }
  return applied;
}

function createStyle(model: GradientModel): void {
  const style = figma.createPaintStyle();
  style.name = model.suggestedName;
  style.paints = [buildGradientPaint(model)];
}

function createFrame(model: GradientModel): SceneNode {
  const rect = figma.createRectangle();
  rect.resize(480, 320);
  rect.cornerRadius = 16;
  rect.name = model.suggestedName;
  rect.fills = [buildGradientPaint(model)];
  placeInViewport(rect);
  return rect;
}

/**
 * Reconstruct an organic mesh as a clipped frame of blurred, additively-lit
 * ellipses — the "Complex Organic Mesh" output architecture from the PRD.
 */
function detachMesh(model: GradientModel): SceneNode {
  const W = 480;
  const H = 320;
  const frame = figma.createFrame();
  frame.name = `${model.suggestedName} · Mesh`;
  frame.resize(W, H);
  frame.clipsContent = true;
  frame.cornerRadius = 16;

  // Base fill = darkest / first stop so gaps between blobs read intentionally.
  const base = model.stops[0]?.color ?? { r: 0.1, g: 0.1, b: 0.12, a: 1 };
  frame.fills = [{ type: "SOLID", color: { r: base.r, g: base.g, b: base.b } }];

  const blobs = model.blobs.slice(0, 6); // PRD edge case: cap mesh nodes at 6.
  for (const blob of blobs) {
    frame.appendChild(makeBlob(blob, W, H));
  }

  placeInViewport(frame);
  return frame;
}

function makeBlob(blob: MeshBlob, W: number, H: number): EllipseNode {
  const ellipse = figma.createEllipse();
  const d = blob.radius * Math.min(W, H) * 2;
  ellipse.resize(d, d);
  ellipse.x = blob.cx * W - d / 2;
  ellipse.y = blob.cy * H - d / 2;
  ellipse.fills = [
    { type: "SOLID", color: { r: blob.color.r, g: blob.color.g, b: blob.color.b } },
  ];
  ellipse.opacity = blob.color.a;
  ellipse.blendMode = "SCREEN"; // additive glow, like overlapping light sources
  ellipse.effects = [
    {
      type: "LAYER_BLUR",
      radius: Math.min(120, Math.max(20, blob.blur)), // PRD: 30–120px, capped
      visible: true,
    } as BlurEffect,
  ];
  ellipse.name = "Color Blob";
  return ellipse;
}

function placeInViewport(node: SceneNode): void {
  const { x, y } = figma.viewport.center;
  node.x = Math.round(x - node.width / 2);
  node.y = Math.round(y - node.height / 2);
  figma.currentPage.appendChild(node);
  figma.currentPage.selection = [node];
}

// ---------------------------------------------------------------------------
// Message plumbing
// ---------------------------------------------------------------------------

function post(msg: CodeToUi): void {
  figma.ui.postMessage(msg);
}

figma.ui.onmessage = async (msg: UiToCode) => {
  switch (msg.type) {
    case "ready":
      await reportSelection();
      break;

    case "apply-gradient": {
      const n = applyToSelection(msg.model);
      post({ type: "applied", ok: n > 0 });
      figma.notify(
        n > 0
          ? `Applied gradient to ${n} layer${n === 1 ? "" : "s"}.`
          : "Nothing selected — try 'Create Frame' instead.",
        { error: n === 0 },
      );
      break;
    }

    case "create-style":
      createStyle(msg.model);
      figma.notify(`Created paint style “${msg.model.suggestedName}”.`);
      break;

    case "create-frame":
      createFrame(msg.model);
      figma.notify("Created a new frame with the gradient.");
      break;

    case "detach-mesh":
      detachMesh(msg.model);
      figma.notify("Detached editable vector mesh group.");
      break;

    case "resize":
      figma.ui.resize(UI_WIDTH, Math.round(Math.min(720, Math.max(480, msg.height))));
      break;

    case "notify":
      figma.notify(msg.message, { error: msg.error });
      break;
  }
};

figma.on("selectionchange", () => {
  void reportSelection();
});

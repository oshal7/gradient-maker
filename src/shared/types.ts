// Shared type contract between the sandbox (code.ts) and the UI (ui.ts).
// Both threads import from here so message payloads stay in sync.

export type GradientType =
  | "GRADIENT_LINEAR"
  | "GRADIENT_RADIAL"
  | "GRADIENT_ANGULAR"
  | "GRADIENT_DIAMOND";

/** How the AI deconstruction engine classified the source image. */
export type Geometry = "linear" | "radial" | "angular" | "mesh" | "solid";

/** A single color stop, positions normalized 0..1. Colors are 0..1 RGBA. */
export interface Stop {
  position: number;
  color: { r: number; g: number; b: number; a: number };
}

/** A blurred color blob used to reconstruct organic mesh gradients. */
export interface MeshBlob {
  /** Center, normalized 0..1 relative to the target box. */
  cx: number;
  cy: number;
  /** Radius, normalized to the smaller box dimension. */
  radius: number;
  color: { r: number; g: number; b: number; a: number };
  blur: number;
}

/** The full result of analyzing an image, produced in the UI thread. */
export interface GradientModel {
  geometry: Geometry;
  type: GradientType;
  angle: number; // degrees, 0..360
  stops: Stop[];
  blobs: MeshBlob[];
  grain: number; // noise density %, 0..25
  blur: number; // layer blur px for mesh mode
  suggestedName: string; // e.g. "Gradient/Indigo-Violet-Glow"
}

// ---- UI  ->  sandbox ----
export type UiToCode =
  | { type: "apply-gradient"; model: GradientModel }
  | { type: "create-style"; model: GradientModel }
  | { type: "create-frame"; model: GradientModel }
  | { type: "detach-mesh"; model: GradientModel }
  | { type: "copy-code"; payload: string } // for the toast only
  | { type: "resize"; height: number }
  | { type: "notify"; message: string; error?: boolean }
  | { type: "ready" };

// ---- sandbox  ->  UI ----
export type CodeToUi =
  | {
      type: "selection";
      hasImage: boolean;
      hasTarget: boolean;
      // Raw image bytes of a selected image fill, for auto-analysis.
      imageBytes?: Uint8Array;
    }
  | { type: "applied"; ok: boolean };

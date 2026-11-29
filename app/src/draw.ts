// Small helpers for drawing on a canvas, shared by the screens that chart things.

import { currentTextSize } from "./data/settings";

/** A colour (or other value) from the current theme. */
export const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** The app's text size as a factor (1.4 at 140%). The whole window is scaled by it. */
export const zoom = () => currentTextSize() / 100;

/**
 * Size a canvas for drawing. Drawing is done in the page's own units; the
 * canvas holds enough pixels for the screen and the text size, so it stays
 * sharp when the window is zoomed.
 */
export function fit(canvas: HTMLCanvasElement, height: number): { g: CanvasRenderingContext2D; W: number; H: number } {
  const dpr = (window.devicePixelRatio || 1) * zoom();
  const W = canvas.clientWidth || 600;
  canvas.style.height = `${height}px`;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(height * dpr);
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, height);
  return { g, W, H: height };
}

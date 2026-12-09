// Small drawn symbols for buttons, in place of characters such as ⏪ ⏩ ▶ that
// Windows can show as colour emoji (iyc 2026-12-08). They take the button's text
// colour and size with its text.

export type Icon = "back" | "forward" | "play" | "pause" | "left" | "right";

const SHAPES: Record<Icon, string> = {
  back: "M11 3 3 8l8 5zM15 3 7 8l8 5z",
  forward: "M5 3l8 5-8 5zM1 3l8 5-8 5z",
  play: "M4 2.5l10 5.5-10 5.5z",
  pause: "M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z",
  left: "M11 3 4 8l7 5z",
  right: "M5 3l7 5-7 5z",
};

export function icon(name: Icon): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", SHAPES[name]);
  path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}

/** Put a symbol and words in a button: the symbol first, or after the words. */
export function labelWith(b: HTMLElement, name: Icon, words: string, after = false): HTMLElement {
  b.replaceChildren(...(after ? [words, icon(name)] : [icon(name), words]));
  b.classList.add("has-icon");
  return b;
}

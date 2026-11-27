/** Small DOM helpers shared by the popup and the options page. */

export type PillVariant = "ok" | "cloud" | "warm" | "err" | "";

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function pillNode(text: string, variant: PillVariant): HTMLSpanElement {
  const node = el("span", variant ? `pill pill--${variant}` : "pill");
  node.append(el("span", "dot"), document.createTextNode(text));
  return node;
}

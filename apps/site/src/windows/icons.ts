// SPDX-License-Identifier: MIT
export function icon(name: string) {
  const el = document.createElement("i");
  el.dataset.icon = name;
  el.setAttribute("aria-hidden", "true");
  return el;
}

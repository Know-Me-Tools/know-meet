import type { KeyboardEvent } from "react";

const TAB_STOP = "button, a[href], input, select, textarea, summary, [tabindex], [contenteditable]";

export function keepTabWithinPanel(event: KeyboardEvent<HTMLElement>): void {
  const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(TAB_STOP)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(":disabled") &&
      !element.closest("[hidden], [inert]") &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility === "visible",
  );
  const edge = event.shiftKey ? stops[0] : stops.at(-1);
  if (edge !== document.activeElement) return;
  event.preventDefault();
  (event.shiftKey ? stops.at(-1) : stops[0])?.focus({ preventScroll: true });
}

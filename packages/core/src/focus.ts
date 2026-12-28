/**
 * Pure focus-trap math for modal dialogs (no DOM access).
 *
 * `count` is the number of focusable elements inside the dialog, `current` the
 * index of the focused one (-1 when focus is outside the list, e.g. on the
 * dialog container). Returns the index to move focus to when Tab/Shift+Tab
 * would otherwise leave the dialog, or `null` to let the browser handle it.
 */
export function trapFocusIndex(count: number, current: number, shift: boolean): number | null {
  if (count <= 0) return -1;
  if (shift) return current <= 0 ? count - 1 : null;
  return current < 0 || current >= count - 1 ? 0 : null;
}

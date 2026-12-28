import { describe, expect, it } from "vitest";
import { trapFocusIndex } from "./focus.js";

describe("trapFocusIndex", () => {
  it("wraps forward Tab from the last control to the first", () => {
    expect(trapFocusIndex(3, 2, false)).toBe(0);
  });
  it("wraps Shift+Tab from the first control (or the container) to the last", () => {
    expect(trapFocusIndex(3, 0, true)).toBe(2);
    expect(trapFocusIndex(3, -1, true)).toBe(2);
  });
  it("pulls focus in when it is outside the dialog", () => {
    expect(trapFocusIndex(3, -1, false)).toBe(0);
  });
  it("leaves in-between moves to the browser", () => {
    expect(trapFocusIndex(3, 1, false)).toBeNull();
    expect(trapFocusIndex(3, 1, true)).toBeNull();
  });
  it("signals the container when there is nothing focusable", () => {
    expect(trapFocusIndex(0, -1, false)).toBe(-1);
  });
});

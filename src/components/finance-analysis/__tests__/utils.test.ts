import { expect, it } from "vitest";
import { deltaPct } from "../utils";

it("deltaPct guard prev null/0, base âm vẫn đúng hướng", () => {
  expect(deltaPct(120, 100)).toBeCloseTo(20);
  expect(deltaPct(80, 100)).toBeCloseTo(-20);
  expect(deltaPct(100, 0)).toBeNull();
  expect(deltaPct(100, null)).toBeNull();
  expect(deltaPct(100, undefined)).toBeNull();
  // base âm (lỗ -100 → lãi 50): cải thiện → dương
  expect(deltaPct(50, -100)).toBeCloseTo(150);
});

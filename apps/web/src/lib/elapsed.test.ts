import { expect, it } from "vitest";
import { formatElapsed } from "./elapsed";

it("formats the time since a job was created", () => {
  const start = "2026-12-22T00:00:00Z";
  const at = (seconds: number) => Date.parse(start) + seconds * 1000;
  expect(formatElapsed(start, at(7))).toBe("0:07");
  expect(formatElapsed(start, at(750))).toBe("12:30");
  expect(formatElapsed(start, at(3723))).toBe("1:02:03");
  expect(formatElapsed(start, at(-5))).toBe("0:00");
  expect(formatElapsed("unknown", at(0))).toBeNull();
});

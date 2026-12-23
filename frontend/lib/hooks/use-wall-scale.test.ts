import { describe, expect, it } from "vitest"
import { wallScale } from "./use-wall-scale"

describe("wallScale", () => {
  it.each([
    ["a 1080p wall", 1920, 1080, 1.5],
    ["a 1080p wall with the browser's bars", 1920, 945, 1.5],
    ["a 1440p wall", 2560, 1440, 2],
    ["a 4K wall", 3840, 2160, 3],
    ["a laptop", 1366, 768, 1],
    ["a wide, low window", 2560, 500, 1],
    ["a phone", 390, 844, 1],
  ])("%s", (_name, width, height, scale) => {
    expect(wallScale(width, height)).toBe(scale)
  })
})

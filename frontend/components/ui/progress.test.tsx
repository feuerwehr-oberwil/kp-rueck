import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { Progress } from "./progress"

describe("Progress", () => {
  // Astra kp-rueck-24: the value filled the bar but never reached the progressbar role.
  it("tells a screen reader its value", () => {
    render(<Progress value={40} />)
    const bar = screen.getByRole("progressbar")
    expect(bar.getAttribute("aria-valuenow")).toBe("40")
    expect(bar.getAttribute("aria-valuemax")).toBe("100")
  })

  it("clamps a value past 100, so the full bar is announced as 100, not as unknown", () => {
    render(<Progress value={140} />)
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100")
  })
})

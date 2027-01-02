import { expect, it } from "vitest"
import { sameName } from "./not-checked-in"

it("reads two spellings of one name as the server does: case, spacing, «ß» as «ss»", () => {
  expect(sameName("Groß  Hans", " gross hans")).toBe(true)
  expect(sameName("Gross Hans", "Gross Hansi")).toBe(false)
})

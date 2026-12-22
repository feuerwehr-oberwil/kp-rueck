import { describe, expect, it, vi } from "vitest"

import type { DispatchResource } from "@/lib/command-dispatch"
import type { Operation } from "@/lib/contexts/operations-context"
import type { GroupResources } from "@/lib/types/groups"
import { assignedVehicle, crewMember, makeOperation } from "@/test-utils/operation-fixtures"

import { renderHook } from "@testing-library/react"

import {
  holding,
  runDispatch,
  useCommandDispatch,
  type CommandDispatchDeps,
  type DispatchCommand,
} from "./use-command-dispatch"

const EMPTY: GroupResources = { vehicles: [], personnel: [], materials: [] }

function operation(overrides: Partial<Operation> = {}): Operation {
  return makeOperation({
    id: "inc-14",
    number: 14,
    ...overrides,
  })
}

const TLF: DispatchResource = { kind: "vehicle", id: "v-tlf", name: "TLF", incidentIds: [], outOfService: false }
const MUSTER: DispatchResource = { kind: "person", id: "p-muster", name: "Muster Peter", incidentIds: [] }
const PUMPE: DispatchResource = { kind: "material", id: "m-pumpe", name: "Tauchpumpe", incidentIds: [], outOfService: false }

function command(overrides: Partial<DispatchCommand> = {}): DispatchCommand {
  return {
    kind: "dispatch",
    incident: { id: "inc-14", number: 14, label: "Bachweg 3", status: "incoming", priority: "medium" },
    assign: [TLF, MUSTER].map((target) => ({ target, alreadyHere: false, elsewhere: [] })),
    status: null,
    priority: null,
    noop: false,
    ...overrides,
  }
}

/**
 * A tiny board: assigning lands immediately, unless `refuse` names the resource.
 * `askFor` opens the Doppelbelegung prompt, answered «verschieben» (`keep`:
 * «auf beiden führen») a moment later; `askLate` is a vehicle whose driver
 * question comes a few round trips after it landed — settling meanwhile.
 * `others` are further Einsätze (sources a move takes resources off).
 * `reko` lands as the Reko, its row id arriving with the POST a moment later
 * (settling meanwhile, like `assignRekoPersonToOperation`).
 * `moveQuestion`: a status move raises a question («Kein Fahrzeug vor Ort»), answered a
 * moment later – «cancel» puts the card back, «stand» lets the move stand.
 */
function board(
  start: Operation,
  {
    refuse = [] as string[],
    askFor = [] as string[],
    keep = false,
    askLate = [] as string[],
    others = [] as Operation[],
    reko = [] as string[],
    moveQuestion = null as "cancel" | "stand" | null,
  } = {},
) {
  let current = start
  let rest = others
  let question = false
  let settling = false
  let moveQuestionOpen = false
  const order: string[] = []
  const deps: CommandDispatchDeps = {
    getOperation: () => current,
    getOperations: () => [current, ...rest],
    getGroupsHolding: () => [],
    labelOf: (op) => `Einsatz ${op.number}`,
    restore: vi.fn(async () => true),
    isQuestionOpen: () => question || settling,
    assign: (resource) => {
      order.push(`assign:${resource.name}`)
      if (askFor.includes(resource.name)) {
        question = true
        setTimeout(() => {
          order.push(`answer:${resource.name}`)
          question = false
          if (!keep) rest = rest.map((op) => ({ ...op, crew: op.crew.filter((m) => m.personnelId !== resource.id), vehicles: op.vehicles.filter((v) => v.vehicleId !== resource.id) }))
          land(resource)
        }, 5)
        return
      }
      if (refuse.includes(resource.name)) return
      if (reko.includes(resource.name)) {
        current = { ...current, assignedReko: { id: resource.id, name: resource.name } }
        settling = true
        setTimeout(() => {
          order.push(`reko-row:${resource.name}`)
          current = { ...current, assignedReko: { id: resource.id, name: resource.name, assignmentId: "r-1" } }
          settling = false
        }, 4)
        return
      }
      land(resource)
      if (askLate.includes(resource.name)) {
        settling = true
        setTimeout(() => {
          order.push(`late-question:${resource.name}`)
          settling = false
          question = true
          setTimeout(() => {
            order.push(`late-answer:${resource.name}`)
            question = false
          }, 5)
        }, 4)
      }
    },
    setPriority: (_id, priority) => {
      order.push(`priority:${priority}`)
      current = { ...current, priority }
    },
    moveStatus: (_id, status, previous) => {
      order.push(`status:${status}`)
      current = { ...current, status }
      if (moveQuestion) {
        moveQuestionOpen = true
        setTimeout(() => {
          order.push(`answer:${moveQuestion}`)
          if (moveQuestion === "cancel") current = { ...current, status: previous }
          moveQuestionOpen = false
        }, 5)
      }
      return true
    },
    isMoveQuestionOpen: () => moveQuestionOpen,
    revertPriority: (_id, priority) => {
      current = { ...current, priority }
    },
    revertStatus: (_id, status) => {
      current = { ...current, status }
    },
    removeCrew: vi.fn((_id: string, personnelId: string) => {
      current = { ...current, crew: current.crew.filter((entry) => entry.personnelId !== personnelId) }
    }),
    removeReko: vi.fn(),
    removeVehicle: vi.fn((_id: string, vehicleId: string) => {
      current = { ...current, vehicles: current.vehicles.filter((entry) => entry.vehicleId !== vehicleId) }
    }),
    removeMaterial: vi.fn(),
    unassignGroupResource: vi.fn(),
    report: vi.fn(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 1))),
  }
  function land(resource: DispatchResource) {
    if (resource.kind === "person") current = { ...current, crew: [...current.crew, crewMember(resource.name, resource.id)] }
    if (resource.kind === "vehicle") current = { ...current, vehicles: [...current.vehicles, assignedVehicle(resource.name, { vehicleId: resource.id })] }
    if (resource.kind === "material") current = { ...current, materials: [...current.materials, resource.id] }
  }
  return {
    deps,
    order,
    get current() {
      return current
    },
    set current(next: Operation) {
      current = next
    },
  }
}

describe("runDispatch", () => {
  it("assigns every resource through the drop path and reports what landed", async () => {
    const b = board(operation())
    const outcome = await runDispatch(command(), b.deps)
    expect(b.order).toEqual(["assign:TLF", "assign:Muster Peter"])
    expect(outcome?.assigned.map((resource) => resource.id)).toEqual(["v-tlf", "p-muster"])
    expect(b.deps.report).toHaveBeenCalledTimes(1)
  })

  it("asks one question at a time: the next resource waits for the prompt", async () => {
    const b = board(operation(), { askFor: ["TLF"] })
    await runDispatch(command(), b.deps)
    expect(b.order).toEqual(["assign:TLF", "answer:TLF", "assign:Muster Peter"])
  })

  it("waits for a question that comes late, like the driver prompt after a vehicle", async () => {
    const b = board(operation(), { askLate: ["TLF"] })
    await runDispatch(command(), b.deps)
    expect(b.order).toEqual(["assign:TLF", "late-question:TLF", "late-answer:TLF", "assign:Muster Peter"])
  })

  it("remembers where «Jetzt verschieben» took a resource from", async () => {
    const elsewhere = operation({ id: "inc-12", number: 12, crew: [crewMember("Muster Peter", MUSTER.id)] })
    const b = board(operation(), { askFor: ["Muster Peter"], others: [elsewhere] })
    const outcome = await runDispatch(command(), b.deps)
    expect(outcome?.moved).toEqual([
      { kind: "personnel", operationId: "inc-12", personId: "p-muster", name: "Muster Peter", targetLabel: "Einsatz 12" },
    ])
  })

  it("«auf beiden führen» moved nothing", async () => {
    const elsewhere = operation({ id: "inc-12", number: 12, crew: [crewMember("Muster Peter", MUSTER.id)] })
    const b = board(operation(), { askFor: ["Muster Peter"], keep: true, others: [elsewhere] })
    expect((await runDispatch(command(), b.deps))?.moved).toEqual([])
  })

  it("leaves alone what is already there and does not claim it", async () => {
    const b = board(operation({ vehicles: [assignedVehicle("TLF", { vehicleId: TLF.id })] }))
    const outcome = await runDispatch(command(), b.deps)
    expect(b.order).toEqual(["assign:Muster Peter"])
    expect(outcome?.assigned.map((resource) => resource.id)).toEqual(["p-muster"])
  })

  it("reports only what landed — a refused or cancelled resource is not claimed", async () => {
    const b = board(operation(), { refuse: ["TLF"] })
    const outcome = await runDispatch(command(), b.deps)
    expect(outcome?.assigned.map((resource) => resource.id)).toEqual(["p-muster"])
  })

  it("says nothing when nothing changed", async () => {
    const b = board(operation(), { refuse: ["TLF", "Muster Peter"] })
    expect(await runDispatch(command(), b.deps)).toBeNull()
    expect(b.deps.report).not.toHaveBeenCalled()
  })

  it("moves the status last, after the crew is on", async () => {
    const b = board(operation())
    await runDispatch(command({ status: "enroute", priority: "high" }), b.deps)
    expect(b.order).toEqual(["assign:TLF", "assign:Muster Peter", "priority:high", "status:enroute"])
  })

  it("holds the receipt while the move's question is open: «→ Status» only when the move stands", async () => {
    const muster = [{ target: MUSTER, alreadyHere: false, elsewhere: [] }]
    const run = async (answer: "cancel" | "stand", assign: DispatchCommand["assign"]) => {
      const b = board(operation({ status: "active" }), { moveQuestion: answer })
      b.deps.report = vi.fn(() => b.order.push("report"))
      return { b, outcome: await runDispatch(command({ assign, status: "returning" }), b.deps) }
    }

    // «14 muster rückfahrt» → «Kein Fahrzeug vor Ort» → «Abbrechen»: Muster is on, the card is back.
    const cancelled = await run("cancel", muster)
    expect(cancelled.b.order).toEqual(["assign:Muster Peter", "status:returning", "answer:cancel", "report"])
    expect(cancelled.outcome?.assigned.map((resource) => resource.id)).toEqual(["p-muster"])
    expect(cancelled.outcome?.status).toBeNull()

    // The status alone, cancelled: nothing happened, nothing is said.
    expect((await run("cancel", [])).b.order).toEqual(["status:returning", "answer:cancel"])

    // «Trotzdem beenden»: the move stands and is said – after the answer.
    const stands = await run("stand", [])
    expect(stands.b.order).toEqual(["status:returning", "answer:stand", "report"])
    expect(stands.outcome?.status).toEqual({ from: "active", to: "returning" })
  })
})

describe("useCommandDispatch", () => {
  it("runs commands typed in a row one after the other, never interleaved", async () => {
    const b = board(operation(), { askFor: ["TLF"] })
    const { result } = renderHook(() => useCommandDispatch(b.deps))
    const first = result.current(command({ assign: [{ target: TLF, alreadyHere: false, elsewhere: [] }] }))
    const second = result.current(command({ assign: [{ target: MUSTER, alreadyHere: false, elsewhere: [] }] }))
    await Promise.all([first, second])
    expect(b.order).toEqual(["assign:TLF", "answer:TLF", "assign:Muster Peter"])
  })
})

describe("undo", () => {
  async function dispatched(start = operation(), extra: Partial<DispatchCommand> = {}) {
    const b = board(start)
    await runDispatch(command({ assign: [TLF, MUSTER, PUMPE].map((target) => ({ target, alreadyHere: false, elsewhere: [] })), ...extra }), b.deps)
    const undo = (b.deps.report as ReturnType<typeof vi.fn>).mock.calls[0][1] as () => Promise<void>
    return { b, undo }
  }

  it("takes off exactly what the command put on", async () => {
    const { b, undo } = await dispatched(operation({ crew: [crewMember("Schon Da")] }))
    await undo()
    expect(b.deps.removeVehicle).toHaveBeenCalledWith("inc-14", TLF.id)
    expect(b.deps.removeCrew).toHaveBeenCalledWith("inc-14", MUSTER.id)
    expect(b.deps.removeMaterial).toHaveBeenCalledWith("inc-14", "m-pumpe")
    expect(b.current.crew).toEqual([crewMember("Schon Da")])
  })

  it("puts a moved resource back where it came from, after taking it off here", async () => {
    const elsewhere = operation({ id: "inc-12", number: 12, crew: [crewMember("Muster Peter", MUSTER.id)] })
    const b = board(operation(), { askFor: ["Muster Peter"], others: [elsewhere] })
    await runDispatch(command({ assign: [{ target: MUSTER, alreadyHere: false, elsewhere: [12] }] }), b.deps)
    const undo = (b.deps.report as ReturnType<typeof vi.fn>).mock.calls[0][1] as () => Promise<void>
    await undo()
    expect(b.deps.removeCrew).toHaveBeenCalledWith("inc-14", MUSTER.id)
    expect(b.deps.restore).toHaveBeenCalledWith(expect.objectContaining({ kind: "personnel", operationId: "inc-12" }))
    // Off here first, then back there – the restore must find the person free.
    const removeOrder = (b.deps.removeCrew as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]
    const restoreOrder = (b.deps.restore as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]
    expect(removeOrder).toBeLessThan(restoreOrder)
  })

  it("waits for a Reko's POST and undoes exactly the row it made", async () => {
    const b = board(operation(), { reko: ["Muster Peter"] })
    await runDispatch(command({ assign: [{ target: MUSTER, alreadyHere: false, elsewhere: [] }] }), b.deps)
    // Reported (Undo offered) only once the row's id is on the card.
    expect(b.order).toEqual(["assign:Muster Peter", "reko-row:Muster Peter"])
    const [outcome, undo] = (b.deps.report as ReturnType<typeof vi.fn>).mock.calls[0] as [{ rekoAssignmentId?: string }, () => Promise<void>]
    expect(outcome.rekoAssignmentId).toBe("r-1")
    await undo()
    expect(b.deps.removeReko).toHaveBeenCalledWith("inc-14", "r-1")
  })

  it("does not touch a resource somebody already took off meanwhile", async () => {
    const { b, undo } = await dispatched()
    b.current = { ...b.current, vehicles: [] }
    await undo()
    expect(b.deps.removeVehicle).not.toHaveBeenCalled()
  })

  it("puts status and priority back only while they still read what it set", async () => {
    const first = await dispatched(operation(), { status: "active", priority: "high" })
    await first.undo()
    expect(first.b.current).toMatchObject({ status: "incoming", priority: "medium" })

    const second = await dispatched(operation(), { status: "active", priority: "high" })
    // Another operator moved it on and lowered it in between.
    second.b.current = { ...second.b.current, status: "returning", priority: "low" }
    await second.undo()
    expect(second.b.current).toMatchObject({ status: "returning", priority: "low" })
  })
})

describe("holding", () => {
  it("finds a person as crew, as Reko, or on the Auftrag of a grouped stop", () => {
    const resources: GroupResources = {
      ...EMPTY,
      personnel: [{ assignmentId: "ga-1", resourceId: "p-muster", name: "Muster Peter" }],
    }
    expect(holding(operation({ crew: [crewMember("Muster Peter", MUSTER.id)] }), MUSTER)).toEqual({ where: "crew" })
    expect(holding(operation({ assignedReko: { id: "p-muster", name: "Muster Peter" } }), MUSTER)).toEqual({
      where: "reko",
    })
    expect(holding(operation({ groupId: "g-1", auftragResources: resources }), MUSTER)).toEqual({
      where: "route",
      groupId: "g-1",
      assignmentId: "ga-1",
    })
    expect(holding(operation(), MUSTER)).toBeNull()
  })
})

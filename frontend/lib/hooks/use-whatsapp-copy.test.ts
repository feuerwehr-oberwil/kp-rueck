import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

import type { Material, Operation } from "@/lib/contexts/operations-context";

const getIncidentRekoReports = vi.fn();
const copyToClipboardAsync = vi.fn();
const formatWhatsAppMessage = vi.fn();

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    getIncidentRekoReports: (...args: unknown[]) =>
      getIncidentRekoReports(...args),
  },
}));

vi.mock("@/lib/utils", () => ({
  copyToClipboardAsync: (...args: unknown[]) => copyToClipboardAsync(...args),
  copyToClipboard: vi.fn(),
  cn: (...inputs: unknown[]) => inputs.join(" "),
}));

vi.mock("@/lib/whatsapp-formatter", () => ({
  formatWhatsAppMessage: (...args: unknown[]) => formatWhatsAppMessage(...args),
}));

const driverState = vi.hoisted(() => ({ drivers: new Map(), loaded: true }));
vi.mock("@/lib/hooks/use-vehicle-drivers", () => ({ useVehicleDriverState: () => driverState }));
vi.mock("@/lib/contexts/groups-context", () => ({ useGroups: () => ({ groups: [] }) }));

const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    success: (...args: unknown[]) => toastSuccess(...args),
  },
}));

import { useWhatsAppCopy } from "./use-whatsapp-copy";
import { makeOperation } from "@/test-utils/operation-fixtures"

const baseOp = (overrides: Partial<Operation> = {}): Operation =>
  makeOperation({
    id: "op-1",
    location: "Bahnhof",
    dispatchTime: new Date(),
    priority: "low",
    coordinates: [47.5, 7.5],
    ...overrides,
  });

const materials: Material[] = [];
const renderCopy = (operation: Operation | null) => renderHook(() => useWhatsAppCopy({ operation, materials }));

beforeEach(() => {
  getIncidentRekoReports.mockReset();
  copyToClipboardAsync.mockReset().mockResolvedValue(undefined);
  formatWhatsAppMessage.mockReset().mockReturnValue("formatted msg");
  toastError.mockReset();
  toastSuccess.mockReset();
  driverState.loaded = true;
});

describe("useWhatsAppCopy", () => {
  it("no-ops when operation is null", async () => {
    const { result } = renderCopy(null);
    await act(() => result.current.copy());
    expect(copyToClipboardAsync).not.toHaveBeenCalled();
  });

  it("formats and copies without fetching reko when no completed reko exists", async () => {
    const op = baseOp({ hasCompletedReko: false });
    const { result } = renderCopy(op);

    await act(async () => {
      result.current.copy();
    });

    expect(getIncidentRekoReports).not.toHaveBeenCalled();
    expect(formatWhatsAppMessage).toHaveBeenCalledWith(
      expect.objectContaining({ operation: op, rekoReport: null }),
    );
    expect(copyToClipboardAsync).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });

  it("fetches + uses the latest non-draft reko report when one exists", async () => {
    getIncidentRekoReports.mockResolvedValue([
      { id: "r1", is_draft: true },
      { id: "r2", is_draft: false },
      { id: "r3", is_draft: false },
    ]);
    const op = baseOp({ hasCompletedReko: true });
    const { result } = renderCopy(op);

    await act(async () => {
      result.current.copy();
    });

    await waitFor(() => expect(formatWhatsAppMessage).toHaveBeenCalled());
    const arg = formatWhatsAppMessage.mock.calls[0]?.[0] as {
      rekoReport: { id: string } | null;
    };
    expect(arg.rekoReport?.id).toBe("r3");
  });

  it.each([
    ["the read fails", () => getIncidentRekoReports.mockRejectedValue(new Error("offline"))],
    ["the server gives no filed report", () => getIncidentRekoReports.mockResolvedValue([{ id: "r1", is_draft: true }])],
  ])("says that the Reko is missing when %s – in the text and on the screen", async (_case, given) => {
    given();
    const { result } = renderCopy(baseOp({ hasCompletedReko: true }));

    await act(async () => {
      result.current.copy();
    });

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError.mock.calls[0]?.[0]).toBe("Ohne Reko kopiert");
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(formatWhatsAppMessage).toHaveBeenCalledWith(expect.objectContaining({ rekoReport: "unreadable" }));
  });

  it("claims no missing driver before the drivers are loaded", async () => {
    driverState.loaded = false;
    const { result } = renderCopy(baseOp());
    await act(async () => {
      result.current.copy();
    });
    await waitFor(() => expect(formatWhatsAppMessage).toHaveBeenCalled());
    expect(formatWhatsAppMessage).toHaveBeenCalledWith(expect.objectContaining({ vehicleDrivers: undefined }));
  });

  it("surfaces a toast error on clipboard failure", async () => {
    copyToClipboardAsync.mockRejectedValue(new Error("denied"));
    const op = baseOp();
    const { result } = renderCopy(op);

    await act(async () => {
      result.current.copy();
    });

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastError.mock.calls[0]?.[0]).toBe("Nicht kopiert");
  });
});

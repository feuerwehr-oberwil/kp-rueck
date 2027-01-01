import { expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ApiUser } from "@/lib/api-client";
import { renderWithIntl } from "@/test-utils/render-with-intl";

const { user, updateUser } = vi.hoisted(() => ({
  user: {
    id: "11111111-1111-1111-1111-111111111111",
    username: "meier",
    display_name: "Meier Anna",
    role: "editor",
    is_active: true,
    last_login: null,
    created_at: "2026-05-01T00:00:00Z",
  } satisfies ApiUser,
  updateUser: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  apiClient: { getUsers: async () => [user], updateUser, getStationDevices: async () => [] },
}));
vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({ user: null }),
}));

import { UserSettings } from "./user-settings";

it("says at the field that a user name is needed, and sends nothing", async () => {
  const actor = userEvent.setup();
  renderWithIntl(<UserSettings />);
  await actor.click(
    await screen.findByRole("button", { name: /Bearbeiten: Meier Anna|Meier Anna bearbeiten/ }),
  );
  const name = screen.getByLabelText(/Benutzername/);
  await actor.clear(name);
  await actor.type(name, "   ");
  await actor.click(screen.getByRole("button", { name: "Speichern" }));

  expect(name).toHaveAccessibleDescription(/Benutzername/);
  expect(name).toHaveFocus();
  expect(updateUser).not.toHaveBeenCalled();
});

it("lets an administrator allow a person who signed in with Microsoft, by a role", async () => {
  Object.assign(user, { role: "pending" });
  const actor = userEvent.setup();
  renderWithIntl(<UserSettings />);
  expect(await screen.findByText("Nicht freigegeben")).toBeInTheDocument();
  await actor.click(screen.getByRole("button", { name: /Bearbeiten: Meier Anna|Meier Anna bearbeiten/ }));
  const role = screen.getByRole("combobox");
  expect(role).toHaveTextContent("Noch keine Rolle – bitte wählen");

  await actor.click(role);
  await actor.click(await screen.findByRole("option", { name: "Betrachter" }));
  await actor.click(screen.getByRole("button", { name: "Speichern" }));
  expect(updateUser).toHaveBeenCalledWith(user.id, expect.objectContaining({ role: "viewer" }));
});

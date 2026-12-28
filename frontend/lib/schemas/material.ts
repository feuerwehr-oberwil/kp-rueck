import { z } from "zod";
import { translateOutsideReact } from "@/lib/i18n-messages";
import type { ApiMaterialResource, ApiMaterialUpdate } from "@/lib/api-client";

const materialStatusSchema = z.enum(["available", "unavailable"]);

// The limits are the API's (backend/app/schemas/materials.py), which refuses longer — or a
// blank type or location — with a 422.
// Each message is a function: zod asks for the text when a value fails, so it is in the page's
// language then, and nothing translates while this module loads (lib/i18n-messages.ts).
export const materialFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: () => translateOutsideReact("settings.validation.nameRequired") })
    .max(100, { error: () => translateOutsideReact("settings.validation.max100") }),
  type: z
    .string()
    .trim()
    .min(1, { error: () => translateOutsideReact("settings.validation.typeRequired") })
    .max(50, { error: () => translateOutsideReact("settings.validation.max50") }),
  status: materialStatusSchema,
  location: z
    .string()
    .trim()
    .min(1, { error: () => translateOutsideReact("settings.validation.locationRequired") })
    .max(100, { error: () => translateOutsideReact("settings.validation.max100") }),
  consumable: z.boolean(),
});

export type MaterialFormValues = z.input<typeof materialFormSchema>;

export const materialFormDefaults: MaterialFormValues = {
  name: "",
  type: "",
  status: "available",
  location: "",
  consumable: false,
};

/** What the edit dialog opens with for `material`. */
export function materialFormValuesFor(material: ApiMaterialResource): MaterialFormValues {
  return {
    name: material.name,
    type: material.type || "",
    status: material.status === "available" || material.status === "unavailable" ? material.status : "available",
    location: material.location || "",
    consumable: material.consumable ?? false,
  };
}

/**
 * The update an edit sends: only the fields that differ from what the dialog opened with.
 * An untouched field – readiness above all – must not overwrite what another desk set while
 * the dialog was open. Empty = nothing to send. The twin of `vehicleUpdateFor`.
 */
export function materialUpdateFor(opened: MaterialFormValues, values: MaterialFormValues): ApiMaterialUpdate {
  const update: ApiMaterialUpdate = {};
  if (values.name !== opened.name) update.name = values.name;
  if (values.type !== opened.type) update.type = values.type;
  if (values.status !== opened.status) update.status = values.status;
  if (values.location !== opened.location) update.location = values.location;
  if (values.consumable !== opened.consumable) update.consumable = values.consumable;
  return update;
}

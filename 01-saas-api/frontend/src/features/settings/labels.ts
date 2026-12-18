import type { CustomField } from "@/lib/api/responses";

export const FIELD_TYPE_LABEL: Record<CustomField["fieldType"], string> = {
  TEXT: "Text",
  NUMBER: "Number",
  DATE: "Date",
  DROPDOWN: "Dropdown",
  MULTI_SELECT: "Multi-select",
};

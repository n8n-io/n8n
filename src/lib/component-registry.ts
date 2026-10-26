import manifest from "../data/manifest.mock.json";

interface ApiEntry {
  name: string;
  type: string;
  description: string;
}

interface ComponentApi {
  source: string;
  props: (ApiEntry & { required: boolean; default: string | null })[];
  emits: ApiEntry[];
  slots: ApiEntry[];

}

export interface CssVariable {
  name: string;
  description: string;
}

export interface ReferenceCell {
  value: string;
  code: boolean;
  required?: boolean;
}

export interface ReferenceGroup {
  key: string;
  title: string;
  columns: string[];
  rows: ReferenceCell[][];
  empty: string;
}

const components = new Map<string, ComponentApi>(
  Object.entries(manifest.components satisfies Record<string, ComponentApi>),
);

/** Read a checked-in component API. Unknown names fail the docs build. */
export function getComponentApi(name: string): ComponentApi {
  const component = components.get(name);

  if (!component) {
    throw new Error(`Unknown component in RefTable: ${name}`);
  }

  return component;
}

function code(value: string | null): ReferenceCell {
  return { value: value ?? "—", code: value !== null };
}

function text(value: string): ReferenceCell {
  return { value: value || "—", code: false };
}

/** Share display values between HTML and Markdown without evaluating source expressions. */
export function getReferenceGroups(name: string, cssVariables: CssVariable[] = []): ReferenceGroup[] {
  const component = getComponentApi(name);

  return [
    {
      key: "props", title: "Props",
      columns: ["Prop", "Type", "Default"],
      rows: component.props.map((entry) => [{ ...code(entry.name), required: entry.required }, code(entry.type), { value: entry.default ?? "—", code: true }]),
      empty: "No props recorded in this manifest.",
    },
    {
      key: "emits", title: "Emits",
      columns: ["Name", "Type", "Default", "Description"],
      rows: component.emits.map((entry) => [code(entry.name), code(entry.type), code(null), text(entry.description)]),
      empty: "No emits recorded in this manifest.",
    },
    {
      key: "slots", title: "Slots",
      columns: ["Name", "Type", "Default", "Description"],
      rows: component.slots.map((entry) => [code(entry.name), code(entry.type), code(null), text(entry.description)]),
      empty: "No slots recorded in this manifest.",
    },
    {
      key: "variables", title: "Variables",
      columns: ["Name", "Description"],
      rows: cssVariables.map((entry) => [code(entry.name), text(entry.description)]),
      empty: "No public CSS variables documented on this page.",
    },
  ];
}

import { describe, expect, it } from "vitest";
import manifest from "../data/manifest.mock.json";
import { getComponentApi, getReferenceGroups } from "./component-registry.ts";

const [name] = Object.keys(manifest.components);

if (!name) {
  throw new Error("The manifest has no components");
}

describe("getComponentApi", () => {
  it("returns the manifest entry for a known component", () => {
    expect(getComponentApi(name)).toEqual(manifest.components[name as keyof typeof manifest.components]);
  });

  it("throws for an unknown component", () => {
    expect(() => getComponentApi("N8nDoesNotExist")).toThrow("Unknown component in RefTable: N8nDoesNotExist");
  });
});

describe("getReferenceGroups", () => {
  it("returns the groups in a fixed order", () => {
    expect(getReferenceGroups(name).map((group) => group.key)).toEqual(["props", "emits", "slots", "variables"]);
  });

  it("gives one row per prop, with required flag and default", () => {
    const api = getComponentApi(name);
    const props = getReferenceGroups(name)[0];

    expect(props?.rows).toHaveLength(api.props.length);
    props?.rows.forEach((row, index) => {
      const prop = api.props[index];
      expect(row[0]).toEqual({ value: prop?.name, code: true, required: prop?.required });
      expect(row[2]).toEqual({ value: prop?.default ?? "—", code: true });
    });
  });

  it("shows a dash for an empty default and description in emits and slots", () => {
    for (const group of getReferenceGroups(name).slice(1, 3)) {
      for (const row of group.rows) {
        expect(row[2]).toEqual({ value: "—", code: false });
        expect(row[3]?.value).not.toBe("");
      }
    }
  });

  it("formats CSS variables and uses an empty list by default", () => {
    expect(getReferenceGroups(name)[3]?.rows).toEqual([]);
    expect(
      getReferenceGroups(name, [
        { name: "--button--color", description: "Text colour" },
        { name: "--button--gap", description: "" },
      ])[3]?.rows,
    ).toEqual([
      [{ value: "--button--color", code: true }, { value: "Text colour", code: false }],
      [{ value: "--button--gap", code: true }, { value: "—", code: false }],
    ]);
  });

  it("throws for an unknown component", () => {
    expect(() => getReferenceGroups("N8nDoesNotExist")).toThrow("Unknown component in RefTable");
  });
});

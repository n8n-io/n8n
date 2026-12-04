import { describe, expect, it, vi } from "vitest";
import { useDocsFixture } from "./__tests__/docs-fixture.ts";
import { getDesignMarkdown, getIndexMarkdown, getPageMarkdown } from "./docs-markdown.ts";

vi.mock("./design-tokens.ts", () => ({
  getTokenSections: () => ["## Colours\n\nColour table", "## Icons\n\nIcon list"],
}));

useDocsFixture({
  "src/pages/components/button.mdx":
    "---\ntitle: Button\ndescription: Starts an action.\nrelated: [forms, 'missing', \"hidden-pattern\"]\n---\n\nButton body.\n",
  "src/pages/components/alert.mdx": '---\ntitle: "Alert [beta]"\n---\n\nShows a **status** | message.\n',
  "src/pages/components/plain.mdx": "No frontmatter here.\n",
  "src/pages/components/hidden.mdx": "---\ntitle: Hidden\nhide: true\n---\n",
  "src/pages/patterns/forms.mdx": "---\ntitle: Forms\ndescription: Collect input.\nrelated: [button]\n---\n\nForms body.\n",
  "src/pages/patterns/hidden-pattern.mdx": "---\ntitle: Secret\nhide: true\n---\n",
});

describe("getIndexMarkdown", () => {
  const index = () => getIndexMarkdown();

  it("starts with the title and links to DESIGN.md", () => {
    expect(index()).toMatch(/^# Design system documentation\n/);
    expect(index()).toContain("[DESIGN.md](/design.md)");
  });

  it("lists patterns before components", () => {
    expect(index().indexOf("## Patterns")).toBeLessThan(index().indexOf("## Components"));
  });

  it("sorts entries by title and links to the Markdown page", () => {
    const rows = index().split("\n").filter((line) => line.startsWith("| [") && line.includes("/components/"));

    expect(rows).toEqual([
      "| [Alert \\[beta\\]](/components/alert.md) | Shows a **status** &#124; message. |",
      "| [Button](/components/button.md) | Starts an action. |",
      "| [plain](/components/plain.md) | No frontmatter here. |",
    ]);
  });

  it("leaves out hidden pages", () => {
    expect(index()).not.toContain("Hidden");
    expect(index()).not.toContain("Secret");
  });

  it("ends the last table with a blank line", () => {
    expect(index()).toMatch(/\|\n\n$/);
  });
});

describe("getPageMarkdown", () => {
  it("returns undefined for missing or hidden pages", () => {
    expect(getPageMarkdown("components", "missing")).toBeUndefined();
    expect(getPageMarkdown("components", "hidden")).toBeUndefined();
  });

  it("adds related patterns and skips unknown or hidden slugs", () => {
    expect(getPageMarkdown("components", "button")).toBe(
      "# Button\n\nStarts an action.\n\nButton body.\n\n## Related patterns\n\n- [Forms](/patterns/forms.md): Collect input.\n",
    );
  });

  it("adds related components to pattern pages", () => {
    expect(getPageMarkdown("patterns", "forms")).toContain(
      "## Related components\n\n- [Button](/components/button.md): Starts an action.\n",
    );
  });

  it("has no related section without related pages", () => {
    expect(getPageMarkdown("components", "plain")).toBe("No frontmatter here.\n");
  });
});

describe("getDesignMarkdown", () => {
  it("joins the title and token sections", () => {
    expect(getDesignMarkdown()).toBe(
      "# n8n Design System\n\nDesign tokens and icon names for `@n8n/design-system`.\n\n## Colours\n\nColour table\n\n## Icons\n\nIcon list\n",
    );
  });
});

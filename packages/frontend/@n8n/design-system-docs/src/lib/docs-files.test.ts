import { describe, expect, it } from "vitest";
import { useDocsFixture } from "./__tests__/docs-fixture.ts";
import { isHidden, listPages, packagePath, readDemoSources, readPage } from "./docs-files.ts";

const writeFiles = useDocsFixture({
  "src/pages/components/button.mdx": "---\ntitle: Button\n---\nButton body",
  "src/pages/components/alert.mdx": "---\ntitle: Alert\n---\nAlert body",
  "src/pages/components/_template.mdx": "---\ntitle: Template\n---",
  "src/pages/components/secret.mdx": "---\ntitle: Secret\nhide: true\n---",
  "src/pages/components/notes.md": "Not an MDX page",
});

describe("packagePath", () => {
  it("resolves segments from the current working directory", () => {
    expect(packagePath("src", "pages")).toBe(`${process.cwd()}/src/pages`);
  });
});

describe("isHidden", () => {
  it("returns true when the frontmatter has hide: true", () => {
    expect(isHidden("---\ntitle: A\nhide: true\n---\nBody")).toBe(true);
  });

  it("allows a trailing comment after hide: true", () => {
    expect(isHidden("---\nhide: true # draft\n---")).toBe(true);
  });

  it("returns false when hide is false or missing", () => {
    expect(isHidden("---\nhide: false\n---")).toBe(false);
    expect(isHidden("---\ntitle: A\n---")).toBe(false);
  });

  it("ignores hide: true outside the frontmatter", () => {
    expect(isHidden("---\ntitle: A\n---\nhide: true")).toBe(false);
    expect(isHidden("hide: true")).toBe(false);
  });
});

describe("listPages", () => {
  it("lists public MDX pages sorted by slug", () => {
    expect(listPages("components")).toEqual([
      { slug: "alert", source: "---\ntitle: Alert\n---\nAlert body" },
      { slug: "button", source: "---\ntitle: Button\n---\nButton body" },
    ]);
  });

  it("returns an empty list for a group without pages", () => {
    expect(listPages("patterns")).toEqual([]);
  });
});

describe("readPage", () => {
  it("returns the source of a public page", () => {
    expect(readPage("components", "button")).toBe("---\ntitle: Button\n---\nButton body");
  });

  it("returns undefined for missing, private, and hidden pages", () => {
    expect(readPage("components", "missing")).toBeUndefined();
    expect(readPage("components", "_template")).toBeUndefined();
    expect(readPage("components", "secret")).toBeUndefined();
  });
});

describe("readDemoSources", () => {
  it("reads .vue files in nested folders, keyed by file name", () => {
    writeFiles({
      "src/components/demos/ButtonDemo.vue": "<template>button</template>",
      "src/components/demos/alert/AlertDemo.vue": "<template>alert</template>",
      "src/components/demos/readme.md": "skip",
    });

    expect(Object.fromEntries(readDemoSources())).toEqual({
      ButtonDemo: "<template>button</template>",
      AlertDemo: "<template>alert</template>",
    });
  });

  it("throws when two demos have the same name", () => {
    writeFiles({
      "src/components/demos/a/Demo.vue": "a",
      "src/components/demos/b/Demo.vue": "b",
    });

    expect(() => readDemoSources()).toThrow("Duplicate demo name: Demo");
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Read documentation sources directly from disk.
 * Astro endpoints and the CLI share this module, so it must not use Vite-only APIs such as `import.meta.glob`.
 * Paths resolve from the package root (`process.cwd()`). Astro and `pnpm run` both use the package root.
 */

export type PageGroup = "components" | "foundations";

export interface PageSource {
  slug: string;
  source: string;
}

/** Return an absolute path inside the package. */
export function packagePath(...segments: string[]): string {
  return resolve(process.cwd(), ...segments);
}

/** Return true for files that are private, such as `_template.mdx`. */
function isPrivate(name: string): boolean {
  return name.startsWith("_");
}

/** Return true when the frontmatter has `hide: true`. Pages are shown by default. */
export function isHidden(source: string): boolean {
  const yaml = source.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";

  return /^hide:\s*true\s*(?:#.*)?$/m.test(yaml);
}

/** List the public MDX pages in one group, sorted by slug. Hidden pages are not listed. */
export function listPages(group: PageGroup): PageSource[] {
  const directory = packagePath("src/pages", group);

  return readdirSync(directory)
    .filter((name) => name.endsWith(".mdx") && !isPrivate(name))
    .sort()
    .map((name) => ({
      slug: name.slice(0, -4),
      source: readFileSync(join(directory, name), "utf-8"),
    }))
    .filter((page) => !isHidden(page.source));
}

/** Read one public MDX page, or return undefined when it does not exist. */
export function readPage(group: PageGroup, slug: string): string | undefined {
  return listPages(group).find((page) => page.slug === slug)?.source;
}

/** Read all demo `.vue` files, keyed by file name without the extension. */
export function readDemoSources(): Map<string, string> {
  const directory = packagePath("src/components/demos");
  const demos = new Map<string, string>();

  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".vue")) {
      continue;
    }

    const name = entry.name.slice(0, -4);

    if (demos.has(name)) {
      throw new Error(`Duplicate demo name: ${name}`);
    }

    demos.set(name, readFileSync(join(entry.parentPath, entry.name), "utf-8"));
  }

  return demos;
}

/** Read the design system skill. */
export function readSkill(): string {
  return readFileSync(packagePath("skills/design-system/SKILL.md"), "utf-8");
}

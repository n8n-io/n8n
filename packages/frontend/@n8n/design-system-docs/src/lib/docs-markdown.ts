import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import remarkFrontmatter from "remark-frontmatter";
import remarkStringify from "remark-stringify";
import { componentMarkdown } from "./component-markdown.ts";
import { getTokenSections } from "./design-tokens.ts";
import { listPages, readPage, type PageGroup } from "./docs-files.ts";

/**
 * Generate the Markdown documentation for agents.
 * Astro endpoints serve this output on the site. `scripts/docs.ts` prints it without a server or build.
 */

interface IndexEntry {
  slug: string;
  title: string;
  description: string;
}

const processor = unified()
  .use(remarkParse)
  .use(remarkMdx)
  .use(remarkFrontmatter)
  .use(remarkStringify);

/** Use the opening paragraph when a page has no explicit description. */
function pageDescription(source: string): string {
  const paragraph = processor.parse(source).children.find((node) => node.type === "paragraph");

  return paragraph
    ? processor.stringify({ type: "root", children: [paragraph] }).trim()
    : "";
}

/** Read one plain `key: value` line from the frontmatter. */
function frontmatterField(source: string, key: string): string | undefined {
  const yaml = source.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";

  return yaml.match(new RegExp(`^${key}: (.+)$`, "m"))?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2");
}

/** Keep each value within a single Markdown table cell. */
function tableCell(value: string): string {
  return value.replaceAll("|", "&#124;").replace(/\s+/g, " ").trim();
}

/** Escape characters that would break a Markdown link label. */
function linkLabel(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
}

/** Return the title and description of each public page in a group, sorted by title. */
function indexEntries(group: PageGroup): IndexEntry[] {
  return listPages(group)
    .map(({ slug, source }) => ({
      slug: `${group}/${slug}`,
      title: frontmatterField(source, "title") ?? slug,
      description: frontmatterField(source, "description") ?? pageDescription(source),
    }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** Generate the Markdown index of design tokens, patterns, and public component pages. */
export function getIndexMarkdown(): string {
  const lines = [
    "# Design system documentation",
    "",
    "Choose the patterns and components needed for your task, then fetch their linked Markdown documentation before writing code.",
    "Links are relative to this documentation site's origin.",
    "",
    "## Design tokens",
    "",
    "Fetch [DESIGN.md](/design.md) for all colour, type, radius, shadow, and motion tokens, and all icon names.",
    "",
  ];

  for (const [title, group] of [["Patterns", "patterns"], ["Components", "components"]] as const) {
    lines.push(`## ${title}`, "", "| Page | Description |", "| --- | --- |");

    for (const entry of indexEntries(group)) {
      lines.push(`| [${tableCell(linkLabel(entry.title))}](/${entry.slug}.md) | ${tableCell(entry.description)} |`);
    }

    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

/** Generate the Markdown for one public page, or return undefined when it does not exist. */
export function getPageMarkdown(group: PageGroup, slug: string): string | undefined {
  const source = readPage(group, slug);

  if (source === undefined) {
    return undefined;
  }

  const related = relatedMarkdown(group, source);
  const markdown = componentMarkdown(source);

  return related ? `${markdown.trimEnd()}\n\n${related}\n` : markdown;
}

/** Return the group that `related` slugs point to. Patterns link to components, components link to patterns. */
function relatedGroup(group: PageGroup): PageGroup {
  return group === "patterns" ? "components" : "patterns";
}

/** Read the optional `related: [a, b]` array from the frontmatter. */
function relatedSlugs(source: string): string[] {
  const value = frontmatterField(source, "related");
  const list = value?.match(/^\[(.*)\]$/)?.[1];

  if (!list) {
    return [];
  }

  return list
    .split(",")
    .map((slug) => slug.trim().replace(/^(["'])(.*)\1$/, "$2"))
    .filter(Boolean);
}

/** Generate the "Related" section from the `related` frontmatter. Unknown or hidden pages are skipped. */
function relatedMarkdown(group: PageGroup, source: string): string | undefined {
  const target = relatedGroup(group);
  const pages = new Map(listPages(target).map((page) => [page.slug, page.source]));
  const lines = relatedSlugs(source)
    .filter((slug) => pages.has(slug))
    .map((slug) => {
      const page = pages.get(slug) ?? "";
      const title = frontmatterField(page, "title") ?? slug;
      const description = frontmatterField(page, "description");
      const link = `[${linkLabel(title)}](/${target}/${slug}.md)`;

      return description ? `- ${link}: ${description}` : `- ${link}`;
    });

  if (lines.length === 0) {
    return undefined;
  }

  const heading = target === "components" ? "Related components" : "Related patterns";

  return [`## ${heading}`, "", ...lines].join("\n");
}

/** Generate one Markdown file with all design tokens and icon names. */
export function getDesignMarkdown(): string {
  const parts = [
    "# n8n Design System\n\nDesign tokens and icon names for `@n8n/design-system`.",
    ...getTokenSections(),
  ];

  return `${parts.join("\n\n")}\n`;
}

import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import remarkFrontmatter from "remark-frontmatter";
import remarkStringify from "remark-stringify";
import { componentMarkdown } from "./component-markdown.ts";
import { foundationMarkdown } from "./foundation-markdown.ts";
import { listPages, readPage, readSkill, type PageGroup } from "./docs-files.ts";

/**
 * Generate the Markdown documentation for agents.
 * Astro endpoints serve this output on the site. `scripts/docs.ts` prints it without a server or build.
 */

interface IndexEntry {
  slug: string;
  title: string;
  description: string;
}

/** Foundation pages in `design.md`, in output order, with their section titles. */
const designSections = [
  { title: "Colours", file: "colour" },
  { title: "Type", file: "typography" },
  { title: "Radius", file: "radius" },
  { title: "Motion", file: "motion" },
  { title: "Shadow", file: "shadow" },
];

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

/** Generate grouped Markdown tables for public component and foundation pages. */
export function getIndexMarkdown(): string {
  const lines = [
    "# Design system documentation",
    "",
    "Choose the components and foundations needed for your task, then fetch their linked Markdown documentation before writing code.",
    "Links are relative to this documentation site's origin.",
    "",
  ];

  for (const [title, group] of [["Foundations", "foundations"], ["Components", "components"]] as const) {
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

  return group === "foundations" ? foundationMarkdown(source) : componentMarkdown(source);
}

/** Render a foundation page body under a level 2 section heading. */
function foundationSection(title: string, file: string): string {
  const source = readPage("foundations", file);

  if (source === undefined) {
    throw new Error(`Unknown foundation page: ${file}`);
  }

  const lines = foundationMarkdown(source).split("\n");
  const output = [`## ${title}`];
  let inFence = false;
  let titleRemoved = false;

  for (const line of lines) {
    if (/^(```|~~~)/.test(line)) {
      inFence = !inFence;
    }

    if (!inFence && !titleRemoved && /^# /.test(line)) {
      titleRemoved = true;
      continue;
    }

    output.push(!inFence && /^#{1,5} /.test(line) ? `#${line}` : line);
  }

  return output.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Render the component index as a Markdown table. */
function componentSection(): string {
  return [
    "## Components",
    "",
    "| Name | Description | Path |",
    "| --- | --- | --- |",
    ...indexEntries("components").map((entry) =>
      `| ${tableCell(entry.title)} | ${tableCell(entry.description)} | \`/${entry.slug}.md\` |`),
  ].join("\n");
}

/** Copy a level 2 section body from the design system skill. */
function skillSection(skill: string, heading: string): string {
  const match = skill.match(new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m"));

  if (!match?.[1]) {
    throw new Error(`Missing skill section: ${heading}`);
  }

  return `## ${heading}\n\n${match[1].trim()}`;
}

/** Generate one Markdown file with tokens, components, and rules. */
export function getDesignMarkdown(): string {
  const skill = readSkill();
  const parts = [
    "# n8n Design System\n\nTokens, components, and rules for `@n8n/design-system`. Paths are relative to this documentation site's origin.",
    ...designSections.map(({ title, file }) => foundationSection(title, file)),
    componentSection(),
    skillSection(skill, "Golden rules"),
    skillSection(skill, "References"),
  ];

  return `${parts.join("\n\n")}\n`;
}

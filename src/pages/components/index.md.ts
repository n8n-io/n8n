import type { APIRoute } from "astro";

const pages = import.meta.glob<{
  frontmatter: { title: string };
}>("./*.mdx", { eager: true });

/** Generate a Markdown index from the same public pages as the component endpoints. */
export const GET: APIRoute = function GET() {
  const components = [];

  for (const [path, page] of Object.entries(pages)) {
    const slug = path.slice(2, -4);

    if (slug.startsWith("_")) {
      continue;
    }

    components.push({ slug, title: page.frontmatter.title });
  }

  components.sort((a, b) => a.title.localeCompare(b.title));

  const lines = [
    "# Component documentation",
    "",
    "Choose the components needed for your task, then fetch their linked Markdown documentation before writing code.",
    "Links are relative to this documentation site's origin.",
    "",
  ];

  for (const component of components) {
    const title = component.title
      .replaceAll("\\", "\\\\")
      .replaceAll("[", "\\[")
      .replaceAll("]", "\\]")
      .replace(/\s+/g, " ");
    lines.push(`- [${title}](/components/${component.slug}.md)`);
  }

  return new Response(`${lines.join("\n")}\n`, {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
};

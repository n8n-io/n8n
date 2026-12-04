import type { APIRoute } from 'astro';

interface PageEntry {
  title: string;
  url: string;
  description: string;
  group: string | null;
}

const pages = import.meta.glob<{
  frontmatter: { title: string; description?: string; hide?: boolean };
}>(['/src/pages/**/*.mdx', '!/src/pages/**/_*.mdx'], { eager: true });

function getPageRegistry(): PageEntry[] {
  const registry: PageEntry[] = [];

  for (const [path, page] of Object.entries(pages)) {
    const relativePath = path.replace(/^\/src\/pages\//, '');

    if (
      page.frontmatter.hide === true ||
      relativePath.split('/').some((segment) => segment.startsWith('_'))
    ) {
      continue;
    }

    const route = relativePath.replace(/(?:^index|\/index)?\.mdx$/, '');

    registry.push({
      title: page.frontmatter.title,
      url: route ? `/${route}/` : '/',
      description: page.frontmatter.description ?? '',
      group: relativePath.includes('/') ? (relativePath.split('/')[0] ?? null) : null,
    });
  }

  /** DESIGN.md is a Markdown endpoint, not an MDX page, so add it here. */
  registry.push({
    title: 'DESIGN.md',
    url: '/design.md',
    description: 'All design tokens (colour, type, radius, shadow, motion) and icon names.',
    group: null,
  });

  const groupOrder: (string | null)[] = [null, 'patterns', 'components'];

  return registry.sort((a, b) => {
    const aIndex = groupOrder.indexOf(a.group);
    const bIndex = groupOrder.indexOf(b.group);
    const aRank = aIndex === -1 ? groupOrder.length : aIndex;
    const bRank = bIndex === -1 ? groupOrder.length : bIndex;

    return (
      aRank - bRank ||
      (a.group ?? '').localeCompare(b.group ?? '') ||
      a.title.localeCompare(b.title)
    );
  });
}

export const GET: APIRoute = function GET() {
  return new Response(JSON.stringify(getPageRegistry()), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};

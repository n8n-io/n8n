import type { APIRoute } from 'astro';
import { listSitePages, type SitePage } from '../lib/docs-files.ts';

/** DESIGN.md is a Markdown endpoint, not an MDX page, so the registry adds it. */
const DESIGN_PAGE: SitePage = {
	title: 'DESIGN.md',
	url: '/design.md',
	description: 'All design tokens (colour, type, radius, shadow, motion) and icon names.',
	group: null,
};

const GROUP_ORDER: Array<SitePage['group']> = [null, 'patterns', 'components'];

/** Return every public page for search, grouped in nav order and sorted by title. */
function getPageRegistry(): SitePage[] {
	return [...listSitePages(), DESIGN_PAGE].sort(
		(a, b) =>
			GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.title.localeCompare(b.title),
	);
}

export const GET: APIRoute = function GET() {
	return new Response(JSON.stringify(getPageRegistry()), {
		headers: { 'Content-Type': 'application/json; charset=utf-8' },
	});
};

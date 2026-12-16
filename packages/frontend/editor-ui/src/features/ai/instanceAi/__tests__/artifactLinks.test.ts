import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent } from 'vue';
import { useArtifactLinks } from '../artifactLinks';
import { createArtifactTestRouter } from './artifactTestRouter';

function setup(base: string) {
	let links!: ReturnType<typeof useArtifactLinks>;
	mount(
		defineComponent({
			setup() {
				links = useArtifactLinks();
				return () => null;
			},
		}),
		{ global: { plugins: [createArtifactTestRouter(base)] } },
	);
	return links;
}

const BASES = [
	{ base: '/', prefix: '' },
	{ base: '/n8n/', prefix: '/n8n' },
];

describe('useArtifactLinks', () => {
	it.each([
		['credential', '/n8n/home/credentials/res-1'],
		['data-table', '/n8n/home/datatables'],
		['agent', '/n8n/home/agents'],
		['mcp-server', '/n8n/home/mcp-servers'],
	] as const)('resolves a %s without a project to %s', (type, href) => {
		const { artifactHref } = setup('/n8n/');

		expect(artifactHref(type, 'res-1')).toBe(href);
	});

	it('has no link for an app without a project', () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const { artifactHref, artifactUrl, openArtifactInNewTab } = setup('/n8n/');

		expect(artifactHref('app', 'app-1')).toBeUndefined();
		expect(artifactUrl('app', 'app-1')).toBeUndefined();
		expect(openArtifactInNewTab('app', 'app-1')).toBe(false);
		expect(open).not.toHaveBeenCalled();
	});

	it.each(BASES)(
		'keeps the history base $base in hrefs, copied URLs and new tabs',
		({ base, prefix }) => {
			const open = vi.spyOn(window, 'open').mockReturnValue(null);
			const { artifactHref, artifactUrl, openArtifactInNewTab } = setup(base);

			expect(artifactHref('workflow', 'wf-1')).toBe(`${prefix}/workflow/wf-1`);
			expect(artifactHref('mcp-server', 'srv-1', 'project-1')).toBe(
				`${prefix}/projects/project-1/mcp-servers/srv-1`,
			);
			expect(artifactUrl('skill', 'skill-1')).toBe(
				`${window.location.origin}${prefix}/settings/context/skills?skillsFrom=assistant_artifact&skillId=skill-1`,
			);
			expect(openArtifactInNewTab('agent', 'agent-1', 'project-1')).toBe(true);
			expect(open).toHaveBeenCalledWith(
				`${prefix}/projects/project-1/agents/agent-1`,
				'_blank',
				'noopener',
			);
		},
	);
});

describe('toRouterPath and routerPathHref', () => {
	it.each(BASES)(
		'read links with or without the history base $base and add the base once',
		({ base, prefix }) => {
			const { toRouterPath, routerPathHref } = setup(base);
			const pathname = '/workflow/wf-1';
			const fullPath = `${pathname}?a=b%20c&d=e+f#node`;

			for (const href of [
				fullPath,
				`${prefix}${fullPath}`,
				`${window.location.origin}${prefix}${fullPath}`,
			]) {
				expect(toRouterPath(href)).toEqual({ pathname, fullPath });
				expect(routerPathHref(fullPath)).toBe(`${prefix}${fullPath}`);
			}
		},
	);

	it.each([
		'//example.com/workflow/wf-1',
		'/\\example.com/workflow/wf-1',
		'/\t/example.com',
		'mailto:admin@example.com',
		'workflow/wf-1',
	])('gives # for %j, which is not an app path on this origin', (fullPath) => {
		const { routerPathHref } = setup('/');

		expect(routerPathHref(fullPath)).toBe('#');
	});

	it('removes only a whole-segment base', () => {
		const { toRouterPath } = setup('/n8n/');

		expect(toRouterPath('/n8n/workflow/wf-1')?.pathname).toBe('/workflow/wf-1');
		expect(toRouterPath('/n8n')?.pathname).toBe('/');
		expect(toRouterPath('/n8nx/workflow/wf-1')?.pathname).toBe('/n8nx/workflow/wf-1');
	});
});

import { defineComponent } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

import { MCP_SERVERS_LIST_VIEW, PROJECT_MCP_SERVERS } from '../mcp-servers.constants';
import { useCreateMcpServerDialog, useOpenCreateMcpServerDialog } from './useCreateMcpServerDialog';

const routerRef = vi.hoisted(() => ({ current: undefined as Router | undefined }));
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouter: () => routerRef.current,
}));

const Page = defineComponent({ render: () => null });
const DENIED_PROJECT = 'project-denied';

async function setUp(startPath: string) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ name: 'workflows', path: '/home/workflows', component: Page },
			{ name: MCP_SERVERS_LIST_VIEW, path: '/home/mcp-servers', component: Page },
			{ name: 'project-workflows', path: '/projects/:projectId/workflows', component: Page },
			{
				name: PROJECT_MCP_SERVERS,
				path: '/projects/:projectId/mcp-servers',
				component: Page,
				beforeEnter: (to) =>
					to.params.projectId !== DENIED_PROJECT || {
						name: 'project-workflows',
						params: { projectId: to.params.projectId },
					},
			},
		],
	});
	routerRef.current = router;
	await router.push(startPath);
	return { router, openFromAnyPage: useOpenCreateMcpServerDialog() };
}

describe('useOpenCreateMcpServerDialog', () => {
	afterEach(() => {
		useCreateMcpServerDialog().close();
	});

	it('goes to the MCP servers tab of the project, then opens the dialog for it', async () => {
		const { router, openFromAnyPage } = await setUp('/projects/project-1/workflows');

		await openFromAnyPage('project-1');

		expect(router.currentRoute.value.name).toBe(PROJECT_MCP_SERVERS);
		expect(router.currentRoute.value.params.projectId).toBe('project-1');
		expect(useCreateMcpServerDialog().state).toEqual({ open: true, projectId: 'project-1' });
	});

	it('goes to the MCP servers tab of Overview without a project id', async () => {
		const { router, openFromAnyPage } = await setUp('/home/workflows');

		await openFromAnyPage();

		expect(router.currentRoute.value.name).toBe(MCP_SERVERS_LIST_VIEW);
		expect(useCreateMcpServerDialog().state).toEqual({ open: true, projectId: undefined });
	});

	it('opens the dialog in place on the MCP servers tab', async () => {
		const { router, openFromAnyPage } = await setUp('/projects/project-1/mcp-servers');
		const push = vi.spyOn(router, 'push');

		await openFromAnyPage('project-1');

		expect(push).not.toHaveBeenCalled();
		expect(useCreateMcpServerDialog().state.open).toBe(true);
	});

	it('goes to the tab of another project when the list shows a different one', async () => {
		const { router, openFromAnyPage } = await setUp('/projects/project-1/mcp-servers');

		await openFromAnyPage('project-2');

		expect(router.currentRoute.value.params.projectId).toBe('project-2');
		expect(useCreateMcpServerDialog().state).toEqual({ open: true, projectId: 'project-2' });
	});

	it('does not open the dialog when a route guard sends the builder elsewhere', async () => {
		const { router, openFromAnyPage } = await setUp(`/projects/${DENIED_PROJECT}/workflows`);

		await openFromAnyPage(DENIED_PROJECT);

		expect(router.currentRoute.value.name).toBe('project-workflows');
		expect(useCreateMcpServerDialog().state.open).toBe(false);
	});
});

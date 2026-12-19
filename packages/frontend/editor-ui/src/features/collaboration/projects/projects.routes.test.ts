import type { NavigationGuardWithThis, RouteLocationNormalized, RouteRecordRaw } from 'vue-router';
import type { Scope } from '@n8n/permissions';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { CustomMiddlewareOptions } from '@/app/types/router';
import { projectsRoutes } from './projects.routes';
import { ProjectTypes } from './projects.types';

const mocks = vi.hoisted(() => ({
	isSummaryEnabled: true,
	execute: vi.fn(),
	myProjects: [] as Array<{ id: string; type: string; scopes: Scope[]; role?: string }>,
	selfHealingEnabled: false,
}));

vi.mock('./projects.store', () => ({
	useProjectsStore: () => ({ myProjects: mocks.myProjects }),
}));

vi.mock('@n8n/frontend-module-insights', () => ({
	useInsightsStore: () => ({
		isSummaryEnabled: mocks.isSummaryEnabled,
		weeklySummary: { execute: mocks.execute },
	}),
}));

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({
		isChatFeatureEnabled: false,
		isEnterprisePlan: false,
		moduleSettings: {
			'instance-ai': { workflowSuggestionsEnabled: mocks.selfHealingEnabled, cloudManaged: false },
		},
	}),
}));

vi.mock('@/app/utils/rbac/checks', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/app/utils/rbac/checks')>()),
	hasRole: () => false,
}));

function findRoute(routes: RouteRecordRaw[], name: string): RouteRecordRaw | undefined {
	for (const route of routes) {
		if (route.name === name) return route;
		const child = route.children && findRoute(route.children, name);
		if (child) return child;
	}
	return undefined;
}

function guardOf(name: string) {
	return findRoute(projectsRoutes, name)?.beforeEnter as
		| NavigationGuardWithThis<undefined>
		| undefined;
}

const location = {} as RouteLocationNormalized;

const flushChunk = async () => await new Promise((resolve) => setTimeout(resolve, 0));

describe('home route guard', () => {
	it('continues navigation', () => {
		const next = vi.fn();
		guardOf(VIEWS.HOMEPAGE)?.call(undefined, location, location, next);

		expect(next).toHaveBeenCalledWith();
	});
});

describe('weekly summary refresh', () => {
	beforeEach(() => {
		mocks.execute.mockClear();
		mocks.isSummaryEnabled = true;
	});

	it('does not wait for the insights chunk', () => {
		const guard = guardOf(VIEWS.WORKFLOWS);
		expect(guard).toBeDefined();

		// A guard that returns a promise holds the navigation until the chunk loads.
		const result: unknown = guard?.call(undefined, location, location, vi.fn());

		expect(result).toBeUndefined();
		expect(mocks.execute).not.toHaveBeenCalled();
	});

	it('refreshes the weekly summary on Overview > Workflows once the chunk resolves', async () => {
		guardOf(VIEWS.WORKFLOWS)?.call(undefined, location, location, vi.fn());

		await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(1));
	});

	it('does not refresh the weekly summary when the summary is disabled', async () => {
		mocks.isSummaryEnabled = false;
		guardOf(VIEWS.WORKFLOWS)?.call(undefined, location, location, vi.fn());

		await flushChunk();
		expect(mocks.execute).not.toHaveBeenCalled();
	});

	it.each([VIEWS.HOMEPAGE, VIEWS.CREDENTIALS, VIEWS.EXECUTIONS, VIEWS.HOME_VARIABLES])(
		'does not refresh the weekly summary on %s',
		async (name) => {
			guardOf(name)?.call(undefined, location, location, vi.fn());

			await flushChunk();
			expect(mocks.execute).not.toHaveBeenCalled();
		},
	);
});

function canEnterSettings(projectId: string) {
	const route = findRoute(projectsRoutes, VIEWS.PROJECT_SETTINGS);
	const custom = route?.meta?.middlewareOptions?.custom as CustomMiddlewareOptions;
	const to = { params: { projectId } } as unknown as RouteLocationNormalized;
	return custom({ to, from: location, next: vi.fn() });
}

describe('project settings route guard', () => {
	beforeEach(() => {
		mocks.myProjects = [];
	});

	it('allows a team project when the user can manage members', () => {
		mocks.myProjects = [
			{ id: 'team-1', type: ProjectTypes.Team, scopes: ['project:manageMembers'] },
		];

		expect(canEnterSettings('team-1')).toBe(true);
	});

	it('rejects a personal project even when the user has project scopes', () => {
		mocks.selfHealingEnabled = false;
		mocks.myProjects = [
			{
				id: 'personal-1',
				type: ProjectTypes.Personal,
				role: 'project:personalOwner',
				scopes: ['project:update', 'project:manageMembers'],
			},
		];

		expect(canEnterSettings('personal-1')).toBe(false);
	});

	it('lets the owner into a personal project for its self-healing section', () => {
		mocks.selfHealingEnabled = true;
		mocks.myProjects = [
			{ id: 'personal-1', type: ProjectTypes.Personal, role: 'project:personalOwner', scopes: [] },
			{ id: 'personal-2', type: ProjectTypes.Personal, role: 'project:viewer', scopes: [] },
		];

		expect(canEnterSettings('personal-1')).toBe(true);
		expect(canEnterSettings('personal-2')).toBe(false);
	});

	it('rejects a project that is not in the list of the user projects', () => {
		expect(canEnterSettings('unknown')).toBe(false);
	});
});

import { createTestingPinia } from '@pinia/testing';
import type { FrontendModuleSettings, FrontendSettings } from '@n8n/api-types';
import { createMemoryHistory, createRouter, type RouteRecordRaw } from 'vue-router';

import { VIEWS } from '@n8n/frontend-constants/views';
import { useSettingsStore } from '@n8n/stores/settings.store';

import { ContextModule } from './module.descriptor';

const stub = { render: () => null };

const permissions = vi.hoisted(() => ({ managePreferences: false }));

vi.mock('@/app/utils/rbac/permissions', () => ({
	hasPermission: () => permissions.managePreferences,
}));

const waitForFlags = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@/app/stores/posthog.store', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/app/stores/posthog.store')>()),
	waitForFeatureFlagsWithTimeout: waitForFlags,
}));

// Avoid loading the views during route tests.
const withStubs = (route: RouteRecordRaw): RouteRecordRaw =>
	({
		...route,
		component: stub,
		...(route.children && { children: route.children.map(withStubs) }),
	}) as RouteRecordRaw;

const moduleRoutes = (ContextModule.routes ?? []).map(withStubs);

// `registerModuleRoutes` mounts the settings routes under `/settings`.
const createTestRouter = () =>
	createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/home', name: VIEWS.HOMEPAGE, component: stub },
			{ path: '/settings', component: stub, children: moduleRoutes },
		],
	});

const setup = (
	agentsActive = false,
	moduleSettings: FrontendModuleSettings = {},
	preferencesSwitchOn = true,
) => {
	createTestingPinia({ stubActions: false });
	const settingsStore = useSettingsStore();
	settingsStore.settings = {
		activeModules: agentsActive ? ['skills', 'agents'] : [],
		aiPreferences: { enabled: preferencesSwitchOn, managedByEnv: false },
	} as unknown as FrontendSettings;
	settingsStore.moduleSettings = moduleSettings;
	permissions.managePreferences = false;
};

const allConsumersOff = {
	agents: { enabled: false },
	'instance-ai': { enabled: false },
	mcp: { mcpAccessEnabled: false },
} as FrontendModuleSettings;

describe('ContextModule routes', () => {
	test('opens the context page without a flag or an active module', async () => {
		setup();
		const router = createTestRouter();

		await router.push('/settings/context');

		expect(router.currentRoute.value.name).toBe(VIEWS.SETTINGS_CONTEXT);
	});

	describe('preferences', () => {
		test.each([
			{ 'instance-ai': { enabled: true } },
			{ mcp: { mcpAccessEnabled: true } },
		] as FrontendModuleSettings[])(
			'opens the preferences page while one consumer is on: %o',
			async (consumerOn) => {
				setup(false, { ...allConsumersOff, ...consumerOn });
				const router = createTestRouter();

				await router.push('/settings/context/preferences');

				expect(router.currentRoute.value.name).toBe(VIEWS.SETTINGS_CONTEXT_PREFERENCES);
			},
		);

		test.each([
			{ name: 'the switch is off', moduleSettings: { mcp: { mcpAccessEnabled: true } }, on: false },
			{ name: 'every consumer is off', moduleSettings: allConsumersOff, on: true },
		])('sends a member to the homepage when $name', async ({ moduleSettings, on }) => {
			setup(false, moduleSettings as FrontendModuleSettings, on);
			const router = createTestRouter();

			await router.push('/settings/context/preferences');

			expect(router.currentRoute.value.name).toBe(VIEWS.HOMEPAGE);
		});

		test('opens the preferences page for an admin while preferences are off', async () => {
			setup(false, allConsumersOff, false);
			permissions.managePreferences = true;
			const router = createTestRouter();

			await router.push('/settings/context/preferences');

			expect(router.currentRoute.value.name).toBe(VIEWS.SETTINGS_CONTEXT_PREFERENCES);
		});
	});

	describe('skills', () => {
		test.each([
			{ agents: { enabled: true } },
			{ 'instance-ai': { enabled: true } },
			{ mcp: { mcpAccessEnabled: true } },
		] as FrontendModuleSettings[])(
			'opens the skills page while one consumer is on: %o',
			async (consumerOn) => {
				setup(true, { ...allConsumersOff, ...consumerOn });
				const router = createTestRouter();

				await router.push('/settings/context/skills');

				expect(router.currentRoute.value.name).toBe(VIEWS.SETTINGS_CONTEXT_SKILLS);
			},
		);

		test.each<{ agentsActive: boolean; moduleSettings: FrontendModuleSettings }>([
			{ agentsActive: true, moduleSettings: allConsumersOff },
			{ agentsActive: true, moduleSettings: {} },
			{
				agentsActive: false,
				moduleSettings: { ...allConsumersOff, agents: { enabled: true } } as FrontendModuleSettings,
			},
		])(
			'redirects to the homepage (agents module active: $agentsActive, settings: $moduleSettings)',
			async ({ agentsActive, moduleSettings }) => {
				setup(agentsActive, moduleSettings);
				const router = createTestRouter();

				await router.push('/settings/context/skills');

				expect(router.currentRoute.value.name).toBe(VIEWS.HOMEPAGE);
			},
		);
	});

	describe('collections', () => {
		const limits = { maxFileSizeBytes: 1, maxFilesPerUpload: 1, maxTotalSizeBytes: 1 };

		const setupKnowledge = (
			knowledgeActive: boolean,
			collectionsEnabled: boolean,
			agentsEnabled = true,
			agentsActive = true,
			collectionsSwitchEnabled = true,
		) => {
			setup(false, {
				knowledge: { limits, collectionsEnabled, collectionsSwitchEnabled },
				agents: { enabled: agentsEnabled },
			} as FrontendModuleSettings);
			const settingsStore = useSettingsStore();
			settingsStore.settings = {
				...settingsStore.settings,
				activeModules: [
					...(knowledgeActive ? ['knowledge'] : []),
					...(agentsActive ? ['agents'] : []),
				],
			};
			waitForFlags.mockClear();
		};

		test('opens the collections page while collections are on', async () => {
			setupKnowledge(true, true);
			const router = createTestRouter();

			await router.push('/settings/context/collections');

			expect(router.currentRoute.value.name).toBe(VIEWS.SETTINGS_CONTEXT_COLLECTIONS);
		});

		test.each([
			{ knowledgeActive: true, collectionsEnabled: false },
			{ knowledgeActive: false, collectionsEnabled: true },
		])(
			'redirects to the homepage (knowledge module active: $knowledgeActive, collections on: $collectionsEnabled)',
			async ({ knowledgeActive, collectionsEnabled }) => {
				setupKnowledge(knowledgeActive, collectionsEnabled);
				const router = createTestRouter();

				await router.push('/settings/context/collections');

				expect(router.currentRoute.value.name).toBe(VIEWS.HOMEPAGE);
			},
		);

		// The settings layout stays mounted only while the collection page is under Settings.
		// Otherwise its back link opens the collection again (KNO-424).
		test('opens the collection page under Settings while collections are on', async () => {
			setupKnowledge(true, true);
			const router = createTestRouter();

			await router.push('/settings/context/collections/project-1/c1');

			expect(router.currentRoute.value.name).toBe(VIEWS.KNOWLEDGE_COLLECTION);
			expect(router.currentRoute.value.params).toEqual({
				collectionProjectId: 'project-1',
				collectionId: 'c1',
			});
			expect(router.currentRoute.value.matched[0].path).toBe('/settings');

			const page = router.currentRoute.value.matched.at(-1);
			const props = page?.props.default;
			expect(typeof props === 'function' && props(router.currentRoute.value)).toEqual({
				projectId: 'project-1',
				collectionId: 'c1',
			});
		});

		test.each(['/settings/context/collections', '/settings/context/collections/project-1/c1'])(
			'redirects %s to the homepage while an admin has Agents off',
			async (path) => {
				setupKnowledge(true, true, false);
				const router = createTestRouter();

				await router.push(path);

				expect(router.currentRoute.value.name).toBe(VIEWS.HOMEPAGE);
			},
		);

		test.each([
			{ name: 'an admin has Agents off', agentsEnabled: false, agentsActive: true },
			{ name: 'the agents module is off', agentsEnabled: true, agentsActive: false },
		])(
			'redirects to the homepage without waiting for the flags while $name',
			async ({ agentsEnabled, agentsActive }) => {
				// The flag is still off, as on a page reload before PostHog answers.
				setupKnowledge(true, false, agentsEnabled, agentsActive);
				const router = createTestRouter();

				await router.push('/settings/context/collections');

				expect(router.currentRoute.value.name).toBe(VIEWS.HOMEPAGE);
				expect(waitForFlags).not.toHaveBeenCalled();
			},
		);

		test('opens the collections page for an admin while the collections switch is off', async () => {
			setupKnowledge(true, true, true, true, false);
			permissions.managePreferences = true;
			const router = createTestRouter();

			await router.push('/settings/context/collections');

			expect(router.currentRoute.value.name).toBe(VIEWS.SETTINGS_CONTEXT_COLLECTIONS);
		});

		test('opens the list when an admin opens one collection while the switch is off', async () => {
			setupKnowledge(true, true, true, true, false);
			permissions.managePreferences = true;
			const router = createTestRouter();

			await router.push('/settings/context/collections/project-1/c1');

			expect(router.currentRoute.value.name).toBe(VIEWS.SETTINGS_CONTEXT_COLLECTIONS);
		});

		test('opens the list when an admin moves from the list to one collection after the switch goes off', async () => {
			setupKnowledge(true, true);
			permissions.managePreferences = true;
			const router = createTestRouter();
			await router.push('/settings/context/collections');

			useSettingsStore().moduleSettings.knowledge!.collectionsSwitchEnabled = false;
			await router.push('/settings/context/collections/project-1/c1');

			expect(router.currentRoute.value.name).toBe(VIEWS.SETTINGS_CONTEXT_COLLECTIONS);
		});

		test('redirects a member to the homepage while the collections switch is off', async () => {
			setupKnowledge(true, true, true, true, false);
			const router = createTestRouter();

			await router.push('/settings/context/collections');

			expect(router.currentRoute.value.name).toBe(VIEWS.HOMEPAGE);
		});

		test('waits for the flags while only the flag is off', async () => {
			setupKnowledge(true, false);
			const router = createTestRouter();

			await router.push('/settings/context/collections');

			expect(waitForFlags).toHaveBeenCalledOnce();
			expect(router.currentRoute.value.name).toBe(VIEWS.HOMEPAGE);
		});

		test('redirects the collection page to the homepage while collections are off', async () => {
			setupKnowledge(true, false);
			const router = createTestRouter();

			await router.push('/settings/context/collections/project-1/c1');

			expect(router.currentRoute.value.name).toBe(VIEWS.HOMEPAGE);
		});
	});

	it('lists no custom middleware, so the initializer does not gate it on a backend module', () => {
		for (const route of ContextModule.routes ?? []) {
			expect(route.meta?.middleware).toEqual(['authenticated']);
			expect(route.meta?.telemetry?.pageCategory).toBe('settings');
		}
	});
});

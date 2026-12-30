import { createPinia, setActivePinia } from 'pinia';
import { Response } from 'miragejs';
import { createComponentRenderer } from '@/__tests__/render';
import { createMockEnterpriseSettings } from '@/__tests__/mocks';
import { ROLE } from '@n8n/api-types';
import router, { routes } from '@/app/router';
import { VIEWS } from '@n8n/frontend-constants/views';
import { INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';
import { EXECUTION_LIMITS_VIEW } from '@n8n/frontend-module-execution-limits';
import { PROMOTIONS_SETTINGS_VIEW } from '@n8n/frontend-module-promotions';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import {
	BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT,
	FORCE_FIRST_WORKFLOW_EXPERIMENT,
	NEW_CLOUD_ONBOARDING_TRACKS as TRACKS,
	RESOURCE_CENTER_EXPERIMENT,
} from '@/app/constants/experiments';

import { setupServer } from '@/__tests__/server';
import { getWorkflowsAndFolders } from '@/app/api/workflows';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useNotificationsStore } from '@n8n/stores/notifications.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUsersStore } from '@n8n/stores/users.store';
import { get } from '@n8n/rest-api-client';
import { useSessionExpiryStore } from '@/app/stores/sessionExpiry.store';
import type { Scope } from '@n8n/permissions';
import type { RouteRecordName } from 'vue-router';
import type { MockInstance } from 'vitest';
import { nextTick } from 'vue';
import * as init from '@/app/init';
import { middleware } from '@/app/utils/rbac/middleware';
import { registerModuleRoutes } from '@/app/moduleInitializer/moduleInitializer';
// Experiment cleanup (151_force_first_workflow)
import {
	FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT,
	FORCE_FIRST_WORKFLOW_ROUTE,
} from '@/experiments/forceFirstWorkflow/constants';
// EOF Experiment cleanup
// Experiment cleanup (158_build_manually_by_default)
import { LANDED_ON_CANVAS_STORAGE_KEY } from '@/experiments/buildManuallyByDefault/stores/buildManuallyByDefault.store';
// EOF Experiment cleanup

// Experiment cleanup (151_force_first_workflow)
vi.mock('@/app/api/workflows', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/app/api/workflows')>();
	return { ...actual, getWorkflowsAndFolders: vi.fn(actual.getWorkflowsAndFolders) };
});
// EOF Experiment cleanup

const App = {
	template: '<div />',
};
const renderComponent = createComponentRenderer(App);

let settingsStore: ReturnType<typeof useSettingsStore>;

describe('router', () => {
	let server: ReturnType<typeof setupServer>;
	// `restoreMocks` restores this spy before each test, so it is re-created in beforeEach.
	let initializeAuthenticatedFeaturesSpy: MockInstance;

	beforeAll(async () => {
		server = setupServer();
		registerModuleRoutes(router);

		const pinia = createPinia();
		setActivePinia(pinia);

		renderComponent({ pinia });
	});

	beforeEach(async () => {
		settingsStore = useSettingsStore();
		settingsStore.settings.aiGateway = undefined;
		const usersStore = useUsersStore();
		initializeAuthenticatedFeaturesSpy = vi
			.spyOn(init, 'initializeAuthenticatedFeatures')
			.mockImplementation(async () => {
				await usersStore.initialize();
			});
		// Reset to a neutral route (an id no test targets) so each test's push is a
		// real navigation that triggers the guard. `restoreMocks` clears call history
		// per test, so a duplicate navigation (e.g. the '/' → '/workflows' redirect
		// leaving us at '/workflows') would otherwise record zero calls and fail the
		// toHaveBeenCalled assertion.
		await router.replace('/workflow/router-test-reset');
		initializeAuthenticatedFeaturesSpy.mockClear();
	}, 20000);

	afterAll(() => {
		server.shutdown();
		vi.restoreAllMocks();
	});

	test.each([
		['/', VIEWS.WORKFLOWS],
		['/workflows', VIEWS.WORKFLOWS],
		// /workflow and /workflow/new now redirect to VIEWS.WORKFLOW with a generated ID
		['/workflow', VIEWS.WORKFLOW],
		['/workflow/new', VIEWS.WORKFLOW],
		['/workflow/R9JFXwkUCL1jZBuw', VIEWS.WORKFLOW],
		['/workflow/R9JFXwkUCL1jZBuw/myNodeId', VIEWS.WORKFLOW],
		['/workflow/R9JFXwkUCL1jZBuw/398-1ewq213', VIEWS.WORKFLOW],
		['/workflow/R9JFXwkUCL1jZBuw/executions/29021', VIEWS.EXECUTION_PREVIEW],
		['/workflows/templates/R9JFXwkUCL1jZBuw', VIEWS.TEMPLATE_IMPORT],
		['/workflows/demo', VIEWS.DEMO],
	])(
		'should resolve %s to %s',
		async (path, name) => {
			await router.push(path);
			expect(initializeAuthenticatedFeaturesSpy).toHaveBeenCalled();
			expect(router.currentRoute.value.name).toBe(name);
		},
		20000,
	);

	test.each([['/workflow/R9JFXwkUCL1jZBuw/debug/29021', VIEWS.WORKFLOWS]])(
		'should redirect %s to %s if user does not have permissions',
		async (path, name) => {
			await router.push(path);
			expect(initializeAuthenticatedFeaturesSpy).toHaveBeenCalled();
			expect(router.currentRoute.value.name).toBe(name);
		},
		20000,
	);

	test.each([['/workflow/R9JFXwkUCL1jZBuw/debug/29021', VIEWS.EXECUTION_DEBUG]])(
		'should resolve %s to %s if user has permissions',
		async (path, name) => {
			const settingsStore = useSettingsStore();

			settingsStore.settings.enterprise.debugInEditor = true;

			await router.push(path);
			expect(initializeAuthenticatedFeaturesSpy).toHaveBeenCalled();
			expect(router.currentRoute.value.name).toBe(name);
		},
		20000,
	);

	test.each([
		['/workflow/8IFYawZ9dKqJu8sT/history', VIEWS.WORKFLOW_HISTORY],
		['/workflow/8IFYawZ9dKqJu8sT/history/6513ed960252b846f3792f0c', VIEWS.WORKFLOW_HISTORY],
	])(
		'should resolve %s to %s (available to all users)',
		async (path, name) => {
			await router.push(path);
			expect(initializeAuthenticatedFeaturesSpy).toHaveBeenCalled();
			expect(router.currentRoute.value.name).toBe(name);
		},
		20000,
	);

	test.each<[string, RouteRecordName, Scope[]]>([
		['/settings/users', VIEWS.WORKFLOWS, []],
		['/settings/users', VIEWS.USERS_SETTINGS, ['user:create', 'user:update']],
		['/settings/environments', VIEWS.WORKFLOWS, []],
		['/settings/environments', VIEWS.SOURCE_CONTROL, ['sourceControl:manage']],
		['/settings/external-secrets', VIEWS.WORKFLOWS, []],
		[
			'/settings/external-secrets',
			VIEWS.EXTERNAL_SECRETS_SETTINGS,
			['externalSecretsProvider:list', 'externalSecretsProvider:update'],
		],
		['/settings/authentication', VIEWS.WORKFLOWS, []],
		['/settings/authentication', VIEWS.AUTHENTICATION_SETTINGS, ['saml:manage']],
		['/settings/authentication', VIEWS.AUTHENTICATION_SETTINGS, ['ldap:manage']],
		['/settings/authentication/sso', VIEWS.SSO_SETTINGS, ['saml:manage']],
		// Old flat paths redirect to the nested method pages.
		['/settings/sso', VIEWS.WORKFLOWS, []],
		['/settings/sso', VIEWS.SSO_SETTINGS, ['saml:manage']],
		['/settings/community-nodes', VIEWS.WORKFLOWS, []],
		[
			'/settings/community-nodes',
			VIEWS.COMMUNITY_NODES,
			['communityPackage:list', 'communityPackage:update'],
		],
		['/settings/authentication/ldap', VIEWS.LDAP_SETTINGS, ['ldap:manage']],
		['/settings/ldap', VIEWS.WORKFLOWS, []],
		['/settings/ldap', VIEWS.LDAP_SETTINGS, ['ldap:manage']],
		['/settings/security', VIEWS.WORKFLOWS, []],
		['/settings/security', VIEWS.SECURITY_SETTINGS, ['securitySettings:manage']],
	])(
		'should resolve %s to %s with %s user permissions',
		async (path, name, scopes) => {
			const rbacStore = useRBACStore();

			settingsStore.settings.communityNodesEnabled = true;
			rbacStore.setGlobalScopes(scopes);

			await router.push(path);
			expect(initializeAuthenticatedFeaturesSpy).toHaveBeenCalled();
			expect(router.currentRoute.value.name).toBe(name);
		},
		20000,
	);

	test.each<[string, RouteRecordName, boolean, boolean]>([
		['/settings/ai', VIEWS.WORKFLOWS, false, false],
		['/settings/ai', VIEWS.AI_SETTINGS, true, false],
		// The page also governs AI Builder data sharing, so the Builder alone must reach it.
		['/settings/ai', VIEWS.AI_SETTINGS, false, true],
	])(
		'should resolve %s to %s when assistant is %s and builder is %s',
		async (path, name, assistantEnabled, builderEnabled) => {
			const rbacStore = useRBACStore();
			rbacStore.setGlobalScopes(['aiAssistant:manage']);

			settingsStore.settings.aiAssistant = {
				enabled: assistantEnabled,
				setup: assistantEnabled,
				cloudUbbEnabled: false,
			};
			settingsStore.settings.aiBuilder = { enabled: builderEnabled, setup: builderEnabled };

			await router.push(path);
			expect(router.currentRoute.value.name).toBe(name);
		},
		20000,
	);

	test.each<[string, boolean, Scope[], RouteRecordName]>([
		['without permission', true, [], VIEWS.WORKFLOWS],
		['with reviews off', false, ['securitySettings:manage'], VIEWS.SECURITY_SETTINGS],
		[
			'with reviews on',
			true,
			['securitySettings:manage'],
			VIEWS.SECURITY_WORKFLOW_REVIEW_INSTANCE_SETTINGS,
		],
	])(
		'should resolve the workflow review project settings %s',
		async (_case, reviewsEnabled, scopes, name) => {
			const rbacStore = useRBACStore();

			settingsStore.settings.enterprise.workflowReviews = true;
			settingsStore.setWorkflowReviewsPolicy({ enabled: reviewsEnabled, alwaysRequired: false });
			rbacStore.setGlobalScopes(scopes);

			await router.push('/settings/security/workflow-reviews/project-requirements');
			expect(router.currentRoute.value.name).toBe(name);
		},
		20000,
	);

	test.each<[string, RouteRecordName, Scope[]]>([
		['/settings/resolvers', VIEWS.WORKFLOWS, []],
		[
			'/settings/resolvers',
			VIEWS.WORKFLOWS,
			['credentialResolver:read', 'credentialResolver:list'],
		],
		[
			'/settings/resolvers',
			VIEWS.RESOLVERS,
			[
				'credentialResolver:read',
				'credentialResolver:list',
				'credentialResolver:create',
				'credentialResolver:update',
				'credentialResolver:delete',
			],
		],
	])(
		'should resolve %s to %s with %s user permissions (resolvers)',
		async (path, name, scopes) => {
			const rbacStore = useRBACStore();

			settingsStore.settings.activeModules = ['dynamic-credentials'];
			settingsStore.settings.envFeatureFlags = {
				N8N_ENV_FEAT_DYNAMIC_CREDENTIALS: true,
			} as typeof settingsStore.settings.envFeatureFlags;
			rbacStore.setGlobalScopes(scopes);

			await router.push(path);
			expect(initializeAuthenticatedFeaturesSpy).toHaveBeenCalled();
			expect(router.currentRoute.value.name).toBe(name);
		},
		20000,
	);

	test.each([
		[VIEWS.PERSONAL_SETTINGS, true],
		[VIEWS.USAGE, false],
	])('should redirect Settings to %s', async (name, hideUsagePage) => {
		settingsStore.settings.hideUsagePage = hideUsagePage;
		await router.push('/settings');
		expect(router.currentRoute.value.name).toBe(name);
	});

	test('should block Gateway credits settings for Cloud UBB', async () => {
		settingsStore.settings.aiGateway = { enabled: true, budget: 0, cloudUbbEnabled: true };

		await router.push('/settings/gateway-credits');

		expect(router.currentRoute.value.name).toBe(VIEWS.WORKFLOWS);
	});

	test('should redirect the old n8n-connect settings path to Gateway credits settings', async () => {
		settingsStore.settings.aiGateway = { enabled: true, budget: 0, cloudUbbEnabled: false };

		await router.push('/settings/n8n-connect');

		expect(router.currentRoute.value.name).toBe(VIEWS.AI_GATEWAY_SETTINGS);
	});

	describe('workflow prefetch', () => {
		let prefetchWorkflow: MockInstance;
		beforeEach(() => {
			prefetchWorkflow = vi
				.spyOn(useWorkflowsListStore(), 'prefetchWorkflow')
				.mockResolvedValue(undefined);
		});

		test('starts the load when the route opens from another layout', async () => {
			await router.push('/workflows');
			await router.push('/workflow/R9JFXwkUCL1jZBuw');

			expect(prefetchWorkflow).toHaveBeenCalledExactlyOnceWith('R9JFXwkUCL1jZBuw');
		}, 10000);

		test.each([
			['a new workflow', '/workflows', '/workflow/R9JFXwkUCL1jZBuw?new=true'],
			[
				'another tab of the workflow',
				'/workflow/R9JFXwkUCL1jZBuw/executions',
				'/workflow/R9JFXwkUCL1jZBuw',
			],
		])(
			'starts no load for %s',
			async (_, from, to) => {
				await router.push(from);
				await router.push(to);

				expect(prefetchWorkflow).not.toHaveBeenCalled();
			},
			10000,
		);
	});

	describe('resource center route guard', () => {
		beforeEach(async () => {
			// Reset to a neutral route so each test's push('/resource-center')
			// triggers the guard instead of being dropped as a duplicate navigation.
			await router.push('/workflows');
		});

		afterEach(() => {
			const posthog = usePostHog();
			delete posthog.overrides[RESOURCE_CENTER_EXPERIMENT.name];
		});

		test('allows enrolled users to reach the resource center view', async () => {
			const posthog = usePostHog();
			posthog.overrides[RESOURCE_CENTER_EXPERIMENT.name] = {
				value: RESOURCE_CENTER_EXPERIMENT.variant,
			};

			await router.push('/resource-center');
			expect(router.currentRoute.value.name).toBe(VIEWS.RESOURCE_CENTER);
		});

		test('redirects control users away from the resource center view', async () => {
			const posthog = usePostHog();
			posthog.overrides[RESOURCE_CENTER_EXPERIMENT.name] = {
				value: RESOURCE_CENTER_EXPERIMENT.control,
			};

			await router.push('/resource-center');
			expect(router.currentRoute.value.name).toBe(VIEWS.WORKFLOWS);
		});

		test('redirects users with no flag away from the resource center view', async () => {
			await router.push('/resource-center');
			expect(router.currentRoute.value.name).toBe(VIEWS.WORKFLOWS);
		});

		test('waits for delayed flag hydration before allowing enrolled users through', async () => {
			const posthog = usePostHog();
			const waitForFeatureFlagsSpy = vi
				.spyOn(posthog, 'waitForFeatureFlags')
				.mockImplementation(async () => {
					posthog.overrides[RESOURCE_CENTER_EXPERIMENT.name] = {
						value: RESOURCE_CENTER_EXPERIMENT.variant,
					};
					return null;
				});

			try {
				await router.push('/resource-center');

				expect(waitForFeatureFlagsSpy).toHaveBeenCalledTimes(1);
				expect(router.currentRoute.value.name).toBe(VIEWS.RESOURCE_CENTER);
			} finally {
				waitForFeatureFlagsSpy.mockRestore();
			}
		});
	});

	describe('routes that wait for feature flags', () => {
		const FLAG = 'route-wait-test-flag';
		const FLAG_ROUTE = 'RouteWaitTestView';
		const FALLBACK_ROUTE = 'RouteWaitFallbackView';
		let waitForFeatureFlagsSpy: MockInstance | undefined;
		let releaseFlags = () => {};

		function holdPendingFlags() {
			waitForFeatureFlagsSpy = vi.spyOn(usePostHog(), 'waitForFeatureFlags').mockImplementation(
				async () =>
					await new Promise((resolve) => {
						releaseFlags = () => resolve(null);
					}),
			);
		}

		beforeEach(async () => {
			router.addRoute({
				path: '/route-wait-fallback',
				name: FALLBACK_ROUTE,
				component: App,
				meta: { middleware: ['authenticated'] },
			});
			router.addRoute({
				path: '/route-wait',
				name: FLAG_ROUTE,
				component: App,
				meta: { middleware: ['authenticated'], waitForFeatureFlags: true },
				beforeEnter: () => usePostHog().getVariant(FLAG) === 'test' || { name: FALLBACK_ROUTE },
			});
			await router.push('/workflows');
		});

		afterEach(() => {
			waitForFeatureFlagsSpy?.mockRestore();
			router.removeRoute(FLAG_ROUTE);
			router.removeRoute(FALLBACK_ROUTE);
			delete usePostHog().overrides[FLAG];
		});

		test('runs the route guard after the pending flags arrive', async () => {
			holdPendingFlags();
			const navigation = router.push('/route-wait');
			await vi.waitFor(() => expect(waitForFeatureFlagsSpy).toHaveBeenCalledTimes(1));

			usePostHog().overrides[FLAG] = { value: 'test' };
			releaseFlags();
			await navigation;

			expect(router.currentRoute.value.name).toBe(FLAG_ROUTE);
		});

		test('drops the waiting navigation, with no redirect, when a newer navigation starts', async () => {
			holdPendingFlags();
			const navigation = router.push('/route-wait');
			await vi.waitFor(() => expect(waitForFeatureFlagsSpy).toHaveBeenCalledTimes(1));

			await router.push('/workflow/router-test-reset');
			releaseFlags();
			await navigation;

			expect(router.currentRoute.value.name).toBe(VIEWS.WORKFLOW);
		});
	});

	describe('root / redirect', () => {
		// Call the root guard directly to check its first redirect before the router resolves it.
		const instanceAiModuleSettings = {
			enabled: true,
			mcpConnectionsAvailable: true,
			setupCompleted: true,
			browserUseEnabled: true,
			proxyEnabled: false,
			cloudManaged: false,
			sandboxEnabled: true,
			workflowBuilderAvailable: true,
			sandboxUnavailableReason: null,
			runDebugEnabled: false,
			workflowSuggestionsEnabled: false,
			assistantAgentEnabled: false,
		};

		const runRootRedirect = async () => {
			const rootRoute = routes.find((r) => r.path === '/');
			const beforeEnter = rootRoute?.beforeEnter;
			if (typeof beforeEnter !== 'function') {
				throw new Error('Expected `/` route to define a beforeEnter guard');
			}
			let nextArg: unknown;
			const next = ((arg?: unknown) => {
				nextArg = arg;
			}) as Parameters<typeof beforeEnter>[2];
			await beforeEnter.call(
				undefined,
				{} as Parameters<typeof beforeEnter>[0],
				{} as Parameters<typeof beforeEnter>[1],
				next,
			);
			return nextArg;
		};

		beforeEach(() => {
			settingsStore.settings.activeModules = [];
			settingsStore.moduleSettings = {};
			useRBACStore().setGlobalScopes([]);
		});

		test('redirects to /instance-ai when module is active, enabled, and user has instanceAi:message', async () => {
			settingsStore.settings.activeModules = ['instance-ai'];
			settingsStore.moduleSettings = { 'instance-ai': { ...instanceAiModuleSettings } };
			useRBACStore().setGlobalScopes(['instanceAi:message']);

			expect(await runRootRedirect()).toEqual({ name: INSTANCE_AI_VIEW });
		});

		test('falls back to /home/workflows when admin has disabled the module', async () => {
			settingsStore.settings.activeModules = ['instance-ai'];
			settingsStore.moduleSettings = {
				'instance-ai': { ...instanceAiModuleSettings, enabled: false },
			};
			useRBACStore().setGlobalScopes(['instanceAi:message']);

			expect(await runRootRedirect()).toBe('/home/workflows');
		});

		test('falls back to /home/workflows when user lacks instanceAi:message scope', async () => {
			settingsStore.settings.activeModules = ['instance-ai'];
			settingsStore.moduleSettings = { 'instance-ai': { ...instanceAiModuleSettings } };
			useRBACStore().setGlobalScopes([]);

			expect(await runRootRedirect()).toBe('/home/workflows');
		});

		test('falls back to /home/workflows when the module is not active', async () => {
			useRBACStore().setGlobalScopes(['instanceAi:message']);

			expect(await runRootRedirect()).toBe('/home/workflows');
		});
		// Experiment cleanup (158_build_manually_by_default)
		describe('build manually by default experiment', () => {
			/** Saves the track and the arm on the Cloud account, as n8n Cloud does at signup. */
			function assign(
				buildManuallyVariant: string,
				onboardingTrack: string = TRACKS.buildManually,
			) {
				useCloudPlanStore().currentUserCloudInfo = {
					confirmed: true,
					username: 'owner',
					email: 'owner@example.com',
					onboardingTrack,
					buildManuallyVariant,
				};
			}

			beforeEach(() => {
				// A fresh Pinia drops the landing flag that the experiment store keeps in memory.
				localStorage.clear();
				setActivePinia(createPinia());
				const freshSettingsStore = useSettingsStore();
				freshSettingsStore.settings.activeModules = ['instance-ai'];
				freshSettingsStore.moduleSettings = { 'instance-ai': { ...instanceAiModuleSettings } };
				useRBACStore().setGlobalScopes(['instanceAi:message']);
				// A new Cloud owner: only they can have a first landing.
				freshSettingsStore.settings.deployment = { type: 'cloud' };
				Object.assign(freshSettingsStore.settings, { n8nMetadata: { userId: 'cloud-user-1' } });
				useCloudPlanStore().setIsInstanceOwner(() => true);
				useUsersStore().addUsers([{ id: 'user-1', isPending: false }]);
				useUsersStore().usersById['user-1'].createdAt = new Date().toISOString();
				useUsersStore().currentUserId = 'user-1';
			});

			test.each([
				BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT.canvas,
				BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT.canvasComposer,
			])('sends the first landing of the %s arm to a new workflow', async (variant) => {
				assign(variant);

				expect(await runRootRedirect()).toEqual({ name: VIEWS.NEW_WORKFLOW });
				expect(await runRootRedirect()).toEqual({ name: INSTANCE_AI_VIEW });
			});

			test('keeps the Assistant landing on the other onboarding track', async () => {
				assign(BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT.canvas, TRACKS.assistantPrompt);

				expect(await runRootRedirect()).toEqual({ name: INSTANCE_AI_VIEW });
			});

			test('keeps the Assistant landing without a saved assignment', async () => {
				expect(await runRootRedirect()).toEqual({ name: INSTANCE_AI_VIEW });
				await nextTick();
				expect(localStorage.getItem(LANDED_ON_CANVAS_STORAGE_KEY)).toBeNull();
			});

			test('keeps the Assistant landing for control', async () => {
				assign(BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT.control);

				expect(await runRootRedirect()).toEqual({ name: INSTANCE_AI_VIEW });
				// Control records its first landing too, for the analysis.
				await nextTick();
				expect(localStorage.getItem(LANDED_ON_CANVAS_STORAGE_KEY)).toBe('["user-1"]');
			});
		});
		// EOF Experiment cleanup
		// Experiment cleanup (151_force_first_workflow)
		describe('force first workflow experiment', () => {
			// A new owner has built nothing yet. The flow reads the list of workflows to know it.
			beforeEach(() => {
				vi.mocked(getWorkflowsAndFolders).mockResolvedValue({ data: [], count: 0 });
			});
			afterEach(() => {
				vi.mocked(getWorkflowsAndFolders).mockReset();
			});

			/** A new Cloud owner who has not finished the flow, in the arm that PostHog gave them. */
			function signUpAs(variant: string | undefined) {
				localStorage.clear();
				setActivePinia(createPinia());
				const freshSettingsStore = useSettingsStore();
				freshSettingsStore.settings.activeModules = ['instance-ai'];
				freshSettingsStore.moduleSettings = { 'instance-ai': { ...instanceAiModuleSettings } };
				freshSettingsStore.settings.deployment = { type: 'cloud' };
				useRBACStore().setGlobalScopes(['instanceAi:message']);
				const usersStore = useUsersStore();
				usersStore.addUsers([
					{ id: 'user-1', isPending: false, role: ROLE.Owner, settings: { userActivated: false } },
				]);
				usersStore.usersById['user-1'].createdAt = new Date().toISOString();
				usersStore.currentUserId = 'user-1';
				if (variant) {
					usePostHog().overrides[FORCE_FIRST_WORKFLOW_EXPERIMENT.name] = { value: variant };
				}
			}

			test('sends an eligible treatment user to the flow on every visit to /', async () => {
				signUpAs(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);

				expect(await runRootRedirect()).toEqual({ path: FORCE_FIRST_WORKFLOW_ROUTE });
				expect(await runRootRedirect()).toEqual({ path: FORCE_FIRST_WORKFLOW_ROUTE });
			});

			test('keeps the Assistant landing for a user who has built a workflow already', async () => {
				signUpAs(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
				vi.mocked(getWorkflowsAndFolders).mockResolvedValue({
					data: [{ id: 'wf-1' } as never],
					count: 1,
				});

				expect(await runRootRedirect()).toEqual({ name: INSTANCE_AI_VIEW });
			});

			test('keeps the Assistant landing for control', async () => {
				signUpAs(FORCE_FIRST_WORKFLOW_EXPERIMENT.control);

				expect(await runRootRedirect()).toEqual({ name: INSTANCE_AI_VIEW });
			});

			test('keeps the Assistant landing for a user outside the experiment', async () => {
				signUpAs(undefined);

				expect(await runRootRedirect()).toEqual({ name: INSTANCE_AI_VIEW });
			});

			test('keeps the Assistant landing on a self-hosted instance', async () => {
				signUpAs(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
				useSettingsStore().settings.deployment = { type: 'default' };

				expect(await runRootRedirect()).toEqual({ name: INSTANCE_AI_VIEW });
			});

			test('stops once the user has skipped or finished the flow', async () => {
				signUpAs(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
				expect(await runRootRedirect()).toEqual({ path: FORCE_FIRST_WORKFLOW_ROUTE });

				useUsersStore().setCalloutDismissed(FORCE_FIRST_WORKFLOW_FINISHED_CALLOUT);

				expect(await runRootRedirect()).toEqual({ name: INSTANCE_AI_VIEW });
			});

			test('does not send a user who cannot use the assistant, because the flow ends in it', async () => {
				signUpAs(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
				useSettingsStore().settings.activeModules = [];

				expect(await runRootRedirect()).toBe('/home/workflows');
			});

			test('leaves the first landing of the build manually experiment to that experiment', async () => {
				signUpAs(FORCE_FIRST_WORKFLOW_EXPERIMENT.variant);
				Object.assign(useSettingsStore().settings, { n8nMetadata: { userId: 'cloud-user-1' } });
				useCloudPlanStore().setIsInstanceOwner(() => true);
				useCloudPlanStore().currentUserCloudInfo = {
					confirmed: true,
					username: 'owner',
					email: 'owner@example.com',
					onboardingTrack: TRACKS.buildManually,
					buildManuallyVariant: BUILD_MANUALLY_BY_DEFAULT_EXPERIMENT.canvas,
				};

				expect(await runRootRedirect()).toEqual({ name: VIEWS.NEW_WORKFLOW });
			});
		});
		// EOF Experiment cleanup
	});

	describe('workflow limits settings', () => {
		beforeEach(() => {
			settingsStore.settings.enterprise = createMockEnterpriseSettings();
		});

		afterEach(() => {
			settingsStore.settings.activeModules = [];
			settingsStore.settings.enterprise.executionLimits = false;
			useRBACStore().setGlobalScopes([]);
		});

		test.each([
			{ reason: 'the module is inactive', active: false, licensed: true, canRead: true },
			{ reason: 'the feature is unlicensed', active: true, licensed: false, canRead: true },
			{ reason: 'the user lacks read scope', active: true, licensed: true, canRead: false },
		])('redirects to the homepage when $reason', async ({ active, licensed, canRead }) => {
			settingsStore.settings.activeModules = active ? ['execution-limits'] : [];
			settingsStore.settings.enterprise.executionLimits = licensed;
			useRBACStore().setGlobalScopes(canRead ? ['executionLimit:read'] : []);

			await router.push({ name: EXECUTION_LIMITS_VIEW });

			const route = router.currentRoute.value;
			expect(route.redirectedFrom?.name).toBe(EXECUTION_LIMITS_VIEW);
			expect(route.matched.map(({ name }) => name)).toContain(VIEWS.HOMEPAGE);
		});

		test('opens the workflow limits page when all access checks pass', async () => {
			settingsStore.settings.activeModules = ['execution-limits'];
			settingsStore.settings.enterprise.executionLimits = true;
			useRBACStore().setGlobalScopes(['executionLimit:read']);

			await router.push({ name: EXECUTION_LIMITS_VIEW });

			expect(router.currentRoute.value.name).toBe(EXECUTION_LIMITS_VIEW);
			expect(router.currentRoute.value.path).toBe('/settings/security/execution-limits');
		});
	});

	describe('roles settings', () => {
		beforeEach(async () => {
			useRBACStore().setGlobalScopes(['role:manage']);
			// Reset to a neutral route so each push re-triggers the guard.
			await router.push('/workflows');
		});

		test('redirects /settings/project-roles to the Roles shell (project tab)', async () => {
			await router.push('/settings/project-roles');

			expect(router.currentRoute.value.name).toBe(VIEWS.ROLES_SETTINGS);
			expect(router.currentRoute.value.query.tab).toBe('project');
		});

		test('redirects /settings/instance-roles to the Roles shell (instance tab)', async () => {
			await router.push('/settings/instance-roles');

			expect(router.currentRoute.value.name).toBe(VIEWS.ROLES_SETTINGS);
			expect(router.currentRoute.value.query.tab).toBe('instance');
		});
	});

	describe('environments settings while the instance uses v2', () => {
		beforeEach(() => {
			router.addRoute(VIEWS.SETTINGS, {
				path: 'promotions',
				name: PROMOTIONS_SETTINGS_VIEW,
				component: App,
			});
			useRBACStore().setGlobalScopes(['sourceControl:manage']);
			settingsStore.settings.activeModules = ['promotions'];
			useSourceControlStore().preferences.environmentsVersion = 'v2';
		});

		afterEach(() => {
			router.removeRoute(PROMOTIONS_SETTINGS_VIEW);
			settingsStore.settings.activeModules = [];
			useSourceControlStore().preferences.environmentsVersion = undefined;
		});

		it('redirects /settings/environments to the v2 settings', async () => {
			await router.push('/settings/environments');

			expect(router.currentRoute.value.name).toBe(PROMOTIONS_SETTINGS_VIEW);
		});
	});

	// Kept last and self-contained: it logs the shared `currentUser` out for real
	// and flips session-expiry store state that every other test in this file
	// implicitly relies on staying logged in, so it restores both in its own
	// `afterEach` rather than depending on file/test order.
	describe('session-expiry redirect (registered on rest-api-client, see router.ts)', () => {
		afterEach(async () => {
			useSessionExpiryStore().handled = false;
			useNotificationsStore().setNotificationsSuppressed(false);
			window.preventNodeViewBeforeUnload = undefined;
			await useUsersStore().initialize();
			await router.replace('/workflow/router-test-reset');
		});

		// The actual `window.location.href` assignment isn't asserted on here: jsdom doesn't
		// implement real navigation, and swapping out `window.location` to spy on it breaks the
		// (also real, jsdom-hosted) HTTP request this test drives, since the mocked object lacks
		// the properties the request layer needs to resolve a relative baseURL. Asserting on
		// `router.resolve` (the same call the redirect makes to build its href) and on
		// `preventNodeViewBeforeUnload` (set immediately before the redirect) verifies the same
		// behavior without touching the real `window.location`.
		test('reloads to sign-in when a REST call to the app backend comes back 401', async () => {
			const rootStore = useRootStore();
			server.get('/rest/__test_401__', () => new Response(401, {}, { message: 'Unauthorized' }));
			const resolveSpy = vi.spyOn(router, 'resolve');

			await expect(get(rootStore.restApiContext.baseUrl, '/__test_401__')).rejects.toThrow();

			await vi.waitFor(() => {
				expect(window.preventNodeViewBeforeUnload).toBe(true);
			});

			expect(resolveSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					name: VIEWS.SIGNIN,
					query: expect.objectContaining({ sessionExpired: 'true' }),
				}),
			);
		});
	});

	describe('error thrown during authenticated-features init', () => {
		afterEach(async () => {
			await router.replace('/workflow/router-test-reset');
		});

		test('still settles the navigation and runs the normal permission checks, instead of leaving it unresolved', async () => {
			// The mock skips real authentication, so the guard redirects to sign-in.
			initializeAuthenticatedFeaturesSpy.mockRejectedValue(new Error('CAT-4040: boom'));

			await expect(router.push('/workflows')).resolves.toBeUndefined();
			expect(router.currentRoute.value.name).toBe(VIEWS.SIGNIN);
		}, 20000);
	});

	describe('error thrown from a route middleware', () => {
		afterEach(async () => {
			await router.replace('/workflow/router-test-reset');
		});

		test("redirects to sign-in instead of authorizing the route the check didn't complete for", async () => {
			vi.spyOn(middleware, 'authenticated').mockImplementation(() => {
				throw new Error('boom');
			});

			await expect(router.push('/workflows')).resolves.toBeUndefined();
			expect(router.currentRoute.value.name).toBe(VIEWS.SIGNIN);
		}, 20000);
	});
});

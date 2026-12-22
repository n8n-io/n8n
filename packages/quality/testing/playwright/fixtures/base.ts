import type { CurrentsFixtures, CurrentsWorkerFixtures } from '@currents/playwright';
import { fixtures as currentsFixtures } from '@currents/playwright';
import { test as base, expect, request } from '@playwright/test';
import type { GymTenant } from 'n8n-containers/services/gym';
import type { ServiceHelpers } from 'n8n-containers/services/types';
import type { N8NProcessUrl } from 'n8n-containers/stack';

import { a11yFixtures, type A11yTestFixtures } from './a11y';
import { shouldSkipContainerRequirement } from './capabilities';
import { watchConsoleErrors } from './console-error-monitor';
import {
	type CanvasRunGuard,
	engineParityDisposition,
	watchCanvasRuns,
	workflowSettingsFor,
} from './engine-parity';
import {
	environmentFixtures,
	type EnvironmentTestFixtures,
	type EnvironmentWorkerFixtures,
} from './environment';
import {
	roleFromTags,
	signIn,
	storageStateForEditor,
	wantsReset,
	type StorageState,
} from './session';
import { setupDefaultInterceptors } from '../config/intercepts';
import { backendV8CoverageFixtures } from '../fixtures/backend-v8-coverage';
import { observabilityFixtures, type ObservabilityTestFixtures } from '../fixtures/observability';
import {
	quarantineFixtures,
	type QuarantineTestFixtures,
	type QuarantineWorkerFixtures,
} from '../fixtures/quarantine';
import { v8CoverageFixtures } from '../fixtures/v8-coverage';
import { n8nPage } from '../pages/n8nPage';
import { ApiHelpers, type ApiHelpersOptions } from '../services/api-helper';
import { TestError, type TestRequirements } from '../Types';
import { setupTestRequirements } from '../utils/requirements';

type TestFixtures = EnvironmentTestFixtures & {
	n8n: n8nPage;
	/** An isolated API client with its own cookies, signed in as the test's role. */
	api: ApiHelpers;
	baseURL: string;
	/** Reset (with `@db:reset`), default features, then one sign-in. */
	session: StorageState;
	setupRequirements: (requirements: TestRequirements) => Promise<void>;
	/** Type-safe service helpers (mailpit, gitea, proxy, observability, etc.) */
	services: ServiceHelpers & { gym: GymTenant };
	/**
	 * Direct URLs to each main instance (bypasses load balancer).
	 * Empty unless the environment exposes its mains. Index 0 = main-1, Index 1 = main-2, etc.
	 */
	mainUrls: string[];
	/**
	 * Direct URL of every n8n process (mains, workers, webhook procs). Outside
	 * container mode this is the backend URL as a single main.
	 */
	processUrls: N8NProcessUrl[];
	/**
	 * Create an API helper for a specific main instance (bypasses load balancer).
	 * @param mainIndex - 0-based index of the main (0 = main-1, 1 = main-2, etc.)
	 */
	createApiForMain: (mainIndex: number) => Promise<ApiHelpers>;
	/** Internal auto fixture: per-spec backend V8 coverage (DEVP-370). No-op
	 *  unless COVERAGE_ENABLED. */
	backendCoverage: undefined;
	containerRequirement: undefined;
	/** Internal auto fixture: sorts a test into its engine v2 parity bucket by tag. */
	engineParity: undefined;
	/**
	 * Watches the runs the page starts and fails the test after it when one
	 * stayed on the legacy engine. A test that runs the legacy engine on purpose
	 * calls `allowLegacyRuns()`.
	 */
	canvasRuns: CanvasRunGuard;
};

type WorkerFixtures = EnvironmentWorkerFixtures & {
	apiOptions: ApiHelpersOptions;
	backendUrl: string;
	frontendUrl: string;
	internalUrl: string;
};

export const test = base.extend<
	TestFixtures &
		CurrentsFixtures &
		ObservabilityTestFixtures &
		QuarantineTestFixtures &
		A11yTestFixtures,
	WorkerFixtures & CurrentsWorkerFixtures & QuarantineWorkerFixtures
>({
	...currentsFixtures.baseFixtures,
	...v8CoverageFixtures,
	...backendV8CoverageFixtures,
	...currentsFixtures.actionFixtures,
	...observabilityFixtures,
	...quarantineFixtures,
	...a11yFixtures,

	...environmentFixtures,
	seedDatabase: [true, { scope: 'worker', option: true }],

	apiOptions: [
		async ({ n8nStackConfig }, use) => {
			await use({ workflowSettings: workflowSettingsFor(n8nStackConfig) });
		},
		{ scope: 'worker', box: true },
	],

	backendUrl: [async ({ environment }, use) => await use(environment.url), { scope: 'worker' }],
	frontendUrl: [
		async ({ environment }, use) => await use(environment.editorUrl),
		{ scope: 'worker' },
	],
	// n8n as seen from inside the stack, for specs that make n8n call itself
	// (an HTTP Request node, a webhook destination).
	internalUrl: [
		async ({ environment }, use) => await use(environment.internalUrl),
		{ scope: 'worker' },
	],

	// --- Test: which tests run here ---

	// Rejects an unknown @engine:* tag anywhere; only an engine v2 stack skips or
	// expects failure. See fixtures/engine-parity.ts for the tags.
	engineParity: [
		async ({ n8nStackConfig }, use, testInfo) => {
			const disposition = engineParityDisposition(testInfo.tags, n8nStackConfig.engine);
			if (disposition.action === 'skip') testInfo.skip(true, disposition.reason);
			if (disposition.action === 'expect-fail') testInfo.fail(true, disposition.reason);
			await use(undefined);
		},
		{ auto: true },
	],

	// Service requirements come from test.use(), so projects cannot filter them by title.
	containerRequirement: [
		async ({ capability, environment }, use, testInfo) => {
			testInfo.skip(
				shouldSkipContainerRequirement(capability, !environment.stack),
				'This test requires container services',
			);
			await use(undefined);
		},
		{ auto: true },
	],

	// --- Test: known state, identity, and clients ---

	session: async ({ environment }, use, { tags }) => {
		if (wantsReset(tags)) await environment.reset();
		await environment.applyDefaults();
		await use(await signIn(environment.url, roleFromTags(tags)));
	},

	baseURL: async ({ environment: { editorUrl } }, use) => await use(editorUrl),

	canvasRuns: async ({ context, n8nStackConfig }, use) => {
		const guard = await watchCanvasRuns(context, workflowSettingsFor(n8nStackConfig));
		await use(guard);
		guard.assertRoutedToEngine();
	},

	page: async (
		{ page, session, backendUrl, frontendUrl, apiOptions, canvasRuns },
		use,
		testInfo,
	) => {
		void canvasRuns;
		const consoleErrors = watchConsoleErrors(page.context());
		await setupDefaultInterceptors(page.context(), apiOptions);
		// 1 keeps normal debounce timing. Lower values speed tests up, but 0 causes races.
		await page.addInitScript(() => sessionStorage.setItem('N8N_DEBOUNCE_MULTIPLIER', '1'));
		await page.context().setStorageState(storageStateForEditor(session, backendUrl, frontendUrl));
		await use(page);
		await consoleErrors.report(testInfo);
	},

	api: async ({ backendUrl, session, apiOptions }, use) => {
		await using context = await request.newContext({ baseURL: backendUrl, storageState: session });
		await use(new ApiHelpers(context, apiOptions));
	},

	// n8n.api shares the page's cookies, so API and UI sign-in change the same session.
	n8n: async ({ page, apiOptions }, use) => {
		await use(new n8nPage(page, ApiHelpers.forPage(page, apiOptions)));
	},

	mainUrls: async ({ environment }, use) => await use(environment.mainUrls),
	processUrls: async ({ environment }, use) => await use(environment.processes),

	createApiForMain: async ({ environment, session, apiOptions }, use) => {
		await using contexts = new AsyncDisposableStack();
		await use(async (mainIndex) => {
			const url = environment.mainUrls[mainIndex];
			if (!url) {
				throw new TestError(
					`Invalid main index ${mainIndex}. Available mains: ${environment.mainUrls.length}. ` +
						'Ensure you are running in multi-main container mode.',
				);
			}
			const context = contexts.use(
				await request.newContext({ baseURL: url, storageState: session }),
			);
			return new ApiHelpers(context, apiOptions);
		});
	},

	setupRequirements: async ({ n8n, context }, use) => {
		await use(async (requirements) => await setupTestRequirements(n8n, context, requirements));
	},

	services: async ({ environment, n8nStackConfig }, use) => {
		const { services } = environment;
		if (!n8nStackConfig.services?.includes('gym')) {
			await use(services as TestFixtures['services']);
			return;
		}
		// Inherit the stack's lazy helpers without caching a tenant on the worker.
		await services.gym.withTenant(async (tenant) => {
			const gym = Object.assign(Object.create(services.gym), tenant);
			await use(Object.create(services, { gym: { value: gym } }));
		});
	},
});

export { expect };
export { A11Y_BUCKETS, DEFAULT_A11Y_TAGS } from './a11y';
export type { A11yBucket, A11yCheckOptions, A11yViolation } from './a11y';

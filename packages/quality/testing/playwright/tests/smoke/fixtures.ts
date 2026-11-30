import { isRecord } from '@n8n/utils/is-record';
import type { Browser, Page, TestInfo } from '@playwright/test';

import {
	extractNodeJsonItems,
	resolveSmokeConfig,
	SmokeClient,
	type SmokeConfig,
	type SmokeExecutionDetail,
	type SmokeStorageState,
} from './smoke-client';
import { buildHeaderEchoWebhookWorkflow } from './smoke-workflows';
import { n8nPage } from '../../pages/n8nPage';
import { expect, test as base } from '../../quality-test';
import { ApiHelpers } from '../../services/api-helper';

interface SmokeSession {
	version: string;
	storageState: SmokeStorageState;
}

export interface SmokeCleanup {
	trackWorkflow(workflowId: string): void;
	trackCredential(credentialId: string): void;
}

export interface HttpIntegrationTarget {
	targetUrl: string;
	isExternal: boolean;
}

export interface SmokeUiHelpers {
	/**
	 * Opens an unauthenticated browser context and completes either the owner
	 * setup form (fresh instance) or the sign-in form (existing instance) in the UI.
	 */
	bootstrapOrSignInInBrowser(
		browser: Browser,
		testInfo: TestInfo,
	): Promise<{ n8n: n8nPage; dispose: () => Promise<void> }>;

	/**
	 * Clicks Execute workflow in the editor, waits for the run POST response,
	 * and waits for the execute button spinner to clear.
	 */
	executeWorkflowOnCanvas(n8n: n8nPage): Promise<void>;

	/**
	 * Publishes the open workflow from the editor UI and dismisses the
	 * first-time activation confirmation modal if it opens.
	 */
	publishWorkflowInEditor(n8n: n8nPage): Promise<void>;

	/**
	 * Unpublishes the open workflow through the editor workflow menu and waits
	 * for the deactivation API response.
	 */
	unpublishWorkflowInEditor(n8n: n8nPage): Promise<void>;

	/**
	 * Returns `SMOKE_EXTERNAL_URL` when configured, or creates and activates a
	 * local echo webhook on the target instance that validates the auth header.
	 */
	prepareHttpIntegrationTarget(options: {
		token: string;
		headerName: string;
		secretValue: string;
		cleanup: SmokeCleanup;
	}): Promise<HttpIntegrationTarget>;

	/**
	 * Verifies the HTTP Request execution result both in the NDV output panel
	 * and in the persisted execution runData.
	 */
	verifyHttpIntegrationResult(
		n8n: n8nPage,
		execution: SmokeExecutionDetail,
		options: {
			token: string;
			headerName: string;
			secretValue: string;
			target: HttpIntegrationTarget;
		},
	): Promise<void>;

	/**
	 * Verifies n8n Assistant when `SMOKE_ASSISTANT_ENABLED=true` and AI
	 * credentials are configured; skips cleanly with an explicit annotation otherwise.
	 */
	verifyAssistantOrSkip(n8n: n8nPage, testInfo: TestInfo): Promise<void>;
}

type SmokeWorkerFixtures = {
	smokeConfig: SmokeConfig;
	smokeClient: SmokeClient;
	smokeSession: SmokeSession;
};

type SmokeTestFixtures = {
	n8n: n8nPage;
	smokeUi: SmokeUiHelpers;
	smokeCleanup: SmokeCleanup;
	smokeAnnotations: undefined;
};

function createN8nFacade(page: Page): n8nPage {
	return new n8nPage(page, ApiHelpers.forPage(page, {}));
}

async function dismissOptionalModalIfVisible(page: Page, testId: string): Promise<void> {
	const modal = page.getByTestId(testId);
	const visible = await modal
		.waitFor({ state: 'visible', timeout: 2_000 })
		.then(() => true)
		.catch(() => false);
	if (!visible) return;

	const gotIt = modal.getByRole('button', { name: 'Got it' });
	if (await gotIt.isVisible().catch(() => false)) {
		await gotIt.click();
		await modal.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => undefined);
	}
}

async function dismissPersonalizationModalIfVisible(page: Page): Promise<void> {
	const skipButton = page.getByRole('button', { name: /skip|get started/i }).first();
	const personalizationDialog = page.getByRole('dialog').filter({ hasText: /customize n8n/i });
	const visible = await personalizationDialog
		.waitFor({ state: 'visible', timeout: 2_500 })
		.then(() => true)
		.catch(() => false);
	if (!visible) return;

	if (await skipButton.isVisible().catch(() => false)) {
		await skipButton.click().catch(() => undefined);
	}
	await page.keyboard.press('Escape').catch(() => undefined);
	await personalizationDialog.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => undefined);
}

function findHeaderValueCaseInsensitive(
	headers: Record<string, unknown>,
	headerName: string,
): string | undefined {
	const expectedKey = headerName.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() !== expectedKey) continue;
		if (typeof value === 'string') return value;
		if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
	}
	return undefined;
}

function extractEchoedHeaderValue(
	item: Record<string, unknown>,
	headerName: string,
): string | undefined {
	if (isRecord(item.headers)) {
		const direct = findHeaderValueCaseInsensitive(item.headers, headerName);
		if (direct !== undefined) return direct;
	}
	if (isRecord(item.request) && isRecord(item.request.headers)) {
		const nested = findHeaderValueCaseInsensitive(item.request.headers, headerName);
		if (nested !== undefined) return nested;
	}
	return undefined;
}

function createSmokeUiHelpers(config: SmokeConfig, client: SmokeClient): SmokeUiHelpers {
	return {
		async bootstrapOrSignInInBrowser(browser: Browser, testInfo: TestInfo) {
			await client.waitForReady();
			const needsSetup = await client.needsOwnerSetup();

			const context = await browser.newContext({
				baseURL: config.baseUrl,
				ignoreHTTPSErrors: true,
			});
			const page = await context.newPage();
			const n8n = createN8nFacade(page);

			try {
				if (needsSetup) {
					await page.goto('/setup');
					const setupForm = page.getByTestId('setup-form');
					await expect(setupForm).toBeVisible({ timeout: 30_000 });

					await setupForm
						.locator('input[type="email"], input[name="email"]')
						.first()
						.fill(config.ownerEmail);
					await setupForm.locator('input[name="firstName"]').fill(config.ownerFirstName);
					await setupForm.locator('input[name="lastName"]').fill(config.ownerLastName);
					await setupForm
						.locator('input[type="password"], input[name="password"]')
						.first()
						.fill(config.ownerPassword);

					const setupResponse = page.waitForResponse(
						(res) => res.url().includes('/rest/owner/setup') && res.request().method() === 'POST',
						{ timeout: 30_000 },
					);
					await setupForm.getByTestId('form-submit-button').click();
					const res = await setupResponse;
					expect(res.ok(), `Owner setup failed with HTTP ${res.status()}`).toBe(true);

					await page.waitForURL((url) => !url.pathname.endsWith('/setup'), { timeout: 30_000 });
					const { version } = await client.ensureOwnerAndSignIn();
					testInfo.annotations.push({ type: 'n8n-version', description: version });
					await dismissPersonalizationModalIfVisible(page);
				} else {
					await n8n.signIn.loginWithEmailAndPassword(config.ownerEmail, config.ownerPassword);
					await page.waitForURL((url) => !url.pathname.endsWith('/signin'), { timeout: 30_000 });
					const { version } = await client.ensureOwnerAndSignIn();
					testInfo.annotations.push({ type: 'n8n-version', description: version });
				}
			} catch (error) {
				await context.close();
				throw error;
			}

			return {
				n8n,
				dispose: async () => {
					await context.close();
				},
			};
		},

		async executeWorkflowOnCanvas(n8n: n8nPage) {
			const runResponsePromise = n8n.page.waitForResponse(
				(response) =>
					response.url().includes('/rest/workflows/') &&
					response.url().includes('/run') &&
					response.request().method() === 'POST',
				{ timeout: 30_000 },
			);

			await n8n.canvas.clickExecuteWorkflowButton();
			const runResponse = await runResponsePromise;
			expect(runResponse.ok(), `Manual run request failed with HTTP ${runResponse.status()}`).toBe(
				true,
			);
			await expect(n8n.canvas.getExecuteWorkflowButtonSpinner()).toBeHidden({ timeout: 30_000 });
		},

		async publishWorkflowInEditor(n8n: n8nPage) {
			await n8n.notifications.quickCloseAll();
			await n8n.canvas.publishWorkflow();
			await dismissOptionalModalIfVisible(n8n.page, 'activation-modal');
			await expect(n8n.canvas.getPublishedIndicator()).toBeVisible({ timeout: 15_000 });
		},

		async unpublishWorkflowInEditor(n8n: n8nPage) {
			await n8n.notifications.quickCloseAll();
			await dismissOptionalModalIfVisible(n8n.page, 'activation-modal');

			const versionMenuButton = n8n.page.getByTestId('version-menu-button');
			if (await versionMenuButton.isVisible().catch(() => false)) {
				await versionMenuButton.click();
				const versionUnpublishItem = n8n.page.getByTestId('version-menu-item-unpublish');
				await expect(versionUnpublishItem).toBeVisible({ timeout: 10_000 });
				await versionUnpublishItem.click();
			} else {
				await n8n.workflowMenu.open();
				await expect(n8n.workflowMenu.getUnpublishItem()).toBeVisible({ timeout: 10_000 });
				await n8n.workflowMenu.clickUnpublish();
			}

			await expect(n8n.workflowMenu.getUnpublishModal()).toBeVisible({ timeout: 10_000 });
			const deactivateResponse = n8n.page.waitForResponse(
				(res) =>
					res.url().includes('/rest/workflows/') &&
					res.url().includes('/deactivate') &&
					res.request().method() === 'POST',
				{ timeout: 15_000 },
			);
			await n8n.workflowMenu.confirmUnpublishModal();
			const res = await deactivateResponse;
			expect(res.ok(), `Deactivate workflow failed with HTTP ${res.status()}`).toBe(true);
			await expect(n8n.canvas.getPublishedIndicator()).toBeHidden({ timeout: 15_000 });
		},

		async prepareHttpIntegrationTarget({ token, headerName, secretValue, cleanup }) {
			if (config.externalUrl) {
				return {
					targetUrl: config.externalUrl,
					isExternal: true,
				};
			}

			const webhookPath = `smoke-echo-${token.toLowerCase()}`;
			const echoWorkflow = await client.createWorkflow(
				buildHeaderEchoWebhookWorkflow({
					token,
					webhookPath,
					headerName,
					expectedHeaderValue: secretValue,
				}),
			);
			cleanup.trackWorkflow(echoWorkflow.id);
			await client.activateWorkflow(echoWorkflow.id, echoWorkflow.versionId);

			// Confirm the echo webhook is registered before executing the client workflow.
			const probe = await client.triggerWebhook(webhookPath, {
				method: 'GET',
				headers: { [headerName]: secretValue },
			});
			expect(
				probe.response.ok(),
				`Echo webhook pre-flight failed (${probe.response.status()}): ${probe.text.slice(0, 300)}`,
			).toBe(true);

			return {
				targetUrl: await client.resolveInternalWebhookUrl(webhookPath),
				isExternal: false,
			};
		},

		async verifyHttpIntegrationResult(n8n, execution, { token, headerName, secretValue, target }) {
			await n8n.canvas.openNode('HTTP Request');
			const outputPanel = n8n.ndv.getOutputDataContainer();
			await expect(outputPanel).toBeVisible({ timeout: 15_000 });

			const items = extractNodeJsonItems(execution.runData, 'HTTP Request');
			expect(items.length).toBeGreaterThan(0);

			if (!target.isExternal) {
				await expect(outputPanel).toContainText(token);
				await expect(outputPanel).toContainText('true');
				expect(items).toEqual(
					expect.arrayContaining([
						expect.objectContaining({
							authenticated: true,
							marker: token,
						}),
					]),
				);
			} else {
				const echoedValue = items
					.map((item) => extractEchoedHeaderValue(item, headerName))
					.find((value) => value !== undefined);
				expect(
					echoedValue,
					`Expected SMOKE_EXTERNAL_URL (${target.targetUrl}) to echo header "${headerName}" in JSON "headers" or "request.headers"`,
				).toBe(secretValue);
			}

			await n8n.ndv.close();
		},

		async verifyAssistantOrSkip(n8n: n8nPage, testInfo: TestInfo) {
			if (!config.assistantEnabled) {
				const reason =
					'SMOKE_ASSISTANT_ENABLED is not "true" (AI credentials absent); skipping n8n Assistant verification';
				testInfo.annotations.push({ type: 'skip-reason', description: reason });
				testInfo.skip(true, reason);
				return;
			}

			const [settings, moduleSettings] = await Promise.all([
				client.getSettings(),
				client.getModuleSettings(),
			]);

			const instanceAi = isRecord(moduleSettings['instance-ai'])
				? moduleSettings['instance-ai']
				: undefined;
			const legacyAssistant = isRecord(settings.aiAssistant) ? settings.aiAssistant : undefined;

			const instanceAiEnabled = instanceAi?.enabled === true;
			const instanceAiConfigured =
				instanceAi?.setupCompleted === true ||
				instanceAi?.proxyEnabled === true ||
				instanceAi?.cloudManaged === true;

			if (instanceAiEnabled) {
				if (!instanceAiConfigured) {
					const reason =
						'n8n Assistant module is active, but AI credentials are not configured (setupCompleted=false); skipping';
					testInfo.annotations.push({ type: 'skip-reason', description: reason });
					testInfo.skip(true, reason);
					return;
				}

				await n8n.instanceAi.goto();
				await expect(n8n.instanceAi.getChatInput()).toBeVisible({ timeout: 30_000 });
				await n8n.instanceAi.sendMessage('Reply with the single word: pong');
				await expect(n8n.instanceAi.getUserMessages().first()).toBeVisible({ timeout: 15_000 });
				await n8n.instanceAi.waitForResponseComplete(60_000);
				await expect(n8n.instanceAi.getOutOfCreditsError()).toHaveCount(0);
				const assistantMessage = n8n.instanceAi.getAssistantMessages().first();
				await expect(assistantMessage).toBeVisible();
				await expect(assistantMessage.locator('.n8n-callout')).toHaveCount(0);
				await expect(assistantMessage).toContainText(/pong/i);
				return;
			}

			if (legacyAssistant?.enabled === true) {
				if (legacyAssistant.setup !== true) {
					const reason =
						'Legacy aiAssistant is enabled, but AI credentials are not configured (setup=false); skipping';
					testInfo.annotations.push({ type: 'skip-reason', description: reason });
					testInfo.skip(true, reason);
					return;
				}

				await n8n.start.fromBlankCanvas();
				const trigger = n8n.aiAssistant
					.getAskAssistantFloatingButton()
					.or(n8n.aiAssistant.getAskAssistantCanvasActionButton())
					.first();
				await expect(trigger).toBeVisible({ timeout: 15_000 });
				await trigger.click();
				await expect(n8n.aiAssistant.getAskAssistantSidebar()).toBeVisible({ timeout: 15_000 });
				await expect(n8n.aiAssistant.getChatInput()).toBeVisible({ timeout: 15_000 });
				await n8n.aiAssistant.sendMessage('Reply with the single word: pong');
				await n8n.aiAssistant.waitForStreamingComplete({ timeout: 60_000 });
				const assistantMessage = n8n.aiAssistant.getChatMessagesAssistant().last();
				await expect(assistantMessage).toBeVisible();
				await expect(assistantMessage.locator('.n8n-callout')).toHaveCount(0);
				await expect(assistantMessage).toContainText(/pong/i);
				return;
			}

			throw new Error(
				'SMOKE_ASSISTANT_ENABLED=true, but neither instance-ai nor aiAssistant is enabled on the target instance',
			);
		},
	};
}

export const test = base.extend<SmokeTestFixtures, SmokeWorkerFixtures>({
	smokeConfig: [resolveSmokeConfig(), { scope: 'worker', option: true }],

	smokeClient: [
		async ({ smokeConfig }, use) => {
			const client = await SmokeClient.create(smokeConfig);
			try {
				await use(client);
			} finally {
				await client.dispose();
			}
		},
		{ scope: 'worker' },
	],

	smokeSession: [
		async ({ smokeClient }, use) => {
			const { version } = await smokeClient.ensureOwnerAndSignIn();
			const storageState = await smokeClient.getStorageState();
			await use({ version, storageState });
		},
		{ scope: 'worker' },
	],

	smokeAnnotations: [
		async ({ smokeConfig }, use, testInfo) => {
			testInfo.annotations.push(
				{ type: 'smoke-channel', description: smokeConfig.channel },
				{ type: 'smoke-profile', description: smokeConfig.profile },
				{ type: 'target-url', description: smokeConfig.baseUrl },
			);
			await use(undefined);
		},
		{ auto: true },
	],

	n8n: async ({ browser, smokeConfig, smokeSession }, use, testInfo) => {
		testInfo.annotations.push({ type: 'n8n-version', description: smokeSession.version });
		const context = await browser.newContext({
			baseURL: smokeConfig.baseUrl,
			storageState: smokeSession.storageState,
			ignoreHTTPSErrors: true,
		});
		const page = await context.newPage();
		await page.addInitScript(() => {
			sessionStorage.setItem('N8N_DEBOUNCE_MULTIPLIER', '1');
			localStorage.setItem('N8N_AGENTS_N8N_CHAT_HINT_NEW_CHAT_SIDEBAR_DISMISSED', 'true');
			localStorage.setItem('N8N_AGENTS_N8N_CHAT_HINT_CHANNEL_CHIP_DISMISSED', 'true');
		});
		const n8n = createN8nFacade(page);
		try {
			await use(n8n);
		} finally {
			await context.close();
		}
	},

	smokeUi: async ({ smokeConfig, smokeClient }, use) => {
		await use(createSmokeUiHelpers(smokeConfig, smokeClient));
	},

	smokeCleanup: async ({ smokeClient }, use) => {
		const workflowIds: string[] = [];
		const credentialIds: string[] = [];

		try {
			await use({
				trackWorkflow(workflowId: string) {
					workflowIds.push(workflowId);
				},
				trackCredential(credentialId: string) {
					credentialIds.push(credentialId);
				},
			});
		} finally {
			for (const workflowId of workflowIds.reverse()) {
				await smokeClient.deleteWorkflowSafe(workflowId);
			}
			for (const credentialId of credentialIds.reverse()) {
				await smokeClient.deleteCredentialSafe(credentialId);
			}
		}
	},
});

export { expect };

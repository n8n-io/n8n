import { expect, type Locator, type Page, type Response } from '@playwright/test';

import { BasePage } from './BasePage';
import { hoverToReveal } from '../utils/retry-utils';
import { AgentChatEmptyState } from './components/agent-chat-empty-state';
import { AgentChatTranscript } from './components/agent-chat-transcript';
import { CredentialModal } from './components/CredentialModal';
import { InstanceAiSidebar } from './components/InstanceAiSidebar';
import { InstanceAiWorkflowSetup } from './components/InstanceAiWorkflowSetup';

export class InstanceAiPage extends BasePage {
	readonly sidebar: InstanceAiSidebar;
	readonly workflowSetup: InstanceAiWorkflowSetup;
	readonly credentialModal: CredentialModal;
	readonly agentChatEmptyState: AgentChatEmptyState;
	readonly agentChatTranscript: AgentChatTranscript;

	constructor(page: Page) {
		super(page);
		this.sidebar = new InstanceAiSidebar(page.getByTestId('instance-ai-thread-list'));
		this.workflowSetup = new InstanceAiWorkflowSetup(
			page.getByTestId('instance-ai-workflow-setup'),
		);
		this.credentialModal = CredentialModal.fromPage(page);
		this.agentChatEmptyState = new AgentChatEmptyState(
			page.locator('[data-testid="agent-n8n-chat-empty-state"]'),
		);
		this.agentChatTranscript = new AgentChatTranscript(
			page.getByRole('region', { name: 'Messages', exact: true }),
		);
	}

	private get container(): Locator {
		return this.page.getByTestId('instance-ai-container');
	}

	async goto(): Promise<void> {
		await this.page.goto('/');
		await this.enableInstanceAiIfPrompted();
		await this.getChatInput()
			.waitFor({ state: 'visible', timeout: 10_000 })
			.catch(async () => {
				await this.getNewThreadButton().click({ timeout: 10_000 });
				await this.enableInstanceAiIfPrompted();
			});
		await expect(this.getChatInput()).toBeVisible({ timeout: 30_000 });
		await expect(this.getSendButton()).toBeVisible({ timeout: 30_000 });
	}

	async gotoOnboarding(): Promise<void> {
		await this.page.goto('/assistant');
		await expect(
			this.container
				.getByTestId('assistant-setup-intro')
				.or(this.container.getByTestId('assistant-setup-incomplete')),
		).toBeVisible({ timeout: 30_000 });
	}

	getSetupButton(): Locator {
		return this.container
			.getByTestId('assistant-setup-cta')
			.or(this.container.getByTestId('assistant-finish-setup-cta'));
	}

	getOnboardingWizard(): Locator {
		return this.page.getByRole('dialog', { name: 'Set up n8n Assistant' });
	}

	getWizardPrimaryButton(): Locator {
		return this.getOnboardingWizard().getByTestId('wizard-primary');
	}

	getSearchProvider(provider: 'searxng' | 'brave' | 'disabled'): Locator {
		return this.getOnboardingWizard().getByTestId(`assistant-search-${provider}`);
	}

	getSearchValueInput(): Locator {
		return this.getOnboardingWizard().getByTestId('assistant-search-value');
	}

	getVerificationError(): Locator {
		return this.getOnboardingWizard().getByTestId('assistant-verification-error');
	}

	getOnboardingDoneHeading(): Locator {
		return this.getOnboardingWizard().getByRole('heading', {
			name: 'n8n Assistant is on for everyone on this instance',
		});
	}

	async mockSearchVerification(
		response: { ok: true; resultCount: number } | { ok: false; failure: string },
	): Promise<void> {
		await this.page.route('**/rest/assistant/settings/verify/search', async (route) => {
			await route.fulfill({ json: { data: response } });
		});
	}

	async enableInstanceAiIfPrompted(): Promise<void> {
		const dialog = this.page.getByRole('dialog').filter({ hasText: 'Try new n8n Assistant' });
		try {
			await dialog.waitFor({ state: 'visible', timeout: 3_000 });
		} catch {
			return;
		}

		await dialog.getByRole('button', { name: /Enable n8n Assistant on this instance/ }).click();
		await dialog.getByRole('button', { name: /^(Continue|Enable)$/ }).click();
		await dialog.waitFor({ state: 'hidden' });
	}

	async gotoThread(threadId: string): Promise<void> {
		await this.page.goto(`/assistant/${threadId}`);
	}

	async gotoAgentChat(agentId: string, threadId?: string): Promise<void> {
		const path = `/assistant/agents/${agentId}`;
		await this.page.goto(threadId ? `${path}/${threadId}` : path);
	}

	/** Thread id of the conversation currently open, read from the URL. */
	getCurrentThreadId(): string {
		const threadId = new URL(this.page.url()).pathname.split('/').pop();
		if (!threadId) throw new Error(`No thread id in URL: ${this.page.url()}`);
		return threadId;
	}

	getContainer(): Locator {
		return this.container;
	}

	getSidebarToggle(): Locator {
		return this.getContainer().getByTestId('instance-ai-sidebar-toggle');
	}

	getNewThreadButton(): Locator {
		return this.page
			.getByTestId('project-instance-ai-menu-item')
			.getByRole('menuitem', { name: 'Assistant', exact: true });
	}

	/**
	 * Open the chat-history popover if needed and wait until its list is queryable.
	 */
	async openSidebar(): Promise<void> {
		const threadList = this.page.getByTestId('instance-ai-thread-list');
		if (!(await threadList.isVisible())) {
			await this.getSidebarToggle().click({ timeout: 10_000 });
		}
		await threadList.waitFor({ state: 'visible' });
	}

	// ── Messages ──────────────────────────────────────────────────────

	getChatInput(): Locator {
		return this.container.getByRole('textbox').or(this.container.getByRole('combobox'));
	}

	getComposer(): Locator {
		return this.container.getByTestId('instance-ai-composer');
	}

	async openConnectors(): Promise<void> {
		await this.container
			.getByRole('button', { name: 'Add context with connectors, files and more', exact: true })
			.click();
		await this.page.getByRole('menuitem', { name: 'Connect services', exact: true }).click();
		await this.getConnectorsDialog().waitFor({ state: 'visible' });
	}

	getConnectorsDialog(): Locator {
		return this.page.getByRole('dialog', { name: 'Connectors', exact: true });
	}

	getConnectorConnectButton(serverTitle: string): Locator {
		return this.getConnectorsDialog()
			.getByTestId('tools-connection-row')
			.filter({ hasText: serverTitle })
			.getByTestId('tool-credential-picker-trigger-connect');
	}

	async scrollConnectorsToBottom(): Promise<void> {
		await this.getConnectorsDialog()
			.locator('.recycle-scroller-wrapper')
			.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
	}

	getConnectorCredentialMenu(): Locator {
		return this.getVisiblePoppers().filter({
			has: this.page.getByTestId('tool-credential-picker-search'),
		});
	}

	getConnectorCreateCredentialButton(): Locator {
		return this.page.getByTestId('tool-credential-picker-create');
	}

	getSendButton(): Locator {
		return this.container.getByTestId('instance-ai-send-button');
	}

	getStopButton(): Locator {
		return this.container.getByTestId('instance-ai-stop-button');
	}

	getUserMessages(): Locator {
		return this.container.getByTestId('instance-ai-user-message');
	}

	getAssistantMessages(): Locator {
		return this.container.getByTestId('instance-ai-assistant-message');
	}

	getAssistantMessageText(text: string | RegExp): Locator {
		return this.getAssistantMessages().getByText(text);
	}

	/**
	 * Text anywhere in the chat panel. Broader than `getAssistantMessageText`: a run's
	 * output can land outside an assistant-message bubble (an error callout, a status
	 * line), so use this when the assertion is "the panel says this" rather than "this
	 * message says this".
	 */
	getPanelText(text: string | RegExp): Locator {
		return this.getContainer().getByText(text);
	}

	/** Tailored out-of-credits error callout shown when a run fails due to exhausted quota. */
	getOutOfCreditsError(): Locator {
		return this.container.getByTestId('instance-ai-out-of-credits');
	}

	getOutOfCreditsUpgradeButton(): Locator {
		return this.container.getByTestId('instance-ai-out-of-credits-upgrade');
	}

	getStatusBar(): Locator {
		return this.container.getByTestId('instance-ai-run-activity');
	}

	/** "Working in the background..." indicator — visible when orchestrator is done but child agents still building. */
	getBackgroundTaskIndicator(): Locator {
		return this.container.getByText('Working in the background...');
	}

	getEmptyState(): Locator {
		return this.container.getByTestId('instance-ai-empty-state');
	}

	// ── Attachments ────────────────────────────────────────────────────

	getFileInput(): Locator {
		return this.getContainer().locator('input[type="file"]');
	}

	getAttachmentsAt(messageIndex: number): Locator {
		return this.getUserMessages().nth(messageIndex).locator('.n8n-attachment');
	}

	/**
	 * Staged files and resource chips expose different remove controls.
	 */
	getComposerAttachments(): Locator {
		return this.getContainer().locator(
			'[data-test-id="attachment-remove"], [data-test-id^="attachment-preview-remove-"]',
		);
	}

	getMentionButton(): Locator {
		return this.container.getByTestId('instance-ai-mention-button');
	}

	getMentionMenu(): Locator {
		return this.page.getByTestId('instance-ai-mention-menu-content');
	}

	getMentionMenuItem(name: string | RegExp): Locator {
		return this.page.getByRole('menuitem', { name });
	}

	async highlightMentionWithKeyboard(name: string | RegExp): Promise<void> {
		const item = this.getMentionMenuItem(name);
		await item.waitFor({ state: 'visible' });
		const input = this.getChatInput();
		for (let index = 0; index < 20; index++) {
			if ((await item.getAttribute('data-virtual-highlighted')) !== null) {
				return;
			}
			await input.press('ArrowDown');
		}

		throw new Error(`Could not highlight mention menu item: ${String(name)}`);
	}

	async selectMentionWithKeyboard(name: string | RegExp): Promise<void> {
		await this.highlightMentionWithKeyboard(name);
		await this.getChatInput().press('Enter');
	}

	async openHighlightedMentionSubmenu(): Promise<void> {
		await this.getChatInput().press('ArrowRight');
	}

	// Scoped to the composer: a sent message renders the same cards for its attachments.
	getComposerWorkflowChip(name: string | RegExp): Locator {
		return this.getComposer().getByTestId('attachment-preview-resource').filter({ hasText: name });
	}

	getComposerWorkflowRemoveButton(name: string | RegExp): Locator {
		return this.getComposerWorkflowChip(name).getByTestId('attachment-remove');
	}

	getComposerNodeChip(name: string | RegExp): Locator {
		return this.getComposer().getByTestId('nodes-chip-node').filter({ hasText: name });
	}

	getComposerGroupChip(name: string | RegExp): Locator {
		return this.getComposer().getByTestId('nodes-chip-group').filter({ hasText: name });
	}

	getUserMessageByText(text: string | RegExp): Locator {
		return this.getUserMessages().filter({ hasText: text });
	}

	getWorkflowChipInMessage(message: Locator, name: string | RegExp): Locator {
		return message.getByTestId('attachment-preview-resource').filter({ hasText: name });
	}

	getNodeChipInMessage(message: Locator, name: string | RegExp): Locator {
		return message.getByRole('group', { name });
	}

	async reloadThread(): Promise<void> {
		await this.page.reload();
		await this.getChatInput().waitFor({ state: 'visible', timeout: 30_000 });
	}

	getCurrentPath(): string {
		return new URL(this.page.url()).pathname;
	}

	// ── Confirmations ─────────────────────────────────────────────────

	getConfirmApproveButton(): Locator {
		return this.container.getByTestId('approval-card-allow-once');
	}

	getConfirmAlwaysAllowButton(): Locator {
		return this.container.getByTestId('approval-card-always-allow');
	}

	getConfirmDenyButton(): Locator {
		return this.container.getByTestId('approval-card-deny');
	}

	getDomainAccessApprove(): Locator {
		return this.container.getByTestId('domain-access-allow-once');
	}

	getDomainAccessAlwaysAllow(): Locator {
		return this.container.getByTestId('domain-access-allow-domain');
	}

	getGatewayDecisionApprove(): Locator {
		return this.container.getByTestId('gateway-decision-approve');
	}

	getCredentialContinue(): Locator {
		return this.container.getByTestId('instance-ai-credential-continue-button');
	}

	getConfirmationText(text: string): Locator {
		return this.container.getByText(text, { exact: false });
	}

	/**
	 * Returns a locator that matches ANY type of approve/continue button.
	 * Uses Playwright's `or()` to race between confirmation types.
	 */
	getAnyApproveButton(): Locator {
		return this.getConfirmApproveButton()
			.or(this.getDomainAccessApprove())
			.or(this.getCredentialContinue());
	}

	// ── Preview ───────────────────────────────────────────────────────
	//
	// The artifact preview mounts the workflow editor directly in the page
	// (no iframe), rooted at `[data-test-id="workflow-canvas-host"]`. Scope
	// everything to that root so we don't accidentally match canvas elements
	// that belong to the main editor on the same document.

	private getPreviewCanvas(): Locator {
		return this.container.getByTestId('workflow-canvas-host');
	}

	getPreviewCanvasNodes(): Locator {
		return this.getPreviewCanvas().locator('[data-test-id="canvas-node"]');
	}

	getPreviewRunningNodes(): Locator {
		return this.getPreviewCanvas().locator(
			'[data-test-id="canvas-node"].running, [data-test-id="canvas-node"].waiting',
		);
	}

	getPreviewSuccessIndicators(): Locator {
		return this.getPreviewCanvas().locator('[data-test-id="canvas-node-status-success"]');
	}

	getPreviewToggleButton(): Locator {
		return this.getPreviewPanel().getByTestId('instance-ai-artifacts-preview-toggle');
	}

	getShowPreviewButton(): Locator {
		return this.container.locator(
			'[data-test-id="instance-ai-artifacts-preview-toggle"][aria-pressed="false"]',
		);
	}

	getPreviewPanel(): Locator {
		return this.container.getByTestId('instance-ai-preview-panel');
	}

	getAppHeader(): Locator {
		return this.container.getByTestId('app-header');
	}

	getAppPreviewTab(): Locator {
		return this.getAppHeader().getByTestId('app-header-tabs').getByTestId('radio-button-preview');
	}

	getAppConfigureTab(): Locator {
		return this.getAppHeader().getByTestId('app-header-tabs').getByTestId('radio-button-configure');
	}

	getAppPublishButton(): Locator {
		return this.getAppHeader().getByTestId('app-publish-button');
	}

	getAppShareButton(): Locator {
		return this.getAppHeader().getByTestId('app-share-trigger');
	}

	getAppSharePopoverContent(): Locator {
		return this.getVisiblePoppers().getByTestId('app-share-content');
	}

	/**
	 * Injects `publishedUrl` into the app detail response so the header renders
	 * the Share popover button alongside Publish without publishing a live bundle.
	 */
	async mockPublishedAppUrl(projectId: string, appId: string, publishedUrl: string): Promise<void> {
		await this.page.route(`**/rest/projects/${projectId}/apps/${appId}`, async (route) => {
			if (route.request().method() !== 'GET') {
				await route.continue();
				return;
			}
			const response = await route.fetch();
			const body = (await response.json()) as { data?: Record<string, unknown> };
			await route.fulfill({
				response,
				json: {
					...body,
					data: body.data ? { ...body.data, publishedUrl } : body.data,
				},
			});
		});
	}

	/**
	 * Stubs a built version and preview grant for an app so the header's Publish
	 * button is enabled without requiring an external build sandbox.
	 */
	async mockBuiltAppVersion(projectId: string, appId: string, versionId: string): Promise<void> {
		const now = new Date().toISOString();
		await this.page.route(`**/rest/projects/${projectId}/apps/${appId}/versions`, async (route) => {
			if (route.request().method() !== 'GET') {
				await route.continue();
				return;
			}
			await route.fulfill({
				json: {
					data: [
						{
							id: versionId,
							appId,
							label: 'v1',
							description: null,
							sourceArtifactId: 1,
							bundleArtifactId: 2,
							buildStatus: 'succeeded',
							createdAt: now,
							updatedAt: now,
						},
					],
				},
			});
		});
		await this.page.route(
			`**/rest/projects/${projectId}/apps/${appId}/versions/${versionId}/preview`,
			async (route) => {
				await route.fulfill({
					json: {
						data: {
							url: 'http://apps.example.test/',
							authorizeUrl: 'http://apps.example.test/authorize',
						},
					},
				});
			},
		);
		await this.page.route(
			`**/rest/projects/${projectId}/apps/${appId}/versions/${versionId}/publish-preview`,
			async (route) => {
				await route.fulfill({ json: { data: { resources: [] } } });
			},
		);
		await this.page.route('http://apps.example.test/**', async (route) => {
			await route.fulfill({
				status: 200,
				contentType: 'text/html',
				body: '<!doctype html><html><body></body></html>',
			});
		});
	}

	getBuilderChat(): Locator {
		return this.container.getByTestId('instance-ai-builder-chat');
	}

	getAgentTestButton(): Locator {
		return this.getPreviewPanel().locator('[data-testid="agent-header-preview-btn"]');
	}

	getAgentTestChatInner(): Locator {
		return this.getBuilderChat().locator('[data-testid="agent-preview-dock"] > div');
	}

	async getAgentTestChatBoundsDifference(): Promise<number> {
		const host = await this.getBuilderChat().boundingBox();
		const dock = this.getBuilderChat().locator('[data-testid="agent-preview-dock"]');
		const bounds = await dock.boundingBox();
		const inner = await this.getAgentTestChatInner().boundingBox();
		if (!host || !bounds || !inner) throw new Error('The test chat is not visible');
		return Math.max(
			...[bounds, inner].flatMap((box) => [
				Math.abs(box.x - host.x),
				Math.abs(box.y - host.y),
				Math.abs(box.width - host.width),
				Math.abs(box.height - host.height),
			]),
		);
	}

	getPreviewTabByName(name: string | RegExp): Locator {
		return this.getPreviewPanel().getByRole('tab', { name });
	}

	/**
	 * Resolves to the preview's canvas root. Used by tests to assert the
	 * preview is hidden (collapsing the panel removes the host from the DOM
	 * via `v-if`, so the locator becomes hidden).
	 */
	getPreviewIframeLocator(): Locator {
		return this.getPreviewCanvas();
	}

	getPreviewRunWorkflowButton(): Locator {
		return this.getPreviewCanvas().getByTestId('execute-workflow-button');
	}

	getPreviewRunWorkflowButtonSpinner(): Locator {
		return this.getPreviewRunWorkflowButton().locator('.n8n-spinner');
	}

	async runPreviewWorkflow(): Promise<void> {
		const runButton = this.getPreviewRunWorkflowButton();
		const approvalButton = this.getConfirmApproveButton();
		let action: 'approve' | 'run' | undefined;
		await expect
			.poll(
				async () => {
					if (await approvalButton.isVisible().catch(() => false)) {
						action = 'approve';
						return action;
					}
					if (await runButton.isEnabled().catch(() => false)) {
						action = 'run';
						return action;
					}
					return undefined;
				},
				{ intervals: [500, 1_000, 2_000], timeout: 120_000 },
			)
			.toBeDefined();

		if (action === 'approve') {
			await approvalButton.dispatchEvent('click');
		} else {
			await runButton.click();
		}
	}

	async runPreviewWorkflowAndWaitForCompletion(timeout = 30_000): Promise<void> {
		const completedExecutionIds = new Set<string>();
		const onResponse = (response: Response) => {
			if (response.request().method() !== 'GET' || !response.ok()) return;
			const match = response.url().match(/\/rest\/executions\/([^/?#]+)/);
			if (match) completedExecutionIds.add(match[1]);
		};
		this.page.on('response', onResponse);

		try {
			const runResponsePromise = this.page.waitForResponse(
				(response) =>
					response.url().includes('/rest/workflows/') &&
					response.url().includes('/run') &&
					response.request().method() === 'POST',
				{ timeout: 120_000 },
			);

			await this.runPreviewWorkflow();

			const runResponse = await runResponsePromise;
			const payload: unknown = await runResponse.json().catch(() => undefined);
			const executionId =
				typeof payload === 'object' &&
				payload !== null &&
				'data' in payload &&
				typeof payload.data === 'object' &&
				payload.data !== null &&
				'executionId' in payload.data &&
				typeof payload.data.executionId === 'string'
					? payload.data.executionId
					: undefined;

			if (executionId && !completedExecutionIds.has(executionId)) {
				await this.page.waitForResponse(
					(response) =>
						response.url().includes(`/rest/executions/${executionId}`) &&
						response.request().method() === 'GET' &&
						response.ok(),
					{ timeout },
				);
			}

			await expect(this.getPreviewRunWorkflowButtonSpinner()).toBeHidden({ timeout });
		} finally {
			this.page.off('response', onResponse);
		}
	}

	async waitForPreviewCanvasNode(nodeName?: string, timeout = 150_000): Promise<void> {
		const node = nodeName
			? this.getPreviewNodeByName(nodeName)
			: this.getPreviewCanvasNodes().first();
		await expect
			.poll(
				async () => {
					for (const button of [
						this.getConfirmAlwaysAllowButton(),
						this.getDomainAccessAlwaysAllow(),
						this.getConfirmApproveButton(),
						this.getDomainAccessApprove(),
						this.getGatewayDecisionApprove(),
						this.getCredentialContinue(),
					]) {
						if (
							(await button.isVisible().catch(() => false)) &&
							(await button.isEnabled().catch(() => false))
						) {
							await button.dispatchEvent('click');
							return false;
						}
					}

					if (await node.isVisible().catch(() => false)) return true;

					const showPreviewButton = this.getShowPreviewButton();
					if (
						(await showPreviewButton.isVisible().catch(() => false)) &&
						(await showPreviewButton.isEnabled().catch(() => false))
					) {
						await showPreviewButton.dispatchEvent('click');
					}

					return await node.isVisible().catch(() => false);
				},
				{ intervals: [500, 1_000, 2_000, 5_000], timeout },
			)
			.toBe(true);
		await expect(node).toBeVisible({ timeout: 10_000 });
	}

	getPreviewNodeByName(nodeName: string): Locator {
		return this.getPreviewCanvas().locator(
			`[data-test-id="canvas-node"][data-node-name="${nodeName}"]`,
		);
	}

	async openLastPreviewNode(): Promise<void> {
		const node = this.getPreviewCanvasNodes().last();
		await node.waitFor({ state: 'visible', timeout: 10_000 });
		await node.dblclick();
	}

	async openPreviewNodeByName(nodeName: string): Promise<void> {
		const node = this.getPreviewNodeByName(nodeName);
		await node.waitFor({ state: 'visible', timeout: 10_000 });
		await node.dblclick();
	}

	getPreviewExecuteNodeButton(nodeName: string): Locator {
		return this.getPreviewNodeByName(nodeName).getByRole('button', { name: 'Execute step' });
	}

	/**
	 * The "Execute step" toolbar button only renders once the AI build has
	 * finished, and mid-stream canvas re-renders can dismiss an open toolbar,
	 * so reveal it with a re-hovering poll.
	 */
	async executePreviewNodeByName(nodeName: string): Promise<void> {
		const executeNodeButton = this.getPreviewExecuteNodeButton(nodeName);
		await hoverToReveal(this.getPreviewNodeByName(nodeName), executeNodeButton);
		await executeNodeButton.dispatchEvent('click');
	}

	getPreviewNodeSuccessIndicator(nodeName: string): Locator {
		return this.getPreviewNodeByName(nodeName).locator(
			'[data-test-id="canvas-node-status-success"]',
		);
	}

	/**
	 * NDV is rendered through a `<Teleport :to="#app-modals">`, and `#app-modals`
	 * is mounted in `App.vue` as a sibling of the router view — i.e. OUTSIDE both
	 * `workflow-canvas-host` and `instance-ai-container`. So unlike the canvas
	 * content above, this must be page-scoped, not scoped to the preview canvas.
	 * The rendered NDV uses a native dialog, so narrow the page-scoped lookup
	 * through that dialog to avoid stale page-level matches.
	 */
	getPreviewNdvOutputPanel(): Locator {
		return this.page.getByRole('dialog').getByTestId('output-panel');
	}

	// ── Artifacts ─────────────────────────────────────────────────────

	getArtifactPanelLinkByName(name: string | RegExp): Locator {
		return this.container.getByTestId('instance-ai-artifacts-sidebar').getByRole('link', { name });
	}

	// ── Convenience Actions ───────────────────────────────────────────

	async sendMessage(text: string): Promise<void> {
		await expect(this.getChatInput()).toBeVisible({ timeout: 30_000 });
		await this.getChatInput().fill(text);
		await expect(this.getSendButton()).toBeEnabled({ timeout: 30_000 });
		await this.getSendButton().click();
	}

	async waitForAssistantResponse(timeout = 60_000): Promise<void> {
		await this.getAssistantMessages().first().waitFor({ state: 'visible', timeout });
	}

	/**
	 * Wait for the agent to finish responding. The send button reappears (replacing
	 * the stop button) only after `isStreaming` becomes `false`, so its visibility
	 * is the most reliable completion signal.
	 */
	async waitForResponseComplete(timeout = 120_000): Promise<void> {
		await this.getAssistantMessages().first().waitFor({ state: 'visible', timeout });
		await this.getSendButton().waitFor({ state: 'visible', timeout });
	}

	async waitForRunComplete(timeoutMs = 180_000): Promise<void> {
		await this.getStopButton().waitFor({ state: 'hidden', timeout: timeoutMs });
	}
}

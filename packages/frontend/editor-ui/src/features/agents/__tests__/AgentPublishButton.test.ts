/* eslint-disable import-x/no-extraneous-dependencies, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment -- test-only patterns: @vue/test-utils is a transitive devDep, async stubs, and any-based mock reads */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { ref } from 'vue';
import type { AgentConfigValidationIssue } from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { AgentVersionMetadataModalData } from '../components/AgentVersionMetadataModal.vue';
import type { AgentResource } from '../types';

const trackMock = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

vi.mock('../composables/useAgentApi', () => ({
	publishAgent: vi.fn(),
	getAgent: vi.fn(),
	getAgentVersion: vi.fn().mockResolvedValue({ name: null, description: null }),
	unpublishAgent: vi.fn(),
	revertAgentToPublished: vi.fn(),
}));

vi.mock('../composables/useAgentVersionMetadataModal', () => ({
	useAgentVersionMetadataModal: () => ({
		openVersionMetadata: async (options: AgentVersionMetadataModalData) =>
			await options.onSubmit({ name: null, description: null }),
	}),
}));

const agentPermissionsMock = {
	canCreate: ref(true),
	canUpdate: ref(true),
	canDelete: ref(true),
	canPublish: ref(true),
	canUnpublish: ref(true),
};

vi.mock('../composables/useAgentPermissions', () => ({
	useAgentPermissions: () => agentPermissionsMock,
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {}, pushRef: 'editor-session' }),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

vi.mock('@n8n/composables/useToast', () => {
	const showMessage = vi.fn();
	const showError = vi.fn();
	return { useToast: () => ({ showMessage, showError }) };
});

vi.mock('../composables/useAgentsN8nChatFlag', () => ({
	useAgentsN8nChatFlag: () => ({ value: false }),
}));

const openModalWithDataMock = vi.fn();
const closeModalMock = vi.fn();

vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({
		openModalWithData: openModalWithDataMock,
		closeModal: closeModalMock,
	}),
}));

const STUBS = {
	N8nButton: {
		template:
			'<button :disabled="disabled || loading || undefined" @click="$emit(\'click\')"><slot /></button>',
		props: ['disabled', 'loading', 'variant'],
		emits: ['click'],
	},
	N8nIconButton: {
		template: '<button @click="$emit(\'click\')" />',
		props: ['icon', 'variant', 'ariaLabel'],
		emits: ['click'],
	},
	// N8nActionDropdown has no defineOptions name, Vue infers it as 'ActionDropdown' from filename
	ActionDropdown: {
		name: 'ActionDropdown',
		template:
			'<div><button v-for="item in items" :key="item.id" :data-action="item.id" :disabled="item.disabled || undefined" @click="$emit(\'select\', item.id)">{{ item.label }}</button></div>',
		props: ['items', 'placement', 'activatorIcon'],
		emits: ['select'],
	},
	N8nTooltip: {
		name: 'N8nTooltip',
		template:
			'<span data-testid="stub-tooltip" :data-disabled="disabled" :data-content="content"><slot /></span>',
		props: ['disabled', 'content'],
	},
};

const activeVersion = { versionId: 'v1', integrations: [] };

function createAgent(overrides: Partial<AgentResource> = {}): AgentResource {
	return {
		resourceType: 'agent',
		id: 'agent-1',
		name: 'My Agent',
		projectId: 'project-1',
		project: null,
		availableInMCP: false,
		collectTraces: false,
		isArchived: false,
		createdAt: '2026-01-01T00:00:00Z',
		updatedAt: '2026-01-01T00:00:00Z',
		versionId: 'v1',
		activeVersionId: null,
		config: null,
		configHash: null,
		tools: {},
		skills: {},
		skillHashes: {},
		outdatedSkillIds: [],
		skillVersions: {},
		isRunnable: false,
		hasPublishHistory: false,
		hasVersionHistory: false,
		activeVersion: null,
		...overrides,
	};
}

interface RenderProps {
	agent?: AgentResource | null;
	projectId?: string;
	agentId?: string;
	isSaving?: boolean;
	isUnsaved?: boolean;
	showPublishTimeline?: boolean;
	beforeRevertToPublished?: () => Promise<void> | void;
	configValidationStatus?: 'valid' | 'invalid' | null;
	configValidationIssues?: AgentConfigValidationIssue[];
	beforePublish?: () => Promise<boolean>;
	isOverStorageLimit?: boolean;
}

const blockingIssue: AgentConfigValidationIssue = {
	code: 'missing_required',
	path: 'model',
	capability: { kind: 'agent' },
};

const restrictedIssue: AgentConfigValidationIssue = {
	code: 'restricted_node_type',
	path: 'tools.0.node.nodeType',
	capability: { kind: 'tool', toolType: 'node', id: 'Post message', index: 0 },
	restriction: { nodeType: 'n8n-nodes-base.slackTool', scope: 'instance' },
};

const notPublishedIssue: AgentConfigValidationIssue = {
	code: 'incompatible_reference',
	reason: 'not_published',
	path: 'tools.0.workflowId',
	capability: { kind: 'tool', toolType: 'workflow', id: 'Lookup', index: 0 },
};

function getModalCallbacks() {
	const data = openModalWithDataMock.mock.lastCall?.[0]?.data as {
		onConfirm: () => Promise<void> | void;
		onCancel: () => Promise<void> | void;
	};

	return data;
}

// First mount eats the SFC transform cost for AgentPublishButton + deps,
// which has crept above the default 5 s budget on slower CI workers. Give
// the suite headroom; subsequent tests hit the cached module and finish fast.
vi.setConfig({ testTimeout: 30_000 });

describe('AgentPublishButton', () => {
	async function renderComponent(props: RenderProps = {}, attachTo?: Element) {
		const { default: AgentPublishButton } = await import('../components/AgentPublishButton.vue');
		const wrapper = mount(AgentPublishButton, {
			props: {
				agent: createAgent(),
				projectId: 'project-1',
				agentId: 'agent-1',
				...props,
			},
			global: { stubs: STUBS },
			...(attachTo ? { attachTo } : {}),
		});
		const { getAgent } = await import('../composables/useAgentApi');
		vi.mocked(getAgent).mockImplementation(async () => wrapper.props('agent')!);
		return wrapper;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		trackMock.mockReset();
	});

	it('opens the timeline from the publish menu while editing is unavailable', async () => {
		const wrapper = await renderComponent({ showPublishTimeline: true, isSaving: true });
		const action = wrapper.get('[data-action="publish-timeline"]');
		expect(action.text()).toBe('workflowHistory.action.viewTimeline');
		expect(action.attributes('disabled')).toBeUndefined();
		await action.trigger('click');
		expect(wrapper.emitted('open-publish-timeline')).toEqual([[]]);
		wrapper.unmount();
	});

	it('keeps timeline access available for read-only viewers before the first publication', async () => {
		agentPermissionsMock.canPublish.value = false;
		agentPermissionsMock.canUpdate.value = false;
		try {
			const wrapper = await renderComponent({ showPublishTimeline: true });
			await wrapper.get('[data-action="publish-timeline"]').trigger('click');
			expect(wrapper.emitted('open-publish-timeline')).toEqual([[]]);
			wrapper.unmount();
		} finally {
			agentPermissionsMock.canPublish.value = true;
			agentPermissionsMock.canUpdate.value = true;
		}
	});

	it.each([null, createAgent()])(
		'disables timeline access before the agent is saved (%j)',
		async (agent) => {
			const wrapper = await renderComponent({
				showPublishTimeline: true,
				agent,
				isUnsaved: agent !== null,
			});
			const action = wrapper.get('[data-action="publish-timeline"]');
			expect(action.attributes('disabled')).toBeDefined();
			await action.trigger('click');
			expect(wrapper.emitted('open-publish-timeline')).toBeUndefined();
			wrapper.unmount();
		},
	);

	it('omits the timeline when its caller does not show history', async () => {
		const wrapper = await renderComponent();
		expect(wrapper.find('[data-action="publish-timeline"]').exists()).toBe(false);
		wrapper.unmount();
	});

	it('publishes with Shift+P when Publish is enabled', async () => {
		const { publishAgent } = await import('../composables/useAgentApi');
		const updatedAgent = createAgent({ activeVersionId: 'v1', activeVersion });
		vi.mocked(publishAgent).mockResolvedValue(updatedAgent);
		const wrapper = await renderComponent(
			{
				agent: createAgent({ activeVersionId: null }),
				configValidationStatus: 'valid',
			},
			document.body,
		);

		document.dispatchEvent(
			new KeyboardEvent('keydown', {
				key: 'P',
				code: 'KeyP',
				shiftKey: true,
				bubbles: true,
				cancelable: true,
			}),
		);
		await flushPromises();

		expect(publishAgent).toHaveBeenCalledWith(
			{},
			'project-1',
			'agent-1',
			undefined,
			{
				name: null,
				description: null,
			},
			{ versionId: 'v1', skillVersions: {} },
		);
		expect(wrapper.emitted('published')?.[0]).toEqual([updatedAgent]);
		wrapper.unmount();
	});

	it('selects the version after pending edits finish saving', async () => {
		const { publishAgent } = await import('../composables/useAgentApi');
		let finishSaving!: (saved: boolean) => void;
		const beforePublish = vi.fn(
			() =>
				new Promise<boolean>((resolve) => {
					finishSaving = resolve;
				}),
		);
		const wrapper = await renderComponent({ beforePublish });
		await wrapper.find('[data-testid="publish-agent-button"]').trigger('click');
		expect(publishAgent).not.toHaveBeenCalled();
		await wrapper.setProps({ agent: createAgent({ versionId: 'saved-after-flush' }) });
		finishSaving(true);
		await flushPromises();
		expect(publishAgent).toHaveBeenCalledWith(
			{},
			'project-1',
			'agent-1',
			undefined,
			expect.anything(),
			{ versionId: 'saved-after-flush', skillVersions: {} },
		);
	});

	it('stops publishing if the editor switches agents during the save', async () => {
		const { publishAgent } = await import('../composables/useAgentApi');
		let finishSaving!: (saved: boolean) => void;
		const beforePublish = () =>
			new Promise<boolean>((resolve) => {
				finishSaving = resolve;
			});
		const wrapper = await renderComponent({ beforePublish });
		await wrapper.find('[data-testid="publish-agent-button"]').trigger('click');
		await wrapper.setProps({ agentId: 'different-agent' });
		finishSaving(true);
		await flushPromises();
		expect(publishAgent).not.toHaveBeenCalled();
	});

	it('does not publish with Shift+P when Publish is disabled', async () => {
		const { publishAgent } = await import('../composables/useAgentApi');
		const wrapper = await renderComponent(
			{
				agent: createAgent({ versionId: 'v1', activeVersionId: 'v1', activeVersion }),
				configValidationStatus: 'valid',
			},
			document.body,
		);

		document.dispatchEvent(
			new KeyboardEvent('keydown', {
				key: 'P',
				code: 'KeyP',
				shiftKey: true,
				bubbles: true,
				cancelable: true,
			}),
		);
		await flushPromises();

		expect(publishAgent).not.toHaveBeenCalled();
		wrapper.unmount();
	});

	// Button states
	it('shows "Publish" and is enabled when agent is not published', async () => {
		const agent = createAgent({ activeVersionId: null });
		const wrapper = await renderComponent({ agent });
		const button = wrapper.find('[data-testid="publish-agent-button"]');
		expect(button.text()).toContain('agents.publish.button.publish');
		expect(button.attributes('disabled')).toBeUndefined();
	});

	it('shows "Published" and is disabled when latest version is published', async () => {
		const agent = createAgent({ versionId: 'v1', activeVersionId: 'v1', activeVersion });
		const wrapper = await renderComponent({ agent });
		const button = wrapper.find('[data-testid="publish-agent-button"]');
		expect(button.text()).toContain('agents.publish.button.published');
		expect(button.attributes('disabled')).toBeDefined();
	});

	it('shows "Publish" and is enabled when there are unpublished changes', async () => {
		const agent = createAgent({ versionId: 'v2', activeVersionId: 'v1', activeVersion });
		const wrapper = await renderComponent({ agent });
		const button = wrapper.find('[data-testid="publish-agent-button"]');
		expect(button.text()).toContain('agents.publish.button.publish');
		expect(button.attributes('disabled')).toBeUndefined();
	});

	it.each([
		{ draft: 2, published: 1, latest: 2, pinned: false, changed: true },
		{ draft: 1, published: 1, latest: 2, pinned: true, changed: false },
	])(
		'uses the resolved skill version when the agent id is unchanged: $changed',
		async ({ changed, ...versions }) => {
			const wrapper = await renderComponent({
				agent: createAgent({
					versionId: 'v1',
					activeVersionId: 'v1',
					activeVersion,
					skillVersions: { tone: versions },
				}),
			});
			const button = wrapper.find('[data-testid="publish-agent-button"]');
			expect(button.attributes('disabled') === undefined).toBe(changed);
			expect(
				wrapper.find('[data-action="revert-to-published"]').attributes('disabled') === undefined,
			).toBe(changed);
		},
	);

	// Publish button click
	it('calls publishAgent and emits published when Publish is clicked', async () => {
		const { publishAgent } = await import('../composables/useAgentApi');
		const updatedAgent = createAgent({ activeVersionId: 'v1', activeVersion });
		vi.mocked(publishAgent).mockResolvedValue(updatedAgent);

		const agent = createAgent({ activeVersionId: null });
		const wrapper = await renderComponent({ agent });
		await wrapper.find('[data-testid="publish-agent-button"]').trigger('click');
		await flushPromises();

		expect(publishAgent).toHaveBeenCalledWith(
			{},
			'project-1',
			'agent-1',
			undefined,
			{
				name: null,
				description: null,
			},
			{ versionId: 'v1', skillVersions: {} },
		);
		expect(wrapper.emitted('published')?.[0]).toEqual([updatedAgent]);
	});

	it('calls publishAgent and emits published when republishing with pending changes', async () => {
		const { publishAgent } = await import('../composables/useAgentApi');
		const updatedAgent = createAgent({
			versionId: 'v2',
			activeVersionId: 'v2',
			activeVersion: { ...activeVersion, versionId: 'v2' },
		});
		vi.mocked(publishAgent).mockResolvedValue(updatedAgent);

		const agent = createAgent({ versionId: 'v2', activeVersionId: 'v1', activeVersion });
		const wrapper = await renderComponent({ agent });
		await wrapper.find('[data-testid="publish-agent-button"]').trigger('click');
		await flushPromises();

		expect(publishAgent).toHaveBeenCalledWith(
			{},
			'project-1',
			'agent-1',
			undefined,
			{
				name: null,
				description: null,
			},
			{ versionId: 'v2', skillVersions: {} },
		);
		expect(wrapper.emitted('published')?.[0]).toEqual([updatedAgent]);
	});

	it('does nothing when the disabled Published button is clicked', async () => {
		const { publishAgent } = await import('../composables/useAgentApi');

		const agent = createAgent({ versionId: 'v1', activeVersionId: 'v1', activeVersion });
		const wrapper = await renderComponent({ agent });
		await wrapper.find('[data-testid="publish-agent-button"]').trigger('click');
		await flushPromises();

		expect(publishAgent).not.toHaveBeenCalled();
	});

	// Dropdown — publish action
	it('calls publishAgent via dropdown Publish action', async () => {
		const { publishAgent } = await import('../composables/useAgentApi');
		const updatedAgent = createAgent({ activeVersionId: 'v1', activeVersion });
		vi.mocked(publishAgent).mockResolvedValue(updatedAgent);

		const agent = createAgent({ activeVersionId: null });
		const wrapper = await renderComponent({ agent });
		await wrapper.find('[data-action="publish"]').trigger('click');
		await flushPromises();

		expect(publishAgent).toHaveBeenCalledWith(
			{},
			'project-1',
			'agent-1',
			undefined,
			{
				name: null,
				description: null,
			},
			{ versionId: 'v1', skillVersions: {} },
		);
		expect(wrapper.emitted('published')?.[0]).toEqual([updatedAgent]);
	});

	it.each([false, true])(
		'records a successful revert when telemetry failure is %s',
		async (telemetryFails) => {
			const { revertAgentToPublished } = await import('../composables/useAgentApi');
			const beforeRevertToPublished = vi.fn();
			const updatedAgent = createAgent({
				versionId: 'v1',
				activeVersionId: 'v1',
				activeVersion,
			});
			vi.mocked(revertAgentToPublished).mockResolvedValue(updatedAgent);
			if (telemetryFails) {
				trackMock.mockImplementationOnce(() => {
					throw new Error('telemetry unavailable');
				});
			}

			const agent = createAgent({ versionId: 'v2', activeVersionId: 'v1', activeVersion });
			const wrapper = await renderComponent({ agent, beforeRevertToPublished });
			await wrapper.find('[data-action="revert-to-published"]').trigger('click');
			expect(trackMock).not.toHaveBeenCalled();
			await getModalCallbacks().onConfirm();
			await flushPromises();

			expect(beforeRevertToPublished).toHaveBeenCalled();
			expect(revertAgentToPublished).toHaveBeenCalledWith({}, 'project-1', 'agent-1');
			expect(wrapper.emitted('reverted')).toEqual([[updatedAgent]]);
			expect(trackMock).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_REVERTED_CHANGES_ON_AGENT,
				{ agent_id: 'agent-1', push_ref: 'editor-session' },
			);
		},
	);

	it('does not show the revert action when the agent is not published', async () => {
		const wrapper = await renderComponent({ agent: createAgent({ activeVersionId: null }) });

		expect(wrapper.find('[data-action="revert-to-published"]').exists()).toBe(false);
	});

	it('disables the revert action when the draft is in sync with the published version', async () => {
		const { revertAgentToPublished } = await import('../composables/useAgentApi');
		const agent = createAgent({ versionId: 'v1', activeVersionId: 'v1', activeVersion });
		const wrapper = await renderComponent({ agent });

		expect(
			wrapper.find('[data-action="revert-to-published"]').attributes('disabled'),
		).toBeDefined();

		await wrapper.find('[data-action="revert-to-published"]').trigger('click');
		await flushPromises();

		expect(revertAgentToPublished).not.toHaveBeenCalled();
		expect(trackMock).not.toHaveBeenCalled();
	});

	it('does not revert when the confirmation modal is cancelled', async () => {
		const { revertAgentToPublished } = await import('../composables/useAgentApi');

		const agent = createAgent({ versionId: 'v2', activeVersionId: 'v1', activeVersion });
		const wrapper = await renderComponent({ agent });
		await wrapper.find('[data-action="revert-to-published"]').trigger('click');
		await getModalCallbacks().onCancel();
		await flushPromises();

		expect(revertAgentToPublished).not.toHaveBeenCalled();
		expect(wrapper.emitted('reverted')).toBeUndefined();
		expect(trackMock).not.toHaveBeenCalled();
	});

	it('does not record a revert when the request fails', async () => {
		const { revertAgentToPublished } = await import('../composables/useAgentApi');
		vi.mocked(revertAgentToPublished).mockRejectedValueOnce(new Error('revert failed'));
		const agent = createAgent({ versionId: 'v2', activeVersionId: 'v1', activeVersion });
		const wrapper = await renderComponent({ agent });

		await wrapper.find('[data-action="revert-to-published"]').trigger('click');
		await getModalCallbacks().onConfirm();
		await flushPromises();

		expect(wrapper.emitted('reverted')).toBeUndefined();
		expect(trackMock).not.toHaveBeenCalled();
	});

	// Dropdown — unpublish action
	it('calls unpublishAgent and emits unpublished on confirmed unpublish', async () => {
		const { unpublishAgent } = await import('../composables/useAgentApi');
		const unpublishedAgent = createAgent({ activeVersionId: null });
		vi.mocked(unpublishAgent).mockResolvedValue(unpublishedAgent);

		const agent = createAgent({ versionId: 'v1', activeVersionId: 'v1', activeVersion });
		const wrapper = await renderComponent({ agent });
		await wrapper.find('[data-action="unpublish"]').trigger('click');
		await getModalCallbacks().onConfirm();
		await flushPromises();

		expect(openModalWithDataMock).toHaveBeenCalled();
		expect(unpublishAgent).toHaveBeenCalledWith({}, 'project-1', 'agent-1');
		expect(wrapper.emitted('unpublished')?.[0]).toEqual([unpublishedAgent]);
	});

	it('does not unpublish when confirm modal is cancelled', async () => {
		const { unpublishAgent } = await import('../composables/useAgentApi');

		const agent = createAgent({ versionId: 'v1', activeVersionId: 'v1', activeVersion });
		const wrapper = await renderComponent({ agent });
		await wrapper.find('[data-action="unpublish"]').trigger('click');
		await getModalCallbacks().onCancel();
		await flushPromises();

		expect(unpublishAgent).not.toHaveBeenCalled();
		expect(wrapper.emitted('unpublished')).toBeUndefined();
	});

	// Indicator dot styling — guards against regressions like
	// using subtle text-color tokens that render an invisible dot.
	describe('indicator dot', () => {
		it('does not render the indicator when the agent is not published', async () => {
			const wrapper = await renderComponent({
				agent: createAgent({ activeVersionId: null }),
			});
			const button = wrapper.find('[data-testid="publish-agent-button"]');
			expect(button.find('span[class*="indicatorDot"]').exists()).toBe(false);
		});

		it('renders the published indicator when latest version is published', async () => {
			const wrapper = await renderComponent({
				agent: createAgent({ versionId: 'v1', activeVersionId: 'v1', activeVersion }),
			});
			const dot = wrapper.find('[data-testid="publish-agent-button"] span[class*="indicatorDot"]');
			expect(dot.exists()).toBe(true);
			expect(dot.classes().some((c) => c.includes('indicatorPublished'))).toBe(true);
			expect(dot.classes().some((c) => c.includes('indicatorChanges'))).toBe(false);
		});

		it('renders the changes indicator when there are unpublished changes', async () => {
			const wrapper = await renderComponent({
				agent: createAgent({ versionId: 'v2', activeVersionId: 'v1', activeVersion }),
			});
			const dot = wrapper.find('[data-testid="publish-agent-button"] span[class*="indicatorDot"]');
			expect(dot.exists()).toBe(true);
			expect(dot.classes().some((c) => c.includes('indicatorChanges'))).toBe(true);
			expect(dot.classes().some((c) => c.includes('indicatorPublished'))).toBe(false);
		});
	});

	describe('knowledge storage limit', () => {
		it('disables Publish with the storage tooltip when the agent is over its limit', async () => {
			const wrapper = await renderComponent({
				agent: createAgent({ activeVersionId: null }),
				isOverStorageLimit: true,
			});

			expect(
				wrapper.find('[data-testid="publish-agent-button"]').attributes('disabled'),
			).toBeDefined();
			expect(wrapper.get('[data-action="publish"]').attributes('disabled')).toBeDefined();
			const tooltip = wrapper.find('[data-testid="stub-tooltip"]');
			expect(tooltip.attributes('data-disabled')).toBe('false');
			expect(tooltip.attributes('data-content')).toBe(
				'agents.publish.button.overStorageLimitTooltip',
			);
		});

		it('describes the disabled Publish button with the storage reason', async () => {
			const wrapper = await renderComponent({
				agent: createAgent({ activeVersionId: null }),
				isOverStorageLimit: true,
			});

			const describedBy = wrapper
				.find('[data-testid="publish-agent-button"]')
				.attributes('aria-describedby');
			expect(describedBy).toBeTruthy();
			expect(wrapper.get(`[id="${describedBy}"]`).text()).toBe(
				'agents.publish.button.overStorageLimitTooltip',
			);
		});

		it('keeps Publish enabled, with no tooltip, when the agent is not over its limit', async () => {
			const wrapper = await renderComponent({
				agent: createAgent({ activeVersionId: null }),
				isOverStorageLimit: false,
			});

			expect(
				wrapper.find('[data-testid="publish-agent-button"]').attributes('disabled'),
			).toBeUndefined();
			expect(wrapper.find('[data-testid="stub-tooltip"]').attributes('data-disabled')).toBe('true');
			expect(
				wrapper.find('[data-testid="publish-agent-button"]').attributes('aria-describedby'),
			).toBeUndefined();
		});

		it('shows the refusal of the server with the storage message', async () => {
			const { publishAgent } = await import('../composables/useAgentApi');
			const { useToast } = await import('@n8n/composables/useToast');
			vi.mocked(publishAgent).mockRejectedValue(
				Object.assign(new Error('over'), {
					meta: { limit: 'storage', scope: 'agentOverLimit', limitBytes: 100, usedBytes: 200 },
				}),
			);
			const wrapper = await renderComponent({
				agent: createAgent({ activeVersionId: null }),
				configValidationStatus: 'valid',
			});

			await wrapper.find('[data-testid="publish-agent-button"]').trigger('click');
			await flushPromises();

			expect(useToast().showError).toHaveBeenCalledWith(
				new Error('agents.builder.storage.refusal.agentOverLimit.message'),
				'agents.builder.storage.refusal.agentOverLimit.title',
			);
		});
	});

	// Configuration validation gating
	describe('configuration validation gating', () => {
		it('gates the Publish button on validation status', async () => {
			const unpublishedAgent = createAgent({ activeVersionId: null });

			const invalidWrapper = await renderComponent({
				agent: unpublishedAgent,
				configValidationStatus: 'invalid',
				configValidationIssues: [blockingIssue],
			});
			const invalidButton = invalidWrapper.find('[data-testid="publish-agent-button"]');
			expect(invalidButton.attributes('disabled')).toBeDefined();
			const invalidTooltip = invalidWrapper.find('[data-testid="stub-tooltip"]');
			expect(invalidTooltip.attributes('data-disabled')).toBe('false');
			expect(invalidTooltip.attributes('data-content')).toBe(
				'agents.publish.button.invalidConfigTooltip',
			);

			// An unknown (null) validation result is treated as not publishable.
			const nullWrapper = await renderComponent({
				agent: unpublishedAgent,
				configValidationStatus: null,
			});
			expect(
				nullWrapper.find('[data-testid="publish-agent-button"]').attributes('disabled'),
			).toBeDefined();

			const validWrapper = await renderComponent({
				agent: unpublishedAgent,
				configValidationStatus: 'valid',
			});
			expect(
				validWrapper.find('[data-testid="publish-agent-button"]').attributes('disabled'),
			).toBeUndefined();

			// Published with no pending changes — disabled regardless of validation,
			// and the invalid-config tooltip must not show for this other reason.
			const publishedAgent = createAgent({ versionId: 'v1', activeVersionId: 'v1', activeVersion });
			const publishedWrapper = await renderComponent({
				agent: publishedAgent,
				configValidationStatus: 'invalid',
				configValidationIssues: [blockingIssue],
			});
			expect(
				publishedWrapper.find('[data-testid="publish-agent-button"]').attributes('disabled'),
			).toBeDefined();
			expect(
				publishedWrapper.find('[data-testid="stub-tooltip"]').attributes('data-disabled'),
			).toBe('true');
		});

		it('blocks publishing while a policy restricts a tool node type', async () => {
			const wrapper = await renderComponent({
				agent: createAgent({ activeVersionId: null }),
				configValidationStatus: 'invalid',
				configValidationIssues: [restrictedIssue],
			});

			expect(
				wrapper.find('[data-testid="publish-agent-button"]').attributes('disabled'),
			).toBeDefined();
			expect(wrapper.emitted('publish-ready')?.at(-1)).toEqual([false]);
		});

		it('blocks publishing while a policy restricts an MCP server node type', async () => {
			const wrapper = await renderComponent({
				agent: createAgent({ activeVersionId: null }),
				configValidationStatus: 'invalid',
				configValidationIssues: [
					{
						code: 'restricted_node_type',
						path: 'mcpServers.0',
						capability: { kind: 'mcpServer', id: 'Docs', index: 0 },
						restriction: { nodeType: '@n8n/n8n-nodes-langchain.mcpClientTool', scope: 'project' },
					},
				],
			});

			expect(
				wrapper.find('[data-testid="publish-agent-button"]').attributes('disabled'),
			).toBeDefined();
		});

		it('allows publishing again once the restricted tool is removed', async () => {
			const wrapper = await renderComponent({
				agent: createAgent({ activeVersionId: null }),
				configValidationStatus: 'valid',
				configValidationIssues: [],
			});

			expect(
				wrapper.find('[data-testid="publish-agent-button"]').attributes('disabled'),
			).toBeUndefined();
			expect(wrapper.emitted('publish-ready')?.at(-1)).toEqual([true]);
		});

		it('reports readiness when tool credentials and validation change', async () => {
			const wrapper = await renderComponent({
				configValidationStatus: 'invalid',
				configValidationIssues: [
					{
						code: 'missing_credential',
						path: 'tools.0.credential',
						capability: { kind: 'tool', toolType: 'node', id: 'Lookup', index: 0 },
					},
				],
			});

			expect(wrapper.emitted('publish-ready')).toEqual([[false]]);

			await wrapper.setProps({ configValidationStatus: 'valid', configValidationIssues: [] });
			expect(wrapper.emitted('publish-ready')?.at(-1)).toEqual([true]);

			await wrapper.setProps({ configValidationStatus: null });
			expect(wrapper.emitted('publish-ready')?.at(-1)).toEqual([false]);

			await wrapper.setProps({
				configValidationStatus: 'invalid',
				configValidationIssues: [notPublishedIssue],
			});
			expect(wrapper.emitted('publish-ready')?.at(-1)).toEqual([true]);
		});

		it('reports readiness when saving, permissions, and the published version change', async () => {
			const wrapper = await renderComponent({ isSaving: true });
			expect(wrapper.emitted('publish-ready')).toEqual([[false]]);

			await wrapper.setProps({ isSaving: false });
			expect(wrapper.emitted('publish-ready')?.at(-1)).toEqual([true]);

			agentPermissionsMock.canPublish.value = false;
			await flushPromises();
			expect(wrapper.emitted('publish-ready')?.at(-1)).toEqual([false]);

			agentPermissionsMock.canPublish.value = true;
			await flushPromises();
			expect(wrapper.emitted('publish-ready')?.at(-1)).toEqual([true]);

			await wrapper.setProps({ agent: createAgent({ activeVersionId: 'v1', activeVersion }) });
			expect(wrapper.emitted('publish-ready')?.at(-1)).toEqual([false]);

			await wrapper.setProps({
				agent: createAgent({ versionId: 'v2', activeVersionId: 'v1', activeVersion }),
			});
			expect(wrapper.emitted('publish-ready')?.at(-1)).toEqual([true]);
		});

		it('aborts the publish request when beforePublish resolves false', async () => {
			const { publishAgent } = await import('../composables/useAgentApi');
			const beforePublish = vi.fn().mockResolvedValue(false);
			const agent = createAgent({ activeVersionId: null });
			const wrapper = await renderComponent({
				agent,
				configValidationStatus: 'valid',
				beforePublish,
			});

			await wrapper.find('[data-testid="publish-agent-button"]').trigger('click');
			await flushPromises();

			expect(beforePublish).toHaveBeenCalled();
			expect(publishAgent).not.toHaveBeenCalled();
		});

		it('publishes when beforePublish resolves true', async () => {
			const { publishAgent } = await import('../composables/useAgentApi');
			const updatedAgent = createAgent({ activeVersionId: 'v1', activeVersion });
			vi.mocked(publishAgent).mockResolvedValue(updatedAgent);
			const beforePublish = vi.fn().mockResolvedValue(true);
			const agent = createAgent({ activeVersionId: null });
			const wrapper = await renderComponent({
				agent,
				configValidationStatus: 'valid',
				beforePublish,
			});

			await wrapper.find('[data-testid="publish-agent-button"]').trigger('click');
			await flushPromises();

			expect(beforePublish).toHaveBeenCalled();
			expect(publishAgent).toHaveBeenCalledWith(
				{},
				'project-1',
				'agent-1',
				undefined,
				{
					name: null,
					description: null,
				},
				{ versionId: 'v1', skillVersions: {} },
			);
			expect(wrapper.emitted('published')?.[0]).toEqual([updatedAgent]);
		});

		it('enables Publish when the only issues are unpublished workflow tools', async () => {
			const { publishAgent } = await import('../composables/useAgentApi');
			const updatedAgent = createAgent({ activeVersionId: 'v1', activeVersion });
			vi.mocked(publishAgent).mockResolvedValue(updatedAgent);
			const wrapper = await renderComponent({
				agent: createAgent({ activeVersionId: null }),
				configValidationStatus: 'invalid',
				configValidationIssues: [notPublishedIssue],
			});
			const button = wrapper.find('[data-testid="publish-agent-button"]');

			expect(button.attributes('disabled')).toBeUndefined();
			expect(wrapper.find('[data-testid="stub-tooltip"]').attributes('data-disabled')).toBe('true');
			await button.trigger('click');
			await flushPromises();

			expect(publishAgent).toHaveBeenCalledWith(
				{},
				'project-1',
				'agent-1',
				undefined,
				{
					name: null,
					description: null,
				},
				{ versionId: 'v1', skillVersions: {} },
			);
			expect(wrapper.emitted('published')?.[0]).toEqual([updatedAgent]);
		});
	});

	// Permission gating
	describe('permission gating', () => {
		beforeEach(() => {
			agentPermissionsMock.canUpdate.value = true;
			agentPermissionsMock.canPublish.value = true;
			agentPermissionsMock.canUnpublish.value = true;
		});

		it('disables Publish main button and dropdown item when canPublish is false', async () => {
			agentPermissionsMock.canPublish.value = false;
			const wrapper = await renderComponent({ agent: createAgent({ activeVersionId: null }) });

			expect(
				wrapper.find('[data-testid="publish-agent-button"]').attributes('disabled'),
			).toBeDefined();
			expect(wrapper.find('[data-action="publish"]').attributes('disabled')).toBeDefined();
		});

		it('disables Unpublish dropdown item when canUnpublish is false', async () => {
			agentPermissionsMock.canUnpublish.value = false;
			const wrapper = await renderComponent({
				agent: createAgent({ versionId: 'v1', activeVersionId: 'v1', activeVersion }),
			});

			expect(wrapper.find('[data-action="unpublish"]').attributes('disabled')).toBeDefined();
		});

		it('disables Revert dropdown item when canUpdate is false', async () => {
			agentPermissionsMock.canUpdate.value = false;
			const wrapper = await renderComponent({
				agent: createAgent({ versionId: 'v2', activeVersionId: 'v1', activeVersion }),
			});

			expect(
				wrapper.find('[data-action="revert-to-published"]').attributes('disabled'),
			).toBeDefined();
		});

		it('does not call publishAgent when Publish is clicked without canPublish', async () => {
			const { publishAgent } = await import('../composables/useAgentApi');
			agentPermissionsMock.canPublish.value = false;
			const wrapper = await renderComponent({ agent: createAgent({ activeVersionId: null }) });

			await wrapper.find('[data-testid="publish-agent-button"]').trigger('click');
			await flushPromises();

			expect(publishAgent).not.toHaveBeenCalled();
		});

		it('keeps publish independent from unpublish — granting only canPublish enables Publish but disables Unpublish', async () => {
			agentPermissionsMock.canUnpublish.value = false;
			const wrapper = await renderComponent({
				agent: createAgent({ versionId: 'v2', activeVersionId: 'v1', activeVersion }),
			});

			expect(wrapper.find('[data-action="publish"]').attributes('disabled')).toBeUndefined();
			expect(wrapper.find('[data-action="unpublish"]').attributes('disabled')).toBeDefined();
		});
	});
});

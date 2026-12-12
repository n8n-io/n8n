import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentApproval, ChatIntegrationDescriptor } from '@n8n/api-types';

import { getAgentChannelPlatform } from '../channels/registry';
import AgentChannelModal, { type ChannelView } from '../components/AgentChannelModal.vue';

const mocks = vi.hoisted(() => ({
	keepOpenAfterConnect: false,
	connect: vi.fn(),
	disconnect: vi.fn(),
	fetchStatus: vi.fn(),
	loadChannelState: vi.fn(),
	beforeSave: vi.fn(),
	afterSave: vi.fn(),
	ensureAgentPersisted: vi.fn(),
	saveDescription: vi.fn(),
	clearError: vi.fn(),
	showMessage: vi.fn(),
	showError: vi.fn(),
	trackStartedChannelSetup: vi.fn(),
	trackClosedChannelSetup: vi.fn(),
	trackFailedToConnectChannel: vi.fn(),
	resetRuntime: vi.fn(),
}));

const exampleIntegration = {
	type: 'example',
	label: 'Example',
	icon: 'zap',
	credentialTypes: ['exampleApi'],
	approvableActions: [
		{ name: 'respond', sensitive: false },
		{ name: 'send_dm', sensitive: true },
	],
};
const catalog = ref<ChatIntegrationDescriptor[]>([exampleIntegration]);
const slackIntegration = {
	type: 'slack',
	label: 'Slack',
	icon: 'slack',
	credentialTypes: ['slackApi'],
};
const statuses = ref<
	Record<string, 'configured' | 'starting' | 'connected' | 'error' | 'disconnected'>
>({});
const n8nChatPublishedEnabled = ref(false);
const connectedCredentials = ref<Record<string, string>>({});
const integrationApproval = ref<Record<string, AgentApproval | undefined>>({});
const selectedCredentials = ref<Record<string, string>>({});
const loadingMap = ref<Record<string, boolean>>({});
const runtimeErrors = ref<Record<string, string>>({});
const errorIsConflict = ref<Record<string, boolean>>({});
const platformSaveLabel = ref<string | undefined>();
const platformCanFinish = ref(false);
const platformCredentialRequired = ref<boolean | undefined>();
const credentialModalOpen = ref(false);

const variantC = vi.hoisted(() => ({ value: false }));
vi.mock('../composables/useAgentsN8nChatVariantC', () => ({
	useAgentsN8nChatVariantC: () => ({ isVariantC: variantC }),
	n8nChatRemoveLabelKey: () => (variantC.value ? 'agents.chatChip.remove' : 'generic.disconnect'),
	n8nChatChannelLabelKey: () => 'agents.channels.n8nChat.label',
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

// The schedule form loads stores. These tests only need the objective it returns.
vi.mock('../components/AgentTaskForm.vue', async () => {
	const { defineComponent } = await import('vue');
	return {
		default: defineComponent({
			name: 'AgentTaskForm',
			props: { task: { type: Object, default: null } },
			setup(_props, { expose }) {
				expose({});
				return () => null;
			},
		}),
	};
});
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: mocks.showMessage, showError: mocks.showError }),
}));

vi.mock('../composables/useAgentTelemetry', () => ({
	useAgentTelemetry: () => ({
		trackStartedChannelSetup: mocks.trackStartedChannelSetup,
		trackClosedChannelSetup: mocks.trackClosedChannelSetup,
		trackFailedToConnectChannel: mocks.trackFailedToConnectChannel,
	}),
}));

vi.mock('../channels/registry', async () => {
	const { ref, defineComponent } = await import('vue');
	const platformView = {
		props: ['modelValue', 'mode', 'isPublished', 'runtime', 'ensureAgentPersisted'],
		emits: ['update:modelValue', 'connect', 'persist', 'connected', 'done', 'restart'],
		setup: () => {
			// Platforms that drive their own flow (Slack) report `connected` while
			// still reporting `loading`, so the two are controlled together here.
			const loading = ref(false);
			return {
				currentSettings: { accessMode: 'all' },
				validationError: null,
				beforeSave: mocks.beforeSave,
				afterSave: mocks.afterSave,
				keepOpenAfterConnect: mocks.keepOpenAfterConnect,
				canFinish: platformCanFinish,
				credentialRequired: platformCredentialRequired,
				saveLabel: platformSaveLabel,
				loading,
				startOwnFlow: () => {
					loading.value = true;
				},
			};
		},
		template: `
			<div
				data-testid="platform-view"
				:data-mode="mode"
				:data-published="isPublished"
				:data-setup-kind="runtime.setupKind?.value"
			>
				<button data-testid="select-credential" @click="$emit('update:modelValue', 'credential-new')" />
				<button data-testid="clear-credential" @click="$emit('update:modelValue', '')" />
				<button data-testid="connect-channel" @click="$emit('connect')" />
				<button data-testid="platform-done" @click="$emit('done')" />
				<button data-testid="persist-channel" @click="$emit('persist')" />
				<button data-testid="persist-agent" @click="ensureAgentPersisted?.()" />
				<button data-testid="platform-own-flow" @click="startOwnFlow(); $emit('connected')" />
				<button data-testid="platform-restart" @click="$emit('restart', { credentialId: 'credential-new' })" />
				<span data-testid="platform-credential">{{ modelValue }}</span>
				<slot name="additionalSettings" />
			</div>
		`,
	};
	const disconnectConfirmation = {
		props: ['open', 'loading'],
		emits: ['cancel', 'confirm'],
		template: `
			<div v-if="open" data-testid="disconnect-confirmation">
				<button data-testid="confirm-keep-app" @click="$emit('confirm', false)" />
				<button data-testid="confirm-delete-app" @click="$emit('confirm', true)" />
			</div>
		`,
	};
	const slackHeaderContent = defineComponent({
		props: ['runtime', 'disabled'],
		template: `
			<select
				data-testid="slack-setup-kind-selector"
				:disabled="disabled"
				@change="runtime.setupKind.value = $event.target.value"
			>
				<option value="managed">agents.channels.slack.setupKind.recommended</option>
				<option value="manual">agents.channels.slack.setupKind.manual</option>
			</select>
		`,
	});
	const basePlatform = {
		setupComponent: platformView,
		editComponent: platformView,
		disconnectConfirmationComponent: disconnectConfirmation,
		shouldConfirmDisconnect: (
			_runtime: unknown,
			credentialId: string,
			{ isPublished }: { isPublished: boolean },
		) => isPublished && credentialId === 'credential-managed',
		getConnectAction: () => ({ label: 'Connect example', icon: 'zap' }),
		getConnectedDescription: () => 'Example connected',
		presentDisconnectWarning: (warning: { code: string }) =>
			warning.code === 'cleanup_incomplete'
				? { title: 'Cleanup incomplete', message: 'Open provider settings' }
				: null,
	};
	const examplePlatform = { ...basePlatform, type: 'example' };
	const slackPlatform = {
		...basePlatform,
		type: 'slack',
		headerContent: { setupModal: slackHeaderContent },
	};
	// n8n Chat has no credential and drives its footer from the modal itself, so
	// its view only needs to hold a description, not the connect/beforeSave flow.
	const n8nChatView = defineComponent({
		props: ['savedDescription', 'availableInChat'],
		setup(props: { savedDescription?: string }) {
			const description = ref(props.savedDescription ?? '');
			return { description };
		},
		template: `
			<div data-testid="n8n-chat-view" :data-available-in-chat="availableInChat">
				<button data-testid="set-description" @click="description = 'New description'" />
			</div>
		`,
	});
	const n8nChatPlatform = {
		type: 'n8n_chat',
		setupComponent: n8nChatView,
		editComponent: n8nChatView,
		getConnectAction: () => ({ label: 'generic.connect' }),
	};
	const runtime = {
		loading: ref(false),
		load: vi.fn().mockResolvedValue(undefined),
		setup: ref({ managedSetupAvailable: true, managerCredentials: [] }),
		setupKind: ref<'managed' | 'manual'>('managed'),
		reset: mocks.resetRuntime,
	};
	return {
		agentChannelPlatforms: {
			example: examplePlatform,
			slack: slackPlatform,
			n8n_chat: n8nChatPlatform,
		},
		getAgentChannelPlatform: (type: string) => {
			if (type === 'slack') return slackPlatform;
			if (type === 'n8n_chat') return n8nChatPlatform;
			return examplePlatform;
		},
		createAgentChannelRuntime: () => runtime,
	};
});

vi.mock('../composables/useAgentIntegrationsCatalog', () => ({
	useAgentIntegrationsCatalog: () => ({
		catalog,
		ensureLoaded: vi.fn().mockResolvedValue(catalog.value),
	}),
}));

vi.mock('../composables/useAgentIntegrationStatus', () => ({
	useAgentIntegrationStatus: () => ({
		fetchStatus: mocks.fetchStatus,
		n8nChatPublishedEnabled,
		connectedCredentials,
		integrationSettings: ref({ example: { accessMode: 'all' } }),
		integrationApproval,
		loadingMap,
		errorMessages: ref({}),
		errorIsConflict,
		runtimeErrors,
		isConnected: (type: string) => statuses.value[type] === 'connected',
		isConfigured: (type: string) =>
			['configured', 'starting', 'connected', 'error'].includes(
				statuses.value[type] ?? 'disconnected',
			),
		hasRuntimeError: (type: string) => statuses.value[type] === 'error',
		isStarting: (type: string) => statuses.value[type] === 'starting',
		connect: mocks.connect,
		disconnect: mocks.disconnect,
		clearError: mocks.clearError,
	}),
}));

vi.mock('../composables/useAgentIntegrationAccounts', () => ({
	useAgentIntegrationAccounts: () => ({ getAccount: () => undefined }),
}));

const n8nChatFlag = vi.hoisted(() => ({ value: true }));
vi.mock('../composables/useAgentsN8nChatFlag', () => ({
	useAgentsN8nChatFlag: () => n8nChatFlag,
}));

vi.mock('../composables/useAgentChannelSetup', () => ({
	useAgentChannelSetup: () => ({
		selectedCredentials,
		credentialsLoading: ref(false),
		credentialPermissions: ref({ create: true }),
		credentialModalOpen,
		getChannelCredentialId: (type?: string | null) =>
			type ? (selectedCredentials.value[type] ?? connectedCredentials.value[type] ?? '') : '',
		getCredentials: () => [
			{ id: 'credential-old', name: 'Old credential' },
			{ id: 'credential-new', name: 'New credential' },
		],
		loadChannelState: mocks.loadChannelState,
		createCredential: vi.fn(),
		editCredential: vi.fn(),
	}),
}));

function mountModal(
	view: ChannelView = 'example_setup',
	isPublished = false,
	extraProps: Record<string, unknown> = {},
) {
	return mount(AgentChannelModal, {
		props: {
			open: true,
			agentId: 'agent-1',
			projectId: 'project-1',
			view,
			isPublished,
			ensureAgentPersisted: mocks.ensureAgentPersisted,
			saveDescription: mocks.saveDescription,
			...extraProps,
		},
		global: {
			stubs: {
				Dialog: {
					props: ['open', 'showCloseButton'],
					emits: ['update:open', 'interactOutside'],
					methods: {
						// Mirrors reka-ui's own DismissableLayer: an outside click fires
						// `interact-outside` first, and only dismisses if that event
						// wasn't prevented.
						clickOutside() {
							const event = new Event('interact-outside', { cancelable: true });
							this.$emit('interactOutside', event);
							if (!event.defaultPrevented) this.$emit('update:open', false);
						},
					},
					template:
						'<div v-if="open"><button data-testid="close-dialog" @click="$emit(\'update:open\', false)" /><button data-testid="click-outside" @click="clickOutside" /><slot /></div>',
				},
				DialogHeader: { template: '<div><slot /></div>' },
				DialogTitle: { template: '<h3><slot /></h3>' },
				DialogFooter: { template: '<div><slot /></div>' },
				N8nButton: {
					props: ['disabled'],
					emits: ['click'],
					template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
				},
				N8nIconButton: { template: '<button><slot /></button>' },
				N8nIcon: { template: '<i />' },
				N8nText: { template: '<span><slot /></span>' },
				AgentChannelTestGuidance: {
					props: ['integrationType', 'isPublished', 'hasUnpublishedChanges'],
					template: `
						<div
							data-testid="test-guidance"
							:data-type="integrationType"
							:data-published="isPublished"
							:data-changes="hasUnpublishedChanges"
						/>
					`,
				},
				AgentChannelApprovalSetting: {
					props: ['modelValue', 'actions'],
					emits: ['update:modelValue', 'update:valid'],
					template: `
						<div data-testid="approval-setting" :data-model="JSON.stringify(modelValue ?? null)">
							<button
								data-testid="approval-select-all"
								@click="$emit('update:modelValue', { mode: 'global' })"
							/>
							<button
								data-testid="approval-clear"
								@click="$emit('update:modelValue', { mode: 'selected', tools: [] }); $emit('update:valid', false)"
							/>
						</div>
					`,
				},
				AgentChannelCard: {
					props: [
						'integration',
						'description',
						'requirement',
						'configured',
						'connected',
						'notRunning',
						'runtimeError',
						'connectAction',
					],
					emits: ['setup', 'edit'],
					template: `
						<li
							data-testid="channel-card"
							:data-type="integration.type"
							:data-description="description"
							:data-requirement="requirement"
							:data-action="connectAction.label"
							:data-configured="configured"
							:data-connected="connected"
							:data-not-running="notRunning"
							:data-runtime-error="runtimeError"
						>
							<button data-testid="setup-channel" @click="$emit('setup', integration.type)" />
							<button data-testid="edit-channel" @click="$emit('edit', integration.type)" />
						</li>
					`,
				},
			},
		},
	});
}

// Every mount shares the module-level refs above, so a modal left mounted
// would react to the next test's state changes.
enableAutoUnmount(afterEach);

describe('AgentChannelModal', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.keepOpenAfterConnect = false;
		platformCanFinish.value = false;
		platformCredentialRequired.value = undefined;
		catalog.value = [exampleIntegration];
		statuses.value = {};
		n8nChatPublishedEnabled.value = false;
		connectedCredentials.value = {};
		integrationApproval.value = {};
		selectedCredentials.value = {};
		loadingMap.value = {};
		runtimeErrors.value = {};
		errorIsConflict.value = {};
		platformSaveLabel.value = undefined;
		credentialModalOpen.value = false;
		mocks.connect.mockImplementation(async (type: string, credentialId: string) => {
			statuses.value[type] = 'connected';
			connectedCredentials.value[type] = credentialId;
			return { status: 'connected' };
		});
		mocks.disconnect.mockImplementation(async (type: string) => {
			statuses.value[type] = 'disconnected';
			delete connectedCredentials.value[type];
			return { status: 'disconnected' };
		});
		mocks.fetchStatus.mockResolvedValue(undefined);
		mocks.loadChannelState.mockResolvedValue(undefined);
		n8nChatFlag.value = true;
		mocks.beforeSave.mockResolvedValue(undefined);
		mocks.afterSave.mockResolvedValue(undefined);
		mocks.ensureAgentPersisted.mockResolvedValue(undefined);
		mocks.saveDescription.mockResolvedValue(undefined);
	});

	it('disables Test of a new schedule until it is saved', async () => {
		const wrapper = mountModal('schedule_setup', false, {
			showSchedule: true,
			isRunnable: true,
		});
		await flushPromises();

		const button = wrapper.getComponent({ name: 'AgentTestButton' });
		expect(button.props('disabledReason')).toBe('agents.builder.tasks.test.saveFirst');
		button.vm.$emit('open-preview');
		await flushPromises();

		expect(wrapper.emitted('preview-task')).toBeUndefined();
	});

	it('tests a saved schedule with its task id from the schedule view', async () => {
		const wrapper = mountModal('schedule_edit', false, {
			showSchedule: true,
			isRunnable: true,
			task: {
				id: 'task-1',
				name: 'Inbox digest',
				objective: 'Summarize the inbox',
				cronExpression: '0 9 * * *',
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
			},
		});
		await flushPromises();

		wrapper.getComponent({ name: 'AgentTestButton' }).vm.$emit('open-preview');
		await flushPromises();

		expect(wrapper.emitted('preview-task')).toEqual([
			[
				{
					objective: 'Summarize the inbox',
					taskId: 'task-1',
					source: 'schedule_modal',
				},
			],
		]);
	});

	it('limits a review channel picker to the supported platforms', async () => {
		catalog.value = [exampleIntegration, slackIntegration];
		const wrapper = mountModal('list', false, { channelTypes: ['slack', 'telegram', 'discord'] });
		await flushPromises();
		expect(
			wrapper.findAll('[data-testid="channel-card"]').map((item) => item.attributes('data-type')),
		).toEqual(['slack']);
	});

	it('uses the Add trigger title in the trigger picker', async () => {
		const wrapper = mountModal('list');
		await flushPromises();

		expect(wrapper.get('h3').text()).toBe('agents.builder.addTrigger.modal.title');
	});

	it('uses registry metadata and setup rendering without platform checks', async () => {
		const list = mountModal('list');
		await flushPromises();
		expect(
			list.get('[data-testid="channel-card"][data-type="example"]').attributes('data-action'),
		).toBe('Connect example');

		const setup = mountModal();
		expect(setup.get('[data-testid="platform-view"]').attributes('data-mode')).toBe('setup');
	});

	it('switches Slack setup kind from the modal header selector', async () => {
		catalog.value = [exampleIntegration, slackIntegration];
		const wrapper = mountModal('slack_setup');
		await flushPromises();

		const selector = wrapper.get('[data-testid="slack-setup-kind-selector"]');
		expect(selector.text()).toContain('agents.channels.slack.setupKind.recommended');
		expect(selector.text()).toContain('agents.channels.slack.setupKind.manual');

		await selector.setValue('manual');

		expect(wrapper.get('[data-testid="platform-view"]').attributes('data-setup-kind')).toBe(
			'manual',
		);
	});

	it('presents configured and connected as distinct list states', async () => {
		statuses.value.example = 'configured';
		const configured = mountModal('list');
		await flushPromises();
		const exampleItem = () => configured.get('[data-testid="channel-card"][data-type="example"]');
		expect(exampleItem().attributes()).toMatchObject({
			'data-configured': 'true',
			'data-connected': 'false',
		});

		statuses.value.example = 'connected';
		await configured.vm.$nextTick();
		expect(exampleItem().attributes('data-connected')).toBe('true');
	});

	it('shows a channel that failed to start as not running, with the reason', async () => {
		statuses.value.example = 'error';
		runtimeErrors.value.example = 'Credential cred-1 not found';
		const wrapper = mountModal('list');
		await flushPromises();

		expect(
			wrapper.get('[data-testid="channel-card"][data-type="example"]').attributes(),
		).toMatchObject({
			// Still set up, so the row keeps its Edit action instead of offering to
			// connect a channel that already exists.
			'data-configured': 'true',
			'data-connected': 'false',
			'data-not-running': 'true',
			'data-runtime-error': 'Credential cred-1 not found',
		});
	});

	it('forwards publication state and persists before platform save', async () => {
		selectedCredentials.value.example = 'credential-new';
		const wrapper = mountModal('example_setup', true);

		expect(wrapper.get('[data-testid="platform-view"]').attributes('data-published')).toBe('true');
		await wrapper.get('[data-testid="connect-channel"]').trigger('click');
		await flushPromises();

		expect(mocks.ensureAgentPersisted).toHaveBeenCalledOnce();
		expect(mocks.beforeSave).toHaveBeenCalledOnce();
		expect(mocks.connect).toHaveBeenCalledWith(
			'example',
			'credential-new',
			{ accessMode: 'all' },
			{},
		);
		expect(mocks.ensureAgentPersisted.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.connect.mock.invocationCallOrder[0],
		);
		expect(wrapper.emitted('agent-changed')).toHaveLength(1);
	});

	describe('test guidance', () => {
		it.each([false, true])(
			'shows in the edit view of a connected channel (showSchedule=%s)',
			(showSchedule) => {
				statuses.value.example = 'connected';
				const wrapper = mountModal('example_edit', true, {
					hasUnpublishedChanges: true,
					showSchedule,
				});

				const guidance = wrapper.get('[data-testid="test-guidance"]');
				expect(guidance.attributes()).toMatchObject({
					'data-type': 'example',
					'data-published': 'true',
					'data-changes': 'true',
				});
			},
		);

		it('does not show during setup', () => {
			expect(mountModal('example_setup').find('[data-testid="test-guidance"]').exists()).toBe(
				false,
			);
		});

		it.each(['error', 'starting'] as const)(
			'does not show for a channel in the %s state',
			(status) => {
				statuses.value.example = status;

				expect(mountModal('example_edit').find('[data-testid="test-guidance"]').exists()).toBe(
					false,
				);
			},
		);

		it('does not show for a channel that is not connected', () => {
			expect(mountModal('example_edit').find('[data-testid="test-guidance"]').exists()).toBe(false);
		});
	});

	it('stays open after connecting a view that asks to, until the view is done', async () => {
		mocks.keepOpenAfterConnect = true;
		selectedCredentials.value.example = 'credential-new';
		const wrapper = mountModal('example_setup');

		await wrapper.get('[data-testid="connect-channel"]').trigger('click');
		await flushPromises();

		expect(mocks.connect).toHaveBeenCalledOnce();
		expect(wrapper.emitted('channel-connected')).toEqual([['example']]);
		expect(wrapper.emitted('update:open')).toBeUndefined();

		await wrapper.get('[data-testid="platform-done"]').trigger('click');

		expect(wrapper.emitted('update:open')).toEqual([[false]]);
	});

	it('lets the platform view save the agent before it needs agent-scoped data', async () => {
		const wrapper = mountModal('example_setup');

		await wrapper.get('[data-testid="persist-agent"]').trigger('click');

		expect(mocks.ensureAgentPersisted).toHaveBeenCalledOnce();
	});

	/**
	 * A setup whose remaining steps happen outside n8n stores what it has and
	 * carries on, rather than closing on the user mid-flow.
	 */
	/**
	 * A setup that finished before it was reopened never emits `persist`, so
	 * Done is the only moment the channel can be written. Closing without
	 * writing left it absent from the agent with nothing to show for the run.
	 */
	it('writes the channel when the view finishes the setup', async () => {
		platformCanFinish.value = true;
		selectedCredentials.value.example = 'credential-new';
		const wrapper = mountModal('example_setup', true);
		await flushPromises();

		await wrapper.get('[data-testid="platform-done"]').trigger('click');
		await flushPromises();

		expect(mocks.connect).toHaveBeenCalled();
		expect(wrapper.emitted('update:open')).toBeTruthy();
	});

	it('stores the channel without closing when the view asks it to', async () => {
		selectedCredentials.value.example = 'credential-new';
		const wrapper = mountModal('example_setup', true);

		await wrapper.get('[data-testid="persist-channel"]').trigger('click');
		await flushPromises();

		expect(mocks.connect).toHaveBeenCalled();
		expect(wrapper.emitted('agent-changed')).toHaveLength(1);
		expect(wrapper.emitted('update:open')).toBeUndefined();
	});

	/**
	 * Such a setup reaches no single terminal step, so the first write is the
	 * only moment that can report the channel as connected.
	 */
	it('reports the channel connected on the first store, and only once', async () => {
		selectedCredentials.value.example = 'credential-new';
		const wrapper = mountModal('example_setup', true);

		await wrapper.get('[data-testid="persist-channel"]').trigger('click');
		await flushPromises();
		await wrapper.get('[data-testid="persist-channel"]').trigger('click');
		await flushPromises();

		expect(mocks.connect).toHaveBeenCalledTimes(2);
		expect(wrapper.emitted('channel-connected')).toHaveLength(1);
		expect(wrapper.emitted('update:open')).toBeUndefined();
	});

	describe('while agent persistence is pending', () => {
		function deferPersistence() {
			let release: () => void = () => {};
			mocks.ensureAgentPersisted.mockImplementation(
				async () =>
					await new Promise<void>((resolve) => {
						release = resolve;
					}),
			);
			return () => release();
		}

		it('does not submit setup twice', async () => {
			const release = deferPersistence();
			selectedCredentials.value.example = 'credential-new';
			const wrapper = mountModal('example_setup');
			await flushPromises();

			await wrapper.get('[data-testid="connect-channel"]').trigger('click');
			await wrapper.get('[data-testid="connect-channel"]').trigger('click');
			await flushPromises();

			expect(mocks.ensureAgentPersisted).toHaveBeenCalledOnce();
			expect(mocks.connect).not.toHaveBeenCalled();

			release();
			await flushPromises();

			expect(mocks.connect).toHaveBeenCalledOnce();
		});

		it('keeps close, back and remove inert', async () => {
			const release = deferPersistence();
			statuses.value.example = 'configured';
			connectedCredentials.value.example = 'credential-old';
			const wrapper = mountModal('list');
			await flushPromises();
			await wrapper
				.get('[data-testid="channel-card"][data-type="example"] [data-testid="edit-channel"]')
				.trigger('click');
			await wrapper.get('[data-testid="select-credential"]').trigger('click');

			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();

			await wrapper.get('[data-testid="close-dialog"]').trigger('click');
			expect(wrapper.emitted('update:open')).toBeUndefined();

			expect(wrapper.get('[data-testid="agent-modal-back"]').attributes('disabled')).toBeDefined();

			await wrapper.get('[data-testid="agent-channel-remove-channel"]').trigger('click');
			expect(mocks.disconnect).not.toHaveBeenCalled();

			release();
			await flushPromises();

			expect(mocks.connect).toHaveBeenCalledOnce();
			expect(wrapper.emitted('update:open')).toEqual([[false]]);
		});

		it('surfaces a failed persistence instead of connecting', async () => {
			mocks.ensureAgentPersisted.mockRejectedValue(new Error('agent could not be saved'));
			selectedCredentials.value.example = 'credential-new';
			const wrapper = mountModal('example_setup');
			await flushPromises();

			await wrapper.get('[data-testid="connect-channel"]').trigger('click');
			await flushPromises();

			expect(mocks.showError).toHaveBeenCalled();
			expect(mocks.connect).not.toHaveBeenCalled();
			expect(wrapper.emitted('update:open')).toBeUndefined();
		});
	});

	describe('outside click', () => {
		it('closes the modal', async () => {
			const wrapper = mountModal('list');
			await flushPromises();

			await wrapper.get('[data-testid="click-outside"]').trigger('click');

			expect(wrapper.emitted('update:open')).toEqual([[false]]);
		});

		it('is ignored while the nested credential modal is open', async () => {
			credentialModalOpen.value = true;
			const wrapper = mountModal('list');
			await flushPromises();

			await wrapper.get('[data-testid="click-outside"]').trigger('click');

			expect(wrapper.emitted('update:open')).toBeUndefined();
		});

		it('is ignored while an action is in flight', async () => {
			let release: () => void = () => {};
			mocks.ensureAgentPersisted.mockImplementation(
				async () =>
					await new Promise<void>((resolve) => {
						release = resolve;
					}),
			);
			selectedCredentials.value.example = 'credential-new';
			const wrapper = mountModal('example_setup');
			await flushPromises();

			await wrapper.get('[data-testid="connect-channel"]').trigger('click');
			await wrapper.get('[data-testid="click-outside"]').trigger('click');

			expect(wrapper.emitted('update:open')).toBeUndefined();

			release();
			await flushPromises();
		});
	});

	it('runs the platform step after a successful save, before closing', async () => {
		connectedCredentials.value.example = 'credential-old';
		statuses.value.example = 'connected';
		const wrapper = mountModal('example_edit');
		await flushPromises();

		await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
		await flushPromises();

		expect(mocks.afterSave).toHaveBeenCalledOnce();
		expect(mocks.connect.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.afterSave.mock.invocationCallOrder[0],
		);
		expect(wrapper.emitted('update:open')).toBeTruthy();
	});

	it('skips the after-save step when the save fails', async () => {
		mocks.connect.mockRejectedValue(new Error('boom'));
		connectedCredentials.value.example = 'credential-old';
		statuses.value.example = 'connected';
		const wrapper = mountModal('example_edit');
		await flushPromises();

		await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
		await flushPromises();

		expect(mocks.afterSave).not.toHaveBeenCalled();
	});

	it('lets the platform say what saving does', async () => {
		connectedCredentials.value.example = 'credential-old';
		statuses.value.example = 'connected';
		const wrapper = mountModal('example_edit');
		await flushPromises();
		const save = () => wrapper.get('[data-testid="agent-channel-save-channel-config"]');
		expect(save().text()).toBe('generic.save');

		platformSaveLabel.value = 'Save and download package';
		await flushPromises();

		expect(save().text()).toBe('Save and download package');
	});

	it('surfaces a failed pre-save step instead of connecting', async () => {
		mocks.beforeSave.mockRejectedValue(new Error('settings could not be saved'));
		selectedCredentials.value.example = 'credential-new';
		const wrapper = mountModal('example_setup');
		await flushPromises();

		await wrapper.get('[data-testid="connect-channel"]').trigger('click');
		await flushPromises();

		expect(mocks.showError).toHaveBeenCalled();
		expect(mocks.connect).not.toHaveBeenCalled();
		expect(wrapper.emitted('update:open')).toBeUndefined();
	});

	it('closes when a platform reports connected from inside its own flow', async () => {
		const wrapper = mountModal('example_setup');
		await flushPromises();

		// The platform is still loading at this point — the in-flight guard covers
		// user-initiated closes only, so it must not swallow this one.
		await wrapper.get('[data-testid="platform-own-flow"]').trigger('click');
		await flushPromises();

		expect(wrapper.emitted('channel-connected')).toEqual([['example']]);
		expect(wrapper.emitted('update:open')).toEqual([[false]]);
	});

	it('clears a stale integration error when the edit modal reopens', async () => {
		connectedCredentials.value.example = 'credential-old';
		const wrapper = mountModal('example_edit');
		await flushPromises();
		mocks.clearError.mockClear();

		await wrapper.setProps({ open: false });
		await wrapper.setProps({ open: true });
		await flushPromises();

		expect(mocks.clearError).toHaveBeenCalledWith('example');
	});

	it('clears a stale integration error when the selected credential changes', async () => {
		connectedCredentials.value.example = 'credential-old';
		const wrapper = mountModal('example_edit');
		await flushPromises();
		mocks.clearError.mockClear();

		await wrapper.get('[data-testid="select-credential"]').trigger('click');

		expect(mocks.clearError).toHaveBeenCalledWith('example');
	});

	it('swaps a credential in one request instead of a follow-up disconnect', async () => {
		statuses.value.example = 'connected';
		connectedCredentials.value.example = 'credential-old';
		const wrapper = mountModal('example_edit');
		await flushPromises();

		await wrapper.get('[data-testid="select-credential"]').trigger('click');
		await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
		await flushPromises();

		expect(mocks.connect).toHaveBeenCalledWith(
			'example',
			'credential-new',
			{ accessMode: 'all' },
			{ replaces: { credentialId: 'credential-old' } },
		);
		// The backend releases the old channel once the swap is durable, so the
		// modal must not issue a disconnect that could strand it.
		expect(mocks.disconnect).not.toHaveBeenCalled();
	});

	describe('a channel that needs no credential', () => {
		beforeEach(() => {
			platformCredentialRequired.value = false;
		});

		it('saves without a credential', async () => {
			const wrapper = mountModal('example_edit');
			await flushPromises();

			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-channel-credential-required"]').exists()).toBe(
				false,
			);
			expect(mocks.connect).toHaveBeenCalledWith('example', '', { accessMode: 'all' }, {});
		});

		it('drops the saved credential when the selection is cleared', async () => {
			statuses.value.example = 'connected';
			connectedCredentials.value.example = 'credential-old';
			const wrapper = mountModal('example_edit');
			await flushPromises();

			await wrapper.get('[data-testid="clear-credential"]').trigger('click');
			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();

			expect(mocks.connect).toHaveBeenCalledWith(
				'example',
				'',
				{ accessMode: 'all' },
				{ replaces: { credentialId: 'credential-old' } },
			);
		});

		it('replaces a saved entry without a credential when a credential is chosen', async () => {
			statuses.value.example = 'connected';
			connectedCredentials.value.example = '';
			const wrapper = mountModal('example_edit');
			await flushPromises();

			await wrapper.get('[data-testid="select-credential"]').trigger('click');
			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();

			expect(mocks.connect).toHaveBeenCalledWith(
				'example',
				'credential-new',
				{ accessMode: 'all' },
				{ replaces: { credentialId: '' } },
			);
		});
	});

	describe('action approval', () => {
		it.each(['example', 'slack'] as const)('saves the approval and edits for %s', async (type) => {
			catalog.value = [{ ...exampleIntegration, type }];
			statuses.value[type] = 'connected';
			connectedCredentials.value[type] = 'credential-old';
			integrationApproval.value[type] = { mode: 'selected', tools: ['send_dm'] };
			const wrapper = mountModal(`${type}_edit`);
			await flushPromises();

			expect(wrapper.get('[data-testid="approval-setting"]').attributes('data-model')).toBe(
				JSON.stringify({ mode: 'selected', tools: ['send_dm'] }),
			);

			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();
			expect(mocks.connect).toHaveBeenLastCalledWith(
				type,
				'credential-old',
				{
					accessMode: 'all',
				},
				{ approval: { mode: 'selected', tools: ['send_dm'] } },
			);

			await wrapper.get('[data-testid="approval-select-all"]').trigger('click');
			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();
			expect(mocks.connect).toHaveBeenLastCalledWith(
				type,
				'credential-old',
				{
					accessMode: 'all',
				},
				{ approval: { mode: 'global' } },
			);
		});

		it("does not carry one channel's approval into another channel's setup", async () => {
			catalog.value = [exampleIntegration, { ...slackIntegration, approvableActions: [] }];
			statuses.value.example = 'connected';
			connectedCredentials.value.example = 'credential-old';
			integrationApproval.value.example = { mode: 'global' };
			const wrapper = mountModal('list');
			await flushPromises();

			await wrapper.get('[data-testid="edit-channel"]').trigger('click');
			await wrapper.get('[data-testid="agent-modal-back"]').trigger('click');
			await wrapper
				.get('[data-testid="channel-card"]:last-child [data-testid="setup-channel"]')
				.trigger('click');
			await wrapper.get('[data-testid="select-credential"]').trigger('click');
			await wrapper.get('[data-testid="connect-channel"]').trigger('click');
			await flushPromises();

			expect(mocks.connect).toHaveBeenCalledWith(
				'slack',
				'credential-new',
				{ accessMode: 'all' },
				{},
			);
		});

		it('keeps Save disabled while the selection is empty', async () => {
			statuses.value.example = 'connected';
			connectedCredentials.value.example = 'credential-old';
			integrationApproval.value.example = { mode: 'selected', tools: ['send_dm'] };
			const wrapper = mountModal('example_edit');
			await flushPromises();

			await wrapper.get('[data-testid="approval-clear"]').trigger('click');

			expect(
				wrapper.get('[data-testid="agent-channel-save-channel-config"]').attributes('disabled'),
			).toBeDefined();
		});
	});

	it('removes the channel and starts its setup again with the picked credential', async () => {
		statuses.value.example = 'connected';
		connectedCredentials.value.example = 'credential-old';
		const wrapper = mountModal('example_edit');
		await flushPromises();
		expect(wrapper.get('[data-testid="platform-credential"]').text()).toBe('credential-old');

		await wrapper.get('[data-testid="platform-restart"]').trigger('click');
		await flushPromises();

		expect(mocks.disconnect).toHaveBeenCalledWith('example', 'credential-old', {
			deleteExternalResource: undefined,
		});
		expect(mocks.resetRuntime).toHaveBeenCalledWith({ credentialId: 'credential-new' });
		expect(wrapper.get('[data-testid="platform-view"]').attributes('data-mode')).toBe('setup');
		expect(wrapper.get('[data-testid="platform-credential"]').text()).toBe('credential-new');
		expect(wrapper.emitted('update:open')).toBeUndefined();
		expect(wrapper.emitted('channel-disconnected')).toEqual([['example']]);
	});

	it('delegates disconnect warning presentation to the platform', async () => {
		statuses.value.example = 'connected';
		connectedCredentials.value.example = 'credential-old';
		mocks.disconnect.mockResolvedValueOnce({
			status: 'disconnected',
			warning: {
				integrationType: 'example',
				code: 'cleanup_incomplete',
				action: { type: 'open_url', url: 'https://example.test/settings' },
			},
		});
		const wrapper = mountModal('example_edit');
		await flushPromises();

		await wrapper.get('[data-testid="agent-channel-remove-channel"]').trigger('click');
		await flushPromises();

		expect(mocks.showMessage).toHaveBeenCalledWith({
			type: 'warning',
			title: 'Cleanup incomplete',
			message: 'Open provider settings',
			duration: 0,
		});
		expect(wrapper.emitted('agent-changed')).toHaveLength(1);
	});

	it('tells the platform when a removal is a restart', async () => {
		statuses.value.example = 'connected';
		connectedCredentials.value.example = 'credential-old';
		const warning = {
			integrationType: 'example',
			code: 'cleanup_incomplete',
			action: { type: 'open_url', url: 'https://example.test/settings' },
		};
		mocks.disconnect.mockResolvedValueOnce({ status: 'disconnected', warning });
		const presentDisconnectWarning = vi.spyOn(
			getAgentChannelPlatform('example'),
			'presentDisconnectWarning',
		);
		const wrapper = mountModal('example_edit');
		await flushPromises();

		await wrapper.get('[data-testid="platform-restart"]').trigger('click');
		await flushPromises();

		expect(presentDisconnectWarning).toHaveBeenCalledWith(
			warning,
			expect.objectContaining({ restart: true }),
		);
	});

	it('confirms managed removal from the edit view and keeps the Slack app when unchecked', async () => {
		statuses.value.example = 'configured';
		connectedCredentials.value.example = 'credential-managed';
		const wrapper = mountModal('example_edit', true);
		await flushPromises();

		await wrapper.get('[data-testid="agent-channel-remove-channel"]').trigger('click');
		expect(mocks.disconnect).not.toHaveBeenCalled();

		await wrapper.get('[data-testid="confirm-keep-app"]').trigger('click');
		await flushPromises();

		expect(mocks.disconnect).toHaveBeenCalledWith('example', 'credential-managed', {
			deleteExternalResource: false,
		});
	});

	it('confirms managed removal from the edit view and removes the Slack app when selected', async () => {
		statuses.value.example = 'configured';
		connectedCredentials.value.example = 'credential-managed';
		const wrapper = mountModal('example_edit', true);
		await flushPromises();

		await wrapper.get('[data-testid="agent-channel-remove-channel"]').trigger('click');
		await wrapper.get('[data-testid="confirm-delete-app"]').trigger('click');
		await flushPromises();

		expect(mocks.disconnect).toHaveBeenCalledWith('example', 'credential-managed', {
			deleteExternalResource: true,
		});
	});

	it('does not expose removal from the channel list', async () => {
		statuses.value.example = 'connected';
		connectedCredentials.value.example = 'credential-managed';
		const wrapper = mountModal('list', true);
		await flushPromises();

		expect(wrapper.find('[data-testid="disconnect-channel"]').exists()).toBe(false);
		expect(mocks.disconnect).not.toHaveBeenCalled();
		expect(wrapper.find('[data-testid="disconnect-confirmation"]').exists()).toBe(false);
	});

	it('asks no second time when the view already confirmed a restart', async () => {
		statuses.value.example = 'configured';
		connectedCredentials.value.example = 'credential-managed';
		const wrapper = mountModal('example_edit', true);
		await flushPromises();

		await wrapper.get('[data-testid="platform-restart"]').trigger('click');
		await flushPromises();

		expect(wrapper.find('[data-testid="disconnect-confirmation"]').exists()).toBe(false);
		expect(mocks.disconnect).toHaveBeenCalledWith('example', 'credential-managed', {
			deleteExternalResource: undefined,
		});
	});

	it('dismisses a pending removal confirmation when editing becomes locked', async () => {
		statuses.value.example = 'configured';
		connectedCredentials.value.example = 'credential-managed';
		const wrapper = mountModal('example_edit', true);
		await flushPromises();
		await wrapper.get('[data-testid="agent-channel-remove-channel"]').trigger('click');
		expect(wrapper.find('[data-testid="disconnect-confirmation"]').exists()).toBe(true);

		await wrapper.setProps({ disabled: true });
		expect(wrapper.find('[data-testid="disconnect-confirmation"]').exists()).toBe(false);
		expect(mocks.disconnect).not.toHaveBeenCalled();
		expect(wrapper.emitted('channel-disconnected')).toBeUndefined();
	});

	it('shows no Back action when editing a channel directly', async () => {
		connectedCredentials.value.example = 'credential-old';
		const wrapper = mountModal('example_edit');
		await flushPromises();

		expect(wrapper.find('[data-testid="agent-modal-back"]').exists()).toBe(false);
	});

	it('shows an inline error when Save has no selected credential', async () => {
		const wrapper = mountModal('example_edit');
		await flushPromises();

		await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');

		expect(wrapper.get('[data-testid="agent-channel-credential-required"]').text()).toBe(
			'agents.channels.modal.credentialRequired',
		);
		expect(mocks.connect).not.toHaveBeenCalled();
	});

	it('disconnects managed credentials without confirmation when the agent is unpublished', async () => {
		statuses.value.example = 'configured';
		connectedCredentials.value.example = 'credential-managed';
		const wrapper = mountModal('example_edit');
		await flushPromises();

		await wrapper.get('[data-testid="agent-channel-remove-channel"]').trigger('click');
		await flushPromises();

		expect(wrapper.find('[data-testid="disconnect-confirmation"]').exists()).toBe(false);
		expect(mocks.disconnect).toHaveBeenCalledWith('example', 'credential-managed', {
			deleteExternalResource: undefined,
		});
	});

	describe('setup telemetry', () => {
		const setupEvent = { agentId: 'agent-1', channelType: 'example' };

		it('tracks the start when a setup view opens from the list', async () => {
			const wrapper = mountModal('list');
			await flushPromises();
			expect(mocks.trackStartedChannelSetup).not.toHaveBeenCalled();

			await wrapper
				.get('[data-testid="channel-card"][data-type="example"] [data-testid="setup-channel"]')
				.trigger('click');

			expect(mocks.trackStartedChannelSetup).toHaveBeenCalledWith(setupEvent);
		});

		it('waits for the catalog before tracking the start, since the view renders only then', async () => {
			catalog.value = [];
			mountModal();
			await flushPromises();
			expect(mocks.trackStartedChannelSetup).not.toHaveBeenCalled();

			catalog.value = [exampleIntegration];
			await flushPromises();

			expect(mocks.trackStartedChannelSetup).toHaveBeenCalledOnce();
			expect(mocks.trackStartedChannelSetup).toHaveBeenCalledWith(setupEvent);
		});

		it('tracks an incomplete close when the modal unmounts mid-setup', async () => {
			const wrapper = mountModal();

			wrapper.unmount();

			expect(mocks.trackClosedChannelSetup).toHaveBeenCalledWith({
				...setupEvent,
				completed: false,
			});
		});

		it('closes one setup and starts the next when the view switches channels', async () => {
			catalog.value = [exampleIntegration, slackIntegration];
			const wrapper = mountModal();

			await wrapper.setProps({ view: 'slack_setup' });

			expect(mocks.trackClosedChannelSetup).toHaveBeenCalledWith({
				...setupEvent,
				completed: false,
			});
			expect(mocks.trackStartedChannelSetup).toHaveBeenLastCalledWith({
				agentId: 'agent-1',
				channelType: 'slack',
			});
			expect(mocks.trackStartedChannelSetup).toHaveBeenCalledTimes(2);
		});

		it('tracks an incomplete close when the user goes back to the list', async () => {
			const wrapper = mountModal('list');
			await flushPromises();
			await wrapper
				.get('[data-testid="channel-card"][data-type="example"] [data-testid="setup-channel"]')
				.trigger('click');

			await wrapper.get('[data-testid="agent-modal-back"]').trigger('click');

			expect(mocks.trackClosedChannelSetup).toHaveBeenCalledWith({
				...setupEvent,
				completed: false,
			});
		});

		it('tracks an incomplete close when the modal closes', async () => {
			const wrapper = mountModal();
			expect(mocks.trackStartedChannelSetup).toHaveBeenCalledWith(setupEvent);

			await wrapper.setProps({ open: false });

			expect(mocks.trackClosedChannelSetup).toHaveBeenCalledWith({
				...setupEvent,
				completed: false,
			});
		});

		it('tracks a completed close once when the channel connects', async () => {
			selectedCredentials.value.example = 'credential-new';
			const wrapper = mountModal();

			await wrapper.get('[data-testid="connect-channel"]').trigger('click');
			await flushPromises();
			await wrapper.setProps({ open: false });

			expect(mocks.trackStartedChannelSetup).toHaveBeenCalledOnce();
			expect(mocks.trackClosedChannelSetup).toHaveBeenCalledOnce();
			expect(mocks.trackClosedChannelSetup).toHaveBeenCalledWith({
				...setupEvent,
				completed: true,
			});
		});

		it('tracks a completed close when a platform connects from inside its own flow', async () => {
			const wrapper = mountModal();
			await flushPromises();

			await wrapper.get('[data-testid="platform-own-flow"]').trigger('click');
			await flushPromises();

			expect(mocks.trackClosedChannelSetup).toHaveBeenCalledWith({
				...setupEvent,
				completed: true,
			});
		});

		it('tracks a failed connect, with the conflict flag', async () => {
			selectedCredentials.value.example = 'credential-new';
			mocks.connect.mockImplementation(async (type: string) => {
				errorIsConflict.value[type] = true;
				throw new Error('conflict');
			});
			const wrapper = mountModal();

			await wrapper.get('[data-testid="connect-channel"]').trigger('click');
			await flushPromises();

			expect(mocks.trackFailedToConnectChannel).toHaveBeenCalledWith({
				...setupEvent,
				stage: 'connect',
				conflict: true,
			});
			expect(mocks.trackClosedChannelSetup).not.toHaveBeenCalled();
		});

		it('tracks a failed agent save as a setup failure', async () => {
			mocks.ensureAgentPersisted.mockRejectedValue(new Error('agent could not be saved'));
			selectedCredentials.value.example = 'credential-new';
			const wrapper = mountModal();

			await wrapper.get('[data-testid="connect-channel"]').trigger('click');
			await flushPromises();

			expect(mocks.trackFailedToConnectChannel).toHaveBeenCalledWith({
				...setupEvent,
				stage: 'persist',
				conflict: false,
			});
		});

		it('tracks a failed pre-save step as a setup failure', async () => {
			mocks.beforeSave.mockRejectedValue(new Error('settings could not be saved'));
			selectedCredentials.value.example = 'credential-new';
			const wrapper = mountModal();

			await wrapper.get('[data-testid="connect-channel"]').trigger('click');
			await flushPromises();

			expect(mocks.trackFailedToConnectChannel).toHaveBeenCalledWith({
				...setupEvent,
				stage: 'before_save',
				conflict: false,
			});
		});

		it('tracks nothing for the edit view', async () => {
			connectedCredentials.value.example = 'credential-old';
			statuses.value.example = 'connected';
			mocks.connect.mockRejectedValue(new Error('boom'));
			const wrapper = mountModal('example_edit');
			await flushPromises();

			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();
			await wrapper.setProps({ open: false });

			expect(mocks.trackStartedChannelSetup).not.toHaveBeenCalled();
			expect(mocks.trackClosedChannelSetup).not.toHaveBeenCalled();
			expect(mocks.trackFailedToConnectChannel).not.toHaveBeenCalled();
		});
	});

	describe('n8n Chat', () => {
		it('passes published chat availability to the setup view after removal from the draft', () => {
			statuses.value.n8n_chat = 'disconnected';
			n8nChatPublishedEnabled.value = true;

			const wrapper = mountModal('n8n_chat_setup', true);

			expect(
				wrapper.get('[data-testid="n8n-chat-view"]').attributes('data-available-in-chat'),
			).toBe('true');
		});

		describe.each([
			[false, 'generic.disconnect'],
			[true, 'agents.chatChip.remove'],
		])('with n8n Chat variant C = %s', (isVariantC, removeLabel) => {
			beforeEach(() => {
				variantC.value = isVariantC;
			});
			afterEach(() => {
				variantC.value = false;
			});

			it('labels the setup save button Connect', async () => {
				const wrapper = mountModal('n8n_chat_setup', false, { savedDescription: '' });
				await flushPromises();

				expect(wrapper.get('[data-testid="agent-channel-save-channel-config"]').text()).toBe(
					'generic.connect',
				);
			});

			it('labels the footer remove button', async () => {
				statuses.value.n8n_chat = 'configured';
				const wrapper = mountModal('n8n_chat_edit', true);
				await flushPromises();

				expect(wrapper.get('[data-testid="agent-channel-remove-channel"]').text()).toBe(
					removeLabel,
				);
			});
		});

		it('hides n8n Chat when its feature flag is off', async () => {
			n8nChatFlag.value = false;
			const wrapper = mountModal('list');
			await flushPromises();

			expect(wrapper.find('[data-type="n8n_chat"]').exists()).toBe(false);
			const [integrations] = mocks.loadChannelState.mock.calls[0];
			expect(integrations.map((i: { type: string }) => i.type)).not.toContain('n8n_chat');
		});

		it('refreshes n8n Chat status along with the catalog channels', async () => {
			mountModal('list');
			await flushPromises();

			const [integrations] = mocks.loadChannelState.mock.calls[0];
			expect(integrations.map((i: { type: string }) => i.type)).toContain('n8n_chat');
		});

		it('lists n8n Chat first, ahead of the catalog', async () => {
			const wrapper = mountModal('list');
			await flushPromises();

			const items = wrapper.findAll('[data-testid="channel-card"]');
			expect(items[0].attributes('data-type')).toBe('n8n_chat');
		});

		it('uses the standard Connect action like the other channels', async () => {
			const wrapper = mountModal('list');
			await flushPromises();

			const item = wrapper.get('[data-testid="channel-card"][data-type="n8n_chat"]');
			expect(item.attributes('data-action')).toBe('generic.connect');
		});

		it('saves the description, then connects, on Connect', async () => {
			const wrapper = mountModal('n8n_chat_setup', false, { savedDescription: '' });
			await flushPromises();

			await wrapper.get('[data-testid="set-description"]').trigger('click');
			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();

			expect(mocks.saveDescription).toHaveBeenCalledWith('New description');
			expect(mocks.connect).toHaveBeenCalledWith('n8n_chat', '');
			expect(mocks.saveDescription.mock.invocationCallOrder[0]).toBeLessThan(
				mocks.connect.mock.invocationCallOrder[0],
			);
			expect(wrapper.emitted('channel-connected')).toEqual([['n8n_chat']]);
			expect(wrapper.emitted('agent-changed')).toHaveLength(1);
			expect(wrapper.emitted('update:open')).toEqual([[false]]);
		});

		it('does not connect when the description save fails', async () => {
			mocks.saveDescription.mockRejectedValueOnce(new Error('not saved'));
			const wrapper = mountModal('n8n_chat_setup', false, { savedDescription: '' });
			await flushPromises();

			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();

			expect(mocks.connect).not.toHaveBeenCalled();
			expect(wrapper.emitted('update:open')).toBeUndefined();
		});

		it('shows an error and stays open when the connect request fails', async () => {
			const error = new Error('connect failed');
			mocks.connect.mockRejectedValueOnce(error);
			const wrapper = mountModal('n8n_chat_setup', false, { savedDescription: '' });
			await flushPromises();

			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();

			expect(mocks.showError).toHaveBeenCalledWith(error, 'agents.channels.modal.saveChannelError');
			expect(wrapper.emitted('channel-connected')).toBeUndefined();
			expect(wrapper.emitted('update:open')).toBeUndefined();
		});

		it('closes the modal on Cancel without connecting', async () => {
			const wrapper = mountModal('n8n_chat_setup');
			await flushPromises();

			await wrapper.get('[data-testid="agent-channel-cancel"]').trigger('click');
			await flushPromises();

			expect(wrapper.emitted('update:open')).toEqual([[false]]);
			expect(mocks.connect).not.toHaveBeenCalled();
		});

		it('saves the description on edit Save without connecting', async () => {
			statuses.value.n8n_chat = 'connected';
			const wrapper = mountModal('n8n_chat_edit', false, { savedDescription: 'Old description' });
			await flushPromises();

			await wrapper.get('[data-testid="set-description"]').trigger('click');
			await wrapper.get('[data-testid="agent-channel-save-channel-config"]').trigger('click');
			await flushPromises();

			expect(mocks.saveDescription).toHaveBeenCalledWith('New description');
			expect(mocks.connect).not.toHaveBeenCalled();
			expect(wrapper.emitted('channel-connected')).toBeUndefined();
			expect(wrapper.emitted('agent-changed')).toHaveLength(1);
			expect(wrapper.emitted('update:open')).toEqual([[false]]);
		});

		it('disconnects with an empty credential from the edit view', async () => {
			statuses.value.n8n_chat = 'connected';
			const wrapper = mountModal('n8n_chat_edit', false, { savedDescription: '' });
			await flushPromises();

			await wrapper.get('[data-testid="agent-channel-remove-channel"]').trigger('click');
			await flushPromises();

			expect(mocks.disconnect).toHaveBeenCalledWith('n8n_chat', '', {
				deleteExternalResource: undefined,
			});
			expect(wrapper.emitted('update:open')).toEqual([[false]]);
		});
	});
});

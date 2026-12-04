import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { fireEvent, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { AgentConfigValidationIssue } from '@n8n/api-types';

import * as credentialsApi from '@/features/credentials/credentials.api';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';

import AgentTriggersSection from '../components/AgentTriggersSection.vue';
import AgentChipButton from '../components/AgentChipButton.vue';
import { fileAccessJustApproved } from '../channels/teams/fileAccessConsent';

enableAutoUnmount(afterEach);

vi.mock('@/features/credentials/credentials.api');
vi.mock('@/features/credentials/credentials.ee.api');

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({
		restApiContext: { baseUrl: 'http://localhost:5678', sessionId: 'test-session' },
		baseUrl: 'http://localhost:5678',
	}),
}));

vi.mock('@/app/stores/nodeTypes.store', () => ({
	useNodeTypesStore: () => ({
		getNodeType: vi.fn(),
		getNodeVersions: vi.fn(() => []),
	}),
}));

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({
		isEnterpriseFeatureEnabled: { sharing: true },
	}),
}));

const modelCredential = mock<ICredentialsResponse>({
	id: 'model-credential',
	name: 'Model credential',
	type: 'openAiApi',
});

const { catalogItems, routeQuery, routerReplace } = vi.hoisted(function createRouteState() {
	return {
		catalogItems: { value: [] as Array<{ type: string; label: string; icon: string }> },
		routeQuery: { value: {} as Record<string, string> },
		routerReplace: vi.fn(),
	};
});

vi.mock('../composables/useAgentIntegrationsCatalog', () => ({
	useAgentIntegrationsCatalog: () => ({
		catalog: catalogItems,
		ensureLoaded: vi.fn(async () => catalogItems.value),
	}),
}));

vi.mock('vue-router', () => ({
	useRoute: () => ({ query: routeQuery.value }),
	useRouter: () => ({ replace: routerReplace }),
}));

const { fetchStatusSpy, connectSpy, disconnectSpy, loadRuntimeSpy, showErrorSpy, showMessageSpy } =
	vi.hoisted(function createStatusSpy() {
		return {
			fetchStatusSpy: vi.fn().mockResolvedValue(undefined),
			connectSpy: vi.fn().mockResolvedValue(undefined),
			disconnectSpy: vi.fn(),
			loadRuntimeSpy: vi.fn(),
			showErrorSpy: vi.fn(),
			showMessageSpy: vi.fn(),
		};
	});

const connectedCredentials = ref<Record<string, string>>({});
const configured = ref<Record<string, boolean>>({});
const integrationSettings = ref<Record<string, unknown>>({});
const managedCredential = ref(false);

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorSpy, showMessage: showMessageSpy }),
}));

vi.mock('../channels/slack/useSlackChannelRuntime', async (importOriginal) => ({
	...(await importOriginal<typeof import('../channels/slack/useSlackChannelRuntime')>()),
	useSlackChannelRuntime: () => ({
		load: loadRuntimeSpy,
		loading: ref(false),
		setup: ref({}),
		isManagedCredential: () => managedCredential.value,
	}),
}));

vi.mock('../composables/useAgentIntegrationStatus', function mockIntegrationStatus() {
	return {
		useAgentIntegrationStatus: function useAgentIntegrationStatus() {
			return {
				connectedCredentials,
				integrationSettings,
				fetchStatus: fetchStatusSpy,
				connect: connectSpy,
				disconnect: disconnectSpy,
				loadingMap: ref({}),
				runtimeErrors: ref({}),
				hasRuntimeError: () => false,
				isConnected: (type: string) => configured.value[type] ?? false,
				isConfigured: (type: string) => configured.value[type] ?? false,
			};
		},
	};
});

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

const reloadTasksSpy = vi.hoisted(() => vi.fn());

const n8nChatFlag = vi.hoisted(() => ({ value: false }));
const triggerRedesignFlag = vi.hoisted(() => ({ value: false }));
vi.mock('../composables/useAgentTriggerRedesignFlag', async () => {
	const { computed } = await import('vue');
	return {
		useAgentTriggerRedesignFlag: () => computed(() => triggerRedesignFlag.value),
	};
});
vi.mock('../composables/useAgentsN8nChatFlag', () => ({
	useAgentsN8nChatFlag: () => n8nChatFlag,
}));

const { whatsAppMetaStatus, useWhatsAppMetaStatusSpy, refreshWhatsAppMetaStatusSpy } = vi.hoisted(
	() => ({
		whatsAppMetaStatus: {
			value: null as { state: string; displayName?: string; displayPhoneNumber?: string } | null,
		},
		useWhatsAppMetaStatusSpy: vi.fn(),
		refreshWhatsAppMetaStatusSpy: vi.fn(),
	}),
);

vi.mock('../channels/whatsapp/useWhatsAppMetaStatus', () => ({
	useWhatsAppMetaStatus: (...args: unknown[]) => {
		useWhatsAppMetaStatusSpy(...args);
		return { status: whatsAppMetaStatus, refresh: refreshWhatsAppMetaStatusSpy };
	},
}));

vi.mock('../components/AgentChannelModal.vue', () => ({
	default: {
		name: 'AgentChannelModal',
		props: ['simpleSetup', 'isPublished', 'view', 'savedDescription', 'saveDescription', 'task'],
		template:
			'<div data-testid="agent-channel-modal-stub" :data-simple-setup="simpleSetup" :data-is-published="isPublished" :data-view="view" :data-saved-description="savedDescription" />',
	},
}));

function mountSection(
	simpleChannelSetup?: boolean,
	isPublished = false,
	extraProps: Record<string, unknown> = {},
) {
	return mount(AgentTriggersSection, {
		attachTo: document.body,
		props: {
			connectedTriggers: [],
			projectId: 'project-id',
			agentId: 'agent-id',
			simpleChannelSetup,
			isPublished,
			...extraProps,
		},
		global: {
			stubs: {
				N8nIcon: { template: '<span />' },
				N8nText: { template: '<span><slot /></span>' },
				AgentSchedulesRow: {
					name: 'AgentSchedulesRow',
					props: ['ensureAgentPersisted', 'hideAdd'],
					template: '<div />',
				},
				AgentTriggersList: {
					name: 'AgentTriggersList',
					props: ['channels', 'ensureAgentPersisted'],
					emits: ['add-channel', 'open-channel', 'open-task', 'toggle-channel'],
					methods: { reloadTasks: reloadTasksSpy },
					template:
						'<div data-testid="agent-triggers-list-stub"><button data-testid="agent-triggers-add-trigger" /><button data-testid="add-trigger-item-channel" @click="$emit(\'add-channel\')" /></div>',
				},
				N8nDropdownMenu: {
					name: 'N8nDropdownMenu',
					props: ['items'],
					emits: ['select'],
					template:
						'<div><slot name="trigger" /><button v-for="item in items" :key="item.id" :data-testid="\'add-trigger-item-\' + item.id" @click="$emit(\'select\', item.id)">{{ item.label }}</button></div>',
				},
			},
		},
	});
}

/** Opens the channel modal with the add button that the active flag state shows. */
async function openAddChannel(wrapper: ReturnType<typeof mountSection>) {
	const testId = triggerRedesignFlag.value
		? 'add-trigger-item-channel'
		: 'agent-channels-add-channel';
	await wrapper.find(`[data-testid="${testId}"]`).trigger('click');
}

describe('AgentTriggersSection', () => {
	beforeEach(function resetMocks() {
		vi.clearAllMocks();
		triggerRedesignFlag.value = false;
		setActivePinia(createPinia());
		vi.mocked(credentialsApi.getUsableCredentials).mockResolvedValue([]);
		connectedCredentials.value = {};
		configured.value = {};
		managedCredential.value = false;
		loadRuntimeSpy.mockResolvedValue(undefined);
		disconnectSpy.mockImplementation(async (type: string) => {
			configured.value[type] = false;
			delete connectedCredentials.value[type];
			return { status: 'disconnected' };
		});
		n8nChatFlag.value = false;
		catalogItems.value = [];
		routeQuery.value = {};
		whatsAppMetaStatus.value = null;
	});

	it('opens the Teams settings when Microsoft returns from the file access consent', async () => {
		catalogItems.value = [{ type: 'teams', label: 'Microsoft Teams', icon: 'teams' }];
		routeQuery.value = { state: 'teams-file-access', admin_consent: 'True', tenant: 't-1' };

		const wrapper = mountSection(undefined, true, { connectedTriggers: ['teams'] });
		await flushPromises();

		const modal = wrapper.find('[data-testid="agent-channel-modal-stub"]');
		expect(modal.attributes('data-view')).toBe('teams_edit');
		expect(routerReplace).toHaveBeenCalledWith({ query: {} });
		expect(fileAccessJustApproved.value).toBe(true);
	});

	it('opens the Teams settings before the agent config lists the channel', async () => {
		catalogItems.value = [{ type: 'teams', label: 'Microsoft Teams', icon: 'teams' }];
		routeQuery.value = { state: 'teams-file-access', admin_consent: 'True' };
		configured.value = { teams: true };

		const wrapper = mountSection(undefined, true, { connectedTriggers: [] });
		await flushPromises();

		const modal = wrapper.find('[data-testid="agent-channel-modal-stub"]');
		expect(modal.attributes('data-view')).toBe('teams_edit');
	});

	it('says so when the file access consent was not given', async () => {
		catalogItems.value = [{ type: 'teams', label: 'Microsoft Teams', icon: 'teams' }];
		routeQuery.value = {
			state: 'teams-file-access',
			error: 'access_denied',
			error_description: 'AADSTS65004: User declined to consent',
		};

		const wrapper = mountSection(undefined, true, { connectedTriggers: ['teams'] });
		await flushPromises();

		expect(wrapper.find('[data-testid="agent-channel-modal-stub"]').attributes('data-view')).toBe(
			'teams_edit',
		);
		expect(fileAccessJustApproved.value).toBe(false);
		expect(showMessageSpy).toHaveBeenCalledWith({
			type: 'error',
			title: 'agents.channels.teams.fileAccessConsentFailed',
		});
	});

	it('opens nothing on an ordinary visit', async () => {
		catalogItems.value = [{ type: 'teams', label: 'Microsoft Teams', icon: 'teams' }];

		const wrapper = mountSection(undefined, true, { connectedTriggers: ['teams'] });
		await flushPromises();

		expect(wrapper.find('[data-testid="agent-channel-modal-stub"]').exists()).toBe(false);
	});

	it.each([
		['missing_required', 'missingRequired'],
		['invalid_value', 'invalidValue'],
		['missing_credential', 'missingCredential'],
		['invalid_credential', 'invalidCredential'],
		['incompatible_credential', 'incompatibleCredential'],
		['missing_reference', 'missingReference'],
		['incompatible_reference', 'incompatibleReference'],
	] satisfies Array<[AgentConfigValidationIssue['code'], string]>)(
		'keeps the channel message for %s',
		async (code, key) => {
			const wrapper = mountSection(undefined, false, {
				connectedTriggers: ['slack'],
				validationIssues: [
					{ code, path: 'integrations.0', capability: { kind: 'channel', id: 'slack' } },
				],
			});
			await flushPromises();

			expect(wrapper.getComponent(AgentChipButton).props('invalidReasons')).toEqual([
				`agents.builder.validation.issue.${key}`,
			]);
		},
	);

	it.each(['credential-1', ''])(
		'disconnects a channel with credential %j and keeps the other channels',
		async (credentialId) => {
			connectedCredentials.value = { slack: credentialId };
			configured.value = { slack: true, telegram: true };
			const wrapper = mountSection(undefined, false, { connectedTriggers: ['slack', 'telegram'] });
			await flushPromises();

			await fireEvent.contextMenu(screen.getByRole('button', { name: 'slack' }));
			await userEvent.click(
				await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
			);
			await flushPromises();

			expect(disconnectSpy).toHaveBeenCalledWith('slack', credentialId, {
				deleteExternalResource: undefined,
			});
			expect(wrapper.emitted('update:connected-triggers')).toEqual([[['telegram']]]);
			expect(wrapper.emitted('trigger-removed')).toEqual([
				[{ triggerType: 'slack', triggers: ['telegram'] }],
			]);
			expect(wrapper.emitted('agent-changed')).toEqual([[]]);
			expect(wrapper.find('[data-testid="agent-channel-modal-stub"]').exists()).toBe(false);
		},
	);

	it.each([false, true])(
		'loads managed Slack state before confirming removal with delete app = %s',
		async (deleteApp) => {
			connectedCredentials.value = { slack: 'managed-credential' };
			configured.value = { slack: true };
			const pending = Promise.withResolvers<void>();
			loadRuntimeSpy.mockImplementation(async () => {
				await pending.promise;
				managedCredential.value = true;
			});
			const wrapper = mountSection(undefined, true, { connectedTriggers: ['slack'] });
			await flushPromises();

			await fireEvent.contextMenu(screen.getByRole('button', { name: 'slack' }));
			await userEvent.click(
				await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
			);
			expect(disconnectSpy).not.toHaveBeenCalled();
			expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
			pending.resolve();
			await screen.findByRole('dialog');

			if (!deleteApp) {
				await userEvent.click(screen.getByRole('button', { name: 'generic.cancel' }));
				expect(disconnectSpy).not.toHaveBeenCalled();
				await fireEvent.contextMenu(screen.getByRole('button', { name: 'slack' }));
				await userEvent.click(
					await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
				);
				await screen.findByRole('dialog');
				await userEvent.click(screen.getByRole('checkbox'));
			}

			await userEvent.click(
				screen.getByRole('button', { name: 'agents.channels.slack.managed.remove.confirm' }),
			);
			await flushPromises();
			expect(disconnectSpy).toHaveBeenCalledExactlyOnceWith('slack', 'managed-credential', {
				deleteExternalResource: deleteApp,
			});
			expect(wrapper.emitted('update:connected-triggers')).toEqual([[[]]]);
		},
	);

	it('keeps a channel after a failed removal and permits a retry', async () => {
		configured.value = { slack: true };
		const error = new Error('Request failed');
		disconnectSpy.mockRejectedValueOnce(error);
		const wrapper = mountSection(undefined, false, { connectedTriggers: ['slack'] });
		await flushPromises();
		await fireEvent.contextMenu(screen.getByRole('button', { name: 'slack' }));
		await userEvent.click(
			await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
		);
		await flushPromises();

		expect(wrapper.emitted('update:connected-triggers')).toBeUndefined();
		expect(wrapper.emitted('trigger-removed')).toBeUndefined();
		expect(screen.getByRole('button', { name: 'slack' })).toBeEnabled();
		expect(showErrorSpy).toHaveBeenCalledWith(error, 'agents.channels.modal.removeChannelError');

		await fireEvent.contextMenu(screen.getByRole('button', { name: 'slack' }));
		await userEvent.click(
			await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
		);
		await flushPromises();
		expect(wrapper.emitted('update:connected-triggers')).toEqual([[[]]]);
	});

	it.each([{ disabled: true }, { agentId: 'another-agent' }])(
		'cancels removal after the host changes to %j while loading',
		async (updates) => {
			const pending = Promise.withResolvers<void>();
			loadRuntimeSpy.mockReturnValueOnce(pending.promise);
			const wrapper = mountSection(undefined, false, { connectedTriggers: ['slack'] });
			await flushPromises();
			await fireEvent.contextMenu(screen.getByRole('button', { name: 'slack' }));
			await userEvent.click(
				await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
			);
			await wrapper.setProps(updates);
			pending.resolve();
			await flushPromises();
			expect(disconnectSpy).not.toHaveBeenCalled();
			expect(wrapper.emitted('agent-changed')).toBeUndefined();
		},
	);

	it('blocks duplicate disconnects and ignores completion after an agent switch', async () => {
		const pending = Promise.withResolvers<{ status: string }>();
		disconnectSpy.mockReturnValueOnce(pending.promise);
		const wrapper = mountSection(undefined, false, { connectedTriggers: ['slack'] });
		await flushPromises();
		const chip = screen.getByRole('button', { name: 'slack' });
		await fireEvent.contextMenu(chip);
		await userEvent.click(
			await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
		);
		await fireEvent.contextMenu(chip);
		expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
		expect(disconnectSpy).toHaveBeenCalledTimes(1);
		await wrapper.setProps({ agentId: 'another-agent' });
		pending.resolve({ status: 'disconnected' });
		await flushPromises();
		expect(wrapper.emitted('agent-changed')).toBeUndefined();
	});

	it('preserves model credentials during channel refresh on mount and remount', async () => {
		const credentialsStore = useCredentialsStore();
		credentialsStore.setCredentials([modelCredential]);

		for (const phase of ['mount', 'remount']) {
			const pendingCredentials = Promise.withResolvers<ICredentialsResponse[]>();
			vi.mocked(credentialsApi.getUsableCredentials).mockReturnValueOnce(
				pendingCredentials.promise,
			);
			const wrapper = mountSection();
			await flushPromises();

			expect(credentialsApi.getUsableCredentials).toHaveBeenLastCalledWith(expect.anything(), {
				projectId: 'project-id',
				forAgent: true,
			});
			expect(credentialsStore.getCredentialById(modelCredential.id), phase).toEqual(
				modelCredential,
			);

			pendingCredentials.resolve([modelCredential]);
			await flushPromises();

			expect(credentialsStore.getCredentialById(modelCredential.id)).toEqual(modelCredential);
			wrapper.unmount();
		}
	});

	it('preserves model credentials when the channel credential refresh fails', async () => {
		const credentialsStore = useCredentialsStore();
		credentialsStore.setCredentials([modelCredential]);
		vi.mocked(credentialsApi.getUsableCredentials).mockRejectedValueOnce(
			new Error('Credential refresh failed'),
		);
		const wrapper = mountSection();
		await flushPromises();

		expect(credentialsStore.getCredentialById(modelCredential.id)).toEqual(modelCredential);
		wrapper.unmount();
	});

	it('removes a missing credential only after the channel credential refresh completes', async () => {
		const credentialsStore = useCredentialsStore();
		credentialsStore.setCredentials([modelCredential]);
		const pendingCredentials = Promise.withResolvers<ICredentialsResponse[]>();
		vi.mocked(credentialsApi.getUsableCredentials).mockReturnValueOnce(pendingCredentials.promise);
		const wrapper = mountSection();
		await flushPromises();

		expect(credentialsStore.getCredentialById(modelCredential.id)).toEqual(modelCredential);

		pendingCredentials.resolve([]);
		await flushPromises();

		expect(credentialsStore.getCredentialById(modelCredential.id)).toBeUndefined();
		wrapper.unmount();
	});

	it('forwards persistence to the schedules row', async function forwardPersistenceToSchedules() {
		const ensureAgentPersisted = vi.fn().mockResolvedValue(undefined);
		const wrapper = mountSection(undefined, false, {
			agentUnsaved: true,
			ensureAgentPersisted,
		});
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentSchedulesRow' }).props('ensureAgentPersisted')).toBe(
			ensureAgentPersisted,
		);
		expect(ensureAgentPersisted).not.toHaveBeenCalled();
	});

	it('loads channel status after same-ID persistence', async function loadPersistedStatus() {
		const wrapper = mountSection(undefined, false, { agentUnsaved: true });
		await flushPromises();

		expect(fetchStatusSpy).not.toHaveBeenCalled();

		await wrapper.setProps({ agentUnsaved: false });
		await flushPromises();

		expect(fetchStatusSpy).toHaveBeenCalledExactlyOnceWith([]);
	});

	describe('add trigger menu', () => {
		beforeEach(function enableTriggerRedesign() {
			triggerRedesignFlag.value = true;
		});

		it('shows the triggers list and hides the chip rows', () => {
			const ensurePersistedStub = vi.fn().mockResolvedValue(undefined);
			const wrapper = mountSection(undefined, false, { ensureAgentPersisted: ensurePersistedStub });

			const list = wrapper.findComponent({ name: 'AgentTriggersList' });
			expect(list.exists()).toBe(true);
			expect(list.props('ensureAgentPersisted')).toBe(ensurePersistedStub);
			expect(wrapper.findComponent({ name: 'AgentSchedulesRow' }).exists()).toBe(false);
			expect(wrapper.find('[data-testid="agent-channels-add-channel"]').exists()).toBe(false);
		});

		it('opens the channel modal when "Add channel" is selected', async () => {
			const wrapper = mountSection();

			await openAddChannel(wrapper);
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-channel-modal-stub"]').exists()).toBe(true);
		});

		it('opens the task in the modal and reloads the list after save', async () => {
			const task = { id: 'task-1', name: 'Daily summary', enabled: true };
			const wrapper = mountSection();

			wrapper.findComponent({ name: 'AgentTriggersList' }).vm.$emit('open-task', task);
			await flushPromises();

			const modal = wrapper.findComponent({ name: 'AgentChannelModal' });
			expect(modal.props('view')).toBe('schedule_edit');
			expect(modal.props('task')).toEqual(task);
			expect(reloadTasksSpy).not.toHaveBeenCalled();

			modal.vm.$emit('tasks-changed');
			await flushPromises();

			expect(reloadTasksSpy).toHaveBeenCalledTimes(1);
			expect(wrapper.emitted('tasks-changed')).toHaveLength(1);
		});

		it('persists the agent and connects n8n Chat when its switch is turned on', async () => {
			n8nChatFlag.value = true;
			const ensurePersistedStub = vi.fn().mockResolvedValue(undefined);
			const wrapper = mountSection(undefined, false, {
				connectedTriggers: ['slack'],
				ensureAgentPersisted: ensurePersistedStub,
			});

			wrapper
				.findComponent({ name: 'AgentTriggersList' })
				.vm.$emit('toggle-channel', { type: 'n8n_chat', enabled: true });
			await flushPromises();

			expect(ensurePersistedStub).toHaveBeenCalledTimes(1);
			expect(connectSpy).toHaveBeenCalledWith('n8n_chat', '');
			expect(wrapper.emitted('agent-changed')).toHaveLength(1);
			expect(wrapper.emitted('trigger-added')).toEqual([
				[{ triggerType: 'n8n_chat', triggers: ['slack', 'n8n_chat'] }],
			]);
		});

		it('shows an error and does not add n8n Chat when connecting fails', async () => {
			n8nChatFlag.value = true;
			connectSpy.mockRejectedValueOnce(new Error('Connect failed'));
			const wrapper = mountSection();

			wrapper
				.findComponent({ name: 'AgentTriggersList' })
				.vm.$emit('toggle-channel', { type: 'n8n_chat', enabled: true });
			await flushPromises();

			expect(showErrorSpy).toHaveBeenCalledWith(
				expect.any(Error),
				'agents.channels.modal.saveChannelError',
			);
			expect(wrapper.emitted('trigger-added')).toBeUndefined();
		});

		it('ignores the switch for other channels', async () => {
			const wrapper = mountSection(undefined, false, { connectedTriggers: ['slack'] });

			wrapper
				.findComponent({ name: 'AgentTriggersList' })
				.vm.$emit('toggle-channel', { type: 'slack', enabled: true });
			await flushPromises();

			expect(connectSpy).not.toHaveBeenCalled();
			expect(wrapper.emitted('trigger-added')).toBeUndefined();
		});

		it('shows the row add buttons and no add trigger menu when the flag is off', () => {
			triggerRedesignFlag.value = false;
			const wrapper = mountSection();

			expect(wrapper.find('[data-testid="agent-triggers-add-trigger"]').exists()).toBe(false);
			expect(wrapper.find('[data-testid="agent-channels-add-channel"]').exists()).toBe(true);
			expect(wrapper.findComponent({ name: 'AgentSchedulesRow' }).props('hideAdd')).toBeFalsy();
		});
	});

	describe('simpleChannelSetup', () => {
		it('does not force simple setup on the channel modal by default', async () => {
			const wrapper = mountSection();

			await openAddChannel(wrapper);
			await flushPromises();

			const modal = wrapper.find('[data-testid="agent-channel-modal-stub"]');
			expect(modal.exists()).toBe(true);
			expect(modal.attributes('data-simple-setup')).toBe('false');
		});

		it('forwards simpleChannelSetup to the channel modal as simple-setup', async () => {
			const wrapper = mountSection(true);

			await openAddChannel(wrapper);
			await flushPromises();

			const modal = wrapper.find('[data-testid="agent-channel-modal-stub"]');
			expect(modal.exists()).toBe(true);
			expect(modal.attributes('data-simple-setup')).toBe('true');
		});
	});

	it('forwards publication state to the channel modal', async () => {
		const wrapper = mountSection(undefined, true);

		await openAddChannel(wrapper);
		await flushPromises();

		expect(
			wrapper.find('[data-testid="agent-channel-modal-stub"]').attributes('data-is-published'),
		).toBe('true');
	});

	describe('n8n Chat chip', () => {
		function findChip(wrapper: ReturnType<typeof mountSection>, label: string) {
			return wrapper.findAll('button').find((button) => button.text().includes(label));
		}

		it('renders a chip with the n8n Chat label and icon when the flag is on', async () => {
			n8nChatFlag.value = true;
			const wrapper = mountSection(undefined, false, { connectedTriggers: ['n8n_chat'] });
			await flushPromises();

			const chip = findChip(wrapper, 'agents.channels.n8nChat.label');
			expect(chip).toBeTruthy();
			expect(chip?.find('[icon="message-square"]').exists()).toBe(true);
		});

		it('hides the chip when the flag is off', async () => {
			n8nChatFlag.value = false;
			const wrapper = mountSection(undefined, false, { connectedTriggers: ['n8n_chat'] });
			await flushPromises();

			expect(findChip(wrapper, 'agents.channels.n8nChat.label')).toBeUndefined();
		});

		it.each([
			{ connectedTriggers: ['n8n_chat'], view: 'n8n_chat_edit' },
			{ connectedTriggers: [], view: 'n8n_chat_setup' },
		])('opens the modal on $view when clicked', async ({ connectedTriggers, view }) => {
			n8nChatFlag.value = true;
			const wrapper = mountSection(undefined, false, { connectedTriggers });
			await flushPromises();

			await findChip(wrapper, 'agents.channels.n8nChat.label')?.trigger('click');
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-channel-modal-stub"]').attributes('data-view')).toBe(
				view,
			);
			expect(wrapper.emitted('update:connected-triggers')).toBeUndefined();
		});

		it('reports n8n Chat as removed when the modal makes it unavailable', async () => {
			n8nChatFlag.value = true;
			const wrapper = mountSection(undefined, false, { connectedTriggers: ['n8n_chat', 'slack'] });
			await flushPromises();
			await findChip(wrapper, 'agents.channels.n8nChat.label')?.trigger('click');
			await flushPromises();

			wrapper
				.findComponent({ name: 'AgentChannelModal' })
				.vm.$emit('channel-disconnected', 'n8n_chat');

			expect(wrapper.emitted('update:connected-triggers')).toEqual([[['slack']]]);
			expect(wrapper.emitted('trigger-removed')).toEqual([
				[{ triggerType: 'n8n_chat', triggers: ['slack'] }],
			]);
		});

		it('shows the chip when n8n Chat is not a connected channel', async () => {
			n8nChatFlag.value = true;
			const wrapper = mountSection();
			await flushPromises();

			const chip = findChip(wrapper, 'agents.channels.n8nChat.label');
			expect(chip).toBeTruthy();
			expect(chip?.attributes('aria-description')).toBe('agents.builder.capabilities.deactivated');
		});

		it('puts n8n Chat first, before connected channels', async () => {
			n8nChatFlag.value = true;
			const wrapper = mountSection(undefined, false, { connectedTriggers: ['slack', 'n8n_chat'] });
			await flushPromises();

			expect(wrapper.findAll('button')[0].text()).toContain('agents.channels.n8nChat.label');
		});

		it('shows the suggested channels while only n8n Chat is configured', async () => {
			const wrapper = mountSection(undefined, false, { connectedTriggers: ['n8n_chat'] });
			await flushPromises();

			const suggestions = wrapper.get('[data-testid="agent-triggers-suggested-channels"]');
			expect(
				suggestions.find('[aria-label="agents.builder.triggers.suggestions.slack"]').exists(),
			).toBe(true);
			expect(
				suggestions.find('[aria-label="agents.builder.triggers.suggestions.telegram"]').exists(),
			).toBe(true);
			expect(
				suggestions.find('[aria-label="agents.builder.triggers.suggestions.discord"]').exists(),
			).toBe(true);
		});

		it('hides the suggested channels once another channel is connected', async () => {
			const wrapper = mountSection(undefined, false, { connectedTriggers: ['n8n_chat', 'slack'] });
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-triggers-suggested-channels"]').exists()).toBe(
				false,
			);
		});

		it('treats n8n Chat as connected when its status is configured', async () => {
			n8nChatFlag.value = true;
			configured.value = { n8n_chat: true };
			const wrapper = mountSection();
			await flushPromises();

			const chip = findChip(wrapper, 'agents.channels.n8nChat.label');
			expect(chip?.attributes('aria-description')).toBeUndefined();
			await chip?.trigger('click');
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-channel-modal-stub"]').attributes('data-view')).toBe(
				'n8n_chat_edit',
			);
		});

		it('forwards savedDescription to the channel modal', async () => {
			n8nChatFlag.value = true;
			const wrapper = mountSection(undefined, false, {
				connectedTriggers: ['n8n_chat'],
				savedDescription: 'Handles support tickets',
			});
			await flushPromises();

			await openAddChannel(wrapper);
			await flushPromises();

			expect(
				wrapper
					.find('[data-testid="agent-channel-modal-stub"]')
					.attributes('data-saved-description'),
			).toBe('Handles support tickets');
		});
	});

	describe('API chip and authentication', () => {
		function mountWebhook(settings?: { authentication: string }) {
			catalogItems.value = [{ type: 'webhook', label: 'API', icon: 'webhook' }];
			configured.value = { webhook: true };
			connectedCredentials.value = {};
			integrationSettings.value = { webhook: settings };
			return mountSection(undefined, true, { connectedTriggers: ['webhook'] });
		}

		const chip = (wrapper: ReturnType<typeof mountSection>) =>
			wrapper.findComponent({ name: 'AgentChipButton' });

		afterEach(() => {
			integrationSettings.value = {};
		});

		it('shows the amber warning when authentication is none', async () => {
			const wrapper = mountWebhook({ authentication: 'none' });
			await flushPromises();

			expect(chip(wrapper).props('warning')).toBe(true);
			expect(chip(wrapper).props('warningReasons')).toEqual([
				'agents.channels.webhook.authentication.noneNotice',
			]);
			expect(chip(wrapper).props('invalid')).toBe(false);
			expect(wrapper.find('[data-testid="agent-chip-warning-icon"]').exists()).toBe(true);
		});

		it.each([{ authentication: 'headerAuth' }, { authentication: 'jwtAuth' }, undefined])(
			'shows no warning for %j',
			async (settings) => {
				const wrapper = mountWebhook(settings);
				await flushPromises();

				expect(chip(wrapper).props('warning')).toBe(false);
				expect(wrapper.find('[data-testid="agent-chip-warning-icon"]').exists()).toBe(false);
			},
		);
	});

	describe('WhatsApp chip and Meta review status', () => {
		function mountWhatsApp() {
			catalogItems.value = [{ type: 'whatsapp', label: 'WhatsApp', icon: 'whatsapp' }];
			configured.value = { whatsapp: true };
			connectedCredentials.value = { whatsapp: 'cred-1' };
			return mountSection(undefined, true, { connectedTriggers: ['whatsapp'] });
		}

		const chip = (wrapper: ReturnType<typeof mountSection>) =>
			wrapper.findComponent({ name: 'AgentChipButton' });

		it.each([null, { state: 'connected' }, { state: 'unknown' }])(
			'shows no icon for %j',
			async (status) => {
				whatsAppMetaStatus.value = status;

				const wrapper = mountWhatsApp();
				await flushPromises();

				expect(chip(wrapper).props('warning')).toBe(false);
				expect(chip(wrapper).props('invalid')).toBe(false);
				expect(wrapper.find('[data-testid="agent-chip-warning-icon"]').exists()).toBe(false);
				expect(wrapper.find('[data-testid="agent-chip-invalid-icon"]').exists()).toBe(false);
			},
		);

		it.each([
			['numberPending', 'agents.channels.whatsapp.meta.numberPending.title'],
			['dailyLimit', 'agents.channels.whatsapp.meta.dailyLimit.title'],
			['nameInReviewBlocked', 'agents.channels.whatsapp.meta.nameInReview.title'],
			['nameInReview', 'agents.channels.whatsapp.meta.nameInReview.title'],
			['nameDeclined', 'agents.channels.whatsapp.meta.nameDeclined.title'],
			['businessNotVerified', 'agents.channels.whatsapp.meta.businessNotVerified.title'],
			['businessInReview', 'agents.channels.whatsapp.meta.businessInReview.title'],
		])('shows the amber warning with the headline for %s', async (state, headline) => {
			whatsAppMetaStatus.value = {
				state,
				displayName: 'Acme Support',
				displayPhoneNumber: '+1 555-184-1090',
			};

			const wrapper = mountWhatsApp();
			await flushPromises();

			expect(chip(wrapper).props('warning')).toBe(true);
			expect(chip(wrapper).props('warningReasons')).toEqual([headline]);
			expect(chip(wrapper).props('invalid')).toBe(false);
			const icon = wrapper.get('[data-testid="agent-chip-warning-icon"]');
			expect(icon.attributes('icon')).toBe('triangle-alert');
		});

		it('shows the red cross with the headline when a declined name blocks sending', async () => {
			whatsAppMetaStatus.value = { state: 'nameDeclinedBlocked', displayName: 'Acme Support' };

			const wrapper = mountWhatsApp();
			await flushPromises();

			expect(chip(wrapper).props('invalid')).toBe(true);
			expect(chip(wrapper).props('invalidIcon')).toBe('circle-x');
			expect(chip(wrapper).props('invalidReasons')).toEqual([
				'agents.channels.whatsapp.meta.nameDeclined.title',
			]);
			expect(chip(wrapper).props('warning')).toBe(false);
			const icon = wrapper.get('[data-testid="agent-chip-invalid-icon"]');
			expect(icon.attributes('icon')).toBe('circle-x');
		});

		it('words the tooltip without a gap when Meta gives no number or name', async () => {
			whatsAppMetaStatus.value = { state: 'dailyLimit' };

			const wrapper = mountWhatsApp();
			await flushPromises();

			expect(chip(wrapper).props('warningReasons')).toEqual([
				'agents.channels.whatsapp.meta.dailyLimit.titleNoNumber',
			]);
		});

		it('keeps the triangle for other errors on the chip', async () => {
			whatsAppMetaStatus.value = { state: 'dailyLimit' };

			const wrapper = mountWhatsApp();
			await flushPromises();

			expect(chip(wrapper).props('invalidIcon')).toBeUndefined();
		});

		it('reads the status once, for the connected credential, without polling', async () => {
			mountWhatsApp();
			await flushPromises();

			const [project, agent, credential, options] = useWhatsAppMetaStatusSpy.mock.calls.at(-1)!;
			expect([project.value, agent.value, credential.value]).toEqual([
				'project-id',
				'agent-id',
				'cred-1',
			]);
			expect(options).toEqual({ poll: false });
		});

		it('does not ask for a status when WhatsApp is not connected', async () => {
			catalogItems.value = [{ type: 'whatsapp', label: 'WhatsApp', icon: 'whatsapp' }];
			connectedCredentials.value = { whatsapp: 'cred-1' };

			mountSection(undefined, true, { connectedTriggers: [] });
			await flushPromises();

			const credential = useWhatsAppMetaStatusSpy.mock.calls.at(-1)![2];
			expect(credential.value).toBeUndefined();
		});

		it('reads the status again when the channel modal closes', async () => {
			const wrapper = mountWhatsApp();
			await flushPromises();
			await chip(wrapper).trigger('click');
			await flushPromises();
			expect(refreshWhatsAppMetaStatusSpy).not.toHaveBeenCalled();

			wrapper.findComponent({ name: 'AgentChannelModal' }).vm.$emit('update:open', false);
			await flushPromises();

			expect(refreshWhatsAppMetaStatusSpy).toHaveBeenCalledTimes(1);
		});

		it('does not read the status again just because the modal opened', async () => {
			const wrapper = mountWhatsApp();
			await flushPromises();

			await chip(wrapper).trigger('click');
			await flushPromises();

			expect(refreshWhatsAppMetaStatusSpy).not.toHaveBeenCalled();
		});
	});
});

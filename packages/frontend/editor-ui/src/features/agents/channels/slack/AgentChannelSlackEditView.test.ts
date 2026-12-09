import { createTestingPinia } from '@pinia/testing';
import { within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { mount } from '@vue/test-utils';
import { nextTick, ref } from 'vue';

import { getAgentSlackAccessOptions } from '@/features/agents/composables/useAgentApi';
import type { AgentChannelViewProps } from '../types';
import AgentChannelSlackEditView from './AgentChannelSlackEditView.vue';
import type { SlackChannelRuntime } from './useSlackChannelRuntime';

vi.unmock('reka-ui');
vi.mock('@/features/agents/composables/useAgentApi', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/features/agents/composables/useAgentApi')>()),
	getAgentSlackAccessOptions: vi.fn(),
}));

function mountForm(overrides: Partial<AgentChannelViewProps> = {}, managed = false) {
	const runtime = {
		loading: ref(false),
		settingsLoading: ref(false),
		settings: ref(null),
		settingsError: ref(false),
		settingsSaveError: ref(null),
		isManagedCredential: () => managed,
		saveSettings: vi.fn(),
	} as unknown as SlackChannelRuntime;
	const wrapper = mount(AgentChannelSlackEditView, {
		props: {
			modelValue: 'slack-credential',
			mode: 'edit',
			integration: {
				type: 'slack',
				label: 'Slack',
				icon: 'slack',
				credentialTypes: ['slackApi'],
			},
			credentials: [],
			credentialPermissions: { create: true },
			credentialsLoading: false,
			loading: false,
			connected: true,
			connectedDescription: '',
			errorMessage: '',
			errorIsConflict: false,
			isPublished: true,
			agentName: 'Agent',
			projectId: 'project-1',
			agentId: 'agent-1',
			forceNewCredential: false,
			simpleSetup: false,
			...overrides,
			runtime,
		},
		global: {
			plugins: [createTestingPinia({ createSpy: vi.fn })],
			stubs: {
				AgentIntegrationCredentialConnection: true,
				AgentChannelSlackManagedSettings: true,
			},
		},
	});
	return { wrapper, runtime };
}

const switchSelector = '[data-testid="slack-only-respond-when-mentioned"]';

describe('AgentChannelSlackEditView', () => {
	it('loads channels and users on open and adds both from one menu session', async () => {
		vi.mocked(getAgentSlackAccessOptions).mockResolvedValue({
			options: [
				{ id: 'C1', kind: 'channel', name: '#general' },
				{ id: 'U1', kind: 'user', name: 'Alex' },
			],
		});
		const { wrapper } = mountForm({ savedCredentialId: 'slack-credential' });
		const view = within(wrapper.element);
		const trigger = view.getByRole('button', { name: 'Who can chat with this agent' });
		expect(trigger).toHaveTextContent('Anyone');
		expect(wrapper.vm.currentSettings).toBeUndefined();
		expect(getAgentSlackAccessOptions).not.toHaveBeenCalled();
		await userEvent.click(trigger);
		await userEvent.click(await view.findByRole('button', { name: 'general', exact: true }));
		await userEvent.click(view.getByRole('button', { name: 'Alex', exact: true }));

		expect(trigger).toHaveTextContent('Selected channels and users');
		expect(trigger).toHaveAttribute('aria-expanded', 'true');
		const pills = wrapper.findAll('[data-testid="slack-chat-access-pill"]');
		expect(pills.map((pill) => pill.text())).toEqual(['general', 'Alex']);
		expect(wrapper.vm.currentSettings).toEqual({
			messagingExperience: 'assistant',
			chatAllowlist: [
				{ id: 'C1', kind: 'conversation', name: '#general' },
				{ id: 'U1', kind: 'identity', name: 'Alex' },
			],
		});

		await userEvent.click(view.getByRole('button', { name: 'Remove general' }));
		await userEvent.click(view.getByRole('button', { name: 'Remove Alex' }));
		expect(wrapper.vm.currentSettings).toEqual({
			messagingExperience: 'assistant',
			chatAllowlist: [],
		});
		expect(wrapper.text()).not.toContain('No one can chat');

		if (trigger.getAttribute('aria-expanded') === 'false') await userEvent.click(trigger);
		await userEvent.click(await view.findByRole('button', { name: 'Anyone', exact: true }));
		expect(wrapper.vm.currentSettings).toBeUndefined();
		wrapper.unmount();
	});

	it('resets the allowlist to empty and prompts to save when switching Slack credentials while restricted', async () => {
		const savedSettings = {
			messagingExperience: 'agent' as const,
			chatAllowlist: [{ id: 'C1', kind: 'conversation' as const, name: '#general' }],
		};
		const { wrapper } = mountForm({
			savedCredentialId: 'slack-credential',
			savedSettings,
		});
		expect(wrapper.vm.currentSettings).toEqual(savedSettings);

		await wrapper.setProps({ modelValue: 'new-slack-credential' });

		expect(wrapper.find('[data-testid="slack-chat-access"]').exists()).toBe(false);
		expect(wrapper.get('#slack-chat-access-picker').element).toBeDisabled();
		expect(wrapper.text()).toContain('Save the Slack credential to choose channels and users');
		expect(wrapper.vm.currentSettings).toEqual({
			messagingExperience: 'agent',
			chatAllowlist: [],
		});
	});
	it('exposes managed settings save activity as loading', async () => {
		const { wrapper, runtime } = mountForm({}, true);
		expect(wrapper.vm.loading).toBe(false);

		runtime.settingsLoading.value = true;
		await nextTick();

		expect(wrapper.vm.loading).toBe(true);
		expect(wrapper.get(switchSelector).attributes('disabled')).toBeDefined();
	});

	it.each([false, true])(
		'exposes the reply setting for a managed connection: %s',
		async (managed) => {
			const { wrapper } = mountForm({}, managed);
			expect(wrapper.get(switchSelector).attributes('aria-label')).toBe(
				'Reply only when @mentioned',
			);
			expect(wrapper.get(switchSelector).attributes('aria-checked')).toBe('false');
			expect(wrapper.vm.currentSettings).toBeUndefined();

			await wrapper.get(switchSelector).trigger('click');

			expect(wrapper.vm.currentSettings).toEqual({
				messagingExperience: 'assistant',
				onlyRespondWhenMentioned: true,
			});
		},
	);

	it('loads the saved choice and preserves the other Slack settings', async () => {
		const savedSettings = {
			messagingExperience: 'agent' as const,
			sessionIdleTimeoutMinutes: 30,
			onlyRespondWhenMentioned: true,
		};
		const { wrapper } = mountForm({ savedSettings });
		expect(wrapper.get(switchSelector).attributes('aria-checked')).toBe('true');

		await wrapper.get(switchSelector).trigger('click');

		expect(wrapper.vm.currentSettings).toEqual({
			...savedSettings,
			onlyRespondWhenMentioned: false,
		});
	});

	it('does not change legacy settings until the user changes the option', async () => {
		const savedSettings = { messagingExperience: 'assistant' as const };
		const { wrapper } = mountForm({ savedSettings });
		expect(wrapper.vm.currentSettings).toEqual(savedSettings);

		await wrapper.get(switchSelector).trigger('click');
		await wrapper.get(switchSelector).trigger('click');

		expect(wrapper.vm.currentSettings).toEqual(savedSettings);
	});

	it('discards local edits when the settings view is reopened', async () => {
		const { wrapper } = mountForm();
		await wrapper.get(switchSelector).trigger('click');
		wrapper.unmount();

		const reopened = mountForm();
		expect(reopened.wrapper.get(switchSelector).attributes('aria-checked')).toBe('false');
		expect(reopened.wrapper.vm.currentSettings).toBeUndefined();
	});

	it('disables the reply setting for read-only access', () => {
		const { wrapper } = mountForm({ disabled: true });
		expect(wrapper.get(switchSelector).attributes('disabled')).toBeDefined();
	});
});

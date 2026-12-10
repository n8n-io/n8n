import { ResponseError } from '@n8n/rest-api-client';
import { createTestingPinia } from '@pinia/testing';
import { within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { enableAutoUnmount, mount } from '@vue/test-utils';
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

enableAutoUnmount(afterEach);

function mountForm(
	overrides: Partial<AgentChannelViewProps> = {},
	managed = false,
	attachTo?: HTMLElement,
) {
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
		attachTo,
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
		const { wrapper } = mountForm({ savedCredentialId: 'slack-credential' }, false, document.body);
		const view = within(wrapper.element);
		const trigger = view.getByRole('button', { name: 'Who can chat with this agent' });
		expect(trigger).toHaveTextContent('Anyone');
		expect(wrapper.vm.currentSettings).toBeUndefined();
		expect(getAgentSlackAccessOptions).not.toHaveBeenCalled();
		await userEvent.click(trigger);
		const general = await view.findByRole('option', { name: 'general' });
		const search = view.getByRole('textbox', { name: 'Search' });
		await userEvent.click(search);
		await userEvent.tab();
		await userEvent.keyboard('{End}');
		expect(general).toHaveFocus();
		await userEvent.keyboard('{Enter}');
		expect(search).toHaveFocus();
		await userEvent.tab();
		await userEvent.keyboard('{End}');
		expect(view.getByRole('option', { name: 'Alex' })).toHaveFocus();
		await userEvent.keyboard('{Enter}');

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
		expect(trigger).toHaveTextContent('Selected channels and users');
		await userEvent.click(view.getByRole('button', { name: 'Remove Alex' }));
		expect(trigger).toHaveTextContent('Anyone');
		expect(wrapper.vm.currentSettings).toBeUndefined();
		wrapper.unmount();
	});

	it.each([
		[429, 'Slack temporarily limited requests. Wait a moment, then retry.'],
		[
			403,
			'Couldn’t load Slack channels and users. Check the Slack credential permissions or try again.',
		],
	])(
		'shows recovery for Slack search HTTP %s and retries the same query',
		async (status, message) => {
			vi.mocked(getAgentSlackAccessOptions)
				.mockReset()
				.mockResolvedValueOnce({ options: [{ id: 'U1', kind: 'user', name: 'Alex' }] })
				.mockRejectedValueOnce(new ResponseError('Slack lookup failed', { httpStatusCode: status }))
				.mockResolvedValueOnce({ options: [{ id: 'U2', kind: 'user', name: 'Sam' }] });
			const { wrapper } = mountForm(
				{ savedCredentialId: 'slack-credential' },
				false,
				document.body,
			);
			const view = within(wrapper.element);
			await userEvent.click(view.getByRole('button', { name: 'Who can chat with this agent' }));
			await view.findByRole('option', { name: 'Alex' });
			await userEvent.type(view.getByRole('textbox', { name: 'Search' }), 'Sam');

			await view.findByText(message);
			await userEvent.click(view.getByRole('button', { name: 'Retry' }));
			expect(await view.findByRole('option', { name: 'Sam' })).toBeVisible();
			expect(view.queryByText(message)).not.toBeInTheDocument();
			expect(getAgentSlackAccessOptions).toHaveBeenLastCalledWith(
				expect.anything(),
				'project-1',
				'agent-1',
				{ credentialId: 'slack-credential', query: 'Sam', cursor: undefined },
			);
			wrapper.unmount();
		},
	);

	it('loads the next page when the first page contains only selected Slack recipients', async () => {
		vi.mocked(getAgentSlackAccessOptions)
			.mockResolvedValueOnce({
				options: [{ id: 'C1', kind: 'channel', name: '#finance' }],
				nextCursor: 'page-2',
			})
			.mockResolvedValueOnce({ options: [{ id: 'C2', kind: 'channel', name: '#ops' }] });
		const { wrapper } = mountForm({
			savedCredentialId: 'slack-credential',
			savedSettings: {
				messagingExperience: 'agent',
				chatAllowlist: [{ id: 'C1', kind: 'conversation', name: '#finance' }],
			},
		});
		const view = within(wrapper.element);
		const trigger = view.getByRole('button', { name: 'Who can chat with this agent' });
		await userEvent.click(trigger);
		await userEvent.click(await view.findByRole('option', { name: 'ops' }));

		expect(view.queryByRole('option', { name: 'finance' })).not.toBeInTheDocument();
		expect(trigger).toHaveAttribute('aria-expanded', 'true');
		expect(wrapper.vm.currentSettings?.chatAllowlist).toEqual([
			{ id: 'C1', kind: 'conversation', name: '#finance' },
			{ id: 'C2', kind: 'conversation', name: '#ops' },
		]);
	});

	it('clears the saved restriction when the last saved pill is removed', async () => {
		const { wrapper } = mountForm({
			savedCredentialId: 'slack-credential',
			savedSettings: {
				messagingExperience: 'agent',
				onlyRespondWhenMentioned: true,
				chatAllowlist: [{ id: 'C1', kind: 'conversation', name: '#general' }],
			},
		});
		const view = within(wrapper.element);
		await userEvent.click(view.getByRole('button', { name: 'Remove general' }));
		expect(view.getByRole('button', { name: 'Who can chat with this agent' })).toHaveTextContent(
			'Anyone',
		);
		expect(wrapper.vm.currentSettings).toEqual({
			messagingExperience: 'agent',
			onlyRespondWhenMentioned: true,
		});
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

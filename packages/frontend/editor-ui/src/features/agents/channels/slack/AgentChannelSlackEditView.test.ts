import { ResponseError } from '@n8n/rest-api-client';
import { createTestingPinia } from '@pinia/testing';
import { within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';

import { getAgentSlackAccessOptions } from '@/features/agents/composables/useAgentApi';
import { AGENT_VIEW, AGENTS_LIST_VIEW, AGENT_BUILDER_VIEW } from '../../constants';
import type { AgentChannelViewProps } from '../types';
import AgentChannelSlackEditView from './AgentChannelSlackEditView.vue';
import type { SlackChannelRuntime } from './useSlackChannelRuntime';

vi.unmock('reka-ui');
vi.mock('@/features/agents/composables/useAgentApi', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/features/agents/composables/useAgentApi')>()),
	getAgentSlackAccessOptions: vi.fn(),
}));

enableAutoUnmount(afterEach);

const component = { template: '<div />' };
let router: ReturnType<typeof createRouter>;

function createTestRouter() {
	return createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'outside-agents', component },
			{ path: '/agents', name: AGENTS_LIST_VIEW, component },
			{
				path: '/agents/:agentId',
				name: AGENT_VIEW,
				component,
				children: [{ path: '', name: AGENT_BUILDER_VIEW, component }],
			},
		],
	});
}

function mountForm(
	overrides: Partial<AgentChannelViewProps> = {},
	managed = false,
	attachTo: HTMLElement = document.body,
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
			plugins: [createTestingPinia({ createSpy: vi.fn }), router],
			stubs: {
				AgentIntegrationCredentialConnection: true,
			},
		},
	});
	return { wrapper, runtime };
}

const switchSelector = '[data-testid="slack-only-respond-when-mentioned"]';
const accessLabel = 'Allow messages from';

function getAccessInput(view: ReturnType<typeof within>) {
	return view
		.getAllByRole('combobox', { name: accessLabel })
		.find((input: HTMLElement) => input.tabIndex >= 0)!;
}

describe('AgentChannelSlackEditView', () => {
	beforeEach(async () => {
		vi.mocked(getAgentSlackAccessOptions).mockReset();
		router = createTestRouter();
		// The editor app stays mounted while the Slack modal closes and reopens.
		mount(component, { global: { plugins: [router] } });
		await router.push('/agents/agent-1');
	});

	it('loads channels and users on open and adds both from one menu session', async () => {
		vi.mocked(getAgentSlackAccessOptions).mockResolvedValue({
			options: [
				{ id: 'C1', kind: 'channel', name: '#general' },
				{ id: 'U1', kind: 'user', name: 'Alex' },
			],
		});
		const { wrapper } = mountForm({ savedCredentialId: 'slack-credential' }, false, document.body);
		const view = within(wrapper.element);
		const trigger = getAccessInput(view);
		expect(await view.findByPlaceholderText('Anyone')).toBeVisible();
		expect(wrapper.vm.currentSettings).toBeUndefined();
		expect(getAgentSlackAccessOptions).not.toHaveBeenCalled();
		await userEvent.click(trigger);
		await view.findByRole('option', { name: '#general' });
		expect(view.queryByRole('option', { name: 'Anyone' })).not.toBeInTheDocument();
		expect(trigger).toHaveFocus();
		await userEvent.keyboard('{ArrowDown}{Enter}{Enter}');
		expect(wrapper.vm.currentSettings?.chatAllowlist).toEqual([
			{ id: 'U1', kind: 'identity', name: 'Alex' },
		]);
		await userEvent.click(await view.findByRole('option', { name: '#general' }));

		expect(trigger).toHaveAttribute('aria-expanded', 'true');
		expect(await view.findByText('No matching Slack channels or users')).toBeVisible();
		expect(await view.findByText('#general')).toBeVisible();
		expect(view.getByText('Alex')).toBeVisible();
		expect(wrapper.vm.currentSettings).toEqual({
			messagingExperience: 'assistant',
			chatAllowlist: [
				{ id: 'U1', kind: 'identity', name: 'Alex' },
				{ id: 'C1', kind: 'conversation', name: '#general' },
			],
		});

		await userEvent.keyboard('{Escape}{Backspace}{Backspace}{Backspace}{Backspace}');
		expect(trigger).toHaveFocus();
		expect(await view.findByPlaceholderText('Anyone')).toBeVisible();
		expect(wrapper.vm.currentSettings).toBeUndefined();
		wrapper.unmount();
	});

	it('filters cached Slack results across picker and modal reopens until leaving Agents', async () => {
		const lookup = vi.mocked(getAgentSlackAccessOptions);
		lookup
			.mockResolvedValueOnce({
				options: [
					...Array.from({ length: 20 }, (_, index) => ({
						id: `C${index}`,
						kind: 'channel' as const,
						name: `#channel-${index}`,
					})),
					{ id: 'U1', kind: 'user', name: 'Alex' },
					{ id: 'U2', kind: 'user', name: 'Sam' },
				],
			})
			.mockResolvedValueOnce({ options: [{ id: 'U3', kind: 'user', name: 'Chris' }] });
		const props = { savedCredentialId: 'slack-credential' };
		const { wrapper } = mountForm(props);
		const view = within(wrapper.element);
		const input = getAccessInput(view);
		await userEvent.click(input);
		expect(await view.findByRole('option', { name: 'Alex' })).toBeVisible();
		await userEvent.type(input, 'Sam', { skipClick: true });
		expect(await view.findByRole('option', { name: 'Sam' })).toBeVisible();
		expect(view.queryByRole('option', { name: 'Alex' })).not.toBeInTheDocument();
		expect(lookup).toHaveBeenCalledTimes(1);

		await userEvent.keyboard('{Escape}');
		await userEvent.click(input);
		expect(await view.findByRole('option', { name: 'Alex' })).toBeVisible();
		expect(lookup).toHaveBeenCalledTimes(1);
		wrapper.unmount();
		await router.push('/agents');
		const cancelExit = router.beforeEach(() => false);
		try {
			await router.push('/');
		} finally {
			cancelExit();
		}
		await router.push('/agents/agent-1');

		const reopenedForm = mountForm(props).wrapper;
		const reopened = within(reopenedForm.element);
		const reopenedInput = getAccessInput(reopened);
		await userEvent.click(reopenedInput);
		expect(await reopened.findByRole('option', { name: 'Alex' })).toBeVisible();
		await userEvent.type(reopenedInput, 'Sam', { skipClick: true });
		expect(await reopened.findByRole('option', { name: 'Sam' })).toBeVisible();
		expect(lookup).toHaveBeenCalledTimes(1);

		reopenedForm.unmount();
		await router.push('/agents');
		await router.push('/');
		await router.push('/agents/agent-1');
		const returned = within(mountForm(props).wrapper.element);
		await userEvent.click(getAccessInput(returned));
		expect(await returned.findByRole('option', { name: 'Chris' })).toBeVisible();
		expect(returned.queryByRole('option', { name: 'Sam' })).not.toBeInTheDocument();
		expect(lookup).toHaveBeenCalledTimes(2);
	});

	it.each([
		[429, 'Slack temporarily limited requests. Wait a moment, then retry.', 'page-2'],
		[
			403,
			'Couldn’t load Slack channels and users. Check the Slack credential permissions or try again.',
			'page-2',
		],
		[
			409,
			'Couldn’t load Slack channels and users. Check the Slack credential permissions or try again.',
			undefined,
		],
	])(
		'keeps loaded results after Slack HTTP %s and retries from the correct page',
		async (status, message, retryCursor) => {
			vi.mocked(getAgentSlackAccessOptions)
				.mockResolvedValueOnce({
					options: [{ id: 'U1', kind: 'user', name: 'Michael' }],
					nextCursor: 'page-2',
				})
				.mockRejectedValueOnce(
					new ResponseError('Slack lookup failed', {
						httpStatusCode: status,
						meta: status === 409 ? { slackCursorExpired: true } : undefined,
					}),
				)
				.mockResolvedValueOnce({
					options: [{ id: 'C2', kind: 'channel', name: '#michael-d-testing' }],
				});
			const { wrapper } = mountForm(
				{ savedCredentialId: 'slack-credential' },
				false,
				document.body,
			);
			const view = within(wrapper.element);
			const input = getAccessInput(view);
			await userEvent.click(input);
			await view.findByRole('option', { name: 'Michael' });
			await userEvent.type(input, 'michael-d-testing', { skipClick: true, delay: 30 });
			expect(view.queryByRole('option', { name: 'Michael' })).not.toBeInTheDocument();
			expect(getAgentSlackAccessOptions).toHaveBeenCalledTimes(1);
			await userEvent.click(view.getByRole('option', { name: 'Load more' }));

			await view.findByText(message);
			await userEvent.keyboard('{Escape}');
			await userEvent.click(input);
			expect(await view.findByText(message)).toBeVisible();
			expect(getAgentSlackAccessOptions).toHaveBeenCalledTimes(2);
			await userEvent.type(input, '#michael-d-testing', { skipClick: true });
			await userEvent.click(view.getByRole('option', { name: 'Retry' }));
			expect(await view.findByRole('option', { name: '#michael-d-testing' })).toBeVisible();
			expect(view.queryByText(message)).not.toBeInTheDocument();
			expect(getAgentSlackAccessOptions).toHaveBeenLastCalledWith(
				expect.anything(),
				'project-1',
				'agent-1',
				{ credentialId: 'slack-credential', query: '', cursor: retryCursor },
			);
			wrapper.unmount();
		},
	);

	it('offers more results when the loaded page contains only selected Slack recipients', async () => {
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
		const trigger = getAccessInput(view);
		await userEvent.click(trigger);
		await userEvent.click(await view.findByRole('option', { name: 'Load more' }));
		await userEvent.click(await view.findByRole('option', { name: '#ops' }));

		expect(view.queryByRole('option', { name: '#finance' })).not.toBeInTheDocument();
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
		await userEvent.click(
			(await view.findByText('#general')).closest('.el-tag')!.querySelector('.el-tag__close')!,
		);
		expect(await view.findByPlaceholderText('Anyone')).toBeVisible();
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
		const view = within(wrapper.element);
		expect(wrapper.vm.currentSettings).toEqual(savedSettings);
		expect(await view.findByText('#general')).toBeVisible();

		await wrapper.setProps({ modelValue: 'new-slack-credential' });

		expect(view.queryByText('#general')).not.toBeInTheDocument();
		expect(view.getByRole('combobox', { name: accessLabel })).toBeDisabled();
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
		expect(wrapper.get(switchSelector).element).toBeDisabled();
	});

	it.each([false, true])(
		'exposes the reply setting for a managed connection: %s',
		async (managed) => {
			const { wrapper } = mountForm({}, managed);
			expect(wrapper.get(switchSelector).element).toHaveAccessibleName(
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

	it('allows saving the reply setting when managed Slack app settings fail to load', async () => {
		const { wrapper, runtime } = mountForm({ savedCredentialId: 'slack-credential' }, true);
		runtime.settingsError.value = true;
		await nextTick();

		const toggle = wrapper.get(switchSelector);
		await userEvent.click(toggle.element);

		expect(toggle.attributes('aria-checked')).toBe('true');
		expect(wrapper.vm.currentSettings?.onlyRespondWhenMentioned).toBe(true);
		expect(wrapper.text()).toContain("Slack app settings couldn't be loaded. Try again.");
		expect(wrapper.vm.validationError).toBeNull();

		await wrapper.vm.beforeSave();
		expect(runtime.saveSettings).not.toHaveBeenCalled();
	});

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
		expect(wrapper.get(switchSelector).element).toBeDisabled();
	});
});

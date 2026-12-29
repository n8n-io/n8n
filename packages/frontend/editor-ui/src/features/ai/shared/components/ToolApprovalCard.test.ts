/* eslint-disable import-x/no-extraneous-dependencies -- test-only */
import { mount } from '@vue/test-utils';
import { i18nInstance, setLanguage } from '@n8n/i18n';
import { nextTick } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ToolApprovalCard from './ToolApprovalCard.vue';
import type { ApprovalInput } from '@/features/ai/shared/agentsChat/types';
import { parseApprovalInput } from '@/features/ai/shared/agentsChat/messageMappers';

const approvalInput = {
	type: 'approval',
	toolName: 'calculator',
	displayName: 'Calculator',
	args: { input: '2 + 2' },
} satisfies ApprovalInput;

function mountCard(input: ApprovalInput = approvalInput) {
	return mount(ToolApprovalCard, { props: { input }, global: { plugins: [i18nInstance] } });
}

describe('ToolApprovalCard', () => {
	afterEach(() => {
		setLanguage('en');
		vi.useRealTimers();
	});

	it('updates shared approval labels from the app locale', async () => {
		const input = parseApprovalInput({ ...approvalInput, supportsSessionApproval: true });
		const wrapper = mountCard(input!);
		expect(wrapper.text().replace(/\s+/g, ' ')).toContain('Always allow');

		i18nInstance.global.setLocaleMessage('de', {
			...i18nInstance.global.getLocaleMessage('en'),
			...Object.fromEntries([
				['instanceAi.confirmation.alwaysAllow', 'Immer erlauben'],
				['instanceAi.confirmation.alwaysAllowSuffix', 'in dieser Sitzung'],
				['instanceAi.confirmation.approve', 'Einmal erlauben'],
				['instanceAi.confirmation.deny', 'Ablehnen'],
				['instanceAi.toolCall.input', 'Eingabe'],
			]),
		});
		setLanguage('de');
		await nextTick();

		const sessionChoice = wrapper.get('[data-test-id="approval-card-always-allow"]');
		expect(sessionChoice.text()).toContain('Immer erlauben');
		expect(sessionChoice.text()).toContain('in dieser Sitzung');
		expect(wrapper.get('[data-test-id="approval-card-allow-once"]').text()).toContain(
			'Einmal erlauben',
		);
		expect(wrapper.get('[data-test-id="approval-card-deny"]').text()).toContain('Ablehnen');
		const args = wrapper.get('[data-test-id="approval-card-args"]');
		expect(args.isVisible()).toBe(true);

		setLanguage('en');
		await nextTick();
		expect(wrapper.get('[data-test-id="approval-card-deny"]').text()).toContain('Deny');
	});

	it('preserves session support from the backend and emits the chosen scope', async () => {
		const input = parseApprovalInput({ ...approvalInput, supportsSessionApproval: true });
		const wrapper = mountCard(input!);
		expect(wrapper.text().replace(/\s+/g, ' ')).toContain('Always allow');
		await wrapper.get('[data-test-id="approval-card-always-allow"]').trigger('click');
		expect(wrapper.emitted('submit')).toEqual([[{ approved: true, scope: 'session' }]]);
	});

	it('shows the explanation and the HTTP request body together', () => {
		const input = parseApprovalInput({
			type: 'approval',
			toolName: 'send_request',
			description: '  Update the status of the selected record.  ',
			args: { parameters: { method: 'POST', body: { status: 'active' } } },
		});
		const wrapper = mountCard(input!);

		expect(wrapper.text()).toContain('Update the status of the selected record.');
		expect(wrapper.get('[data-test-id="approval-card-args"]').text()).toContain(
			'"status": "active"',
		);
	});

	it('keeps arguments marked as redacted out of the card', () => {
		const input = parseApprovalInput({
			type: 'approval',
			toolName: 'send_request',
			description: 'Request details are hidden by the caller settings.',
			argumentsRedacted: true,
			args: { parameters: { body: { status: 'active' } } },
		});
		const wrapper = mountCard(input!);

		expect(wrapper.text()).toContain('Request details are hidden by the caller settings.');
		expect(wrapper.find('[data-test-id="approval-card-args"]').exists()).toBe(false);
	});

	it('shows call arguments inline and emits approved resume data', async () => {
		const input = parseApprovalInput({
			...approvalInput,
			details: { toolName: 'calculator', kind: 'tool', input: {} },
		});
		const wrapper = mountCard(input!);
		expect(wrapper.find('[data-test-id="approval-card-always-allow"]').exists()).toBe(false);

		expect(wrapper.text().replace(/\s+/g, ' ')).toContain('Agent wants to use Calculator');
		expect(wrapper.text()).not.toContain('calculator.');
		const args = wrapper.get('[data-test-id="approval-card-args"]');
		expect(args.isVisible()).toBe(true);
		expect(args.text()).toBe('{\n  "input": "2 + 2"\n}');
		expect(wrapper.find('details').exists()).toBe(false);

		await wrapper.find('[data-test-id="approval-card-allow-once"]').trigger('click');

		expect(wrapper.emitted('submit')).toEqual([[{ approved: true }]]);
	});

	it('updates the agent name and falls back for a blank name', async () => {
		const wrapper = mountCard();
		await wrapper.setProps({ agentName: '  Helper  ' });
		expect(wrapper.text().replace(/\s+/g, ' ')).toContain('Helper wants to use Calculator');
		await wrapper.setProps({ agentName: '  ', tools: [] });
		expect(wrapper.text().replace(/\s+/g, ' ')).toContain('Agent wants to use Calculator');
	});

	it.each([
		[
			'a cloud browser hostname card',
			{ kind: 'cloud-browser-hostname', hostname: 'app.todoist.com' },
			['Allow Helper to open app.todoist.com in the "Get top Todoist to-dos" browser?'],
			['Approval for', 'wants to use'],
			'Always allow app.todoist.com',
		],
		[
			'another card',
			{},
			['Approval for Get top Todoist to-dos', 'Helper wants to use Browser: app.todoist.com'],
			['Allow Helper'],
			'Always allow',
		],
		[
			'a card of an unknown kind',
			{ kind: 'cloud-browser-download', hostname: 'app.todoist.com' },
			['Approval for Get top Todoist to-dos', 'Helper wants to use Browser: app.todoist.com'],
			['Allow Helper'],
			'Always allow',
		],
	])('words %s of a background task', (_, fields, shown, hidden, sessionLabel) => {
		const input = parseApprovalInput({
			type: 'approval',
			toolName: 'browser_navigate',
			displayName: 'Browser: app.todoist.com',
			supportsSessionApproval: true,
			...fields,
		});
		const wrapper = mount(ToolApprovalCard, {
			props: { input: input!, taskTitle: 'Get top Todoist to-dos', agentName: 'Helper' },
			global: { plugins: [i18nInstance] },
		});

		const text = wrapper.text().replace(/\s+/g, ' ');
		for (const part of shown) expect(text).toContain(part);
		for (const part of hidden) expect(text).not.toContain(part);
		expect(
			wrapper
				.get('[data-test-id="approval-card-always-allow"]')
				.text()
				.replace(/\s+/g, ' ')
				.replace(' during this session', ''),
		).toBe(sessionLabel);
		expect(wrapper.find('[data-test-id="approval-card-args"]').exists()).toBe(false);
	});

	it('asks about the hostname without a task when the card has no task title', () => {
		const input = parseApprovalInput({
			type: 'approval',
			toolName: 'browser_start_session',
			kind: 'cloud-browser-hostname',
			hostname: 'app.todoist.com',
		});
		const wrapper = mount(ToolApprovalCard, {
			props: { input: input!, agentName: 'Helper' },
			global: { plugins: [i18nInstance] },
		});

		expect(wrapper.text().replace(/\s+/g, ' ')).toContain(
			'Allow Helper to open app.todoist.com in the browser?',
		);
	});

	it('hides the tool args on a hostname card', () => {
		const input = parseApprovalInput({
			type: 'approval',
			toolName: 'browser_navigate',
			args: { url: 'https://app.todoist.com/app/today' },
			kind: 'cloud-browser-hostname',
			hostname: 'app.todoist.com',
		});
		const wrapper = mountCard(input!);
		expect(wrapper.find('[data-test-id="approval-card-args"]').exists()).toBe(false);
	});

	it('shows the tool args on a card that is not a hostname card', () => {
		const input = parseApprovalInput({
			type: 'approval',
			toolName: 'browser_navigate',
			args: { url: 'https://app.todoist.com/app/today' },
		});
		const wrapper = mountCard(input!);
		expect(wrapper.find('[data-test-id="approval-card-args"]').exists()).toBe(true);
	});

	it('falls back to the tool name when display metadata is missing', () => {
		const wrapper = mountCard({ type: 'approval', toolName: 'calculator', args: {} });
		expect(wrapper.text().replace(/\s+/g, ' ')).toContain('Agent wants to use calculator');
		expect(wrapper.find('[data-test-id="approval-ask-reason"]').exists()).toBe(false);
	});

	it('shows the action description and why the "Approve for me" mode asks', () => {
		const input = parseApprovalInput({
			...approvalInput,
			description: 'Update the selected issue.',
			askReason: { kind: 'judge', text: 'The request does not name this issue.' },
		});
		const wrapper = mountCard(input!);
		expect(wrapper.get('[data-test-id="approval-ask-reason"]').text()).toBe(
			'The request does not name this issue.',
		);
		expect(wrapper.text()).toContain('Update the selected issue.');
	});

	it('renders approval args as provided by the backend', () => {
		const wrapper = mountCard({
			type: 'approval',
			toolName: 'calculator',
			displayName: 'Calculator',
			args: {
				query: 'project status',
				password: 'super-secret-password',
				nested: {
					apiKey: 'api-key-value',
					authorization: 'Bearer token-value',
				},
			},
		});

		expect(wrapper.text().replace(/\s+/g, ' ')).toContain('project status');
		expect(wrapper.text().replace(/\s+/g, ' ')).toContain('super-secret-password');
		expect(wrapper.text().replace(/\s+/g, ' ')).toContain('api-key-value');
		expect(wrapper.text().replace(/\s+/g, ' ')).toContain('token-value');
	});

	it('emits declined resume data from the deny action', async () => {
		const wrapper = mountCard();

		await wrapper.find('[data-test-id="approval-card-deny"]').trigger('click');

		expect(wrapper.emitted('submit')).toEqual([[{ approved: false }]]);
	});

	describe('saved-login card', () => {
		function mountSavedLoginCard(savedAt = '2026-12-13T09:00:00.000Z') {
			vi.useFakeTimers({ now: new Date('2026-12-13T15:00:00Z'), toFake: ['Date'] });
			const input = parseApprovalInput({
				type: 'approval',
				toolName: 'browser_start_session',
				supportsSessionApproval: true,
				args: { url: 'https://app.todoist.com/app/today' },
				kind: 'cloud-browser-saved-login',
				hostname: 'app.todoist.com',
				savedLogin: { domain: 'todoist.com', savedAt },
			});
			return mount(ToolApprovalCard, {
				props: { input: input!, agentName: 'Helper' },
				global: { plugins: [i18nInstance] },
			});
		}

		it('asks whether to open the site with the saved login', () => {
			const wrapper = mountSavedLoginCard();
			const text = wrapper.text().replace(/\s+/g, ' ');

			expect(text).toContain('Allow Helper to open app.todoist.com in the browser?');
			expect(text).toContain('You have a saved login for todoist.com from today.');
			expect(
				wrapper.get('[data-test-id="cloud-browser-decision-allow-with-saved-login"]').text(),
			).toContain('Open with my saved login');
			expect(
				wrapper.get('[data-test-id="cloud-browser-decision-allow-without-saved-login"]').text(),
			).toContain('Open without my saved login');
			expect(wrapper.get('[data-test-id="cloud-browser-decision-deny"]').text()).toContain('Deny');
			expect(wrapper.find('[data-test-id="approval-card-always-allow"]').exists()).toBe(false);
			expect(wrapper.find('[data-test-id="approval-card-args"]').exists()).toBe(false);
		});

		it('names the day of a login saved before today', () => {
			const wrapper = mountSavedLoginCard('2026-12-10T09:00:00.000Z');

			expect(wrapper.text().replace(/\s+/g, ' ')).toContain(
				'You have a saved login for todoist.com from Dec 10.',
			);
		});

		it.each([
			['cloud-browser-decision-allow-with-saved-login', 'useSavedLogin'],
			['cloud-browser-decision-allow-without-saved-login', 'withoutSavedLogin'],
			['cloud-browser-decision-deny', 'deny'],
		])('sends the decision of %s', async (testId, decision) => {
			const wrapper = mountSavedLoginCard();

			await wrapper.get(`[data-test-id="${testId}"]`).trigger('click');

			expect(wrapper.emitted('submit')).toEqual([[{ decision }]]);
		});

		it('sends nothing while it is disabled', async () => {
			const wrapper = mountSavedLoginCard();
			await wrapper.setProps({ disabled: true });

			await wrapper
				.get('[data-test-id="cloud-browser-decision-allow-with-saved-login"]')
				.trigger('click');

			expect(wrapper.emitted('submit')).toBeUndefined();
		});
	});
});

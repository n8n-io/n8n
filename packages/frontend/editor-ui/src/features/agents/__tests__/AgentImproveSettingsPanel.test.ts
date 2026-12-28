import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentImproveSettingsPanel from '@/features/agents/components/improve/AgentImproveSettingsPanel.vue';
import { FIXTURE_PROJECT_REVIEWER } from '@/features/agents/utils/improveFixtures';

const renderComponent = createComponentRenderer(AgentImproveSettingsPanel, {
	props: { projectId: 'p-1', agentId: 'a-1' },
});

const pinia = () => createTestingPinia({ initialState: { users: { currentUserId: 'u-1' } } });
const storedEmails = (key: string) =>
	(JSON.parse(localStorage.getItem(key) ?? '{}') as { emails?: string[] }).emails;

describe('AgentImproveSettingsPanel', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('shows one setting row for each setting, with the default settings', () => {
		const { getByTestId, getByText, queryByText, queryByTestId } = renderComponent({
			pinia: pinia(),
		});

		expect(getByTestId('agent-improve-settings')).toBeInTheDocument();
		expect(getByText('When Improve finds a change')).toBeInTheDocument();
		expect(getByText('Who hears about it')).toBeInTheDocument();
		expect(
			getByText('Suggest a better model, or apply it within project rules'),
		).toBeInTheDocument();
		expect(getByTestId('agent-improve-mode')).toBeInTheDocument();
		expect(getByTestId('agent-improve-try')).toBeInTheDocument();
		expect(getByTestId('agent-improve-when')).toBeInTheDocument();
		expect(getByTestId('agent-improve-emails')).toBeInTheDocument();
		expect(queryByText('Where')).not.toBeInTheDocument();
		expect(queryByTestId('agent-improve-add-person')).not.toBeInTheDocument();
	});

	it('disables the controls without edit access', () => {
		const { getByTestId } = renderComponent({
			pinia: pinia(),
			props: { projectId: 'p-1', agentId: 'a-1', disabled: true },
		});

		for (const id of ['agent-improve-mode', 'agent-improve-try', 'agent-improve-when']) {
			const control = getByTestId(id);
			const trigger = control.matches('button') ? control : control.querySelector('button');
			expect(trigger).toBeDisabled();
		}
	});

	it('describes the option, not the selection, and starts with no extra address', () => {
		const { getByText, getByTestId } = renderComponent({ pinia: pinia() });

		expect(
			getByText("Changes always show in the agent's Inbox. You can also get them by email."),
		).toBeInTheDocument();
		expect(
			getByTestId('agent-improve-emails').querySelectorAll('[data-reka-collection-item]'),
		).toHaveLength(0);
	});

	it('keeps the valid addresses once each and stores them in this browser', async () => {
		const { getByRole } = renderComponent({ pinia: pinia() });
		const input = getByRole('textbox', { name: 'Who hears about it' });

		for (const value of [
			'sam@example.com',
			'not an address',
			'sam@example.com',
			'jo@example.org',
		]) {
			await userEvent.type(input, `${value}{Enter}`);
		}

		expect(storedEmails('N8N_AGENT_IMPROVE_SETTINGS:u-1:p-1:a-1')).toEqual([
			'sam@example.com',
			'jo@example.org',
		]);
	});

	it('keeps the settings of each user, project and agent apart', async () => {
		localStorage.setItem(
			'N8N_AGENT_IMPROVE_SETTINGS:u-1:p-1:a-2',
			JSON.stringify({ emails: ['other@example.com'] }),
		);
		const { getByRole, getByTestId } = renderComponent({ pinia: pinia() });
		// The addresses of another agent do not show here.
		expect(
			getByTestId('agent-improve-emails').querySelectorAll('[data-reka-collection-item]'),
		).toHaveLength(0);

		await userEvent.type(
			getByRole('textbox', { name: 'Who hears about it' }),
			'sam@example.com{Enter}',
		);

		expect(storedEmails('N8N_AGENT_IMPROVE_SETTINGS:u-1:p-1:a-1')).toEqual(['sam@example.com']);
		expect(storedEmails('N8N_AGENT_IMPROVE_SETTINGS:u-1:p-1:a-2')).toEqual(['other@example.com']);
		expect(localStorage.getItem('N8N_AGENT_IMPROVE_SETTINGS')).toBeNull();
	});

	it('says that the settings stay in this browser, and names no reviewer, for a real agent', async () => {
		localStorage.setItem(
			'N8N_AGENT_IMPROVE_SETTINGS:u-1:p-1:a-1',
			JSON.stringify({ mode: 'apply' }),
		);
		const { getByTestId, queryByText } = renderComponent({ pinia: pinia() });

		expect(getByTestId('agent-improve-settings-local')).toHaveTextContent(
			'Automatic checks are coming soon. These settings are saved in this browser only.',
		);
		expect(queryByText(new RegExp(FIXTURE_PROJECT_REVIEWER))).not.toBeInTheDocument();
		expect(
			queryByText('Suggest a better model, or apply it within project rules'),
		).toBeInTheDocument();
	});

	it('shows the fixture copy with the reviewer only in the demo, and does not store its mode', async () => {
		const key = 'N8N_AGENT_IMPROVE_SETTINGS:u-1:p-1:a-1';
		localStorage.setItem(key, JSON.stringify({ mode: 'off' }));
		const { queryByTestId, getByTestId, findByRole, findByText } = renderComponent({
			pinia: pinia(),
			props: { projectId: 'p-1', agentId: 'a-1', demo: true },
		});
		expect(queryByTestId('agent-improve-settings-local')).not.toBeInTheDocument();

		const control = getByTestId('agent-improve-mode');
		await userEvent.click(control.matches('button') ? control : control.querySelector('button')!);
		await userEvent.click(await findByRole('option', { name: 'Apply within project rules' }));

		expect(await findByText(new RegExp(FIXTURE_PROJECT_REVIEWER))).toBeInTheDocument();
		expect((JSON.parse(localStorage.getItem(key) ?? '{}') as { mode?: string }).mode).toBe('off');
	});

	it('keeps the changes of the demo on the page, and shows the stored settings after the demo', async () => {
		const key = 'N8N_AGENT_IMPROVE_SETTINGS:u-1:p-1:a-1';
		localStorage.setItem(key, JSON.stringify({ emails: ['real@example.com'] }));
		const { getByRole, getByTestId, rerender } = renderComponent({
			pinia: pinia(),
			props: { projectId: 'p-1', agentId: 'a-1', demo: true },
		});
		const tags = () =>
			getByTestId('agent-improve-emails').querySelectorAll('[data-reka-collection-item]');
		// The demo starts from the fixture settings, not the stored ones.
		expect(tags()).toHaveLength(0);

		await userEvent.type(
			getByRole('textbox', { name: 'Who hears about it' }),
			'demo@example.com{Enter}',
		);
		expect(tags()).toHaveLength(1);
		expect(storedEmails(key)).toEqual(['real@example.com']);

		await rerender({ projectId: 'p-1', agentId: 'a-1', demo: false });

		expect(tags()).toHaveLength(1);
		expect(getByTestId('agent-improve-emails')).toHaveTextContent('real@example.com');
		expect(getByTestId('agent-improve-emails')).not.toHaveTextContent('demo@example.com');
		expect(storedEmails(key)).toEqual(['real@example.com']);
	});

	it('starts a new demo from the fixture settings', async () => {
		const { getByRole, getByTestId, rerender } = renderComponent({
			pinia: pinia(),
			props: { projectId: 'p-1', agentId: 'a-1', demo: true },
		});
		const tags = () =>
			getByTestId('agent-improve-emails').querySelectorAll('[data-reka-collection-item]');
		await userEvent.type(
			getByRole('textbox', { name: 'Who hears about it' }),
			'demo@example.com{Enter}',
		);
		expect(tags()).toHaveLength(1);

		await rerender({ projectId: 'p-1', agentId: 'a-1', demo: false });
		await rerender({ projectId: 'p-1', agentId: 'a-1', demo: true });

		expect(tags()).toHaveLength(0);
	});

	it.each([
		['agent', { projectId: 'p-1', agentId: 'a-2' }],
		['project', { projectId: 'p-2', agentId: 'a-1' }],
	])('forgets the demo recipients when the %s changes in place', async (_, next) => {
		const { getByRole, getByTestId, rerender } = renderComponent({
			pinia: pinia(),
			props: { projectId: 'p-1', agentId: 'a-1', demo: true },
		});
		const tags = () =>
			getByTestId('agent-improve-emails').querySelectorAll('[data-reka-collection-item]');
		await userEvent.type(
			getByRole('textbox', { name: 'Who hears about it' }),
			'demo@example.com{Enter}',
		);
		expect(tags()).toHaveLength(1);

		await rerender({ ...next, demo: true });

		expect(tags()).toHaveLength(0);
		// The demo address is never stored, for any agent.
		for (let i = 0; i < localStorage.length; i++) {
			expect(localStorage.getItem(localStorage.key(i) ?? '')).not.toContain('demo@example.com');
		}
	});
});

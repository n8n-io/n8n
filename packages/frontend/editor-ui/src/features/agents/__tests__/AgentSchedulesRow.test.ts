import type { AgentConfigValidationIssue, AgentJsonTaskConfig, AgentTaskDto } from '@n8n/api-types';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AGENT_TASK_MODAL_KEY } from '../constants';
import AgentSchedulesRow from '../components/AgentSchedulesRow.vue';
import AgentChipButton from '../components/AgentChipButton.vue';

enableAutoUnmount(afterEach);

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {} }),
}));

const openModalWithDataSpy = vi.fn();
vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({ openModalWithData: openModalWithDataSpy }),
}));

const getAgentTasksSpy = vi.fn();
const deleteAgentTaskSpy = vi.fn();
vi.mock('../composables/useAgentApi', () => ({
	getAgentTasks: (...args: unknown[]) => getAgentTasksSpy(...args),
	deleteAgentTask: (...args: unknown[]) => deleteAgentTaskSpy(...args),
}));

const showErrorSpy = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorSpy }),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

function makeTask(overrides: Partial<AgentTaskDto> = {}): AgentTaskDto {
	return {
		id: 'task-1',
		name: 'Daily summary',
		objective: 'Do X',
		cronExpression: '0 9 * * *',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...overrides,
	};
}

function taskRef(id = 'task-1', enabled = true): AgentJsonTaskConfig {
	return { type: 'task', id, enabled };
}

function mountRow(taskRefs: AgentJsonTaskConfig[] = [], extraProps: Record<string, unknown> = {}) {
	return mount(AgentSchedulesRow, {
		attachTo: document.body,
		props: {
			taskRefs,
			projectId: 'project-id',
			agentId: 'agent-id',
			isPublished: false,
			...extraProps,
		},
		global: {
			stubs: {
				N8nIcon: { template: '<span />' },
				N8nText: { template: '<span><slot /></span>' },
			},
		},
	});
}

describe('AgentSchedulesRow', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getAgentTasksSpy.mockResolvedValue([]);
	});

	it('keeps the disabled add action reachable and blocks task changes', async () => {
		getAgentTasksSpy.mockResolvedValue([makeTask()]);
		const wrapper = mountRow([taskRef()], { disabled: true });
		await flushPromises();
		const user = userEvent.setup();
		const add = screen.getByRole('button', { name: 'agents.builder.tasks.add' });
		expect(add.closest('[inert]')).toBeNull();
		expect(add).not.toBeDisabled();
		expect(add).toHaveAttribute('aria-disabled', 'true');
		await user.tab();
		expect(add).toHaveFocus();
		await waitFor(() =>
			expect(screen.getByTestId('tooltip-content')).toHaveTextContent('agents.builder.tasks.add'),
		);
		await user.keyboard('{Escape}');
		expect(add).toHaveFocus();
		await user.click(add);
		await user.keyboard('{Enter} ');
		await wrapper.get('[data-testid="agent-capabilities-task-row"]').trigger('contextmenu');
		expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
		expect(openModalWithDataSpy).not.toHaveBeenCalled();
		expect(deleteAgentTaskSpy).not.toHaveBeenCalled();
		expect(wrapper.emitted('toggle-task')).toBeUndefined();

		await wrapper.setProps({ disabled: false });
		expect(add).not.toHaveAttribute('aria-disabled');
		await user.click(add);
		expect(openModalWithDataSpy).toHaveBeenCalledOnce();
	});

	it.each([
		['missing_required', 'missingRequired'],
		['invalid_value', 'task.invalidValue'],
		['missing_credential', 'missingCredential'],
		['invalid_credential', 'invalidCredential'],
		['incompatible_credential', 'incompatibleCredential'],
		['missing_reference', 'missingReference'],
		['incompatible_reference', 'incompatibleReference'],
	] satisfies Array<[AgentConfigValidationIssue['code'], string]>)(
		'keeps the schedule message for %s',
		async (code, key) => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const wrapper = mountRow([taskRef()], {
				validationIssues: [{ code, path: 'tasks.0', capability: { kind: 'task', id: 'task-1' } }],
			});
			await flushPromises();

			expect(wrapper.getComponent(AgentChipButton).props('invalidReasons')).toEqual([
				`agents.builder.validation.issue.${key}`,
			]);
		},
	);

	it('shows the one-time execution date and zone in the tooltip', async () => {
		getAgentTasksSpy.mockResolvedValue([
			makeTask({ cronExpression: null, runAt: '2030-01-01T15:30:00Z', timezone: 'UTC' }),
		]);
		const wrapper = mountRow([taskRef()]);
		await flushPromises();

		await userEvent.setup().hover(wrapper.getComponent(AgentChipButton).element);
		expect(await screen.findByTestId('tooltip-content')).toHaveTextContent(/2030.*UTC/);
	});

	describe('testing a schedule', () => {
		const testRequest = { objective: 'Do X', taskId: 'task-1', source: 'schedule' };

		it('has no test button of its own beside a schedule', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const wrapper = mountRow([taskRef()], { isRunnable: true });
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-capabilities-test-task"]').exists()).toBe(false);
		});

		it('reports the saved schedules for the Test agent button', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const wrapper = mountRow([taskRef()], { isRunnable: true });
			await flushPromises();

			expect(wrapper.emitted('update:test-targets')?.at(-1)).toEqual([
				{
					schedules: [{ id: 'task-1', name: 'Daily summary', objective: 'Do X' }],
					removing: false,
				},
			]);
		});

		it('reports a schedule being removed, so it can not be tested meanwhile', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const pending = Promise.withResolvers<void>();
			deleteAgentTaskSpy.mockReturnValueOnce(pending.promise);
			const wrapper = mountRow([taskRef()], { isRunnable: true });
			await flushPromises();

			await wrapper.get('[data-testid="agent-capabilities-task-row"]').trigger('contextmenu');
			await userEvent.click(
				await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
			);
			expect(wrapper.emitted('update:test-targets')?.at(-1)?.[0]).toMatchObject({ removing: true });
			pending.resolve();
			await flushPromises();
			expect(wrapper.emitted('update:test-targets')?.at(-1)?.[0]).toMatchObject({
				removing: false,
			});
		});

		it('tests a schedule from Test now in its menu', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const wrapper = mountRow([taskRef()], { isRunnable: true });
			await flushPromises();

			await wrapper.get('[data-testid="agent-capabilities-task-row"]').trigger('contextmenu');
			await userEvent.click(
				await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.testNow' }),
			);

			expect(wrapper.emitted('preview-task')).toEqual([[testRequest]]);
			expect(openModalWithDataSpy).not.toHaveBeenCalled();
		});

		it('lists the validation issues in the tooltip of a disabled Test now, like the Test button', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const wrapper = mountRow([taskRef()], {
				isRunnable: false,
				validationIssues: [
					{
						code: 'missing_required',
						path: 'agent.model',
						message: 'Missing model',
						capability: { kind: 'llm' },
					},
				] as never,
			});
			await flushPromises();
			const user = userEvent.setup();

			await wrapper.get('[data-testid="agent-capabilities-task-row"]').trigger('contextmenu');
			const testNow = await screen.findByRole('menuitem', {
				name: 'agents.builder.contextMenu.testNow',
			});
			await user.hover(within(testNow).getByTestId('agent-context-menu-test-disabled-reason'));

			await waitFor(() =>
				expect(
					screen.getAllByTestId('tooltip-content').map((tip) => tip.textContent ?? ''),
				).toEqual(
					expect.arrayContaining([
						expect.stringContaining('agents.builder.validation.issue.missingRequired'),
					]),
				),
			);
		});

		it.each([
			['the agent cannot run', { isRunnable: false }, 'agents.builder.preview.disabledTooltip'],
			[
				'Preview is unavailable',
				{ isRunnable: true, previewDisabledReason: 'Assistant is working' },
				'Assistant is working',
			],
		])('blocks a test when %s and explains why', async (_case, props, tooltip) => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const wrapper = mountRow([taskRef()], props);
			await flushPromises();
			const user = userEvent.setup();

			await wrapper.get('[data-testid="agent-capabilities-task-row"]').trigger('contextmenu');
			const testNow = await screen.findByRole('menuitem', {
				name: 'agents.builder.contextMenu.testNow',
			});
			expect(testNow).toHaveAttribute('aria-disabled', 'true');
			await user.hover(within(testNow).getByTestId('agent-context-menu-test-disabled-reason'));
			await waitFor(() =>
				expect(
					screen.getAllByTestId('tooltip-content').map((tip) => tip.textContent ?? ''),
				).toEqual(expect.arrayContaining([expect.stringContaining(tooltip)])),
			);
			await user.click(testNow);

			expect(wrapper.emitted('preview-task')).toBeUndefined();
		});
	});

	it('renders fetched task bodies with their config state', async () => {
		getAgentTasksSpy.mockResolvedValue([makeTask()]);

		const wrapper = mountRow([taskRef('task-1', false)]);
		await flushPromises();

		expect(wrapper.text()).toContain('Daily summary');
		expect(wrapper.text()).not.toContain('agents.builder.capabilities.deactivated');
		expect(
			wrapper.get('[data-testid="agent-capabilities-task-row"]').attributes('aria-description'),
		).toBe('agents.builder.capabilities.deactivated');
		expect(wrapper.findAll('[data-testid="agent-capabilities-task-row"]')).toHaveLength(1);
	});

	it.each([true, false])('toggles a schedule with enabled=%s from its menu', async (enabled) => {
		getAgentTasksSpy.mockResolvedValue([makeTask()]);
		const wrapper = mountRow([taskRef('task-1', enabled)]);
		await flushPromises();

		await wrapper.get('[data-testid="agent-capabilities-task-row"]').trigger('contextmenu');
		await userEvent.click(
			await screen.findByRole('menuitem', {
				name: `agents.builder.contextMenu.${enabled ? 'deactivate' : 'activate'}`,
			}),
		);

		expect(wrapper.emitted('toggle-task')).toEqual([[{ id: 'task-1', enabled: !enabled }]]);
		expect(openModalWithDataSpy).not.toHaveBeenCalled();
	});

	it('removes a schedule after the request succeeds and blocks another request while pending', async () => {
		getAgentTasksSpy.mockResolvedValueOnce([makeTask()]);
		const pending = Promise.withResolvers<void>();
		deleteAgentTaskSpy.mockReturnValueOnce(pending.promise);
		const wrapper = mountRow([taskRef()]);
		await flushPromises();

		const chip = wrapper.get('[data-testid="agent-capabilities-task-row"]');
		await chip.trigger('contextmenu');
		await userEvent.click(
			await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
		);
		expect(deleteAgentTaskSpy).toHaveBeenCalledExactlyOnceWith(
			{},
			'project-id',
			'agent-id',
			'task-1',
		);
		expect(wrapper.text()).toContain('Daily summary');
		expect(chip.attributes('disabled')).toBeDefined();
		await chip.trigger('contextmenu');
		expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();

		pending.resolve();
		await flushPromises();
		expect(wrapper.find('[data-testid="agent-capabilities-task-row"]').exists()).toBe(false);
		expect(wrapper.emitted('tasks-changed')).toEqual([[]]);
		expect(openModalWithDataSpy).not.toHaveBeenCalled();
	});

	it('keeps the schedule and reports a failed removal', async () => {
		getAgentTasksSpy.mockResolvedValue([makeTask()]);
		const error = new Error('Request failed');
		deleteAgentTaskSpy.mockRejectedValueOnce(error);
		const wrapper = mountRow([taskRef()]);
		await flushPromises();

		await wrapper.get('[data-testid="agent-capabilities-task-row"]').trigger('contextmenu');
		await userEvent.click(
			await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
		);
		await flushPromises();

		expect(wrapper.text()).toContain('Daily summary');
		expect(
			wrapper.get('[data-testid="agent-capabilities-task-row"]').attributes('disabled'),
		).toBeUndefined();
		expect(showErrorSpy).toHaveBeenCalledWith(error, 'agents.builder.tasks.removeError');
		expect(wrapper.emitted('tasks-changed')).toBeUndefined();
	});

	it('does not refresh a different agent after a pending removal completes', async () => {
		getAgentTasksSpy.mockResolvedValueOnce([makeTask()]);
		const pending = Promise.withResolvers<void>();
		deleteAgentTaskSpy.mockReturnValueOnce(pending.promise);
		const wrapper = mountRow([taskRef()]);
		await flushPromises();
		await wrapper.get('[data-testid="agent-capabilities-task-row"]').trigger('contextmenu');
		await userEvent.click(
			await screen.findByRole('menuitem', { name: 'agents.builder.contextMenu.remove' }),
		);

		getAgentTasksSpy.mockResolvedValue([makeTask({ id: 'task-2', name: 'Weekly digest' })]);
		await wrapper.setProps({ agentId: 'agent-2', taskRefs: [taskRef('task-2')] });
		await flushPromises();
		pending.resolve();
		await flushPromises();

		expect(wrapper.text()).toContain('Weekly digest');
		expect(wrapper.emitted('tasks-changed')).toBeUndefined();
	});

	it('renders a new fetched task before its config ref refreshes', async () => {
		getAgentTasksSpy
			.mockResolvedValueOnce([])
			.mockResolvedValueOnce([makeTask({ id: 'task-2', name: 'Weekly digest' })]);

		const wrapper = mountRow();
		await flushPromises();
		await wrapper.find('[data-testid="agent-capabilities-add-task"]').trigger('click');

		const modalData = openModalWithDataSpy.mock.calls[0][0].data;
		modalData.onSaved();
		await flushPromises();

		expect(wrapper.text()).toContain('Weekly digest');
		expect(wrapper.emitted('tasks-changed')).toEqual([[]]);
	});

	it('does not load tasks for an unsaved agent', async () => {
		mountRow([], { agentUnsaved: true });
		await flushPromises();

		expect(getAgentTasksSpy).not.toHaveBeenCalled();
	});

	it('loads tasks after same-ID persistence', async function loadPersistedTasks() {
		getAgentTasksSpy.mockResolvedValue([makeTask()]);
		const wrapper = mountRow([], { agentUnsaved: true });
		await flushPromises();

		expect(getAgentTasksSpy).not.toHaveBeenCalled();

		await wrapper.setProps({ agentUnsaved: false });
		await flushPromises();

		expect(getAgentTasksSpy).toHaveBeenCalledExactlyOnceWith({}, 'project-id', 'agent-id');
		expect(wrapper.text()).toContain('Daily summary');
	});

	it('forwards persistence to the new task modal', async function forwardPersistenceToModal() {
		const ensureAgentPersisted = vi.fn().mockResolvedValue(undefined);
		const wrapper = mountRow([], { agentUnsaved: true, ensureAgentPersisted });
		await flushPromises();

		await wrapper.find('[data-testid="agent-capabilities-add-task"]').trigger('click');

		expect(openModalWithDataSpy).toHaveBeenCalledWith({
			name: AGENT_TASK_MODAL_KEY,
			data: expect.objectContaining({
				projectId: 'project-id',
				agentId: 'agent-id',
				task: null,
				ensureAgentPersisted,
			}),
		});
		expect(ensureAgentPersisted).not.toHaveBeenCalled();
	});

	it('reloads task bodies when the agent changes', async () => {
		getAgentTasksSpy.mockImplementation(
			async (_context: unknown, _projectId: string, agentId: string) =>
				agentId === 'agent-2' ? [makeTask({ id: 'task-2', name: 'Weekly digest' })] : [makeTask()],
		);

		const wrapper = mountRow([taskRef()]);
		await flushPromises();
		expect(wrapper.text()).toContain('Daily summary');

		await wrapper.setProps({ agentId: 'agent-2', taskRefs: [taskRef('task-2')] });
		await flushPromises();

		expect(getAgentTasksSpy).toHaveBeenLastCalledWith({}, 'project-id', 'agent-2');
		expect(wrapper.text()).toContain('Weekly digest');
		expect(wrapper.text()).not.toContain('Daily summary');
	});

	it('opens the task modal and forwards its callbacks', async () => {
		getAgentTasksSpy.mockResolvedValue([makeTask()]);
		const validationIssues = [
			{
				code: 'missing_required',
				message: 'Missing model',
				capability: { kind: 'llm' },
				path: ['llm'],
			},
		];
		const wrapper = mountRow([taskRef()], { isRunnable: true, validationIssues });
		await flushPromises();

		await wrapper.find('[data-testid="agent-capabilities-task-row"]').trigger('click');
		expect(openModalWithDataSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				name: AGENT_TASK_MODAL_KEY,
				data: expect.objectContaining({
					task: expect.objectContaining({ id: 'task-1' }),
					taskState: { enabled: true },
					isRunnable: true,
					validationIssues,
				}),
			}),
		);

		const modalData = openModalWithDataSpy.mock.calls[0][0].data;
		await wrapper.setProps({ previewDisabledReason: 'Assistant is working' });
		expect(modalData.getPreviewDisabledReason()).toBe('Assistant is working');
		await wrapper.setProps({ previewDisabledReason: undefined });
		expect(modalData.getPreviewDisabledReason()).toBeUndefined();
		const request = { objective: 'Edited objective', taskId: 'task-1', source: 'schedule_modal' };
		modalData.onPreview(request);
		expect(wrapper.emitted('preview-task')).toEqual([[request]]);
	});
});

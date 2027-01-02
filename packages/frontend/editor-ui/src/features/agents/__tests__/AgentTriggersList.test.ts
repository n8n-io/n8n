import type {
	AgentCallerWorkflow,
	AgentConfigValidationIssue,
	AgentJsonTaskConfig,
	AgentTaskDto,
} from '@n8n/api-types';
import { N8nHoverCard } from '@n8n/design-system';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AgentTriggersList from '../components/AgentTriggersList.vue';
import type { AgentTriggerChannelItem } from '../components/AgentTriggersList.types';

enableAutoUnmount(afterEach);

vi.mock('../composables/useAgentsN8nChatVariantC', async () => {
	const { ref } = await import('vue');
	return { useAgentsN8nChatVariantC: () => ({ isVariantC: ref(false) }) };
});

vi.mock('../composables/useAgentPermissions', () => ({
	useAgentPermissions: () => ({ canExecute: { value: true } }),
}));

vi.mock('../composables/useTalkToAgent', () => ({
	useTalkToAgent: () => ({
		isTalkToAgentEnabled: { value: false },
		agentChatHref: (agentId: string) => `/assistant/agents/${agentId}`,
	}),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {} }),
}));

const openModalWithDataSpy = vi.fn();
vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({ openModalWithData: openModalWithDataSpy }),
}));

const getAgentTasksSpy = vi.fn();
const getAgentWorkflowCallersSpy = vi.fn();
vi.mock('../composables/useAgentApi', () => ({
	getAgentTasks: (...args: unknown[]) => getAgentTasksSpy(...args),
	getAgentWorkflowCallers: (...args: unknown[]) => getAgentWorkflowCallersSpy(...args),
	deleteAgentTask: vi.fn(),
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({
		resolve: (to: { params: { workflowId: string } }) => ({
			href: `/workflow/${to.params.workflowId}`,
		}),
	}),
}));

vi.mock('@n8n/design-system', async (importOriginal) => {
	const original = await importOriginal<typeof import('@n8n/design-system')>();
	const { defineComponent } = await import('vue');
	return {
		...original,
		N8nSwitch: defineComponent({
			name: 'N8nSwitch',
			props: ['modelValue', 'disabled'],
			emits: ['update:modelValue'],
			template: '<input type="checkbox" />',
		}),
	};
});

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: vi.fn() }),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));

function makeTask(overrides: Partial<AgentTaskDto> = {}): AgentTaskDto {
	return {
		id: 'task-1',
		name: 'Daily summary',
		objective: 'Do X',
		cronExpression: '0 * * * *',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...overrides,
	};
}

function makeChannel(overrides: Partial<AgentTriggerChannelItem> = {}): AgentTriggerChannelItem {
	return {
		type: 'slack',
		label: 'Slack',
		icon: 'zap',
		invalidReasons: [],
		warningReasons: [],
		connected: true,
		...overrides,
	};
}

function makeCallers(count: number): AgentCallerWorkflow[] {
	return Array.from({ length: count }, (_, index) => ({
		workflowId: `wf-${index + 1}`,
		workflowName: `Workflow ${index + 1}`,
		published: true,
	}));
}

function mountList(props: Record<string, unknown> = {}) {
	return mount(AgentTriggersList, {
		props: { channels: [], projectId: 'project-id', agentId: 'agent-id', ...props },
		global: {
			stubs: {
				N8nIcon: { template: '<span />' },
				N8nText: { template: '<span><slot /></span>' },
				N8nTooltip: { template: '<span><slot /><slot name="content" /></span>' },
				N8nHoverCard: {
					props: ['open'],
					emits: ['update:open'],
					template: '<span><slot name="trigger" /><slot v-if="open" name="content" /></span>',
				},
			},
		},
		attachTo: document.body,
	});
}

describe('AgentTriggersList', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getAgentTasksSpy.mockResolvedValue([]);
		getAgentWorkflowCallersSpy.mockResolvedValue({ workflows: [], inaccessibleCount: 0 });
	});

	describe('channels', () => {
		it('uses the credential name as title and the channel as source', () => {
			const wrapper = mountList({ channels: [makeChannel({ credentialName: 'Team bot' })] });

			const text = wrapper.get('[data-testid="agent-triggers-channel"]').text();
			expect(text).toContain('Team bot');
			expect(text).toContain('agents.builder.triggers.channel.source:{"channel":"Slack"}');
		});

		it('uses a new session title and the channel as source when no credential is known', () => {
			const wrapper = mountList({ channels: [makeChannel()] });

			const text = wrapper.get('[data-testid="agent-triggers-channel"]').text();
			expect(text).toContain('agents.builder.triggers.channel.newSession');
			expect(text).toContain('agents.builder.triggers.channel.source:{"channel":"Slack"}');
		});

		it('uses a new chat thread title and n8n Chat as source for n8n Chat', () => {
			const wrapper = mountList({
				channels: [makeChannel({ type: 'n8n_chat', label: 'n8n Chat' })],
			});

			const text = wrapper.get('[data-testid="agent-triggers-channel"]').text();
			expect(text).toContain('agents.builder.triggers.channel.newChatThread');
			expect(text).toContain('agents.builder.triggers.channel.source:{"channel":"n8n Chat"}');
		});

		it('names the agent in the n8n Chat title when the agent has a name', () => {
			const wrapper = mountList({
				agentName: 'Support bot',
				channels: [makeChannel({ type: 'n8n_chat', label: 'n8n Chat' })],
			});

			const text = wrapper.get('[data-testid="agent-triggers-channel"]').text();
			expect(text).toContain('agents.builder.triggers.channel.newChatWith:{"agent":"Support bot"}');
			expect(text).toContain('agents.builder.triggers.channel.source:{"channel":"n8n Chat"}');
		});

		it('shows a switch only for n8n Chat', () => {
			const wrapper = mountList({
				channels: [
					makeChannel(),
					makeChannel({ type: 'n8n_chat', label: 'n8n Chat', connected: false }),
				],
			});

			const toggles = wrapper.findAll('[data-testid="agent-triggers-channel-toggle"]');
			expect(toggles).toHaveLength(1);
			expect(wrapper.findComponent({ name: 'N8nSwitch' }).props('modelValue')).toBe(false);
		});

		it('emits toggle-channel when the n8n Chat switch changes', () => {
			const wrapper = mountList({
				channels: [makeChannel({ type: 'n8n_chat', label: 'n8n Chat', connected: false })],
			});

			wrapper.findComponent({ name: 'N8nSwitch' }).vm.$emit('update:modelValue', true);

			expect(wrapper.emitted('toggle-channel')).toEqual([[{ type: 'n8n_chat', enabled: true }]]);
		});

		it('emits open-channel when a channel is clicked', async () => {
			const wrapper = mountList({ channels: [makeChannel({ connected: false })] });

			await wrapper.get('[data-testid="agent-triggers-channel"]').trigger('click');

			expect(wrapper.emitted('open-channel')).toEqual([[{ type: 'slack', connected: false }]]);
		});

		it('shows an alert only for a connected channel with reasons', () => {
			const wrapper = mountList({
				channels: [
					makeChannel({ type: 'a', invalidReasons: ['broken'] }),
					makeChannel({ type: 'b', connected: false, invalidReasons: ['broken'] }),
				],
			});

			expect(wrapper.findAll('[data-testid="agent-trigger-list-item-alert"]')).toHaveLength(1);
		});
	});

	describe('schedules', () => {
		it('loads tasks and shows the schedule name when non-empty and not New schedule', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask({ name: 'Daily summary' })]);
			const wrapper = mountList();
			await flushPromises();

			expect(getAgentTasksSpy).toHaveBeenCalledWith({}, 'project-id', 'agent-id');
			const text = wrapper.get('[data-testid="agent-triggers-schedule"]').text();
			expect(text).toContain('Daily summary');
			expect(text).not.toContain('agents.builder.triggers.schedule.hourly');
		});

		it.each([
			{ label: 'empty', name: '' },
			{ label: 'whitespace', name: '   ' },
			{ label: 'New schedule', name: 'New schedule' },
			{ label: 'localized default name', name: 'agents.builder.tasks.defaultName' },
		])('falls back to the schedule interval when the name is $label', async ({ name }) => {
			getAgentTasksSpy.mockResolvedValue([makeTask({ name, cronExpression: '0 * * * *' })]);
			const wrapper = mountList();
			await flushPromises();

			expect(wrapper.get('[data-testid="agent-triggers-schedule"]').text()).toContain(
				'agents.builder.triggers.schedule.hourly',
			);
		});

		it('falls back to the custom cron description when the name is New schedule', async () => {
			getAgentTasksSpy.mockResolvedValue([
				makeTask({ name: 'New schedule', cronExpression: '*/15 * * * *' }),
			]);
			const wrapper = mountList();
			await flushPromises();

			expect(wrapper.get('[data-testid="agent-triggers-schedule"]').text()).toContain(
				'Every 15 minutes',
			);
		});

		it('falls back to the task name when the cron cannot be described', async () => {
			getAgentTasksSpy.mockResolvedValue([
				makeTask({ name: 'New schedule', cronExpression: 'not a cron' }),
			]);
			const wrapper = mountList();
			await flushPromises();

			expect(wrapper.get('[data-testid="agent-triggers-schedule"]').text()).toContain(
				'New schedule',
			);
		});

		it('does not load tasks for an unsaved agent', async () => {
			const wrapper = mountList({ agentUnsaved: true });
			await flushPromises();

			expect(getAgentTasksSpy).not.toHaveBeenCalled();
			expect(wrapper.find('[data-testid="agent-triggers-schedule"]').exists()).toBe(false);
		});

		it('reads the enabled state from the task refs', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const taskRefs: AgentJsonTaskConfig[] = [{ type: 'task', id: 'task-1', enabled: false }];
			const wrapper = mountList({ taskRefs });
			await flushPromises();

			expect(wrapper.findComponent({ name: 'N8nSwitch' }).props('modelValue')).toBe(false);
		});

		it('emits toggle-task when the switch changes', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const wrapper = mountList();
			await flushPromises();

			wrapper.findComponent({ name: 'N8nSwitch' }).vm.$emit('update:modelValue', false);

			expect(wrapper.emitted('toggle-task')).toEqual([[{ id: 'task-1', enabled: false }]]);
		});

		it('does not emit toggle-task when disabled', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const wrapper = mountList({ disabled: true });
			await flushPromises();

			wrapper.findComponent({ name: 'N8nSwitch' }).vm.$emit('update:modelValue', false);

			expect(wrapper.emitted('toggle-task')).toBeUndefined();
		});

		it('shows the validation reasons of a task', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const issue: AgentConfigValidationIssue = {
				code: 'missing_required',
				path: 'tasks.0',
				capability: { kind: 'task', id: 'task-1' },
			};
			const wrapper = mountList({ validationIssues: [issue] });
			await flushPromises();

			const row = wrapper.get('[data-testid="agent-triggers-schedule"]');
			expect(row.classes()).toContain('invalid');
			expect(row.text()).toContain('agents.builder.validation.issue.missingRequired');
		});

		it('shows the load error', async () => {
			getAgentTasksSpy.mockRejectedValue(new Error('Load failed'));
			const wrapper = mountList();
			await flushPromises();

			expect(wrapper.text()).toContain('Load failed');
		});

		it('ignores a load result after the agent changes', async () => {
			let resolveFirst: (tasks: AgentTaskDto[]) => void = () => {};
			getAgentTasksSpy.mockReturnValueOnce(
				new Promise<AgentTaskDto[]>((resolve) => {
					resolveFirst = resolve;
				}),
			);
			const wrapper = mountList();
			await wrapper.setProps({ agentId: 'other-agent' });
			await flushPromises();

			resolveFirst([makeTask({ id: 'stale' })]);
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-triggers-schedule"]').exists()).toBe(false);
		});

		it('emits open-task for an existing task', async () => {
			getAgentTasksSpy.mockResolvedValue([makeTask()]);
			const wrapper = mountList();
			await flushPromises();

			await wrapper.get('[data-testid="agent-triggers-schedule"]').trigger('click');

			expect(wrapper.emitted('open-task')?.[0]?.[0]).toEqual(
				expect.objectContaining({ id: 'task-1', enabled: true }),
			);
			expect(openModalWithDataSpy).not.toHaveBeenCalled();
		});
	});

	describe('workflows', () => {
		it('shows a row for each workflow that messages the agent', async () => {
			getAgentWorkflowCallersSpy.mockResolvedValue({
				workflows: [
					{ workflowId: 'wf-1', workflowName: 'Lead enrichment', published: true },
					{ workflowId: 'wf-2', workflowName: 'Weekly digest', published: false },
				],
				inaccessibleCount: 0,
			});
			const wrapper = mountList();
			await flushPromises();

			const rows = wrapper.findAll('[data-testid="agent-triggers-workflow"]');
			expect(rows.map((row) => row.text())).toEqual([
				'agents.builder.triggers.workflow.title:{"workflow":"Lead enrichment"}agents.builder.triggers.workflow.source',
				'agents.builder.triggers.workflow.title:{"workflow":"Weekly digest"}agents.builder.triggers.workflow.source',
			]);
			expect(rows[1].attributes('aria-description')).toBe(
				'agents.builder.triggers.workflow.unpublished',
			);
		});

		it('links each workflow to a new tab', async () => {
			getAgentWorkflowCallersSpy.mockResolvedValue({
				workflows: [{ workflowId: 'wf-1', workflowName: 'Lead enrichment', published: true }],
				inaccessibleCount: 0,
			});
			const wrapper = mountList();
			await flushPromises();

			const link = wrapper.get('[data-testid="agent-triggers-workflow"]');
			expect(link.element.tagName).toBe('A');
			expect(link.attributes()).toMatchObject({
				href: '/workflow/wf-1',
				target: '_blank',
				rel: 'noopener',
			});
		});

		it('shows how many workflows the user cannot access', async () => {
			getAgentWorkflowCallersSpy.mockResolvedValue({
				workflows: makeCallers(1),
				inaccessibleCount: 4,
			});
			const wrapper = mountList();
			await flushPromises();

			expect(wrapper.get('[data-testid="agent-triggers-workflow-inaccessible"]').text()).toBe(
				'agents.builder.triggers.workflow.inaccessible:{"count":"4"}',
			);
			expect(wrapper.findAll('[data-testid="agent-triggers-workflow"]')).toHaveLength(1);
		});

		it('shows the inaccessible count when the user can access no caller', async () => {
			getAgentWorkflowCallersSpy.mockResolvedValue({ workflows: [], inaccessibleCount: 2 });
			const wrapper = mountList();
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-triggers-workflow-inaccessible"]').exists()).toBe(
				true,
			);
			expect(wrapper.find('[data-testid="agent-triggers-workflow"]').exists()).toBe(false);
		});

		it('hides the inaccessible count when the user can access every caller', async () => {
			getAgentWorkflowCallersSpy.mockResolvedValue({
				workflows: makeCallers(2),
				inaccessibleCount: 0,
			});
			const wrapper = mountList();
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-triggers-workflow-inaccessible"]').exists()).toBe(
				false,
			);
		});

		it('shows one row for each workflow when there are 3 or fewer', async () => {
			getAgentWorkflowCallersSpy.mockResolvedValue({
				workflows: makeCallers(3),
				inaccessibleCount: 0,
			});
			const wrapper = mountList();
			await flushPromises();

			expect(wrapper.findAll('[data-testid="agent-triggers-workflow"]')).toHaveLength(3);
			expect(wrapper.find('[data-testid="agent-triggers-workflow-stack"]').exists()).toBe(false);
		});

		it('stacks more than 3 workflows into one row with a count', async () => {
			getAgentWorkflowCallersSpy.mockResolvedValue({
				workflows: makeCallers(4),
				inaccessibleCount: 0,
			});
			const wrapper = mountList();
			await flushPromises();

			const stack = wrapper.find('[data-testid="agent-triggers-workflow-stack"]');
			expect(stack.text()).toBe('agents.builder.triggers.workflow.count:{"count":"4"}');
			expect(wrapper.text()).toContain('agents.builder.triggers.workflow.from');
			expect(wrapper.findAll('[data-testid="agent-triggers-workflow"]')).toHaveLength(0);
		});

		it('lists the stacked workflows as links when the count is clicked', async () => {
			getAgentWorkflowCallersSpy.mockResolvedValue({
				workflows: makeCallers(4),
				inaccessibleCount: 0,
			});
			const wrapper = mountList();
			await flushPromises();

			const stack = wrapper.get('[data-testid="agent-triggers-workflow-stack"]');
			await stack.trigger('click');
			expect(stack.attributes('aria-expanded')).toBe('true');

			const rows = wrapper.findAll('[data-testid="agent-triggers-workflow"]');
			expect(rows.map((row) => row.text())).toEqual([
				'Workflow 1',
				'Workflow 2',
				'Workflow 3',
				'Workflow 4',
			]);
			expect(rows[2].get('a').attributes()).toMatchObject({
				href: '/workflow/wf-3',
				target: '_blank',
				rel: 'noopener',
			});
		});

		it('moves focus into the stacked list on Down, and opens the workflow on Enter', async () => {
			getAgentWorkflowCallersSpy.mockResolvedValue({
				workflows: makeCallers(4),
				inaccessibleCount: 0,
			});
			const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
			const wrapper = mountList();
			await flushPromises();

			const stack = wrapper.get('[data-testid="agent-triggers-workflow-stack"]');
			(stack.element as HTMLElement).focus();
			await stack.trigger('keydown', { key: 'ArrowDown' });
			await flushPromises();

			const listbox = wrapper.get('[role="listbox"]');
			expect(listbox.element.contains(document.activeElement)).toBe(true);

			await listbox.trigger('keydown', { key: 'Enter' });
			await flushPromises();

			expect(openSpy).toHaveBeenCalledWith('/workflow/wf-1', '_blank', 'noopener');
			expect(stack.attributes('aria-expanded')).toBe('false');
			expect(document.activeElement).toBe(stack.element);
			openSpy.mockRestore();
		});

		it('keeps the list open under the pointer when a row or the scroll area takes focus', async () => {
			getAgentWorkflowCallersSpy.mockResolvedValue({
				workflows: makeCallers(10),
				inaccessibleCount: 0,
			});
			const wrapper = mountList();
			await flushPromises();
			const stack = wrapper.get('[data-testid="agent-triggers-workflow-stack"]');
			(stack.element as HTMLElement).focus();
			await stack.trigger('click');

			const content = wrapper.get('[data-testid="agent-triggers-workflow-stack-list"]');
			await content.trigger('pointerenter');
			const row = content.get<HTMLElement>('[role="option"]');
			row.element.focus();
			const card = wrapper.getComponent(N8nHoverCard);
			card.vm.$emit('update:open', false);
			await flushPromises();
			expect(stack.attributes('aria-expanded')).toBe('true');

			const viewport = content.get<HTMLElement>('[data-reka-scroll-area-viewport]');
			viewport.element.focus();
			await flushPromises();
			expect(document.activeElement).toBe(viewport.element);
			expect(stack.attributes('aria-expanded')).toBe('true');

			viewport.element.blur();
			await flushPromises();
			expect(stack.attributes('aria-expanded')).toBe('true');

			await content.trigger('pointerleave');
			card.vm.$emit('update:open', false);
			await flushPromises();
			expect(stack.attributes('aria-expanded')).toBe('false');
		});

		it.each([false, true])(
			'resumes tab navigation from the trigger (shift: %s)',
			async (shiftKey) => {
				getAgentWorkflowCallersSpy.mockResolvedValue({
					workflows: makeCallers(4),
					inaccessibleCount: 0,
				});
				const wrapper = mountList();
				await flushPromises();
				const stack = wrapper.get('[data-testid="agent-triggers-workflow-stack"]');
				await stack.trigger('keydown', { key: 'ArrowDown' });
				await flushPromises();

				const tab = new KeyboardEvent('keydown', {
					key: 'Tab',
					shiftKey,
					bubbles: true,
					cancelable: true,
				});
				document.activeElement?.dispatchEvent(tab);
				await flushPromises();

				expect(stack.attributes('aria-expanded')).toBe('false');
				expect(document.activeElement).toBe(stack.element);
				expect(tab.defaultPrevented).toBe(false);
			},
		);

		it('shows the load error', async () => {
			getAgentWorkflowCallersSpy.mockRejectedValue(new Error('Could not load'));
			const wrapper = mountList();
			await flushPromises();

			expect(wrapper.text()).toContain('Could not load');
		});
	});

	describe('add trigger button', () => {
		it('uses the Add trigger label', () => {
			const wrapper = mountList();

			expect(wrapper.get('[data-testid="agent-triggers-add-trigger"]').text()).toContain(
				'agents.builder.triggers.add',
			);
		});

		it('emits add-channel on click', async () => {
			const wrapper = mountList();

			await wrapper.get('[data-testid="agent-triggers-add-trigger"]').trigger('click');

			expect(wrapper.emitted('add-channel')).toHaveLength(1);
			expect(openModalWithDataSpy).not.toHaveBeenCalled();
		});
	});

	describe('suggested channels', () => {
		it('shows suggestions when the channel list is empty', () => {
			const wrapper = mountList();

			const suggestions = wrapper.get('[data-testid="agent-triggers-suggested-channels"]');
			const labels = suggestions
				.findAll('[role="img"]')
				.map((icon) => icon.attributes('aria-label'));
			expect(labels).toEqual([
				'agents.builder.triggers.suggestions.slack',
				'agents.builder.triggers.suggestions.telegram',
				'agents.builder.triggers.suggestions.discord',
			]);
		});

		it('shows suggestions when only n8n Chat is configured', () => {
			const wrapper = mountList({
				channels: [makeChannel({ type: 'n8n_chat', label: 'n8n Chat' })],
			});

			expect(wrapper.find('[data-testid="agent-triggers-suggested-channels"]').exists()).toBe(true);
		});

		it('hides suggestions when another channel is configured', () => {
			const wrapper = mountList({ channels: [makeChannel()] });

			expect(wrapper.find('[data-testid="agent-triggers-suggested-channels"]').exists()).toBe(
				false,
			);
		});
	});
});

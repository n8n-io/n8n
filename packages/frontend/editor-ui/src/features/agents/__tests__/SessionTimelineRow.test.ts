/* eslint-disable import-x/no-extraneous-dependencies, @typescript-eslint/no-unsafe-assignment -- test-only patterns: @vue/test-utils is a transitive devDep, mock reads */
import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { computed } from 'vue';
import type { TimelineItem } from '../session-timeline.types';
import SessionTimelineRow from '../components/SessionTimelineRow.vue';
import { SESSION_TIMELINE_FIX_ERRORS_KEY } from '@/features/agents/components/agentChatInjectionKeys';

vi.mock('vue-router', () => ({
	useRouter: () => ({ resolve: () => ({ href: '/wf/1' }) }),
}));

vi.mock('@/app/stores/nodeTypes.store', () => ({
	useNodeTypesStore: () => ({
		getNodeType: (name: string) => (name === 'n8n-nodes-base.httpRequest' ? { name } : undefined),
	}),
}));

vi.mock('@/app/utils/formatters/dateFormatter', () => ({
	convertToDisplayDate: () => ({ date: '', time: '00:00' }),
}));

vi.mock('@n8n/utils/string/truncate', () => ({
	truncate: (value: string) => value,
}));

vi.mock('../utils/delegate-tool', () => ({
	delegateLabel: () => 'Sub-agent',
	isDelegateSubAgentTool: () => false,
}));

vi.mock('../utils/toolDisplayName', () => ({
	formatToolNameForDisplay: (name: string) => name,
	resolveToolNameForDisplay: (name: string) => name,
}));

const STUBS = {
	N8nTooltip: { template: '<span><slot /></span>' },
	N8nIcon: {
		props: ['icon', 'size', 'color'],
		template:
			'<span :data-icon="icon" :data-color="color" :data-testid="icon ? `icon-${icon}` : undefined"><slot /></span>',
	},
	SessionTimelinePill: {
		props: ['kind'],
		template: '<span :data-testid="pill" :data-kind="kind" />',
	},
	NodeIcon: {
		props: ['nodeType', 'size'],
		template: '<span data-testid="node-icon" :data-node-type="nodeType.name" :data-size="size" />',
	},
};

function item(partial: Partial<TimelineItem>): TimelineItem {
	return {
		kind: 'tool',
		executionId: 'e1',
		timestamp: 1000,
		toolName: 'http',
		...partial,
	} as TimelineItem;
}

async function renderComponent(it: TimelineItem) {
	return mount(SessionTimelineRow, {
		props: { item: it, selected: false },
		global: { stubs: STUBS },
	});
}

describe('SessionTimelineRow', () => {
	it('renders a skill with its name and pill', async () => {
		const wrapper = await renderComponent(item({ kind: 'skill', skillName: 'Triage' }));

		expect(wrapper.text()).toContain('Triage');
		expect(wrapper.find('[data-kind="skill"]').exists()).toBe(true);
	});

	it('shows the memory activity in a memory row', async () => {
		const onMemoryDeleted = vi.fn();
		const memory = { recalls: {}, flags: {} };
		const wrapper = mount(SessionTimelineRow, {
			props: {
				item: item({ kind: 'memory', memoryAction: 'flag', toolCallId: 'call-1' }),
				selected: false,
				memory,
				projectId: 'project-1',
				agentId: 'agent-1',
				threadId: 'thread-1',
				onMemoryDeleted,
			},
			global: {
				stubs: {
					...STUBS,
					SessionMemoryDetail: {
						props: ['memory', 'threadId'],
						emits: ['deleted'],
						template:
							'<button data-testid="memory-detail" :data-thread-id="threadId" :data-has-memory="memory !== undefined" @click="$emit(\'deleted\')" />',
					},
				},
			},
		});

		expect(wrapper.find('[data-kind="memory"]').exists()).toBe(true);
		expect(wrapper.text()).toContain('Flagged this run');
		const detail = wrapper.find('[data-testid="memory-detail"]');
		expect(detail.attributes()).toMatchObject({
			'data-thread-id': 'thread-1',
			'data-has-memory': 'true',
		});
		await detail.trigger('click');
		expect(onMemoryDeleted).toHaveBeenCalled();
	});

	it('renders the node icon when the node type is available', async () => {
		const wrapper = await renderComponent(
			item({ kind: 'node', nodeType: 'n8n-nodes-base.httpRequest', nodeTypeVersion: 4.2 }),
		);

		expect(wrapper.get('[data-testid="node-icon"]').attributes('data-size')).toBe('20');
		expect(wrapper.find('[data-kind]').exists()).toBe(false);
	});

	it('renders the pill when the node type is unavailable', async () => {
		const wrapper = await renderComponent(item({ kind: 'node', nodeType: 'unknown' }));

		expect(wrapper.find('[data-kind="node"]').exists()).toBe(true);
	});

	it('renders the failure icon for a generic tool soft-failure', async () => {
		const wrapper = await renderComponent(
			item({
				kind: 'tool',
				toolSuccess: true,
				toolOutput: { success: false, error: 'boom' },
			}),
		);
		expect(wrapper.find('[data-icon="circle-alert"][data-color="danger"]').exists()).toBe(true);
	}, 30_000);

	it('renders the failure icon for a workflow soft-failure (success true, status error)', async () => {
		const wrapper = await renderComponent(
			item({
				kind: 'workflow',
				toolSuccess: true,
				toolOutput: { status: 'error', error: 'node X failed' },
			}),
		);
		expect(wrapper.find('[data-icon="circle-alert"][data-color="danger"]').exists()).toBe(true);
	});

	it('renders the guardrail icon and callout instead of an error for a guardrail stop', async () => {
		const wrapper = await renderComponent(
			item({
				kind: 'tool',
				toolOutcome: 'error',
				toolSuccess: false,
				activityStatus: 'failed',
				toolOutput: 'Tool call stopped by guardrail: guardrail.keywords.block',
			}),
		);
		expect(wrapper.find('[data-icon="crosshair"]').exists()).toBe(true);
		expect(wrapper.find('[data-icon="circle-alert"]').exists()).toBe(false);

		await wrapper.find('button').trigger('click');
		expect(wrapper.find('[data-test-id="agent-chat-guardrail-stop-callout"]').exists()).toBe(true);
	});

	it('does not render the failure icon for a successful tool call', async () => {
		const wrapper = await renderComponent(
			item({ kind: 'tool', toolSuccess: true, toolOutput: { ok: true } }),
		);
		expect(wrapper.find('[data-icon="circle-alert"][data-color="danger"]').exists()).toBe(false);
	});

	it('does not render the failure icon for an in-flight tool call', async () => {
		const wrapper = await renderComponent(item({ kind: 'tool', toolSuccess: undefined }));
		expect(wrapper.find('[data-icon="circle-alert"][data-color="danger"]').exists()).toBe(false);
	});

	it.each([
		{
			label: 'a failed execution',
			row: { kind: 'execution-error', executionStatus: 'error' },
			shown: true,
		},
		{ label: 'a successful tool call', row: { kind: 'tool', toolSuccess: true }, shown: false },
		{ label: 'a skill', row: { kind: 'skill', skillName: 'Triage' }, shown: false },
		{ label: 'a user message', row: { kind: 'user', content: 'hello' }, shown: false },
	] as const)('shows the Fix with Assistant button for $label: $shown', ({ row, shown }) => {
		const wrapper = mount(SessionTimelineRow, {
			props: { item: item(row), selected: false },
			global: {
				stubs: STUBS,
				provide: {
					[SESSION_TIMELINE_FIX_ERRORS_KEY as symbol]: {
						isAvailable: computed(() => true),
						fixErrors: vi.fn(),
					},
				},
			},
		});

		expect(wrapper.find('[data-test-id="timeline-execution-error-fix"]').exists()).toBe(shown);
	});

	it.each([
		{ toolSuccess: false, available: true, shown: true },
		{ toolSuccess: false, available: false, shown: false },
		{ toolSuccess: true, available: true, shown: false },
	])(
		'shows the expanded capability action with toolSuccess=$toolSuccess and Assistant availability=$available: $shown',
		async ({ toolSuccess, available, shown }) => {
			const fixErrors = vi.fn();
			const wrapper = mount(SessionTimelineRow, {
				props: { item: item({ toolSuccess }), selected: false },
				global: {
					stubs: STUBS,
					provide: {
						[SESSION_TIMELINE_FIX_ERRORS_KEY as symbol]: {
							isAvailable: computed(() => available),
							fixErrors,
						},
					},
				},
			});
			const selector = '[data-test-id="timeline-capability-error-fix"]';

			expect(wrapper.find(selector).exists()).toBe(false);
			await wrapper.get('button[aria-expanded]').trigger('click');
			const button = wrapper.find(selector);
			expect(button.exists()).toBe(shown);
			if (shown) {
				await button.trigger('click');
				expect(fixErrors).toHaveBeenCalledOnce();
			}
		},
	);

	it('does not render the failure icon for non-tool kinds', async () => {
		const wrapper = await renderComponent(item({ kind: 'user', toolSuccess: false }));
		expect(wrapper.find('[data-icon="circle-alert"][data-color="danger"]').exists()).toBe(false);
	});
});

it('shows task titles and translated statuses in a signal row', async () => {
	const wrapper = await renderComponent(
		item({
			kind: 'background-task-signal',
			backgroundJobSignal: {
				tasks: [{ id: 'job-1', title: 'Check invoices', kind: 'subagent', status: 'failed' }],
			},
		}),
	);
	expect(wrapper.text()).toContain('Check invoices • Failed');
	expect(wrapper.find('[data-kind="background-task-signal"]').exists()).toBe(true);
});

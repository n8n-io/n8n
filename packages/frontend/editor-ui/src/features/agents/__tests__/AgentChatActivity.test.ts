import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import type { PolicyViolation } from '@n8n/api-types';
import { createTestProject } from '@/features/collaboration/projects/__tests__/utils';
import AgentChatActivity from '../components/AgentChatActivity.vue';
import { usePostHog } from '@/app/stores/posthog.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import {
	AGENT_PENDING_WAKEUP_IDS_KEY,
	AGENT_TOOL_STEP_LABEL_KEY,
} from '../components/agentChatInjectionKeys';
import {
	AGENTS_CHAT_INTERACTION_EXTENSIONS,
	type AgentsChatHostEventItem,
} from '@/features/ai/shared/agentsChat/interactionRegistry';
import type { ToolCall } from '@/features/ai/shared/agentsChat/types';
import {
	TEST_HOST_EVENT,
	TEST_OUTPUT_TOOL_NAME,
	TestHostEvent,
	testToolOutputExtension,
} from '@/features/ai/shared/agentsChat/__tests__/fixtures/testInteractionExtension';
import { TOOL_CALL_STATE } from '../constants';
import { DELEGATE_SUB_AGENT_TOOL_NAME } from '../utils/delegate-tool';
import { WRITE_TODOS_TOOL_NAME } from '../utils/write-todos-tool';

vi.mock('@n8n/design-system', () => ({
	N8nAiActivityStep: {
		props: [
			'label',
			'hasContent',
			'loading',
			'error',
			'hideErrorCallout',
			'errorIcon',
			'errorIconColor',
		],
		data: () => ({ isOpen: false }),
		computed: {
			labelParts(this: { label: string }): string[] {
				return this.label.split(' · ');
			},
		},
		template: `
			<div>
				<button v-if="hasContent" type="button" @click="isOpen = !isOpen">
					{{ labelParts[0] }}
				</button>
				<span v-else>{{ labelParts[0] }}</span>
				<template v-for="part in labelParts.slice(1)" :key="part">
					<span> · </span>
					<span data-testid="tool-step-summary">{{ part }}</span>
				</template>
				<span
					v-if="error"
					data-testid="tool-step-warning"
					:title="error"
					:data-error-icon="errorIcon"
					:data-error-icon-color="errorIconColor"
				>⚠</span>
				<div v-if="error && !hideErrorCallout" data-test-id="tool-step-error">
					<slot name="errorCallout">{{ error }}</slot>
				</div>
				<div v-if="isOpen"><slot /></div>
			</div>
		`,
	},
	N8nAiActivityStepGroup: {
		props: ['label', 'size', 'loading'],
		template:
			'<div data-test-id="n8n-ai-activity-step-group" :data-loading="String(loading)"><slot /></div>',
	},
	N8nButton: {
		props: ['size', 'variant'],
		emits: ['click'],
		template:
			'<button type="button" @click.stop="$emit(\'click\')"><slot name="icon" /><slot /></button>',
	},
	N8nCodeBlock: {
		props: ['code', 'language'],
		template: '<pre :data-language="language">{{ code }}</pre>',
	},
	N8nCallout: {
		props: ['theme'],
		template: '<div v-bind="$attrs"><slot /><slot name="trailingContent" /></div>',
	},
	N8nSpinner: { name: 'N8nSpinner', props: ['type', 'size'], template: '<span />' },
	N8nIcon: {
		template: '<i :data-icon="icon" />',
		props: ['icon', 'size'],
	},
	N8nLink: {
		props: ['underline', 'size'],
		emits: ['click'],
		template: '<a href="#" @click="$emit(\'click\', $event)"><slot /></a>',
	},
	N8nMarkdownEditor: {
		template: '<div data-test-id="ai-activity-tool-details">{{ modelValue }}</div>',
		props: ['modelValue', 'readonly', 'variant', 'showToolbar', 'maxHeight'],
	},
	N8nTooltip: { template: '<div><slot /></div>', props: ['content', 'placement'] },
	N8nAiActivityStepResultSection: { template: '<div><slot /></div>' },
	N8nText: { template: '<span><slot /></span>' },
}));

vi.mock('@/features/ai/shared/components/ChatMarkdown/ChatMarkdown.vue', () => ({
	default: { props: ['content', 'streaming'], template: '<div>{{ content }}</div>' },
}));

vi.mock('@n8n/frontend-module-type-availability-policies', async (importOriginal) => ({
	...(await importOriginal<object>()),
	ContactAdminModal: {
		props: ['open', 'typeName', 'kind', 'audience'],
		template:
			'<div v-if="open" data-test-id="contact-admin-modal" :data-audience="audience">{{ typeName }}</div>',
	},
}));

vi.mock('@/app/stores/nodeTypes.store', () => ({
	useNodeTypesStore: () => ({
		getNodeType: () => undefined,
		loadNodeTypesIfNotLoaded: async () => {},
	}),
}));

vi.mock('@/features/credentials/credentials.store', () => ({
	useCredentialsStore: () => ({
		getCredentialTypeByName: () => undefined,
		fetchCredentialTypes: async () => {},
	}),
}));

vi.mock('@n8n/i18n', () => {
	const i18n = {
		translations: {
			'agentSessions.status.cancelled': 'Canceled',
			'agentSessions.waiting.wakingUpIn': 'Waking up in {duration}',
			'agentSessions.waiting.wakingUpSoon': 'Waking up soon',
			'agentSessions.waiting.scheduledFor': 'Scheduled for {time}',
			'agents.chat.plan.error.rejected':
				'The plan change was rejected. Expand this step for details.',
			'agents.chat.toolNames.webSearch': 'Web search',
			'agents.chat.toolNames.flagMemory': 'Memory noted',
			'agents.chat.toolNames.wakeup': 'Scheduling',
			'agents.chat.toolNames.wakeupCancel': 'Canceling wakeup',
			'agents.chat.toolNames.wakeupList': 'Checking schedule',
			'agents.chat.toolStep.inputRejected': 'Invalid input',
			'instanceAi.tools.agent_builder_search_nodes': 'Search nodes',
			'agents.chat.difficulty.low': 'Low',
			'agents.chat.difficulty.medium': 'Medium',
			'agents.chat.difficulty.high': 'High',
			'agents.chat.writeTodos.status.inProgress': 'In progress',
			'agents.chat.writeTodos.status.pending': 'Pending',
			'agents.chat.writeTodos.status.completed': 'Completed',
			'agents.chat.writeTodos.status.blocked': 'Blocked',
			'agents.chat.writeTodos.status.cancelled': 'Cancelled',
			'agents.chat.writeTodos.hint.difficulty': 'Difficulty',
			'agents.chat.writeTodos.hint.subAgent': 'Sub-agent',
			'agents.chat.writeTodos.hint.expectedOutput': 'Expected output',
			'agents.chat.toolPolicyRefusal.reason': '{name} is restricted on this instance.',
			'agents.chat.toolPolicyRefusal.reason.project': '{name} is restricted in this project.',
			'agents.chat.toolGuardrailStop.call.label': 'Tool call stopped by Guardrail {type}',
			'agents.chat.toolGuardrailStop.result.label': 'Tool result blocked by Guardrail {type}',
			'agents.builder.guardrails.kind.keywords': 'Blocked Keywords',
			'agents.builder.guardrails.kind.pii': 'PII detection',
			'typeAvailabilityPolicies.restrictedNode.scope.instance': 'Restricted on this instance',
			'typeAvailabilityPolicies.restrictedNode.scope.project': 'Restricted in this project',
			'typeAvailabilityPolicies.restrictedNode.contactAdmin': 'Contact instance admin',
			'typeAvailabilityPolicies.restrictedNode.contactProjectAdmin': 'Contact project admin',
		} as Record<string, string>,
		baseText(
			key: string,
			opts?: {
				interpolate?: {
					name?: string;
					count?: string;
					type?: string;
					duration?: string;
					time?: string;
				};
			},
		) {
			if (key === 'agents.chat.delegate.label' && opts?.interpolate?.name) {
				return `Sub-agent · ${opts.interpolate.name}`;
			}
			if (key === 'agents.chat.delegate.labelFallback') return 'Sub-agent';
			if (key === 'agents.chat.writeTodos.label') return 'Task list';
			if (key === 'agents.chat.writeTodos.summary.one' && opts?.interpolate?.count) {
				return `${opts.interpolate.count} task`;
			}
			if (key === 'agents.chat.writeTodos.summary.other' && opts?.interpolate?.count) {
				return `${opts.interpolate.count} tasks`;
			}
			if (key === 'agents.chat.writeTodos.summary.done') return 'done';
			const template = this.translations[key];
			let text = template ?? key;
			if (template && opts?.interpolate?.type) {
				text = text.replace('{type}', opts.interpolate.type);
			}
			if (opts?.interpolate?.name) {
				text = text.replace('{name}', opts.interpolate.name);
			}
			if (opts?.interpolate?.duration) {
				text = text.replace('{duration}', opts.interpolate.duration);
			}
			if (opts?.interpolate?.time) {
				text = text.replace('{time}', opts.interpolate.time);
			}
			return text;
		},
	};

	return { useI18n: () => i18n };
});

vi.mock('../composables/useSubAgentNames', () => ({
	useSubAgentNames: () => ({ subAgentNameById: { value: new Map() } }),
}));

function mountSteps(
	toolCalls: ToolCall[],
	extra: {
		canFixWithAssistant?: boolean;
		executionId?: string;
		dismissedToolCallIds?: string[];
		testRun?: boolean;
	} = {},
) {
	return mount(AgentChatActivity, {
		props: { toolCalls, projectId: 'project-1', ...extra },
	});
}

describe('AgentChatActivity', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	describe('run order and settled work', () => {
		const search: ToolCall = { tool: 'search', toolCallId: 'tc-1', state: TOOL_CALL_STATE.DONE };
		const failed: ToolCall = {
			tool: 'build',
			toolCallId: 'tc-2',
			state: TOOL_CALL_STATE.ERROR,
			output: 'Build failed',
		};
		const parts = [
			{ type: 'reasoning' as const, segment: { id: 'r1', content: 'Find it.', endTime: 2 } },
			{ type: 'tool-call' as const, toolCallId: 'tc-1' },
			{
				type: 'text' as const,
				key: 'narration',
				text: 'Checking the result.',
				messageId: 'a1',
			},
			{ type: 'tool-call' as const, toolCallId: 'tc-2' },
		];

		function rowKinds(wrapper: ReturnType<typeof mount>): Array<string | undefined> {
			return wrapper
				.findAll(
					'[data-test-id="agent-chat-thinking-block"], [data-test-id="ai-activity-text"], [data-test-id="ai-activity-tool"]',
				)
				.map((element) => element.attributes('data-test-id'));
		}

		it('shows the reasoning, the tool calls and the narration in the order of the run', () => {
			const wrapper = mount(AgentChatActivity, {
				props: {
					toolCalls: [search, failed],
					thinking: { segments: [], active: false },
					parts,
				},
			});

			expect(rowKinds(wrapper)).toEqual([
				'ai-activity-text',
				'ai-activity-tool',
				'ai-activity-text',
				'ai-activity-tool',
			]);
			expect(wrapper.find('[data-test-id="ai-activity-work-group"]').exists()).toBe(false);
		});

		it('collapses the settled steps and keeps the fix callout outside them', () => {
			const wrapper = mount(AgentChatActivity, {
				props: {
					toolCalls: [search, failed],
					thinking: { segments: [], active: false },
					parts,
					collapsed: true,
					workDurationSec: 12,
					canFixWithAssistant: true,
					executionId: 'execution-1',
				},
			});

			const group = wrapper.get('[data-test-id="ai-activity-work-group"]');
			expect(group.find('[data-test-id="ai-activity-text"]').exists()).toBe(true);
			const callout = wrapper.get('[data-test-id="agent-chat-tool-fix-with-assistant-callout"]');
			expect(group.element.contains(callout.element)).toBe(false);
		});
	});

	it.each([
		{ state: TOOL_CALL_STATE.CANCELLED, output: 'Tool call canceled' },
		{
			state: TOOL_CALL_STATE.ERROR,
			output: 'Error: Tool call stopped by guardrail: tasks-cancelled',
		},
	])('shows canceled work without an error or repair action: $state', (cancellation) => {
		const wrapper = mountSteps(
			[{ tool: 'update_plan', toolCallId: 'tc-canceled', ...cancellation }],
			{ canFixWithAssistant: true, executionId: 'execution-1' },
		);

		expect(wrapper.get('[data-testid="tool-step-summary"]').text()).toBe('Canceled');
		expect(wrapper.find('[data-testid="tool-step-warning"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="tool-step-error"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(
			false,
		);
	});

	it('names the workflow tool of a skill after its workflow', async () => {
		const posthogStore = usePostHog();
		vi.mocked(posthogStore.isVariantEnabled).mockReturnValue(true);
		vi.mocked(useWorkflowsListStore().searchWorkflows).mockResolvedValue([
			{ id: 'chatwf1', name: 'Lucky code' },
		] as Awaited<ReturnType<ReturnType<typeof useWorkflowsListStore>['searchWorkflows']>>);

		const wrapper = mountSteps([
			{ tool: 'workflow_chatwf1', toolCallId: 'tc-skill', state: TOOL_CALL_STATE.DONE },
		]);
		await flushPromises();

		expect(wrapper.text()).toContain('Lucky code');
		expect(wrapper.text()).not.toContain('Workflow chatwf1');
	});

	it('keeps other guardrail refusals visible as tool errors', () => {
		const error = 'Error: Tool call stopped by guardrail: tool.blocked';
		const wrapper = mountSteps(
			[{ tool: 'lookup', toolCallId: 'tc-error', state: TOOL_CALL_STATE.ERROR, output: error }],
			{ canFixWithAssistant: true, executionId: 'execution-1' },
		);

		expect(wrapper.get('[data-testid="tool-step-warning"]').attributes('title')).toBe(error);
		expect(wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(true);
	});

	it('shows the guardrail callout for a stopped tool call and keeps it out of the fix flow', async () => {
		const wrapper = mountSteps(
			[
				{
					tool: 'search_web',
					toolCallId: 'tc-stopped',
					state: TOOL_CALL_STATE.ERROR,
					output: 'GuardrailStopError: Tool call stopped by guardrail: guardrail.keywords.g1',
				},
			],
			{ canFixWithAssistant: true, executionId: 'execution-1' },
		);

		await wrapper.get('button').trigger('click');

		const callout = wrapper.get('[data-test-id="agent-chat-guardrail-stop-callout"]');
		expect(callout.text()).toBe('Tool call stopped by Guardrail Blocked Keywords');
		// The step's icon is the blue crosshair, not the danger triangle.
		const warning = wrapper.get('[data-testid="tool-step-warning"]');
		expect(warning.attributes('data-error-icon')).toBe('crosshair');
		expect(warning.attributes('data-error-icon-color')).toBe('--icon-color--info');
		// Standalone: the step's danger callout stays away, so nothing nests it.
		expect(wrapper.find('[data-test-id="tool-step-error"]').exists()).toBe(false);
		// A guardrail stops by design: no repair action and no fix aggregation.
		expect(wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(
			false,
		);
		expect(
			wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant-callout"]').exists(),
		).toBe(false);
	});

	it('does not call a stopped tool call refused when its check could not run', async () => {
		const toolCalls: ToolCall[] = [
			{
				tool: 'search_web',
				toolCallId: 'tc-1',
				state: TOOL_CALL_STATE.ERROR,
				output: 'GuardrailStopError: Tool call stopped by guardrail: guardrail.keywords.g1',
				simulation: { route: 'blocked', reason: 'not_simulatable', detail: 'The check failed.' },
			},
		];
		const wrapper = mount(AgentChatActivity, {
			props: {
				toolCalls,
				guardrailCheckFailures: [
					{ guardrailName: 'Policy', stage: 'before', toolName: 'search_web', toolCallId: 'tc-1' },
				],
			},
			global: { stubs: { AgentToolCallRouteList: true } },
		});
		await wrapper.get('button').trigger('click');

		expect(wrapper.find('[data-test-id="agent-chat-guardrail-stop-callout"]').exists()).toBe(false);
		expect(wrapper.get('[data-testid="tool-step-warning"]').attributes('title')).toContain(
			'agents.chat.guardrailCheckFailed.toolCall',
		);
		expect(wrapper.getComponent({ name: 'AgentToolCallRouteList' }).props('calls')).toEqual([
			expect.objectContaining({ toolCallId: 'tc-1', guardrailCheckFailed: true }),
		]);
	});

	it('shows the refusal of the parent when a check of its sub-agent could not run', async () => {
		const wrapper = mount(AgentChatActivity, {
			props: {
				toolCalls: [
					{
						tool: 'delegate_subagent',
						toolCallId: 'tc-1',
						state: TOOL_CALL_STATE.ERROR,
						output: 'GuardrailStopError: Tool result blocked by guardrail: guardrail.pii.g2',
					},
				],
				guardrailCheckFailures: [
					{
						guardrailName: 'Policy',
						stage: 'before',
						toolName: 'search_web',
						toolCallId: 'tc-1',
						subAgent: true,
					},
				],
			},
			global: { stubs: { AgentToolCallRouteList: true } },
		});
		await wrapper.get('button').trigger('click');

		expect(wrapper.get('[data-test-id="agent-chat-guardrail-stop-callout"]').text()).toBe(
			'Tool result blocked by Guardrail PII detection',
		);
	});

	it('names the guardrail kind for an after-stage stop', async () => {
		const wrapper = mountSteps(
			[
				{
					tool: 'search_web',
					toolCallId: 'tc-blocked-result',
					state: TOOL_CALL_STATE.ERROR,
					output: 'GuardrailStopError: Tool result blocked by guardrail: guardrail.pii.g2',
				},
			],
			{ canFixWithAssistant: true, executionId: 'execution-1' },
		);

		await wrapper.get('button').trigger('click');

		expect(wrapper.get('[data-test-id="agent-chat-guardrail-stop-callout"]').text()).toBe(
			'Tool result blocked by Guardrail PII detection',
		);
	});

	it('accepts an Error-prefixed stop and a runtime stop code verbatim', async () => {
		for (const output of [
			'Error: Tool call stopped by guardrail: guardrail.keywords.g1',
			'GuardrailStopError: Tool call stopped by guardrail: guardrail.keywords.keywords_j5dfng',
		]) {
			const wrapper = mountSteps(
				[{ tool: 'search_web', toolCallId: 'tc-stopped', state: TOOL_CALL_STATE.ERROR, output }],
				{ canFixWithAssistant: true, executionId: 'execution-1' },
			);

			await wrapper.get('button').trigger('click');

			expect(wrapper.get('[data-test-id="agent-chat-guardrail-stop-callout"]').text()).toBe(
				'Tool call stopped by Guardrail Blocked Keywords',
			);
		}
	});

	it('keeps an unknown guardrail kind on the regular error path', () => {
		const error = 'GuardrailStopError: Tool call stopped by guardrail: guardrail.unknown-kind.g1';
		const wrapper = mountSteps(
			[{ tool: 'lookup', toolCallId: 'tc-error', state: TOOL_CALL_STATE.ERROR, output: error }],
			{ canFixWithAssistant: true, executionId: 'execution-1' },
		);

		expect(wrapper.find('[data-test-id="agent-chat-guardrail-stop-callout"]').exists()).toBe(false);
		expect(wrapper.get('[data-testid="tool-step-warning"]').attributes('title')).toBe(error);
		expect(wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(true);
	});

	it('excludes a guardrail stop from the failures the fix action reports', async () => {
		const wrapper = mountSteps(
			[
				{
					tool: 'search_web',
					toolCallId: 'tc-stopped',
					state: TOOL_CALL_STATE.ERROR,
					output: 'GuardrailStopError: Tool call stopped by guardrail: guardrail.keywords.g1',
				},
				{
					tool: 'fetch_url',
					toolCallId: 'tc-failed',
					state: TOOL_CALL_STATE.ERROR,
					output: 'Error: connect ECONNREFUSED',
				},
			],
			{ canFixWithAssistant: true, executionId: 'execution-1' },
		);

		await wrapper.get('[data-test-id="agent-chat-tool-fix-with-assistant"]').trigger('click');
		const failures = wrapper.emitted('fixWithAssistant')?.[0]?.[0] as
			| Array<{ toolCallId: string }>
			| undefined;
		expect(failures).toHaveLength(1);
		expect(failures?.[0]).toMatchObject({ toolCallId: 'tc-failed' });
	});

	it.each([
		{
			tool: 'update_plan',
			state: TOOL_CALL_STATE.DONE,
			output: { error: 'invalid_plan', message: 'New items must be Pending' },
		},
		{
			tool: 'update_plan',
			state: TOOL_CALL_STATE.ERROR,
			output: { error: 'invalid_plan', message: 'Missing dependency' },
		},
		{
			tool: 'close_plan',
			state: TOOL_CALL_STATE.DONE,
			output: { error: 'conflict', message: 'Read the current plan before another write' },
		},
		{
			tool: 'update_plan',
			state: TOOL_CALL_STATE.ERROR,
			output: { error: 'conflict', message: 'Read the current plan before another write' },
		},
	])('keeps a recoverable $tool error compact in state $state', async (call) => {
		for (const canFixWithAssistant of [false, true]) {
			const toolCall = { ...call, toolCallId: 'tc-plan', input: { expectedRevision: 4 } };
			const wrapper = mountSteps([toolCall], { canFixWithAssistant, executionId: 'exec-1' });
			expect(wrapper.get('[data-testid="tool-step-warning"]').attributes('title')).toBe(
				'The plan change was rejected. Expand this step for details.',
			);
			expect(wrapper.find('[data-test-id="tool-step-error"]').exists()).toBe(false);
			expect(wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(
				false,
			);
			expect(wrapper.find('pre').exists()).toBe(false);
			await wrapper.get('button').trigger('click');
			const details = wrapper.findAll('pre');
			expect(details[0].text()).toBe(JSON.stringify(toolCall.input, null, 2));
			expect(details[1].text()).toBe(
				typeof call.output === 'string' ? call.output : JSON.stringify(call.output, null, 2),
			);
			expect(wrapper.find('[data-test-id="tool-step-error"]').exists()).toBe(false);
			wrapper.unmount();
		}
	});

	it.each([
		['update_plan', { error: 'Database connection failed' }],
		['update_plan', { error: 'unavailable', message: 'Missing thread context' }],
		['update_plan', 'Unexpected failure containing AI_InvalidToolInputError'],
		['update_plan', 'AI_InvalidToolInputError: Invalid input for tool another_tool: Invalid uuid'],
		['search_nodes', 'AI_InvalidToolInputError: Invalid input for tool search_nodes: Invalid name'],
		['search_nodes', { error: 'conflict' }],
		// A schema rejection that is still an error after its turn had no successful retry.
		[
			'update_plan',
			{ error: 'AI_InvalidToolInputError: Invalid input for tool update_plan: Invalid uuid' },
		],
		['create_plan', 'Error: AI_InvalidToolInputError: Invalid input for tool create_plan: x'],
	])('keeps existing failure handling for %s with %j', (tool, output) => {
		const call: ToolCall = { tool, output, state: TOOL_CALL_STATE.ERROR, toolCallId: 'tc-error' };
		const withoutFix = mountSteps([call]);
		expect(withoutFix.find('[data-test-id="tool-step-error"]').exists()).toBe(true);
		const withFix = mountSteps([call], { canFixWithAssistant: true, executionId: 'exec-1' });
		expect(withFix.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(true);
	});

	it('shows a call with rejected input as a quiet failed attempt', () => {
		const call: ToolCall = {
			tool: 'search_text',
			toolCallId: 'tc-invalid',
			state: TOOL_CALL_STATE.DONE,
			inputRejected: true,
			input: { pattern: 'adoption', C: 3 },
			output: 'Invalid input for tool search_text: unknown key `C`. Allowed keys: `pattern`.',
		};
		const wrapper = mountSteps([call], { canFixWithAssistant: true, executionId: 'exec-1' });
		expect(wrapper.text()).toContain('Invalid input');
		expect(wrapper.find('[data-test-id="tool-step-error"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="tool-step-warning"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(
			false,
		);
	});

	it('shows rejected input without a successful retry as an error with a repair action', () => {
		const call: ToolCall = {
			tool: 'search_text',
			toolCallId: 'tc-invalid',
			state: TOOL_CALL_STATE.ERROR,
			inputRejected: true,
			input: { pattern: 'adoption', C: 3 },
			output: 'Invalid input for tool search_text: unknown key `C`. Allowed keys: `pattern`.',
		};
		const wrapper = mountSteps([call], { canFixWithAssistant: true, executionId: 'exec-1' });
		expect(wrapper.find('[data-testid="tool-step-warning"]').attributes('title')).toContain(
			'unknown key `C`',
		);
		expect(wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(true);
	});

	it('keeps a rejected call visible after a successful retry without adding it to fixable errors', async () => {
		const rejected: ToolCall = {
			tool: 'update_plan',
			toolCallId: 'tc-rejected',
			state: TOOL_CALL_STATE.ERROR,
			output: { error: 'invalid_plan', message: 'Missing dependency' },
		};
		const wrapper = mountSteps([rejected], {
			canFixWithAssistant: true,
			executionId: 'exec-1',
		});
		await wrapper.setProps({
			toolCalls: [
				rejected,
				{
					tool: 'update_plan',
					toolCallId: 'tc-retry',
					state: TOOL_CALL_STATE.DONE,
					output: { revision: 5 },
				},
			],
		});
		expect(wrapper.findAll('[data-testid="tool-step-warning"]')).toHaveLength(1);
		expect(wrapper.find('[data-test-id="tool-step-error"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(
			false,
		);
		await wrapper.setProps({
			toolCalls: [
				rejected,
				{
					tool: 'search_nodes',
					toolCallId: 'tc-failed',
					state: TOOL_CALL_STATE.ERROR,
					output: 'Connection failed',
				},
			],
		});
		const callout = wrapper.get('[data-test-id="agent-chat-tool-fix-with-assistant-callout"]');
		expect(callout.text()).toContain('Connection failed');
		expect(callout.text()).not.toContain('Missing dependency');
		await wrapper.get('[data-test-id="agent-chat-tool-fix-with-assistant"]').trigger('click');
		expect(wrapper.emitted('fixWithAssistant')).toEqual([
			[[expect.objectContaining({ toolCallId: 'tc-failed' })]],
		]);
	});

	it.each([
		[TOOL_CALL_STATE.PENDING, 'true'],
		[TOOL_CALL_STATE.RUNNING, 'true'],
		[TOOL_CALL_STATE.SUSPENDED, 'false'],
		[TOOL_CALL_STATE.DONE, 'false'],
	])('sets grouped tool-call loading for a %s child to %s', (state, expectedLoading) => {
		const wrapper = mountSteps([
			{
				tool: 'search_nodes',
				toolCallId: 'tc-active',
				state,
			},
			{
				tool: 'search_nodes',
				toolCallId: 'tc-done',
				state: TOOL_CALL_STATE.DONE,
			},
		]);

		expect(
			wrapper.find('[data-test-id="n8n-ai-activity-step-group"]').attributes('data-loading'),
		).toBe(expectedLoading);
	});

	it('renders native web search tool calls as expandable', async () => {
		const wrapper = mountSteps([
			{
				tool: 'openai.web_search',
				toolCallId: 'tc-web-search',
				state: TOOL_CALL_STATE.DONE,
				input: { query: 'n8n agents' },
				output: { results: [{ title: 'Agents documentation' }] },
			},
		]);

		expect(wrapper.text()).toContain('Web search');
		expect(wrapper.find('button').exists()).toBe(true);

		await wrapper.find('button').trigger('click');
		expect(wrapper.text()).toContain('n8n agents');
		expect(wrapper.text()).toContain('Agents documentation');
	});

	it('makes generic tool steps with output data expandable', async () => {
		const wrapper = mountSteps([
			{
				tool: 'agent_builder_search_nodes',
				toolCallId: 'tc-1',
				state: TOOL_CALL_STATE.DONE,
				output: { nodes: ['Slack'] },
			},
		]);

		expect(wrapper.text()).toContain('Search nodes');
		expect(wrapper.find('[data-testid="tool-step-summary"]').exists()).toBe(false);
		expect(wrapper.find('button').exists()).toBe(true);

		await wrapper.find('button').trigger('click');
		expect(wrapper.text()).toContain('Slack');
	});

	it('shows JSON tool data as JSON and other text as plain text', async () => {
		const wrapper = mountSteps([
			{
				tool: 'workspace_execute_command',
				toolCallId: 'tc-shell',
				state: TOOL_CALL_STATE.DONE,
				input: { command: 'ls' },
				output: 'README.md\npackage.json',
			},
		]);

		await wrapper.get('button').trigger('click');
		const [input, output] = wrapper.findAll('pre');
		expect(input.attributes('data-language')).toBe('json');
		expect(output.attributes('data-language')).toBe('plaintext');
		expect(output.text()).toBe('README.md\npackage.json');
	});

	it('shows the host output of a finished call inside its step, below the default input', async () => {
		const wrapper = mount(AgentChatActivity, {
			props: {
				toolCalls: [
					{
						tool: TEST_OUTPUT_TOOL_NAME,
						toolCallId: 'tc-rows',
						state: TOOL_CALL_STATE.DONE,
						input: { limit: 2 },
						output: { rows: [{ id: 1 }] },
					},
				],
				projectId: 'project-1',
			},
			global: {
				provide: {
					[AGENTS_CHAT_INTERACTION_EXTENSIONS]: computed(() => [testToolOutputExtension]),
				},
			},
		});

		expect(wrapper.find('[data-testid="test-tool-output"]').exists()).toBe(false);
		await wrapper.get('button').trigger('click');

		const output = wrapper.get('[data-testid="test-tool-output"]');
		expect(output.text()).toContain('{"rows":[{"id":1}]}');
		// The host renders the output label, so the chat does not add a second one.
		const label = wrapper.get('[data-testid="test-tool-output-label"]').text();
		expect(label).not.toBe('');
		expect(wrapper.text().split(label)).toHaveLength(2);
		const blocks = wrapper.findAll('pre');
		expect(blocks).toHaveLength(1);
		expect(blocks[0].text()).toContain('"limit": 2');
	});

	it('keeps the default output of a call that failed, even when a host renders its output', async () => {
		const wrapper = mount(AgentChatActivity, {
			props: {
				toolCalls: [
					{
						tool: TEST_OUTPUT_TOOL_NAME,
						toolCallId: 'tc-rows',
						state: TOOL_CALL_STATE.ERROR,
						input: { limit: 2 },
						output: { error: 'No access' },
					},
				],
				projectId: 'project-1',
			},
			global: {
				provide: {
					[AGENTS_CHAT_INTERACTION_EXTENSIONS]: computed(() => [testToolOutputExtension]),
				},
			},
		});

		await wrapper.get('button').trigger('click');
		expect(wrapper.find('[data-testid="test-tool-output"]').exists()).toBe(false);
	});

	it('does not make generic tool steps without data expandable', () => {
		const wrapper = mountSteps([
			{
				tool: 'agent_builder_search_nodes',
				toolCallId: 'tc-2',
				state: TOOL_CALL_STATE.DONE,
			},
		]);

		expect(wrapper.text()).toContain('Search nodes');
		expect(wrapper.find('button').exists()).toBe(false);
	});

	it('labels a legacy builder tool name from persisted history', () => {
		const wrapper = mountSteps([
			{
				tool: 'search_nodes',
				toolCallId: 'tc-legacy',
				state: TOOL_CALL_STATE.DONE,
			},
		]);

		expect(wrapper.text()).toContain('Search nodes');
	});

	it('shows a completed memory flag as a compact acknowledgement', () => {
		const running = mountSteps([
			{
				tool: 'flag_memory',
				toolCallId: 'tc-memory-running',
				state: TOOL_CALL_STATE.RUNNING,
				input: { content: 'Remember this.' },
			},
		]);
		expect(running.text()).toContain('Flag memory');
		expect(running.text()).not.toContain('Memory noted');

		const missingResult = mountSteps([
			{
				tool: 'flag_memory',
				toolCallId: 'tc-memory-no-result',
				state: TOOL_CALL_STATE.DONE,
				input: { content: 'Remember this.' },
			},
		]);
		expect(missingResult.text()).toContain('Flag memory');
		expect(missingResult.text()).not.toContain('Memory noted');

		const completed = mountSteps([
			{
				tool: 'flag_memory',
				toolCallId: 'tc-memory-done',
				state: TOOL_CALL_STATE.DONE,
				input: { content: 'Remember this.' },
				output: { status: 'noted' },
			},
		]);
		expect(completed.text()).toContain('Memory noted');
		expect(completed.find('button').exists()).toBe(false);
		expect(completed.find('[data-test-id="ai-activity-tool-details"]').exists()).toBe(false);
	});

	it('shows wakeup_timers list and cancel action labels in chat while staying expandable', () => {
		const running = mountSteps([
			{
				tool: 'wakeup_timers',
				toolCallId: 'tc-wakeup-running',
				state: TOOL_CALL_STATE.RUNNING,
				input: { action: 'list' },
			},
		]);
		expect(running.text()).toContain('Scheduling');

		const listed = mountSteps([
			{
				tool: 'wakeup_timers',
				toolCallId: 'tc-wakeup-list',
				state: TOOL_CALL_STATE.DONE,
				input: { action: 'list' },
				output: { timers: [] },
			},
		]);
		expect(listed.text()).toContain('Checking schedule');
		expect(listed.text()).not.toContain('Scheduling');
		expect(listed.find('button').exists()).toBe(true);

		const cancelled = mountSteps([
			{
				tool: 'wakeup_timers',
				toolCallId: 'tc-wakeup-cancel',
				state: TOOL_CALL_STATE.DONE,
				input: { action: 'cancel', timerId: 'timer-1' },
				output: { cancelled: true, timerId: 'timer-1' },
			},
		]);
		expect(cancelled.text()).toContain('Canceling wakeup');
		expect(cancelled.text()).not.toContain('Scheduling');
		expect(cancelled.find('button').exists()).toBe(true);
	});

	it('updates scheduled wakeup label reactively as time passes and when cancelled', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
			const pendingIds = ref<ReadonlySet<string>>(new Set(['timer-1']));
			const wrapper = mount(AgentChatActivity, {
				props: {
					projectId: 'project-1',
					toolCalls: [
						{
							tool: 'wakeup_timers',
							toolCallId: 'tc-wakeup-schedule',
							state: TOOL_CALL_STATE.DONE,
							input: { action: 'schedule', delaySeconds: 120, reason: 'Check status' },
							output: {
								status: 'scheduled',
								timerId: 'timer-1',
								wakeAt: '2026-12-14T12:02:00.000Z',
							},
						},
					],
				},
				global: {
					provide: {
						[AGENT_PENDING_WAKEUP_IDS_KEY as symbol]: computed(() => pendingIds.value),
					},
				},
			});

			expect(wrapper.text()).toContain('Waking up in 2m');

			await vi.advanceTimersByTimeAsync(60_000);
			expect(wrapper.text()).toContain('Waking up in 1m');

			await vi.advanceTimersByTimeAsync(65_000);
			expect(wrapper.text()).toContain('Waking up soon');

			pendingIds.value = new Set();
			await flushPromises();
			expect(wrapper.text()).toContain('Scheduled for');
			expect(wrapper.text()).not.toContain('Waking up');

			wrapper.unmount();
		} finally {
			vi.useRealTimers();
		}
	});

	it('shows "Scheduled for" instead of a countdown when a future wakeup is no longer pending', () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
			const wrapper = mount(AgentChatActivity, {
				props: {
					projectId: 'project-1',
					toolCalls: [
						{
							tool: 'wakeup_timers',
							toolCallId: 'tc-wakeup-cancelled',
							state: TOOL_CALL_STATE.DONE,
							input: { action: 'schedule', delaySeconds: 3600, reason: 'Check status' },
							output: {
								status: 'scheduled',
								timerId: 'timer-cancelled',
								wakeAt: '2026-12-14T13:00:00.000Z',
							},
						},
					],
				},
				global: {
					provide: {
						[AGENT_PENDING_WAKEUP_IDS_KEY as symbol]: computed(() => new Set<string>()),
					},
				},
			});

			expect(wrapper.text()).toContain('Scheduled for');
			expect(wrapper.text()).not.toContain('Waking up in');
			wrapper.unmount();
		} finally {
			vi.useRealTimers();
		}
	});

	it('shows one Fix with Assistant callout with deduplicated failures', async () => {
		const errored: ToolCall = {
			tool: 'search_nodes',
			toolCallId: 'tc-err',
			state: TOOL_CALL_STATE.ERROR,
			output: 'Repeated failure',
			startTime: 1_000,
			endTime: 1_250,
		};

		const withoutFix = mountSteps([errored]);
		expect(withoutFix.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(
			false,
		);

		const withoutExecutionId = mountSteps([errored], { canFixWithAssistant: true });
		expect(
			withoutExecutionId.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists(),
		).toBe(false);

		const doneTool = mountSteps(
			[{ ...errored, state: TOOL_CALL_STATE.DONE, toolCallId: 'tc-ok' }],
			{ canFixWithAssistant: true, executionId: 'exec-1' },
		);
		expect(doneTool.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(
			false,
		);

		const withFix = mountSteps(
			[
				errored,
				{
					tool: 'list_credentials',
					toolCallId: 'tc-err-2',
					state: TOOL_CALL_STATE.ERROR,
					output: '  Repeated failure  ',
				},
				{
					tool: 'http_request',
					toolCallId: 'tc-err-3',
					state: TOOL_CALL_STATE.ERROR,
					output: 'Different failure',
				},
			],
			{
				canFixWithAssistant: true,
				executionId: 'exec-1',
			},
		);
		const callouts = withFix.findAll('[data-test-id="agent-chat-tool-fix-with-assistant-callout"]');
		expect(callouts).toHaveLength(1);
		expect(callouts[0].findAll('li')).toHaveLength(2);
		expect(callouts[0].text().match(/Repeated failure/g)).toHaveLength(1);
		expect(callouts[0].text().match(/Different failure/g)).toHaveLength(1);
		const fixButtons = withFix.findAll('[data-test-id="agent-chat-tool-fix-with-assistant"]');
		expect(fixButtons).toHaveLength(1);
		await fixButtons[0].trigger('click');
		expect(withFix.emitted('fixWithAssistant')).toEqual([
			[
				[
					{
						toolCallId: 'tc-err',
						toolName: 'search_nodes',
						toolDisplayName: 'Search nodes',
						error: 'Repeated failure',
						startedAt: 1_000,
						endedAt: 1_250,
					},
					{
						toolCallId: 'tc-err-2',
						toolName: 'list_credentials',
						toolDisplayName: 'List credentials',
						error: 'Repeated failure',
					},
					{
						toolCallId: 'tc-err-3',
						toolName: 'http_request',
						toolDisplayName: 'Http request',
						error: 'Different failure',
					},
				],
			],
		]);
	});

	it('hides dismissed tool errors and emits only the ones still shown', async () => {
		const stillShown = mountSteps(
			[
				{
					tool: 'search_nodes',
					toolCallId: 'tc-gone',
					state: TOOL_CALL_STATE.ERROR,
					output: 'Old failure',
				},
				{
					tool: 'http_request',
					toolCallId: 'tc-stay',
					state: TOOL_CALL_STATE.ERROR,
					output: 'Still broken',
				},
			],
			{
				canFixWithAssistant: true,
				executionId: 'exec-1',
				dismissedToolCallIds: ['tc-gone'],
			},
		);

		const callout = stillShown.find('[data-test-id="agent-chat-tool-fix-with-assistant-callout"]');
		expect(callout.exists()).toBe(true);
		expect(callout.text()).toContain('Still broken');
		expect(callout.text()).not.toContain('Old failure');

		await stillShown.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').trigger('click');
		expect(stillShown.emitted('fixWithAssistant')).toEqual([
			[
				[
					{
						toolCallId: 'tc-stay',
						toolName: 'http_request',
						toolDisplayName: 'Http request',
						error: 'Still broken',
					},
				],
			],
		]);

		const allDismissed = mountSteps(
			[
				{
					tool: 'search_nodes',
					toolCallId: 'tc-gone',
					state: TOOL_CALL_STATE.ERROR,
					output: 'Old failure',
				},
			],
			{
				canFixWithAssistant: true,
				executionId: 'exec-1',
				dismissedToolCallIds: ['tc-gone'],
			},
		);
		expect(
			allDismissed.find('[data-test-id="agent-chat-tool-fix-with-assistant-callout"]').exists(),
		).toBe(false);
	});

	it('shows a generic error when the failed tool output is empty', () => {
		const wrapper = mountSteps([
			{
				tool: 'search_nodes',
				toolCallId: 'tc-err',
				state: TOOL_CALL_STATE.ERROR,
				output: {},
			},
		]);

		expect(wrapper.find('[data-test-id="tool-step-error"]').text()).toBe(
			'agents.chat.toolError.generic',
		);
		expect(wrapper.text()).not.toContain('{}');
	});

	it('shows Fix with Assistant outside the tool group when a multi-tool turn has an error', () => {
		const wrapper = mountSteps(
			[
				{
					tool: 'search_nodes',
					toolCallId: 'tc-ok',
					state: TOOL_CALL_STATE.DONE,
					output: { nodes: ['Slack'] },
				},
				{
					tool: 'search_nodes',
					toolCallId: 'tc-err',
					state: TOOL_CALL_STATE.ERROR,
					output: 'Tool failed',
				},
			],
			{ canFixWithAssistant: true, executionId: 'exec-1' },
		);

		expect(wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant"]').exists()).toBe(true);
		const callout = wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant-callout"]');
		expect(callout.find('ul').exists()).toBe(false);
		expect(callout.text()).toContain('Tool failed');

		const group = wrapper.find('[data-test-id="n8n-ai-activity-step-group"]');
		expect(group.exists()).toBe(true);
		expect(group.find('[data-test-id="agent-chat-tool-fix-with-assistant-callout"]').exists()).toBe(
			false,
		);
		expect(
			wrapper.find('[data-test-id="agent-chat-tool-fix-with-assistant-callout"]').exists(),
		).toBe(true);
	});

	it('shows incomplete task count in write_todos summary', async () => {
		const wrapper = mountSteps([
			{
				tool: WRITE_TODOS_TOOL_NAME,
				toolCallId: 'tc-todos',
				state: TOOL_CALL_STATE.DONE,
				output: {
					status: 'ok',
					todoCount: 3,
					todos: [
						{ id: 'a', content: 'Research APIs', status: 'in_progress', difficulty: 'high' },
						{ id: 'b', content: 'Write summary', status: 'pending', difficulty: 'medium' },
						{ id: 'c', content: 'Ship release', status: 'completed', difficulty: 'low' },
					],
				},
			},
		]);

		expect(wrapper.text()).toContain('Task list');
		expect(wrapper.text()).toContain('·');
		expect(wrapper.find('[data-testid="tool-step-summary"]').text()).toContain('2 tasks');
		expect(wrapper.find('[data-testid="tool-step-summary"]').text()).not.toContain('3 tasks');

		await wrapper.find('button').trigger('click');
		expect(wrapper.find('[data-test-id="ai-activity-tool-details"]').text()).toContain(
			'Research APIs',
		);
	});

	it('shows done summary when all write_todos tasks are completed', async () => {
		const wrapper = mountSteps([
			{
				tool: WRITE_TODOS_TOOL_NAME,
				toolCallId: 'tc-todos-done',
				state: TOOL_CALL_STATE.DONE,
				output: {
					status: 'ok',
					todoCount: 2,
					todos: [
						{ id: 'a', content: 'Research APIs', status: 'completed', difficulty: 'high' },
						{ id: 'b', content: 'Write summary', status: 'completed', difficulty: 'medium' },
					],
				},
			},
		]);

		expect(wrapper.text()).toContain('Task list');
		expect(wrapper.text()).toContain('·');
		expect(wrapper.find('[data-testid="tool-step-summary"]').text()).toContain('done');

		await wrapper.find('button').trigger('click');
		expect(wrapper.find('[data-test-id="ai-activity-tool-details"]').text()).toContain(
			'Research APIs',
		);
		expect(wrapper.find('[data-test-id="ai-activity-tool-details"]').text()).toContain(
			'Write summary',
		);
	});

	it('keeps delegate_subagent expandable behavior', async () => {
		const wrapper = mountSteps([
			{
				tool: DELEGATE_SUB_AGENT_TOOL_NAME,
				toolCallId: 'tc-delegate',
				state: TOOL_CALL_STATE.DONE,
				input: { subAgentId: 'inline', taskName: 'research_api', difficulty: 'high' },
				output: {
					status: 'completed',
					answer: 'Child answer',
					model: 'anthropic/claude-haiku-4-5',
				},
			},
		]);

		expect(wrapper.text()).toContain('Sub-agent');
		expect(wrapper.text()).toContain('·');
		const metadata = wrapper
			.findAll('[data-testid="tool-step-summary"]')
			.map((item) => item.text());
		expect(metadata).toEqual(['Research api', 'High']);

		await wrapper.find('button').trigger('click');
		expect(wrapper.find('[data-test-id="ai-activity-tool-details"]').text()).toBe('Child answer');
	});

	it('renders live child progress instead of raw input while delegate_subagent is running', async () => {
		const wrapper = mountSteps([
			{
				tool: DELEGATE_SUB_AGENT_TOOL_NAME,
				toolCallId: 'tc-delegate',
				state: TOOL_CALL_STATE.RUNNING,
				input: { subAgentId: 'inline', taskName: 'research_api', difficulty: 'high' },
				childProgress: {
					text: 'Looking things up',
					reasoningSegments: [],
					steps: [
						{ toolCallId: 'child-tc-1', toolName: 'web_search', running: true },
						{ toolCallId: 'child-tc-2', toolName: 'search_nodes', running: false },
					],
				},
			},
		]);

		await wrapper.find('button').trigger('click');
		expect(wrapper.find('[data-test-id="ai-activity-tool-children"]').exists()).toBe(true);
		expect(wrapper.text()).toContain('Looking things up');
		expect(wrapper.text()).not.toContain('subAgentId');

		// The child's steps render through this same component, so they get the
		// parent chat's tool labels and its multi-step grouping.
		expect(wrapper.find('[data-test-id="n8n-ai-activity-step-group"]').exists()).toBe(true);
		expect(wrapper.text()).toContain('Web search');
		expect(wrapper.text()).toContain('Search nodes');
	});

	it('renders the settled answer when child progress has been cleared', async () => {
		const wrapper = mountSteps([
			{
				tool: DELEGATE_SUB_AGENT_TOOL_NAME,
				toolCallId: 'tc-delegate',
				state: TOOL_CALL_STATE.DONE,
				input: { subAgentId: 'inline', taskName: 'research_api', difficulty: 'high' },
				output: {
					status: 'completed',
					answer: 'Final child answer',
				},
			},
		]);

		await wrapper.find('button').trigger('click');
		expect(wrapper.find('[data-test-id="ai-activity-tool-details"]').text()).toBe(
			'Final child answer',
		);
		expect(wrapper.find('[data-test-id="ai-activity-tool-children"]').exists()).toBe(false);
	});

	it('renders the answer once alongside the child trace on a settled delegate row', async () => {
		const wrapper = mountSteps([
			{
				tool: DELEGATE_SUB_AGENT_TOOL_NAME,
				toolCallId: 'tc-delegate',
				state: TOOL_CALL_STATE.DONE,
				input: { subAgentId: 'inline', taskName: 'research_api', difficulty: 'high' },
				output: {
					status: 'completed',
					answer: 'Final child answer',
				},
				childProgress: {
					text: 'Final child answer',
					reasoningSegments: [],
					steps: [{ toolCallId: 'child-tc-1', toolName: 'web_search', running: false }],
				},
			},
		]);

		await wrapper.find('button').trigger('click');
		// The child's streamed text is what becomes the delegate answer, so a
		// settled row renders it once — not again from the trace.
		expect(wrapper.findAll('[data-test-id="ai-activity-tool-details"]')).toHaveLength(1);
		expect(wrapper.find('[data-test-id="ai-activity-tool-details"]').text()).toBe(
			'Final child answer',
		);
		expect(wrapper.find('[data-test-id="ai-activity-tool-children"]').exists()).toBe(true);
		expect(wrapper.text()).toContain('Web search');
		expect(wrapper.text()).not.toContain('subAgentId');
	});

	it('renders the child tool calls above the answer', async () => {
		const wrapper = mountSteps([
			{
				tool: DELEGATE_SUB_AGENT_TOOL_NAME,
				toolCallId: 'tc-delegate',
				state: TOOL_CALL_STATE.DONE,
				input: { subAgentId: 'inline', taskName: 'research_api' },
				output: { status: 'completed', answer: 'Final child answer' },
				childProgress: {
					text: '',
					reasoningSegments: [],
					steps: [{ toolCallId: 'child-tc-1', toolName: 'web_search', running: false }],
				},
			},
		]);

		await wrapper.find('button').trigger('click');
		const text = wrapper.text();
		expect(text.indexOf('Web search')).toBeLessThan(text.indexOf('Final child answer'));
	});

	it('groups a single child tool call in a test run', async () => {
		const wrapper = mountSteps(
			[
				{
					tool: DELEGATE_SUB_AGENT_TOOL_NAME,
					toolCallId: 'tc-delegate',
					state: TOOL_CALL_STATE.RUNNING,
					input: { subAgentId: 'inline', taskName: 'research_api' },
					childProgress: {
						text: '',
						reasoningSegments: [],
						steps: [{ toolCallId: 'child-tc-1', toolName: 'web_search', running: false }],
					},
				},
			],
			{ testRun: true },
		);

		await wrapper.find('button').trigger('click');
		const childProgress = wrapper.get('[data-test-id="ai-activity-tool-children"]');
		expect(childProgress.find('[data-test-id="n8n-ai-activity-step-group"]').exists()).toBe(true);
		expect(childProgress.text()).toContain('Web search');
	});

	it('still renders the child text when a failed delegation has no answer', async () => {
		const wrapper = mountSteps([
			{
				tool: DELEGATE_SUB_AGENT_TOOL_NAME,
				toolCallId: 'tc-delegate',
				state: TOOL_CALL_STATE.RUNNING,
				input: { subAgentId: 'inline', taskName: 'research_api', difficulty: 'high' },
				childProgress: {
					text: 'Partial work before it died',
					reasoningSegments: [],
					steps: [],
				},
			},
		]);

		await wrapper.find('button').trigger('click');
		expect(wrapper.text()).toContain('Partial work before it died');
	});

	it('skips reasoning segments whose content the provider never revealed', async () => {
		const wrapper = mountSteps([
			{
				tool: DELEGATE_SUB_AGENT_TOOL_NAME,
				toolCallId: 'tc-delegate',
				state: TOOL_CALL_STATE.DONE,
				input: { subAgentId: 'inline', taskName: 'research_api' },
				output: { status: 'completed', answer: 'Final child answer' },
				childProgress: {
					text: '',
					reasoningSegments: [
						{ id: 'r-1', content: '' },
						{ id: 'r-2', content: 'Weighing the sources.' },
						{ id: 'r-3', content: '' },
					],
					steps: [],
				},
			},
		]);

		await wrapper.find('button').trigger('click');
		const childThinking = wrapper.find('[data-test-id="agent-chat-delegate-child-thinking"]');
		await childThinking.find('button').trigger('click');

		const segments = childThinking.findAll('[data-test-id="ai-thinking-step-segment"]');
		expect(segments).toHaveLength(1);
		expect(segments[0].text()).toContain('Weighing the sources.');
	});

	describe('policy-refused tool calls', () => {
		function refusedCall(violation: Partial<PolicyViolation> = {}): ToolCall {
			return {
				tool: 'search_nodes',
				toolCallId: 'tc-refused',
				state: TOOL_CALL_STATE.ERROR,
				output: {
					isPolicyRefusal: true,
					message: 'Blocked by policy',
					violations: [
						{
							kind: 'node-type-unavailable',
							checkId: 'check-1',
							message: 'Not allowed',
							subject: 'slack',
							scope: 'instance',
							...violation,
						},
					],
					instruction: 'Ask the user to pick another tool.',
				},
			};
		}

		it('names the project scope and sends the user to the project admins', async () => {
			useTypeAvailabilityPoliciesStore().policyProject = createTestProject({ id: 'project-1' });
			const wrapper = mountSteps([refusedCall({ scope: 'project', projectId: 'project-1' })]);
			const callout = wrapper.get('[data-test-id="tool-step-error"]');

			expect(wrapper.get('[data-testid="tool-step-warning"]').attributes('title')).toBe(
				'Restricted in this project',
			);
			expect(callout.text()).toContain('Search nodes is restricted in this project.');
			const link = callout.get('[data-test-id="agent-chat-tool-policy-refusal-contact-admin"]');
			expect(link.text()).toBe('Contact project admin');
			await link.trigger('click');
			expect(callout.get('[data-test-id="contact-admin-modal"]').attributes('data-audience')).toBe(
				'project',
			);
		});

		it('shows a lock with the scope line as tooltip', () => {
			const icon = mountSteps([refusedCall()]).get('[data-testid="tool-step-warning"]');
			expect(icon.attributes('data-error-icon')).toBe('lock');
			expect(icon.attributes('title')).toBe('Restricted on this instance');
		});

		it('keeps the default error icon for a non-refusal error', () => {
			const wrapper = mountSteps([
				{
					tool: 'search_nodes',
					toolCallId: 'tc-err',
					state: TOOL_CALL_STATE.ERROR,
					output: 'Boom',
				},
			]);
			expect(
				wrapper.get('[data-testid="tool-step-warning"]').attributes('data-error-icon'),
			).toBeUndefined();
		});

		it('shows the refusal reason and a contact-admin link in the callout', () => {
			const wrapper = mountSteps([refusedCall()]);
			const callout = wrapper.get('[data-test-id="tool-step-error"]');
			// Node types are not loaded in this test, so the step label names the subject.
			expect(callout.text()).toContain('Search nodes is restricted on this instance.');
			expect(
				callout.find('[data-test-id="agent-chat-tool-policy-refusal-contact-admin"]').exists(),
			).toBe(true);
		});

		it('hides the raw Output section even when expanded, unlike a normal error', async () => {
			const refusedWrapper = mountSteps([refusedCall()]);
			await refusedWrapper.get('button').trigger('click');
			expect(refusedWrapper.find('pre').exists()).toBe(false);

			const normalErrorWrapper = mountSteps([
				{
					tool: 'search_nodes',
					toolCallId: 'tc-err',
					state: TOOL_CALL_STATE.ERROR,
					output: { foo: 'bar' },
				},
			]);
			await normalErrorWrapper.get('button').trigger('click');
			expect(normalErrorWrapper.find('pre').exists()).toBe(true);
		});

		it('excludes a refusal from fixable failures while a normal error stays fixable', async () => {
			const normalError: ToolCall = {
				tool: 'search_nodes',
				toolCallId: 'tc-normal',
				state: TOOL_CALL_STATE.ERROR,
				output: 'Connection failed',
			};
			const wrapper = mountSteps([normalError, refusedCall()], {
				canFixWithAssistant: true,
				executionId: 'exec-1',
			});

			const fixCallout = wrapper.get('[data-test-id="agent-chat-tool-fix-with-assistant-callout"]');
			expect(fixCallout.text()).toContain('Connection failed');
			expect(fixCallout.text()).not.toContain('is restricted on this instance');
			expect(wrapper.find('[data-test-id="agent-chat-tool-policy-refusal"]').exists()).toBe(true);

			await wrapper.get('[data-test-id="agent-chat-tool-fix-with-assistant"]').trigger('click');
			expect(wrapper.emitted('fixWithAssistant')).toEqual([
				[[expect.objectContaining({ toolCallId: 'tc-normal' })]],
			]);
		});
	});
});

describe('AgentChatActivity — output files', () => {
	it('renders the files of a tool output as attachments below the step', () => {
		const toolCall: ToolCall = {
			tool: 'generate_image',
			toolCallId: 'tc-image',
			state: TOOL_CALL_STATE.DONE,
			output: {
				status: 'success',
				data: [{ binary: { data: 'aid-1' } }],
				files: [{ fileId: 'aid-1', fileName: 'cat.png', mimeType: 'image/png', sizeBytes: 3 }],
			},
		};
		const wrapper = mount(AgentChatActivity, {
			props: { toolCalls: [toolCall], projectId: 'p1', agentId: 'a1' },
			global: {
				stubs: {
					AgentChatMessageAttachments: {
						props: ['attachments'],
						template:
							'<div data-test-id="tool-output-files">{{ JSON.stringify(attachments) }}</div>',
					},
				},
			},
		});

		expect(JSON.parse(wrapper.get('[data-test-id="tool-output-files"]').text())).toEqual([
			{ fileId: 'aid-1', fileName: 'cat.png', mimeType: 'image/png', sizeBytes: 3 },
		]);
	});

	it('does not render the reply files of n8n Chat below the step', () => {
		const toolCall: ToolCall = {
			tool: 'chat_action',
			toolCallId: 'tc-respond',
			state: TOOL_CALL_STATE.DONE,
			output: {
				ok: true,
				files: [{ fileId: 'aid-1', fileName: 'cat.png', mimeType: 'image/png', sizeBytes: 3 }],
			},
		};
		const wrapper = mount(AgentChatActivity, {
			props: { toolCalls: [toolCall], projectId: 'p1', agentId: 'a1' },
			global: {
				stubs: {
					AgentChatMessageAttachments: {
						props: ['attachments'],
						template:
							'<div data-test-id="tool-output-files">{{ JSON.stringify(attachments) }}</div>',
					},
				},
			},
		});

		expect(wrapper.find('[data-test-id="tool-output-files"]').exists()).toBe(false);
	});

	it('renders the files of a tool output in a group of tool steps', () => {
		const toolCalls: ToolCall[] = [
			{
				tool: 'search',
				toolCallId: 'tc-search',
				state: TOOL_CALL_STATE.DONE,
				output: { status: 'success' },
			},
			{
				tool: 'generate_image',
				toolCallId: 'tc-image',
				state: TOOL_CALL_STATE.DONE,
				output: {
					status: 'success',
					data: [{ binary: { data: 'aid-1' } }],
					files: [{ fileId: 'aid-1', fileName: 'cat.png', mimeType: 'image/png', sizeBytes: 3 }],
				},
			},
		];
		const wrapper = mount(AgentChatActivity, {
			props: { toolCalls, projectId: 'p1', agentId: 'a1' },
			global: {
				stubs: {
					AgentChatMessageAttachments: {
						props: ['attachments'],
						template:
							'<div data-test-id="tool-output-files">{{ JSON.stringify(attachments) }}</div>',
					},
				},
			},
		});

		const lists = wrapper.findAll('[data-test-id="tool-output-files"]');
		expect(lists).toHaveLength(1);
		expect(JSON.parse(lists[0].text())).toEqual([
			{ fileId: 'aid-1', fileName: 'cat.png', mimeType: 'image/png', sizeBytes: 3 },
		]);
	});

	it('renders the files that a delegated sub-agent returned below the delegate step', () => {
		const file = { fileId: 'f-1', fileName: 'chart.png', mimeType: 'image/png', sizeBytes: 9 };
		const wrapper = mount(AgentChatActivity, {
			props: {
				toolCalls: [
					{
						tool: DELEGATE_SUB_AGENT_TOOL_NAME,
						toolCallId: 'tc-delegate',
						state: TOOL_CALL_STATE.DONE,
						input: { subAgentId: 'inline', taskName: 'draw_chart' },
						output: { status: 'completed', answer: 'Done', files: [file] },
					},
				],
				projectId: 'p1',
				agentId: 'a1',
			},
			global: {
				stubs: {
					AgentChatMessageAttachments: {
						props: ['attachments'],
						template:
							'<div data-test-id="tool-output-files">{{ JSON.stringify(attachments) }}</div>',
					},
				},
			},
		});

		expect(JSON.parse(wrapper.get('[data-test-id="tool-output-files"]').text())).toEqual([file]);
	});
});

describe('AgentChatActivity — host events', () => {
	const item: AgentsChatHostEventItem = {
		event: { id: 'approval-1', name: TEST_HOST_EVENT.TOOL_CALL, payload: { toolCallId: 'tc-2' } },
		message: { id: 'assistant-1', role: 'assistant', content: '' },
		component: TestHostEvent,
		placement: 'tool-call',
	};

	/** The children of `element` in order: a host event as its placement, a step as its text. */
	function order(element: Element): string[] {
		return [...element.children]
			.map(
				(child) =>
					child
						.querySelector('[data-testid="agent-chat-host-event"]')
						?.getAttribute('data-placement') ??
					child.textContent?.trim() ??
					'',
			)
			.filter(Boolean);
	}

	it.each([
		{
			name: 'in a group of steps',
			toolCalls: [
				{ tool: 'search_nodes', toolCallId: 'tc-1', state: TOOL_CALL_STATE.DONE },
				{ tool: 'web_search', toolCallId: 'tc-2', state: TOOL_CALL_STATE.DONE },
			],
			container: '[data-test-id="n8n-ai-activity-step-group"]',
			expected: ['Search nodes', 'tool-call', 'Web search'],
		},
		{
			name: 'for a single step',
			toolCalls: [{ tool: 'web_search', toolCallId: 'tc-2', state: TOOL_CALL_STATE.DONE }],
			container: '[data-test-id="ai-activity-trace"]',
			expected: ['tool-call', 'Web search'],
		},
	])(
		'renders the host events of a call right before its step, $name',
		({ toolCalls, container, expected }) => {
			const wrapper = mount(AgentChatActivity, {
				props: { toolCalls, hostEvents: new Map([['tc-2', [item]]]) },
			});

			expect(order(wrapper.get(container).element)).toEqual(expected);
			expect(wrapper.get('[data-testid="test-host-event"]').find('em').text()).toBe('assistant-1');
		},
	);
});

describe('AgentChatActivity, host tool labels', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	const searchCall: ToolCall = {
		tool: 'search_nodes',
		toolCallId: 'tc-search',
		input: { queries: ['gmail'] },
		state: TOOL_CALL_STATE.RUNNING,
	};

	it('names a step with the label of the host', () => {
		const wrapper = mount(AgentChatActivity, {
			props: { toolCalls: [searchCall], projectId: 'project-1' },
			global: {
				provide: {
					[AGENT_TOOL_STEP_LABEL_KEY as symbol]: (tool: string) =>
						tool === 'search_nodes' ? 'Searching for gmail' : undefined,
				},
			},
		});

		expect(wrapper.text()).toContain('Searching for gmail');
	});

	it('keeps its own label when the host gives none', () => {
		const wrapper = mount(AgentChatActivity, {
			props: { toolCalls: [searchCall], projectId: 'project-1' },
			global: { provide: { [AGENT_TOOL_STEP_LABEL_KEY as symbol]: () => undefined } },
		});

		expect(wrapper.text()).toContain('Search nodes');
		expect(wrapper.text()).not.toContain('Searching for gmail');
	});
});

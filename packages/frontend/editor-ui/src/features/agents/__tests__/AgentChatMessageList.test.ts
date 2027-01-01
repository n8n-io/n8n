import { createPinia, setActivePinia } from 'pinia';
import { AGENT_BUILDER_STANDALONE_KEY } from '../components/agentBuilderInjectionKeys';
import { AGENT_ATTACHMENT_URL_KEY } from '../components/agentChatInjectionKeys';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import en from '@n8n/i18n/locales/en.json';
import type { INodeTypeDescription } from 'n8n-workflow';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { computed, h } from 'vue';
import AgentChatMessageList from '../components/AgentChatMessageList.vue';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { mockedStore } from '@/__tests__/utils';
import type {
	AgentsChatHostEvent,
	ChatMessage,
	ToolCall,
} from '@/features/ai/shared/agentsChat/types';
import { planMessage, planTask, planView } from './fixtures/agent-plan';
import { AGENTS_CHAT_INTERACTION_EXTENSIONS } from '@/features/ai/shared/agentsChat/interactionRegistry';
import { createStoppedMessage } from '@/features/ai/shared/agentsChat/messageMappers';
import { INTERACTION_EXTENSION_TOOL_NAME } from '@/features/ai/shared/agentsChat/constants';
import {
	TEST_EXTENSION_KEY,
	TEST_HOST_EVENT,
	TEST_RESULT_TOOL_NAME,
	testHostEventExtensions,
	testToolFooterExtension,
	testToolResultExtension,
} from '@/features/ai/shared/agentsChat/__tests__/fixtures/testInteractionExtension';

const copySpy = vi.fn();

vi.mock('@n8n/composables/useClipboard', () => ({
	useClipboard: function useClipboard() {
		return { copy: copySpy };
	},
}));

vi.mock('@n8n/design-system', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/design-system')>()),
	N8nAiActivityStep: {
		props: ['label', 'loading'],
		data: () => ({ open: false }),
		template:
			'<section><button :aria-expanded="open" @click="open = !open">{{ label }}</button><div v-if="open"><slot /></div></section>',
	},

	N8nChatMessage: {
		name: 'N8nChatMessage',
		props: ['role'],
		template:
			'<section data-testid="chat-message-shell" :data-role="role"><div data-testid="shell-content"><slot /></div><div data-testid="shell-actions"><slot name="actions" /></div><div data-testid="shell-after-actions"><slot name="after-actions" /></div></section>',
	},
	N8nChatActions: {
		props: {
			content: { type: String, default: '' },
			showCopy: { type: Boolean, default: true },
			showReadAloud: { type: Boolean, default: true },
		},
		setup: function setup(props: { content: string }) {
			function copyContent() {
				return copySpy(props.content);
			}
			return { copyContent };
		},
		template: `<div v-bind="$attrs">
			<button v-if="showCopy" data-test-id="agent-chat-message-copy" @click="copyContent" />
			<button v-if="showReadAloud" data-test-id="agent-chat-message-read-aloud" />
			<slot />
		</div>`,
	},
	N8nIcon: { template: '<i />' },
	N8nChatToken: { props: ['label', 'icon'], template: '<span v-bind="$attrs">{{ label }}</span>' },
	N8nSpinner: { template: '<span />' },
	N8nLink: { props: ['to', 'theme', 'size', 'underline'], template: '<a :href="to"><slot /></a>' },
	N8nIconButton: {
		template: '<button v-bind="$attrs" @click="$emit(\'click\')">{{ icon }}</button>',
		props: ['icon', 'variant', 'size'],
		emits: ['click'],
	},
	N8nTooltip: { template: '<div><slot /><slot name="content" /></div>' },
	N8nText: {
		template: '<span v-bind="$attrs"><slot /></span>',
		props: ['size', 'color', 'tag'],
	},
	N8nCallout: {
		template:
			'<div v-bind="$attrs"><slot /><slot name="actions" /><slot name="trailingContent" /></div>',
		props: ['theme', 'icon', 'iconless', 'slim'],
	},
	N8nButton: {
		name: 'N8nButton',
		template:
			'<button v-bind="$attrs" @click="$emit(\'click\')"><slot name="icon" /><slot /></button>',
		emits: ['click'],
		props: ['variant', 'size'],
	},
}));

vi.mock('@/features/agents/components/AgentMarkdownChunk.vue', () => ({
	default: {
		name: 'AgentMarkdownChunk',
		template: '<div data-testid="markdown-chunk">{{ source }}</div>',
		props: ['source', 'canOpenBuild'],
		emits: ['open-build'],
	},
}));

/**
 * Renders the `thinking` prop as the old thinking block did, so the tests can
 * check the label, state, duration, and host events of the thinking step.
 */
vi.mock('@/features/agents/components/AgentChatActivity.vue', async () => {
	const { default: AgentChatHostEvents } = await vi.importActual<
		typeof import('@/features/agents/components/AgentChatHostEvents.vue')
	>('@/features/agents/components/AgentChatHostEvents.vue');
	return {
		default: {
			name: 'AgentChatActivity',
			components: { AgentChatHostEvents },
			template: `<div
				data-test-id="activity-stub"
				:data-collapsed="String(Boolean(collapsed))"
				:data-parts="(parts ?? []).map((part) => part.type === 'text' ? 'text:' + part.text : part.type).join('|')"
			>
				<AgentChatHostEvents v-if="thinking?.hostEvents?.length" :items="thinking.hostEvents" />
				<section
					v-if="thinking?.segments.length"
					data-test-id="shared-thinking-block"
					:data-active="thinking.active ? 'true' : 'false'"
					:data-idle-label="thinking.idleLabel"
				>
					<div v-for="segment in thinking.segments" :key="segment.id" data-test-id="shared-reasoning-block">{{ segment.content }}</div>
				</section>
				<button
					data-test-id="tool-steps-fix-stub"
					@click="$emit('fixWithAssistant', [{
						toolCallId: 'tc-1',
						toolName: 'http_request',
						toolDisplayName: 'HTTP request',
						error: 'boom',
						startedAt: 1000,
						endedAt: 1250
					}])"
				/>
			</div>`,
			props: [
				'toolCalls',
				'thinking',
				'projectId',
				'agentId',
				'canFixWithAssistant',
				'executionId',
				'hostEvents',
				'parts',
				'collapsed',
				'workDurationSec',
			],
			emits: ['fixWithAssistant'],
		},
	};
});

vi.mock('@/features/agents/components/interactive/InteractiveCard.vue', () => ({
	default: {
		name: 'InteractiveCardStub',
		template:
			'<div data-testid="interactive-card-stub" :data-tool-call-id="payload.toolCallId" :data-run-id="payload.runId || \'\'" />',
		props: ['payload'],
	},
}));

vi.mock('@/features/agents/components/AgentBudgetNoticeCard.vue', () => ({
	default: {
		template:
			'<div data-testid="agent-budget-notice-card" :data-code="code" :data-can-increase="String(canIncrease)" :data-pending="String(pending)"><button data-testid="agent-budget-notice-increase" @click="$emit(\'increase\', { field: \'sessionCostCapUsd\', amount: 10 })" /></div>',
		props: ['code', 'canIncrease', 'pending'],
		emits: ['increase'],
	},
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, opts?: { interpolate?: Record<string, unknown> }) => {
			if (!opts?.interpolate) return key;
			// Include interpolated values in output so tests can assert on them
			const values = Object.values(opts.interpolate)
				.map((v) => String(v))
				.join(' ');
			return `${key} ${values}`.trim();
		},
	}),
}));

beforeEach(() => setActivePinia(createPinia()));

describe('AgentChatMessageList', () => {
	it('shows the active model check stage', async () => {
		const wrapper = mount(AgentChatMessageList, {
			props: { messages: [], messagingState: 'checkingInput' },
		});

		expect(wrapper.get('[data-testid="agent-chat-model-check-status"]').text()).toContain(
			'agents.chat.guardrails.checkingInput',
		);

		await wrapper.setProps({ messagingState: 'checkingOutput' });
		expect(wrapper.get('[data-testid="agent-chat-model-check-status"]').text()).toContain(
			'agents.chat.guardrails.checkingOutput',
		);

		await wrapper.setProps({ messagingState: 'idle' });
		expect(wrapper.find('[data-testid="agent-chat-model-check-status"]').exists()).toBe(false);
	});

	it('shows the reply files as chips on the assistant message', () => {
		const message: ChatMessage = {
			id: 'reply',
			role: 'assistant',
			content: 'Here is the report.',
			status: 'success',
			attachments: [
				{ fileId: 'att-1', fileName: 'report.pdf', mimeType: 'application/pdf', sizeBytes: 2048 },
			],
		};

		const wrapper = mount(AgentChatMessageList, {
			props: { messages: [message], messagingState: 'idle', projectId: 'p1', agentId: 'a1' },
			global: {
				stubs: {
					AgentChatMessageAttachments: {
						props: ['attachments'],
						template:
							'<div data-test-id="message-attachments">{{ JSON.stringify(attachments) }}</div>',
					},
				},
			},
		});

		expect(JSON.parse(wrapper.get('[data-test-id="message-attachments"]').text())).toEqual(
			message.attachments,
		);
	});

	it('shows the summary after a parent completes the plan', async () => {
		const complete = {
			...planMessage(planView({ document: { title: 'Research', items: [planTask(1, 'done')] } }), {
				tool: 'update_plan',
			}),
			executionId: 'parent',
			status: 'streaming' as const,
		};

		const wrapper = mount(AgentChatMessageList, {
			props: { messages: [complete], messagingState: 'receiving', taskTraceRoute: '/trace' },
		});

		expect(wrapper.get('[data-testid="agent-chat-task-summary"]').text()).toContain(
			'agents.chat.tasks.summary.preparing',
		);

		await wrapper.setProps({
			messages: [
				{ ...complete, status: 'success' },
				{
					id: 'reply',
					executionId: 'parent',
					role: 'assistant',
					content: 'Found 12 unresolved threads.',
					status: 'streaming',
				},
			],
		});

		expect(wrapper.findAll('[data-testid="agent-chat-task-summary"]')).toHaveLength(1);
		expect(wrapper.get('[data-testid="agent-chat-task-summary"]').text()).toContain(
			'Found 12 unresolved threads.',
		);
		expect(wrapper.find('a[href="/trace"]').exists()).toBe(true);

		wrapper.unmount();
	});

	it('replaces the final summary status with text and keeps its trace link in history', async () => {
		const message: ChatMessage = {
			id: 'final:assistant',
			executionId: 'final',
			role: 'assistant',
			status: 'streaming',
			content: '',
			backgroundJobSignal: {
				isFinal: true,
				tasks: [{ id: 'job', title: 'Research', kind: 'subagent', status: 'completed' }],
			},
		};

		const wrapper = mount(AgentChatMessageList, {
			props: { messages: [message], messagingState: 'receiving', taskTraceRoute: '/trace' },
		});
		const summary = () => wrapper.get('[data-testid="agent-chat-task-summary"]');

		expect(summary().get('[role="status"]').text()).toBe('agents.chat.tasks.summary.preparing');
		expect(summary().get('a').attributes('href')).toBe('/trace');
		expect(wrapper.find('[data-testid="agent-chat-background-job-signal"]').exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'AiTypingIndicator' }).exists()).toBe(false);

		await wrapper.setProps({ messages: [{ ...message, content: 'Found 12 unresolved threads.' }] });

		expect(summary().find('[role="status"]').exists()).toBe(false);
		expect(summary().text()).toContain('Found 12 unresolved threads.');

		const saved = {
			...message,
			status: 'success' as const,
			content: 'Found 12 unresolved threads.',
		};
		await wrapper.setProps({
			messages: [saved, { id: 'later', role: 'user', content: 'Thank you' }],
			messagingState: 'idle',
		});

		expect(summary().get('a').attributes('href')).toBe('/trace');

		wrapper.unmount();

		const reloaded = mount(AgentChatMessageList, {
			props: { messages: [saved], messagingState: 'idle', taskTraceRoute: '/trace' },
		});

		expect(reloaded.get('[data-testid="agent-chat-task-summary"]').text()).toContain(saved.content);
		expect(reloaded.find('a[href="/trace"]').exists()).toBe(true);

		reloaded.unmount();
	});

	it('removes the final-summary link when the result turn starts another job, including on reload', async () => {
		const message: ChatMessage = {
			id: 'results',
			executionId: 'wake',
			role: 'assistant',
			content: '',
			status: 'streaming',
			backgroundJobSignal: {
				isFinal: true,
				tasks: [{ id: 'job', title: 'Rubric', kind: 'subagent', status: 'completed' }],
			},
		};

		const wrapper = mount(AgentChatMessageList, {
			props: { messages: [message], messagingState: 'receiving', taskTraceRoute: '/trace' },
		});

		expect(wrapper.find('a[href="/trace"]').exists()).toBe(true);

		const progress: ChatMessage = {
			...message,
			status: 'success',
			content: 'Started the segment research.',
			toolCalls: [
				{
					tool: 'delegate_subagent',
					toolCallId: 'next',
					state: 'done',
					output: { jobId: 'next-job', status: 'started' },
				},
			],
		};
		await wrapper.setProps({ messages: [progress], messagingState: 'idle' });

		expect(wrapper.find('a[href="/trace"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-chat-task-summary"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-chat-background-job-signal"]').exists()).toBe(true);
		expect(wrapper.text()).toContain(progress.content);

		wrapper.unmount();

		const reloaded = mount(AgentChatMessageList, {
			props: { messages: [progress], messagingState: 'idle', taskTraceRoute: '/trace' },
		});

		expect(reloaded.find('a[href="/trace"]').exists()).toBe(false);
		expect(reloaded.find('[data-testid="agent-chat-background-job-signal"]').exists()).toBe(true);

		reloaded.unmount();
	});

	it('shows an inline summary before the result turn starts without a second loading indicator', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [],
				messagingState: 'waitingFirstChunk',
				preparingSummary: true,
				taskTraceRoute: '/trace',
			},
		});

		expect(wrapper.get('[data-testid="agent-chat-task-summary"]').text()).toContain(
			'agents.chat.tasks.summary.preparing',
		);
		expect(wrapper.find('a[href="/trace"]').exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AiTypingIndicator' }).exists()).toBe(false);

		wrapper.unmount();
	});

	it('shows the summary fallback when the results are not summarized in time', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [],
				messagingState: 'idle',
				summaryMissing: true,
				taskTraceRoute: '/trace',
			},
		});

		expect(wrapper.find('[role="status"]').exists()).toBe(false);
		expect(wrapper.get('[data-testid="agent-chat-task-summary"]').text()).toContain(
			'agents.chat.tasks.summary.empty',
		);
		expect(wrapper.find('a[href="/trace"]').exists()).toBe(true);

		wrapper.unmount();
	});

	it.each(['tool run', 'message'] as const)(
		'keeps preparing feedback between a completed %s and the summary stream',
		async (kind) => {
			const message: ChatMessage =
				kind === 'tool run'
					? planMessage(
							planView({ document: { title: 'Research', items: [planTask(1, 'done')] } }),
							{ tool: 'update_plan' },
						)
					: {
							id: 'final',
							role: 'assistant',
							content: '',
							status: 'success',
							backgroundJobSignal: { isFinal: true, tasks: [] },
						};

			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [message],
					messagingState: 'waitingFirstChunk',
					preparingSummary: true,
					taskTraceRoute: '/trace',
				},
			});

			expect(wrapper.findAll('[data-testid="agent-chat-task-summary"]')).toHaveLength(1);
			expect(wrapper.get('[role="status"]').text()).toBe('agents.chat.tasks.summary.preparing');
			expect(wrapper.text()).not.toContain('agents.chat.tasks.summary.empty');

			await wrapper.setProps({ preparingSummary: false, messagingState: 'idle' });

			expect(wrapper.find('[role="status"]').exists()).toBe(false);
			expect(wrapper.text()).toContain('agents.chat.tasks.summary.empty');

			wrapper.unmount();
		},
	);

	it('keeps an empty final reply with trace access after the run ends', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'final',
						role: 'assistant',
						content: '',
						status: 'error',
						backgroundJobSignal: { isFinal: true, tasks: [] },
					},
				],
				messagingState: 'idle',
				taskTraceRoute: '/trace',
			},
		});

		expect(wrapper.get('[data-testid="agent-chat-task-summary"]').text()).toContain(
			'agents.chat.tasks.summary.empty',
		);
		expect(wrapper.find('[role="status"]').exists()).toBe(false);
		expect(wrapper.find('a[href="/trace"]').exists()).toBe(true);

		wrapper.unmount();
	});

	it('keeps each Stop reply and trace link before later messages', async () => {
		const stopped: ChatMessage = {
			id: 'stop-1',
			role: 'assistant',
			content: 'I stopped reading the channel. You can continue.',
			stopReport: true,
			executionId: 'report-1',
		};
		const wrapper = mount(AgentChatMessageList, {
			props: { messages: [stopped], messagingState: 'idle', taskTraceRoute: '/trace' },
		});
		await wrapper.setProps({
			messages: [
				stopped,
				{ id: 'continue', role: 'user', content: 'Continue reading.' },
				{ ...stopped, id: 'stop-2', executionId: 'report-2', content: 'I stopped again.' },
			],
		});

		expect(wrapper.findAll('[data-testid="agent-chat-stop-reply"]')).toHaveLength(2);
		expect(wrapper.findAll('a[href="/trace"]')).toHaveLength(2);
		expect(wrapper.text()).toMatch(
			/I stopped reading[\s\S]*Continue reading[\s\S]*I stopped again/,
		);

		wrapper.unmount();
	});

	it('shows a saved fallback for an empty Stop reply without a loading indicator', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [{ id: 'stopped', role: 'assistant', content: '', stopReport: true }],
				messagingState: 'idle',
			},
		});

		expect(wrapper.get('[data-testid="agent-chat-stop-reply"]').text()).toContain(
			'agents.chat.tasks.inline.reportFailed',
		);
		expect(wrapper.findComponent({ name: 'AiTypingIndicator' }).exists()).toBe(false);
		expect(wrapper.find('a').exists()).toBe(false);

		wrapper.unmount();
	});

	it('renders the status after the messages inside the transcript', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [{ id: 'reply', role: 'assistant', content: 'Research is in progress.' }],
				messagingState: 'idle',
			},
			slots: { status: '<div role="status">Stopping all tasks…</div>' },
		});

		expect(wrapper.element.lastElementChild?.contains(wrapper.get('[role="status"]').element)).toBe(
			true,
		);
		expect(wrapper.text()).toMatch(/Research is in progress\.[\s\S]*Stopping all tasks…/);

		wrapper.unmount();
	});

	it('renders the references of a user message in its attachment group, above the bubble', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{ id: 'u-1', role: 'user', content: 'Explain it', references: [{ type: 'workflow' }] },
				],
				messagingState: 'idle',
				projectId: 'p1',
				agentId: 'a1',
			},
			slots: { 'user-message-references': '<span data-testid="reference">Orders</span>' },
			global: {
				stubs: {
					AgentChatMessageAttachments: {
						template: '<div data-testid="message-attachments"><slot /></div>',
					},
				},
			},
		});

		const group = wrapper.get('[data-testid="message-attachments"]').element;
		const bubble = wrapper.get('[data-testid="chat-message-shell"]').element;
		expect(group.contains(wrapper.get('[data-testid="reference"]').element)).toBe(true);
		expect(bubble.contains(group)).toBe(false);
		expect(group.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		wrapper.unmount();
	});

	it('shows the inline tokens of a user message as chips in place', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'u-1',
						role: 'user',
						content:
							'Do x with [@Foo](n8n-resource://workflow/1) and y with [@Bar](n8n-resource://agent/2)',
					},
				],
				messagingState: 'idle',
			},
		});

		const tokens = wrapper.findAll('[data-testid="agent-chat-message-token"]');
		expect(tokens.map((token) => token.text())).toEqual(['Foo', 'Bar']);
		const bubble = wrapper.get('[data-testid="chat-message-shell"]');
		// The whole text in order, so a token drawn away from its place fails.
		expect(bubble.text().replace(/\s+/g, ' ')).toContain('Do x with Foo and y with Bar');
		expect(bubble.text()).not.toContain('n8n-resource://');

		wrapper.unmount();
	});

	it('shows the provider logo of a Gateway credits action in a user message', () => {
		const pinia = createTestingPinia();
		mockedStore(useNodeTypesStore).getNodeType = (name: string) =>
			name === '@n8n/mcp-registry.n8nConnectReadWebPage'
				? ({ name, iconUrl: 'https://example.com/logo.svg' } as INodeTypeDescription)
				: null;
		const wrapper = mount(AgentChatMessageList, {
			global: { plugins: [pinia] },
			props: {
				messages: [
					{
						id: 'u-1',
						role: 'user',
						content:
							'Use [@Read web page](n8n-resource://gateway-action/n8n-connect-read-web-page) here',
					},
				],
				messagingState: 'idle',
			},
		});

		const token = wrapper.get('[data-testid="agent-chat-message-token"]');
		expect(token.attributes('icon-url')).toBe('https://example.com/logo.svg');
		wrapper.unmount();
	});

	it('shows inline thumbnails in image order and keeps unmatched markers as text', () => {
		const wrapper = mount(AgentChatMessageList, {
			global: {
				provide: { [AGENT_ATTACHMENT_URL_KEY as symbol]: (id: string) => `/files/${id}` },
			},
			props: {
				messages: [
					{
						id: 'u-1',
						role: 'user',
						content:
							'Compare [Image 2] to [Image 1] for [@Foo](n8n-resource://workflow/1) [Image 3]',
						attachments: [
							{ fileId: 'a', fileName: 'a.png', mimeType: 'image/png', sizeBytes: 10 },
							{ fileId: 'b', fileName: 'b.txt', mimeType: 'text/plain', sizeBytes: 20 },
							{ fileId: 'c', fileName: 'c.jpg', mimeType: 'image/jpeg', sizeBytes: 30 },
						],
					},
				],
				messagingState: 'idle',
			},
		});

		const bubble = wrapper.get('[data-testid="chat-message-shell"]');
		expect(bubble.text()).toContain(
			'Compare agents.chat.attachments.image 2 to agents.chat.attachments.image 1 for Foo [Image 3]',
		);
		expect(bubble.findAll('[thumbnail]').map((token) => token.attributes('thumbnail'))).toEqual([
			'/files/c',
			'/files/a',
		]);
		wrapper.unmount();
	});

	it('shows a local thumbnail before upload and releases it on unmount', ({ onTestFinished }) => {
		const file = new File(['image'], 'local.png', { type: 'image/png' });
		const revokeObjectURL = vi.fn();
		vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:local', revokeObjectURL });
		onTestFinished(() => {
			vi.unstubAllGlobals();
		});
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'u-1',
						role: 'user',
						content: 'See [Image 1]',
						attachments: [{ file, fileName: file.name, mimeType: file.type }],
					},
				],
				messagingState: 'idle',
			},
		});

		expect(wrapper.get('[data-testid="agent-chat-message-token"]').attributes('thumbnail')).toBe(
			'blob:local',
		);
		wrapper.unmount();
		expect(revokeObjectURL).toHaveBeenCalledWith('blob:local');
	});

	it('uses shared message shells without merging consecutive assistant output', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{ id: 'user', role: 'user', content: 'Question' },
					{ id: 'narration', role: 'assistant', content: 'Searching.' },
					{
						id: 'tools',
						role: 'assistant',
						content: '',
						toolCalls: [{ tool: 'search', toolCallId: 'search', state: 'done' }],
					},
					{ id: 'answer', role: 'assistant', content: 'Answer', status: 'success' },
				] satisfies ChatMessage[],
				messagingState: 'idle',
			},
		});

		const shells = wrapper.findAll('[data-testid="chat-message-shell"]');
		expect(shells.map((shell) => shell.attributes('data-role'))).toEqual(['user', 'assistant']);
		expect(wrapper.findAll('[data-test-id="agent-chat-message-actions"]')).toHaveLength(1);
		wrapper.unmount();
	});

	const emptyAnswerError =
		'The model finished without returning an answer. Try again or use another model.';
	const streamStallError =
		'The model stream stalled: no data received for 90 seconds. This is usually a transient connection issue — please try again.';

	it.each([
		{ content: emptyAnswerError, withTools: false },
		{ content: emptyAnswerError, withTools: true },
		{ content: streamStallError, withTools: false },
		{ content: streamStallError, withTools: true },
	])('puts resend inside the retry error callout: %j', async ({ content, withTools }) => {
		const toolMessage: ChatMessage = {
			id: 'tools',
			role: 'assistant',
			content: '',
			toolCalls: [{ tool: 'lookup', toolCallId: 'lookup-1', state: 'done' }],
		};
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					...(withTools ? [toolMessage] : []),
					{ id: 'failed', role: 'assistant', content, status: 'error' },
				],
				messagingState: 'idle',
				retryMessageId: 'user-message',
				retryDisabled: true,
			},
		});
		const callout = wrapper.get('[data-testid="agent-chat-retry-error"]');
		const retry = callout.get('[data-testid="agent-chat-retry"]');
		expect(wrapper.findComponent({ name: 'N8nButton' }).props('variant')).toBe('outline');
		await retry.trigger('click');
		expect(wrapper.emitted('retry')).toBeUndefined();
		await wrapper.setProps({ retryDisabled: false });
		await retry.trigger('click');
		expect(wrapper.emitted('retry')).toEqual([['user-message']]);
		expect(callout.text()).toContain(content);
		wrapper.unmount();
	});

	it.each([
		{ content: 'Invalid API key. Check the credential and try again.', status: 'error' },
		{ content: 'Try again', status: 'error' },
		{ content: emptyAnswerError, status: 'success' },
	] as const)('does not show resend for other errors or model replies: %j', async (message) => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [{ id: 'assistant', role: 'assistant', ...message }],
				messagingState: 'idle',
				retryMessageId: 'user-message',
			},
		});
		expect(wrapper.find('[data-testid="agent-chat-retry"]').exists()).toBe(false);
		expect(wrapper.text()).toContain(message.content);
		wrapper.unmount();
	});

	it('keeps earlier retry errors visible without a resend button', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{ id: 'old-error', role: 'assistant', content: emptyAnswerError, status: 'error' },
					{ id: 'new-user', role: 'user', content: 'New request' },
					{ id: 'new-error', role: 'assistant', content: streamStallError, status: 'error' },
				],
				messagingState: 'idle',
				retryMessageId: 'new-user',
			},
		});
		const callouts = wrapper.findAll('[data-testid="agent-chat-retry-error"]');
		expect(callouts).toHaveLength(2);
		expect(callouts[0].find('[data-testid="agent-chat-retry"]').exists()).toBe(false);
		expect(callouts[1].find('[data-testid="agent-chat-retry"]').exists()).toBe(true);
		wrapper.unmount();
	});

	it('renders nothing for host events without a host renderer', () => {
		const user: ChatMessage = { id: 'u1', role: 'user', content: 'Hi', status: 'success' };
		const reply: ChatMessage = { id: 'a1', role: 'assistant', content: 'Done', status: 'success' };
		const hostEvents = [{ id: 'h1', name: 'test.unknown', payload: { n: 1 } }];
		const render = (messages: ChatMessage[]) => {
			const wrapper = mount(AgentChatMessageList, {
				props: { messages, messagingState: 'idle' },
			});
			const html = wrapper.html();
			wrapper.unmount();
			return html;
		};

		expect(render([user, { ...reply, hostEvents }])).toBe(render([user, reply]));
		expect(
			render([
				user,
				{ id: 'a2', role: 'assistant', content: '', status: 'success', hostEvents },
				reply,
			]),
		).toBe(render([user, reply]));
	});

	it('keeps the budget notice and action when the plan progress call is hidden', async () => {
		const initial = planView();
		const previous = { ...planMessage(initial), content: 'Starting research.' };
		const stopped: ChatMessage = {
			...planMessage({ ...initial, revision: 2 }, { tool: 'update_plan' }),
			status: 'success',
			budgetNotices: [{ id: 'budget-stop', code: 'budget.session' }],
		};
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [previous, stopped],
				messagingState: 'idle',
				canIncreaseBudget: true,
			},
		});

		const cards = wrapper.findAll('[data-testid="agent-budget-notice-card"]');
		expect(cards).toHaveLength(1);
		expect(cards[0].attributes('data-can-increase')).toBe('true');
		await cards[0].get('button').trigger('click');
		expect(wrapper.emitted('increase-budget')).toEqual([
			[{ field: 'sessionCostCapUsd', amount: 10 }],
		]);
		expect(wrapper.find('[data-test-id="ai-typing-indicator"]').exists()).toBe(false);
		wrapper.unmount();
	});

	it.each(['success', 'awaitingUser'] as const)(
		'hides tool-run typing dots when the final message is %s',
		async (status) => {
			const initial = planView();
			const previous = { ...planMessage(initial), content: 'Starting research.' };
			const progress: ChatMessage = {
				...planMessage(undefined, {
					tool: 'update_plan',
					state: 'running',
					input: { planId: initial.planId, expectedRevision: 1, document: initial.document },
				}),
				status: 'streaming',
			};
			const wrapper = mount(AgentChatMessageList, {
				props: { messages: [previous, progress], messagingState: 'receiving' },
			});
			expect(wrapper.findAll('[data-test-id="ai-typing-indicator"]')).toHaveLength(1);

			const finalMessage: ChatMessage = { id: 'final', role: 'assistant', content: '', status };
			/** A settled step keeps the dots while the run still receives, so a finished run goes idle. */
			await wrapper.setProps({
				messages: [previous, progress, finalMessage],
				messagingState: status === 'success' ? 'idle' : 'receiving',
			});
			expect(wrapper.find('[data-test-id="ai-typing-indicator"]').exists()).toBe(false);

			await wrapper.setProps({
				messages: [previous, progress, { ...finalMessage, status: 'streaming' }],
				messagingState: 'receiving',
			});
			expect(wrapper.findAll('[data-test-id="ai-typing-indicator"]')).toHaveLength(1);

			await wrapper.setProps({
				messages: [
					previous,
					progress,
					{ ...finalMessage, status: 'streaming', content: 'Found candidates.' },
				],
			});
			expect(wrapper.find('[data-test-id="ai-typing-indicator"]').exists()).toBe(false);
			wrapper.unmount();
		},
	);

	it('hides plan progress during streaming and completion but keeps errors and chat text', async () => {
		const initial = planView();
		const document = { ...initial.document, presentation: { label: 'Research candidates' } };
		const previous = { ...planMessage(initial), id: 'previous', content: 'Starting research.' };
		const pending: ChatMessage = {
			...planMessage(undefined, {
				tool: 'update_plan',
				toolCallId: 'update',
				state: 'running',
				input: { planId: initial.planId, expectedRevision: 1, document },
			}),
			id: 'update',
			status: 'streaming',
		};
		const wrapper = mount(AgentChatMessageList, {
			props: { messages: [previous, pending], messagingState: 'receiving' },
		});
		const calls = () =>
			wrapper
				.findAllComponents({ name: 'AgentChatActivity' })
				.flatMap((steps) => steps.props('toolCalls') as ToolCall[]);
		expect(calls().map((call) => call.tool)).toEqual(['create_plan']);
		expect(wrapper.find('[data-test-id="ai-typing-indicator"]').exists()).toBe(true);
		const completed: ChatMessage = {
			...pending,
			status: 'success',
			toolCalls: [
				{ ...pending.toolCalls![0], state: 'done', output: { ...initial, revision: 2, document } },
			],
		};
		await wrapper.setProps({ messages: [previous, completed], messagingState: 'idle' });
		expect(calls().map((call) => call.tool)).toEqual(['create_plan']);
		expect(wrapper.find('[data-test-id="ai-typing-indicator"]').exists()).toBe(false);
		expect(wrapper.findAll('[data-testid="markdown-chunk"]')).toHaveLength(1);
		await wrapper.setProps({
			messages: [previous, { ...completed, content: 'Found candidates.' }],
		});
		expect(wrapper.text()).toContain('Found candidates.');
		expect(calls().map((call) => call.tool)).toEqual(['create_plan']);
		await wrapper.setProps({
			messages: [
				previous,
				{
					...completed,
					toolCalls: [{ ...completed.toolCalls![0], output: { error: 'conflict' } }],
				},
			],
		});
		expect(calls().map((call) => call.tool)).toEqual(['create_plan', 'update_plan']);
		await wrapper.setProps({
			messages: [
				previous,
				{
					...completed,
					toolCalls: [
						{
							...completed.toolCalls![0],
							output: {
								...initial,
								revision: 2,
								document: { ...document, items: [...document.items, planTask(99)] },
							},
						},
					],
				},
			],
		});
		expect(calls().map((call) => call.tool)).toEqual(['create_plan', 'update_plan']);
		wrapper.unmount();
	});

	it('hides empty saved result events and keeps the acknowledgement text', async () => {
		const message: ChatMessage = {
			id: 'stop:assistant',
			executionId: 'stop',
			role: 'assistant',
			content: '',
			backgroundJobSignal: { tasks: [] },
		};
		const wrapper = mount(AgentChatMessageList, {
			props: { messages: [message], messagingState: 'idle' },
		});

		expect(wrapper.find('[data-testid="agent-chat-background-job-signal"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="markdown-chunk"]').exists()).toBe(false);

		await wrapper.setProps({ messages: [{ ...message, content: 'The plan is stopped.' }] });

		expect(wrapper.find('[data-testid="agent-chat-background-job-signal"]').exists()).toBe(false);
		expect(wrapper.get('[data-testid="markdown-chunk"]').text()).toBe('The plan is stopped.');

		wrapper.unmount();
	});

	it('keeps signal expansion and order when the response gains tools and text', async () => {
		const message: ChatMessage = {
			id: 'wake:assistant',
			executionId: 'wake',
			role: 'assistant',
			content: '',
			backgroundJobSignal: {
				tasks: [{ id: 'job-1', title: 'Research', kind: 'subagent', status: 'completed' }],
			},
		};
		const wrapper = mount(AgentChatMessageList, {
			props: { messages: [message], messagingState: 'idle' },
		});
		const row = () => wrapper.get('[data-testid="agent-chat-background-job-signal"]');
		expect(row().get('button').attributes('aria-expanded')).toBe('false');
		expect(wrapper.find('[data-test-id="agent-chat-message-copy"]').exists()).toBe(false);
		await row().get('button').trigger('click');
		await wrapper.setProps({
			messages: [
				{ ...message, toolCalls: [{ tool: 'search', toolCallId: 'search-1', state: 'done' }] },
			],
		});
		expect(row().get('button').attributes('aria-expanded')).toBe('true');
		await wrapper.setProps({ messages: [{ ...message, content: 'Done' }] });
		expect(row().get('button').attributes('aria-expanded')).toBe('true');
		expect(
			wrapper
				.findAll('[data-testid="agent-chat-background-job-signal"], [data-testid="markdown-chunk"]')
				.map((el) => el.attributes('data-testid')),
		).toEqual(['agent-chat-background-job-signal', 'markdown-chunk']);
		expect(wrapper.findAll('[data-test-id="agent-chat-message-copy"]')).toHaveLength(1);
	});

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('agent change requests', () => {
		beforeEach(() => {
			sessionStorage.clear();
		});

		const changeRequest = {
			id: 'user-1',
			role: 'user',
			content: 'Please update your instructions to always answer in German',
			status: 'success',
		} satisfies ChatMessage;

		it.each([true, false])('handles an Agent-authored Build link (edit: %s)', async (edit) => {
			const wrapper = mount(AgentChatMessageList, {
				global: { provide: { [AGENT_BUILDER_STANDALONE_KEY as symbol]: true } },
				props: {
					messages: [
						changeRequest,
						{
							id: 'reply-1',
							role: 'assistant',
							content: '[Open Build](#agent-build)',
							status: 'success',
						},
						{ id: 'user-2', role: 'user', content: 'A later request', status: 'success' },
					],
					messagingState: 'idle',
					agentId: 'agent-1',
					sessionId: 'thread-1',
					canSendToAssistant: true,
				},
			});
			const markdown = wrapper.getComponent({ name: 'AgentMarkdownChunk' });
			expect(markdown.props('canOpenBuild')).toBe(true);
			markdown.vm.$emit('open-build', edit);
			if (edit)
				expect(wrapper.emitted('sendToAssistant')).toEqual([
					[{ changeRequest: changeRequest.content }],
				]);
			else expect(wrapper.emitted('openBuild')).toEqual([[]]);
			await wrapper.setProps({ canSendToAssistant: false });
			markdown.vm.$emit('open-build', edit);
			expect(wrapper.emitted(edit ? 'sendToAssistant' : 'openBuild')).toHaveLength(1);
		});

		it('offers the assistant hand-off for a change request in the preview', async () => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [changeRequest],
					messagingState: 'idle',
					agentId: 'agent-1',
					sessionId: 'thread-1',
					canSendToAssistant: true,
				},
			});

			expect(wrapper.find('[data-testid="agent-preview-change-request-note"]').exists()).toBe(true);
			await wrapper.find('[data-testid="agent-preview-change-request-link"]').trigger('click');
			expect(wrapper.emitted('sendToAssistant')?.[0]).toEqual([
				{ changeRequest: changeRequest.content },
			]);
		});

		it('stays dismissed for the rest of the chat session, but asks again in a new one', async () => {
			const props = {
				messages: [changeRequest],
				messagingState: 'idle' as const,
				agentId: 'agent-1',
				sessionId: 'thread-1',
				canSendToAssistant: true,
			};
			const wrapper = mount(AgentChatMessageList, { props });

			await wrapper.find('[data-testid="agent-preview-change-request-dismiss"]').trigger('click');
			expect(wrapper.find('[data-testid="agent-preview-change-request-note"]').exists()).toBe(
				false,
			);

			// Resuming the same session — the chat panel remounts on navigation, so
			// the dismissal has to outlive the component.
			const resumed = mount(AgentChatMessageList, {
				props: {
					...props,
					messages: [{ ...changeRequest, id: 'user-2', content: 'add a slack channel' }],
				},
			});
			expect(resumed.find('[data-testid="agent-preview-change-request-note"]').exists()).toBe(
				false,
			);

			// A new chat starts over.
			const newSession = mount(AgentChatMessageList, {
				props: { ...props, sessionId: 'thread-2' },
			});
			expect(newSession.find('[data-testid="agent-preview-change-request-note"]').exists()).toBe(
				true,
			);
		});

		it('stays hidden outside the preview and for ordinary messages', () => {
			const outsidePreview = mount(AgentChatMessageList, {
				props: { messages: [changeRequest], messagingState: 'idle' },
			});
			expect(
				outsidePreview.find('[data-testid="agent-preview-change-request-note"]').exists(),
			).toBe(false);

			const ordinary = mount(AgentChatMessageList, {
				props: {
					messages: [{ ...changeRequest, content: 'What is the weather in Berlin?' }],
					messagingState: 'idle',
					agentId: 'agent-1',
					sessionId: 'thread-1',
					canSendToAssistant: true,
				},
			});
			expect(ordinary.find('[data-testid="agent-preview-change-request-note"]').exists()).toBe(
				false,
			);
		});
	});

	it('renders streamed reasoning with the shared thinking components', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-reasoning',
						role: 'assistant',
						content: '',
						thinkingSegments: [
							{
								id: 'reasoning-1',
								content: 'Inspect the request. Then answer.',
								startTime: 1_000,
							},
						],
						status: 'streaming',
					} satisfies ChatMessage,
				],
				messagingState: 'receiving',
			},
		});

		expect(wrapper.find('[data-test-id="shared-thinking-block"]').attributes('data-active')).toBe(
			'true',
		);
		expect(wrapper.find('[data-test-id="shared-reasoning-block"]').text()).toBe(
			'Inspect the request. Then answer.',
		);
		expect(wrapper.find('[data-test-id="ai-typing-indicator"]').exists()).toBe(false);
	});

	describe('thinking label', () => {
		const streamingMessage = {
			id: 'assistant-reasoning',
			role: 'assistant',
			content: '',
			thinkingSegments: [{ id: 'reasoning-1', content: 'Inspect the request.' }],
			status: 'streaming',
		} satisfies ChatMessage;
		const toolRunMessage = {
			id: 'assistant-tool',
			role: 'assistant',
			content: '',
			thinkingSegments: [{ id: 'reasoning-1', content: 'Choose a tool.' }],
			toolCalls: [{ tool: 'lookup', toolCallId: 'tool-1', state: 'running' }],
			status: 'streaming',
		} satisfies ChatMessage;

		it.each([
			['a message', streamingMessage],
			['a tool run', toolRunMessage],
		])('gives the thinking block of %s the label of the host', (_name, message) => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [message],
					messagingState: 'receiving',
					thinkingLabel: 'Joining the dots',
				},
			});

			expect(
				wrapper.find('[data-test-id="shared-thinking-block"]').attributes('data-idle-label'),
			).toBe('Joining the dots');
		});

		it('gives the thinking block no label when the host sets none', () => {
			const wrapper = mount(AgentChatMessageList, {
				props: { messages: [streamingMessage], messagingState: 'receiving' },
			});

			expect(
				wrapper.find('[data-test-id="shared-thinking-block"]').attributes('data-idle-label'),
			).toBeUndefined();
		});
	});

	it.each([
		['the generic label', undefined, 'agentSessions.stopped'],
		['the label of the host', 'You stopped this run', 'You stopped this run'],
	])('shows a stopped turn as a status line with %s', (_name, stoppedLabel, expected) => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{ id: 'answer', executionId: 'exec-1', role: 'assistant', content: 'Partial answer' },
					createStoppedMessage('exec-1'),
				],
				messagingState: 'idle',
				stoppedLabel,
			},
		});

		expect(
			wrapper.findAll('[data-testid="agent-chat-stopped"]').map((line) => line.text()),
		).toEqual([expected]);
	});

	it('renders thinking in the activity above standalone assistant output', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-reasoning',
						role: 'assistant',
						content: 'Final answer',
						thinkingSegments: [
							{
								id: 'reasoning-1',
								content: 'Inspect the request.',
							},
						],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const renderOrder = wrapper
			.findAll('[data-testid="markdown-chunk"], [data-test-id="shared-thinking-block"]')
			.map((element) => element.attributes('data-testid') ?? element.attributes('data-test-id'));
		expect(renderOrder).toEqual(['shared-thinking-block', 'markdown-chunk']);
		expect(
			wrapper
				.get('[data-testid="shell-content"]')
				.find('[data-test-id="shared-thinking-block"]')
				.exists(),
		).toBe(true);
		expect(
			wrapper
				.get('[data-testid="shell-after-actions"]')
				.find('[data-test-id="shared-thinking-block"]')
				.exists(),
		).toBe(false);
	});

	it('keeps aggregated thinking above the final output in a tool run', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-tool',
						role: 'assistant',
						content: '',
						thinkingSegments: [{ id: 'reasoning-1', content: 'Choose a tool.' }],
						toolCalls: [
							{
								tool: 'lookup',
								toolCallId: 'tool-1',
								state: 'done',
							},
						],
						status: 'success',
					} satisfies ChatMessage,
					{
						id: 'assistant-final',
						role: 'assistant',
						content: 'Final answer',
						thinkingSegments: [{ id: 'reasoning-2', content: 'Check the result.' }],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const renderOrder = wrapper
			.findAll('[data-testid="markdown-chunk"], [data-test-id="shared-thinking-block"]')
			.map((element) => element.attributes('data-testid') ?? element.attributes('data-test-id'));
		expect(renderOrder).toEqual(['shared-thinking-block', 'markdown-chunk']);
	});

	it('keeps the reasoning of a run at the top of the turn', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-narration',
						role: 'assistant',
						content: 'I will search first.',
						thinkingSegments: [{ id: 'reasoning-1', content: 'Choose a query.' }],
						toolCalls: [{ tool: 'search', toolCallId: 'tool-1', state: 'done' }],
						status: 'success',
					} satisfies ChatMessage,
					{
						id: 'assistant-final',
						role: 'assistant',
						content: 'Final answer',
						thinkingSegments: [{ id: 'reasoning-2', content: 'Compose the answer.' }],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const renderOrder = wrapper
			.findAll('[data-testid="markdown-chunk"], [data-test-id="shared-thinking-block"]')
			.map((element) => element.attributes('data-testid') ?? element.attributes('data-test-id'));
		expect(renderOrder).toEqual(['shared-thinking-block', 'markdown-chunk']);
		expect(
			wrapper.findAll('[data-test-id="shared-reasoning-block"]').map((element) => element.text()),
		).toEqual(['Choose a query.', 'Compose the answer.']);
	});

	it('keeps the reasoning at the top of a run live while a later step streams', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-narration',
						role: 'assistant',
						content: 'I will search first.',
						thinkingSegments: [{ id: 'reasoning-1', content: 'Choose a query.' }],
						toolCalls: [{ tool: 'search', toolCallId: 'tool-1', state: 'done' }],
						status: 'success',
					} satisfies ChatMessage,
					{
						id: 'assistant-next-step',
						role: 'assistant',
						content: '',
						thinkingSegments: [{ id: 'reasoning-2', content: 'Read the results.' }],
						status: 'streaming',
					} satisfies ChatMessage,
				],
				messagingState: 'receiving',
			},
		});

		const renderOrder = wrapper
			.findAll('[data-testid="markdown-chunk"], [data-test-id="shared-thinking-block"]')
			.map((element) => element.attributes('data-testid') ?? element.attributes('data-test-id'));
		expect(renderOrder).toEqual(['shared-thinking-block']);
		const blocks = wrapper.findAll('[data-test-id="shared-thinking-block"]');
		expect(blocks.map((block) => block.attributes('data-active'))).toEqual(['true']);
	});

	it('shows copy and read-aloud actions for assistant text messages', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-1',
						role: 'assistant',
						content: 'Agent reply',
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		expect(wrapper.find('[data-test-id="agent-chat-message-actions"]').exists()).toBe(true);
		expect(wrapper.find('[data-test-id="agent-chat-message-copy"]').exists()).toBe(true);
		expect(wrapper.find('[data-test-id="agent-chat-message-read-aloud"]').exists()).toBe(true);
	});

	it('shows send-to-assistant for preview assistant messages and re-emits clicks', async () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-1',
						role: 'assistant',
						content: 'Agent reply',
						executionId: 'exec-should-not-forward',
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
				agentId: 'agent-1',
				sessionId: 'thread-1',
				canSendToAssistant: true,
			},
		});

		expect(wrapper.find('[data-test-id="agent-chat-message-send-to-assistant"]').exists()).toBe(
			true,
		);

		await wrapper.find('[data-test-id="agent-chat-message-send-to-assistant"]').trigger('click');

		// Whole-session share must not forward message executionId.
		expect(wrapper.emitted('sendToAssistant')).toEqual([[]]);
	});

	it('forwards Fix with Assistant with toolRun executionId', async () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-1',
						role: 'assistant',
						content: '',
						executionId: 'exec-turn-1',
						toolCalls: [
							{
								tool: 'http_request',
								toolCallId: 'tc-1',
								state: 'error',
								output: 'boom',
							},
						],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
				agentId: 'agent-1',
				sessionId: 'thread-1',
				canSendToAssistant: true,
			},
		});

		const toolSteps = wrapper.findComponent({ name: 'AgentChatActivity' });
		expect(toolSteps.props('canFixWithAssistant')).toBe(true);
		expect(toolSteps.props('executionId')).toBe('exec-turn-1');

		await wrapper.find('[data-test-id="tool-steps-fix-stub"]').trigger('click');

		expect(wrapper.emitted('sendToAssistant')).toEqual([
			[
				{
					executionId: 'exec-turn-1',
					failures: [
						{
							toolCallId: 'tc-1',
							toolName: 'http_request',
							toolDisplayName: 'HTTP request',
							error: 'boom',
							startedAt: 1_000,
							endedAt: 1_250,
						},
					],
				},
			],
		]);
	});

	describe('message-actions slot', () => {
		const messageActionsSlot = (props: { message: ChatMessage; executionId?: string }) =>
			h('button', {
				'data-test-id': 'host-message-action',
				'data-message-id': props.message.id,
				'data-execution-id': props.executionId,
			});

		it('renders nothing extra without the slot', () => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{ id: 'a-1', role: 'assistant', content: 'Reply', status: 'success' },
					] satisfies ChatMessage[],
					messagingState: 'idle',
				},
			});

			expect(wrapper.find('[data-test-id="host-message-action"]').exists()).toBe(false);
		});

		it('passes the reply and its execution id for a text reply', () => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{
							id: 'a-1',
							role: 'assistant',
							content: 'Reply',
							status: 'success',
							executionId: 'exec-1',
						},
					] satisfies ChatMessage[],
					messagingState: 'idle',
				},
				slots: { 'message-actions': messageActionsSlot },
			});

			const action = wrapper.find(
				'[data-test-id="agent-chat-message-actions"] [data-test-id="host-message-action"]',
			);
			expect(action.attributes('data-message-id')).toBe('a-1');
			expect(action.attributes('data-execution-id')).toBe('exec-1');
		});

		it('passes the final reply and the turn execution id for a tool run', () => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{
							id: 'a-tools',
							role: 'assistant',
							content: '',
							status: 'success',
							executionId: 'exec-2',
							toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done', output: {} }],
						},
						{ id: 'a-final', role: 'assistant', content: 'Done', status: 'success' },
					] satisfies ChatMessage[],
					messagingState: 'idle',
				},
				slots: { 'message-actions': messageActionsSlot },
			});

			const actions = wrapper.findAll('[data-test-id="host-message-action"]');
			expect(actions).toHaveLength(1);
			expect(actions[0].attributes('data-message-id')).toBe('a-final');
			expect(actions[0].attributes('data-execution-id')).toBe('exec-2');
		});

		it('renders the slot without Copy when a run ends with only narration', () => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{
							id: 'a-1',
							role: 'assistant',
							content: 'Sending the email now.',
							status: 'success',
							executionId: 'exec-1',
							renderParts: [
								{ type: 'text', text: 'Sending the email now.' },
								{ type: 'tool-call', toolCallId: 'tc-1' },
							],
							toolCalls: [{ tool: 'send_email', toolCallId: 'tc-1', state: 'done', output: {} }],
						},
					] satisfies ChatMessage[],
					messagingState: 'idle',
				},
				slots: { 'message-actions': messageActionsSlot },
			});

			const actions = wrapper.findAll('[data-test-id="host-message-action"]');
			expect(actions).toHaveLength(1);
			expect(actions[0].attributes('data-message-id')).toBe('a-1');
			expect(wrapper.find('[data-test-id="agent-chat-message-copy"]').exists()).toBe(false);
			expect(wrapper.find('[data-test-id="agent-chat-message-read-aloud"]').exists()).toBe(false);
		});

		it('hides the toolbar when a run without response text gets no host action', () => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{
							id: 'a-1',
							role: 'assistant',
							content: 'Sending the email now.',
							status: 'success',
							executionId: 'exec-1',
							renderParts: [
								{ type: 'text', text: 'Sending the email now.' },
								{ type: 'tool-call', toolCallId: 'tc-1' },
							],
							toolCalls: [{ tool: 'send_email', toolCallId: 'tc-1', state: 'done', output: {} }],
						},
					] satisfies ChatMessage[],
					messagingState: 'idle',
				},
				slots: { 'message-actions': () => null },
			});

			expect(wrapper.find('[data-test-id="agent-chat-message-actions"]').exists()).toBe(false);
		});

		it('does not render the slot while the reply streams', () => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{ id: 'a-1', role: 'assistant', content: 'Repl', status: 'streaming' },
					] satisfies ChatMessage[],
					messagingState: 'receiving',
				},
				slots: { 'message-actions': messageActionsSlot },
			});

			expect(wrapper.find('[data-test-id="host-message-action"]').exists()).toBe(false);
		});
	});

	it('does not render actions for user text messages', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'user-1',
						role: 'user',
						content: 'User prompt',
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		expect(wrapper.find('[data-test-id="agent-chat-message-actions"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-chat-message-read-aloud"]').exists()).toBe(false);
	});

	it('renders the model guardrail callout when the stopped turn has only tool calls', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-tools',
						role: 'assistant',
						content: '',
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
						status: 'success',
						guardrailStopCode: 'guardrail.pii.pii_1',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const callout = wrapper.get('[data-test-id="agent-chat-guardrail-stop-callout"]');
		expect(callout.text()).toContain('agents.chat.modelGuardrailStop.label');
		expect(callout.text()).toContain('agents.builder.guardrails.kind.pii');
		expect(wrapper.find('[data-testid="agent-budget-notice-card"]').exists()).toBe(false);
	});

	it('renders the model guardrail callout when the stopped turn has no text', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-stop',
						role: 'assistant',
						content: '',
						status: 'success',
						guardrailStopCode: 'guardrail.keywords.kw_1',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const callout = wrapper.get('[data-test-id="agent-chat-guardrail-stop-callout"]');
		expect(callout.text()).toContain('agents.builder.guardrails.kind.keywords');
	});

	describe('a guardrail check that could not run in a test chat', () => {
		const cause = 'Decide: This node can run code that reaches any service.';
		const failure = { guardrailName: 'Policy check', stage: 'before', cause };

		function callouts(
			payloads: unknown[],
			message: Partial<ChatMessage> = { guardrailStopCode: 'guardrail.workflow.g1' },
		) {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{
							id: 'assistant-1',
							role: 'assistant',
							content: '',
							status: 'success',
							hostEvents: payloads.map((payload, index) => ({
								id: `event-${index}`,
								name: 'guardrail-check-failed',
								payload,
							})),
							...message,
						} satisfies ChatMessage,
					],
					messagingState: 'idle',
				},
				// The sentence of a failed check uses `I18nT`, which the `useI18n` mock does not reach.
				global: {
					plugins: [createI18n({ legacy: false, locale: 'en', messages: { en } })],
				},
			});
			return wrapper
				.findAll('[data-test-id="agent-chat-guardrail-stop-callout"]')
				.map((callout) => callout.text().replace(/\s+/g, ' '));
		}

		it.each([
			[{ stage: 'before' }, "the agent didn't answer your message."],
			[{ stage: 'after' }, "the agent's reply isn't shown."],
			[{ subAgent: true, toolCallId: 'tc-1' }, 'the sub-agent stopped.'],
			[
				{ subAgent: true, toolCallId: 'tc-1', toolName: 'post_message' },
				"the sub-agent didn't get a result from Post message.",
			],
			[{ toolCallId: 'tc-1', toolName: 'post_message' }, "Post message didn't run."],
			[
				{ stage: 'after', toolCallId: 'tc-1', toolName: 'post_message' },
				"the agent didn't get the result of Post message.",
			],
		])('says what stopped and why for %o', (overrides, expected) => {
			const [text, ...others] = callouts(
				[{ ...failure, ...overrides }],
				'toolCallId' in overrides
					? {
							content: 'I could not do it.',
							toolCalls: [{ tool: 'post_message', toolCallId: 'tc-1', state: 'error' }],
						}
					: undefined,
			);

			// The reason takes the place of the stop, which reads like a refusal.
			expect(others).toEqual([]);
			expect(text).toBe(
				`The guardrail "Policy check" couldn't run in this test chat, so ${expected} ${cause}`,
			);
		});

		it('shows the same failure of several calls once', () => {
			const call = { ...failure, toolName: 'post_message' };

			expect(
				callouts(
					[
						{ ...call, toolCallId: 'tc-1' },
						{ ...call, toolCallId: 'tc-2' },
					],
					{ content: 'I could not do it.' },
				),
			).toHaveLength(1);
		});

		it('keeps the stop of a guardrail that refused', () => {
			expect(callouts([])).toEqual([
				'agents.chat.modelGuardrailStop.label agents.builder.guardrails.kind.workflow',
			]);
			expect(callouts([{ stage: 'unknown' }])).toEqual([
				'agents.chat.modelGuardrailStop.label agents.builder.guardrails.kind.workflow',
			]);
		});
	});

	it('renders the budget stop card when the stopped turn has only tool calls', () => {
		// A budget stop lands on the current message; when the run had only made
		// tool calls, that message folds into a toolRun group with no finalMessage.
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-tools',
						role: 'assistant',
						content: '',
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
						status: 'success',
						budgetNotices: [{ id: 'n1', code: 'budget.session' }],
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const cards = wrapper.findAll('[data-testid="agent-budget-notice-card"]');
		expect(cards).toHaveLength(1);
		expect(cards[0].attributes('data-code')).toBe('budget.session');
	});

	it('renders budget notices from the final text message of a tool run once', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-tools',
						role: 'assistant',
						content: '',
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
						status: 'success',
						budgetNotices: [{ id: 'n1', code: 'budget.alert' }],
					},
					{
						id: 'assistant-final',
						role: 'assistant',
						content: 'done',
						status: 'success',
						budgetNotices: [{ id: 'n2', code: 'budget.session' }],
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const codes = wrapper
			.findAll('[data-testid="agent-budget-notice-card"]')
			.map((card) => card.attributes('data-code'));
		expect(codes).toEqual(['budget.alert', 'budget.session']);
	});

	it('renders the review-failed callout when the run had only tool calls', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-tools',
						role: 'assistant',
						content: '',
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
						status: 'success',
						guardrailNotices: [{ id: 'g1', code: 'guardrail.keywords.g1', reason: 'no_trigger' }],
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const callouts = wrapper.findAll('[data-testid="agent-chat-guardrail-review-failed"]');
		expect(callouts).toHaveLength(1);
		expect(callouts[0].attributes('data-reason')).toBe('no_trigger');
	});

	it('renders review-failed callouts of a text message, one for each reason', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-final',
						role: 'assistant',
						content: 'done',
						status: 'success',
						guardrailNotices: [
							{ id: 'g1', code: 'guardrail.keywords.g1', reason: 'review_disabled' },
							{ id: 'g2', code: 'guardrail.keywords.g1', reason: 'workflow_unavailable' },
						],
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const reasons = wrapper
			.findAll('[data-testid="agent-chat-guardrail-review-failed"]')
			.map((callout) => callout.attributes('data-reason'));
		expect(reasons).toEqual(['review_disabled', 'workflow_unavailable']);
	});

	it('forwards the increase-budget event from a folded stop card', async () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-tools',
						role: 'assistant',
						content: '',
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
						status: 'success',
						budgetNotices: [{ id: 'n1', code: 'budget.session' }],
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		await wrapper.get('[data-testid="agent-budget-notice-increase"]').trigger('click');
		expect(wrapper.emitted('increase-budget')?.[0]).toEqual([
			{ field: 'sessionCostCapUsd', amount: 10 },
		]);
	});

	it('hides the increase action on a notice owned by a different agent', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				agentId: 'agent-1',
				messages: [
					{
						id: 'assistant-tools',
						role: 'assistant',
						content: '',
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
						status: 'success',
						budgetNotices: [{ id: 'n1', code: 'budget.monthly', agentId: 'agent-2' }],
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
				canIncreaseBudget: true,
			},
		});

		const card = wrapper.get('[data-testid="agent-budget-notice-card"]');
		expect(card.attributes('data-can-increase')).toBe('false');
	});

	it('shows the increase action on a notice owned by the previewed agent', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				agentId: 'agent-1',
				messages: [
					{
						id: 'assistant-tools',
						role: 'assistant',
						content: '',
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
						status: 'success',
						budgetNotices: [{ id: 'n1', code: 'budget.monthly', agentId: 'agent-1' }],
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
				canIncreaseBudget: true,
			},
		});

		const card = wrapper.get('[data-testid="agent-budget-notice-card"]');
		expect(card.attributes('data-can-increase')).toBe('true');
	});

	it('passes the increase permission and pending state to the notice cards', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-tools',
						role: 'assistant',
						content: '',
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
						status: 'success',
						budgetNotices: [{ id: 'n1', code: 'budget.session' }],
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
				canIncreaseBudget: true,
				budgetIncreasePending: true,
			},
		});

		const card = wrapper.get('[data-testid="agent-budget-notice-card"]');
		expect(card.attributes('data-can-increase')).toBe('true');
		expect(card.attributes('data-pending')).toBe('true');
	});

	it('renders external-wait notice via toolRun path for suspended integration action', () => {
		// isGroupable: role=assistant, toolCalls.length>0, content is empty → toolRun group
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-slack',
						role: 'assistant',
						content: '',
						toolCalls: [
							{
								tool: 'slack_action',
								toolCallId: 'tc-x',
								state: 'suspended',
								suspendPayload: { type: 'integration_action' },
							},
						],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const notices = wrapper.findAll('[data-testid="agent-chat-external-wait"]');
		expect(notices.length).toBeGreaterThan(0);
		expect(notices[0].text()).toContain('Slack');
	});

	it('strips the connection suffix from numbered integration tools (slack_2_action → Slack)', () => {
		// Second connection of the same platform: backend names it `slack_2_action`.
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-slack-2',
						role: 'assistant',
						content: '',
						toolCalls: [
							{
								tool: 'slack_2_action',
								toolCallId: 'tc-y',
								state: 'suspended',
								suspendPayload: { type: 'integration_action' },
							},
						],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const notices = wrapper.findAll('[data-testid="agent-chat-external-wait"]');
		expect(notices.length).toBeGreaterThan(0);
		expect(notices[0].text()).toContain('Slack');
		expect(notices[0].text()).not.toContain('Slack_2');
	});

	it('renders resolved display cards before assistant message actions', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-display-card',
						role: 'assistant',
						content: 'Here is your snapshot',
						interactive: {
							toolName: 'chat_action',
							toolCallId: 'tc-display',
							resolvedAt: 1,
							input: {
								card: {
									components: [{ type: 'fields', fields: [{ label: 'ARR', value: '$1m' }] }],
								},
							},
						},
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const card = wrapper.find('[data-testid="interactive-card-stub"]').element;
		const actions = wrapper.find('[data-test-id="agent-chat-message-actions"]').element;

		expect(card.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('renders display cards in persisted text order before the assistant footer', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-display-card',
						role: 'assistant',
						content: 'Before the card.After the card.',
						renderParts: [
							{ type: 'text', text: 'Before the card.' },
							{ type: 'interactive', toolCallId: 'tc-display' },
							{ type: 'text', text: 'After the card.' },
						],
						interactive: {
							toolName: 'chat_action',
							toolCallId: 'tc-display',
							resolvedAt: 1,
							input: {
								card: {
									components: [{ type: 'fields', fields: [{ label: 'ARR', value: '$1m' }] }],
								},
							},
						},
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const shells = wrapper.findAll('[data-testid="chat-message-shell"]');
		expect(shells).toHaveLength(1);
		expect(
			shells[0].get('[data-testid="shell-content"]').findAll('[data-testid="markdown-chunk"]'),
		).toHaveLength(2);
		expect(
			shells[0]
				.get('[data-testid="shell-content"]')
				.find('[data-testid="interactive-card-stub"]')
				.exists(),
		).toBe(true);
		expect(
			shells[0]
				.get('[data-testid="shell-actions"]')
				.find('[data-test-id="agent-chat-message-actions"]')
				.exists(),
		).toBe(true);
		const chunks = wrapper.findAll('[data-testid="markdown-chunk"]');
		const card = wrapper.find('[data-testid="interactive-card-stub"]').element;
		const actions = wrapper.find('[data-test-id="agent-chat-message-actions"]').element;

		expect(chunks).toHaveLength(2);
		expect(chunks[0].text()).toBe('Before the card.');
		expect(chunks[1].text()).toBe('After the card.');
		expect(
			chunks[0].element.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			card.compareDocumentPosition(chunks[1].element) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			chunks[1].element.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it('resumes an open card with the callback that the card passes for an accepted answer', async () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-open-card',
						role: 'assistant',
						content: '',
						interactives: [
							{
								toolName: 'chat_action',
								toolCallId: 'tc-open',
								runId: 'run-open',
								input: { card: { components: [{ type: 'section', text: 'Continue?' }] } },
							},
						],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});
		const onAccepted = vi.fn();

		const card = wrapper.findComponent({ name: 'InteractiveCardStub' });
		card.vm.$emit('submit', { answer: 'yes' }, onAccepted);
		card.vm.$emit('submit', { answer: 'no' });

		expect(wrapper.emitted('resume')).toEqual([
			[{ runId: 'run-open', toolCallId: 'tc-open', resumeData: { answer: 'yes' } }, onAccepted],
			[{ runId: 'run-open', toolCallId: 'tc-open', resumeData: { answer: 'no' } }, undefined],
		]);
	});

	it('renders multiple n8n chat cards from one assistant message', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-display-cards',
						role: 'assistant',
						content: 'Here are your snapshots',
						interactives: [
							{
								toolName: 'chat_action',
								toolCallId: 'tc-display-1',
								resolvedAt: 1,
								input: {
									card: {
										components: [{ type: 'fields', fields: [{ label: 'ARR', value: '$1m' }] }],
									},
								},
							},
							{
								toolName: 'chat_action',
								toolCallId: 'tc-display-2',
								resolvedAt: 1,
								input: {
									card: {
										components: [{ type: 'fields', fields: [{ label: 'Pipeline', value: '$4m' }] }],
									},
								},
							},
						],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		expect(wrapper.findAll('[data-testid="interactive-card-stub"]')).toHaveLength(2);
	});

	it('clears an answered n8n chat card from the chat', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-answered-card',
						role: 'assistant',
						content: 'Got it',
						interactive: {
							toolName: 'chat_action',
							toolCallId: 'tc-answered',
							resolvedAt: 1,
							input: {
								card: { components: [{ type: 'button', label: 'Approve', value: 'approve' }] },
							},
							resolvedValue: { type: 'button', value: 'approve' },
						},
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		expect(wrapper.find('[data-testid="interactive-card-stub"]').exists()).toBe(false);
	});

	it.each(['', 'Here is the request.'])(
		'keeps active chat cards inline and tool approvals in the composer: %s',
		(content) => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{
							id: 'assistant-open-cards',
							role: 'assistant',
							content,
							toolCalls: [{ tool: 'send_message', toolCallId: 'tc-approval', state: 'suspended' }],
							interactives: [
								{
									toolName: 'approval',
									toolCallId: 'tc-approval',
									runId: 'run-active',
									input: { type: 'approval', toolName: 'send_message', args: {} },
								},
								{
									toolName: 'chat_action',
									toolCallId: 'tc-stale',
									input: {
										card: { components: [{ type: 'button', label: 'Old', value: 'old' }] },
									},
								},
								{
									toolName: 'chat_action',
									toolCallId: 'tc-active',
									runId: 'run-active',
									input: {
										card: { components: [{ type: 'button', label: 'Approve', value: 'approve' }] },
									},
								},
							],
							status: 'awaitingUser',
						} satisfies ChatMessage,
					],
					messagingState: 'idle',
				},
			});

			const cards = wrapper.findAll('[data-testid="interactive-card-stub"]');
			expect(cards).toHaveLength(1);
			expect(cards[0].attributes('data-tool-call-id')).toBe('tc-active');
			expect(cards[0].attributes('data-run-id')).toBe('run-active');
		},
	);

	it.each(['', 'A few questions.'])('leaves the docked card to the composer: %s', (content) => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-docked',
						role: 'assistant',
						content,
						toolCalls: [{ tool: 'ask_host', toolCallId: 'tc-docked', state: 'suspended' }],
						interactives: [
							{
								toolName: INTERACTION_EXTENSION_TOOL_NAME,
								extensionKey: TEST_EXTENSION_KEY,
								toolCallId: 'tc-docked',
								runId: 'run-active',
								input: { question: 'Continue?' },
							},
							{
								toolName: 'chat_action',
								toolCallId: 'tc-inline',
								runId: 'run-active',
								input: {
									card: { components: [{ type: 'button', label: 'Approve', value: 'approve' }] },
								},
							},
						],
						status: 'awaitingUser',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
				dockedToolCallId: 'tc-docked',
			},
		});

		const cards = wrapper.findAll('[data-testid="interactive-card-stub"]');
		expect(cards.map((card) => card.attributes('data-tool-call-id'))).toEqual(['tc-inline']);
	});

	it('does not render external-wait notice for suspended chat_action tool (toolRun path)', () => {
		// isGroupable: role=assistant, toolCalls.length>0, content is empty → toolRun group
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-n8n',
						role: 'assistant',
						content: '',
						toolCalls: [
							{
								tool: 'chat_action',
								toolCallId: 'tc-n8n',
								state: 'suspended',
								suspendPayload: { type: 'integration_action' },
							},
						],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		expect(wrapper.find('[data-testid="agent-chat-external-wait"]').exists()).toBe(false);
	});

	it('renders external-wait notice via message path for suspended integration action (non-empty content)', () => {
		// isGroupable: role=assistant, toolCalls.length>0, but content is non-empty → message group
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-slack-msg',
						role: 'assistant',
						content: 'Working on it...',
						toolCalls: [
							{
								tool: 'slack_action',
								toolCallId: 'tc-x',
								state: 'suspended',
								suspendPayload: { type: 'integration_action' },
							},
						],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		const notices = wrapper.findAll('[data-testid="agent-chat-external-wait"]');
		expect(notices.length).toBeGreaterThan(0);
		expect(notices[0].text()).toContain('Slack');
	});

	it('does not render external-wait notice for suspended chat_action (message path)', () => {
		// isGroupable: role=assistant, toolCalls.length>0, but content is non-empty → message group
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-n8n-msg',
						role: 'assistant',
						content: 'Working on it...',
						toolCalls: [
							{
								tool: 'chat_action',
								toolCallId: 'tc-n8n',
								state: 'suspended',
								suspendPayload: { type: 'integration_action' },
							},
						],
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		expect(wrapper.find('[data-testid="agent-chat-external-wait"]').exists()).toBe(false);
	});

	it('shows a single action row for consecutive assistant messages and copies the whole run', async () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'assistant-1',
						role: 'assistant',
						content: 'First reply',
						status: 'success',
					} satisfies ChatMessage,
					{
						id: 'assistant-2',
						role: 'assistant',
						content: 'Second reply',
						status: 'success',
					} satisfies ChatMessage,
					{
						id: 'user-1',
						role: 'user',
						content: 'Next prompt',
						status: 'success',
					} satisfies ChatMessage,
				],
				messagingState: 'idle',
			},
		});

		expect(wrapper.findAll('[data-test-id="agent-chat-message-actions"]')).toHaveLength(1);

		await wrapper.find('[data-test-id="agent-chat-message-copy"]').trigger('click');
		await flushPromises();
		expect(copySpy).toHaveBeenCalledWith('First reply\n\nSecond reply');
	});

	describe('timestamp dividers', () => {
		const T0 = Date.parse('2026-04-26T10:00:00Z');

		it('does not render a divider above the first user message', () => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{ id: 'user-1', role: 'user', content: 'Hi', status: 'success', createdAt: T0 },
					] satisfies ChatMessage[],
					messagingState: 'idle',
				},
			});

			expect(wrapper.findAll('[data-testid="agent-chat-timestamp-divider"]')).toHaveLength(0);
		});

		it('renders a divider only when the gap since the previous user message exceeds the window', () => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{ id: 'user-1', role: 'user', content: 'Hi', status: 'success', createdAt: T0 },
						{
							id: 'user-2',
							role: 'user',
							content: 'Again',
							status: 'success',
							createdAt: T0 + 5 * 60_000,
						},
						{
							id: 'user-3',
							role: 'user',
							content: 'Later',
							status: 'success',
							createdAt: T0 + 2 * 60 * 60_000,
						},
					] satisfies ChatMessage[],
					messagingState: 'idle',
				},
			});

			const dividers = wrapper.findAll('[data-testid="agent-chat-timestamp-divider"]');
			expect(dividers).toHaveLength(1);
			expect(dividers[0].element.nextElementSibling?.textContent).toContain('Later');
		});

		it('renders a divider across midnight even inside the window', () => {
			// Local time on purpose: the rule is about the viewer's calendar day.
			const lateNight = new Date('2026-04-26T23:40:00').getTime();
			const afterMidnight = new Date('2026-04-27T00:20:00').getTime();
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{ id: 'user-1', role: 'user', content: 'Hi', status: 'success', createdAt: lateNight },
						{
							id: 'user-2',
							role: 'user',
							content: 'Again',
							status: 'success',
							createdAt: afterMidnight,
						},
					] satisfies ChatMessage[],
					messagingState: 'idle',
				},
			});

			const dividers = wrapper.findAll('[data-testid="agent-chat-timestamp-divider"]');
			expect(dividers).toHaveLength(1);
			expect(dividers[0].element.nextElementSibling?.textContent).toContain('Again');
		});

		it('renders no divider at all when createdAt is absent', () => {
			const wrapper = mount(AgentChatMessageList, {
				props: {
					messages: [
						{ id: 'user-1', role: 'user', content: 'Hi', status: 'success' },
						{ id: 'user-2', role: 'user', content: 'Again', status: 'success' },
					] satisfies ChatMessage[],
					messagingState: 'idle',
				},
			});

			expect(wrapper.findAll('[data-testid="agent-chat-timestamp-divider"]')).toHaveLength(0);
		});
	});
	describe('host tool-result renderers', () => {
		const savedNote: ToolCall = {
			tool: TEST_RESULT_TOOL_NAME,
			toolCallId: 'tc-note',
			state: 'done',
			input: { text: 'Remember this' },
			output: { saved: true },
		};
		const httpCall: ToolCall = {
			tool: 'http_request',
			toolCallId: 'tc-http',
			state: 'done',
			output: { status: 200 },
		};

		function assistantMessage(toolCalls: ToolCall[], content = ''): ChatMessage {
			return { id: 'assistant-1', role: 'assistant', content, toolCalls, status: 'success' };
		}

		function mountList(messages: ChatMessage[], withExtension = true) {
			return mount(AgentChatMessageList, {
				props: { messages, messagingState: 'idle' },
				global: withExtension
					? {
							provide: {
								[AGENTS_CHAT_INTERACTION_EXTENSIONS]: computed(() => [testToolResultExtension]),
							},
						}
					: {},
			});
		}

		function stepToolCallIds(wrapper: ReturnType<typeof mountList>): string[] {
			return wrapper
				.findAllComponents({ name: 'AgentChatActivity' })
				.flatMap((steps) => (steps.props('toolCalls') as ToolCall[]).map((tc) => tc.toolCallId));
		}

		it.each([
			['a tool run', ''],
			['a message with text', 'Saved your note.'],
		])('renders the host component in place of the default step in %s', (_, content) => {
			const wrapper = mountList([assistantMessage([httpCall, savedNote], content)]);

			const results = wrapper.findAll('[data-testid="agent-chat-host-tool-result"]');
			expect(results).toHaveLength(1);
			expect(results[0].find('[data-testid="test-tool-result"]').text()).toContain('tc-note');
			expect(results[0].text()).toContain('{"saved":true}');
			expect(stepToolCallIds(wrapper)).toEqual(['tc-http']);
			wrapper.unmount();
		});

		it.each([
			[
				'keeps the default step and renders a host footer after the steps',
				[testToolFooterExtension],
				['tc-http', 'tc-note'],
				1,
			],
			[
				'renders a host footer for a call that a host result replaces',
				[testToolResultExtension, testToolFooterExtension],
				['tc-http'],
				2,
			],
		])('%s', (_, extensions, steps, hostComponents) => {
			const wrapper = mount(AgentChatMessageList, {
				props: { messages: [assistantMessage([httpCall, savedNote])], messagingState: 'idle' },
				global: { provide: { [AGENTS_CHAT_INTERACTION_EXTENSIONS]: computed(() => extensions) } },
			});

			expect(wrapper.findAll('[data-testid="test-tool-result"]')).toHaveLength(hostComponents);
			expect(stepToolCallIds(wrapper)).toEqual(steps);
			wrapper.unmount();
		});

		it('hides the tool steps when the host renders every call', () => {
			const wrapper = mountList([assistantMessage([savedNote])]);

			expect(wrapper.findAll('[data-testid="test-tool-result"]')).toHaveLength(1);
			expect(wrapper.findComponent({ name: 'AgentChatActivity' }).exists()).toBe(false);
			wrapper.unmount();
		});

		it('renders the default step without extensions', () => {
			const wrapper = mountList([assistantMessage([httpCall, savedNote])], false);

			expect(wrapper.find('[data-testid="agent-chat-host-tool-result"]').exists()).toBe(false);
			expect(stepToolCallIds(wrapper)).toEqual(['tc-http', 'tc-note']);
			wrapper.unmount();
		});

		it('falls back to the default step until the call finishes', async () => {
			const running: ToolCall = { ...savedNote, state: 'running', output: undefined };
			const wrapper = mountList([assistantMessage([running])]);

			expect(wrapper.find('[data-testid="test-tool-result"]').exists()).toBe(false);
			expect(stepToolCallIds(wrapper)).toEqual(['tc-note']);

			await wrapper.setProps({ messages: [assistantMessage([savedNote])] });

			expect(wrapper.findAll('[data-testid="test-tool-result"]')).toHaveLength(1);
			expect(stepToolCallIds(wrapper)).toEqual([]);
			wrapper.unmount();
		});

		it('falls back to the default step until the output arrives', () => {
			const ended: ToolCall = { ...savedNote, output: undefined };
			const wrapper = mountList([assistantMessage([ended])]);

			expect(wrapper.find('[data-testid="test-tool-result"]').exists()).toBe(false);
			expect(stepToolCallIds(wrapper)).toEqual(['tc-note']);
			wrapper.unmount();
		});

		it('keeps the default step for a suspended copy of a call that finished later', () => {
			const suspended: ToolCall = { ...savedNote, state: 'suspended', output: undefined };
			const wrapper = mountList([
				{ ...assistantMessage([suspended], 'Saving your note.'), id: 'assistant-1' },
				{ ...assistantMessage([savedNote]), id: 'assistant-2' },
			]);

			const results = wrapper.findAll('[data-testid="test-tool-result"]');
			expect(results).toHaveLength(1);
			expect(results[0].text()).toContain('{"saved":true}');
			expect(stepToolCallIds(wrapper)).toEqual([]);
			wrapper.unmount();
		});

		it('falls back to the default step for a failed call', () => {
			const failed: ToolCall = { ...savedNote, state: 'error', output: 'boom' };
			const wrapper = mountList([assistantMessage([failed])]);

			expect(wrapper.find('[data-testid="test-tool-result"]').exists()).toBe(false);
			expect(stepToolCallIds(wrapper)).toEqual(['tc-note']);
			wrapper.unmount();
		});
	});

	describe('host event renderers', () => {
		function hostEvent(name: string, id: string): AgentsChatHostEvent {
			return { id, name, payload: { id } };
		}

		function assistantMessage(
			hostEvents: AgentsChatHostEvent[],
			overrides: Partial<ChatMessage> = {},
		): ChatMessage {
			return {
				id: 'assistant-1',
				role: 'assistant',
				content: 'Answer text',
				status: 'success',
				hostEvents,
				...overrides,
			};
		}

		function mountList(messages: ChatMessage[], withExtensions = true) {
			return mount(AgentChatMessageList, {
				props: { messages, messagingState: 'idle' },
				global: withExtensions
					? {
							provide: {
								[AGENTS_CHAT_INTERACTION_EXTENSIONS]: computed(() => testHostEventExtensions),
							},
						}
					: {},
			});
		}

		/** Host events and text in document order, as `placement:id` and `text`. */
		function renderOrder(wrapper: ReturnType<typeof mountList>): string[] {
			return wrapper
				.findAll('[data-testid="agent-chat-host-event"], [data-testid="markdown-chunk"]')
				.map((element) => {
					if (element.attributes('data-testid') === 'markdown-chunk') return 'text';
					const payload = JSON.parse(element.find('pre').text()) as { id: string };
					return `${element.attributes('data-placement')}:${payload.id}`;
				});
		}

		it('renders start events before the text and end events after it, in arrival order', () => {
			const wrapper = mountList([
				assistantMessage([
					hostEvent(TEST_HOST_EVENT.END, 'end-1'),
					hostEvent(TEST_HOST_EVENT.START, 'start-1'),
					hostEvent(TEST_HOST_EVENT.START, 'start-2'),
					hostEvent(TEST_HOST_EVENT.END, 'end-2'),
				]),
			]);

			expect(renderOrder(wrapper)).toEqual([
				'start:start-1',
				'start:start-2',
				'text',
				'end:end-1',
				'end:end-2',
			]);
			wrapper.unmount();
		});

		it('keeps a run with only hidden plan calls when a host event in it renders', () => {
			const wrapper = mountList([
				planMessage(planView()),
				{ id: 'user-1', role: 'user', content: 'Continue' },
				{
					...planMessage(planView({ revision: 2 }), { tool: 'update_plan', toolCallId: 'update' }),
					status: 'success',
					hostEvents: [hostEvent(TEST_HOST_EVENT.START, 'context')],
				},
			]);

			expect(renderOrder(wrapper)).toEqual(['start:context']);
			wrapper.unmount();
		});

		it('renders no host events on a user message', () => {
			const wrapper = mountList([
				{
					id: 'user-1',
					role: 'user',
					content: 'Hello',
					hostEvents: [
						hostEvent(TEST_HOST_EVENT.START, 'start'),
						hostEvent(TEST_HOST_EVENT.END, 'end'),
						hostEvent(TEST_HOST_EVENT.TRANSIENT, 'transient'),
					],
				},
			]);

			expect(wrapper.findAll('[data-testid="agent-chat-host-event"]')).toHaveLength(0);
			wrapper.unmount();
		});

		it('renders a keyed re-emit in place of the earlier event with the same key', () => {
			const wrapper = mountList([
				assistantMessage([
					{ ...hostEvent(TEST_HOST_EVENT.START, 'context-1'), key: 'context' },
					hostEvent(TEST_HOST_EVENT.START, 'other'),
					{ ...hostEvent(TEST_HOST_EVENT.START, 'context-2'), key: 'context' },
				]),
			]);

			expect(renderOrder(wrapper)).toEqual(['start:context-2', 'start:other', 'text']);
			wrapper.unmount();
		});

		it('keeps the host component mounted when a later message in the run re-emits a keyed event', async () => {
			const context = (id: string): AgentsChatHostEvent => ({
				...hostEvent(TEST_HOST_EVENT.START, id),
				key: 'context',
			});
			const first = assistantMessage([context('context-1')], {
				id: 'assistant-1',
				content: '',
				status: 'success',
				toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
			});
			const wrapper = mountList([first]);
			const before = wrapper.find('[data-testid="agent-chat-host-event"]').element;

			await wrapper.setProps({
				messages: [
					first,
					assistantMessage([context('context-2')], {
						id: 'assistant-2',
						content: 'Done',
						status: 'streaming',
					}),
				],
			});

			const after = wrapper.findAll('[data-testid="agent-chat-host-event"]');
			expect(after).toHaveLength(1);
			expect(after[0].element).toBe(before);
			expect(renderOrder(wrapper)).toEqual(['start:context-2', 'text']);
			wrapper.unmount();
		});

		it('passes the event and its message to the host component', () => {
			const wrapper = mountList([assistantMessage([hostEvent(TEST_HOST_EVENT.START, 's')])]);

			const rendered = wrapper.find('[data-testid="test-host-event"]');
			expect(rendered.find('span').text()).toBe(TEST_HOST_EVENT.START);
			expect(rendered.find('em').text()).toBe('assistant-1');
			wrapper.unmount();
		});

		it.each([
			{ name: 'a message', content: 'Answer text', final: [] },
			{
				name: 'a tool run',
				content: '',
				final: [
					{ id: 'assistant-2', role: 'assistant', content: 'Done', status: 'success' } as const,
				],
			},
		])(
			'passes tool-call events to the step of their call in $name, and shows the rest at the start',
			({ content, final }) => {
				const toolCallEvent = (id: string, toolCallId: string): AgentsChatHostEvent => ({
					id,
					name: TEST_HOST_EVENT.TOOL_CALL,
					payload: { id, toolCallId },
				});
				const wrapper = mountList([
					assistantMessage([toolCallEvent('approval', 'tc-1'), toolCallEvent('orphan', 'tc-9')], {
						content,
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
					}),
					...final,
				]);

				const hostEvents = wrapper
					.findComponent({ name: 'AgentChatActivity' })
					.props('hostEvents') as Map<string, Array<{ event: AgentsChatHostEvent }>>;
				expect([...hostEvents.keys()]).toEqual(['tc-1']);
				expect(hostEvents.get('tc-1')?.map(({ event }) => event.id)).toEqual(['approval']);
				expect(renderOrder(wrapper)).toEqual(['start:orphan', 'text']);
				wrapper.unmount();
			},
		);

		it('renders start events before the tool steps of a tool run', () => {
			const wrapper = mountList([
				assistantMessage([hostEvent(TEST_HOST_EVENT.START, 's')], {
					content: '',
					toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
				}),
				{ id: 'assistant-2', role: 'assistant', content: 'Found it', status: 'success' },
			]);

			const content = wrapper.find('[data-testid="agent-chat-host-event"]').element.parentElement;
			const steps = wrapper.findComponent({ name: 'AgentChatActivity' });
			expect(steps.exists()).toBe(true);
			expect(content?.firstElementChild?.getAttribute('data-placement')).toBe('start');
			expect(renderOrder(wrapper)).toEqual(['start:s', 'text']);
			wrapper.unmount();
		});

		it('renders thinking events in the activity, before the reasoning', () => {
			const wrapper = mountList([
				assistantMessage([hostEvent(TEST_HOST_EVENT.THINKING, 'context')], {
					thinkingSegments: [{ id: 'reasoning-1', content: 'Plan the reply.' }],
				}),
			]);

			const activity = wrapper.find('[data-test-id="activity-stub"]');
			const children = activity
				.findAll('[data-testid="agent-chat-host-event"], [data-test-id="shared-reasoning-block"]')
				.map((element) => element.attributes('data-placement') ?? 'reasoning');
			expect(children).toEqual(['thinking', 'reasoning']);
			expect(renderOrder(wrapper)).toEqual(['thinking:context', 'text']);
			wrapper.unmount();
		});

		it('renders thinking events in the activity of a tool run', () => {
			const wrapper = mountList([
				assistantMessage([hostEvent(TEST_HOST_EVENT.THINKING, 'context')], {
					content: '',
					toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
					thinkingSegments: [{ id: 'reasoning-1', content: 'Choose a tool.' }],
				}),
				{ id: 'assistant-2', role: 'assistant', content: 'Found it', status: 'success' },
			]);

			const activity = wrapper.find('[data-test-id="activity-stub"]');
			expect(
				activity.find('[data-testid="agent-chat-host-event"]').attributes('data-placement'),
			).toBe('thinking');
			expect(renderOrder(wrapper)).toEqual(['thinking:context', 'text']);
			wrapper.unmount();
		});

		it('renders thinking events in the activity before the reasoning arrives', () => {
			const wrapper = mountList([
				assistantMessage([hostEvent(TEST_HOST_EVENT.THINKING, 'context')]),
			]);

			expect(wrapper.find('[data-test-id="shared-thinking-block"]').exists()).toBe(false);
			expect(
				wrapper
					.find('[data-test-id="activity-stub"] [data-testid="agent-chat-host-event"]')
					.exists(),
			).toBe(true);
			expect(renderOrder(wrapper)).toEqual(['thinking:context', 'text']);
			wrapper.unmount();
		});

		it('shows transient events while the message has no text and hides them once text exists', async () => {
			const events = [hostEvent(TEST_HOST_EVENT.TRANSIENT, 't')];
			const wrapper = mountList([
				assistantMessage(events, {
					content: '',
					status: 'streaming',
					toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'running' }],
				}),
			]);

			expect(renderOrder(wrapper)).toEqual(['transient:t']);

			await wrapper.setProps({
				messages: [
					assistantMessage(events, {
						content: 'The answer',
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'done' }],
					}),
				],
			});

			expect(renderOrder(wrapper)).toEqual(['text']);
			wrapper.unmount();
		});

		it('keeps transient events from settled steps until their ordered run finishes', async () => {
			const previous = assistantMessage([hostEvent(TEST_HOST_EVENT.TRANSIENT, 'previous')], {
				id: 'previous',
				executionId: 'previous-run',
				content: '',
				toolCalls: [{ tool: 'search', toolCallId: 'previous-search', state: 'done' }],
			});
			const first = assistantMessage([hostEvent(TEST_HOST_EVENT.TRANSIENT, 'working')], {
				executionId: 'run',
				content: '',
				toolCalls: [{ tool: 'search', toolCallId: 'search', state: 'done' }],
			});
			const last: ChatMessage = {
				id: 'tail',
				role: 'assistant',
				content: '',
				executionId: 'run',
				status: 'streaming',
				toolCalls: [{ tool: 'read', toolCallId: 'read', state: 'running' }],
			};
			const wrapper = mountList([previous, first, last]);
			onTestFinished(() => wrapper.unmount());

			expect(renderOrder(wrapper)).toEqual(['transient:working']);

			await wrapper.setProps({
				messagingState: 'receiving',
				messages: [
					previous,
					first,
					{
						...last,
						status: 'success',
						toolCalls: [{ tool: 'read', toolCallId: 'read', state: 'done' }],
					},
				],
			});
			expect(renderOrder(wrapper)).toEqual(['transient:working']);

			await wrapper.setProps({ messagingState: 'idle' });
			expect(renderOrder(wrapper)).toEqual([]);
		});

		it('shows transient events of a tool-only step after narration in the same run', () => {
			const narration = assistantMessage([], {
				id: 'narration',
				executionId: 'run',
				content: "I'll search",
				renderParts: [
					{ type: 'text', text: "I'll search" },
					{ type: 'tool-call', toolCallId: 'search' },
				],
				toolCalls: [{ tool: 'search', toolCallId: 'search', state: 'done' }],
			});
			const step = assistantMessage([hostEvent(TEST_HOST_EVENT.TRANSIENT, 'connecting')], {
				id: 'step',
				executionId: 'run',
				content: '',
				status: 'streaming',
				toolCalls: [{ tool: 'read', toolCallId: 'read', state: 'running' }],
			});
			const wrapper = mountList([narration, step]);
			onTestFinished(() => wrapper.unmount());

			expect(renderOrder(wrapper)).toContain('transient:connecting');
		});

		it('hides transient events when a tool run finishes without text', async () => {
			const events = [hostEvent(TEST_HOST_EVENT.TRANSIENT, 't')];
			const wrapper = mountList([
				assistantMessage(events, {
					content: '',
					status: 'streaming',
					toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'running' }],
				}),
			]);

			expect(renderOrder(wrapper)).toEqual(['transient:t']);

			await wrapper.setProps({
				messages: [
					assistantMessage(events, {
						content: '',
						status: 'error',
						toolCalls: [{ tool: 'search', toolCallId: 'tc-1', state: 'error' }],
					}),
				],
			});

			expect(renderOrder(wrapper)).toEqual([]);
			wrapper.unmount();
		});

		it('removes a transient-only message when its turn finishes', async () => {
			const events = [hostEvent(TEST_HOST_EVENT.TRANSIENT, 't')];
			const wrapper = mountList([assistantMessage(events, { content: '', status: 'streaming' })]);

			expect(renderOrder(wrapper)).toEqual(['transient:t']);

			await wrapper.setProps({
				messages: [assistantMessage(events, { content: '', status: undefined })],
			});

			expect(renderOrder(wrapper)).toEqual([]);
			expect(wrapper.findAll('[class*="assistant"]')).toHaveLength(0);
			wrapper.unmount();
		});

		it('keeps transient events while the turn waits for the user', () => {
			const wrapper = mountList([
				assistantMessage([hostEvent(TEST_HOST_EVENT.TRANSIENT, 't')], {
					content: '',
					status: 'awaitingUser',
				}),
			]);

			expect(renderOrder(wrapper)).toEqual(['transient:t']);
			wrapper.unmount();
		});

		it('renders nothing for unknown events', () => {
			const wrapper = mountList([assistantMessage([hostEvent('other.event', 'o')])]);

			expect(renderOrder(wrapper)).toEqual(['text']);
			wrapper.unmount();
		});

		it('renders a host-event-only message with a visible event', () => {
			const wrapper = mountList([
				assistantMessage([hostEvent(TEST_HOST_EVENT.END, 'e')], { content: '' }),
			]);

			expect(renderOrder(wrapper)).toEqual(['end:e']);
			expect(wrapper.findAll('[class*="assistant"]')).toHaveLength(1);
			wrapper.unmount();
		});

		it('hides a host-event-only message without a visible event', () => {
			const wrapper = mountList([
				{ id: 'user-1', role: 'user', content: 'Hi' },
				assistantMessage([hostEvent('other.event', 'o')], {
					content: '',
				}),
			]);

			expect(wrapper.findAll('[class*="assistant"]')).toHaveLength(0);
			wrapper.unmount();
		});

		it('renders the host events of a background job signal message', () => {
			const wrapper = mountList([
				assistantMessage([hostEvent(TEST_HOST_EVENT.END, 'e')], {
					content: '',
					backgroundJobSignal: {
						tasks: [{ id: 'job-1', title: 'Research', kind: 'subagent', status: 'completed' }],
					},
				}),
			]);

			expect(wrapper.find('[data-testid="agent-chat-background-job-signal"]').exists()).toBe(true);
			expect(renderOrder(wrapper)).toEqual(['end:e']);
			wrapper.unmount();
		});

		it('keeps only the signal row of a background job signal message without a visible event', () => {
			const message = assistantMessage([hostEvent('other.event', 'o')], {
				content: '',
				backgroundJobSignal: {
					tasks: [{ id: 'job-1', title: 'Research', kind: 'subagent', status: 'completed' }],
				},
			});
			const withEvents = mountList([message]);
			const withoutEvents = mountList([{ ...message, hostEvents: undefined }]);

			expect(withEvents.find('[data-testid="agent-chat-background-job-signal"]').exists()).toBe(
				true,
			);
			expect(withEvents.html()).toBe(withoutEvents.html());
			withEvents.unmount();
			withoutEvents.unmount();
		});

		it('renders no host events without extensions', () => {
			const messages = [
				assistantMessage([
					hostEvent(TEST_HOST_EVENT.START, 's'),
					hostEvent(TEST_HOST_EVENT.END, 'e'),
				]),
			];
			const withEvents = mountList(messages, false);
			const withoutEvents = mountList([{ ...messages[0], hostEvents: undefined }], false);

			expect(renderOrder(withEvents)).toEqual(['text']);
			expect(withEvents.html()).toBe(withoutEvents.html());
			withEvents.unmount();
			withoutEvents.unmount();
		});
	});
});

describe('AgentChatMessageList ordered trace', () => {
	const run: ChatMessage[] = [
		{ id: 'user', role: 'user', content: 'Question' },
		{
			id: 'narration',
			role: 'assistant',
			content: 'Searching.',
			renderParts: [{ type: 'text', text: 'Searching.' }],
		},
		{
			id: 'tools',
			role: 'assistant',
			content: '',
			toolCalls: [{ tool: 'search', toolCallId: 'search', state: 'done' }],
			renderParts: [{ type: 'tool-call', toolCallId: 'search' }],
		},
		{
			id: 'answer',
			role: 'assistant',
			content: 'Answer',
			status: 'success',
			renderParts: [{ type: 'text', text: 'Answer' }],
		},
	];

	it('shows a finished run in one shell, with the narration in the collapsed work', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: { messages: run, messagingState: 'idle' },
		});

		const shells = wrapper.findAll('[data-testid="chat-message-shell"]');
		expect(shells.map((shell) => shell.attributes('data-role'))).toEqual(['user', 'assistant']);
		const activity = shells[1].get('[data-test-id="activity-stub"]');
		expect(activity.attributes('data-parts')).toBe('text:Searching.|tool-call');
		expect(activity.attributes('data-collapsed')).toBe('true');
		expect(wrapper.findAll('[data-testid="markdown-chunk"]').map((chunk) => chunk.text())).toEqual([
			'Answer',
		]);
		wrapper.unmount();
	});

	it('hides the footer while a later step of the run still streams', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{ id: 'user', role: 'user', content: 'Question' },
					{
						id: 'narration',
						role: 'assistant',
						content: 'I will search first.',
						status: 'success',
						toolCalls: [{ tool: 'search', toolCallId: 'search', state: 'done' }],
					},
					{
						id: 'tools',
						role: 'assistant',
						content: '',
						status: 'streaming',
						toolCalls: [{ tool: 'fetch', toolCallId: 'fetch', state: 'done' }],
					},
				],
				messagingState: 'receiving',
			},
		});

		expect(wrapper.find('[data-test-id="agent-chat-message-copy"]').exists()).toBe(false);
		wrapper.unmount();
	});

	it('shows each reply file once across the steps of an ordered run', () => {
		const report = {
			fileId: 'report',
			fileName: 'report.pdf',
			mimeType: 'application/pdf',
			sizeBytes: 42,
		};
		const chart = { ...report, fileId: 'chart', fileName: 'chart.pdf' };
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'report-step',
						role: 'assistant',
						content: 'Here is the report.',
						toolCalls: [{ tool: 'chat_action', toolCallId: 'send-report', state: 'done' }],
						attachments: [report],
					},
					{
						id: 'chart-step',
						role: 'assistant',
						content: 'Here is the chart.',
						toolCalls: [{ tool: 'chat_action', toolCallId: 'send-chart', state: 'done' }],
						attachments: [chart, { ...report }],
					},
				],
				messagingState: 'idle',
				projectId: 'p1',
				agentId: 'a1',
			},
		});

		expect(wrapper.findAll('a[download]').map((link) => link.attributes('download'))).toEqual([
			'report.pdf',
			'chart.pdf',
		]);
		wrapper.unmount();
	});

	it('shows the question before its card outside the collapsed trace', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					...run.slice(0, 3),
					{
						id: 'question',
						role: 'assistant',
						content: 'Which channel should I use?',
						status: 'awaitingUser',
						renderParts: [
							{ type: 'text', text: 'Which channel should I use?' },
							{ type: 'tool-call', toolCallId: 'ask' },
							{ type: 'interactive', toolCallId: 'ask' },
						],
						toolCalls: [{ tool: 'chat_action', toolCallId: 'ask', state: 'suspended' }],
						interactive: {
							toolName: 'chat_action',
							toolCallId: 'ask',
							runId: 'execution',
							input: { card: { components: [{ type: 'button', label: 'Slack', value: 'slack' }] } },
						},
					},
				],
				messagingState: 'idle',
			},
		});

		const activity = wrapper.get('[data-test-id="activity-stub"]');
		expect(activity.attributes('data-collapsed')).toBe('true');
		expect(activity.attributes('data-parts')).toBe('text:Searching.|tool-call|tool-call');
		const question = wrapper.get('[data-testid="markdown-chunk"]');
		expect(question.text()).toBe('Which channel should I use?');
		const card = wrapper.get('[data-testid="interactive-card-stub"]');
		expect(question.element.compareDocumentPosition(card.element)).toBe(
			Node.DOCUMENT_POSITION_FOLLOWING,
		);
		wrapper.unmount();
	});

	it('shows and copies only the response in a single-message task summary', async () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'summary',
						role: 'assistant',
						content: 'Checking the results. Found 12 threads.',
						status: 'success',
						thinkingSegments: [{ id: 'review', content: 'Review results.' }],
						renderParts: [
							{ type: 'text', text: 'Checking the results.' },
							{ type: 'reasoning', segmentId: 'review' },
							{ type: 'text', text: 'Found 12 threads.' },
						],
						backgroundJobSignal: {
							isFinal: true,
							tasks: [{ id: 'job', title: 'Research', kind: 'subagent', status: 'completed' }],
						},
					},
				],
				messagingState: 'idle',
			},
		});

		expect(wrapper.get('[data-test-id="activity-stub"]').attributes('data-parts')).toBe(
			'text:Checking the results.|reasoning',
		);
		const summary = wrapper.get('[data-testid="agent-chat-task-summary"]');
		expect(summary.text()).toContain('Found 12 threads.');
		expect(summary.text()).not.toContain('Checking the results.');
		await wrapper.get('[data-test-id="agent-chat-message-copy"]').trigger('click');
		expect(copySpy).toHaveBeenLastCalledWith('Found 12 threads.');
		wrapper.unmount();
	});

	it('keeps the work of a run open while it streams', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: run.map((message) =>
					message.id === 'answer' ? { ...message, status: 'streaming' as const } : message,
				),
				messagingState: 'receiving',
			},
		});

		expect(wrapper.get('[data-test-id="activity-stub"]').attributes('data-collapsed')).toBe(
			'false',
		);
		wrapper.unmount();
	});

	it('copies the text above a rendered card with the text after it', async () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					{
						id: 'results',
						role: 'assistant',
						content: 'Here are the results\n\nTotal: 12',
						status: 'success',
						renderParts: [
							{ type: 'text', text: 'Here are the results' },
							{ type: 'tool-call', toolCallId: 'card' },
							{ type: 'interactive', toolCallId: 'card' },
							{ type: 'text', text: 'Total: 12' },
						],
						toolCalls: [{ tool: 'chat_action', toolCallId: 'card', state: 'done' }],
						interactive: {
							toolName: 'chat_action',
							toolCallId: 'card',
							resolvedAt: 1,
							input: {
								card: {
									components: [{ type: 'fields', fields: [{ label: 'Rows', value: '12' }] }],
								},
							},
						},
					},
				],
				messagingState: 'idle',
			},
		});
		onTestFinished(() => wrapper.unmount());

		await wrapper.get('[data-test-id="agent-chat-message-copy"]').trigger('click');
		expect(copySpy).toHaveBeenLastCalledWith('Here are the results\n\nTotal: 12');
	});

	it('keeps the work open when an error notice follows a finished tool step', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: [
					...run.slice(0, 3).map((message) => ({ ...message, status: 'success' as const })),
					{
						id: 'notice',
						role: 'assistant',
						content: 'The model call failed.',
						status: 'error',
						errorNotice: true,
					},
				],
				messagingState: 'idle',
			},
		});
		onTestFinished(() => wrapper.unmount());

		expect(wrapper.get('[data-test-id="activity-stub"]').attributes('data-collapsed')).toBe(
			'false',
		);
	});

	it('keeps the work of a failed run open', () => {
		const wrapper = mount(AgentChatMessageList, {
			props: {
				messages: run.map((message) =>
					message.id === 'answer' ? { ...message, status: 'error' as const } : message,
				),
				messagingState: 'idle',
			},
		});

		expect(wrapper.get('[data-test-id="activity-stub"]').attributes('data-collapsed')).toBe(
			'false',
		);
		wrapper.unmount();
	});
});

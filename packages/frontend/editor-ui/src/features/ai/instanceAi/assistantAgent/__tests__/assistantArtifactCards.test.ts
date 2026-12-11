import {
	AGENT_BUILDER_TOOL_NAMES,
	TOOL_CATALOG_CALL_TOOL_NAME,
	WORKFLOW_BUILDER_TOOL_NAMES,
	type InstanceAiNodeVersionChange,
} from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { within } from '@testing-library/vue';
import { describe, expect, it } from 'vitest';
import { computed, defineComponent, h, provide, reactive, readonly, type Component } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import type { ArtifactInfo } from '@/features/ai/instanceAi/agentTimeline.utils';
import {
	provideArtifactThread,
	type ArtifactThread,
} from '@/features/ai/instanceAi/artifactThread';
import type { ArtifactToolCall, ArtifactTurn } from '@/features/ai/instanceAi/artifactTurns';
import { toAssistantArtifactTurns } from '@/features/ai/instanceAi/assistantAgent/assistantArtifactTurns';
import AssistantToolFooter from '@/features/ai/instanceAi/assistantAgent/AssistantToolFooter.vue';
import {
	INSTANCE_AI_EMBED_SUBJECT_KEY,
	type InstanceAiEmbedSubject,
} from '@/features/ai/instanceAi/embed/instanceAiEmbed.types';
import type { ResourceEntry } from '@/features/ai/instanceAi/useResourceRegistry';
import type { AgentsChatInteractionExtension } from '@/features/ai/shared/agentsChat/interactionRegistry';
import type { ChatMessage, ToolCall } from '@/features/ai/shared/agentsChat/types';

import AssistantArtifactCard from '../AssistantArtifactCard.vue';
import {
	ASSISTANT_ARTIFACT_CARDS,
	ASSISTANT_NODE_VERSION_CHANGES,
	findAssistantArtifactCards,
	provideAssistantArtifactCards,
} from '../assistantArtifactCards';

function build(toolCallId: string, workflowId: string, success = true): ArtifactToolCall {
	return {
		toolCallId,
		toolName: WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW,
		args: {},
		result: { success, workflowId, workflowName: `Workflow ${workflowId}` },
		isLoading: false,
	};
}

/** A build whose result has a change list. `nodeVersionChanges` is unknown, to hold a malformed list. */
function buildWithChanges(toolCallId: string, nodeVersionChanges: unknown): ArtifactToolCall {
	const call = build(toolCallId, 'w1');
	return { ...call, result: { success: true, workflowId: 'w1', nodeVersionChanges } };
}

const kafkaChange: InstanceAiNodeVersionChange = {
	nodeName: 'Kafka',
	fromVersion: 1,
	toVersion: 2,
	outcomes: [
		{
			kind: 'mapped',
			parameter: 'options.compression',
			label: 'options.compression',
			oldValue: true,
			newValue: 'gzip',
		},
	],
};

function selectAgent(toolCallId: string, agentId: string): ArtifactToolCall {
	return {
		toolCallId,
		toolName: AGENT_BUILDER_TOOL_NAMES.SELECT_AGENT,
		args: {},
		result: { ok: true, agentChange: 'created', agentId, agentName: 'Helper', projectId: 'p1' },
		isLoading: false,
	};
}

function patchConfig(toolCallId: string, agentId: string): ArtifactToolCall {
	return {
		toolCallId,
		toolName: AGENT_BUILDER_TOOL_NAMES.PATCH_CONFIG,
		args: {},
		result: { configMutated: true, agentId, agentName: 'Helper' },
		isLoading: false,
	};
}

function turn(id: string, toolCalls: ArtifactToolCall[], isLive = false): ArtifactTurn {
	return { id, role: 'assistant', isLive, toolCalls };
}

const panelSubject = { type: 'agent' as const, id: 'subject-agent', projectId: 'p1' };

describe('findAssistantArtifactCards', () => {
	it('shows no workflow card in the full view', () => {
		expect(findAssistantArtifactCards([turn('t1', [build('c1', 'w1')])], undefined).size).toBe(0);
	});

	it('shows a workflow card at the first successful build of each turn in the embedded panel', () => {
		const cards = findAssistantArtifactCards(
			[
				turn('t1', [
					build('c1', 'w1', false),
					build('c2', 'w1'),
					build('c3', 'w1'),
					build('c4', 'w2'),
				]),
				turn('t2', [build('c5', 'w1')]),
			],
			panelSubject,
		);

		expect([...cards.keys()]).toEqual(['c2', 'c4', 'c5']);
		expect(cards.get('c2')).toMatchObject({
			type: 'workflow',
			resourceId: 'w1',
			name: 'Workflow w1',
		});
	});

	it('shows an Agent card at the latest finished change of a turn, during the turn and after it', () => {
		const running = { ...patchConfig('c2', 'a1'), result: undefined, isLoading: true };
		const live = findAssistantArtifactCards(
			[turn('t1', [selectAgent('c1', 'a1'), running], true)],
			undefined,
		);
		expect([...live.keys()]).toEqual(['c1']);

		const cards = findAssistantArtifactCards(
			[turn('t1', [selectAgent('c1', 'a1'), patchConfig('c2', 'a1')])],
			undefined,
		);
		expect([...cards.keys()]).toEqual(['c2']);
		// The config change has no project, so the card keeps the project of the selection.
		expect(cards.get('c2')).toMatchObject({ type: 'agent', resourceId: 'a1', projectId: 'p1' });
	});

	it('shows no card for the subject of the embedded panel', () => {
		const cards = findAssistantArtifactCards(
			[turn('t1', [selectAgent('c1', 'subject-agent'), selectAgent('c2', 'a1')])],
			panelSubject,
		);

		expect([...cards.keys()]).toEqual(['c2']);
	});
});

const toolCall: ToolCall = {
	tool: WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW,
	toolCallId: 'c1',
	state: 'done',
	output: {},
};
const artifact: ArtifactInfo = { type: 'workflow', resourceId: 'w1', name: 'Built name' };

/** Draws a footer component of the call `c1` with the cards and the change lists of a thread. */
function renderFooter(
	component: Component,
	provided: {
		cards?: Map<string, ArtifactInfo>;
		changes?: Map<string, InstanceAiNodeVersionChange[]>;
		entry?: ResourceEntry;
	},
) {
	const { cards = new Map(), changes = new Map(), entry } = provided;
	const Host = defineComponent({
		setup() {
			provideArtifactThread({
				producedArtifacts: new Map(entry ? [[entry.id, entry]] : []),
			} as unknown as ArtifactThread);
			provide(
				ASSISTANT_ARTIFACT_CARDS,
				computed(() => cards),
			);
			provide(
				ASSISTANT_NODE_VERSION_CHANGES,
				computed(() => changes),
			);
			return () => h(component, { toolCall });
		},
	});
	return createComponentRenderer(Host, { pinia: createTestingPinia() })();
}

describe('AssistantArtifactCard', () => {
	function renderCard(entry: ResourceEntry | undefined) {
		return renderFooter(AssistantArtifactCard, { cards: new Map([['c1', artifact]]), entry });
	}

	it('shows the latest name and the archived badge from the thread registry', () => {
		const { getByTestId } = renderCard({
			type: 'workflow',
			id: 'w1',
			name: 'Renamed workflow',
			archived: true,
		});

		const card = getByTestId('instance-ai-artifact-card');
		expect(card).toHaveTextContent('Renamed workflow');
		expect(card).toHaveTextContent('Archived');
	});

	it('shows the built name and no badge when the registry has no entry', () => {
		const { getByTestId } = renderCard(undefined);

		const card = getByTestId('instance-ai-artifact-card');
		expect(card).toHaveTextContent('Built name');
		expect(card).not.toHaveTextContent('Archived');
	});
});

describe('provideAssistantArtifactCards', () => {
	/**
	 * Mounts a chat host with the turns of a thread. The host draws the footer
	 * component of the extension for `drawn`. `embedSubject` makes the host an
	 * embedded panel.
	 */
	function mountHost(
		artifactTurns: ArtifactTurn[],
		drawn?: ToolCall,
		embedSubject?: InstanceAiEmbedSubject,
	) {
		const thread = reactive({ artifactTurns, producedArtifacts: new Map() });
		let extension: AgentsChatInteractionExtension | undefined;
		const Host = defineComponent({
			setup() {
				provideArtifactThread(thread as unknown as ArtifactThread);
				extension = provideAssistantArtifactCards(thread as unknown as ArtifactThread);
				const footer = extension.toolFooterComponent;
				return () => (drawn && footer ? h(footer, { toolCall: drawn }) : null);
			},
		});
		const rendered = createComponentRenderer(Host, { pinia: createTestingPinia() })({
			global: {
				provide: embedSubject
					? { [INSTANCE_AI_EMBED_SUBJECT_KEY]: computed(() => embedSubject) }
					: {},
			},
		});
		return {
			...rendered,
			thread,
			matchToolFooter: (call: ToolCall) => extension?.matchToolFooter?.(call),
		};
	}

	it('gives a footer to a build with version changes in the full view, where no workflow card shows', async () => {
		const { matchToolFooter, findByTestId, queryByTestId } = mountHost(
			[turn('t1', [buildWithChanges('c1', [kafkaChange])])],
			toolCall,
		);

		expect(matchToolFooter(toolCall)).toBe(true);
		expect(await findByTestId('assistant-node-version-changes')).toHaveTextContent(
			'1 value mapped',
		);
		expect(queryByTestId('instance-ai-artifact-card')).not.toBeInTheDocument();
	});

	it('shows the workflow card and the change block for a save in the embedded panel', async () => {
		const { findByTestId, getByTestId } = mountHost(
			[turn('t1', [buildWithChanges('c1', [kafkaChange])])],
			toolCall,
			panelSubject,
		);

		expect(await findByTestId('assistant-node-version-changes')).toBeInTheDocument();
		expect(getByTestId('instance-ai-artifact-card')).toBeInTheDocument();
	});

	it('gives a footer to a call that has a card and no change list', async () => {
		const { matchToolFooter, findByTestId, queryByTestId } = mountHost(
			[turn('t1', [build('c1', 'w1')])],
			toolCall,
			panelSubject,
		);

		expect(matchToolFooter(toolCall)).toBe(true);
		expect(await findByTestId('instance-ai-artifact-card')).toBeInTheDocument();
		expect(queryByTestId('assistant-node-version-changes')).not.toBeInTheDocument();
	});

	it('gives a footer to a save when its change list arrives after the mount', async () => {
		const running = { ...build('c1', 'w1'), result: undefined, isLoading: true };
		const { thread, matchToolFooter, findByTestId } = mountHost(
			[turn('t1', [running], true)],
			toolCall,
		);

		expect(matchToolFooter(toolCall)).toBe(false);

		thread.artifactTurns = [turn('t1', [buildWithChanges('c1', [kafkaChange])])];

		expect(matchToolFooter(toolCall)).toBe(true);
		expect(await findByTestId('assistant-node-version-changes')).toBeInTheDocument();
	});

	it('gives a footer to a build whose resolved copy has no input', () => {
		const catalogCall = (overrides: Partial<ToolCall>): ToolCall => ({
			tool: TOOL_CATALOG_CALL_TOOL_NAME,
			toolCallId: 'c1',
			state: 'done',
			...overrides,
		});
		const resolved = catalogCall({
			input: undefined,
			output: { success: true, workflowId: 'w1', nodeVersionChanges: [kafkaChange] },
		});
		const messages: ChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'Upgrade the Kafka node' },
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				toolCalls: [
					catalogCall({
						input: {
							tool: WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW,
							arguments: { name: 'Kafka' },
						},
						output: undefined,
						state: 'suspended',
					}),
				],
			},
			{ id: 'a2', role: 'assistant', content: 'Done', toolCalls: [resolved] },
		];

		const { matchToolFooter } = mountHost(toAssistantArtifactTurns(readonly(messages), false));

		expect(matchToolFooter(resolved)).toBe(true);
	});

	it('gives no footer to another tool whose result has a nodeVersionChanges key', () => {
		const other = { ...buildWithChanges('c1', [kafkaChange]), toolName: 'external_tool' };

		expect(mountHost([turn('t1', [other])]).matchToolFooter(toolCall)).toBe(false);
	});

	it.each([
		['a malformed change list', buildWithChanges('c1', [{ nodeName: 'Kafka' }])],
		['an empty change list', buildWithChanges('c1', [])],
		['no change list', build('c1', 'w1')],
		['an empty call id', buildWithChanges('', [kafkaChange])],
	])('gives no footer to a build with %s and without a card', (_, call) => {
		const { matchToolFooter } = mountHost([turn('t1', [call])]);

		expect(matchToolFooter({ ...toolCall, toolCallId: call.toolCallId })).toBe(false);
	});
});

describe('AssistantToolFooter', () => {
	const renderChanges = (changes: InstanceAiNodeVersionChange[], withCard = false) =>
		renderFooter(AssistantToolFooter, {
			changes: new Map([['c1', changes]]),
			cards: withCard ? new Map([['c1', artifact]]) : undefined,
		});

	const behavior = 'This version can also change how the node behaves.';

	it('shows the change block without a workflow card', () => {
		const { getByTestId, queryByTestId } = renderChanges([kafkaChange]);

		const block = getByTestId('assistant-node-version-changes');
		expect(block).toHaveTextContent('Kafka');
		expect(block).toHaveTextContent('Updated to version 2.');
		expect(block).toHaveTextContent(behavior);
		const bucket = getByTestId('assistant-node-version-mapped');
		expect(bucket).toHaveTextContent('1 value mapped');
		expect(bucket).toHaveTextContent('options.compression');
		expect(bucket).toHaveTextContent('On');
		expect(bucket).toHaveTextContent('gzip');
		expect(bucket).not.toHaveAttribute('open');
		expect(queryByTestId('instance-ai-artifact-card')).not.toBeInTheDocument();
	});

	it('shows the card and the change block together', () => {
		const { getByTestId } = renderChanges([kafkaChange], true);

		expect(getByTestId('instance-ai-artifact-card')).toHaveTextContent('Built name');
		expect(getByTestId('assistant-node-version-changes')).toHaveTextContent('1 value mapped');
	});

	it('shows only the card for a build without a change list', () => {
		const { getByTestId, queryByTestId } = renderFooter(AssistantToolFooter, {
			cards: new Map([['c1', artifact]]),
		});

		expect(getByTestId('instance-ai-artifact-card')).toHaveTextContent('Built name');
		expect(queryByTestId('assistant-node-version-changes')).not.toBeInTheDocument();
	});

	it('groups the outcomes by node and by kind', () => {
		const { getAllByTestId } = renderChanges([
			{
				nodeName: 'Kafka',
				fromVersion: 1,
				toVersion: 2,
				outcomes: [
					{ kind: 'mapped', parameter: 'a', label: 'Mapped A', oldValue: 'm1', newValue: 'm2' },
					{ kind: 'setAside', parameter: 'b', label: 'Aside B', oldValue: 's1' },
					{
						kind: 'changedDefault',
						parameter: 'c',
						label: 'Default C',
						oldValue: 'd1',
						newValue: 'd2',
					},
					{ kind: 'setAside', parameter: 'd', label: 'Aside D', oldValue: 's2' },
				],
			},
			{
				nodeName: 'HTTP Request',
				fromVersion: 1,
				toVersion: 3,
				outcomes: [{ kind: 'setAside', parameter: 'e', label: 'Aside E', oldValue: 's3' }],
			},
		]);

		const [kafka, http] = getAllByTestId('assistant-node-version-change');
		expect(kafka).toHaveTextContent('Kafka');
		expect(kafka).toHaveTextContent('Updated to version 2.');
		expect(kafka).toHaveTextContent(behavior);
		expect([...kafka.querySelectorAll('details')].map((bucket) => bucket.dataset.testId)).toEqual([
			'assistant-node-version-set-aside',
			'assistant-node-version-defaults',
			'assistant-node-version-mapped',
		]);
		const setAside = within(kafka).getByTestId('assistant-node-version-set-aside');
		expect(setAside).toHaveTextContent("2 values didn't carry over");
		expect(
			within(setAside)
				.getAllByRole('listitem')
				.map((row) => row.textContent),
		).toEqual(['Aside Bs1', 'Aside Ds2']);
		expect(within(setAside).queryByRole('img')).not.toBeInTheDocument();
		expect(within(kafka).getByTestId('assistant-node-version-defaults')).toHaveTextContent(
			'1 default changed',
		);
		expect(within(kafka).getByTestId('assistant-node-version-mapped')).toHaveTextContent(
			'1 value mapped',
		);

		expect(http).toHaveTextContent('HTTP Request');
		expect(http).toHaveTextContent('Updated to version 3.');
		expect(http).toHaveTextContent(behavior);
		expect(within(http).getByTestId('assistant-node-version-set-aside')).toHaveTextContent(
			"1 value didn't carry over",
		);
		expect(within(http).queryByTestId('assistant-node-version-mapped')).not.toBeInTheDocument();
	});

	it('shows a node with no outcomes without a bucket', () => {
		const { getByTestId } = renderChanges([{ ...kafkaChange, outcomes: [] }]);

		const entry = getByTestId('assistant-node-version-change');
		expect(entry).toHaveTextContent('Kafka');
		expect(entry).toHaveTextContent('Updated to version 2.');
		expect(entry).toHaveTextContent(behavior);
		expect(entry.querySelector('details')).not.toBeInTheDocument();
	});

	it('shows a boolean as On or Off', () => {
		const { getByTestId } = renderChanges([
			{
				...kafkaChange,
				outcomes: [{ kind: 'mapped', parameter: 'a', label: 'A', oldValue: true, newValue: false }],
			},
		]);

		const row = within(getByTestId('assistant-node-version-mapped')).getByRole('listitem');
		expect(row).toHaveTextContent('AOn→Off');
		expect(within(row).getByRole('img', { name: 'changed to' })).toBeInTheDocument();
	});

	it('shows a value with markup as text', () => {
		const { getByTestId, container } = renderChanges([
			{
				...kafkaChange,
				outcomes: [{ kind: 'setAside', parameter: 'a', label: 'A', oldValue: '<img src=x>' }],
			},
		]);

		expect(getByTestId('assistant-node-version-set-aside')).toHaveTextContent('<img src=x>');
		expect(container.querySelector('img')).not.toBeInTheDocument();
	});

	it.each([
		[1, '1 more change not shown'],
		[3, '3 more changes not shown'],
	])('shows the count of %i omitted outcomes under their node', (outcomesOmitted, text) => {
		const { getAllByTestId } = renderChanges([
			kafkaChange,
			{ ...kafkaChange, nodeName: 'Kafka 2', outcomes: [], outcomesOmitted },
		]);

		const [first, second] = getAllByTestId('assistant-node-version-change');
		expect(second).toHaveTextContent(text);
		expect(first).not.toHaveTextContent('not shown');
	});
});

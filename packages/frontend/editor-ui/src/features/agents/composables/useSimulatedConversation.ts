import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { isRecord } from '@n8n/utils/is-record';
import { sleep } from '@n8n/utils/sleep';
import { ref, type Ref } from 'vue';

import type { SimulateUserTurnChunk } from '@n8n/api-types';

import type { ToolCall } from '@/features/ai/shared/agentsChat/types';

import { simulateUserTurn } from './useAgentApi';

/** Cap on the messages that the simulated user sends in one run. */
export const MAX_SIMULATED_MESSAGES = 10;
const POLL_INTERVAL_MS = 250;

/** `thinking`: the simulated user prepares a message. `waiting`: the agent answers. */
export type SimulationPhase = 'thinking' | 'waiting';

export type SimulationStatus =
	| 'idle'
	| 'running'
	| 'paused'
	| 'goalReached'
	| 'limitReached'
	| 'needsAnswer'
	| 'error';

interface ChatPanelHandle {
	messages: readonly unknown[];
	isBusy: boolean;
	isAwaitingUserAnswer: boolean;
	sendHostMessage: (text: string) => Promise<'sent' | 'busy' | 'rejected'>;
}

function userMessages(messages: readonly unknown[]): Array<Record<string, unknown>> {
	return messages.filter(
		(message): message is Record<string, unknown> => isRecord(message) && message.role === 'user',
	);
}

function toTranscript(messages: readonly unknown[]) {
	const transcript: Array<{ role: 'user' | 'agent'; text: string }> = [];
	for (const message of messages) {
		if (!isRecord(message) || typeof message.content !== 'string' || !message.content.trim()) {
			continue;
		}
		transcript.push({
			role: message.role === 'user' ? 'user' : 'agent',
			text: message.content,
		});
	}
	return transcript;
}

/**
 * Drives the agent preview with an LLM user. The user gets a goal from the agent
 * description. It sends messages until the goal is met or the message cap is hit.
 */
export function useSimulatedConversation(params: {
	projectId: Ref<string>;
	agentId: Ref<string>;
	chatPanel: Ref<ChatPanelHandle | null | undefined>;
}) {
	const i18n = useI18n();
	const rootStore = useRootStore();

	const status = ref<SimulationStatus>('idle');
	const goal = ref<string>();
	const sentCount = ref(0);
	const errorMessage = ref<string>();
	const phase = ref<SimulationPhase>('thinking');
	const toolCalls = ref<ToolCall[]>([]);
	/**
	 * Position of the user message that the tool calls belong to, among the user messages.
	 * Unset until that message is sent. The position holds when the chat swaps message ids.
	 */
	const toolCallsMessageIndex = ref<number>();
	let pauseRequested = false;

	/** Shows the tool calls of the simulated user live, as the chat shows those of an agent. */
	function onToolEvent(chunk: SimulateUserTurnChunk) {
		if (chunk.type === 'tool-start') {
			toolCalls.value.push({
				tool: chunk.toolName,
				toolCallId: chunk.toolCallId,
				input: chunk.input,
				state: 'running',
				startTime: Date.now(),
			});
		} else if (chunk.type === 'tool-end') {
			const call = toolCalls.value.find((entry) => entry.toolCallId === chunk.toolCallId);
			if (!call) return;
			call.output = chunk.output;
			call.state = chunk.isError ? 'error' : 'done';
			call.endTime = Date.now();
		}
	}

	const shouldStop = () => pauseRequested || !params.chatPanel.value;

	async function waitUntilIdle() {
		// The stream flag flips after the send resolves, so give it one tick first.
		await sleep(POLL_INTERVAL_MS);
		while (!shouldStop() && params.chatPanel.value?.isBusy) {
			// The simulated user cannot answer approval or question cards.
			if (params.chatPanel.value.isAwaitingUserAnswer) return;
			await sleep(POLL_INTERVAL_MS);
		}
	}

	/**
	 * Starts a run. With `firstMessage`, the simulated user opens with that message and the run
	 * keeps `initialGoal` as its goal from the second turn on.
	 */
	async function start(initialGoal?: string, firstMessage?: string) {
		if (status.value === 'running') return;
		status.value = 'running';
		pauseRequested = false;
		goal.value = initialGoal?.trim() || undefined;
		sentCount.value = 0;
		errorMessage.value = undefined;
		toolCalls.value = [];
		toolCallsMessageIndex.value = undefined;
		let openingMessage = firstMessage?.trim() || undefined;
		try {
			while (!shouldStop()) {
				if (sentCount.value >= MAX_SIMULATED_MESSAGES) {
					status.value = 'limitReached';
					return;
				}
				phase.value = 'thinking';
				const turn = openingMessage
					? { goal: goal.value ?? '', message: openingMessage, done: false }
					: await simulateUserTurn(
							rootStore.restApiContext,
							params.projectId.value,
							params.agentId.value,
							{
								goal: goal.value,
								transcript: toTranscript(params.chatPanel.value?.messages ?? []),
							},
							onToolEvent,
						);
				openingMessage = undefined;
				goal.value = turn.goal || goal.value;
				if (shouldStop()) break;
				if (turn.done) {
					status.value = 'goalReached';
					return;
				}
				const userMessageCount = userMessages(params.chatPanel.value?.messages ?? []).length;
				const result = await params.chatPanel.value?.sendHostMessage(turn.message);
				if (result !== 'sent') {
					errorMessage.value = i18n.baseText('agents.simulation.error.send');
					status.value = 'error';
					return;
				}
				sentCount.value++;
				if (toolCalls.value.length && toolCallsMessageIndex.value === undefined) {
					toolCallsMessageIndex.value = userMessageCount;
				}
				phase.value = 'waiting';
				await waitUntilIdle();
				if (params.chatPanel.value?.isAwaitingUserAnswer) {
					status.value = 'needsAnswer';
					return;
				}
			}
			status.value = 'paused';
		} catch (error) {
			errorMessage.value = error instanceof Error ? error.message : String(error);
			status.value = 'error';
		}
	}

	/** True for the user message that the tool calls of the simulated user belong to. */
	function ownsToolCalls(messageId: string): boolean {
		if (toolCallsMessageIndex.value === undefined) return false;
		const target = userMessages(params.chatPanel.value?.messages ?? [])[
			toolCallsMessageIndex.value
		];
		return target?.id === messageId;
	}

	function pause() {
		pauseRequested = true;
	}

	function dismiss() {
		if (status.value !== 'running') status.value = 'idle';
	}

	return {
		status,
		goal,
		sentCount,
		errorMessage,
		phase,
		toolCalls,
		toolCallsMessageIndex,
		ownsToolCalls,
		start,
		pause,
		dismiss,
	};
}

import type { AgentDbMessage } from '../sdk/message';

export interface SerializedMessageList {
	messages: AgentDbMessage[];
	historyIds: string[];
	inputIds: string[];
	responseIds: string[];
	/** Settled tool calls that the next model request still needs. */
	unseenToolHostIds?: string[];
	/** Model context for settling a resumed tool call. Keep it across checkpoints only. */
	toolContinuation?: { toolCallId: string; instruction?: string; ready?: true };
	/** Skills loaded in thread messages that the list does not hold. */
	earlierLoadedSkillIds?: string[];
	/** Bounded references to calls in thread messages excluded at turn start. */
	earlierCompactedToolCalls?: string[];
}

import type { AgentDbMessage, StreamChunk } from '@n8n/agents';
import type { AgentSseEvent, ToolCallSimulation } from '@n8n/api-types';

export type SteeredMessageEvent = Extract<AgentSseEvent, { type: 'message-steered' }>;

export type SimulatedToolResultChunk = Extract<StreamChunk, { type: 'tool-result' }> & {
	simulation?: ToolCallSimulation;
};

/** An event that the turn already recorded. Only a test chat sends one here. */
export type HostEventChunk = Extract<AgentSseEvent, { type: 'host-event' }>;

export type AgentExecutionStreamChunk =
	| Exclude<StreamChunk, { type: 'tool-result' }>
	| SimulatedToolResultChunk
	| SteeredMessageEvent
	| HostEventChunk;

export interface SteeringConsumption {
	messages: AgentDbMessage[];
	events: SteeredMessageEvent[];
	stopped: boolean;
}

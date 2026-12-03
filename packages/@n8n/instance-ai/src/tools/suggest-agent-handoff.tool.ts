import { Tool } from '@n8n/agents';
import { z } from 'zod';

import type { InstanceAiAgentContextReader } from '../types';
import { DOMAIN_TOOL_IDS } from './tool-ids';

const MAX_MESSAGE_LENGTH = 4_000;

export interface SuggestAgentHandoffToolOptions {
	reader: InstanceAiAgentContextReader;
}

function findAgentName(result: Record<string, unknown>, agentId: string): string | undefined {
	if (!Array.isArray(result.agents)) return undefined;
	for (const entry of result.agents) {
		if (
			typeof entry === 'object' &&
			entry !== null &&
			'agentId' in entry &&
			entry.agentId === agentId &&
			'name' in entry &&
			typeof entry.name === 'string'
		) {
			return entry.name;
		}
	}
	return undefined;
}

/**
 * Offers to send the user's message to one of their n8n Agents. The tool does
 * nothing else: the editor shows a card, and the user decides. The Agent is
 * checked against the Agents the user can read in this project, so a made-up
 * id never reaches the card.
 */
export function createSuggestAgentHandoffTool({ reader }: SuggestAgentHandoffToolOptions) {
	return new Tool(DOMAIN_TOOL_IDS.SUGGEST_AGENT_HANDOFF)
		.description(
			'Offer to send the user’s message to one of their n8n Agents, in place of doing the work yourself. ' +
				'Call it when the message is clearly meant for one Agent: the user names it, or the message matches ' +
				'what the Agent is for (see its description). Find the Agent with agent-context (type "agents") first. ' +
				'The interface shows the user a card with a button that sends the message to the Agent, and a button to ' +
				'handle it here instead. After you call it, reply with one short sentence and stop: do not do the task. ' +
				'Do not call it when the user asks you to build, change, publish or archive an Agent, or when no ' +
				'single Agent clearly fits.',
		)
		.input(
			z.object({
				agentId: z.string().min(1).describe('ID of the Agent, from agent-context'),
				message: z
					.string()
					.trim()
					.min(1)
					.max(MAX_MESSAGE_LENGTH)
					.describe('The user’s message to send to the Agent, in the user’s own words'),
			}),
		)
		.output(
			z.object({
				suggested: z.boolean(),
				agentId: z.string().optional(),
				agentName: z.string().optional(),
				message: z.string().optional(),
				error: z.string().optional(),
			}),
		)
		.handler(async ({ agentId, message }) => {
			const agentName = findAgentName(await reader.lookup({ type: 'agents' }), agentId);
			if (!agentName) {
				return {
					suggested: false,
					error: 'No Agent with this ID in this project. Look it up with agent-context first.',
				};
			}
			return { suggested: true, agentId, agentName, message };
		})
		.build();
}

// ---------------------------------------------------------------------------
// Simulated user for multi-turn Agent runs. The workflow-build
// proxy in this folder answers the builder's cards and plans; this one talks
// to a running Agent, steered only by the session's goal. It never sees the
// scenario's expectations, so it cannot leak them to the Agent.
// ---------------------------------------------------------------------------

import type { ModelConfig } from '@n8n/agents';
import { z } from 'zod/v3';

import { AGENT_USER_SYSTEM_PROMPT, buildAgentUserPrompt } from './agent-user-prompts';
import { createEvalAgent } from '../utils/eval-agents';

const agentUserDecisionSchema = z.discriminatedUnion('action', [
	z.object({
		action: z.literal('send_message'),
		message: z.string().describe("The user's next chat message, in the user's own words."),
	}),
	z.object({ action: z.literal('declare_done') }),
]);

export type AgentUserDecision = z.infer<typeof agentUserDecisionSchema>;

export interface AgentUserTurn {
	role: 'user' | 'assistant';
	text: string;
}

export interface AgentUserContext {
	/** What the user wants from this session. */
	goal: string;
	/** The scenario's world, so the user's details stay consistent with it. */
	dataSetup: string;
	/** This session's conversation so far. Empty: the user opens the session. */
	transcript: AgentUserTurn[];
	/** Earlier sessions with the same Agent, in order. The user remembers them. */
	earlierSessions: AgentUserTurn[][];
	/** The messages that the real user sent in the original conversation. A guide to what the user wants, not a script. */
	guidance?: string[];
}

/** What the simulated user does next. `error`: no usable decision (the model
 *  call failed or returned nothing valid), which is not the same as done. */
export type AgentUserReply =
	| { kind: 'message'; message: string }
	| { kind: 'done' }
	| { kind: 'error'; error: string };

export interface AgentUserProxy {
	nextMessage(context: AgentUserContext): Promise<AgentUserReply>;
}

/** What the simulated user needs from a logger. The eval logger satisfies it. */
export interface SimulatedUserLogger {
	warn(message: string): void;
}

export interface AgentUserProxyConfig {
	modelId?: string;
	/** A model that the host resolved (with its credential). Used as is. It wins over `modelId`. */
	resolvedModel?: ModelConfig;
	logger?: SimulatedUserLogger;
}

export function createAgentUserProxy(config: AgentUserProxyConfig = {}): AgentUserProxy {
	return {
		async nextMessage(context) {
			const decision = await decide(buildAgentUserPrompt(context), config);
			if ('error' in decision) return { kind: 'error', error: decision.error };
			if (decision.action === 'declare_done') return { kind: 'done' };
			const message = decision.message.trim();
			return message.length > 0
				? { kind: 'message', message }
				: { kind: 'error', error: 'the simulated user sent an empty message' };
		},
	};
}

async function decide(
	prompt: string,
	config: AgentUserProxyConfig,
): Promise<AgentUserDecision | { error: string }> {
	try {
		const agent = createEvalAgent('eval-agent-user-proxy', {
			...(config.resolvedModel
				? { resolvedModel: config.resolvedModel }
				: config.modelId
					? { model: config.modelId }
					: {}),
			instructions: AGENT_USER_SYSTEM_PROMPT,
			cache: true,
		}).structuredOutput(agentUserDecisionSchema);
		const result = await agent.generate(prompt);
		if (result.error !== undefined) {
			const message = describeError(result.error);
			config.logger?.warn(`[agent-user] model call failed: ${message}`);
			return { error: `the simulated user's model call failed: ${message}` };
		}
		const parsed = agentUserDecisionSchema.safeParse(result.structuredOutput);
		return parsed.success ? parsed.data : { error: 'the simulated user gave no usable decision' };
	} catch (error) {
		const message = describeError(error);
		config.logger?.warn(`[agent-user] decision failed: ${message}`);
		return { error: `the simulated user's model call failed: ${message}` };
	}
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

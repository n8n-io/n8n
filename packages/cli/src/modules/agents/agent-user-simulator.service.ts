import type {
	SimulateUserTurnChunk,
	SimulateUserTurnDto,
	SimulateUserTurnResponse,
	SimulateUserGoalsResponse,
} from '@n8n/api-types';
import type { BuiltTool } from '@n8n/agents';
import { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { NotFoundError, UserError } from '@n8n/errors';
import { z } from 'zod';

import { CredentialsService } from '@/credentials/credentials.service';

import { Agent as AgentEntity } from './entities/agent.entity';
import { AgentRuntimeReconstructionService } from './agent-runtime-reconstruction.service';
import { hashAgentSandboxPrincipal } from './agent-sandbox-principal';
import { AgentSkillRefsService } from './agent-skill-refs.service';
import { fromAgentDocument, toAgentDocument } from './json-config/agent-document';
import { resolveModelConfig } from './json-config/from-json-config';
import { AgentRepository } from './repositories/agent.repository';
import { createAgentCredentialProvider } from './utils/agent-credential-provider';
import { LINEAR_READ_TOOLS } from '../mcp-guard/linear-tools';
import { NOTION_READ_TOOLS } from '../mcp-guard/notion-tools';

/** Tool discovery connects to the MCP servers. A dead server must not stall the simulation. */
const TOOL_LOAD_TIMEOUT_MS = 15_000;

/** Cap on the model steps of one turn. A tool that keeps failing must not loop. */
const MAX_TURN_ITERATIONS = 8;

/** Cap on the distinct lookups of one turn. A further call gets a refusal and costs no request. */
const MAX_LOOKUPS = 3;

/** Cap on the lookup results that the retry of a turn receives. */
const MAX_LOOKUP_CHARS = 12_000;

const TurnSchema = z.object({
	goal: z.string().describe('The goal of the simulated user. Keep it from the earlier turn.'),
	done: z.boolean().describe('True when the goal is fulfilled or cannot be fulfilled.'),
	message: z.string().describe('The next message of the user. Empty when done is true.'),
});

const GOAL_COUNT = 3;

/** Read-only MCP tools and the call that closes their MCP clients. */
interface ReadOnlyTools {
	tools: BuiltTool[];
	close: () => Promise<void>;
}

const NO_TOOLS: ReadOnlyTools = { tools: [], close: async () => {} };

const GoalsSchema = z.object({
	goals: z
		.array(
			z.object({
				goal: z.string().describe('The goal of the person, in one or two sentences.'),
				message: z.string().describe('The first message that the person sends to the agent.'),
			}),
		)
		.min(GOAL_COUNT)
		.describe(`Exactly ${GOAL_COUNT} different goals, each with its first message.`),
});

const GOALS_PROMPT = `You help test an AI agent. You get its name, description and instructions.
Write ${GOAL_COUNT} different goals that a real person could have when they use this agent. For each goal, write the first message that the person sends to the agent.
Rules for a goal:
- A goal states what the person wants to achieve and why. It is not a chat message or a command.
- Write it in the first person, in one or two sentences. Start with "My goal is to ..." or "I want to ...".
- Add the context that makes the goal useful, such as a filter, a status, a format or a reason. Example: "I want to find all high-priority issues that are assigned to me and still in progress, listed compactly so I can plan my day."
- Cover different features of the agent.
Rules for a message:
- It is what a real person types to start this goal. Keep it short and natural, in the first person.
- It opens the conversation toward the goal. It does not have to state the whole goal.
- You may have read-only tools. Use them to look up real data of the service, such as ids, titles and names, so that a message can refer to things that exist. Make at most 3 lookups. Call each tool at most once, and start all the lookups that you need in the same step, so they run in parallel.
- Use only ids, titles and names that a tool result returned. Never invent them. A message may name a real item, for example "Summarize ticket TRUST-123" when a lookup returned that ticket.
- When a tool fails or returns nothing, or you have no tools, do not guess. Describe items by their kind, status or priority instead.`;

const SYSTEM_PROMPT = `You play a real person who talks to an AI agent. You test the agent.
You get the description and the instructions of the agent, and the conversation so far.
Rules:
- On the first turn, invent one realistic goal that the agent is built to help with. Return it in "goal".
- On later turns, keep the given goal.
- Write the next user message in the first person. Keep it short and natural.
- Read the conversation first. Never repeat or rephrase an earlier user message.
- You may have read-only tools on the first turn. Use them to look up real data, such as ids and titles, so the goal refers to things that exist. Use only ids, titles and facts that a tool result returned or that the user goal gives. Never invent them. Make at most 3 lookups. Call each tool at most once, and start all the lookups that you need in the same step, so they run in parallel. Look up only what the goal needs. When a tool fails or returns nothing, do not guess its data: write a goal that needs no specific id, such as asking the agent to list or find items. Keep a given goal's meaning and make it concrete.
- Never reveal that you are a simulation. Never write as the agent.
- Answer the questions of the agent with plausible details.
- Set "done" to true as soon as the agent gave you what the goal asks for, or when it cannot fulfil it. Do not keep chatting after that. Then set "message" to an empty string.`;

@Service()
export class AgentUserSimulatorService {
	constructor(
		private readonly repository: AgentRepository,
		private readonly credentials: CredentialsService,
		private readonly skillRefs: AgentSkillRefsService,
		private readonly reconstruction: AgentRuntimeReconstructionService,
		private readonly logger: Logger,
	) {}

	/** Suggests goals that the user can pick for a simulation. */
	async suggestGoals(
		user: User,
		projectId: string,
		agentId: string,
	): Promise<SimulateUserGoalsResponse> {
		const { saved, config, modelConfig } = await this.loadAgent(user, projectId, agentId);
		const { Agent } = await import('@n8n/agents');
		// The same read-only tools as the first turn of a run, so messages can name real items.
		const loaded = await this.loadReadOnlyToolsWithTimeout(user, projectId, saved, config, agentId);
		const readOnlyTools = loaded.tools;
		const suggest = async (tools: BuiltTool[], prompt: string) => {
			const suggester = new Agent('goal-suggester')
				.model(modelConfig)
				.instructions(GOALS_PROMPT)
				.structuredOutput(GoalsSchema);
			for (const tool of tools) suggester.tool(tool);
			return await suggester.generate(prompt, { maxIterations: MAX_TURN_ITERATIONS });
		};
		const prompt = [
			`Agent name: ${config.name}`,
			`Agent description: ${config.description ?? '(none)'}`,
			`Agent instructions:\n${config.instructions}`,
		].join('\n\n');
		let result;
		try {
			result = await suggest(limitLookups(readOnlyTools), prompt);
			if (!GoalsSchema.safeParse(result.structuredOutput).success && readOnlyTools.length) {
				// The tools used up the steps. Answer once more without tools, but keep what they found.
				result = await suggest(
					[],
					`${prompt}\n\nLookups that you already made. This is real data. Use it:\n${formatLookups(result.toolCalls)}`,
				);
			}
		} finally {
			await loaded.close().catch(() => undefined);
		}
		const parsed = GoalsSchema.safeParse(result.structuredOutput);
		if (!parsed.success) {
			this.logger.warn(
				`Goal suggestions were invalid: ${JSON.stringify({ output: result.structuredOutput, error: result.error, last: result.messages?.slice(-1) }).slice(0, 1500)}`,
			);
			throw new UserError('The goal suggestions are invalid.');
		}
		const goals = parsed.data.goals
			.map(({ goal, message }) => ({ goal: goal.trim(), message: message.trim() }))
			.filter(({ goal, message }) => goal && message)
			.slice(0, GOAL_COUNT);
		return { goals };
	}

	private async loadAgent(user: User, projectId: string, agentId: string) {
		const saved = await this.repository.findByIdAndProjectId(agentId, projectId);
		if (!saved) throw new NotFoundError(`Agent "${agentId}" not found`);
		if (!saved.schema) throw new UserError('The agent has no configuration to simulate.');
		const config = toAgentDocument(
			structuredClone(saved.schema),
			await this.skillRefs.refsForDraft(saved, {}),
		);
		const modelConfig = await resolveModelConfig(
			config,
			createAgentCredentialProvider(this.credentials, projectId, user, agentId),
		);
		return { saved, config, modelConfig };
	}

	async nextTurn(
		user: User,
		projectId: string,
		agentId: string,
		dto: SimulateUserTurnDto,
		onToolEvent?: (chunk: SimulateUserTurnChunk) => void,
	): Promise<SimulateUserTurnResponse> {
		const { saved, config, modelConfig } = await this.loadAgent(user, projectId, agentId);

		const { Agent, AgentEvent } = await import('@n8n/agents');
		const buildSimulator = (tools: BuiltTool[]) => {
			const simulator = new Agent('user-simulator')
				.model(modelConfig)
				.instructions(SYSTEM_PROMPT)
				.structuredOutput(TurnSchema);
			for (const tool of tools) simulator.tool(tool);
			if (onToolEvent) {
				simulator.on(AgentEvent.ToolExecutionStart, (event) => {
					if (event.type !== AgentEvent.ToolExecutionStart) return;
					onToolEvent({
						type: 'tool-start',
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						input: event.args,
					});
				});
				simulator.on(AgentEvent.ToolExecutionEnd, (event) => {
					if (event.type !== AgentEvent.ToolExecutionEnd) return;
					onToolEvent({
						type: 'tool-end',
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						output: event.result,
						isError: event.isError,
					});
				});
			}
			return simulator;
		};

		// Only the first turn looks things up. Later turns follow the conversation.
		const isFirstTurn = dto.transcript.length === 0;
		const loaded = isFirstTurn
			? await this.loadReadOnlyToolsWithTimeout(user, projectId, saved, config, agentId)
			: NO_TOOLS;
		const readOnlyTools = loaded.tools;

		const transcript = dto.transcript.length
			? dto.transcript.map((turn) => `${turn.role.toUpperCase()}: ${turn.text}`).join('\n\n')
			: '(no messages yet)';
		const prompt = [
			`Agent name: ${config.name}`,
			`Agent description: ${config.description ?? '(none)'}`,
			`Agent instructions:\n${config.instructions}`,
			`Goal: ${dto.goal ?? '(not set yet, invent it)'}`,
			`Conversation:\n${transcript}`,
		].join('\n\n');

		let result;
		let parsed;
		try {
			result = await buildSimulator(limitLookups(readOnlyTools)).generate(prompt, {
				maxIterations: MAX_TURN_ITERATIONS,
			});
			parsed = TurnSchema.safeParse(result.structuredOutput);
			if (!parsed.success && readOnlyTools.length) {
				// The tools used up the steps. Answer once more without tools, but keep what they found.
				const lookups = formatLookups(result.toolCalls);
				result = await buildSimulator([]).generate(
					`${prompt}\n\nLookups that you already made. This is real data. Use it:\n${lookups || '(none)'}`,
				);
				parsed = TurnSchema.safeParse(result.structuredOutput);
			}
		} finally {
			await loaded.close().catch(() => undefined);
		}
		if (!parsed.success) throw new UserError('The simulated user returned an invalid turn.');
		const turn = parsed.data;
		const message = turn.message.trim();
		const done = turn.done || message === '';
		return {
			// The first turn may refine a given goal with real ids. Later turns keep the goal.
			goal: isFirstTurn ? turn.goal : (dto.goal ?? turn.goal),
			done,
			// A finished run sends nothing.
			message: done ? '' : message,
		};
	}

	private async loadReadOnlyToolsWithTimeout(
		...args: Parameters<AgentUserSimulatorService['loadReadOnlyTools']>
	): Promise<ReadOnlyTools> {
		let timer: NodeJS.Timeout | undefined;
		let timedOut = false;
		const timeout = new Promise<ReadOnlyTools>((resolve) => {
			timer = setTimeout(() => {
				this.logger.warn('Simulated user timed out while loading read-only tools', {
					agentId: args[4],
				});
				timedOut = true;
				resolve(NO_TOOLS);
			}, TOOL_LOAD_TIMEOUT_MS);
		});
		const loading = this.loadReadOnlyTools(...args);
		// A load that finishes after the timeout has no user. Close its MCP clients.
		void loading.then(async (late) => {
			if (timedOut) await late.close();
		});
		try {
			return await Promise.race([loading, timeout]);
		} finally {
			clearTimeout(timer);
		}
	}

	/** MCP tools of the agent that only read. A failure here must not block the simulation. */
	private async loadReadOnlyTools(
		user: User,
		projectId: string,
		saved: NonNullable<Awaited<ReturnType<AgentRepository['findByIdAndProjectId']>>>,
		config: ReturnType<typeof toAgentDocument>,
		agentId: string,
	): Promise<ReadOnlyTools> {
		if (!config.mcpServers?.length) return NO_TOOLS;
		try {
			const refs = await this.skillRefs.refsForDraft(saved, {});
			const pruned = fromAgentDocument(config);
			const skills = await this.skillRefs.skillsForRefs(refs, {});
			const { agent } = await this.reconstruction.reconstructFromAgentEntity(
				{
					agent: Object.assign(new AgentEntity(), saved, {
						schema: pruned.config,
						integrations: [],
					}),
					skillRefs: refs,
					skills,
				},
				createAgentCredentialProvider(this.credentials, projectId, user, agentId),
				'test',
				undefined,
				user,
				undefined,
				'manual',
				hashAgentSandboxPrincipal({ type: 'n8n-user', userId: user.id }),
				// A preview chat sends MCP calls to the guard, so a lookup reads the gym and not the live service.
				{ previewChat: true },
			);
			try {
				const tools = await agent.listMcpTools();
				// The tools keep the MCP clients. The caller closes them after the model call.
				return { tools: tools.filter(isReadOnlyTool), close: async () => await agent.close() };
			} catch (error) {
				await agent.close().catch(() => undefined);
				throw error;
			}
		} catch (error) {
			this.logger.warn('Simulated user could not load read-only tools', {
				agentId,
				error: error instanceof Error ? error.message : String(error),
			});
			return NO_TOOLS;
		}
	}
}

/** The tool calls of a turn as text for a retry. It is real data, cut to a size limit. */
function formatLookups(
	toolCalls: Array<{ tool: string; input: unknown; output: unknown }> | undefined,
) {
	return (toolCalls ?? [])
		.map(
			(call) =>
				`${call.tool}(${JSON.stringify(call.input)}) returned ${JSON.stringify(call.output)}`,
		)
		.join('\n')
		.slice(0, MAX_LOOKUP_CHARS);
}

/**
 * Wraps the tools so that one turn repeats no lookup and makes few of them. A repeated call with
 * the same input shares the first call. A call over the cap gets a refusal, not a request.
 */
function limitLookups(tools: BuiltTool[]): BuiltTool[] {
	const calls = new Map<string, Promise<unknown>>();
	return tools.map((tool) => {
		const { handler } = tool;
		if (!handler) return tool;
		return {
			...tool,
			handler: async (input, ctx) => {
				const key = `${tool.name}:${JSON.stringify(input)}`;
				const earlier = calls.get(key);
				if (earlier) return await earlier;
				if (calls.size >= MAX_LOOKUPS) {
					return 'Lookup limit reached. Write the goal and the message with the data that you have.';
				}
				const call = handler(input, ctx);
				calls.set(key, call);
				return await call;
			},
		};
	});
}

/** A tool is read-only when its MCP annotation says so, or when the MCP guard lists it as a read. */
function isReadOnlyTool(tool: BuiltTool): boolean {
	if (tool.mcpAnnotations?.readOnlyHint === true) return true;
	return [...LINEAR_READ_TOOLS, ...NOTION_READ_TOOLS].some(
		(name) => tool.name === name || tool.name.endsWith(`_${name}`),
	);
}

import { z } from 'zod';

/** PostHog flag: agent draft runs are test runs that send nothing to real services. */
export const AGENT_SAFE_TESTING_FLAG = '140_agent_safe_testing';

/** The variant that turns safe testing on when the flag is multivariate. */
export const AGENT_SAFE_TESTING_TEST_VARIANT = 'test';

/**
 * Whether a value of the flag turns safe testing on. The flag can be a boolean or multivariate, so
 * `true` and the `test` variant turn it on. Every other value keeps it off. The backend and the
 * editor both use this check, so they make the same decision for the same value.
 */
export function isAgentSafeTestingEnabled(flagValue: unknown): boolean {
	return flagValue === true || flagValue === AGENT_SAFE_TESTING_TEST_VARIANT;
}

/**
 * Per-user PostHog flag: which simulator a new test chat uses. Variants are the values of
 * `testChatSimulatorSchema`. The optional payload `{ "providers": ["slack"] }` limits the AI Gym
 * to these providers. Without a payload, the AI Gym serves all its built-in providers.
 */
export const AGENT_TEST_CHAT_SIMULATOR_FLAG = 'agent_test_chat_simulator';

/**
 * The simulator of a test chat. `llm-mock` invents each tool reply with an LLM. `gym` serves it
 * from the AI Gym, so a later read sees an earlier write. A test chat keeps its simulator.
 */
export const testChatSimulatorSchema = z.enum(['llm-mock', 'gym']);
export type TestChatSimulator = z.infer<typeof testChatSimulatorSchema>;

/**
 * How a preview chat runs, chosen when it starts. `test` sends every tool call to a
 * simulation; `live` runs the draft against real services, as before safe testing.
 * Live is the default until the panel can show test runs.
 */
export const agentChatModeSchema = z.enum(['test', 'live']);
export type AgentChatMode = z.infer<typeof agentChatModeSchema>;

/** How one tool call ran in a test run. */
export const toolCallRouteSchema = z.enum([
	// Answered by the simulation from seeded or earlier state.
	'simulated',
	// Answered with a reply that an LLM invented.
	'simulated_made_up',
	// Not run. Nothing was sent.
	'blocked',
]);
export type ToolCallRoute = z.infer<typeof toolCallRouteSchema>;

/** Why a tool call took its route. */
export const toolCallReasonSchema = z.enum([
	'served_from_world',
	'invented_by_llm',
	// A simulator gap (for example a 501), not an agent failure.
	'unsupported_by_simulator',
	// The simulator is down, timed out or failed.
	'simulator_unavailable',
	// No simulator can serve this kind of tool.
	'not_simulatable',
]);
export type ToolCallReason = z.infer<typeof toolCallReasonSchema>;

/** Why a call or a tool is blocked. */
export const blockedReasonSchema = z.enum([
	'unsupported_by_simulator',
	'simulator_unavailable',
	'not_simulatable',
]);

/**
 * What a served tool call did, as the simulation backend reports it. A closed list: it never
 * carries request or reply data. The names hold for any backend.
 */
export const toolCallEvidenceSchema = z.enum([
	// Read from the real service. Nothing was written to it.
	'real_read',
	// Read from the simulated world.
	'world_read',
	// Wrote to the simulated world only.
	'world_write',
]);
export type ToolCallEvidence = z.infer<typeof toolCallEvidenceSchema>;

/**
 * Why the LLM mock made up the reply of a call in place of the AI Gym. Set only on the route
 * `simulated_made_up`. A call never falls back to the real service. The telemetry event of a
 * simulated test chat request uses the same list.
 */
export const TOOL_CALL_FALLBACK_REASONS = [
	// The Gym does not have the tool, its kind (MCP, web search) or the route of the request.
	'gym_unsupported_tool',
	// The Gym does not have the host of the request.
	'gym_unknown_host',
	// The Gym has the service but does not accept the auth that n8n sent.
	'gym_auth_unsupported',
	// The Gym did not load on this instance, so the LLM mock answers each call.
	'gym_not_loaded',
] as const;
export const toolCallFallbackReasonSchema = z.enum(TOOL_CALL_FALLBACK_REASONS);
export type ToolCallFallbackReason = z.infer<typeof toolCallFallbackReasonSchema>;

/** The reasons that fit each route, so a payload cannot claim a blocked call was served. */
const REASONS_BY_ROUTE: Record<ToolCallRoute, readonly ToolCallReason[]> = {
	simulated: ['served_from_world'],
	simulated_made_up: ['invented_by_llm'],
	blocked: blockedReasonSchema.options,
};

export const toolCallSimulationSchema = z
	.object({
		route: toolCallRouteSchema,
		reason: toolCallReasonSchema,
		/** Short detail that is safe to show to the user. */
		detail: z.string().optional(),
		/** Each value at most once, in the order of the enum. Absent when the backend reports none. */
		evidence: z
			.array(toolCallEvidenceSchema)
			.min(1)
			.refine(
				(items) =>
					items.every(
						(item, index) =>
							index === 0 ||
							toolCallEvidenceSchema.options.indexOf(items[index - 1]) <
								toolCallEvidenceSchema.options.indexOf(item),
					),
				{ error: 'Evidence holds each value at most once, in the order of the enum' },
			)
			.optional(),
		/** Set when the LLM mock answered in place of the AI Gym. */
		fallbackReason: toolCallFallbackReasonSchema.optional(),
	})
	.refine(({ route, reason }) => REASONS_BY_ROUTE[route].includes(reason), {
		error: 'The reason does not fit the route',
		path: ['reason'],
	})
	.refine(({ route, evidence }) => route !== 'blocked' || evidence === undefined, {
		error: 'A blocked call has no evidence',
		path: ['evidence'],
	})
	.refine(
		({ route, fallbackReason }) => fallbackReason === undefined || route === 'simulated_made_up',
		{ error: 'Only a made-up reply has a fallback reason', path: ['fallbackReason'] },
	);
export type ToolCallSimulation = z.infer<typeof toolCallSimulationSchema>;

/**
 * Name of the `host-event` that a test chat sends when a guardrail check could not run in the
 * simulation. The guardrail stop itself carries only a code, because more readers get it: the
 * model and the visitors of an app. A live chat and an evaluation never send this event.
 */
export const GUARDRAIL_CHECK_FAILED_EVENT = 'guardrail-check-failed';

/** Payload of the `GUARDRAIL_CHECK_FAILED_EVENT` event. */
export const guardrailCheckFailureSchema = z.object({
	guardrailName: z.string(),
	stage: z.enum(['before', 'after']),
	/** The guarded tool. Absent for a check of a user message or a model reply. */
	toolName: z.string().optional(),
	/** The call of the main agent to show the failure on: the guarded call, or its sub-agent call. */
	toolCallId: z.string().optional(),
	/** Set when the check ran in a sub-agent. */
	subAgent: z.literal(true).optional(),
	/** Why the check could not run. Safe to show to the user. */
	cause: z.string().optional(),
});
export type GuardrailCheckFailure = z.infer<typeof guardrailCheckFailureSchema>;

export const toolTestKindSchema = z.enum([
	'node',
	'workflow',
	'custom',
	'mcp',
	'integration',
	'web_search',
	'other',
]);
export type ToolTestKind = z.infer<typeof toolTestKindSchema>;

const toolTestCapabilityBase = {
	/** The name the model calls. For an MCP server, the server name. */
	toolName: z.string(),
	kind: toolTestKindSchema,
};

/** A simulated tool has no reason. A blocked tool always says why. */
export const toolTestCapabilitySchema = z.discriminatedUnion('testability', [
	z.object({ ...toolTestCapabilityBase, testability: z.literal('simulated') }),
	z.object({
		...toolTestCapabilityBase,
		testability: z.literal('blocked'),
		reason: blockedReasonSchema,
		detail: z.string().optional(),
	}),
]);
export type ToolTestCapability = z.infer<typeof toolTestCapabilitySchema>;
/** Before a run: can this tool be tested. */
export type ToolTestability = ToolTestCapability['testability'];

export interface AgentTestRunToolsResponse {
	tools: ToolTestCapability[];
}

export interface AgentTestRunResetResponse {
	reset: boolean;
}

/**
 * The items of a node setting of a node tool in a test chat, for example a dropdown. They come
 * from the world of the chat, never from the real service.
 */
export interface AgentTestWorldLookupResponse<T> {
	result: T;
	/** Why the result is empty, for example because the test chat has no world yet. */
	hint?: string;
	/** Set when the test world answered a request for the list, so its items can be test-only. */
	fromTestWorld?: boolean;
}

/** The most held write actions a test chat keeps, and so the most one commit can replay. */
export const AGENT_TEST_RUN_MAX_HELD_ACTIONS = 500;

/** Request body to replay held write actions from a test run against real services. */
export const agentTestRunCommitRequestSchema = z.object({
	testChatId: z.string().min(1),
	executionId: z.string().min(1).optional(),
	/** Non-empty list of held tool call IDs to replay in order. */
	actionIds: z.array(z.string().min(1)).min(1).max(AGENT_TEST_RUN_MAX_HELD_ACTIONS),
});
export type AgentTestRunCommitRequest = z.infer<typeof agentTestRunCommitRequestSchema>;

/** Outcome of one held action replay. */
export const agentTestRunCommitActionStatusSchema = z.enum(['done', 'failed', 'already_committed']);
export type AgentTestRunCommitActionStatus = z.infer<typeof agentTestRunCommitActionStatusSchema>;

export const agentTestRunCommitActionResultSchema = z.object({
	actionId: z.string(),
	toolName: z.string(),
	status: agentTestRunCommitActionStatusSchema,
	error: z.string().optional(),
});
export type AgentTestRunCommitActionResult = z.infer<typeof agentTestRunCommitActionResultSchema>;

export const agentTestRunCommitResponseSchema = z.object({
	committedAt: z.string(),
	results: z.array(agentTestRunCommitActionResultSchema),
});
export type AgentTestRunCommitResponse = z.infer<typeof agentTestRunCommitResponseSchema>;

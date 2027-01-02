import {
	AGENT_TEST_RUN_MAX_HELD_ACTIONS,
	agentTestRunCommitActionResultSchema,
	agentTestRunCommitRequestSchema,
	agentTestRunCommitResponseSchema,
	isAgentSafeTestingEnabled,
	toolCallEvidenceSchema,
	toolCallFallbackReasonSchema,
	toolCallSimulationSchema,
	toolTestCapabilitySchema,
} from '../agent-safe-testing.schema';

describe('isAgentSafeTestingEnabled', () => {
	it.each([true, 'test'])('is on for %j', (value) => {
		expect(isAgentSafeTestingEnabled(value)).toBe(true);
	});

	it.each([false, 'control', undefined, null, '', 'true', 'variant', 1])(
		'is off for %j',
		(value) => {
			expect(isAgentSafeTestingEnabled(value)).toBe(false);
		},
	);
});

describe('toolCallSimulationSchema', () => {
	it.each([
		{ route: 'simulated', reason: 'served_from_world' },
		{ route: 'simulated_made_up', reason: 'invented_by_llm' },
		{ route: 'blocked', reason: 'not_simulatable', detail: 'Custom code' },
		{ route: 'simulated', reason: 'served_from_world', evidence: ['real_read', 'world_write'] },
		{ route: 'simulated_made_up', reason: 'invented_by_llm', evidence: ['world_read'] },
	])('accepts $route with $reason', (simulation) => {
		expect(toolCallSimulationSchema.safeParse(simulation).success).toBe(true);
	});

	it.each([
		{ route: 'blocked', reason: 'served_from_world' },
		{ route: 'simulated', reason: 'not_simulatable' },
		{ route: 'simulated_made_up', reason: 'served_from_world' },
		{ route: 'real_read', reason: 'real_read_allowed' },
	])('rejects $route with $reason', (simulation) => {
		expect(toolCallSimulationSchema.safeParse(simulation).success).toBe(false);
	});

	it('leaves evidence out of the parsed value when it is absent', () => {
		const parsed = toolCallSimulationSchema.parse({
			route: 'simulated',
			reason: 'served_from_world',
		});

		expect(parsed).toEqual({ route: 'simulated', reason: 'served_from_world' });
		expect('evidence' in parsed).toBe(false);
	});

	it.each([
		{ name: 'an unknown value', evidence: ['live_write'] },
		{ name: 'free text', evidence: ['POST https://api.example.com/issues'] },
		{ name: 'an object', evidence: [{ kind: 'world_read', url: 'https://api.example.com' }] },
		{ name: 'a single value that is not a list', evidence: 'world_read' },
		{ name: 'a value twice', evidence: ['real_read', 'real_read'] },
		{ name: 'values out of the enum order', evidence: ['world_write', 'real_read'] },
		{ name: 'no values', evidence: [] },
	])('rejects evidence that holds $name', ({ evidence }) => {
		const simulation = { route: 'simulated', reason: 'served_from_world', evidence };

		expect(toolCallSimulationSchema.safeParse(simulation).success).toBe(false);
	});

	it('rejects evidence on a blocked call', () => {
		const simulation = { route: 'blocked', reason: 'not_simulatable', evidence: ['world_read'] };

		expect(toolCallSimulationSchema.safeParse(simulation).success).toBe(false);
	});

	it.each(toolCallFallbackReasonSchema.options)(
		'accepts the fallback reason %s on a made-up reply',
		(fallbackReason) => {
			const simulation = { route: 'simulated_made_up', reason: 'invented_by_llm', fallbackReason };

			expect(toolCallSimulationSchema.parse(simulation)).toEqual(simulation);
		},
	);

	it.each([
		{ route: 'simulated', reason: 'served_from_world', fallbackReason: 'gym_unknown_host' },
		{ route: 'blocked', reason: 'not_simulatable', fallbackReason: 'gym_unknown_host' },
		{ route: 'simulated_made_up', reason: 'invented_by_llm', fallbackReason: 'real_call' },
	])('rejects the fallback reason $fallbackReason on the route $route', (simulation) => {
		expect(toolCallSimulationSchema.safeParse(simulation).success).toBe(false);
	});
});

describe('toolCallEvidenceSchema', () => {
	it('is a closed list of backend-neutral values', () => {
		expect(toolCallEvidenceSchema.options).toEqual(['real_read', 'world_read', 'world_write']);
	});
});

describe('toolTestCapabilitySchema', () => {
	it.each([
		{ toolName: 'send_slack', kind: 'node', testability: 'simulated' },
		{ toolName: 'run_code', kind: 'custom', testability: 'blocked', reason: 'not_simulatable' },
	])('accepts a $testability tool', (capability) => {
		expect(toolTestCapabilitySchema.safeParse(capability).success).toBe(true);
	});

	it.each([
		{ toolName: 'run_code', kind: 'custom', testability: 'blocked' },
		{ toolName: 'run_code', kind: 'custom', testability: 'blocked', reason: 'invented_by_llm' },
		{ toolName: 'send_slack', kind: 'node', testability: 'read_for_real' },
	])('rejects a contradictory capability (%o)', (capability) => {
		expect(toolTestCapabilitySchema.safeParse(capability).success).toBe(false);
	});
});

describe('agentTestRunCommitRequestSchema', () => {
	it('accepts a valid commit request with and without executionId', () => {
		expect(
			agentTestRunCommitRequestSchema.safeParse({
				testChatId: 'chat-1',
				actionIds: ['tc-1', 'tc-2'],
			}).success,
		).toBe(true);
		expect(
			agentTestRunCommitRequestSchema.safeParse({
				testChatId: 'chat-1',
				executionId: 'exec-1',
				actionIds: ['tc-1'],
			}).success,
		).toBe(true);
	});

	it.each([
		{ name: 'empty actionIds', body: { testChatId: 'chat-1', actionIds: [] } },
		{ name: 'blank actionId', body: { testChatId: 'chat-1', actionIds: [''] } },
		{ name: 'missing testChatId', body: { actionIds: ['tc-1'] } },
		{ name: 'blank testChatId', body: { testChatId: '', actionIds: ['tc-1'] } },
		{
			name: 'blank executionId',
			body: { testChatId: 'chat-1', executionId: '', actionIds: ['tc-1'] },
		},
		{
			name: 'more actionIds than a test chat can hold',
			body: {
				testChatId: 'chat-1',
				actionIds: Array.from(
					{ length: AGENT_TEST_RUN_MAX_HELD_ACTIONS + 1 },
					(_, index) => `tc-${index}`,
				),
			},
		},
	])('rejects $name', ({ body }) => {
		expect(agentTestRunCommitRequestSchema.safeParse(body).success).toBe(false);
	});
});

describe('agentTestRunCommitResponseSchema', () => {
	it('accepts per-action done, failed, and already_committed results', () => {
		const payload = {
			committedAt: '2026-11-24T09:30:00.000Z',
			results: [
				{ actionId: 'tc-1', toolName: 'send_slack', status: 'done' },
				{ actionId: 'tc-2', toolName: 'send_email', status: 'failed', error: 'Rate limited' },
				{ actionId: 'tc-3', toolName: 'create_issue', status: 'already_committed' },
			],
		};
		expect(agentTestRunCommitResponseSchema.safeParse(payload).success).toBe(true);
	});

	it('rejects an unknown action status', () => {
		expect(
			agentTestRunCommitActionResultSchema.safeParse({
				actionId: 'tc-1',
				toolName: 'send_slack',
				status: 'pending',
			}).success,
		).toBe(false);
	});
});

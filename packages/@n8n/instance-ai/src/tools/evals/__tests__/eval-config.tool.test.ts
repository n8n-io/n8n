import type { Mock } from 'vitest';

import { executeTool, parseToolInput } from '../../../__tests__/tool-test-utils';
import { OutsideThreadProjectError } from '../../../errors/outside-thread-project.error';
import type {
	EvaluationConfigDetail,
	EvaluationConfigSummary,
	InstanceAiContext,
	UpsertEvaluationConfigInput,
} from '../../../types';
import { createEvalConfigTool } from '../eval-config.tool';

// ── Helpers ──────────────────────────────────────────────────────────────────

function createMockEvalConfigService() {
	return {
		list: vi.fn().mockResolvedValue([]),
		get: vi.fn().mockResolvedValue(null),
		describe: vi.fn().mockResolvedValue(null),
		create: vi.fn().mockResolvedValue({}),
		update: vi.fn().mockResolvedValue({}),
		delete: vi.fn().mockResolvedValue(undefined),
	};
}

// Pass `null` to build a context WITHOUT an eval-config service. A default
// param only kicks in for `undefined`, so `null` is the explicit "absent" sentinel.
function createMockContext(
	evaluationConfigService: ReturnType<
		typeof createMockEvalConfigService
	> | null = createMockEvalConfigService(),
): InstanceAiContext {
	return {
		userId: 'user-1',
		workflowService: {} as InstanceAiContext['workflowService'],
		executionService: {} as InstanceAiContext['executionService'],
		nodeService: {} as InstanceAiContext['nodeService'],
		credentialService: {} as InstanceAiContext['credentialService'],
		dataTableService: {} as InstanceAiContext['dataTableService'],
		evaluationConfigService: evaluationConfigService ?? undefined,
	} as unknown as InstanceAiContext;
}

function suspendCtx(suspendFn: Mock) {
	return { resumeData: undefined, suspend: suspendFn } as never;
}

function resumeCtx(approved: boolean) {
	return { resumeData: { approved } } as never;
}

function noSuspendCtx() {
	return { resumeData: undefined, suspend: undefined } as never;
}

const summary: EvaluationConfigSummary = {
	id: 'cfg-1',
	workflowId: 'wf-1',
	name: 'Answer quality',
	status: 'valid',
	invalidReason: null,
	startNodeName: 'Agent',
	endNodeName: 'Agent',
	metrics: [{ id: 'm-1', name: 'Correctness', type: 'llm_judge' }],
	datasetSource: 'data_table',
	dataTableId: 'dt-1',
};

const detail: EvaluationConfigDetail = {
	id: 'cfg-1',
	workflowId: 'wf-1',
	name: 'Answer quality',
	status: 'valid',
	invalidReason: null,
	startNodeName: 'Agent',
	endNodeName: 'Agent',
	metrics: [
		{
			id: 'm-1',
			name: 'Correctness',
			type: 'llm_judge',
			config: {
				preset: 'correctness',
				provider: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
				credentialId: 'cred-1',
				model: 'gpt-4o',
				outputType: 'numeric',
				inputs: {
					actualAnswer: '={{ $json.output }}',
					expectedAnswer: '={{ $json.expected }}',
				},
			},
		},
	],
	datasetSource: 'data_table',
	dataTableId: 'dt-1',
};

const createInput = {
	action: 'create' as const,
	workflowId: 'wf-1',
	name: 'Answer quality',
	startNodeName: 'Agent',
	endNodeName: 'Agent',
	dataTableId: 'dt-1',
	metrics: [
		{
			name: 'Correctness',
			preset: 'correctness' as const,
			provider: 'openai',
			credentialId: 'cred-1',
			model: 'gpt-4o',
			outputType: 'numeric' as const,
			actualAnswer: '={{ $json.output }}',
			expectedAnswer: '={{ $json.expected }}',
		},
	],
};

const expectedUpsertInput: UpsertEvaluationConfigInput = {
	name: 'Answer quality',
	startNodeName: 'Agent',
	endNodeName: 'Agent',
	dataTableId: 'dt-1',
	metrics: createInput.metrics,
};

// ── Tests ────────────────────────────────────────────────────────────────────

describe('eval-config tool', () => {
	describe('tool construction', () => {
		it('should describe config-based evaluations', () => {
			const tool = createEvalConfigTool(createMockContext());
			expect(tool.description).toContain('configuration-based evaluations');
		});
	});

	describe('list action', () => {
		it('should return configs from the service', async () => {
			const service = createMockEvalConfigService();
			service.list.mockResolvedValue([summary]);
			const tool = createEvalConfigTool(createMockContext(service));

			const result = await executeTool(
				tool,
				{ action: 'list', workflowId: 'wf-1' },
				noSuspendCtx(),
			);

			expect(service.list).toHaveBeenCalledWith('wf-1');
			expect(result).toEqual({ configs: [summary] });
		});
	});

	describe('get action', () => {
		it('should return the config when found', async () => {
			const service = createMockEvalConfigService();
			service.get.mockResolvedValue(summary);
			const tool = createEvalConfigTool(createMockContext(service));

			const result = await executeTool(
				tool,
				{ action: 'get', workflowId: 'wf-1', configId: 'cfg-1' },
				noSuspendCtx(),
			);

			expect(service.get).toHaveBeenCalledWith('wf-1', 'cfg-1');
			expect(result).toEqual({ config: summary });
		});

		it('should return an error when not found', async () => {
			const service = createMockEvalConfigService();
			service.get.mockResolvedValue(null);
			const tool = createEvalConfigTool(createMockContext(service));

			const result = await executeTool(
				tool,
				{ action: 'get', workflowId: 'wf-1', configId: 'missing' },
				noSuspendCtx(),
			);

			expect(result).toEqual({ error: 'Evaluation config "missing" not found' });
		});
	});

	describe('describe action', () => {
		it('should return the full config detail when found', async () => {
			const service = createMockEvalConfigService();
			service.describe.mockResolvedValue(detail);
			const tool = createEvalConfigTool(createMockContext(service));

			const result = await executeTool(
				tool,
				{ action: 'describe', workflowId: 'wf-1', configId: 'cfg-1' },
				noSuspendCtx(),
			);

			expect(service.describe).toHaveBeenCalledWith('wf-1', 'cfg-1');
			expect(result).toEqual({ config: detail });
		});

		it('should return an error when not found', async () => {
			const service = createMockEvalConfigService();
			service.describe.mockResolvedValue(null);
			const tool = createEvalConfigTool(createMockContext(service));

			const result = await executeTool(
				tool,
				{ action: 'describe', workflowId: 'wf-1', configId: 'missing' },
				noSuspendCtx(),
			);

			expect(result).toEqual({ error: 'Evaluation config "missing" not found' });
		});
	});

	describe('create action', () => {
		it('should suspend for approval before creating', async () => {
			const service = createMockEvalConfigService();
			const suspend = vi.fn();
			const tool = createEvalConfigTool(createMockContext(service));

			await executeTool(tool, createInput, suspendCtx(suspend));

			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({
					message: 'Set up evaluation "Answer quality"',
					severity: 'info',
				}),
			);
			expect(service.create).not.toHaveBeenCalled();
		});

		it('should create with the mapped upsert input once approved', async () => {
			const service = createMockEvalConfigService();
			service.create.mockResolvedValue(summary);
			const tool = createEvalConfigTool(createMockContext(service));

			const result = await executeTool(tool, createInput, resumeCtx(true));

			expect(service.create).toHaveBeenCalledWith('wf-1', expectedUpsertInput);
			expect(result).toEqual({ config: summary });
		});

		it('should not create when the user denies', async () => {
			const service = createMockEvalConfigService();
			const tool = createEvalConfigTool(createMockContext(service));

			const result = await executeTool(tool, createInput, resumeCtx(false));

			expect(service.create).not.toHaveBeenCalled();
			expect(result).toEqual({ denied: true, reason: 'User denied the action' });
		});

		it('should surface service validation errors as a returned error', async () => {
			const service = createMockEvalConfigService();
			service.create.mockRejectedValue(new Error('Start node not found'));
			const tool = createEvalConfigTool(createMockContext(service));

			const result = await executeTool(tool, createInput, resumeCtx(true));

			expect(result).toEqual({ error: 'Start node not found' });
		});
	});

	describe('update action', () => {
		it('should update with the mapped upsert input once approved', async () => {
			const service = createMockEvalConfigService();
			service.update.mockResolvedValue(summary);
			const tool = createEvalConfigTool(createMockContext(service));

			const result = await executeTool(
				tool,
				{ ...createInput, action: 'update', configId: 'cfg-1' },
				resumeCtx(true),
			);

			expect(service.update).toHaveBeenCalledWith('wf-1', 'cfg-1', expectedUpsertInput);
			expect(result).toEqual({ config: summary });
		});
	});

	describe('delete action', () => {
		it('should delete once approved', async () => {
			const service = createMockEvalConfigService();
			const tool = createEvalConfigTool(createMockContext(service));

			const result = await executeTool(
				tool,
				{ action: 'delete', workflowId: 'wf-1', configId: 'cfg-1' },
				resumeCtx(true),
			);

			expect(service.delete).toHaveBeenCalledWith('wf-1', 'cfg-1');
			expect(result).toEqual({ success: true });
		});
	});

	it.each([
		{ input: createInput, method: 'create' },
		{ input: { ...createInput, action: 'update', configId: 'cfg-1' }, method: 'update' },
		{ input: { action: 'delete', workflowId: 'wf-1', configId: 'cfg-1' }, method: 'delete' },
	] as const)(
		'should reject $input.action outside the thread project before asking for approval',
		async ({ input, method }) => {
			const service = createMockEvalConfigService();
			const assertInThreadProject = vi.fn().mockRejectedValue(new OutsideThreadProjectError());
			const suspend = vi.fn();
			const tool = createEvalConfigTool({ ...createMockContext(service), assertInThreadProject });

			await expect(executeTool(tool, input, suspendCtx(suspend))).rejects.toThrow(
				OutsideThreadProjectError,
			);

			expect(assertInThreadProject).toHaveBeenCalledWith({ kind: 'workflow', id: 'wf-1' });
			expect(suspend).not.toHaveBeenCalled();
			expect(service[method]).not.toHaveBeenCalled();
		},
	);

	describe('when config-based evals are unavailable', () => {
		it('should report unavailable instead of calling a service', async () => {
			const tool = createEvalConfigTool(createMockContext(null));

			const result = await executeTool(
				tool,
				{ action: 'list', workflowId: 'wf-1' },
				noSuspendCtx(),
			);

			expect(result).toEqual({
				error: 'Config-based evaluations are not available on this instance.',
			});
		});
	});

	// ECDC-112: eval-config only accepts LLM-judged presets (correctness/helpfulness)
	// that require a judge credential and model, so deterministic metrics cannot be created.
	describe('deterministic metrics (ECDC-112)', () => {
		const baseCreateInput = {
			action: 'create',
			workflowId: 'wf-1',
			name: 'Feedback triage eval',
			startNodeName: 'AI Agent',
			endNodeName: 'AI Agent',
			dataTableId: 'dt-1',
		};

		it('should accept an LLM-judged correctness metric with a judge credential and model', () => {
			const tool = createEvalConfigTool(createMockContext());

			const result = parseToolInput(tool, {
				...baseCreateInput,
				metrics: [
					{
						name: 'Correctness',
						preset: 'correctness',
						credentialId: 'cred-1',
						model: 'gpt-4o',
						actualAnswer: '={{ $json.output }}',
						expectedAnswer: '={{ $json.expected_output }}',
					},
				],
			});

			expect(result.success).toBe(true);
		});

		it('should accept a deterministic exact-match metric without a judge credential or model', () => {
			const tool = createEvalConfigTool(createMockContext());
			const deterministicMetrics = [
				// Categorization (exact match) — flat shape matching eval-config's metric inputs
				{
					name: 'Category exact match',
					type: 'categorization',
					actualAnswer: '={{ $json.output.category }}',
					expectedAnswer: '={{ $json.expected_category }}',
				},
				// Categorization (exact match) — nested shape matching @n8n/api-types evaluationMetricSchema
				{
					name: 'Category exact match',
					type: 'categorization',
					config: {
						inputs: {
							actualAnswer: '={{ $json.output.category }}',
							expectedAnswer: '={{ $json.expected_category }}',
						},
					},
				},
				// Categorization (exact match) — preset-based shape extending metricInputSchema.preset
				{
					name: 'Category exact match',
					preset: 'categorization',
					actualAnswer: '={{ $json.output.category }}',
					expectedAnswer: '={{ $json.expected_category }}',
				},
				// Rule-based expression — flat shape
				{
					name: 'Category exact match',
					type: 'expression',
					expression: '={{ $json.output.category === $json.expected_category }}',
					outputType: 'boolean',
				},
				// Rule-based expression — nested shape matching @n8n/api-types evaluationMetricSchema
				{
					name: 'Category exact match',
					type: 'expression',
					config: {
						expression: '={{ $json.output.category === $json.expected_category }}',
						outputType: 'boolean',
					},
				},
			];

			const results = deterministicMetrics.map((metric) =>
				parseToolInput(tool, { ...baseCreateInput, metrics: [metric] }),
			);

			const failureSummary = results
				.map((result, index) => (result.success ? '' : `shape[${index}]: ${result.error.message}`))
				.filter(Boolean)
				.join('\n');

			expect(
				results.some((result) => result.success),
				`Expected eval-config to accept a deterministic metric without a judge credential/model:\n${failureSummary}`,
			).toBe(true);
		});

		it('should default type to llm_judge when omitted and accept explicit type="llm_judge"', () => {
			const tool = createEvalConfigTool(createMockContext());
			const omittedType = parseToolInput(tool, {
				...baseCreateInput,
				metrics: [
					{
						name: 'Correctness',
						preset: 'correctness',
						credentialId: 'cred-1',
						model: 'gpt-4o',
						actualAnswer: '={{ $json.output }}',
						expectedAnswer: '={{ $json.expected_output }}',
					},
				],
			});
			const explicitType = parseToolInput(tool, {
				...baseCreateInput,
				metrics: [
					{
						type: 'llm_judge',
						name: 'Correctness',
						preset: 'correctness',
						credentialId: 'cred-1',
						model: 'gpt-4o',
						actualAnswer: '={{ $json.output }}',
						expectedAnswer: '={{ $json.expected_output }}',
					},
				],
			});

			expect(omittedType.success).toBe(true);
			expect(explicitType.success).toBe(true);
			if (omittedType.success && explicitType.success) {
				expect(omittedType.data).toEqual(explicitType.data);
				expect(omittedType.data).toMatchObject({
					metrics: [{ type: 'llm_judge', outputType: 'numeric' }],
				});
			}
		});

		it.each([
			{
				label: 'categorization (exact match)',
				metric: {
					type: 'categorization',
					name: 'Category exact match',
					actualAnswer: '={{ $json.output.category }}',
					expectedAnswer: '={{ $json.expected_category }}',
				},
				expected: {
					type: 'categorization',
					name: 'Category exact match',
					actualAnswer: '={{ $json.output.category }}',
					expectedAnswer: '={{ $json.expected_category }}',
				},
			},
			{
				label: 'string_similarity',
				metric: {
					type: 'string_similarity',
					name: 'Summary similarity',
					actualAnswer: '={{ $json.output }}',
					expectedAnswer: '={{ $json.expected_summary }}',
				},
				expected: {
					type: 'string_similarity',
					name: 'Summary similarity',
					actualAnswer: '={{ $json.output }}',
					expectedAnswer: '={{ $json.expected_summary }}',
				},
			},
			{
				label: 'tools_used',
				metric: {
					type: 'tools_used',
					name: 'Expected tools called',
					expectedTools: '={{ $json.expected_tools }}',
					intermediateSteps: '={{ $json.intermediateSteps }}',
				},
				expected: {
					type: 'tools_used',
					name: 'Expected tools called',
					expectedTools: '={{ $json.expected_tools }}',
					intermediateSteps: '={{ $json.intermediateSteps }}',
				},
			},
			{
				label: 'expression (boolean)',
				metric: {
					type: 'expression',
					name: 'Search tool called',
					expression:
						"={{ ($json.intermediateSteps ?? []).some(s => s.action?.tool === 'search') === $('Chat Trigger').item.json.expect_search }}",
					outputType: 'boolean',
				},
				expected: {
					type: 'expression',
					name: 'Search tool called',
					expression:
						"={{ ($json.intermediateSteps ?? []).some(s => s.action?.tool === 'search') === $('Chat Trigger').item.json.expect_search }}",
					outputType: 'boolean',
				},
			},
			{
				label: 'expression (defaults outputType to numeric)',
				metric: {
					type: 'expression',
					name: 'Step count',
					expression: '={{ ($json.intermediateSteps ?? []).length }}',
				},
				expected: {
					type: 'expression',
					name: 'Step count',
					expression: '={{ ($json.intermediateSteps ?? []).length }}',
					outputType: 'numeric',
				},
			},
		])('should accept deterministic $label metric without judge fields', ({ metric, expected }) => {
			const tool = createEvalConfigTool(createMockContext());

			const result = parseToolInput(tool, { ...baseCreateInput, metrics: [metric] });

			expect(result.success).toBe(true);
			if (result.success) {
				expect(result.data).toMatchObject({ metrics: [expected] });
			}
		});

		it.each([
			{
				label: 'categorization missing expectedAnswer',
				metric: {
					type: 'categorization',
					name: 'Category exact match',
					actualAnswer: '={{ $json.output.category }}',
				},
			},
			{
				label: 'string_similarity missing actualAnswer',
				metric: {
					type: 'string_similarity',
					name: 'Similarity',
					expectedAnswer: '={{ $json.expected }}',
				},
			},
			{
				label: 'tools_used missing intermediateSteps',
				metric: {
					type: 'tools_used',
					name: 'Tools',
					expectedTools: 'Search',
				},
			},
			{
				label: 'expression missing expression',
				metric: {
					type: 'expression',
					name: 'Custom check',
					outputType: 'boolean',
				},
			},
			{
				label: 'llm_judge missing credentialId',
				metric: {
					type: 'llm_judge',
					name: 'Correctness',
					preset: 'correctness',
					model: 'gpt-4o',
					actualAnswer: '={{ $json.output }}',
					expectedAnswer: '={{ $json.expected }}',
				},
			},
		])('should reject invalid metric: $label', ({ metric }) => {
			const tool = createEvalConfigTool(createMockContext());

			const result = parseToolInput(tool, { ...baseCreateInput, metrics: [metric] });

			expect(result.success).toBe(false);
		});

		it('should pass deterministic metrics through to service.create once approved', async () => {
			const service = createMockEvalConfigService();
			const deterministicSummary: EvaluationConfigSummary = {
				...summary,
				name: 'Feedback triage eval',
				startNodeName: 'AI Agent',
				endNodeName: 'AI Agent',
				metrics: [
					{ id: 'm-1', name: 'Category exact match', type: 'categorization' },
					{ id: 'm-2', name: 'Expected tools called', type: 'tools_used' },
				],
			};
			service.create.mockResolvedValue(deterministicSummary);
			const tool = createEvalConfigTool(createMockContext(service));

			const input = {
				...baseCreateInput,
				metrics: [
					{
						type: 'categorization' as const,
						name: 'Category exact match',
						actualAnswer: '={{ $json.output.category }}',
						expectedAnswer: '={{ $json.expected_category }}',
					},
					{
						type: 'tools_used' as const,
						name: 'Expected tools called',
						expectedTools: '={{ $json.expected_tools }}',
						intermediateSteps: '={{ $json.intermediateSteps }}',
					},
				],
			};

			const parsed = parseToolInput(tool, input);
			expect(parsed.success).toBe(true);
			if (!parsed.success) return;

			const result = await executeTool(tool, parsed.data, resumeCtx(true));

			expect(service.create).toHaveBeenCalledWith('wf-1', {
				name: 'Feedback triage eval',
				startNodeName: 'AI Agent',
				endNodeName: 'AI Agent',
				dataTableId: 'dt-1',
				metrics: input.metrics,
			});
			expect(result).toEqual({ config: deterministicSummary });
		});
	});
});

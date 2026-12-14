// Mock the barrel import so importing the adapter module doesn't pull the full
// @n8n/instance-ai runtime; these tests exercise only the local eval-config mappers.
vi.mock('@n8n/instance-ai', () => ({
	wrapUntrustedData: (content: string) => content,
	deriveCredentialHosts: () => [],
}));

vi.mock('@n8n/ai-utilities', () => ({
	braveSearch: vi.fn(),
	searxngSearch: vi.fn(),
}));

import type { EvaluationConfig } from '@n8n/db';
import type {
	EvaluationConfigLlmJudgeMetricInput,
	UpsertEvaluationConfigInput,
} from '@n8n/instance-ai';

import {
	buildEvaluationConfigDto,
	evaluationConfigToDetail,
	evaluationConfigToSummary,
} from '../instance-ai.adapter.service';

const baseCorrectnessMetric: EvaluationConfigLlmJudgeMetricInput = {
	name: 'Correctness',
	preset: 'correctness',
	provider: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
	credentialId: 'cred-1',
	model: 'gpt-4o',
	outputType: 'numeric',
	actualAnswer: '={{ $json.output }}',
	expectedAnswer: '={{ $json.expected }}',
};

const baseCorrectness: UpsertEvaluationConfigInput = {
	name: 'Answer quality',
	startNodeName: 'Agent',
	endNodeName: 'Agent',
	dataTableId: 'dt-1',
	metrics: [baseCorrectnessMetric],
};

describe('buildEvaluationConfigDto', () => {
	it('maps a correctness metric onto a schema-valid data_table config', () => {
		const dto = buildEvaluationConfigDto(baseCorrectness);

		expect(dto).toMatchObject({
			name: 'Answer quality',
			startNodeName: 'Agent',
			endNodeName: 'Agent',
			datasetSource: 'data_table',
			datasetRef: { dataTableId: 'dt-1' },
		});
		expect(dto.metrics).toHaveLength(1);
		expect(dto.metrics[0]).toMatchObject({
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
		});
		// id is generated, not taken from the tool input
		expect(dto.metrics[0]?.id).toBeTruthy();
	});

	it('maps a helpfulness metric using userQuery', () => {
		const dto = buildEvaluationConfigDto({
			...baseCorrectness,
			metrics: [
				{
					name: 'Helpfulness',
					preset: 'helpfulness',
					provider: '@n8n/n8n-nodes-langchain.lmChatAnthropic',
					credentialId: 'cred-2',
					model: 'claude-sonnet',
					outputType: 'numeric',
					actualAnswer: '={{ $json.output }}',
					userQuery: '={{ $json.question }}',
				},
			],
		});

		expect(dto.metrics[0]?.config).toMatchObject({
			preset: 'helpfulness',
			inputs: { userQuery: '={{ $json.question }}' },
		});
	});

	it('includes the prompt override only when provided', () => {
		const withPrompt = buildEvaluationConfigDto({
			...baseCorrectness,
			metrics: [{ ...baseCorrectnessMetric, prompt: 'Rate from 0 to 1' }],
		});
		expect(withPrompt.metrics[0]?.config).toMatchObject({ prompt: 'Rate from 0 to 1' });

		const withoutPrompt = buildEvaluationConfigDto(baseCorrectness);
		expect(withoutPrompt.metrics[0]?.config).not.toHaveProperty('prompt');
	});

	it('rejects a correctness metric without an expected answer', () => {
		expect(() =>
			buildEvaluationConfigDto({
				...baseCorrectness,
				metrics: [
					{
						name: 'Correctness',
						preset: 'correctness',
						provider: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						credentialId: 'cred-1',
						model: 'gpt-4o',
						outputType: 'numeric',
						actualAnswer: '={{ $json.output }}',
					},
				],
			}),
		).toThrow();
	});

	it('rejects a helpfulness metric without a user query', () => {
		expect(() =>
			buildEvaluationConfigDto({
				...baseCorrectness,
				metrics: [
					{
						name: 'Helpfulness',
						preset: 'helpfulness',
						provider: '@n8n/n8n-nodes-langchain.lmChatAnthropic',
						credentialId: 'cred-2',
						model: 'claude-sonnet',
						outputType: 'numeric',
						actualAnswer: '={{ $json.output }}',
					},
				],
			}),
		).toThrow();
	});

	it('maps deterministic categorization, string_similarity, tools_used, and expression metrics', () => {
		const dto = buildEvaluationConfigDto({
			name: 'Feedback triage deterministic',
			startNodeName: 'AI Agent',
			endNodeName: 'AI Agent',
			dataTableId: 'dt-1',
			metrics: [
				{
					type: 'categorization',
					name: 'Category exact match',
					actualAnswer: '={{ $json.output.category }}',
					expectedAnswer: '={{ $json.expected_category }}',
				},
				{
					type: 'string_similarity',
					name: 'Summary similarity',
					actualAnswer: '={{ $json.output.summary }}',
					expectedAnswer: '={{ $json.expected_summary }}',
				},
				{
					type: 'tools_used',
					name: 'Tools coverage',
					expectedTools: '={{ $json.expected_tools }}',
					intermediateSteps: '={{ $json.intermediateSteps }}',
				},
				{
					type: 'expression',
					name: 'Search called check',
					expression:
						"={{ ($json.intermediateSteps ?? []).some(s => s.action?.tool === 'search') === $('Trigger').item.json.expect_search }}",
					outputType: 'boolean',
				},
			],
		});

		expect(dto.metrics).toHaveLength(4);
		expect(dto.metrics[0]).toMatchObject({
			name: 'Category exact match',
			type: 'categorization',
			config: {
				inputs: {
					actualAnswer: '={{ $json.output.category }}',
					expectedAnswer: '={{ $json.expected_category }}',
				},
			},
		});
		expect(dto.metrics[1]).toMatchObject({
			name: 'Summary similarity',
			type: 'string_similarity',
			config: {
				inputs: {
					actualAnswer: '={{ $json.output.summary }}',
					expectedAnswer: '={{ $json.expected_summary }}',
				},
			},
		});
		expect(dto.metrics[2]).toMatchObject({
			name: 'Tools coverage',
			type: 'tools_used',
			config: {
				inputs: {
					expectedTools: '={{ $json.expected_tools }}',
					intermediateSteps: '={{ $json.intermediateSteps }}',
				},
			},
		});
		expect(dto.metrics[3]).toMatchObject({
			name: 'Search called check',
			type: 'expression',
			config: {
				expression:
					"={{ ($json.intermediateSteps ?? []).some(s => s.action?.tool === 'search') === $('Trigger').item.json.expect_search }}",
				outputType: 'boolean',
			},
		});
		for (const metric of dto.metrics) {
			expect(metric.id).toBeTruthy();
		}
	});

	it('maps a mixed config with both deterministic and explicit llm_judge metrics', () => {
		const dto = buildEvaluationConfigDto({
			...baseCorrectness,
			metrics: [
				{
					type: 'categorization',
					name: 'Category exact match',
					actualAnswer: '={{ $json.output.category }}',
					expectedAnswer: '={{ $json.expected_category }}',
				},
				{
					type: 'llm_judge',
					name: 'Correctness',
					preset: 'correctness',
					provider: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
					credentialId: 'cred-1',
					model: 'gpt-4o',
					outputType: 'numeric',
					actualAnswer: '={{ $json.output.reply }}',
					expectedAnswer: '={{ $json.expected_reply }}',
				},
			],
		});

		expect(dto.metrics.map((metric) => metric.type)).toEqual(['categorization', 'llm_judge']);
	});

	it('rejects a deterministic metric with an empty required input', () => {
		expect(() =>
			buildEvaluationConfigDto({
				...baseCorrectness,
				metrics: [
					{
						type: 'categorization',
						name: 'Category exact match',
						actualAnswer: '={{ $json.output.category }}',
						expectedAnswer: '',
					},
				],
			}),
		).toThrow();
	});
});

describe('evaluationConfigToSummary', () => {
	const dataTableConfig = {
		id: 'cfg-1',
		workflowId: 'wf-1',
		name: 'Answer quality',
		status: 'valid',
		invalidReason: null,
		datasetSource: 'data_table',
		datasetRef: { dataTableId: 'dt-1' },
		startNodeName: 'Agent',
		endNodeName: 'Agent',
		metrics: [{ id: 'm-1', name: 'Correctness', type: 'llm_judge', config: {} }],
	} as unknown as EvaluationConfig;

	it('maps entity fields and extracts dataTableId for a data_table config', () => {
		expect(evaluationConfigToSummary(dataTableConfig)).toEqual({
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
		});
	});

	it('omits dataTableId for a non-data_table dataset', () => {
		const gsheets = {
			...dataTableConfig,
			datasetSource: 'google_sheets',
			datasetRef: { credentialId: 'c', spreadsheetId: 's', sheetName: 'Sheet1' },
		} as unknown as EvaluationConfig;

		const summary = evaluationConfigToSummary(gsheets);

		expect(summary.dataTableId).toBeUndefined();
		expect(summary.datasetSource).toBe('google_sheets');
	});
});

describe('evaluationConfigToDetail', () => {
	const detailConfig = {
		id: 'cfg-1',
		workflowId: 'wf-1',
		name: 'Answer quality',
		status: 'valid',
		invalidReason: null,
		datasetSource: 'data_table',
		datasetRef: { dataTableId: 'dt-1' },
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
	} as unknown as EvaluationConfig;

	it('keeps the full metric bodies the summary strips', () => {
		const detail = evaluationConfigToDetail(detailConfig);

		expect(detail).toEqual({
			id: 'cfg-1',
			workflowId: 'wf-1',
			name: 'Answer quality',
			status: 'valid',
			invalidReason: null,
			startNodeName: 'Agent',
			endNodeName: 'Agent',
			metrics: detailConfig.metrics,
			datasetSource: 'data_table',
			dataTableId: 'dt-1',
		});
		// The expression strings — the reason this mapper exists — survive.
		expect(detail.metrics[0]).toMatchObject({
			config: { inputs: { actualAnswer: '={{ $json.output }}' } },
		});
	});
});

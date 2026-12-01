import type { WorkflowJSON } from '@n8n/workflow-sdk';
import type { MockedFunction } from 'vitest';

vi.mock('../../../utils/eval-agents', async () => {
	const actual: object = await vi.importActual('../../../utils/eval-agents');
	return { ...actual, createEvalAgent: vi.fn(), extractText: vi.fn() };
});

import { createEvalAgent, extractText } from '../../../utils/eval-agents';
import {
	CODE_SECRETS_DETECTOR_EFFORT,
	detectCodeNodeSecrets,
} from '../detect-code-node-secrets.service';

const mockCreateEvalAgent = createEvalAgent as MockedFunction<typeof createEvalAgent>;
const mockExtractText = extractText as MockedFunction<typeof extractText>;
const MAIN = 'anthropic/claude-opus-4-6';
const UTILITY = 'anthropic/claude-haiku-4-5';

function mockLlm(response: unknown) {
	const generate = vi.fn().mockResolvedValue({ messages: [] });
	mockCreateEvalAgent.mockReturnValue({ generate } as unknown as ReturnType<
		typeof createEvalAgent
	>);
	mockExtractText.mockReturnValue(
		typeof response === 'string' ? response : JSON.stringify(response),
	);
	return generate;
}

const wf = (
	nodes: Array<{
		id?: string;
		name: string;
		type: string;
		typeVersion?: number;
		parameters?: Record<string, unknown>;
		disabled?: boolean;
	}>,
	connections: WorkflowJSON['connections'] = {},
) =>
	({
		name: 'Test',
		nodes: nodes.map((n, i) => ({
			id: n.id ?? `n-${i}`,
			typeVersion: 2,
			position: [i * 200, 0],
			parameters: {},
			...n,
		})),
		connections,
	}) as unknown as WorkflowJSON;

describe('detectCodeNodeSecrets', () => {
	beforeEach(() => vi.clearAllMocks());

	it('skips the LLM for non-Code, unchanged saved, or disabled nodes and when no model is set', async () => {
		const codeNode = {
			id: 'c1',
			name: 'Code',
			type: 'n8n-nodes-base.code',
			parameters: { jsCode: 'const S = "secret-123";' },
		};
		expect(
			await detectCodeNodeSecrets({
				workflow: wf([{ name: 'Set', type: 'n8n-nodes-base.set' }]),
				utilityModel: UTILITY,
			}),
		).toEqual([]);
		expect(
			await detectCodeNodeSecrets({
				workflow: wf([
					codeNode,
					{ name: 'Off', type: 'n8n-nodes-base.code', disabled: true, parameters: { jsCode: 'x' } },
				]),
				savedWorkflow: wf([codeNode]),
				utilityModel: UTILITY,
			}),
		).toEqual([]);
		expect(await detectCodeNodeSecrets({ workflow: wf([codeNode]) })).toEqual([]);
		expect(mockCreateEvalAgent).not.toHaveBeenCalled();
	});

	it('uses utilityModel (or falls back to main model) and emits blocking HARDCODED_CREDENTIALS', async () => {
		mockLlm({
			Verify: {
				hasSecret: true,
				confidence: 'high',
				identifiers: ['HMAC key'],
				reason: 'Hardcodes signing secret',
			},
		});
		const workflow = wf([
			{
				name: 'Verify',
				type: 'n8n-nodes-base.code',
				parameters: { jsCode: "hmac('whsec_secret_1234', body);" },
			},
		]);

		const warnings = await detectCodeNodeSecrets({ workflow, model: MAIN, utilityModel: UTILITY });
		expect(mockCreateEvalAgent).toHaveBeenCalledWith(
			'code-node-secret-audit',
			expect.objectContaining({ resolvedModel: UTILITY, effort: CODE_SECRETS_DETECTOR_EFFORT }),
		);
		expect(warnings).toEqual([
			expect.objectContaining({
				code: 'HARDCODED_CREDENTIALS',
				nodeName: 'Verify',
				parameterPath: 'jsCode',
				severity: 'warning',
			}),
		]);
		expect(warnings[0].message).toContain('"HMAC key"');
		expect(warnings[0].message).not.toContain('whsec_secret_1234');

		mockLlm({ Verify: { hasSecret: false, confidence: 'high' } });
		expect(await detectCodeNodeSecrets({ workflow, model: MAIN })).toEqual([]);
		expect(mockCreateEvalAgent).toHaveBeenLastCalledWith(
			'code-node-secret-audit',
			expect.objectContaining({ resolvedModel: MAIN }),
		);
	});

	it('audits only active language field across Code, Code Tool, legacy Function, and newly wired nodes', async () => {
		const generate = mockLlm({
			Py: { hasSecret: true, confidence: 'high', identifiers: ['ADMIN_SECRET'] },
			Tool: { hasSecret: true, confidence: 'high' },
			Fn: { hasSecret: true, confidence: 'high' },
		});
		const saved = wf([
			{ id: 't1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' },
			{
				id: 'f1',
				name: 'Fn',
				type: 'n8n-nodes-base.function',
				parameters: { functionCode: 'k="a"' },
			},
		]);
		const built = wf(
			[
				{ id: 't1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' },
				{
					name: 'Py',
					type: 'n8n-nodes-base.code',
					parameters: { language: 'pythonNative', jsCode: 'STALE_JS = 1', pythonCode: 'S = "py"' },
				},
				{
					name: 'Tool',
					type: '@n8n/n8n-nodes-langchain.toolCode',
					parameters: { language: 'javaScript', jsCode: 'const k = "sk-123";' },
				},
				{
					id: 'f1',
					name: 'Fn',
					type: 'n8n-nodes-base.function',
					parameters: { functionCode: 'k="a"' },
				},
			],
			{ Start: { main: [[{ node: 'Fn', type: 'main', index: 0 }]] } },
		);

		const warnings = await detectCodeNodeSecrets({
			workflow: built,
			savedWorkflow: saved,
			utilityModel: UTILITY,
		});
		const prompt = generate.mock.calls[0][0][0].content[0].text as string;
		expect(prompt).not.toContain('STALE_JS');
		expect(warnings).toEqual([
			expect.objectContaining({ nodeName: 'Py', parameterPath: 'pythonCode' }),
			expect.objectContaining({ nodeName: 'Tool', parameterPath: 'jsCode' }),
			expect.objectContaining({ nodeName: 'Fn', parameterPath: 'functionCode' }),
		]);
	});

	it('ignores low-confidence findings and degrades gracefully on model errors or bad JSON', async () => {
		const workflow = wf([
			{ name: 'Code', type: 'n8n-nodes-base.code', parameters: { jsCode: 'const s = "x";' } },
		]);
		const logger = { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() };

		mockLlm({ Code: { hasSecret: true, confidence: 'low' } });
		expect(await detectCodeNodeSecrets({ workflow, utilityModel: UTILITY })).toEqual([]);

		mockLlm('not json');
		expect(await detectCodeNodeSecrets({ workflow, utilityModel: UTILITY, logger })).toEqual([]);

		mockCreateEvalAgent.mockReturnValue({
			generate: vi.fn().mockRejectedValue(new Error('outage')),
		} as unknown as ReturnType<typeof createEvalAgent>);
		expect(await detectCodeNodeSecrets({ workflow, utilityModel: UTILITY, logger })).toEqual([]);
		expect(logger.warn).toHaveBeenCalledTimes(2);
	});
});

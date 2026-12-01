import type { WorkflowJSON } from '@n8n/workflow-sdk';
import { CODE_NODE_TYPE, CODE_TOOL_LANGCHAIN_NODE_TYPE } from 'n8n-workflow';

vi.mock('../../../utils/generate-validated-json', () => ({ generateValidatedJson: vi.fn() }));

import {
	generateValidatedJson,
	type GenerateValidatedJsonOptions,
	type ValidatedJsonResult,
} from '../../../utils/generate-validated-json';
import { detectCodeNodeSecrets } from '../detect-code-node-secrets.service';

const mockHelper = vi.mocked(generateValidatedJson);
const MAIN = 'anthropic/claude-opus-4-6';
const UTILITY = 'anthropic/claude-haiku-4-5';

type NodeInput = Partial<WorkflowJSON['nodes'][number]> & { name: string; type: string };

const wf = (nodes: NodeInput[], connections: WorkflowJSON['connections'] = {}): WorkflowJSON => ({
	name: 'Test',
	nodes: nodes.map((node, i) => ({
		id: node.id ?? `n-${i}`,
		typeVersion: node.typeVersion ?? 2,
		position: node.position ?? [i * 200, 0],
		parameters: node.parameters ?? {},
		...node,
	})),
	connections,
});

const codeNode = (name: string, jsCode: string, extra: Partial<NodeInput> = {}): NodeInput => ({
	name,
	type: CODE_NODE_TYPE,
	parameters: { jsCode },
	...extra,
});

function mockResult(data: unknown) {
	mockHelper.mockImplementationOnce(async <T>(_: string, opts: GenerateValidatedJsonOptions<T>) => {
		const parsed = opts.schema.safeParse(data);
		return parsed.success
			? { ok: true, data: parsed.data }
			: ({
					ok: false,
					reason: 'schema_mismatch',
					issues: parsed.error.issues,
				} as ValidatedJsonResult<T>);
	});
}

const submitted = () =>
	JSON.parse(mockHelper.mock.calls[0][1].userText) as Array<{
		nodeName: string;
		parameterPath: string;
		code: string;
	}>;

describe('detectCodeNodeSecrets', () => {
	beforeEach(() => vi.clearAllMocks());

	it('skips non-Code, pure-transform, unchanged saved, disabled, and model-less builds', async () => {
		const saved = codeNode('Code', 'const apiKey = "sk-1234567890abcdef";', { id: 'c1' });
		const pure = codeNode(
			'Transform',
			'return $input.all().map((i) => ({ json: { n: i.json.a + 1 } }));',
		);
		const off = codeNode('Off', 'const token = "secret-123";', { disabled: true });

		expect(
			await detectCodeNodeSecrets({
				workflow: wf([{ name: 'Set', type: 'n8n-nodes-base.set' }, pure]),
				utilityModel: UTILITY,
			}),
		).toEqual([]);
		expect(
			await detectCodeNodeSecrets({
				workflow: wf([saved, off]),
				savedWorkflow: wf([saved]),
				utilityModel: UTILITY,
			}),
		).toEqual([]);
		expect(await detectCodeNodeSecrets({ workflow: wf([saved]) })).toEqual([]);
		expect(mockHelper).not.toHaveBeenCalled();
	});

	it('uses utilityModel with low effort, emits fixed-text warnings, and falls back to main model', async () => {
		mockResult({
			Verify: {
				hasSecret: true,
				confidence: 'high',
				identifiers: ['whsec_secret_1234'],
				reason: 'echo whsec_secret_1234',
			},
		});
		const workflow = wf([codeNode('Verify', "hmac('whsec_secret_1234', body);")]);

		const warnings = await detectCodeNodeSecrets({ workflow, model: MAIN, utilityModel: UTILITY });
		expect(mockHelper).toHaveBeenCalledWith(
			'code-node-secret-audit',
			expect.objectContaining({ model: UTILITY, effort: 'low' }),
		);
		expect(warnings).toEqual([
			expect.objectContaining({
				code: 'HARDCODED_CREDENTIALS',
				nodeName: 'Verify',
				parameterPath: 'jsCode',
				severity: 'warning',
			}),
		]);
		expect(warnings[0].message).not.toContain('whsec_secret_1234');

		mockResult({ Verify: { hasSecret: false, confidence: 'high' } });
		expect(await detectCodeNodeSecrets({ workflow, model: MAIN })).toEqual([]);
		expect(mockHelper).toHaveBeenLastCalledWith(
			'code-node-secret-audit',
			expect.objectContaining({ model: MAIN, effort: 'low' }),
		);
	});

	it('audits only the active field across Code v1/v2, 1.x Python Code Tool, Function, and newly wired nodes', async () => {
		mockResult({
			PyV2: { hasSecret: true, confidence: 'high' },
			JsV1: { hasSecret: true, confidence: 'high' },
			PyTool: { hasSecret: true, confidence: 'high' },
			Fn: { hasSecret: true, confidence: 'high' },
		});
		const fn: NodeInput = {
			id: 'f1',
			name: 'Fn',
			type: 'n8n-nodes-base.function',
			parameters: { functionCode: 'const apiKey = "a";' },
		};
		const saved = wf([{ id: 't1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' }, fn]);
		const built = wf(
			[
				{ id: 't1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' },
				{
					name: 'PyV2',
					type: CODE_NODE_TYPE,
					typeVersion: 2,
					parameters: {
						language: 'pythonNative',
						jsCode: 'STALE = "1"',
						pythonCode: 'SECRET = "py"',
					},
				},
				{
					name: 'JsV1',
					type: CODE_NODE_TYPE,
					typeVersion: 1,
					parameters: {
						language: 'python',
						jsCode: 'const token = "v1";',
						pythonCode: 'STALE = "2"',
					},
				},
				{
					name: 'PyTool',
					type: CODE_TOOL_LANGCHAIN_NODE_TYPE,
					typeVersion: 1.3,
					parameters: { language: 'python', jsCode: 'STALE = "3"', pythonCode: 'API_KEY = "tool"' },
				},
				fn,
			],
			{ Start: { main: [[{ node: 'Fn', type: 'main', index: 0 }]] } },
		);

		const warnings = await detectCodeNodeSecrets({
			workflow: built,
			savedWorkflow: saved,
			utilityModel: UTILITY,
		});
		expect(submitted()).toEqual([
			expect.objectContaining({
				nodeName: 'PyV2',
				parameterPath: 'pythonCode',
				code: 'SECRET = "py"',
			}),
			expect.objectContaining({
				nodeName: 'JsV1',
				parameterPath: 'jsCode',
				code: 'const token = "v1";',
			}),
			expect.objectContaining({
				nodeName: 'PyTool',
				parameterPath: 'pythonCode',
				code: 'API_KEY = "tool"',
			}),
			expect.objectContaining({
				nodeName: 'Fn',
				parameterPath: 'functionCode',
				code: 'const apiKey = "a";',
			}),
		]);
		expect(warnings.map((w) => [w.nodeName, w.parameterPath])).toEqual([
			['PyV2', 'pythonCode'],
			['JsV1', 'jsCode'],
			['PyTool', 'pythonCode'],
			['Fn', 'functionCode'],
		]);
	});

	it('requires explicit high confidence, sends full long code, and JSON-serializes special node names', async () => {
		const weirdName = 'Sign "API"\nToken';
		const longCode = `${'// '.padEnd(14_000, 'a')}\nconst apiKey = "sk-live-tail";`;
		mockResult({
			Missing: { hasSecret: true },
			Low: { hasSecret: true, confidence: 'low' },
			[weirdName]: { hasSecret: true, confidence: 'high' },
		});
		const workflow = wf([
			codeNode('Missing', 'const token = "a";'),
			codeNode('Low', 'const token = "b";'),
			codeNode(weirdName, longCode),
		]);

		const warnings = await detectCodeNodeSecrets({ workflow, utilityModel: UTILITY });
		expect(submitted()[2]).toMatchObject({ nodeName: weirdName, code: longCode });
		expect(warnings.map((w) => w.nodeName)).toEqual([weirdName]);
	});

	it('logs only the failure reason on error and propagates abortSignal cancellation', async () => {
		const workflow = wf([codeNode('Code', 'const secret = "sk-123";')]);
		const logger = { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() };
		mockHelper.mockResolvedValueOnce({
			ok: false,
			reason: 'generation_failed',
			message: 'provider echoed sensitive-marker',
		});

		expect(await detectCodeNodeSecrets({ workflow, utilityModel: UTILITY, logger })).toEqual([]);
		expect(logger.warn).toHaveBeenCalledWith(
			'Code node secret audit failed (generation_failed); skipping 1 node(s)',
		);

		const controller = new AbortController();
		const abortError = Object.assign(new Error('stopped'), { name: 'AbortError' });
		mockHelper.mockRejectedValueOnce(abortError);
		await expect(
			detectCodeNodeSecrets({ workflow, utilityModel: UTILITY, abortSignal: controller.signal }),
		).rejects.toThrow('stopped');
		expect(mockHelper).toHaveBeenLastCalledWith(
			'code-node-secret-audit',
			expect.objectContaining({ abortSignal: controller.signal }),
		);
	});
});

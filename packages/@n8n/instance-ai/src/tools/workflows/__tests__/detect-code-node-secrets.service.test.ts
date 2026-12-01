import type { WorkflowJSON } from '@n8n/workflow-sdk';
import { CODE_NODE_TYPE, CODE_TOOL_LANGCHAIN_NODE_TYPE } from 'n8n-workflow';

vi.mock('../../../utils/generate-validated-json', () => ({
	generateValidatedJson: vi.fn(),
}));

import {
	generateValidatedJson,
	type GenerateValidatedJsonOptions,
	type ValidatedJsonResult,
} from '../../../utils/generate-validated-json';
import { detectCodeNodeSecrets } from '../detect-code-node-secrets.service';

const mockGenerateValidatedJson = vi.mocked(generateValidatedJson);
const MAIN = 'anthropic/claude-opus-4-6';
const UTILITY = 'anthropic/claude-haiku-4-5';

interface AuditPayloadItem {
	key: string;
	nodeName: string;
	nodeType: string;
	parameterPath: string;
	chunk: number;
	totalChunks: number;
	code: string;
}

type NodeInput = Partial<WorkflowJSON['nodes'][number]> & {
	name: string;
	type: string;
};

function wf(nodes: NodeInput[], connections: WorkflowJSON['connections'] = {}): WorkflowJSON {
	return {
		name: 'Test',
		nodes: nodes.map((node, index) => ({
			id: node.id ?? `n-${index}`,
			typeVersion: node.typeVersion ?? 2,
			position: node.position ?? [index * 200, 0],
			parameters: node.parameters ?? {},
			...node,
		})),
		connections,
	};
}

function mockHelperData(data: unknown) {
	mockGenerateValidatedJson.mockImplementationOnce(
		async <T>(_agentName: string, options: GenerateValidatedJsonOptions<T>) => {
			const parsed = options.schema.safeParse(data);
			if (!parsed.success) {
				return {
					ok: false,
					reason: 'schema_mismatch',
					issues: parsed.error.issues,
				} as ValidatedJsonResult<T>;
			}
			return { ok: true, data: parsed.data };
		},
	);
}

function parseSubmittedItems(callIndex = 0): AuditPayloadItem[] {
	const options = mockGenerateValidatedJson.mock.calls[callIndex]?.[1];
	expect(options).toBeDefined();
	return JSON.parse(options.userText) as AuditPayloadItem[];
}

describe('detectCodeNodeSecrets', () => {
	beforeEach(() => vi.clearAllMocks());

	it('skips the helper for non-Code, unchanged saved, disabled, pure-transform, or model-less builds', async () => {
		const secretCodeNode: NodeInput = {
			id: 'c1',
			name: 'Code',
			type: CODE_NODE_TYPE,
			parameters: { jsCode: 'const apiKey = "sk-1234567890abcdef";' },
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
					{
						name: 'Transform',
						type: CODE_NODE_TYPE,
						parameters: {
							jsCode: 'return $input.all().map((i) => ({ json: { total: i.json.a + 1 } }));',
						},
					},
				]),
				utilityModel: UTILITY,
			}),
		).toEqual([]);

		expect(
			await detectCodeNodeSecrets({
				workflow: wf([
					secretCodeNode,
					{
						name: 'Off',
						type: CODE_NODE_TYPE,
						disabled: true,
						parameters: { jsCode: 'const token = "secret-123";' },
					},
				]),
				savedWorkflow: wf([secretCodeNode]),
				utilityModel: UTILITY,
			}),
		).toEqual([]);

		expect(await detectCodeNodeSecrets({ workflow: wf([secretCodeNode]) })).toEqual([]);
		expect(mockGenerateValidatedJson).not.toHaveBeenCalled();
	});

	it('uses utilityModel with low effort and builds fixed-text HARDCODED_CREDENTIALS warnings', async () => {
		mockHelperData({
			Verify: {
				hasSecret: true,
				confidence: 'high',
				identifiers: ['whsec_secret_1234'],
				reason: 'Contains literal whsec_secret_1234',
			},
		});
		const workflow = wf([
			{
				name: 'Verify',
				type: CODE_NODE_TYPE,
				parameters: { jsCode: "hmac('whsec_secret_1234', body);" },
			},
		]);

		const warnings = await detectCodeNodeSecrets({ workflow, model: MAIN, utilityModel: UTILITY });
		expect(mockGenerateValidatedJson).toHaveBeenCalledWith(
			'code-node-secret-audit',
			expect.objectContaining({ model: UTILITY, effort: 'low' }),
		);
		expect(warnings).toEqual([
			{
				code: 'HARDCODED_CREDENTIALS',
				nodeName: 'Verify',
				parameterPath: 'jsCode',
				severity: 'warning',
				message:
					`'Verify' [${CODE_NODE_TYPE}] appears to hardcode a secret in jsCode. ` +
					'Never hardcode secrets in Code nodes. Use a credential-capable node instead — ' +
					'HTTP Request, Webhook auth, Crypto, or a native integration node — ' +
					'or tell the user if no native node supports this secret.',
			},
		]);
		expect(warnings[0].message).not.toContain('whsec_secret_1234');
	});

	it('falls back to main model when utilityModel is absent', async () => {
		mockHelperData({ Verify: { hasSecret: false, confidence: 'high' } });
		const workflow = wf([
			{
				name: 'Verify',
				type: CODE_NODE_TYPE,
				parameters: { jsCode: 'const token = $env.API_TOKEN;' },
			},
		]);

		expect(await detectCodeNodeSecrets({ workflow, model: MAIN })).toEqual([]);
		expect(mockGenerateValidatedJson).toHaveBeenCalledWith(
			'code-node-secret-audit',
			expect.objectContaining({ model: MAIN, effort: 'low' }),
		);
	});

	it('audits only the active field across Code v1/v2, 1.x Python Code Tool, legacy Function, and newly wired nodes', async () => {
		mockHelperData({
			PyCodeV2: { hasSecret: true, confidence: 'high' },
			JsCodeV1: { hasSecret: true, confidence: 'high' },
			PyToolV1: { hasSecret: true, confidence: 'high' },
			Fn: { hasSecret: true, confidence: 'high' },
		});
		const saved = wf([
			{ id: 't1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' },
			{
				id: 'f1',
				name: 'Fn',
				type: 'n8n-nodes-base.function',
				parameters: { functionCode: 'const apiKey = "a";' },
			},
		]);
		const built = wf(
			[
				{ id: 't1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' },
				{
					name: 'PyCodeV2',
					type: CODE_NODE_TYPE,
					typeVersion: 2,
					parameters: {
						language: 'pythonNative',
						jsCode: 'STALE_JS_TOKEN = "stale"',
						pythonCode: 'SECRET = "py-secret"',
					},
				},
				{
					name: 'JsCodeV1',
					type: CODE_NODE_TYPE,
					typeVersion: 1,
					parameters: {
						language: 'python',
						jsCode: 'const token = "v1-js-secret";',
						pythonCode: 'STALE_PY_SECRET = "stale"',
					},
				},
				{
					name: 'PyToolV1',
					type: CODE_TOOL_LANGCHAIN_NODE_TYPE,
					typeVersion: 1.3,
					parameters: {
						language: 'python',
						jsCode: 'STALE_TOOL_JS = "stale"',
						pythonCode: 'API_KEY = "tool-py-secret"',
					},
				},
				{
					id: 'f1',
					name: 'Fn',
					type: 'n8n-nodes-base.function',
					parameters: { functionCode: 'const apiKey = "a";' },
				},
			],
			{ Start: { main: [[{ node: 'Fn', type: 'main', index: 0 }]] } },
		);

		const warnings = await detectCodeNodeSecrets({
			workflow: built,
			savedWorkflow: saved,
			utilityModel: UTILITY,
		});

		const submitted = parseSubmittedItems();
		expect(submitted).toEqual([
			expect.objectContaining({
				key: 'PyCodeV2',
				parameterPath: 'pythonCode',
				code: 'SECRET = "py-secret"',
			}),
			expect.objectContaining({
				key: 'JsCodeV1',
				parameterPath: 'jsCode',
				code: 'const token = "v1-js-secret";',
			}),
			expect.objectContaining({
				key: 'PyToolV1',
				parameterPath: 'pythonCode',
				code: 'API_KEY = "tool-py-secret"',
			}),
			expect.objectContaining({
				key: 'Fn',
				parameterPath: 'functionCode',
				code: 'const apiKey = "a";',
			}),
		]);
		expect(warnings).toEqual([
			expect.objectContaining({ nodeName: 'PyCodeV2', parameterPath: 'pythonCode' }),
			expect.objectContaining({ nodeName: 'JsCodeV1', parameterPath: 'jsCode' }),
			expect.objectContaining({ nodeName: 'PyToolV1', parameterPath: 'pythonCode' }),
			expect.objectContaining({ nodeName: 'Fn', parameterPath: 'functionCode' }),
		]);
	});

	it('requires explicit high confidence and preserves valid findings from other nodes in the same batch', async () => {
		mockHelperData({
			MissingConfidence: { hasSecret: true },
			LowConfidence: { hasSecret: true, confidence: 'low' },
			HighConfidence: { hasSecret: true, confidence: 'high' },
		});
		const workflow = wf([
			{
				name: 'MissingConfidence',
				type: CODE_NODE_TYPE,
				parameters: { jsCode: 'const token = "a";' },
			},
			{
				name: 'LowConfidence',
				type: CODE_NODE_TYPE,
				parameters: { jsCode: 'const token = "b";' },
			},
			{
				name: 'HighConfidence',
				type: CODE_NODE_TYPE,
				parameters: { jsCode: 'const token = "c";' },
			},
		]);

		const warnings = await detectCodeNodeSecrets({ workflow, utilityModel: UTILITY });
		expect(warnings.map((warning) => warning.nodeName)).toEqual(['HighConfidence']);
	});

	it('covers long Code nodes across bounded chunks and deduplicates findings per node', async () => {
		const prefix = '// '.padEnd(13_000, 'a') + '\n';
		const tail = 'const apiKey = "sk-live-secret-tail";\n';
		const workflow = wf([
			{
				name: 'LongNode',
				type: CODE_NODE_TYPE,
				parameters: { jsCode: prefix + tail },
			},
		]);

		mockHelperData({
			'LongNode#chunk-1': { hasSecret: false, confidence: 'high' },
			'LongNode#chunk-2': { hasSecret: true, confidence: 'high' },
		});

		const warnings = await detectCodeNodeSecrets({ workflow, utilityModel: UTILITY });
		const submitted = parseSubmittedItems();
		expect(submitted).toHaveLength(2);
		expect(submitted[0].key).toBe('LongNode#chunk-1');
		expect(submitted[1].key).toBe('LongNode#chunk-2');
		expect(submitted[1].code).toContain(tail);
		expect(warnings).toHaveLength(1);
		expect(warnings[0].nodeName).toBe('LongNode');
	});

	it('preserves quotes and newlines in node names via JSON serialization', async () => {
		const weirdName = 'Sign "API"\nToken';
		mockHelperData({ [weirdName]: { hasSecret: true, confidence: 'high' } });
		const workflow = wf([
			{
				name: weirdName,
				type: CODE_NODE_TYPE,
				parameters: { jsCode: 'const secret = "s";' },
			},
		]);

		const warnings = await detectCodeNodeSecrets({ workflow, utilityModel: UTILITY });
		const submitted = parseSubmittedItems();
		expect(submitted[0].key).toBe(weirdName);
		expect(submitted[0].nodeName).toBe(weirdName);
		expect(warnings.map((warning) => warning.nodeName)).toEqual([weirdName]);
	});

	it('logs only the failure reason and count without leaking provider error text', async () => {
		const workflow = wf([
			{
				name: 'Code',
				type: CODE_NODE_TYPE,
				parameters: { jsCode: 'const secret = "sk-123";' },
			},
		]);
		const logger = { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() };
		mockGenerateValidatedJson.mockResolvedValueOnce({
			ok: false,
			reason: 'generation_failed',
			message: 'Provider rejected payload containing sensitive-echo-marker',
		});

		expect(await detectCodeNodeSecrets({ workflow, utilityModel: UTILITY, logger })).toEqual([]);
		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(
			'Code node secret audit failed (generation_failed); skipping 1 item(s)',
		);
		expect(logger.warn.mock.calls[0][0]).not.toContain('sensitive-echo-marker');
	});

	it('forwards abortSignal and propagates cancellation instead of degrading', async () => {
		const controller = new AbortController();
		const abortError = new Error('stopped');
		abortError.name = 'AbortError';
		mockGenerateValidatedJson.mockRejectedValueOnce(abortError);
		const workflow = wf([
			{
				name: 'Code',
				type: CODE_NODE_TYPE,
				parameters: { jsCode: 'const token = "abc";' },
			},
		]);

		await expect(
			detectCodeNodeSecrets({
				workflow,
				utilityModel: UTILITY,
				abortSignal: controller.signal,
			}),
		).rejects.toThrow('stopped');
		expect(mockGenerateValidatedJson).toHaveBeenCalledWith(
			'code-node-secret-audit',
			expect.objectContaining({ abortSignal: controller.signal }),
		);
	});
});

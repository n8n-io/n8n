import type { INode, INodeType, IWorkflowExecuteAdditionalData, Workflow } from 'n8n-workflow';
import { Readable } from 'node:stream';
import { mock } from 'vitest-mock-extended';

import type {
	ModelUsageHooks,
	ModelUsageResponseInspector,
} from '@/execution-engine/model-usage-context';

import { withModelUsageCapture } from '../model-usage-capture';

describe('withModelUsageCapture', () => {
	const node = mock<INode>({
		name: 'HTTP Request',
		type: 'n8n-nodes-base.httpRequest',
		credentials: { openAiApi: { id: '1', name: 'OpenAI' } },
	});
	const getNodeType = vi.fn();
	const workflowWithOutputs = (outputs: unknown, resolvedOutputs: unknown = outputs) => {
		getNodeType.mockImplementation(() => mock<INodeType>({ description: { outputs } as never }));
		return mock<Workflow>({
			id: 'wf-1',
			nodeTypes: { getByNameAndVersion: getNodeType },
			expression: { getSimpleParameterValue: () => resolvedOutputs as never },
		});
	};
	let workflow: Workflow;
	const request = {
		url: 'https://api.openai.com/v1/chat/completions',
		method: 'POST' as const,
		body: { model: 'gpt-x', messages: [] },
	};

	const onResponse = vi.fn();
	let inspector: ModelUsageResponseInspector;
	let inspectRequest: NonNullable<ModelUsageHooks['inspectRequest']>;
	let additionalData: IWorkflowExecuteAdditionalData;

	beforeEach(() => {
		getNodeType.mockReset();
		workflow = workflowWithOutputs(['main']);
		onResponse.mockReset();
		inspector = {
			onResponse,
			readsStream: vi.fn(() => true),
			onStreamChunk: vi.fn(),
			onStreamEnd: vi.fn(),
		};
		inspectRequest = vi.fn().mockReturnValue(inspector);
		additionalData = mock<IWorkflowExecuteAdditionalData>({
			executionId: 'exec-1',
			rootExecutionMode: undefined,
			// Workers do not set it, so the user comes from the run data.
			userId: undefined,
			evalLlmMockHandler: undefined,
			'model-usage': { inspectRequest },
		});
	});

	it('only sends the request without the model usage hook', async () => {
		const send = vi.fn(async () => 'response');

		const result = await withModelUsageCapture(
			{ workflow, node, additionalData: mock<IWorkflowExecuteAdditionalData>() },
			request,
			send,
		);

		expect(result).toBe('response');
		expect(send).toHaveBeenCalledTimes(1);
		expect(getNodeType).not.toHaveBeenCalled();
	});

	it('shows the request and the parsed response to the inspector, with the node context', async () => {
		const body = { usage: { prompt_tokens: 1 } };

		await withModelUsageCapture(
			{
				workflow,
				node,
				additionalData,
				modelUsageRun: {
					mode: 'manual',
					runExecutionData: { manualData: { userId: 'user-1' } } as never,
				},
			},
			request,
			async () => body,
		);

		const [shown] = vi.mocked(inspectRequest).mock.calls[0];
		expect(shown.context).toMatchObject({
			callerType: 'node',
			workflowId: 'wf-1',
			nodeName: 'HTTP Request',
			executionMode: 'manual',
			userId: 'user-1',
		});
		expect(shown.url).toBe(request.url);
		expect(shown.method).toBe('POST');
		expect(shown.requestBody).toBe(request.body);
		expect(shown.credentialTypes).toEqual(['openAiApi']);
		// By reference: the mocked node answers the matcher lookups of a deep comparison.
		expect(shown.credentials).toBe(node.credentials);
		expect(onResponse).toHaveBeenCalledWith(body);
	});

	it('passes the credential type that the helper authenticates with', async () => {
		await withModelUsageCapture(
			{ workflow, node, additionalData, credentialType: 'openAiApi' },
			request,
			async () => ({}),
		);

		expect(inspectRequest).toHaveBeenCalledWith(
			expect.objectContaining({ credentialType: 'openAiApi' }),
		);
	});

	it('passes the body of a full response to the inspector', async () => {
		const body = { usage: { prompt_tokens: 1 } };

		await withModelUsageCapture({ workflow, node, additionalData }, request, async () => ({
			body,
			headers: {},
			statusCode: 200,
		}));

		expect(onResponse).toHaveBeenCalledWith(body);
	});

	it('leaves a bare stream as it is', async () => {
		const stream = Readable.from([Buffer.from('data: a\n')]);

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			request,
			async () => stream,
		);

		expect(response).toBe(stream);
		expect(onResponse).not.toHaveBeenCalled();
	});

	it('skips nodes that output a language model, because the LangChain capture records them', async () => {
		await withModelUsageCapture(
			{ workflow: workflowWithOutputs(['ai_languageModel']), node, additionalData },
			request,
			async () => ({}),
		);

		expect(onResponse).not.toHaveBeenCalled();
	});

	it('resolves the node outputs only for a request that is a model call', async () => {
		vi.mocked(inspectRequest).mockReturnValue(undefined);
		await withModelUsageCapture({ workflow, node, additionalData }, request, async () => ({}));

		expect(getNodeType).not.toHaveBeenCalled();
	});

	it('resolves outputs that an expression defines before it skips a node', async () => {
		// The LangChain Code node names every connection type in its outputs expression.
		const expression = '={{ ["main", "ai_languageModel"].filter(...) }}';

		await withModelUsageCapture(
			{ workflow: workflowWithOutputs(expression, ['main']), node, additionalData },
			request,
			async () => ({}),
		);

		expect(onResponse).toHaveBeenCalled();
	});

	it('does not capture an evaluation run with mocked model responses', async () => {
		additionalData.evalLlmMockHandler = vi.fn();

		await withModelUsageCapture({ workflow, node, additionalData }, request, async () => ({}));

		expect(inspectRequest).not.toHaveBeenCalled();
	});

	it('does not fail the request when the inspector throws', async () => {
		onResponse.mockImplementation(() => {
			throw new Error('inspector failed');
		});

		await expect(
			withModelUsageCapture({ workflow, node, additionalData }, request, async () => ({ a: 1 })),
		).resolves.toEqual({ a: 1 });
	});

	it('still sends the request when the hook throws', async () => {
		vi.mocked(inspectRequest).mockImplementation(() => {
			throw new Error('hook failed');
		});
		const send = vi.fn(async () => ({ a: 1 }));

		await expect(
			withModelUsageCapture({ workflow, node, additionalData }, request, send),
		).resolves.toEqual({ a: 1 });
		expect(send).toHaveBeenCalledTimes(1);
	});

	it('passes a failed request on without showing it to the inspector', async () => {
		const failure = new Error('429');

		await expect(
			withModelUsageCapture({ workflow, node, additionalData }, request, async () => {
				throw failure;
			}),
		).rejects.toBe(failure);
		expect(onResponse).not.toHaveBeenCalled();
	});

	it('shows a call once when it sends through another helper', async () => {
		await withModelUsageCapture(
			{ workflow, node, additionalData },
			request,
			async () =>
				// OAuth signing sends through the `request` helper, which captures too.
				await withModelUsageCapture({ workflow, node, additionalData }, request, async () => ({})),
		);

		expect(inspectRequest).toHaveBeenCalledTimes(1);
		expect(onResponse).toHaveBeenCalledTimes(1);
	});
});

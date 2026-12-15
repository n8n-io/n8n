import type { INode, INodeType, IWorkflowExecuteAdditionalData, Workflow } from 'n8n-workflow';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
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
	const readsStream = vi.fn();
	const onStreamChunk = vi.fn();
	const onStreamEnd = vi.fn();
	let inspector: ModelUsageResponseInspector;
	let inspectRequest: NonNullable<ModelUsageHooks['inspectRequest']>;
	let additionalData: IWorkflowExecuteAdditionalData;

	beforeEach(() => {
		getNodeType.mockReset();
		workflow = workflowWithOutputs(['main']);
		for (const fn of [onResponse, readsStream, onStreamChunk, onStreamEnd]) fn.mockReset();
		readsStream.mockReturnValue(true);
		inspector = { onResponse, readsStream, onStreamChunk, onStreamEnd };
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

	const streamedResponse = (contentType: string, chunks: string[]) => ({
		body: Readable.from(chunks.map((chunk) => Buffer.from(chunk))),
		headers: { 'content-type': contentType },
		statusCode: 200,
	});

	it('hands each chunk of a stream that the inspector asks for to it, and keeps the content', async () => {
		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			request,
			async () => streamedResponse('text/event-stream; charset=utf-8', ['data: a\n', 'data: b\n']),
		);

		expect(await text(response.body)).toBe('data: a\ndata: b\n');
		expect(readsStream).toHaveBeenCalledWith('text/event-stream; charset=utf-8');
		expect(onStreamChunk.mock.calls.map(([chunk]) => String(chunk))).toEqual([
			'data: a\n',
			'data: b\n',
		]);
		expect(onStreamEnd).toHaveBeenCalledTimes(1);
		expect(onResponse).not.toHaveBeenCalled();
	});

	it('lets the inspector choose a provider stream type, such as the Bedrock event stream', async () => {
		readsStream.mockImplementation((contentType: string) =>
			contentType.startsWith('application/vnd.amazon.eventstream'),
		);

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			request,
			async () => streamedResponse('application/vnd.amazon.eventstream', ['frame']),
		);
		await text(response.body);

		expect(onStreamChunk).toHaveBeenCalledTimes(1);
	});

	it('keeps the original object of a stream that the inspector does not ask for, such as audio', async () => {
		readsStream.mockReturnValue(false);
		const sent = streamedResponse('audio/mpeg', ['audio']);
		const { body } = sent;

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			request,
			async () => sent,
		);

		expect(response.body).toBe(body);
		expect(readsStream).toHaveBeenCalledWith('audio/mpeg');
		expect(onStreamChunk).not.toHaveBeenCalled();
	});

	it('keeps the original stream when the inspector fails to choose', async () => {
		readsStream.mockImplementation(() => {
			throw new Error('inspector failed');
		});
		const sent = streamedResponse('text/event-stream', ['data: a\n']);
		const { body } = sent;

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			request,
			async () => sent,
		);

		expect(response.body).toBe(body);
	});

	it('keeps the stream content when the inspector throws on a chunk or at the end', async () => {
		onStreamChunk.mockImplementation(() => {
			throw new Error('inspector failed');
		});
		onStreamEnd.mockImplementation(() => {
			throw new Error('inspector failed');
		});

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			request,
			async () => streamedResponse('text/event-stream', ['data: a\n', 'data: b\n']),
		);

		expect(await text(response.body)).toBe('data: a\ndata: b\n');
	});

	it('passes an error of the source stream on to the consumer', async () => {
		const failure = new Error('connection reset');
		const source = new Readable({
			read() {
				this.push(Buffer.from('data: a\n'));
				this.destroy(failure);
			},
		});

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			request,
			async () => ({
				body: source,
				headers: { 'content-type': 'text/event-stream' },
				statusCode: 200,
			}),
		);

		await expect(text(response.body)).rejects.toBe(failure);
		expect(onStreamEnd).not.toHaveBeenCalled();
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

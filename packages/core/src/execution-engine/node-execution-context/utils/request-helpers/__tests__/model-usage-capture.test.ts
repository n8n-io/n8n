import type { INode, INodeType, IWorkflowExecuteAdditionalData, Workflow } from 'n8n-workflow';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { mock } from 'vitest-mock-extended';

import {
	markSimulatedResponse,
	type ModelUsageHooks,
	type ModelUsageResponseInspector,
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
		hidesErrorStatus: false,
	};
	const describeRequest = () => request;
	const usageBody = { usage: { prompt_tokens: 1 } };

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
			describeRequest,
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
				run: {
					mode: 'manual',
					runExecutionData: { manualData: { userId: 'user-1' } } as never,
				},
			},
			describeRequest,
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
			{ workflow, node, additionalData },
			describeRequest,
			async () => ({}),
			'openAiApi',
		);

		expect(inspectRequest).toHaveBeenCalledWith(
			expect.objectContaining({ credentialType: 'openAiApi' }),
		);
	});

	it('passes the body of a full response to the inspector', async () => {
		const body = { usage: { prompt_tokens: 1 } };

		await withModelUsageCapture({ workflow, node, additionalData }, describeRequest, async () => ({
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
			describeRequest,
			async () => stream,
		);

		expect(response).toBe(stream);
		expect(onResponse).not.toHaveBeenCalled();
	});

	const streamedResponse = (contentType: string, chunks: string[]) => ({
		body: Readable.from(
			chunks.map((chunk) => Buffer.from(chunk)),
			{ objectMode: false },
		),
		headers: { 'content-type': contentType },
		statusCode: 200,
	});

	it('hands each chunk of a stream that the inspector asks for to it, and keeps the stream', async () => {
		const sent = streamedResponse('text/event-stream; charset=utf-8', ['data: a\n', 'data: b\n']);
		const { body } = sent;

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			describeRequest,
			async () => sent,
		);

		// The same object, so the node keeps its fields, such as those of an IncomingMessage.
		expect(response.body).toBe(body);

		expect(await text(response.body)).toBe('data: a\ndata: b\n');
		expect(readsStream).toHaveBeenCalledWith('text/event-stream; charset=utf-8');
		expect(onStreamChunk.mock.calls.map(([chunk]) => String(chunk))).toEqual([
			'data: a\n',
			'data: b\n',
		]);
		expect(onStreamEnd).toHaveBeenCalledTimes(1);
		expect(onStreamEnd).toHaveBeenCalledWith(true);
		expect(onResponse).not.toHaveBeenCalled();
	});

	it('lets the inspector choose a provider stream type, such as the Bedrock event stream', async () => {
		readsStream.mockImplementation((contentType: string) =>
			contentType.startsWith('application/vnd.amazon.eventstream'),
		);

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			describeRequest,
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
			describeRequest,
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
			describeRequest,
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
			describeRequest,
			async () => streamedResponse('text/event-stream', ['data: a\n', 'data: b\n']),
		);

		expect(await text(response.body)).toBe('data: a\ndata: b\n');
	});

	it('passes an error of the source stream on to the consumer, and ends the stream for the inspector', async () => {
		const failure = new Error('connection reset');
		const source = new Readable({
			read() {
				this.push(Buffer.from('data: a\n'));
				this.destroy(failure);
			},
		});

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			describeRequest,
			async () => ({
				body: source,
				headers: { 'content-type': 'text/event-stream' },
				statusCode: 200,
			}),
		);

		await expect(text(response.body)).rejects.toBe(failure);
		expect(onStreamChunk).toHaveBeenCalledTimes(1);
		expect(onStreamEnd).toHaveBeenCalledTimes(1);
		expect(onStreamEnd).toHaveBeenCalledWith(false);
	});

	it('ends the stream for the inspector once when the consumer stops reading', async () => {
		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			describeRequest,
			async () => streamedResponse('text/event-stream', ['data: a\n', 'data: b\n']),
		);

		response.body.destroy();
		await new Promise((resolve) => setImmediate(resolve));

		expect(onStreamEnd).toHaveBeenCalledTimes(1);
		expect(onStreamEnd).toHaveBeenCalledWith(false);
	});

	it('shows the chunks that arrived before the response got to the capture', async () => {
		// The body of a small response often comes with the headers, before any code here runs.
		const body = new Readable({ read() {} });
		body.push(Buffer.from('{"usage":{"prompt_tokens":1}}'));
		body.push(null);

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			describeRequest,
			async () => ({ body, headers: { 'content-type': 'application/json' }, statusCode: 200 }),
		);

		expect(await text(response.body)).toBe('{"usage":{"prompt_tokens":1}}');
		expect(onStreamChunk.mock.calls.map(([chunk]) => String(chunk))).toEqual([
			'{"usage":{"prompt_tokens":1}}',
		]);
		expect(onStreamEnd).toHaveBeenCalledWith(true);
	});

	it('shows the chunks of a stream with an encoding as bytes, and keeps the text for the node', async () => {
		const body = Readable.from([Buffer.from('data: ä\n')], { objectMode: false });
		body.setEncoding('utf8');

		const response = await withModelUsageCapture(
			{ workflow, node, additionalData },
			describeRequest,
			async () => ({ body, headers: { 'content-type': 'text/event-stream' }, statusCode: 200 }),
		);
		const read: unknown[] = [];
		for await (const chunk of response.body) read.push(chunk);

		expect(read).toEqual(['data: ä\n']);
		expect(onStreamChunk).toHaveBeenCalledWith(Buffer.from('data: ä\n'));
	});

	it('leaves an object-mode stream alone', async () => {
		const body = Readable.from([{ chunk: 1 }]);

		await withModelUsageCapture({ workflow, node, additionalData }, describeRequest, async () => ({
			body,
			headers: { 'content-type': 'text/event-stream' },
			statusCode: 200,
		}));
		await text(body).catch(() => {});

		expect(readsStream).not.toHaveBeenCalled();
		expect(onStreamChunk).not.toHaveBeenCalled();
	});

	it('shows a parsed body that has body and statusCode fields as it is', async () => {
		const parsed = { body: 'text', statusCode: 200, usage: { prompt_tokens: 1 } };

		await withModelUsageCapture(
			{ workflow, node, additionalData },
			describeRequest,
			async () => parsed,
		);

		expect(onResponse).toHaveBeenCalledWith(parsed);
	});

	it('does not read the request without the model usage hook', async () => {
		const describe = vi.fn(describeRequest);

		await withModelUsageCapture(
			{ workflow, node, additionalData: mock<IWorkflowExecuteAdditionalData>() },
			describe,
			async () => ({}),
		);

		expect(describe).not.toHaveBeenCalled();
	});

	it('still sends the request when the request cannot be read', async () => {
		const send = vi.fn(async () => ({ a: 1 }));

		await expect(
			withModelUsageCapture(
				{ workflow, node, additionalData },
				() => {
					throw new TypeError('url.replace is not a function');
				},
				send,
			),
		).resolves.toEqual({ a: 1 });
		expect(inspectRequest).not.toHaveBeenCalled();
	});

	it('does not capture a request that gets an error status as a normal response, without the status', async () => {
		await withModelUsageCapture(
			{ workflow, node, additionalData },
			() => ({ ...request, hidesErrorStatus: true }),
			async () => ({ error: { message: 'Rate limit reached' } }),
		);

		expect(inspectRequest).not.toHaveBeenCalled();
	});

	it('does not show an error status that the node asked to get', async () => {
		await withModelUsageCapture({ workflow, node, additionalData }, describeRequest, async () => ({
			body: { error: { message: 'Rate limit reached' } },
			headers: { 'content-type': 'application/json' },
			statusCode: 429,
		}));

		expect(onResponse).not.toHaveBeenCalled();
	});

	it('shows a model call that the node makes after the first one settled, for example from a stream listener', async () => {
		let followUp: Promise<unknown> | undefined;

		await withModelUsageCapture({ workflow, node, additionalData }, describeRequest, async () => {
			// Runs later, in the async context of this request.
			followUp = new Promise((resolve) =>
				setTimeout(
					() =>
						resolve(
							withModelUsageCapture(
								{ workflow, node, additionalData },
								describeRequest,
								async () => ({}),
							),
						),
					5,
				),
			);
			return {};
		});
		await followUp;

		expect(inspectRequest).toHaveBeenCalledTimes(2);
	});

	it('skips nodes that output a language model, because the LangChain capture records them', async () => {
		await withModelUsageCapture(
			{ workflow: workflowWithOutputs(['ai_languageModel']), node, additionalData },
			describeRequest,
			async () => ({}),
		);

		expect(onResponse).not.toHaveBeenCalled();
	});

	it('resolves the node outputs only for a request that is a model call', async () => {
		vi.mocked(inspectRequest).mockReturnValue(undefined);
		await withModelUsageCapture(
			{ workflow, node, additionalData },
			describeRequest,
			async () => ({}),
		);

		expect(getNodeType).not.toHaveBeenCalled();
	});

	it('resolves outputs that an expression defines before it skips a node', async () => {
		// The LangChain Code node names every connection type in its outputs expression.
		const expression = '={{ ["main", "ai_languageModel"].filter(...) }}';

		await withModelUsageCapture(
			{ workflow: workflowWithOutputs(expression, ['main']), node, additionalData },
			describeRequest,
			async () => ({}),
		);

		expect(onResponse).toHaveBeenCalled();
	});

	it('does not show an answer of an eval mock or a request guard', async () => {
		await withModelUsageCapture({ workflow, node, additionalData }, describeRequest, async () => {
			// What the eval mock and the request guard do when they answer in place of the provider.
			markSimulatedResponse();
			return usageBody;
		});

		expect(onResponse).not.toHaveBeenCalled();
	});

	it('shows a real model call in a run that has an eval mock', async () => {
		additionalData.evalLlmMockHandler = vi.fn();

		await withModelUsageCapture(
			{ workflow, node, additionalData },
			describeRequest,
			async () => usageBody,
		);

		expect(onResponse).toHaveBeenCalledWith(usageBody);
	});

	it('does not fail the request when the inspector throws', async () => {
		onResponse.mockImplementation(() => {
			throw new Error('inspector failed');
		});

		await expect(
			withModelUsageCapture({ workflow, node, additionalData }, describeRequest, async () => ({
				a: 1,
			})),
		).resolves.toEqual({ a: 1 });
	});

	it('still sends the request when the hook throws', async () => {
		vi.mocked(inspectRequest).mockImplementation(() => {
			throw new Error('hook failed');
		});
		const send = vi.fn(async () => ({ a: 1 }));

		await expect(
			withModelUsageCapture({ workflow, node, additionalData }, describeRequest, send),
		).resolves.toEqual({ a: 1 });
		expect(send).toHaveBeenCalledTimes(1);
	});

	it('passes a failed request on without showing it to the inspector', async () => {
		const failure = new Error('429');

		await expect(
			withModelUsageCapture({ workflow, node, additionalData }, describeRequest, async () => {
				throw failure;
			}),
		).rejects.toBe(failure);
		expect(onResponse).not.toHaveBeenCalled();
	});

	it('shows a call once when it sends through another helper', async () => {
		await withModelUsageCapture(
			{ workflow, node, additionalData },
			describeRequest,
			async () =>
				// OAuth signing sends through the `request` helper, which captures too.
				await withModelUsageCapture(
					{ workflow, node, additionalData },
					describeRequest,
					async () => ({}),
				),
		);

		expect(inspectRequest).toHaveBeenCalledTimes(1);
		expect(onResponse).toHaveBeenCalledTimes(1);
	});
});

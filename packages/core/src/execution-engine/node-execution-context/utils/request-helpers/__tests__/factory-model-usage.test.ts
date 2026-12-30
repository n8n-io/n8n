import type {
	IAllExecuteFunctions,
	INode,
	INodeType,
	IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type {
	ModelUsageHooks,
	ModelUsageRequest,
	ModelUsageResponseInspector,
} from '@/execution-engine/model-usage-context';

import { httpRequestWithAuthentication, requestWithAuthentication } from '../authentication';
import { getRequestHelperFunctions } from '../factory';
import { proxyRequestToAxios } from '../legacy-request-adapter';
import { addModelUsageCapture, requestUrl } from '../model-usage-capture';
import { requestOAuth1, requestOAuth2 } from '../oauth';
import { sendHttpRequest } from '../outbound-request';

vi.mock('../outbound-request', () => ({ sendHttpRequest: vi.fn() }));
vi.mock('../legacy-request-adapter', () => ({ proxyRequestToAxios: vi.fn() }));
vi.mock('../model-usage-capture', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../model-usage-capture')>();
	return { ...actual, addModelUsageCapture: vi.fn(actual.addModelUsageCapture) };
});
vi.mock('../oauth', async (importOriginal) => ({
	...(await importOriginal<typeof import('../oauth')>()),
	requestOAuth1: vi.fn(),
	requestOAuth2: vi.fn(),
}));
vi.mock('../authentication', () => ({
	httpRequestWithAuthentication: vi.fn(),
	requestWithAuthentication: vi.fn(),
}));

describe('request helpers with the model usage hook', () => {
	const node = mock<INode>({
		name: 'HTTP Request',
		type: 'n8n-nodes-base.httpRequest',
		credentials: { openAiApi: { id: '1', name: 'OpenAI' } },
	});
	const workflow = mock<Workflow>({
		id: 'wf-1',
		nodeTypes: {
			getByNameAndVersion: () => mock<INodeType>({ description: { outputs: ['main'] } as never }),
		},
	});
	const body = { model: 'gpt-x', messages: [] };
	const usage = { usage: { prompt_tokens: 1 } };
	const onResponse = vi.fn();
	const inspectRequest = vi.fn<NonNullable<ModelUsageHooks['inspectRequest']>>();
	const thisArg = mock<IAllExecuteFunctions>();

	/** `null` sends without the model usage hook. */
	function helpers(
		hooks: ModelUsageHooks | null = { inspectRequest },
		evalLlmMockHandler?: IWorkflowExecuteAdditionalData['evalLlmMockHandler'],
	) {
		const additionalData = mock<IWorkflowExecuteAdditionalData>({
			executionId: 'exec-1',
			rootExecutionMode: undefined,
			evalLlmMockHandler,
			'model-usage': hooks ?? undefined,
		});
		return getRequestHelperFunctions(workflow, node, additionalData, null, [], 'manual');
	}

	/** The request that the helper showed to the hook. */
	const shownRequest = (): ModelUsageRequest => inspectRequest.mock.calls[0][0];

	beforeEach(() => {
		vi.clearAllMocks();
		const inspector: ModelUsageResponseInspector = {
			onResponse,
			readsStream: () => false,
			onStreamChunk: () => {},
			onStreamEnd: () => {},
		};
		inspectRequest.mockReturnValue(inspector);
	});

	it('shows an httpRequest call with its full URL, method, body and execution mode', async () => {
		vi.mocked(sendHttpRequest).mockResolvedValue(usage);

		await helpers().httpRequest({
			baseURL: 'https://my-resource.openai.azure.com/',
			url: '/openai/deployments/gpt-x/chat/completions',
			method: 'POST',
			body,
		});

		expect(shownRequest().url).toBe(
			'https://my-resource.openai.azure.com/openai/deployments/gpt-x/chat/completions',
		);
		expect(shownRequest().method).toBe('POST');
		expect(shownRequest().requestBody).toBe(body);
		expect(shownRequest().context.executionMode).toBe('manual');
		expect(onResponse).toHaveBeenCalledWith(usage);
	});

	it('shows an httpRequestWithAuthentication call with the credential type it signs with', async () => {
		vi.mocked(httpRequestWithAuthentication).mockResolvedValue(usage);

		await helpers().httpRequestWithAuthentication.call(thisArg, 'openAiApi', {
			url: 'https://api.openai.com/v1/chat/completions',
			method: 'POST',
			body,
		});

		expect(shownRequest().url).toBe('https://api.openai.com/v1/chat/completions');
		expect(shownRequest().credentialType).toBe('openAiApi');
		expect(onResponse).toHaveBeenCalledWith(usage);
	});

	it('shows a legacy request call with its URI', async () => {
		vi.mocked(proxyRequestToAxios).mockResolvedValue(usage);

		await helpers().request({
			uri: 'https://api.moonshot.ai/v1/chat/completions',
			method: 'POST',
			body,
		});

		expect(shownRequest().url).toBe('https://api.moonshot.ai/v1/chat/completions');
		expect(shownRequest().method).toBe('POST');
		expect(shownRequest().requestBody).toBe(body);
		expect(onResponse).toHaveBeenCalledWith(usage);
	});

	it('shows a legacy request call that gives the URI as a string and the base URL as an option', async () => {
		vi.mocked(proxyRequestToAxios).mockResolvedValue(usage);

		await helpers().request('v1/messages', {
			baseURL: 'https://api.anthropic.com',
			method: 'POST',
			body,
		});

		expect(shownRequest().url).toBe('https://api.anthropic.com/v1/messages');
		expect(shownRequest().requestBody).toBe(body);
	});

	it('shows a requestWithAuthentication call with the credential type it signs with', async () => {
		vi.mocked(requestWithAuthentication).mockResolvedValue(usage);

		await helpers().requestWithAuthentication.call(thisArg, 'anthropicApi', {
			uri: 'https://api.anthropic.com/v1/messages',
			method: 'POST',
			body,
		});

		expect(shownRequest().url).toBe('https://api.anthropic.com/v1/messages');
		expect(shownRequest().credentialType).toBe('anthropicApi');
		expect(onResponse).toHaveBeenCalledWith(usage);
	});

	it('sends a request with a URL object, with or without the hook', async () => {
		vi.mocked(sendHttpRequest).mockResolvedValue(usage);
		// A Code node can pass a URL object where the type says string.
		const requestOptions = {
			url: new URL('https://api.openai.com/v1/chat/completions') as unknown as string,
			method: 'POST' as const,
			body,
		};

		await expect(helpers(null).httpRequest(requestOptions)).resolves.toBe(usage);
		await expect(helpers().httpRequest(requestOptions)).resolves.toBe(usage);

		expect(sendHttpRequest).toHaveBeenCalledTimes(2);
		expect(shownRequest().url).toBe('https://api.openai.com/v1/chat/completions');
	});

	it('shows a requestOAuth1 call with the credential type it signs with', async () => {
		vi.mocked(requestOAuth1).mockResolvedValue(usage);

		await helpers().requestOAuth1.call(thisArg, 'llmProviderOAuth1Api', {
			uri: 'https://api.example.com/v1/chat/completions',
			method: 'POST',
			body,
		});

		expect(shownRequest().url).toBe('https://api.example.com/v1/chat/completions');
		expect(shownRequest().credentialType).toBe('llmProviderOAuth1Api');
		expect(onResponse).toHaveBeenCalledWith(usage);
	});

	it('captures a request that ignores error statuses only when the node gets the status', async () => {
		vi.mocked(sendHttpRequest).mockResolvedValue(usage);
		vi.mocked(proxyRequestToAxios).mockResolvedValue(usage);
		const url = 'https://api.openai.com/v1/chat/completions';

		await helpers().httpRequest({ url, body, ignoreHttpStatusErrors: true });
		await helpers().request({ uri: url, body, simple: false });
		expect(inspectRequest).not.toHaveBeenCalled();

		await helpers().httpRequest({
			url,
			body,
			ignoreHttpStatusErrors: true,
			returnFullResponse: true,
		});
		await helpers().request({ uri: url, body, simple: false, resolveWithFullResponse: true });
		expect(inspectRequest).toHaveBeenCalledTimes(2);
	});

	it('shows a requestOAuth2 call with the credential type it signs with', async () => {
		vi.mocked(requestOAuth2).mockResolvedValue(usage);

		await helpers().requestOAuth2.call(thisArg, 'azureOpenAiOAuth2Api', {
			uri: 'https://my-resource.openai.azure.com/openai/deployments/gpt-x/chat/completions',
			method: 'POST',
			body,
		});

		expect(shownRequest().credentialType).toBe('azureOpenAiOAuth2Api');
		expect(onResponse).toHaveBeenCalledWith(usage);
	});

	it('does not show the answer of an eval mock, and shows a real call that it does not mock', async () => {
		const mockHandler = vi
			.fn()
			.mockResolvedValueOnce({ statusCode: 200, headers: {}, body: usage });
		vi.mocked(sendHttpRequest).mockResolvedValue(usage);
		const evalHelpers = helpers({ inspectRequest }, mockHandler);
		const requestOptions = { url: 'https://api.openai.com/v1/chat/completions', body };

		await evalHelpers.httpRequest(requestOptions);
		expect(onResponse).not.toHaveBeenCalled();

		await evalHelpers.httpRequest(requestOptions);
		expect(onResponse).toHaveBeenCalledWith(usage);
	});

	it('adds no capture to the helpers without the hook', () => {
		helpers(null);
		expect(addModelUsageCapture).not.toHaveBeenCalled();

		helpers();
		expect(addModelUsageCapture).toHaveBeenCalledTimes(1);
	});
});

describe('requestUrl', () => {
	it.each([
		['https://api.openai.com/v1/x', undefined, 'https://api.openai.com/v1/x'],
		['https://api.openai.com/v1/x', 'https://other.example.com', 'https://api.openai.com/v1/x'],
		['/v1/x', 'https://api.example.com/', 'https://api.example.com/v1/x'],
		['v1/x', 'https://api.example.com/base', 'https://api.example.com/base/v1/x'],
		['', 'https://api.example.com', 'https://api.example.com'],
		['//api.openai.com/v1/x', 'https://api.example.com', '//api.openai.com/v1/x'],
		[
			'https://generativelanguage.googleapis.com/v1/x?key=secret',
			undefined,
			'https://generativelanguage.googleapis.com/v1/x',
		],
		['/v1/x?api-version=1#part', 'https://api.example.com', 'https://api.example.com/v1/x'],
		['https://user:secret@proxy.example.com/v1/x', undefined, 'https://proxy.example.com/v1/x'],
		['/v1/x', 'https://user:secret@proxy.example.com', 'https://proxy.example.com/v1/x'],
		['https://user:p@ss@proxy.example.com/v1/a@b', undefined, 'https://proxy.example.com/v1/a@b'],
	])('joins %j to the base URL %j as %j', (url, baseURL, expected) => {
		expect(requestUrl(url, baseURL)).toBe(expected);
	});
});

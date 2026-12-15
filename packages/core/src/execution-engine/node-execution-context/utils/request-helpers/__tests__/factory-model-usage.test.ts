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
import { requestUrl } from '../model-usage-capture';
import { sendHttpRequest } from '../outbound-request';

vi.mock('../outbound-request', () => ({ sendHttpRequest: vi.fn() }));
vi.mock('../legacy-request-adapter', () => ({ proxyRequestToAxios: vi.fn() }));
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

	function helpers() {
		const additionalData = mock<IWorkflowExecuteAdditionalData>({
			executionId: 'exec-1',
			rootExecutionMode: undefined,
			evalLlmMockHandler: undefined,
			'model-usage': { inspectRequest },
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
});

describe('requestUrl', () => {
	it.each([
		['https://api.openai.com/v1/x', undefined, 'https://api.openai.com/v1/x'],
		['https://api.openai.com/v1/x', 'https://other.example.com', 'https://api.openai.com/v1/x'],
		['/v1/x', 'https://api.example.com/', 'https://api.example.com/v1/x'],
		['v1/x', 'https://api.example.com/base', 'https://api.example.com/base/v1/x'],
		['', 'https://api.example.com', 'https://api.example.com'],
	])('joins %j to the base URL %j as %j', (url, baseURL, expected) => {
		expect(requestUrl(url, baseURL)).toBe(expected);
	});
});

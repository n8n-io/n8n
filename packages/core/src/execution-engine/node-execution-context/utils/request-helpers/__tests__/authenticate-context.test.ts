import { GlobalConfig } from '@n8n/config';
import { OutboundHttp } from '@n8n/backend-network';
import { Container } from '@n8n/di';
import type {
	IAllExecuteFunctions,
	ICredentialAuthenticateContext,
	IHttpRequestOptions,
	INode,
	IRunExecutionData,
	IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { getRequestHelperFunctions } from '../factory';

describe('authenticate context', () => {
	const workflow = mock<Workflow>({ id: 'wf-1' });
	const node: INode = {
		id: 'node-1',
		name: 'Slack',
		type: 'n8n-nodes-base.slack',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: {
			slackApi: { id: 'slack-1', name: 'Slack' },
			platformGatewayApi: { id: 'gateway-1', name: 'Platform gateway' },
		},
	};
	const runExecutionData = {
		resultData: { runData: {} },
		executionData: { runtimeData: { version: 1, establishedAt: 0, parentExecutionId: 'parent-1' } },
	} as unknown as IRunExecutionData;

	function setup(contextRunExecutionData: IRunExecutionData | null = runExecutionData) {
		const request = vi.fn().mockResolvedValue({ ok: true });
		Container.set(
			OutboundHttp,
			mock<OutboundHttp>({ requests: () => ({ request, requestLegacy: request }) as never }),
		);
		const additionalData =
			mockDeep<IWorkflowExecuteAdditionalData>() as IWorkflowExecuteAdditionalData;
		additionalData.evalLlmMockHandler = undefined;
		additionalData.otel = undefined;
		additionalData.credentialsHelper.getParentTypes = vi.fn(() => []);
		const preAuthentication = vi.fn(
			async (
				_helpers: unknown,
				_data: unknown,
				_type: string,
				_node: INode,
				_expired: boolean,
			): Promise<object | undefined> => undefined,
		);
		additionalData.credentialsHelper.preAuthentication = preAuthentication as never;
		const authenticate = vi.fn(
			async (
				_data: unknown,
				_type: string,
				options: IHttpRequestOptions,
				_workflow?: Workflow,
				_node?: INode,
				_context?: ICredentialAuthenticateContext,
			) => options,
		);
		additionalData.credentialsHelper.authenticate = authenticate as never;
		const getRuntimeCredential = vi.fn().mockResolvedValue('caller-token');
		const setRuntimeCredential = vi.fn().mockResolvedValue(undefined);
		additionalData.getRuntimeCredential = getRuntimeCredential;
		additionalData.setRuntimeCredential = setRuntimeCredential;

		const executeFunctions = Object.assign(
			mock<IAllExecuteFunctions>({
				getCredentials: vi.fn().mockResolvedValue({}),
				getExecutionId: () => 'exec-1',
			}),
			{ runExecutionData: contextRunExecutionData },
		);
		const helpers = getRequestHelperFunctions(workflow, node, additionalData);

		const sendRequest = async (credentialsType: string) => {
			await helpers.httpRequestWithAuthentication.call(executeFunctions, credentialsType, {
				url: 'https://slack.com/api/chat.postMessage',
			});
			const context = authenticate.mock.calls[0][5];
			if (!context) throw new Error('authenticate got no context');
			return context;
		};

		return {
			sendRequest,
			helpers,
			executeFunctions,
			request,
			authenticate,
			preAuthentication,
			getRuntimeCredential,
			setRuntimeCredential,
		};
	}

	afterEach(() => {
		Container.get(GlobalConfig).credentials.typeOverride = '';
		Container.reset();
	});

	it('gives the override type the IDs and read and write access to runtime credentials', async () => {
		Container.get(GlobalConfig).credentials.typeOverride = 'platformGatewayApi';
		const { sendRequest, getRuntimeCredential, setRuntimeCredential } = setup();

		const context = await sendRequest('slackApi');

		expect(context).toMatchObject({
			workflowId: 'wf-1',
			nodeId: 'node-1',
			nodeType: 'n8n-nodes-base.slack',
			executionId: 'exec-1',
			parentExecutionId: 'parent-1',
		});
		await expect(context.getRuntimeCredential('workflow_token')).resolves.toBe('caller-token');
		expect(getRuntimeCredential).toHaveBeenCalledWith(runExecutionData, 'workflow_token');

		await context.setRuntimeCredential?.('workflow_token', 'exchanged-token');
		expect(setRuntimeCredential).toHaveBeenCalledWith(
			runExecutionData,
			'workflow_token',
			'exchanged-token',
		);
	});

	it.each(['httpRequestWithAuthentication', 'requestWithAuthentication'] as const)(
		'gives the retry after a credential refresh the same context (%s)',
		async (helperName) => {
			Container.get(GlobalConfig).credentials.typeOverride = 'platformGatewayApi';
			const {
				helpers,
				executeFunctions,
				request,
				authenticate,
				preAuthentication,
				getRuntimeCredential,
				setRuntimeCredential,
			} = setup();
			request.mockRejectedValueOnce(
				Object.assign(new Error('Unauthorized'), { response: { status: 401 } }),
			);
			preAuthentication.mockImplementation(async (_helpers, _data, _type, _node, expired) =>
				expired ? { accessToken: 'fresh-token' } : undefined,
			);

			await helpers[helperName].call(executeFunctions, 'platformGatewayApi', {
				url: 'https://slack.com/api/chat.postMessage',
				uri: 'https://slack.com/api/chat.postMessage',
				method: 'GET',
			} as never);

			expect(preAuthentication.mock.calls.map((call) => call[4])).toEqual([false, true]);
			expect(authenticate).toHaveBeenCalledTimes(2);
			const retryContext = authenticate.mock.calls[1][5];
			expect(retryContext).toMatchObject({
				workflowId: 'wf-1',
				nodeId: 'node-1',
				nodeType: 'n8n-nodes-base.slack',
				executionId: 'exec-1',
				parentExecutionId: 'parent-1',
			});
			await expect(retryContext?.getRuntimeCredential('workflow_token')).resolves.toBe(
				'caller-token',
			);
			expect(getRuntimeCredential).toHaveBeenCalledWith(runExecutionData, 'workflow_token');
			await retryContext?.setRuntimeCredential?.('workflow_token', 'refreshed-token');
			expect(setRuntimeCredential).toHaveBeenCalledWith(
				runExecutionData,
				'workflow_token',
				'refreshed-token',
			);
		},
	);

	it('gives other types read access only', async () => {
		const { sendRequest } = setup();

		const context = await sendRequest('slackApi');

		await expect(context.getRuntimeCredential('workflow_token')).resolves.toBe('caller-token');
		expect(context.setRuntimeCredential).toBeUndefined();
	});

	it('reads and writes nothing when the request is not part of an execution', async () => {
		Container.get(GlobalConfig).credentials.typeOverride = 'platformGatewayApi';
		const { sendRequest, getRuntimeCredential, setRuntimeCredential } = setup(null);

		const context = await sendRequest('slackApi');

		await expect(context.getRuntimeCredential('workflow_token')).resolves.toBeUndefined();
		await context.setRuntimeCredential?.('workflow_token', 'exchanged-token');
		expect(getRuntimeCredential).not.toHaveBeenCalled();
		expect(setRuntimeCredential).not.toHaveBeenCalled();
	});
});

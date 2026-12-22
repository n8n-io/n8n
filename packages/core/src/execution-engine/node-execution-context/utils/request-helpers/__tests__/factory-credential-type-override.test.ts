import { GlobalConfig } from '@n8n/config';
import { OutboundHttp } from '@n8n/backend-network';
import { Container } from '@n8n/di';
import type {
	IAllExecuteFunctions,
	IHttpRequestOptions,
	INode,
	IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { getRequestHelperFunctions } from '../factory';

describe('request helpers in override mode', () => {
	const workflow = mock<Workflow>();
	const node: INode = {
		id: '1',
		name: 'Slack',
		type: 'n8n-nodes-base.slack',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: { platformGatewayApi: { id: 'gateway-1', name: 'Platform gateway' } },
	};

	function setup() {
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
		additionalData.credentialsHelper.preAuthentication = vi.fn(async () => undefined);
		const authenticate = vi.fn(
			async (_data: unknown, _type: string, options: IHttpRequestOptions) => options,
		);
		additionalData.credentialsHelper.authenticate = authenticate as never;
		const getCredentials = vi.fn().mockResolvedValue({ notice: '' });
		const context = mock<IAllExecuteFunctions>({ getCredentials });
		return {
			helpers: getRequestHelperFunctions(workflow, node, additionalData),
			context,
			getCredentials,
			authenticate,
		};
	}

	beforeEach(() => {
		Container.get(GlobalConfig).credentials.typeOverride = 'platformGatewayApi';
	});

	afterEach(() => {
		Container.get(GlobalConfig).credentials.typeOverride = '';
		Container.reset();
	});

	it("authenticates with the override type, not the node's own type", async () => {
		const { helpers, context, getCredentials, authenticate } = setup();

		await helpers.httpRequestWithAuthentication.call(context, 'slackApi', {
			url: 'https://slack.com/api/chat.postMessage',
		});

		expect(getCredentials).toHaveBeenCalledWith('platformGatewayApi');
		expect(authenticate.mock.calls[0][1]).toBe('platformGatewayApi');
	});

	it('routes OAuth2 requests through the override type', async () => {
		const { helpers, context, authenticate } = setup();

		// oxlint-disable-next-line typescript/no-deprecated
		await helpers.requestOAuth2.call(context, 'googleSheetsOAuth2Api', {
			uri: 'https://sheets.googleapis.com/v4/spreadsheets/1',
		});

		expect(authenticate.mock.calls[0][1]).toBe('platformGatewayApi');
	});

	it('asks the eval mock once for an OAuth2 request with an override', async () => {
		const { context } = setup();
		const evalLlmMockHandler = vi.fn(async () => undefined);
		const additionalData =
			mockDeep<IWorkflowExecuteAdditionalData>() as IWorkflowExecuteAdditionalData;
		additionalData.otel = undefined;
		additionalData.evalLlmMockHandler = evalLlmMockHandler;
		additionalData.credentialsHelper.getParentTypes = vi.fn(() => []);
		additionalData.credentialsHelper.preAuthentication = vi.fn(async () => undefined);
		additionalData.credentialsHelper.authenticate = vi.fn(
			async (_data: unknown, _type: string, options: IHttpRequestOptions) => options,
		) as never;
		const evalHelpers = getRequestHelperFunctions(workflow, node, additionalData);

		// oxlint-disable-next-line typescript/no-deprecated
		await evalHelpers.requestOAuth2.call(context, 'googleSheetsOAuth2Api', {
			uri: 'https://sheets.googleapis.com/v4/spreadsheets/1',
		});

		expect(evalLlmMockHandler).toHaveBeenCalledTimes(1);
	});

	it("uses the node's own type when override mode is off", async () => {
		Container.get(GlobalConfig).credentials.typeOverride = '';
		const { helpers, context, authenticate } = setup();

		await helpers.httpRequestWithAuthentication.call(context, 'slackApi', {
			url: 'https://slack.com/api/chat.postMessage',
		});

		expect(authenticate.mock.calls[0][1]).toBe('slackApi');
	});
});

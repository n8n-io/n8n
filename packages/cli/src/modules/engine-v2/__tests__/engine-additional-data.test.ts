import type { SsrfProtectionService } from '@n8n/backend-network';
import type { CodeExecutionBackend, EventService, UrlService } from '@n8n/backend-services';
import type { GlobalConfig, SsrfProtectionConfig } from '@n8n/config';
import { UnimplementedError } from '@n8n/engine';
import type {
	DataTableProxyProvider,
	EnvProviderState,
	ICredentialsHelper,
	IExecuteFunctions,
	INode,
	IRunExecutionData,
	Workflow,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { EngineAdditionalDataBuilder } from '../engine-additional-data';

describe('EngineAdditionalDataBuilder', () => {
	const urlService = mock<UrlService>({
		getWebhookBaseUrl: () => 'http://n8n.test/',
		getTestWebhookBaseUrl: () => 'http://n8n.test-test/',
		getInstanceBaseUrl: () => 'http://n8n.test',
	});
	const globalConfig = mock<GlobalConfig>({
		endpoints: {
			rest: 'rest',
			form: 'form',
			formWaiting: 'form-waiting',
			formTest: 'form-test',
			webhook: 'webhook',
			webhookWaiting: 'webhook-waiting',
			webhookTest: 'webhook-test',
			mcp: 'mcp',
			mcpTest: 'mcp-test',
		} as GlobalConfig['endpoints'],
	});
	const eventService = mock<EventService>();
	const credentialsHelper = mock<ICredentialsHelper>();
	const dataTableProxyProvider = mock<DataTableProxyProvider>();
	const ssrfProtectionService = mock<SsrfProtectionService>();
	const codeExecutionBackend = mock<CodeExecutionBackend>();

	const context = {
		executionId: 'exec-1',
		workflowId: 'wf-1',
		mode: 'manual' as const,
		userId: 'user-1',
		projectId: 'project-1',
	};

	const build = ({ ssrfEnabled = false } = {}) =>
		new EngineAdditionalDataBuilder(
			urlService,
			globalConfig,
			eventService,
			mock<SsrfProtectionConfig>({ enabled: ssrfEnabled }),
			ssrfProtectionService,
			codeExecutionBackend,
		).build(context, credentialsHelper, dataTableProxyProvider);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('tags the data with the ids of the step', () => {
		expect(build()).toMatchObject({
			executionId: 'exec-1',
			workflowId: 'wf-1',
			userId: 'user-1',
			projectId: 'project-1',
			currentNodeExecutionIndex: 0,
		});
	});

	it('builds every URL from config, so no control plane lookup is needed', () => {
		expect(build()).toMatchObject({
			restApiUrl: 'http://n8n.test/rest',
			instanceBaseUrl: 'http://n8n.test/',
			formBaseUrl: 'http://n8n.test/form',
			formWaitingBaseUrl: 'http://n8n.test/form-waiting',
			formTestBaseUrl: 'http://n8n.test-test/form-test',
			webhookBaseUrl: 'http://n8n.test/webhook',
			webhookWaitingBaseUrl: 'http://n8n.test/webhook-waiting',
			webhookTestBaseUrl: 'http://n8n.test-test/webhook-test',
			mcpBaseUrl: 'http://n8n.test/mcp',
			mcpTestBaseUrl: 'http://n8n.test-test/mcp-test',
		});
	});

	it('uses the credentials helper it is given', () => {
		expect(build().credentialsHelper).toBe(credentialsHelper);
	});

	it('exposes the data table provider under the key the node helpers read', () => {
		expect(build()['data-table']).toEqual({ dataTableProxyProvider });
	});

	it('reports direct external secret access as unsupported', () => {
		const secrets = build().externalSecretsProxy;
		expect(() => secrets.hasProvider('vault')).toThrow(UnimplementedError);
		expect(() => secrets.hasSecret('vault', 'key')).toThrow(UnimplementedError);
		expect(() => secrets.getSecret('vault', 'key')).toThrow(UnimplementedError);
		expect(() => secrets.listProviders()).toThrow(UnimplementedError);
		expect(() => secrets.listSecrets('vault')).toThrow(UnimplementedError);
	});

	it.each(['someName', 'constructor', 'toString', '__proto__'])(
		'fails on a $vars read of %s instead of resolving a prototype value',
		(name) => {
			expect(() => build().variables[name]).toThrow(UnimplementedError);
		},
	);

	it('enumerates $vars as empty, so the task broker can serialize the data for a runner', () => {
		const { variables } = build();

		expect(Object.keys(variables)).toEqual([]);
		expect({ ...variables }).toEqual({});
		expect(JSON.stringify(variables)).toBe('{}');
	});

	it('attaches the SSRF bridge when protection is enabled', () => {
		expect(build({ ssrfEnabled: true }).ssrfBridge).toBe(ssrfProtectionService);
	});

	it('attaches no SSRF bridge when protection is disabled', () => {
		expect(build().ssrfBridge).toBeUndefined();
	});

	it('forwards AI events to the event service', () => {
		build().logAiEvent('ai-messages-retrieved-from-memory', {
			msg: 'hi',
			workflowName: 'test',
			executionId: 'exec-1',
			nodeName: 'Code',
		});

		expect(eventService.emit).toHaveBeenCalledWith(
			'ai-messages-retrieved-from-memory',
			expect.objectContaining({ msg: 'hi' }),
		);
	});

	describe('code tasks', () => {
		it('constructs without a code execution backend, but refuses to build the data of a step', () => {
			const builder = new EngineAdditionalDataBuilder(
				urlService,
				globalConfig,
				eventService,
				mock<SsrfProtectionConfig>(),
				ssrfProtectionService,
				undefined as unknown as CodeExecutionBackend,
			);

			expect(() => builder.build(context, credentialsHelper, dataTableProxyProvider)).toThrow(
				'Code execution backend is not set',
			);
		});

		it('asks the code execution backend whether it can run the task type', () => {
			codeExecutionBackend.getStatus.mockReturnValue({ available: true });

			expect(build().getRunnerStatus?.('python')).toEqual({ available: true });
			expect(codeExecutionBackend.getStatus).toHaveBeenCalledWith('python');
		});

		it('hands a code task to the code execution backend with the execution context unchanged', async () => {
			codeExecutionBackend.runTask.mockResolvedValue({ ok: true, result: [] });
			const data = build();
			const executeFunctions = mock<IExecuteFunctions>();
			const node = mock<INode>();
			const workflow = mock<Workflow>();
			const runExecutionData = mock<IRunExecutionData>();
			const envProviderState = mock<EnvProviderState>();

			const result = await data.startRunnerTask(
				data,
				'javascript',
				{},
				executeFunctions,
				{ main: [] },
				node,
				workflow,
				runExecutionData,
				0,
				0,
				'Code',
				[],
				{},
				'manual',
				envProviderState,
			);

			expect(result).toEqual({ ok: true, result: [] });
			expect(codeExecutionBackend.runTask).toHaveBeenCalledExactlyOnceWith({
				additionalData: data,
				taskType: 'javascript',
				settings: {},
				executeFunctions,
				inputData: { main: [] },
				node,
				workflow,
				runExecutionData,
				runIndex: 0,
				itemIndex: 0,
				activeNodeName: 'Code',
				connectionInputData: [],
				siblingParameters: {},
				mode: 'manual',
				envProviderState,
				executeData: undefined,
			});
		});
	});

	it('reads no run data of another execution, so paired items fall back to index matching', async () => {
		await expect(build().getRunExecutionData('sub-1')).resolves.toBeUndefined();
	});

	describe('control plane capabilities', () => {
		it.each([
			['executeWorkflow', 'Sub-workflows'],
			['executeAgent', 'Agents'],
			['listAgents', 'Agents'],
			['getRuntimeCredential', 'Runtime credentials'],
			['setRuntimeCredential', 'Runtime credentials'],
		] as const)('%s rejects and names the feature', async (method, feature) => {
			const data = build() as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;

			const error = await data[method]().catch((e: unknown) => e);

			expect(error).toBeInstanceOf(UnimplementedError);
			expect((error as Error).message).toContain(feature);
		});

		it('setExecutionStatus throws and names the feature', () => {
			expect(() => build().setExecutionStatus?.('running')).toThrow(UnimplementedError);
		});
	});
});

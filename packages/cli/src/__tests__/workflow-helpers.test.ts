import { MAX_PINNED_DATA_SIZE, MAX_WORKFLOW_SIZE, MAX_EXPECTED_REQUEST_SIZE } from '@n8n/api-types';
import { mockInstance } from '@n8n/backend-test-utils';
import type { CredentialsEntity, IExecutionResponse, Project, Variables } from '@n8n/db';
import { CredentialsRepository } from '@n8n/db';
import { GROUP_DESCRIPTION_MAX_LENGTH, STICKY_NODE_TYPE } from 'n8n-workflow';
import type {
	DynamicCredentialsUsage,
	IExecutionContext,
	ExecutionError,
	INode,
	INodeCredentialsDetails,
	INodeType,
	IRun,
	ITaskData,
	IWorkflowBase,
	IWorkflowSettings,
	RelatedExecution,
} from 'n8n-workflow';

import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import { NodeTypes } from '@/node-types';
import { OwnershipService } from '@/services/ownership.service';
import {
	cacheCredentialNames,
	getLastExecutedNodeData,
	getLastExecutedNodeRuns,
	getVariables,
	preserveInputOverride,
	removeDefaultValues,
	replaceInvalidCredentials,
	resolveNodeWebhookIds,
	shouldRestartParentExecution,
	updateParentExecutionWithChildResults,
	validatePinDataSize,
	validateWorkflowNodeGroups,
	validateWorkflowStructure,
	sanitizeNodeGroupDescriptions,
	WorkflowStructureBadRequestError,
} from '@/workflow-helpers';
import { BadRequestError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

describe('workflow-helpers', () => {
	const ownershipService = mockInstance(OwnershipService);
	ownershipService.getWorkflowProjectCached.mockResolvedValue(
		mock<Project>({ id: '1', name: 'project' }),
	);

	beforeAll(() => {
		mockInstance(VariablesService, {
			async getAllCached() {
				// Project VAR2 is listed before its global twin so resolution must
				// be order-independent: the project value still has to win.
				return [
					{ id: '1', key: 'VAR1', value: 'value1' },
					{
						id: '3',
						key: 'VAR2',
						value: 'value1Project',
						project: { id: '1', name: 'project1' } as Project,
					},
					{ id: '2', key: 'VAR2', value: 'value2' },
					{
						id: '4',
						key: 'VAR4',
						value: 'value4',
						project: { id: '1', name: 'project1' } as Project,
					},
					{
						id: '5',
						key: 'VAR5',
						value: 'value5',
						project: { id: '2', name: 'project2' } as Project,
					},
				] as Variables[];
			},
		});
	});

	describe('resolveNodeWebhookIds', () => {
		it('assigns a distinct ID to each node with a webhook', () => {
			const types = mock<NodeTypes>();
			types.getByNameAndVersion.mockImplementation((_, version) =>
				mock<INodeType>({
					description: {
						webhooks: version === 1 ? [{ httpMethod: 'GET', path: '', name: 'default' }] : [],
					},
				}),
			);
			const nodes = [1, 1, 2].map((typeVersion) =>
				mock<INode>({ type: 'trigger', typeVersion, webhookId: undefined }),
			);

			resolveNodeWebhookIds(mock<IWorkflowBase>({ nodes }), types);

			expect(nodes[0].webhookId).toEqual(expect.any(String));
			expect(nodes[1].webhookId).toEqual(expect.any(String));
			expect(nodes[1].webhookId).not.toBe(nodes[0].webhookId);
			expect(nodes[2].webhookId).toBeUndefined();
		});
	});

	describe('getVariables', () => {
		it('should return all variables as key-value pairs if no parameters are given', async () => {
			const variables = await getVariables();
			expect(variables).toEqual({ VAR1: 'value1', VAR2: 'value2' });
		});

		it('should return global and project variables if projectId is given', async () => {
			const variables = await getVariables(undefined, '1');
			expect(variables).toEqual({ VAR1: 'value1', VAR2: 'value1Project', VAR4: 'value4' });
		});

		it('should return global and project variables if workflowId is given', async () => {
			const variables = await getVariables('1');
			expect(variables).toEqual({ VAR1: 'value1', VAR2: 'value1Project', VAR4: 'value4' });
		});

		it('should prioritize passed of projectId over workflowId', async () => {
			const variables = await getVariables('1', '2');
			expect(variables).toEqual({ VAR1: 'value1', VAR2: 'value2', VAR5: 'value5' });
		});

		it('should let a project variable override a same-key global regardless of order', async () => {
			const variables = await getVariables(undefined, '1');
			expect(variables.VAR2).toBe('value1Project');
		});

		it('should reject when the owning project cannot be resolved', async () => {
			ownershipService.getWorkflowProjectCached.mockRejectedValueOnce(new Error('not found'));

			await expect(getVariables('1')).rejects.toThrow('not found');
		});
	});
});

describe('shouldRestartParentExecution', () => {
	it('should return false when parentExecution is undefined', () => {
		expect(shouldRestartParentExecution(undefined)).toBe(false);
	});

	it('should return false when shouldResume is explicitly false', () => {
		const parentExecution = {
			executionId: 'parent-exec-id',
			workflowId: 'parent-workflow-id',
			shouldResume: false,
		};
		expect(shouldRestartParentExecution(parentExecution)).toBe(false);
	});

	it('should return true when shouldResume is undefined', () => {
		const parentExecution = {
			executionId: 'parent-exec-id',
			workflowId: 'parent-workflow-id',
			shouldResume: undefined,
		};
		expect(shouldRestartParentExecution(parentExecution)).toBe(true);
	});

	it('should return true when shouldResume is true', () => {
		const parentExecution = {
			executionId: 'parent-exec-id',
			workflowId: 'parent-workflow-id',
			shouldResume: true,
		};
		expect(shouldRestartParentExecution(parentExecution)).toBe(true);
	});
});

describe('preserveInputOverride', () => {
	const makeEntry = (overrides: Partial<ITaskData> = {}): ITaskData => ({
		startTime: 100,
		executionTime: 50,
		executionIndex: 1,
		source: [],
		...overrides,
	});

	it('should throw when the array is empty', () => {
		expect(() => preserveInputOverride([])).toThrow();
	});

	it('should pop the entry and leave the array empty when there is no inputOverride', () => {
		const runDataArray: ITaskData[] = [makeEntry()];
		preserveInputOverride(runDataArray);
		expect(runDataArray).toHaveLength(0);
	});

	it('should replace the entry with a zeroed placeholder when inputOverride is present', () => {
		const inputOverride = { main: [[{ json: { key: 'value' } }]] };
		const runDataArray: ITaskData[] = [makeEntry({ inputOverride })];
		preserveInputOverride(runDataArray);
		expect(runDataArray).toHaveLength(1);
		expect(runDataArray[0]).toEqual({
			startTime: 0,
			executionTime: 0,
			executionIndex: 0,
			source: [],
			inputOverride,
		});
	});

	it('should carry source from the original entry over to the placeholder', () => {
		const source = [{ previousNode: 'NodeA', previousNodeOutput: 0 }];
		const inputOverride = { main: [[{ json: {} }]] };
		const runDataArray: ITaskData[] = [makeEntry({ source, inputOverride })];
		preserveInputOverride(runDataArray);
		expect(runDataArray[0].source).toBe(source);
	});

	it('should not include data or other original fields in the placeholder', () => {
		const inputOverride = { main: [[{ json: {} }]] };
		const data = { main: [[{ json: { result: 'something' } }]] };
		const runDataArray: ITaskData[] = [makeEntry({ inputOverride, data, executionTime: 999 })];
		preserveInputOverride(runDataArray);
		expect(runDataArray[0]).not.toHaveProperty('data');
		expect(runDataArray[0].executionTime).toBe(0);
	});

	it('should only affect the last entry when inputOverride is present', () => {
		const inputOverride = { main: [[{ json: {} }]] };
		const first = makeEntry({ executionIndex: 0 });
		const second = makeEntry({ executionIndex: 1 });
		const last = makeEntry({ executionIndex: 2, inputOverride });
		const runDataArray: ITaskData[] = [first, second, last];
		preserveInputOverride(runDataArray);
		expect(runDataArray).toHaveLength(3);
		expect(runDataArray[0]).toBe(first);
		expect(runDataArray[1]).toBe(second);
		expect(runDataArray[2].inputOverride).toBe(inputOverride);
		expect(runDataArray[2].startTime).toBe(0);
	});

	it('should remove only the last entry when no inputOverride and earlier entries remain', () => {
		const first = makeEntry({ executionIndex: 0 });
		const runDataArray: ITaskData[] = [first, makeEntry({ executionIndex: 1 })];
		preserveInputOverride(runDataArray);
		expect(runDataArray).toHaveLength(1);
		expect(runDataArray[0]).toBe(first);
	});
});

describe('replaceInvalidCredentials', () => {
	const credentialsRepository = mockInstance(CredentialsRepository);

	afterEach(() => vi.clearAllMocks());

	it('loads names together and only reuses a match on both ID and type', async () => {
		credentialsRepository.findNamesAndTypesByIds.mockResolvedValueOnce([
			{ id: 'one', name: 'Current', type: 'httpHeaderAuth' },
			{ id: 'two', name: 'Second', type: 'httpBasicAuth' },
		]);
		const workflow = makeWorkflow({
			httpHeaderAuth: { id: 'one', name: 'Old' },
			httpBasicAuth: { id: 'one', name: 'Old' },
		});
		credentialsRepository.findOneBy.mockResolvedValueOnce(null);
		credentialsRepository.findByNameAndTypeInProject.mockResolvedValueOnce([]);

		const cache = new Map<string, INodeCredentialsDetails>();
		await cacheCredentialNames(['one', 'two'], cache);
		await replaceInvalidCredentials(workflow, 'project-1', cache);

		expect(credentialsRepository.findNamesAndTypesByIds).toHaveBeenCalledExactlyOnceWith([
			'one',
			'two',
		]);
		expect(credentialsRepository.findOneBy).toHaveBeenCalledExactlyOnceWith({
			id: 'one',
			type: 'httpBasicAuth',
		});
		expect(workflow.nodes[0].credentials).toEqual({
			httpHeaderAuth: { id: 'one', name: 'Current' },
			httpBasicAuth: { id: 'one', name: 'Old' },
		});
	});

	function makeWorkflow(
		credentials: Record<string, { id: string | null; name: string; __aiGatewayFallback?: boolean }>,
	) {
		return {
			nodes: [
				{
					id: 'node-1',
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					position: [0, 0] as [number, number],
					parameters: {},
					credentials,
				},
			],
			connections: {},
		} as unknown as IWorkflowBase;
	}

	it('should keep the backup choice of each node when a credential name resolves from the cache', async () => {
		credentialsRepository.findByNameAndTypeInProject.mockResolvedValueOnce([
			{ id: 'cred-1', name: 'My Cred' } as CredentialsEntity,
		]);

		const workflow = makeWorkflow({
			openAiApi: { id: null, name: 'My Cred', __aiGatewayFallback: true },
		});
		workflow.nodes.push({
			...workflow.nodes[0],
			id: 'node-2',
			name: 'HTTP Request 2',
			credentials: { openAiApi: { id: null, name: 'My Cred' } },
		});
		await replaceInvalidCredentials(workflow, 'project-1');

		expect(credentialsRepository.findByNameAndTypeInProject).toHaveBeenCalledTimes(1);
		expect(workflow.nodes[0].credentials!.openAiApi).toEqual({
			id: 'cred-1',
			name: 'My Cred',
			__aiGatewayFallback: true,
		});
		expect(workflow.nodes[1].credentials!.openAiApi).toEqual({ id: 'cred-1', name: 'My Cred' });
	});

	it('should keep the Gateway credits backup choice when the credential ID resolves', async () => {
		credentialsRepository.findOneBy.mockResolvedValueOnce({
			id: 'cred-1',
			name: 'Renamed Cred',
		} as CredentialsEntity);

		const workflow = makeWorkflow({
			openAiApi: { id: 'cred-1', name: 'My Cred', __aiGatewayFallback: true },
		});
		await replaceInvalidCredentials(workflow, 'project-1');

		expect(workflow.nodes[0].credentials!.openAiApi).toEqual({
			id: 'cred-1',
			name: 'Renamed Cred',
			__aiGatewayFallback: true,
		});
	});

	it('should not copy the Gateway credits backup choice from a cached reference', async () => {
		credentialsRepository.findOneBy.mockResolvedValueOnce({
			id: 'cred-1',
			name: 'My Cred',
		} as CredentialsEntity);

		const workflow = makeWorkflow({
			openAiApi: { id: 'cred-1', name: 'My Cred', __aiGatewayFallback: true },
		});
		workflow.nodes.push({
			...workflow.nodes[0],
			id: 'node-2',
			name: 'Second',
			credentials: { openAiApi: { id: 'cred-1', name: 'My Cred' } },
		});
		await replaceInvalidCredentials(workflow, 'project-1');

		expect(workflow.nodes[0].credentials!.openAiApi).toEqual({
			id: 'cred-1',
			name: 'My Cred',
			__aiGatewayFallback: true,
		});
		expect(workflow.nodes[1].credentials!.openAiApi).toEqual({ id: 'cred-1', name: 'My Cred' });
	});

	it('should resolve credentials by name scoped to the given project', async () => {
		const cred = { id: 'cred-1', name: 'My Cred' } as CredentialsEntity;
		credentialsRepository.findByNameAndTypeInProject.mockResolvedValueOnce([cred]);

		const workflow = makeWorkflow({ httpHeaderAuth: { id: null, name: 'My Cred' } });
		await replaceInvalidCredentials(workflow, 'project-1');

		expect(credentialsRepository.findByNameAndTypeInProject).toHaveBeenCalledWith(
			'My Cred',
			'httpHeaderAuth',
			'project-1',
		);
		expect(workflow.nodes[0].credentials!.httpHeaderAuth).toEqual({
			id: 'cred-1',
			name: 'My Cred',
		});
	});

	it('should not resolve when no matching credential exists in the project', async () => {
		credentialsRepository.findByNameAndTypeInProject.mockResolvedValueOnce([]);

		const workflow = makeWorkflow({ httpHeaderAuth: { id: null, name: 'Unknown' } });
		await replaceInvalidCredentials(workflow, 'project-1');

		expect(workflow.nodes[0].credentials!.httpHeaderAuth).toEqual({
			id: null,
			name: 'Unknown',
		});
	});

	it('should not resolve when multiple credentials match in the project', async () => {
		const cred1 = { id: 'cred-1', name: 'Dup' } as CredentialsEntity;
		const cred2 = { id: 'cred-2', name: 'Dup' } as CredentialsEntity;
		credentialsRepository.findByNameAndTypeInProject.mockResolvedValueOnce([cred1, cred2]);

		const workflow = makeWorkflow({ httpHeaderAuth: { id: null, name: 'Dup' } });
		await replaceInvalidCredentials(workflow, 'project-1');

		expect(workflow.nodes[0].credentials!.httpHeaderAuth).toEqual({
			id: null,
			name: 'Dup',
		});
	});

	it('should fall back to name lookup within project when credential ID is not found', async () => {
		const cred = { id: 'cred-new', name: 'My Cred' } as CredentialsEntity;
		credentialsRepository.findOneBy.mockResolvedValueOnce(null);
		credentialsRepository.findByNameAndTypeInProject.mockResolvedValueOnce([cred]);

		const workflow = makeWorkflow({
			httpHeaderAuth: { id: 'cred-deleted', name: 'My Cred' },
		});
		await replaceInvalidCredentials(workflow, 'project-1');

		expect(credentialsRepository.findByNameAndTypeInProject).toHaveBeenCalledWith(
			'My Cred',
			'httpHeaderAuth',
			'project-1',
		);
		expect(workflow.nodes[0].credentials!.httpHeaderAuth).toEqual({
			id: 'cred-new',
			name: 'My Cred',
		});
	});

	it('should keep a reference that a package import leaves unresolved, without a name lookup', async () => {
		credentialsRepository.findOneBy.mockResolvedValue(null);
		credentialsRepository.findByNameAndTypeInProject.mockResolvedValue([
			{ id: 'cred-same-name', name: 'My Cred' } as CredentialsEntity,
		]);
		const authored = { id: 'cred-unresolved', name: 'My Cred' };
		const cache = new Map<string, INodeCredentialsDetails>();
		const unresolvedIds = new Set(['cred-unresolved']);

		const first = makeWorkflow({ httpHeaderAuth: { ...authored } });
		const second = makeWorkflow({ httpHeaderAuth: { ...authored } });
		await replaceInvalidCredentials(first, 'project-1', cache, unresolvedIds);
		await replaceInvalidCredentials(second, 'project-1', cache, unresolvedIds);

		expect(first.nodes[0].credentials!.httpHeaderAuth).toEqual(authored);
		expect(second.nodes[0].credentials!.httpHeaderAuth).toEqual(authored);
		expect(credentialsRepository.findByNameAndTypeInProject).not.toHaveBeenCalled();
		expect(credentialsRepository.findOneBy).toHaveBeenCalledTimes(1);
	});

	it('should take the stored name of an unresolved id when a credential has the id', async () => {
		credentialsRepository.findOneBy.mockResolvedValue({
			id: 'cred-1',
			name: 'Stored name',
		} as CredentialsEntity);

		const workflow = makeWorkflow({ httpHeaderAuth: { id: 'cred-1', name: 'My Cred' } });
		await replaceInvalidCredentials(workflow, 'project-1', new Map(), new Set(['cred-1']));

		expect(workflow.nodes[0].credentials!.httpHeaderAuth).toEqual({
			id: 'cred-1',
			name: 'Stored name',
		});
	});

	it('should reuse a shared credential cache across workflows', async () => {
		const credential = { id: 'cred-1', name: 'My Cred' } as CredentialsEntity;
		credentialsRepository.findOneBy.mockResolvedValue(credential);
		const cache = new Map<string, INodeCredentialsDetails>();
		const firstWorkflow = makeWorkflow({
			httpHeaderAuth: { id: 'cred-1', name: 'My Cred' },
		});
		const secondWorkflow = makeWorkflow({
			httpHeaderAuth: { id: 'cred-1', name: 'My Cred' },
		});

		await replaceInvalidCredentials(firstWorkflow, 'project-1', cache);
		await replaceInvalidCredentials(secondWorkflow, 'project-1', cache);

		expect(credentialsRepository.findOneBy).toHaveBeenCalledTimes(1);
		expect(firstWorkflow.nodes[0].credentials!.httpHeaderAuth).not.toBe(
			secondWorkflow.nodes[0].credentials!.httpHeaderAuth,
		);
	});

	it('should cache a name fallback for the stale credential id and name', async () => {
		const credential = { id: 'cred-new', name: 'My Cred' } as CredentialsEntity;
		credentialsRepository.findOneBy.mockResolvedValue(null);
		credentialsRepository.findByNameAndTypeInProject.mockResolvedValue([credential]);
		const cache = new Map<string, INodeCredentialsDetails>();

		for (let index = 0; index < 2; index++) {
			await replaceInvalidCredentials(
				makeWorkflow({ httpHeaderAuth: { id: 'cred-stale', name: 'My Cred' } }),
				'project-1',
				cache,
			);
		}

		expect(credentialsRepository.findOneBy).toHaveBeenCalledTimes(1);
		expect(credentialsRepository.findByNameAndTypeInProject).toHaveBeenCalledTimes(1);
	});

	it('should resolve the same stale credential id independently when names differ', async () => {
		credentialsRepository.findOneBy.mockResolvedValue(null);
		credentialsRepository.findByNameAndTypeInProject
			.mockResolvedValueOnce([{ id: 'resolved-First', name: 'First' } as CredentialsEntity])
			.mockResolvedValueOnce([{ id: 'resolved-Second', name: 'Second' } as CredentialsEntity]);
		const cache = new Map<string, INodeCredentialsDetails>();
		const firstWorkflow = makeWorkflow({
			httpHeaderAuth: { id: 'cred-stale', name: 'First' },
		});
		const secondWorkflow = makeWorkflow({
			httpHeaderAuth: { id: 'cred-stale', name: 'Second' },
		});

		await replaceInvalidCredentials(firstWorkflow, 'project-1', cache);
		await replaceInvalidCredentials(secondWorkflow, 'project-1', cache);

		expect(firstWorkflow.nodes[0].credentials!.httpHeaderAuth).toEqual({
			id: 'resolved-First',
			name: 'First',
		});
		expect(secondWorkflow.nodes[0].credentials!.httpHeaderAuth).toEqual({
			id: 'resolved-Second',
			name: 'Second',
		});
	});

	it('should skip credential types that resolve to object internal keys', async () => {
		// JSON.parse keeps `__proto__` as an own enumerable key, unlike an object literal.
		const credentials = JSON.parse(
			'{"__proto__":{"id":"injected","name":"injected"},"constructor":{"id":"injected","name":"injected"}}',
		) as Record<string, { id: string; name: string }>;
		const workflow = makeWorkflow(credentials);

		await replaceInvalidCredentials(workflow, 'project-1');

		expect(credentialsRepository.findOneBy).not.toHaveBeenCalled();
		expect(credentialsRepository.findByNameAndTypeInProject).not.toHaveBeenCalled();
		expect(({} as Record<string, unknown>).id).toBeUndefined();
		expect(({} as Record<string, unknown>).injected).toBeUndefined();
	});
});

describe('removeDefaultValues', () => {
	const DEFAULT_EXECUTION_TIMEOUT = 3600;
	const DEFAULT = 'DEFAULT';

	it('should remove errorWorkflow when set to DEFAULT', () => {
		const settings: IWorkflowSettings = {
			errorWorkflow: DEFAULT,
			timezone: 'America/New_York',
		};
		const result = removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(result).toEqual({
			timezone: 'America/New_York',
		});
	});

	it('should remove all keys set to DEFAULT', () => {
		const settings: IWorkflowSettings = {
			errorWorkflow: DEFAULT,
			timezone: DEFAULT,
			saveDataErrorExecution: DEFAULT,
			saveDataSuccessExecution: DEFAULT,
			saveManualExecutions: DEFAULT,
			saveExecutionProgress: DEFAULT,
			callerPolicy: 'workflowsFromSameOwner',
		};
		const result = removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(result).toEqual({
			callerPolicy: 'workflowsFromSameOwner',
		});
	});

	it('should remove executionTimeout when it matches default', () => {
		const settings: IWorkflowSettings = {
			executionTimeout: 3600,
			timezone: 'America/New_York',
		};
		const result = removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(result).toEqual({
			timezone: 'America/New_York',
		});
	});

	it('should keep executionTimeout when it differs from default', () => {
		const settings: IWorkflowSettings = {
			executionTimeout: 7200,
			timezone: 'America/New_York',
		};
		const result = removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(result).toEqual({
			executionTimeout: 7200,
			timezone: 'America/New_York',
		});
	});

	it('should keep non-DEFAULT values', () => {
		const settings: IWorkflowSettings = {
			errorWorkflow: 'some-workflow-id',
			timezone: 'America/New_York',
			saveDataErrorExecution: 'all',
		};
		const result = removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(result).toEqual({
			errorWorkflow: 'some-workflow-id',
			timezone: 'America/New_York',
			saveDataErrorExecution: 'all',
		});
	});

	it('should remove credentialResolverId when empty string', () => {
		const settings: IWorkflowSettings = {
			credentialResolverId: '',
			timezone: 'America/New_York',
		};
		const result = removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(result).toEqual({
			timezone: 'America/New_York',
		});
	});

	it('should remove credentialResolverId when undefined', () => {
		const settings: IWorkflowSettings = {
			credentialResolverId: undefined,
			timezone: 'America/New_York',
		};
		const result = removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(result).not.toHaveProperty('credentialResolverId');
	});

	it('should keep credentialResolverId when set to a valid ID', () => {
		const settings: IWorkflowSettings = {
			credentialResolverId: 'resolver-id-123',
			timezone: 'America/New_York',
		};
		const result = removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(result).toEqual({
			credentialResolverId: 'resolver-id-123',
			timezone: 'America/New_York',
		});
	});

	it('should remove redactCallerExecutions when true', () => {
		const settings: IWorkflowSettings = {
			redactCallerExecutions: true,
			timezone: 'America/New_York',
		};
		const result = removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(result).toEqual({
			timezone: 'America/New_York',
		});
	});

	it('should keep redactCallerExecutions when false', () => {
		const settings: IWorkflowSettings = {
			redactCallerExecutions: false,
			timezone: 'America/New_York',
		};
		const result = removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(result).toEqual({
			redactCallerExecutions: false,
			timezone: 'America/New_York',
		});
	});

	it('should not mutate the original settings object', () => {
		const settings = {
			errorWorkflow: DEFAULT,
			timezone: 'America/New_York',
			executionTimeout: 3600,
		};
		const originalSettings = { ...settings };
		removeDefaultValues(settings, DEFAULT_EXECUTION_TIMEOUT);
		expect(settings).toEqual(originalSettings);
	});
});

describe('validateWorkflowStructure', () => {
	it('returns silently when the workflow is structurally valid', () => {
		expect(() =>
			validateWorkflowStructure({
				nodes: [
					{
						id: 'n1',
						name: 'Manual',
						type: 'n8n-nodes-base.manualTrigger',
						position: [0, 0],
						parameters: {},
					} as never,
				],
				connections: {},
			}),
		).not.toThrow();
	});

	it('throws WorkflowStructureBadRequestError carrying the Zod issues', () => {
		let caught: unknown;
		try {
			validateWorkflowStructure({
				nodes: [
					{
						id: 'n1',
						name: 'Bad',
						type: 'n8n-nodes-base.manualTrigger',
						position: [0, 0],
						parameters: null,
					} as never,
				],
				connections: {},
			});
		} catch (error) {
			caught = error;
		}

		expect(caught).toBeInstanceOf(WorkflowStructureBadRequestError);
		// Subclass of BadRequestError so existing HTTP handlers still see a 400.
		expect(caught).toBeInstanceOf(BadRequestError);
		const structured = caught as WorkflowStructureBadRequestError;
		expect(structured.message).toContain('Workflow structure is invalid.');
		expect(structured.message).toContain('nodes[0].parameters');
		expect(structured.issues.length).toBeGreaterThan(0);
		expect(structured.issues[0]).toMatchObject({
			path: ['nodes', 0, 'parameters'],
			code: 'invalid_type',
		});
	});
});

// Shared by both node-group suites: the connection fixtures below key off the
// `Node <id>` naming, so the two must stay defined together.
const makeNode = (id: string) =>
	({ id, name: `Node ${id}`, type: 'test', position: [0, 0], parameters: {} }) as never;
const regularNodeType = { group: ['transform'] } as never;
// Two nodes connected n1 → n2 form a groupable chain.
const connectedNodes = [makeNode('n1'), makeNode('n2')];
const chainConnections = {
	'Node n1': { main: [[{ node: 'Node n2', type: 'main', index: 0 }]] },
} as never;

describe('validateWorkflowNodeGroups', () => {
	it('should pass when nodeGroups is undefined', () => {
		expect(() =>
			validateWorkflowNodeGroups({ nodes: [makeNode('n1')], nodeGroups: undefined }, null),
		).not.toThrow();
	});

	it('should pass when nodeGroups is empty', () => {
		expect(() =>
			validateWorkflowNodeGroups({ nodes: [makeNode('n1')], nodeGroups: [] }, null),
		).not.toThrow();
	});

	it('should pass when all nodeIds reference existing nodes', () => {
		expect(() =>
			validateWorkflowNodeGroups(
				{
					nodes: [makeNode('n1'), makeNode('n2')],
					nodeGroups: [{ id: 'g1', name: 'Group 1', nodeIds: ['n1', 'n2'] }],
				},
				null,
			),
		).not.toThrow();
	});

	it('should throw when a nodeId does not reference an existing node', () => {
		expect(() =>
			validateWorkflowNodeGroups(
				{
					nodes: [makeNode('n1')],
					nodeGroups: [{ id: 'g1', name: 'My Group', nodeIds: ['n1', 'n999'] }],
				},
				null,
			),
		).toThrow('Group "My Group" references node ID "n999" that does not exist in the workflow.');
	});

	it('should throw for the first invalid nodeId found', () => {
		expect(() =>
			validateWorkflowNodeGroups(
				{
					nodes: [],
					nodeGroups: [{ id: 'g1', name: 'Empty Group', nodeIds: ['bad1', 'bad2'] }],
				},
				null,
			),
		).toThrow('Group "Empty Group" references node ID "bad1"');
	});

	it('should throw when a group has no members', () => {
		expect(() =>
			validateWorkflowNodeGroups(
				{
					nodes: [makeNode('n1')],
					nodeGroups: [{ id: 'g1', name: 'My Group', nodeIds: [] }],
				},
				null,
			),
		).toThrow('Group "My Group" has no members.');
	});

	it('should throw when a node belongs to multiple groups', () => {
		expect(() =>
			validateWorkflowNodeGroups(
				{
					nodes: [makeNode('n1'), makeNode('n2')],
					nodeGroups: [
						{ id: 'g1', name: 'Group A', nodeIds: ['n1'] },
						{ id: 'g2', name: 'Group B', nodeIds: ['n1', 'n2'] },
					],
				},
				null,
			),
		).toThrow('Node "Node n1" belongs to multiple groups: "Group A" and "Group B".');
	});

	it('should throw when group names are not unique', () => {
		expect(() =>
			validateWorkflowNodeGroups(
				{
					nodes: [makeNode('n1')],
					nodeGroups: [
						{ id: 'g1', name: 'Duplicate', nodeIds: ['n1'] },
						{ id: 'g2', name: 'Duplicate', nodeIds: [] },
					],
				},
				null,
			),
		).toThrow('Duplicate node group name "Duplicate".');
	});

	it('should throw when group ids are not unique', () => {
		expect(() =>
			validateWorkflowNodeGroups(
				{
					nodes: [makeNode('n1'), makeNode('n2')],
					nodeGroups: [
						{ id: 'dup', name: 'Group A', nodeIds: ['n1'] },
						{ id: 'dup', name: 'Group B', nodeIds: ['n2'] },
					],
				},
				null,
			),
		).toThrow('Duplicate node group ID "dup".');
	});

	describe('full validation', () => {
		const triggerType = { group: ['trigger'] } as never;
		const regularType = regularNodeType;
		const connections = chainConnections;

		it('passes for a valid connected group', () => {
			expect(() =>
				validateWorkflowNodeGroups(
					{
						nodes: connectedNodes,
						connections,
						nodeGroups: [{ id: 'g1', name: 'Chain', nodeIds: ['n1', 'n2'] }],
					},
					() => regularType,
				),
			).not.toThrow();
		});

		it('rejects a group that contains a trigger node', () => {
			expect(() =>
				validateWorkflowNodeGroups(
					{
						nodes: [makeNode('n1')],
						connections: {},
						nodeGroups: [{ id: 'g1', name: 'Has trigger', nodeIds: ['n1'] }],
					},
					() => triggerType,
				),
			).toThrow('Node group "Has trigger" cannot contain trigger nodes');
		});

		it('does not run full checks when getNodeType is null (basic-only)', () => {
			// Same trigger-in-group that fails under full validation passes under basic-only.
			expect(() =>
				validateWorkflowNodeGroups(
					{
						nodes: [makeNode('n1')],
						connections: {},
						nodeGroups: [{ id: 'g1', name: 'Has trigger', nodeIds: ['n1'] }],
					},
					null,
				),
			).not.toThrow();
		});

		describe('sticky notes', () => {
			const makeStickyNode = (id: string) =>
				({
					id,
					name: `Sticky ${id}`,
					type: STICKY_NODE_TYPE,
					position: [0, 0],
					parameters: {},
				}) as never;
			const stickyType = { name: STICKY_NODE_TYPE, group: ['input'] } as never;
			const getNodeType = (node: { type: string }) =>
				node.type === STICKY_NODE_TYPE ? stickyType : regularType;

			it('passes for a group containing a sticky alongside a connected chain', () => {
				expect(() =>
					validateWorkflowNodeGroups(
						{
							nodes: [...connectedNodes, makeStickyNode('s1')],
							connections,
							nodeGroups: [{ id: 'g1', name: 'Chain', nodeIds: ['n1', 'n2', 's1'] }],
						},
						getNodeType,
					),
				).not.toThrow();
			});

			it('passes for a sticky-only group', () => {
				// Groups can degenerate to sticky-only when their last connectable
				// node is deleted; such groups must keep saving.
				expect(() =>
					validateWorkflowNodeGroups(
						{
							nodes: [makeStickyNode('s1'), makeStickyNode('s2')],
							connections: {},
							nodeGroups: [{ id: 'g1', name: 'Notes', nodeIds: ['s1', 's2'] }],
						},
						getNodeType,
					),
				).not.toThrow();
			});

			it('still rejects disconnected connectable nodes when a sticky is present', () => {
				expect(() =>
					validateWorkflowNodeGroups(
						{
							nodes: [makeNode('n1'), makeNode('n2'), makeStickyNode('s1')],
							connections: {},
							nodeGroups: [{ id: 'g1', name: 'Disconnected', nodeIds: ['n1', 'n2', 's1'] }],
						},
						getNodeType,
					),
				).toThrow(
					'Node group "Disconnected" must form a single connected subgraph with a single entry and exit (no path from "Node n1" to "Node n2").',
				);
			});
		});
	});
});

describe('sanitizeNodeGroupDescriptions', () => {
	it('returns no warnings and leaves descriptions within the cap untouched', () => {
		const workflow = {
			nodeGroups: [{ id: 'g1', name: 'Group 1', nodeIds: [], description: 'short' }],
		};
		expect(sanitizeNodeGroupDescriptions(workflow)).toEqual([]);
		expect(workflow.nodeGroups[0].description).toBe('short');
	});

	it('truncates an over-cap description and returns a warning', () => {
		const workflow = {
			nodeGroups: [
				{
					id: 'g1',
					name: 'Group 1',
					nodeIds: [],
					description: 'a'.repeat(GROUP_DESCRIPTION_MAX_LENGTH + 10),
				},
			],
		};
		const warnings = sanitizeNodeGroupDescriptions(workflow);

		expect(workflow.nodeGroups[0].description).toHaveLength(GROUP_DESCRIPTION_MAX_LENGTH);
		expect(warnings).toEqual([
			`Group "Group 1" description exceeded ${GROUP_DESCRIPTION_MAX_LENGTH} characters and was truncated.`,
		]);
	});

	it.each([
		['a number', 123],
		['an object', { a: 1 }],
		['an array', Array.from({ length: GROUP_DESCRIPTION_MAX_LENGTH + 10 }, (_, i) => i)],
	])('removes a non-string description (%s) and returns a warning', (_label, description) => {
		const workflow = {
			nodeGroups: [{ id: 'g1', name: 'Group 1', nodeIds: [], description: description as never }],
		};
		const warnings = sanitizeNodeGroupDescriptions(workflow);

		expect(workflow.nodeGroups[0].description).toBeUndefined();
		expect(warnings).toEqual(['Group "Group 1" description was not plain text and was removed.']);
	});

	it('handles missing nodeGroups and groups without a description', () => {
		expect(sanitizeNodeGroupDescriptions({ nodeGroups: undefined })).toEqual([]);
		expect(
			sanitizeNodeGroupDescriptions({ nodeGroups: [{ id: 'g1', name: 'G', nodeIds: [] }] }),
		).toEqual([]);
	});
});

describe('validatePinDataSize', () => {
	const baseWorkflow: IWorkflowBase = {
		id: '1',
		name: 'Test',
		nodes: [],
		connections: {},
		active: false,
		isArchived: false,
		activeVersionId: null,
		createdAt: new Date(),
		updatedAt: new Date(),
	};

	it('should pass when pinData is undefined', () => {
		expect(() => validatePinDataSize(baseWorkflow)).not.toThrow();
	});

	it('should pass when pinData is not set', () => {
		expect(() => validatePinDataSize({ ...baseWorkflow, pinData: undefined })).not.toThrow();
	});

	it('should pass when pinData is small', () => {
		expect(() =>
			validatePinDataSize({
				...baseWorkflow,
				pinData: { myNode: [{ json: { key: 'value' } }] },
			}),
		).not.toThrow();
	});

	it('should throw when pinData exceeds MAX_PINNED_DATA_SIZE', () => {
		const largeValue = 'x'.repeat(MAX_PINNED_DATA_SIZE + 1);
		expect(() =>
			validatePinDataSize({
				...baseWorkflow,
				pinData: { myNode: [{ json: { data: largeValue } }] },
			}),
		).toThrow(
			`Pinned data exceeds the maximum allowed size of ${MAX_PINNED_DATA_SIZE / (1024 * 1024)} MB`,
		);
	});

	it('should throw when workflow + pinData exceeds total size limit', () => {
		const limit = MAX_WORKFLOW_SIZE - MAX_EXPECTED_REQUEST_SIZE;
		// Make pinData ~10 MB (under 12 MB limit)
		const pinDataSize = 10 * 1024 * 1024;
		const largeValue = 'x'.repeat(pinDataSize);
		// Make the workflow itself large enough so that workflow + pinData > limit
		const largeNodes = 'y'.repeat(limit - pinDataSize);
		expect(() =>
			validatePinDataSize({
				...baseWorkflow,
				staticData: { filler: largeNodes },
				pinData: { myNode: [{ json: { data: largeValue } }] },
			}),
		).toThrow(
			`Workflow with pinned data exceeds the maximum allowed size of ${Math.floor(limit / (1024 * 1024))} MB`,
		);
	});
});

describe('getLastExecutedNodeData', () => {
	const lastNodeTaskData: ITaskData = {
		startTime: 0,
		executionIndex: 0,
		executionTime: 0,
		executionStatus: 'success',
		source: [],
		data: { main: [[{ json: { ok: true } }]] },
	};

	function buildRun(pinData: unknown): IRun {
		return {
			mode: 'webhook',
			startedAt: new Date(),
			status: 'success',
			storedAt: 'db',
			data: {
				resultData: {
					runData: { 'Log Assistant Message': [lastNodeTaskData] },
					lastNodeExecuted: 'Log Assistant Message',
					// Persisted execution data can contain `pinData: null` for workflows
					// created without a pinData column (e.g. older AI-built workflows).
					pinData,
				},
			},
		} as unknown as IRun;
	}

	it('returns last node run data when pinData is null', () => {
		// Regression: destructure default `pinData = {}` only applies to undefined,
		// so a null value used to throw `Cannot read properties of null`.
		expect(() => getLastExecutedNodeData(buildRun(null))).not.toThrow();
		expect(getLastExecutedNodeData(buildRun(null))).toBe(lastNodeTaskData);
	});

	it('returns last node run data when pinData is undefined', () => {
		expect(getLastExecutedNodeData(buildRun(undefined))).toBe(lastNodeTaskData);
	});
});

describe('getLastExecutedNodeRuns', () => {
	function buildRun(
		lastNodeExecuted: string | undefined,
		runData: Record<string, ITaskData[]>,
	): IRun {
		return {
			data: {
				resultData: {
					lastNodeExecuted,
					runData,
				},
			},
		} as unknown as IRun;
	}

	it('returns an empty array when no last node executed is recorded', () => {
		expect(getLastExecutedNodeRuns(buildRun(undefined, {}))).toEqual([]);
	});

	it('returns an empty array when the recorded last node has no run data', () => {
		expect(getLastExecutedNodeRuns(buildRun('Last executed node', {}))).toEqual([]);
		expect(
			getLastExecutedNodeRuns(buildRun('Last executed node', { 'Last executed node': [] })),
		).toEqual([]);
	});

	it('returns every recorded run of the last executed node, in order', () => {
		const runs = [
			mock<ITaskData>({ executionIndex: 0, data: { main: [[{ json: { value: 0 } }]] } }),
			mock<ITaskData>({ executionIndex: 1, data: { main: [[{ json: { value: 1 } }]] } }),
			mock<ITaskData>({ executionIndex: 2, data: { main: [[{ json: { value: 2 } }]] } }),
		];
		expect(
			getLastExecutedNodeRuns(buildRun('Last executed node', { 'Last executed node': runs })),
		).toEqual(runs);
	});

	it('sorts runs by executionIndex when recorded out of order', () => {
		const run0 = mock<ITaskData>({ executionIndex: 0, data: { main: [[{ json: { value: 0 } }]] } });
		const run1 = mock<ITaskData>({ executionIndex: 1, data: { main: [[{ json: { value: 1 } }]] } });
		const run2 = mock<ITaskData>({ executionIndex: 2, data: { main: [[{ json: { value: 2 } }]] } });
		const outOfOrderRuns = [run2, run0, run1];
		expect(
			getLastExecutedNodeRuns(
				buildRun('Last executed node', { 'Last executed node': outOfOrderRuns }),
			),
		).toEqual([run0, run1, run2]);
	});

	it('does not mutate the original runData array', () => {
		const runs = [
			mock<ITaskData>({ executionIndex: 2, data: { main: [[{ json: { value: 2 } }]] } }),
			mock<ITaskData>({ executionIndex: 0, data: { main: [[{ json: { value: 0 } }]] } }),
		];
		const snapshot = [...runs];
		getLastExecutedNodeRuns(buildRun('Last executed node', { 'Last executed node': runs }));
		expect(runs).toEqual(snapshot);
	});
});

describe('updateParentExecutionWithChildResults', () => {
	const PARENT_ID = 'parent-execution-id';

	// A child with no credentials of its own, unless a test says otherwise.
	beforeEach(() => {
		mockInstance(CredentialsPermissionChecker).getCredentialIdsForNodes.mockReturnValue([]);
	});

	const waitingParent = (): IExecutionResponse =>
		({
			status: 'waiting',
			data: {
				executionData: {
					nodeExecutionStack: [
						{
							node: { name: 'Execute Sub-workflow' },
							data: { main: [[{ json: { in: 1 } }]] },
							source: null,
						},
					],
				},
			},
		}) as unknown as IExecutionResponse;

	const childRun = (
		status: string,
		lastNode: string,
		nodeRun: Partial<ITaskData>,
		error?: ExecutionError,
		executedByUserId?: string,
	): IRun =>
		({
			mode: 'integrated',
			status,
			data: {
				resultData: { lastNodeExecuted: lastNode, error, runData: { [lastNode]: [nodeRun] } },
				...(executedByUserId ? { executionData: { runtimeData: { executedByUserId } } } : {}),
			},
		}) as unknown as IRun;

	it('waits for all children and preserves input when the node must execute again', async () => {
		const persistence = mockInstance(ExecutionPersistence);
		const parent = waitingParent();
		const stack = parent.data.executionData!.nodeExecutionStack[0];
		stack.metadata = {
			resumeMode: 'reexecute',
			waitingChildExecutionIds: ['a', 'b'],
		};
		const input = structuredClone(stack.data);
		const child = childRun('success', 'Decision', {
			data: { main: [[{ json: { approved: true } }]] },
		});
		persistence.findSingleExecution.mockResolvedValue(parent);
		persistence.findStatusesByIds.mockResolvedValue([
			{ id: 'a', status: 'success' },
			{ id: 'b', status: 'waiting' },
		]);
		expect(
			await updateParentExecutionWithChildResults(PARENT_ID, child, {
				executionId: 'a',
				workflowId: 'review',
			}),
		).toBe(false);
		expect(persistence.updateExistingExecution).not.toHaveBeenCalled();
		persistence.findStatusesByIds.mockResolvedValue([
			{ id: 'a', status: 'success' },
			{ id: 'b', status: 'error' },
		]);
		persistence.findSingleExecution.mockResolvedValueOnce(parent).mockResolvedValueOnce({
			data: {
				resultData: { runData: {} },
				executionData: {
					runtimeData: { redaction: { version: 2, production: true, manual: true } },
				},
			},
			workflowData: { settings: { redactCallerExecutions: true }, nodes: [] },
		} as unknown as IExecutionResponse);
		parent.data.executionData!.runtimeData = {} as IExecutionContext;
		expect(
			await updateParentExecutionWithChildResults(PARENT_ID, child, {
				executionId: 'a',
				workflowId: 'review',
			}),
		).toBe(true);
		expect(stack.data).toEqual(input);
		expect(stack.metadata.resumeError).toBeUndefined();
		expect(parent.data.executionData!.runtimeData.subWorkflowRedaction).toEqual({
			production: true,
			manual: true,
		});
	});

	it('skips the full parent load for a child without a result when the parent is not waiting', async () => {
		const persistence = mockInstance(ExecutionPersistence);
		persistence.findStatusesByIds.mockResolvedValue([{ id: PARENT_ID, status: 'running' }]);

		const patched = await updateParentExecutionWithChildResults(
			PARENT_ID,
			childRun('success', 'Done', {}),
		);

		expect(patched).toBe(false);
		expect(persistence.findStatusesByIds).toHaveBeenCalledWith([PARENT_ID]);
		expect(persistence.findSingleExecution).not.toHaveBeenCalled();
	});

	it('resumes a waiting parent in re-execute mode for a child without a result', async () => {
		const persistence = mockInstance(ExecutionPersistence);
		const parent = waitingParent();
		parent.data.executionData!.nodeExecutionStack[0].metadata = { resumeMode: 'reexecute' };
		persistence.findStatusesByIds.mockResolvedValue([{ id: PARENT_ID, status: 'waiting' }]);
		persistence.findSingleExecution.mockResolvedValue(parent);

		const patched = await updateParentExecutionWithChildResults(
			PARENT_ID,
			childRun('success', 'Done', {}),
		);

		expect(patched).toBe(true);
		expect(persistence.updateExistingExecution).toHaveBeenCalledTimes(1);
	});

	type StackEntry = {
		data?: unknown;
		metadata?: {
			resumeError?: ExecutionError;
			subExecution?: RelatedExecution;
			dynamicCredentialsUsage?: DynamicCredentialsUsage;
		};
	};

	it('leaves a parent parked at a node boundary alone', async () => {
		const executionPersistence = mockInstance(ExecutionPersistence);
		const parked = waitingParent();
		parked.data.waitReason = 'suspended';
		executionPersistence.findSingleExecution.mockResolvedValue(parked);

		const resumed = await updateParentExecutionWithChildResults(
			PARENT_ID,
			childRun('success', 'Last', { data: { main: [[{ json: { out: 1 } }]] } }),
		);

		expect(resumed).toBe(false);
		expect(executionPersistence.updateExistingExecution).not.toHaveBeenCalled();
	});

	// Runs the workflow helper against a waiting parent and returns the updated stack entry.
	async function resumeWith(
		child: IRun,
		childExecution?: RelatedExecution,
		workflowData?: IWorkflowBase,
	) {
		const executionPersistence = mockInstance(ExecutionPersistence);
		executionPersistence.findSingleExecution.mockResolvedValue(waitingParent());

		await updateParentExecutionWithChildResults(PARENT_ID, child, childExecution, workflowData);

		expect(executionPersistence.updateExistingExecution).toHaveBeenCalledTimes(1);
		const [, payload] = executionPersistence.updateExistingExecution.mock.calls[0];
		return (payload as IExecutionResponse).data.executionData!
			.nodeExecutionStack[0] as unknown as StackEntry;
	}

	function savedWorkflow(outputCount: number): IWorkflowBase {
		mockInstance(NodeTypes).getByNameAndVersion.mockReturnValue({
			description: {
				name: 'test',
				displayName: 'Test',
				group: ['transform'],
				version: 1,
				description: '',
				defaults: {},
				inputs: ['main'],
				outputs: Array.from({ length: outputCount }, () => 'main'),
				properties: [],
			},
		});
		return {
			...mock<IWorkflowBase>(),
			nodes: [
				{
					id: 'last',
					name: 'Last',
					type: 'test',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
			connections: {},
			settings: {},
			staticData: undefined,
		};
	}

	it.each([false, true])('uses the saved lastRunOnly=%s policy on resume', async (lastRunOnly) => {
		const child = childRun('success', 'Last', {
			executionIndex: 1,
			data: { main: [[], [{ json: { id: 57 } }]] },
		});
		child.data.resultData.runData.Last.unshift({
			startTime: 0,
			executionTime: 0,
			source: [],
			executionIndex: 0,
			data: { main: [[], [{ json: { id: 55 } }]] },
		});
		if (!lastRunOnly) child.data.resultData.runData.Last.reverse();
		child.data.subWorkflowOutput = { lastRunOnly };
		const entry = await resumeWith(child, undefined, savedWorkflow(2));
		expect(entry.data).toEqual({
			main: [lastRunOnly ? [{ json: { id: 57 } }] : [{ json: { id: 55 } }, { json: { id: 57 } }]],
		});
	});

	it.each([true, false])(
		'excludes discarded items on resume when Filter keeps items: %s',
		async (keepsItems) => {
			const kept = keepsItems ? [{ json: { id: 55 } }] : [];
			const child = childRun('success', 'Last', { data: { main: [kept, [{ json: { id: 56 } }]] } });
			child.data.subWorkflowOutput = { lastRunOnly: false };
			const entry = await resumeWith(child, undefined, savedWorkflow(1));
			expect(entry.data).toEqual({ main: [kept] });
		},
	);

	it('keeps the final run and branch shape for an execution without a saved policy', async () => {
		const child = childRun('success', 'Last', { data: { main: [[], [{ json: { id: 57 } }]] } });
		child.data.resultData.runData.Last.unshift({
			startTime: 0,
			executionTime: 0,
			executionIndex: 0,
			source: [],
			data: { main: [[{ json: { id: 55 } }]] },
		});
		const entry = await resumeWith(child, undefined, savedWorkflow(2));
		expect(entry.data).toEqual({ main: [[], [{ json: { id: 57 } }]] });
	});

	it('requires the execution snapshot for a saved output policy', async () => {
		const child = childRun('success', 'Last', { data: { main: [[{ json: {} }]] } });
		child.data.subWorkflowOutput = { lastRunOnly: false };
		const persistence = mockInstance(ExecutionPersistence);
		persistence.findSingleExecution.mockResolvedValue(waitingParent());
		await expect(updateParentExecutionWithChildResults(PARENT_ID, child)).rejects.toThrow(
			'saved child workflow',
		);
		expect(persistence.updateExistingExecution).not.toHaveBeenCalled();
	});

	it('carries the child error and execution reference onto the parent node so resume can fail it', async () => {
		const error = { name: 'NodeOperationError', message: 'ERROR' } as unknown as ExecutionError;
		const entry = await resumeWith(childRun('error', 'Stop and Error', { error }, error), {
			executionId: 'child-execution-id',
			workflowId: 'child-workflow-id',
		});

		expect(entry.metadata?.resumeError).toMatchObject({ message: 'ERROR' });
		expect(entry.metadata?.subExecution).toEqual({
			executionId: 'child-execution-id',
			workflowId: 'child-workflow-id',
		});
	});

	it('copies the last node output for a successful child and sets no resume error', async () => {
		const entry = await resumeWith(
			childRun('success', 'Done', { data: { main: [[{ json: { out: 2 } }]] } }),
		);

		expect(entry.data).toEqual({ main: [[{ json: { out: 2 } }]] });
		expect(entry.metadata?.resumeError).toBeUndefined();
		expect(entry.metadata?.dynamicCredentialsUsage).toBeUndefined();
	});

	// The parent's waiting task is popped and its node re-runs disabled on resume, so the
	// child's private-credential usage must ride on the stack entry to reach the new task.
	it('stashes the child dynamic-credential usage on the resumed stack entry', async () => {
		const entry = await resumeWith(
			childRun(
				'success',
				'Done',
				{
					data: { main: [[{ json: { out: 2 } }]] },
					usedDynamicCredentials: true,
					attemptedDynamicCredentials: true,
				},
				undefined,
				'resolved-user',
			),
		);

		expect(entry.metadata?.dynamicCredentialsUsage).toEqual({
			usedDynamicCredentials: true,
			attemptedDynamicCredentials: true,
			dynamicCredentialsResolvedUserId: 'resolved-user',
		});
	});

	it('stashes the attempted flag even when the child failed', async () => {
		const error = { name: 'NodeOperationError', message: 'ERROR' } as unknown as ExecutionError;
		const entry = await resumeWith(
			childRun('error', 'Stop and Error', { error, attemptedDynamicCredentials: true }, error),
		);

		expect(entry.metadata?.resumeError).toMatchObject({ message: 'ERROR' });
		expect(entry.metadata?.dynamicCredentialsUsage).toEqual({ attemptedDynamicCredentials: true });
	});

	// "Run once for each item" spawns several children per wait; a weaker later report
	// (attempted-only) must not clobber a sibling's used flag or resolved user.
	it('unions the stash across sibling children instead of replacing it', async () => {
		let stored = waitingParent();
		const executionPersistence = mockInstance(ExecutionPersistence);
		executionPersistence.findSingleExecution.mockImplementation(async () =>
			structuredClone(stored),
		);
		executionPersistence.updateExistingExecution.mockImplementation(async (_id, patch) => {
			stored = { ...stored, ...patch } as IExecutionResponse;
			return true;
		});

		const usedChild = childRun(
			'success',
			'Done',
			{
				data: { main: [[{ json: { out: 1 } }]] },
				usedDynamicCredentials: true,
				attemptedDynamicCredentials: true,
			},
			undefined,
			'resolved-user',
		);
		const error = { name: 'NodeOperationError', message: 'ERROR' } as unknown as ExecutionError;
		const attemptedChild = childRun(
			'error',
			'Stop and Error',
			{ error, attemptedDynamicCredentials: true },
			error,
		);

		await updateParentExecutionWithChildResults(PARENT_ID, usedChild);
		await updateParentExecutionWithChildResults(PARENT_ID, attemptedChild);

		const entry = stored.data.executionData!.nodeExecutionStack[0] as unknown as StackEntry;
		expect(entry.metadata?.dynamicCredentialsUsage).toEqual({
			usedDynamicCredentials: true,
			attemptedDynamicCredentials: true,
			dynamicCredentialsResolvedUserId: 'resolved-user',
		});
	});

	// The parent can sit in 'waiting' for a long time with the child's output already
	// embedded, so the waiting task must be flagged immediately, not only after resume.
	it('stamps the parent waiting task and runtime data at stash time', async () => {
		const parent = waitingParent();
		parent.data.resultData = {
			runData: {
				'Execute Sub-workflow': [
					{
						startTime: 0,
						executionTime: 0,
						executionIndex: 0,
						executionStatus: 'waiting',
						source: [],
					} as ITaskData,
				],
			},
		} as unknown as IExecutionResponse['data']['resultData'];
		parent.data.executionData!.runtimeData = {
			version: 1,
			establishedAt: 0,
			source: 'trigger',
		};

		const executionPersistence = mockInstance(ExecutionPersistence);
		executionPersistence.findSingleExecution.mockResolvedValue(parent);

		await updateParentExecutionWithChildResults(
			PARENT_ID,
			childRun(
				'success',
				'Done',
				{
					data: { main: [[{ json: { out: 2 } }]] },
					usedDynamicCredentials: true,
					attemptedDynamicCredentials: true,
				},
				undefined,
				'resolved-user',
			),
		);

		const [, payload] = executionPersistence.updateExistingExecution.mock.calls[0];
		const persisted = payload as IExecutionResponse;
		const waitingTask = persisted.data.resultData.runData['Execute Sub-workflow'][0];
		expect(waitingTask.usedDynamicCredentials).toBe(true);
		expect(waitingTask.attemptedDynamicCredentials).toBe(true);
		expect(persisted.data.executionData?.runtimeData?.executedByUserId).toBe('resolved-user');
	});

	describe('credentials the sub-workflows reference', () => {
		it('stamps them on the waiting task and the resume stash, joining sibling children', async () => {
			const parent = waitingParent();
			parent.data.resultData = {
				runData: {
					'Execute Sub-workflow': [
						{
							startTime: 0,
							executionTime: 0,
							executionIndex: 0,
							executionStatus: 'waiting',
							source: [],
						} as ITaskData,
					],
				},
			} as unknown as IExecutionResponse['data']['resultData'];
			const executionPersistence = mockInstance(ExecutionPersistence);
			executionPersistence.findSingleExecution.mockResolvedValue(parent);
			const permissionChecker = mockInstance(CredentialsPermissionChecker);
			permissionChecker.getCredentialIdsForNodes
				.mockReturnValueOnce(['first-cred'])
				.mockReturnValueOnce(['second-cred']);
			const childWorkflow = mock<IWorkflowBase>({ nodes: [] });
			const child = () => childRun('success', 'Done', { data: { main: [[{ json: { out: 1 } }]] } });

			await updateParentExecutionWithChildResults(PARENT_ID, child(), undefined, childWorkflow);
			await updateParentExecutionWithChildResults(PARENT_ID, child(), undefined, childWorkflow);

			const waitingTask = parent.data.resultData.runData['Execute Sub-workflow'][0];
			expect(waitingTask.usedCredentialIds).toEqual(['first-cred', 'second-cred']);
			const entry = parent.data.executionData!.nodeExecutionStack[0] as unknown as StackEntry;
			expect(entry.metadata?.dynamicCredentialsUsage?.usedCredentialIds).toEqual([
				'first-cred',
				'second-cred',
			]);
		});

		it('stamps them when the sub-workflow fails, next to the resume error', async () => {
			const parent = waitingParent();
			parent.data.resultData = {
				runData: {
					'Execute Sub-workflow': [
						{
							startTime: 0,
							executionTime: 0,
							executionIndex: 0,
							executionStatus: 'waiting',
							source: [],
						} as ITaskData,
					],
				},
			} as unknown as IExecutionResponse['data']['resultData'];
			const executionPersistence = mockInstance(ExecutionPersistence);
			executionPersistence.findSingleExecution.mockResolvedValue(parent);
			mockInstance(CredentialsPermissionChecker).getCredentialIdsForNodes.mockReturnValue([
				'child-cred',
			]);
			const error = { name: 'NodeOperationError', message: 'ERROR' } as unknown as ExecutionError;

			await updateParentExecutionWithChildResults(
				PARENT_ID,
				childRun('error', 'Stop and Error', { error }, error),
				undefined,
				mock<IWorkflowBase>({ nodes: [] }),
			);

			const waitingTask = parent.data.resultData.runData['Execute Sub-workflow'][0];
			expect(waitingTask.usedCredentialIds).toEqual(['child-cred']);
			const entry = parent.data.executionData!.nodeExecutionStack[0] as unknown as StackEntry;
			expect(entry.metadata?.resumeError).toMatchObject({ message: 'ERROR' });
			expect(entry.metadata?.dynamicCredentialsUsage?.usedCredentialIds).toEqual(['child-cred']);
		});
	});

	describe('sub-workflow redaction', () => {
		const parentWithContext = (subWorkflowRedaction?: {
			production: boolean;
			manual: boolean;
		}): IExecutionResponse => {
			const parent = waitingParent();
			parent.data.executionData!.runtimeData = {
				version: 1,
				establishedAt: 0,
				source: 'manual',
				redaction: { version: 2, production: false, manual: false },
				...(subWorkflowRedaction && { subWorkflowRedaction }),
			};
			return parent;
		};

		const childWithRedaction = (
			redaction: { production: boolean; manual: boolean },
			error?: ExecutionError,
		): IRun =>
			({
				mode: 'integrated',
				status: error ? 'error' : 'success',
				data: {
					resultData: {
						lastNodeExecuted: 'Done',
						error,
						runData: { Done: [error ? { error } : { data: { main: [[{ json: { out: 1 } }]] } }] },
					},
					executionData: {
						runtimeData: {
							version: 1,
							establishedAt: 0,
							source: 'integrated',
							redaction: { version: 2, ...redaction },
						},
					},
				},
			}) as unknown as IRun;

		async function persistedContextAfter(
			parent: IExecutionResponse,
			child: IRun,
			childWorkflowData?: IWorkflowBase,
		) {
			const executionPersistence = mockInstance(ExecutionPersistence);
			executionPersistence.findSingleExecution.mockResolvedValue(parent);

			await updateParentExecutionWithChildResults(PARENT_ID, child, undefined, childWorkflowData);

			const [, payload] = executionPersistence.updateExistingExecution.mock.calls[0];
			return (payload as IExecutionResponse).data.executionData?.runtimeData;
		}

		// The resume keeps the saved context, so the escalation must be in it before it is saved.
		it('escalates the parent context with the channels of the child final run', async () => {
			const runtimeData = await persistedContextAfter(
				parentWithContext(),
				childWithRedaction({ production: true, manual: true }),
			);

			expect(runtimeData?.subWorkflowRedaction).toEqual({ production: true, manual: true });
			// The start snapshot keeps its meaning.
			expect(runtimeData?.redaction).toEqual({ version: 2, production: false, manual: false });
		});

		it('escalates the parent context when the child failed', async () => {
			const error = { name: 'NodeOperationError', message: 'ERROR' } as unknown as ExecutionError;
			const runtimeData = await persistedContextAfter(
				parentWithContext(),
				childWithRedaction({ production: true, manual: false }, error),
			);

			expect(runtimeData?.subWorkflowRedaction).toEqual({ production: true, manual: false });
		});

		it('never lowers a channel that an earlier child reported', async () => {
			const runtimeData = await persistedContextAfter(
				parentWithContext({ production: true, manual: true }),
				childWithRedaction({ production: true, manual: false }),
			);

			expect(runtimeData?.subWorkflowRedaction).toEqual({ production: true, manual: true });
		});

		it('leaves the parent context alone when the child redacts no channel', async () => {
			const runtimeData = await persistedContextAfter(
				parentWithContext(),
				childWithRedaction({ production: false, manual: false }),
			);

			expect(runtimeData).not.toHaveProperty('subWorkflowRedaction');
		});

		describe('when the child opts out of redacting its callers', () => {
			const library = {
				id: 'library',
				name: 'Library',
				nodes: [],
				connections: {},
				settings: { redactCallerExecutions: false },
			} as unknown as IWorkflowBase;

			it("does not escalate the parent context with the child's own channels", async () => {
				const runtimeData = await persistedContextAfter(
					parentWithContext(),
					childWithRedaction({ production: true, manual: true }),
					library,
				);

				expect(runtimeData).not.toHaveProperty('subWorkflowRedaction');
			});

			it('still escalates with the channels its own sub-workflows reported', async () => {
				const child = childWithRedaction({ production: true, manual: true });
				child.data.executionData!.runtimeData!.subWorkflowRedaction = {
					production: true,
					manual: false,
				};

				const runtimeData = await persistedContextAfter(parentWithContext(), child, library);

				expect(runtimeData?.subWorkflowRedaction).toEqual({ production: true, manual: false });
			});
		});
	});

	// In "run once for each item" mode multiple children update the same waiting
	// parent. Contract: if any child errored before the parent resumed, the parent
	// node fails — a later successful sibling must not mask the error.
	it.each(['error-then-success', 'success-then-error'] as const)(
		'preserves the child error on the parent when children complete in order %s',
		async (order) => {
			// In-memory persistence: deep-clone on read so the second call can only see
			// the first call's write through the persisted blob, not via object aliasing
			// (the helper mutates the stack entry it read in place).
			let stored = waitingParent();
			const executionPersistence = mockInstance(ExecutionPersistence);
			executionPersistence.findSingleExecution.mockImplementation(async () =>
				structuredClone(stored),
			);
			executionPersistence.updateExistingExecution.mockImplementation(async (_id, patch) => {
				stored = { ...stored, ...patch } as IExecutionResponse;
				return true;
			});

			const error = { name: 'NodeOperationError', message: 'ERROR' } as unknown as ExecutionError;
			const errorChild = childRun('error', 'Stop and Error', { error }, error);
			const successChild = childRun('success', 'Done', {
				data: { main: [[{ json: { out: 2 } }]] },
			});
			const children =
				order === 'error-then-success' ? [errorChild, successChild] : [successChild, errorChild];

			for (const child of children) {
				await updateParentExecutionWithChildResults(PARENT_ID, child);
			}

			const entry = stored.data.executionData!.nodeExecutionStack[0] as unknown as StackEntry;
			expect(entry.metadata?.resumeError).toMatchObject({ message: 'ERROR' });
			expect(entry.data).toEqual({ main: [[{ json: { out: 2 } }]] });
			expect(executionPersistence.updateExistingExecution).toHaveBeenCalledTimes(2);
		},
	);

	describe('when the parent names the children its current wait is parked on', () => {
		const parentWaitingOn = (childExecutionIds: string[]): IExecutionResponse => {
			const parent = waitingParent();
			parent.data.executionData!.nodeExecutionStack[0].metadata = {
				waitingChildExecutionIds: childExecutionIds,
			};
			return parent;
		};

		const child = () => childRun('success', 'Done', { data: { main: [[{ json: { out: 2 } }]] } });

		it('patches for a child the parent is waiting on', async () => {
			const executionPersistence = mockInstance(ExecutionPersistence);
			executionPersistence.findSingleExecution.mockResolvedValue(parentWaitingOn(['child-2']));

			const patched = await updateParentExecutionWithChildResults(PARENT_ID, child(), {
				executionId: 'child-2',
				workflowId: 'child-workflow-id',
			});

			expect(patched).toBe(true);
			expect(executionPersistence.updateExistingExecution).toHaveBeenCalledTimes(1);
		});

		it('leaves the parent alone for a child left over from an earlier wait', async () => {
			const executionPersistence = mockInstance(ExecutionPersistence);
			executionPersistence.findSingleExecution.mockResolvedValue(parentWaitingOn(['child-2']));

			const patched = await updateParentExecutionWithChildResults(PARENT_ID, child(), {
				executionId: 'child-1',
				workflowId: 'child-workflow-id',
			});

			expect(patched).toBe(false);
			expect(executionPersistence.updateExistingExecution).not.toHaveBeenCalled();
		});

		it('patches for any child when the parent names none', async () => {
			const executionPersistence = mockInstance(ExecutionPersistence);
			executionPersistence.findSingleExecution.mockResolvedValue(waitingParent());

			const patched = await updateParentExecutionWithChildResults(PARENT_ID, child(), {
				executionId: 'child-1',
				workflowId: 'child-workflow-id',
			});

			expect(patched).toBe(true);
			expect(executionPersistence.updateExistingExecution).toHaveBeenCalledTimes(1);
		});
	});
});

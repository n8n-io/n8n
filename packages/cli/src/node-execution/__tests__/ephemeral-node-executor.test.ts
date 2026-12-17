import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { DynamicTool } from '@langchain/core/tools';
import {
	CredentialAccessRepository,
	CredentialsRepository,
	type CredentialsEntity,
	type OperationContext,
	type Role,
} from '@n8n/db';
import type { Principal } from '@n8n/permissions';
import { Container } from '@n8n/di';
import { BinaryDataService, StructuredToolkit } from 'n8n-core';
import {
	Expression,
	NodeConnectionTypes,
	type ICredentialDataDecryptedObject,
	type ICredentialsHelper,
	type IExecuteFunctions,
	type INodeCredentialsDetails,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { NodeTypes } from '@/node-types';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

import {
	AGENT_PROVIDER_NODE_WHITELIST,
	EphemeralNodeExecutor,
	isAgentProviderNode,
	isUsableAsAgentTool,
	type ModelEndpointChecks,
} from '../ephemeral-node-executor';

// Assign overrides onto an empty mock instead of passing them to mock():
// mock(overrides) deep-wraps nested objects in proxies and mutates shared
// fixtures (e.g. `toolDescription`) in place, stacking a proxy layer per call.
// Assigning also sidesteps DeepPartial narrowing of nested objects like `defaults`.
const mockNodeType = (overrides: object = {}) => Object.assign(mock<INodeType>(), overrides);

// Listed explicitly so removing an entry from the denylist fails these tests.
const DENYLISTED_NODE_TYPES = [
	'n8n-nodes-base.executeCommand',
	'n8n-nodes-base.ssh',
	'n8n-nodes-base.readWriteFile',
	'n8n-nodes-base.readBinaryFile',
	'n8n-nodes-base.readBinaryFiles',
];

const mockGetBase = vi.fn();

const canAccountUse = vi.hoisted(() => vi.fn());
vi.mock('@/permissions.ee/check-access', () => ({ canAccountUse }));

vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: (...args: unknown[]) => mockGetBase(...args),
}));

describe('isUsableAsAgentTool', () => {
	it('accepts a standard node with usableAsTool: true', () => {
		expect(isUsableAsAgentTool({ usableAsTool: true, outputs: ['main'] })).toBe(true);
	});

	it('accepts a native tool node that outputs AiTool (string form)', () => {
		expect(isUsableAsAgentTool({ outputs: [NodeConnectionTypes.AiTool] })).toBe(true);
	});

	it('accepts a native tool node that outputs AiTool (object form)', () => {
		expect(isUsableAsAgentTool({ outputs: [{ type: NodeConnectionTypes.AiTool }] })).toBe(true);
	});

	it('rejects a non-tool node with only main outputs and no flag', () => {
		expect(isUsableAsAgentTool({ outputs: ['main'] })).toBe(false);
	});

	it('rejects a description without outputs or flag', () => {
		expect(isUsableAsAgentTool({})).toBe(false);
	});

	it('ignores outputs that are not an array (e.g. expression form)', () => {
		expect(isUsableAsAgentTool({ outputs: '={{$json.out}}' })).toBe(false);
	});
});

describe('isAgentProviderNode', () => {
	it('accepts whitelisted provider nodes (OpenAI, Anthropic, etc.)', () => {
		expect(isAgentProviderNode('@n8n/n8n-nodes-langchain.openAi')).toBe(true);
		expect(isAgentProviderNode('@n8n/n8n-nodes-langchain.anthropic')).toBe(true);
		expect(isAgentProviderNode('@n8n/n8n-nodes-langchain.googleGemini')).toBe(true);
	});

	it('rejects non-provider langchain nodes (lm chat models, agents, summarization)', () => {
		expect(isAgentProviderNode('@n8n/n8n-nodes-langchain.lmChatOpenAi')).toBe(false);
		expect(isAgentProviderNode('@n8n/n8n-nodes-langchain.agent')).toBe(false);
		expect(isAgentProviderNode('@n8n/n8n-nodes-langchain.chainSummarization')).toBe(false);
	});

	it('rejects unrelated nodes', () => {
		expect(isAgentProviderNode('n8n-nodes-base.httpRequest')).toBe(false);
		expect(isAgentProviderNode('')).toBe(false);
	});

	it('exposes the whitelist as a stable Set', () => {
		expect(AGENT_PROVIDER_NODE_WHITELIST).toBeInstanceOf(Set);
		expect(AGENT_PROVIDER_NODE_WHITELIST.has('@n8n/n8n-nodes-langchain.openAi')).toBe(true);
	});
});

describe('EphemeralNodeExecutor', () => {
	const nodeTypes = mockInstance(NodeTypes);
	const credentialsRepository = mockInstance(CredentialsRepository);
	const credentialAccessRepository = mockInstance(CredentialAccessRepository);
	const logger = mockInstance(Logger);
	const policyEnforcementService = mockInstance(PolicyEnforcementService);
	// Node execution constructs `SSHClientsManager` via DI, whose constructor does
	// `logger.scoped(...)` and registers a `process.on('exit')` shutdown handler. Without a real
	// return here, `scoped()` is undefined and the handler throws at worker teardown — an uncaught
	// exception that fails the run even though every test passes.
	logger.scoped.mockReturnValue(logger);

	const executor = new EphemeralNodeExecutor(
		nodeTypes,
		credentialsRepository,
		logger,
		policyEnforcementService,
		credentialAccessRepository,
		mockInstance(DeprecatedNodesValidationService),
	);

	const toolDescription: INodeTypeDescription = {
		displayName: 'Tool',
		name: 'testTool',
		group: ['output'],
		version: 1,
		description: 'Test tool',
		defaults: { name: 'Test' },
		inputs: [],
		outputs: [NodeConnectionTypes.AiTool],
		properties: [],
		usableAsTool: true,
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockGetBase.mockResolvedValue({});
		credentialAccessRepository.findCredentialNames.mockResolvedValue([]);
	});

	describe('validateNodeForExecution (via executeInline)', () => {
		it('returns a structured error when the node is not usable as a tool', async () => {
			const nonToolDescription: INodeTypeDescription = {
				...toolDescription,
				usableAsTool: undefined,
				outputs: ['main'],
			};
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: nonToolDescription }),
			);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.notATool',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('error');
			expect(result.error).toContain('Node is not usable as a tool');
			expect(result.error).toContain('n8n-nodes-base.notATool');
			expect(result.data).toEqual([]);
		});

		it('formats a non-Error validation failure', async () => {
			nodeTypes.getByNameAndVersion.mockImplementation(() => {
				throw 'unknown node';
			});

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.missing',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result).toEqual({
				status: 'error',
				data: [],
				error: 'Cannot execute node "n8n-nodes-base.missing": unknown node',
			});
			expect(logger.debug).toHaveBeenCalledWith('Node execution validation failed', {
				nodeType: 'n8n-nodes-base.missing',
				error: 'unknown node',
			});
		});

		it('returns a structured error when the node is a trigger', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: { ...toolDescription, group: ['trigger'] } }),
			);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.triggerNode',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('error');
			expect(result.error).toContain('Trigger nodes cannot be executed standalone');
		});

		it('admits a whitelisted provider node even without `usableAsTool`', async () => {
			const providerDescription: INodeTypeDescription = {
				...toolDescription,
				usableAsTool: undefined,
				outputs: ['main'],
			};
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: providerDescription }),
			);

			const result = await executor.executeInline({
				nodeType: '@n8n/n8n-nodes-langchain.openAi',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.error).not.toMatch(/not usable as a tool/);
		});

		it.each(DENYLISTED_NODE_TYPES)(
			'rejects the denylisted node type "%s" even when it looks like a usable tool',
			async (nodeType) => {
				nodeTypes.getByNameAndVersion.mockReturnValue(
					mockNodeType({ description: toolDescription }),
				);

				const result = await executor.executeInline({
					nodeType,
					nodeTypeVersion: 1,
					nodeParameters: {},
					inputData: [],
					projectId: 'p-1',
				});

				expect(result.status).toBe('error');
				expect(result.error).toContain('not permitted for agent tool execution');
				// The denylist check must run before the node-types lookup for the
				// base type, otherwise resolveToolNodeType's `*Tool` remapping in
				// the caller could dodge it via a type that doesn't exist yet.
				expect(nodeTypes.getByNameAndVersion).not.toHaveBeenCalled();
			},
		);

		it.each(
			DENYLISTED_NODE_TYPES.flatMap((nodeType) => [
				[nodeType, 'Tool'],
				[nodeType, 'HitlTool'],
			]),
		)('rejects the denylisted node type "%s" with the `%s` suffix', async (nodeType, suffix) => {
			const result = await executor.executeInline({
				nodeType: `${nodeType}${suffix}`,
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('error');
			expect(result.error).toContain('not permitted for agent tool execution');
		});

		it('still executes a normal tool node that is not on the denylist', async () => {
			const execute = vi.fn().mockResolvedValue([[{ json: { ok: true } }]]);
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute,
			} as unknown as INodeType);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('success');
		});

		it.each(['sendAndWait', 'dispatchAndWait'])(
			'returns a structured error when operation %s is unsupported',
			async (operation) => {
				nodeTypes.getByNameAndVersion.mockReturnValue(
					mockNodeType({ description: toolDescription }),
				);

				const result = await executor.executeInline({
					nodeType: 'n8n-nodes-base.slack',
					nodeTypeVersion: 1,
					nodeParameters: { operation },
					inputData: [],
					projectId: 'p-1',
				});

				expect(result.status).toBe('error');
				expect(result.error).toMatch(/not supported for agent tool execution/);
			},
		);
	});

	describe('resolveInlineCredentials (via executeInline)', () => {
		function mockToolNodeWithSupplyData() {
			// Short-circuit past the execute path — we only want to assert credential resolution.
			const supplyData = vi.fn().mockResolvedValue({
				response: { invoke: vi.fn().mockResolvedValue('ok') },
			});
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: toolDescription,
					supplyData,
				}),
			);
			return supplyData;
		}

		it('throws when no matching credential is found for the project', async () => {
			mockToolNodeWithSupplyData();
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([]);

			await expect(
				executor.executeInline({
					nodeType: 'n8n-nodes-base.slack',
					nodeTypeVersion: 1,
					nodeParameters: {},
					credentials: { slackApi: 'Prod Slack' },
					inputData: [],
					projectId: 'p-1',
				}),
			).rejects.toThrow(/No accessible credential found/);
		});

		it('throws when multiple credentials match the same type + name (case-insensitive)', async () => {
			mockToolNodeWithSupplyData();
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				mock<CredentialsEntity>({ id: 'c1', name: 'Prod Slack', type: 'slackApi' }),
				mock<CredentialsEntity>({ id: 'c2', name: 'prod slack', type: 'slackApi' }),
			]);

			await expect(
				executor.executeInline({
					nodeType: 'n8n-nodes-base.slack',
					nodeTypeVersion: 1,
					nodeParameters: {},
					credentials: { slackApi: 'Prod Slack' },
					inputData: [],
					projectId: 'p-1',
				}),
			).rejects.toThrow(/Multiple credentials match/);
		});

		it('resolves a usable credential by type and name', async () => {
			let observedCredentials: Record<string, INodeCredentialsDetails> | undefined;
			const supplyData = vi.fn(function (this: ISupplyDataFunctions) {
				observedCredentials = this.getNode().credentials;
				return { response: { invoke: vi.fn().mockResolvedValue('ok') } };
			});
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: toolDescription, supplyData }),
			);
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				{ id: 'c1', name: 'Global Slack', type: 'slackApi' },
			]);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				credentials: { slackApi: 'global slack' },
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('success');
			expect(credentialsRepository.findCredentialsUsableInProject).toHaveBeenCalledWith('p-1');
			expect(observedCredentials).toEqual({ slackApi: { id: 'c1', name: 'Global Slack' } });
		});

		it('skips resolution when no credentials are requested', async () => {
			mockToolNodeWithSupplyData();

			await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(credentialsRepository.findCredentialsUsableInProject).not.toHaveBeenCalled();
		});
	});

	describe('verifyCredentialDetailsForProject (via executeInline)', () => {
		function mockToolNodeWithSupplyData() {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: toolDescription,
					supplyData: vi.fn().mockResolvedValue({
						response: { invoke: vi.fn().mockResolvedValue('ok') },
					}),
				}),
			);
		}

		it('executes an accessible credential by ID and uses its current name', async () => {
			let observedCredentials: Record<string, INodeCredentialsDetails> | undefined;
			const supplyData = vi.fn(function (this: ISupplyDataFunctions) {
				observedCredentials = this.getNode().credentials;
				return { response: { invoke: vi.fn().mockResolvedValue('ok') } };
			});
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: toolDescription, supplyData }),
			);
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				{ id: 'c1', name: 'Current Slack', type: 'slackApi' },
			]);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				credentialDetails: { slackApi: { id: 'c1', name: 'Old Slack' } },
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('success');
			expect(credentialsRepository.findCredentialsUsableInProject).toHaveBeenCalledWith('p-1', [
				'c1',
			]);
			expect(observedCredentials).toEqual({ slackApi: { id: 'c1', name: 'Current Slack' } });
			expect(credentialAccessRepository.findCredentialNames).not.toHaveBeenCalled();
		});

		describe('in an agent run', () => {
			const agentAccount: Principal = { id: 'agent-account', type: 'service', role: mock<Role>() };
			const ctx = { security: { subject: agentAccount, authMethod: 'agent-run' as const } };
			const run = async () =>
				await executor.executeInline({
					nodeType: 'n8n-nodes-base.github',
					nodeTypeVersion: 1,
					nodeParameters: {},
					credentialDetails: { githubApi: { id: 'c-gh', name: 'Old name' } },
					inputData: [],
					projectId: 'p-1',
					ctx,
				});

			it('uses a credential that the agent account can use, outside the project', async () => {
				let observedCredentials: Record<string, INodeCredentialsDetails> | undefined;
				const supplyData = vi.fn(function (this: ISupplyDataFunctions) {
					observedCredentials = this.getNode().credentials;
					return { response: { invoke: vi.fn().mockResolvedValue('ok') } };
				});
				nodeTypes.getByNameAndVersion.mockReturnValue(
					mockNodeType({ description: toolDescription, supplyData }),
				);
				canAccountUse.mockResolvedValue(true);
				credentialsRepository.findCredentialsUsableByIds.mockResolvedValue([
					{ id: 'c-gh', name: 'Alice GitHub', type: 'githubApi' },
				]);

				const result = await run();

				expect(result.status).toBe('success');
				expect(canAccountUse).toHaveBeenCalledWith(agentAccount, { credentialId: 'c-gh' });
				expect(observedCredentials).toEqual({ githubApi: { id: 'c-gh', name: 'Alice GitHub' } });
				expect(credentialsRepository.findCredentialsUsableInProject).not.toHaveBeenCalled();
			});

			it('refuses a credential that the agent account cannot use, even in the project', async () => {
				mockToolNodeWithSupplyData();
				canAccountUse.mockResolvedValue(false);
				credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
					{ id: 'c-gh', name: 'Alice GitHub', type: 'githubApi' },
				]);

				await expect(run()).rejects.toThrow(
					'Credential with ID "c-gh" is not accessible or does not exist.',
				);
			});
		});

		describe('in a run that a person started', () => {
			const agentAccount: Principal = { id: 'agent-account', type: 'service', role: mock<Role>() };
			const alice: Principal = { id: 'alice', type: 'person', role: mock<Role>() };
			const personRun = { personRun: { agentAccount, person: alice } };
			const run = async (ctx: OperationContext) =>
				await executor.executeInline({
					nodeType: 'n8n-nodes-base.github',
					nodeTypeVersion: 1,
					nodeParameters: {},
					credentialDetails: { githubApi: { id: 'c-gh', name: 'Old name' } },
					inputData: [],
					projectId: 'p-1',
					ctx,
				});
			const allow = (...ids: string[]) =>
				canAccountUse.mockImplementation(async (account: Principal) => ids.includes(account.id));

			beforeEach(() => {
				credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([]);
				credentialsRepository.findCredentialsUsableByIds.mockResolvedValue([
					{ id: 'c-gh', name: 'Alice GitHub', type: 'githubApi' },
				]);
			});

			it('uses a credential outside the project when the agent and the person can use it', async () => {
				mockToolNodeWithSupplyData();
				allow('agent-account', 'alice');

				const result = await run(personRun);

				expect(result.status).toBe('success');
				expect(canAccountUse).toHaveBeenCalledWith(alice, { credentialId: 'c-gh' });
				expect(canAccountUse).toHaveBeenCalledWith(agentAccount, { credentialId: 'c-gh' });
			});

			it.each([
				['the agent account', 'alice'],
				['the person', 'agent-account'],
			])('refuses a credential outside the project that %s cannot use', async (_, allowed) => {
				mockToolNodeWithSupplyData();
				allow(allowed);

				await expect(run(personRun)).rejects.toThrow(
					'Credential with ID "c-gh" is not accessible or does not exist.',
				);
			});

			it('refuses a credential outside the project when the run has no agent account', async () => {
				mockToolNodeWithSupplyData();
				allow('agent-account', 'alice');

				await expect(run({})).rejects.toThrow(
					'Credential with ID "c-gh" is not accessible or does not exist.',
				);
			});
		});

		it('throws when credentialDetails are missing an id', async () => {
			mockToolNodeWithSupplyData();

			await expect(
				executor.executeInline({
					nodeType: 'n8n-nodes-base.slack',
					nodeTypeVersion: 1,
					nodeParameters: {},
					// Intentionally missing `id` to exercise the validation path.
					credentialDetails: { slackApi: { name: 'Prod Slack' } as INodeCredentialsDetails },
					inputData: [],
					projectId: 'p-1',
				}),
			).rejects.toThrow(/missing an id/);
		});

		it('reports only the credential ID when the credential no longer exists', async () => {
			mockToolNodeWithSupplyData();
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([]);

			await expect(
				executor.executeInline({
					nodeType: 'n8n-nodes-base.slack',
					nodeTypeVersion: 1,
					nodeParameters: {},
					credentialDetails: { slackApi: { id: 'c1', name: 'Old Slack' } },
					inputData: [],
					projectId: 'p-1',
				}),
			).rejects.toThrow('Credential with ID "c1" is not accessible or does not exist.');
		});

		it('reports the current name and ID when a renamed credential is not accessible', async () => {
			mockToolNodeWithSupplyData();
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([]);
			credentialAccessRepository.findCredentialNames.mockResolvedValue([
				{ id: 'c1', name: 'Current Slack' },
			]);

			await expect(
				executor.executeInline({
					nodeType: 'n8n-nodes-base.slack',
					nodeTypeVersion: 1,
					nodeParameters: {},
					credentialDetails: { slackApi: { id: 'c1', name: 'Old Slack' } },
					inputData: [],
					projectId: 'p-1',
				}),
			).rejects.toThrow(
				'Credential "Current Slack" with ID "c1" is not accessible or does not exist.',
			);
			expect(credentialAccessRepository.findCredentialNames).toHaveBeenCalledWith(['c1']);
		});

		it('throws when the resolved credential has a different type than the slot', async () => {
			mockToolNodeWithSupplyData();
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				mock<CredentialsEntity>({
					id: 'c1',
					name: 'Prod Slack',
					type: 'gmailOAuth2', // wrong type for slackApi slot
				}),
			]);

			await expect(
				executor.executeInline({
					nodeType: 'n8n-nodes-base.slack',
					nodeTypeVersion: 1,
					nodeParameters: {},
					credentialDetails: { slackApi: { id: 'c1', name: 'Prod Slack' } },
					inputData: [],
					projectId: 'p-1',
				}),
			).rejects.toThrow(/has type .* but the node expects credential slot/);
		});

		it('passes an n8n Connect managed credential through without a project lookup', async () => {
			mockToolNodeWithSupplyData();

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				credentialDetails: {
					slackApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
				},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('success');
			// Managed credentials are minted per execution (CredentialsHelper.getDecrypted),
			// so there is no stored row to resolve — the project lookup must be skipped.
			expect(credentialsRepository.findCredentialsUsableInProject).not.toHaveBeenCalled();
		});
	});

	describe('executeInline routing', () => {
		it('invokes the LangChain tool when the node implements supplyData', async () => {
			const invoke = vi.fn().mockResolvedValue('wiki-result');
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: toolDescription,
					supplyData: vi.fn().mockResolvedValue({ response: { invoke } }),
				}),
			);

			const result = await executor.executeInline({
				nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [{ json: { query: 'n8n' } }],
				projectId: 'p-1',
			});

			expect(invoke).toHaveBeenCalledWith({ query: 'n8n' });
			expect(result).toEqual({
				status: 'success',
				data: [{ json: { response: 'wiki-result' } }],
			});
		});

		it.each([new Error('upstream 500'), 'upstream 500'])(
			'returns an error result when the supplyData tool invocation throws %s',
			async (error) => {
				const invoke = vi.fn().mockRejectedValue(error);
				nodeTypes.getByNameAndVersion.mockReturnValue(
					mockNodeType({
						description: toolDescription,
						supplyData: vi.fn().mockResolvedValue({ response: { invoke } }),
					}),
				);

				const result = await executor.executeInline({
					nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
					nodeTypeVersion: 1,
					nodeParameters: {},
					inputData: [{ json: {} }],
					projectId: 'p-1',
				});

				expect(result.status).toBe('error');
				expect(result.error).toBe('upstream 500');
				expect(result).not.toHaveProperty('violations');
			},
		);

		it('returns an error result when the node does not expose a valid LangChain tool', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: toolDescription,
					supplyData: vi.fn().mockResolvedValue({ response: undefined }),
				}),
			);

			const result = await executor.executeInline({
				nodeType: '@n8n/n8n-nodes-langchain.brokenTool',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('error');
			expect(result.error).toMatch(/did not return a valid LangChain tool/);
		});

		it('returns an error result when a direct-execute node has no execute method', async () => {
			// Plain object (not mock<>) — vitest-mock-extended auto-proxies *every*
			// property access as a callable, which would make the supplyData
			// routing check match and send us down the wrong path.
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
			} as unknown as INodeType);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('error');
			expect(result.error).toMatch(/does not have an execute method/);
		});

		it('surfaces a clear error when supplyData returns a StructuredToolkit (multi-tool dispatch unsupported)', async () => {
			// MCP client nodes legitimately return a toolkit wrapping N tools;
			// the ephemeral runtime treats one ref as one invocable target, so
			// this path must fail with an explicit message rather than silently
			// invoke a non-existent `.invoke` on the toolkit.
			const toolkit = new StructuredToolkit([
				mock<StructuredToolkit['tools'][number]>({ name: 'list-docs' }),
				mock<StructuredToolkit['tools'][number]>({ name: 'read-doc' }),
			]);
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: toolDescription,
					supplyData: vi.fn().mockResolvedValue({ response: toolkit }),
				}),
			);

			const result = await executor.executeInline({
				nodeType: '@n8n/n8n-nodes-langchain.mcpClientTool',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [{ json: {} }],
				projectId: 'p-1',
			});

			expect(result.status).toBe('error');
			expect(result.error).toMatch(/StructuredToolkit.*multi-tool dispatch/);
		});
	});

	describe('executeInline → executeNodeDirectly (nodes without supplyData)', () => {
		// Use plain objects so `typeof nodeType.supplyData === 'function'`
		// reliably returns false — vitest-mock-extended auto-proxies every
		// property as callable, which would route us to the supplyData path.

		it('passes the project ID to data table helpers', async () => {
			const getDataTableProxy = vi.fn().mockResolvedValue({});
			mockGetBase.mockResolvedValue({
				'data-table': { dataTableProxyProvider: { getDataTableProxy } },
			});
			const execute = vi.fn(async function (this: IExecuteFunctions) {
				await this.helpers.getDataTableProxy?.('table-id');
				return [[{ json: { ok: true } }]];
			});
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute,
			} as unknown as INodeType);

			await executor.executeInline({
				nodeType: 'n8n-nodes-base.dataTableTool',
				nodeTypeVersion: 1.1,
				nodeParameters: {},
				inputData: [{ json: {} }],
				projectId: 'p-1',
			});

			expect(getDataTableProxy).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				'table-id',
				'p-1',
			);
		});

		it('does not add data table project context for other node types', async () => {
			const additionalData = {};
			mockGetBase.mockResolvedValue(additionalData);
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute: vi.fn().mockResolvedValue([[{ json: { ok: true } }]]),
			} as unknown as INodeType);

			await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [{ json: {} }],
				projectId: 'p-1',
			});

			expect(additionalData).not.toHaveProperty('dataTableProjectId');
		});

		it('runs nodeType.execute and returns its first output batch on success', async () => {
			const execute = vi.fn().mockResolvedValue([[{ json: { ok: true, count: 3 } }]]);
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute,
			} as unknown as INodeType);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: { channel: '#general', text: 'hi' },
				inputData: [{ json: { userId: 'u-1' } }],
				projectId: 'p-1',
			});

			expect(execute).toHaveBeenCalledTimes(1);
			expect(result).toEqual({ status: 'success', data: [{ json: { ok: true, count: 3 } }] });
		});

		it('lets a node read an explicitly granted input file', async () => {
			const binaryDataService = mock<BinaryDataService>();
			binaryDataService.getAsBuffer.mockResolvedValue(Buffer.from('file contents'));
			Container.set(BinaryDataService, binaryDataService);
			mockGetBase.mockResolvedValue({
				binaryDataAccess: {
					grant: vi.fn(),
					isGranted: vi.fn().mockReturnValue(false),
					isAllowed: vi.fn(
						async (id: string, _workflowId: string, grantedIds?: string[]) =>
							grantedIds?.includes(id) === true,
					),
				},
			});
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute: vi.fn(async function (this: IExecuteFunctions) {
					const contents = await this.helpers.getBinaryDataBuffer(0, 'data');
					return [[{ json: { contents: contents.toString() } }]];
				}),
			} as unknown as INodeType);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.fileTool',
				nodeTypeVersion: 1,
				nodeParameters: {},
				binaryDataAccess: ['filesystem-v2:file-1'],
				inputData: [
					{
						json: {},
						binary: {
							data: {
								id: 'filesystem-v2:file-1',
								data: 'filesystem-v2',
								mimeType: 'text/plain',
							},
						},
					},
				],
				projectId: 'p-1',
			});

			expect(result).toEqual({
				status: 'success',
				data: [{ json: { contents: 'file contents' } }],
				binaryDataAccess: ['filesystem-v2:file-1'],
			});
		});

		it('rejects reading an input file that was not granted', async () => {
			const binaryDataService = mock<BinaryDataService>();
			Container.set(BinaryDataService, binaryDataService);
			mockGetBase.mockResolvedValue({
				binaryDataAccess: {
					grant: vi.fn(),
					isGranted: vi.fn().mockReturnValue(false),
					isAllowed: vi.fn(
						async (id: string, _workflowId: string, grantedIds?: string[]) =>
							grantedIds?.includes(id) === true,
					),
				},
			});
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute: vi.fn(async function (this: IExecuteFunctions) {
					await this.helpers.getBinaryDataBuffer(0, 'data');
					return [[{ json: { ok: true } }]];
				}),
			} as unknown as INodeType);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.fileTool',
				nodeTypeVersion: 1,
				nodeParameters: {},
				binaryDataAccess: [],
				inputData: [
					{
						json: {},
						binary: {
							data: {
								id: 'filesystem-v2:file-1',
								data: 'filesystem-v2',
								mimeType: 'text/plain',
							},
						},
					},
				],
				projectId: 'p-1',
			});

			expect(result).toEqual({
				status: 'error',
				data: [],
				error: 'This binary data is not available to the current workflow.',
			});
			expect(binaryDataService.getAsBuffer).not.toHaveBeenCalled();
		});

		it.each([new Error('upstream 500'), 'upstream 500'])(
			'returns an error result when nodeType.execute throws %s',
			async (error) => {
				const execute = vi.fn().mockRejectedValue(error);
				nodeTypes.getByNameAndVersion.mockReturnValue({
					description: toolDescription,
					execute,
				} as unknown as INodeType);

				const result = await executor.executeInline({
					nodeType: 'n8n-nodes-base.slack',
					nodeTypeVersion: 1,
					nodeParameters: {},
					inputData: [],
					projectId: 'p-1',
				});

				expect(result.status).toBe('error');
				expect(result.error).toBe('upstream 500');
				expect(result).not.toHaveProperty('violations');
			},
		);

		it('returns an error when execute resolves without an output array', async () => {
			// Downstream consumers expect NodeExecutionData[] — resolving with
			// `null` or a truthy-but-not-array value must not leak through as
			// `status: 'success'`.
			const execute = vi.fn().mockResolvedValue(null);
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute,
			} as unknown as INodeType);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('error');
			expect(result.error).toMatch(/No output data/);
		});

		it('returns an error when execute resolves with an empty output array', async () => {
			const execute = vi.fn().mockResolvedValue([]);
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute,
			} as unknown as INodeType);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('error');
			expect(result.error).toMatch(/No output data/);
		});
	});

	describe('node type policy', () => {
		const blocked = () =>
			new PolicyViolationError([
				{
					kind: 'node-type-unavailable',
					checkId: 'node-type-availability',
					message: 'Node type "n8n-nodes-base.dateTimeTool" is blocked by an instance policy',
					subject: 'n8n-nodes-base.dateTimeTool',
					subjectType: 'nodeType',
					scope: 'instance',
				},
			]);

		// The workflow it calls is policed when it starts; the stand-in node never runs.
		it('does not police an expression evaluation, which runs no node', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
			} as unknown as INodeType);

			await expect(
				executor.evaluateExpressions(
					{
						nodeType: '@n8n/n8n-nodes-langchain.toolWorkflow',
						nodeTypeVersion: 2.2,
						nodeParameters: {},
						projectId: 'p-1',
					},
					{},
					[],
				),
			).resolves.toEqual({});
			expect(policyEnforcementService.enforceWorkflowStart).not.toHaveBeenCalled();
		});

		it('polices the node as a one-node workflow in the tool project', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute: vi.fn().mockResolvedValue([[{ json: { ok: true } }]]),
			} as unknown as INodeType);

			await executor.executeInline({
				nodeType: 'n8n-nodes-base.dateTimeTool',
				nodeTypeVersion: 2,
				nodeParameters: {},
				inputData: [{ json: {} }],
				projectId: 'p-1',
			});

			expect(policyEnforcementService.enforceWorkflowStart).toHaveBeenCalledWith(
				{
					workflow: {
						id: null,
						name: 'Target Node',
						nodes: [
							expect.objectContaining({ type: 'n8n-nodes-base.dateTimeTool', typeVersion: 2 }),
						],
						artifactKind: 'agent',
					},
					projectId: 'p-1',
				},
				{ kind: 'system', reason: 'execution' },
			);
		});

		it("returns a tool error carrying the refusal's violations, and never runs a blocked node", async () => {
			const execute = vi.fn();
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute,
			} as unknown as INodeType);
			const refusal = blocked();
			policyEnforcementService.enforceWorkflowStart.mockRejectedValueOnce(refusal);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.dateTimeTool',
				nodeTypeVersion: 2,
				nodeParameters: {},
				inputData: [{ json: {} }],
				projectId: 'p-1',
			});

			expect(result).toEqual({
				status: 'error',
				data: [],
				error: expect.stringContaining('is blocked by an instance policy'),
				violations: refusal.violations,
			});
			expect(execute).not.toHaveBeenCalled();
		});

		it("never runs supplyData for a blocked native tool node, and carries the refusal's violations", async () => {
			const supplyData = vi.fn();
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: toolDescription, supplyData }),
			);
			const refusal = blocked();
			policyEnforcementService.enforceWorkflowStart.mockRejectedValueOnce(refusal);

			const result = await executor.executeInline({
				nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [{ json: { input: 'n8n' } }],
				projectId: 'p-1',
			});

			expect(result.status).toBe('error');
			expect(result.violations).toEqual(refusal.violations);
			expect(supplyData).not.toHaveBeenCalled();
		});

		it('skips schema introspection for a blocked node instead of failing the agent build', async () => {
			const supplyData = vi.fn();
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: toolDescription, supplyData }),
			);
			policyEnforcementService.enforceWorkflowStart.mockRejectedValueOnce(blocked());

			const result = await executor.introspectSupplyDataToolSchema({
				projectId: 'p-1',
				nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
				nodeTypeVersion: 1,
				nodeParameters: {},
			});

			expect(result).toBeNull();
			expect(supplyData).not.toHaveBeenCalled();
		});
	});

	describe('supplyLanguageModel', () => {
		const chatModelDescription: INodeTypeDescription = {
			...toolDescription,
			name: 'eUrouterChatModel',
			outputs: [NodeConnectionTypes.AiLanguageModel],
			usableAsTool: undefined,
			credentials: [{ name: 'eUrouterApi', required: true }],
		};
		const request = {
			projectId: 'p-1',
			nodeType: 'n8n-nodes-eurouter.eUrouterChatModel',
			nodeTypeVersion: 1,
			nodeParameters: { model: 'mistral-small' },
			credentials: { eUrouterApi: { id: 'c1', name: 'Old name' } },
		};

		/** The decrypted data of the node's credential, which the executor reads for the URL checks. */
		function givenCredentialData(data: ICredentialDataDecryptedObject) {
			const credentialsHelper = mock<ICredentialsHelper>();
			credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
			credentialsHelper.getDecrypted.mockResolvedValue(data);
			mockGetBase.mockResolvedValue({ credentialsHelper });
			return credentialsHelper;
		}

		const checkUrl =
			(url: string) =>
			async (__: unknown, { assertAllowedUrl }: ModelEndpointChecks) =>
				assertAllowedUrl(url);
		const checkRequestUrl =
			(url: string) =>
			async (__: unknown, { assertAllowedRequestUrl }: ModelEndpointChecks) =>
				assertAllowedRequestUrl(url);

		beforeEach(() => {
			givenCredentialData({ apiKey: 'key' });
		});

		/** A chat model node whose `supplyData` returns `response`, with a credential usable in the project. */
		function givenChatModelNode(
			supplyData = vi.fn(async () => ({ response: { type: 'openai' } })),
		) {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: chatModelDescription, supplyData }),
			);
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				mock<CredentialsEntity>({ id: 'c1', name: 'EUrouter', type: 'eUrouterApi' }),
			]);
			return supplyData;
		}

		it('returns the model that the node supplies with the verified credential', async () => {
			const model = { type: 'openai' };
			const supplyData = givenChatModelNode(vi.fn(async () => ({ response: model })));
			const onModel = vi.fn(async () => 'built');

			const result = await executor.supplyLanguageModel(request, onModel);

			expect(result).toBe('built');
			expect(logger.warn).not.toHaveBeenCalled();
			expect(onModel).toHaveBeenCalledWith(model, {
				egressFilter: expect.anything(),
				assertAllowedUrl: expect.any(Function),
				assertAllowedRequestUrl: expect.any(Function),
			});
			const context = supplyData.mock.contexts[0] as ISupplyDataFunctions;
			expect(context.getNode().credentials).toEqual({
				eUrouterApi: { id: 'c1', name: 'EUrouter' },
			});
		});

		it('does not run the node when the run policy of the project blocks it', async () => {
			const supplyData = givenChatModelNode();
			const refusal = new Error('Node type is blocked by a policy');
			policyEnforcementService.enforceWorkflowStart.mockRejectedValueOnce(refusal);
			const onModel = vi.fn(async () => undefined);

			await expect(executor.supplyLanguageModel(request, onModel)).rejects.toBe(refusal);

			expect(policyEnforcementService.enforceWorkflowStart).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: request.projectId }),
				{ kind: 'system', reason: 'execution' },
			);
			expect(supplyData).not.toHaveBeenCalled();
			expect(onModel).not.toHaveBeenCalled();
		});

		/** A chat model node whose resources record when they close. */
		function givenClosableChatModelNode(events: string[]) {
			givenChatModelNode(
				vi.fn(async () => ({
					response: { type: 'openai' },
					closeFunction: async () => {
						events.push('closed');
					},
				})),
			);
		}

		it('closes the resources of the node after the model is built', async () => {
			const events: string[] = [];
			givenClosableChatModelNode(events);

			await executor.supplyLanguageModel(request, async () => {
				events.push('built');
			});

			expect(events).toEqual(['built', 'closed']);
		});

		it('closes the resources of the node when the model fails to build', async () => {
			const events: string[] = [];
			givenClosableChatModelNode(events);

			await expect(
				executor.supplyLanguageModel(request, async () => {
					throw new Error('No model');
				}),
			).rejects.toThrow('No model');

			expect(events).toEqual(['closed']);
		});

		it('returns the model when a resource of the node fails to close', async () => {
			givenChatModelNode(
				vi.fn(async () => ({
					response: { type: 'openai' },
					closeFunction: async () => {
						throw new Error('Close failed');
					},
				})),
			);

			await expect(executor.supplyLanguageModel(request, async () => 'built')).resolves.toBe(
				'built',
			);
			expect(logger.warn).toHaveBeenCalledWith('Error closing a resource', {
				resource: 'model',
				error: new Error('Close failed'),
			});
		});

		it('does not run a node with a language model output but without supplyData', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: chatModelDescription, supplyData: undefined }),
			);

			await expect(
				executor.supplyLanguageModel(
					request,
					vi.fn(async () => undefined),
				),
			).rejects.toThrow(
				'Node "n8n-nodes-eurouter.eUrouterChatModel" does not supply a language model',
			);
		});

		it('does not run a node that does not supply a language model', async () => {
			const supplyData = vi.fn<NonNullable<INodeType['supplyData']>>();
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: toolDescription, supplyData }),
			);

			await expect(
				executor.supplyLanguageModel(
					request,
					vi.fn(async () => undefined),
				),
			).rejects.toThrow(
				'Node "n8n-nodes-eurouter.eUrouterChatModel" does not supply a language model',
			);
			expect(supplyData).not.toHaveBeenCalled();
			expect(credentialsRepository.findCredentialsUsableInProject).not.toHaveBeenCalled();
		});

		describe('with a credential that allows only some domains', () => {
			const restrictToAllowedDomains = 'domains';

			beforeEach(() => {
				givenChatModelNode();
				givenCredentialData({
					apiKey: 'key',
					allowedHttpRequestDomains: restrictToAllowedDomains,
					allowedDomains: '*.eurouter.ai',
				});
			});

			it('allows a base URL in the allowed domains of the credential', async () => {
				await expect(
					executor.supplyLanguageModel(request, checkUrl('https://api.eurouter.ai/v1')),
				).resolves.toBeUndefined();
			});

			it('allows a request in the allowed domains of a credential without a URL to pin', async () => {
				await expect(
					executor.supplyLanguageModel(
						request,
						checkRequestUrl('https://api.eurouter.ai/v1/chat/completions'),
					),
				).resolves.toBeUndefined();
			});

			it('rejects a base URL outside the allowed domains of the credential', async () => {
				await expect(
					executor.supplyLanguageModel(request, checkUrl('https://other.example/v1')),
				).rejects.toThrow('other.example');
			});
		});

		it('allows any base URL when the credential has no URL to pin', async () => {
			givenChatModelNode();
			givenCredentialData({ apiKey: 'key', allowedHttpRequestDomains: 'none' });

			await expect(
				executor.supplyLanguageModel(request, checkUrl('https://other.example/v1')),
			).resolves.toBeUndefined();
		});

		describe('with a credential that pins its URL', () => {
			const pinnedUrl = 'https://api.eurouter.ai/v1';

			beforeEach(() => {
				givenChatModelNode();
				givenCredentialData({ apiKey: 'key', url: pinnedUrl, allowedHttpRequestDomains: 'none' });
			});

			it('allows the pinned URL as the base URL', async () => {
				await expect(
					executor.supplyLanguageModel(request, checkUrl('https://api.eurouter.ai/v1')),
				).resolves.toBeUndefined();
			});

			it.each(['https://api.eurouter.ai/v1/proxy', 'https://api.eurouter.ai/v1?region=eu'])(
				'rejects %s as the base URL, which is not the pinned URL',
				async (url) => {
					await expect(executor.supplyLanguageModel(request, checkUrl(url))).rejects.toThrow(
						'Domain not allowed',
					);
				},
			);

			it.each([
				'https://api.eurouter.ai/v1',
				'https://api.eurouter.ai/v1?stream=true',
				'https://api.eurouter.ai/v1/chat/completions',
			])('allows a request to %s, which is the pinned URL or below it', async (url) => {
				await expect(
					executor.supplyLanguageModel(request, checkRequestUrl(url)),
				).resolves.toBeUndefined();
			});

			it.each([
				'https://api.eurouter.ai/v2/chat/completions',
				'https://api.eurouter.ai/v1-other',
				'https://other.example/v1/chat/completions',
			])('rejects a request to %s, which is outside the pinned URL', async (url) => {
				await expect(executor.supplyLanguageModel(request, checkRequestUrl(url))).rejects.toThrow(
					'Domain not allowed',
				);
			});

			describe('with query parameters', () => {
				const pinnedWithQuery = `${pinnedUrl}?deployment=eu`;

				beforeEach(() => {
					givenCredentialData({
						apiKey: 'key',
						url: pinnedWithQuery,
						allowedHttpRequestDomains: 'none',
					});
				});

				it('allows a request below the pinned URL that keeps its query parameters', async () => {
					await expect(
						executor.supplyLanguageModel(
							request,
							checkRequestUrl(`${pinnedUrl}/chat/completions?deployment=eu&stream=true`),
						),
					).resolves.toBeUndefined();
				});

				it.each([
					`${pinnedUrl}/chat/completions`,
					`${pinnedUrl}/chat/completions?deployment=us`,
					`${pinnedUrl}/chat/completions?deployment=eu&deployment=us`,
				])(
					'rejects a request to %s, which changes a query parameter of the pinned URL',
					async (url) => {
						await expect(
							executor.supplyLanguageModel(request, checkRequestUrl(url)),
						).rejects.toThrow('Domain not allowed');
					},
				);
			});

			it('rejects a request URL that cannot be parsed', async () => {
				await expect(
					executor.supplyLanguageModel(request, checkRequestUrl('api.eurouter.ai/v1/chat')),
				).rejects.toThrow('Domain not allowed');
			});

			it('rejects a request when the pinned URL cannot be parsed', async () => {
				givenCredentialData({
					apiKey: 'key',
					url: 'api.eurouter.ai/v1',
					allowedHttpRequestDomains: 'none',
				});

				await expect(
					executor.supplyLanguageModel(request, checkRequestUrl(`${pinnedUrl}/chat/completions`)),
				).rejects.toThrow('Domain not allowed');
			});

			it('rejects a request that keeps only one of two values of a pinned query parameter', async () => {
				givenCredentialData({
					apiKey: 'key',
					url: `${pinnedUrl}?deployment=eu&deployment=fr`,
					allowedHttpRequestDomains: 'none',
				});

				await expect(
					executor.supplyLanguageModel(
						request,
						checkRequestUrl(`${pinnedUrl}/chat/completions?deployment=eu&deployment=us`),
					),
				).rejects.toThrow('Domain not allowed');
			});

			it('allows a request below a pinned URL that ends with a slash', async () => {
				givenCredentialData({
					apiKey: 'key',
					url: `${pinnedUrl}/`,
					allowedHttpRequestDomains: 'none',
				});

				await expect(
					executor.supplyLanguageModel(request, checkRequestUrl(`${pinnedUrl}/chat/completions`)),
				).resolves.toBeUndefined();
			});
		});

		describe('with a node that has a credential for each auth mode', () => {
			const withTwoAuthModes: INodeTypeDescription = {
				...chatModelDescription,
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [
							{ name: 'API Key', value: 'apiKey' },
							{ name: 'OAuth2', value: 'oAuth2' },
						],
						default: 'apiKey',
					},
				],
				credentials: [
					{ name: 'eUrouterApi', displayOptions: { show: { authentication: ['apiKey'] } } },
					{ name: 'eUrouterOAuth2Api', displayOptions: { show: { authentication: ['oAuth2'] } } },
				],
			};
			const withBothCredentials = {
				...request,
				nodeParameters: { authentication: 'apiKey' },
				credentials: {
					eUrouterApi: { id: 'c1', name: 'EUrouter' },
					eUrouterOAuth2Api: { id: 'c2', name: 'EUrouter OAuth' },
				},
			};

			beforeEach(() => {
				nodeTypes.getByNameAndVersion.mockReturnValue(
					mockNodeType({
						description: withTwoAuthModes,
						supplyData: vi.fn(async () => ({ response: { type: 'openai' } })),
					}),
				);
				const storedCredentials = [
					mock<CredentialsEntity>({ id: 'c1', name: 'EUrouter', type: 'eUrouterApi' }),
					mock<CredentialsEntity>({ id: 'c2', name: 'EUrouter OAuth', type: 'eUrouterOAuth2Api' }),
				];
				credentialsRepository.findCredentialsUsableInProject.mockImplementation(
					async (_projectId, ids = []) => storedCredentials.filter(({ id }) => ids.includes(id)),
				);
			});

			it('does not read a credential that the node parameters hide', async () => {
				const credentialsHelper = givenCredentialData({ apiKey: 'key' });

				await executor.supplyLanguageModel(
					withBothCredentials,
					checkUrl('https://api.eurouter.ai/v1'),
				);

				expect(credentialsHelper.getDecrypted).toHaveBeenCalledTimes(1);
				expect(credentialsHelper.getDecrypted.mock.lastCall?.[1]).toMatchObject({ id: 'c1' });
			});

			it('reads the credential that the current node parameters show', async () => {
				const credentialsHelper = mock<ICredentialsHelper>();
				credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
				credentialsHelper.getDecrypted.mockResolvedValue({ apiKey: 'key' });
				mockGetBase.mockResolvedValue({
					credentialsHelper,
					currentNodeParameters: { authentication: 'oAuth2' },
				});

				await executor.supplyLanguageModel(
					withBothCredentials,
					checkUrl('https://api.eurouter.ai/v1'),
				);

				expect(credentialsHelper.getDecrypted).toHaveBeenCalledTimes(1);
				expect(credentialsHelper.getDecrypted.mock.lastCall?.[1]).toMatchObject({ id: 'c2' });
			});
		});

		it('does not read a credential that the node type does not declare', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: { ...chatModelDescription, credentials: undefined },
					supplyData: vi.fn(async () => ({ response: { type: 'openai' } })),
				}),
			);
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				mock<CredentialsEntity>({ id: 'c1', name: 'EUrouter', type: 'eUrouterApi' }),
			]);
			const credentialsHelper = givenCredentialData({ apiKey: 'key' });

			await executor.supplyLanguageModel(request, checkUrl('https://api.eurouter.ai/v1'));

			expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
		});

		it('does not read a Gateway credential for the URL checks', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: chatModelDescription,
					supplyData: vi.fn(async () => ({ response: { type: 'openai' } })),
				}),
			);
			const credentialsHelper = givenCredentialData({ apiKey: 'key' });
			const checkUrls = async (__: unknown, { assertAllowedUrl }: ModelEndpointChecks) => {
				assertAllowedUrl('https://api.eurouter.ai/v1');
				assertAllowedUrl('https://api.eurouter.ai/v1/moved');
			};

			await executor.supplyLanguageModel(
				{
					...request,
					credentials: { eUrouterApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true } },
				},
				checkUrls,
			);

			expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
		});

		it('does not run the node when its credential is not usable in the project', async () => {
			const supplyData = vi.fn<NonNullable<INodeType['supplyData']>>();
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: chatModelDescription, supplyData }),
			);
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([]);

			await expect(
				executor.supplyLanguageModel(
					request,
					vi.fn(async () => undefined),
				),
			).rejects.toThrow('is not accessible');
			expect(supplyData).not.toHaveBeenCalled();
		});
	});

	describe('introspectSupplyDataToolSchema', () => {
		it('returns the schema a structured tool exposes', async () => {
			const schema = { type: 'object', properties: { query: { type: 'string' } } };
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: toolDescription,
					supplyData: vi.fn().mockResolvedValue({
						response: { invoke: vi.fn(), schema },
					}),
				}),
			);

			const result = await executor.introspectSupplyDataToolSchema({
				projectId: 'p-1',
				nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
				nodeTypeVersion: 1,
				nodeParameters: {},
			});

			expect(result).toBe(schema);
		});

		it('returns null without running supplyData when the credential is not shared with the project', async () => {
			const supplyData = vi.fn();
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: toolDescription, supplyData }),
			);
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([]);
			credentialAccessRepository.findCredentialNames.mockResolvedValue([
				{ id: 'c1', name: 'Current Slack' },
			]);

			const result = await executor.introspectSupplyDataToolSchema({
				projectId: 'p-1',
				nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
				nodeTypeVersion: 1,
				nodeParameters: {},
				credentials: { slackApi: { id: 'c1', name: 'Old Slack' } },
			});

			expect(result).toBeNull();
			expect(supplyData).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith('supplyData tool introspection failed', {
				nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
				error: 'Credential "Current Slack" with ID "c1" is not accessible or does not exist.',
			});
		});

		it('logs a non-Error credential lookup failure during introspection', async () => {
			credentialsRepository.findCredentialsUsableInProject.mockRejectedValue('lookup failed');

			const result = await executor.introspectSupplyDataToolSchema({
				projectId: 'p-1',
				nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
				nodeTypeVersion: 1,
				nodeParameters: {},
				credentials: { slackApi: { id: 'c1', name: 'Prod Slack' } },
			});

			expect(result).toBeNull();
			expect(logger.warn).toHaveBeenCalledWith('supplyData tool introspection failed', {
				nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
				error: 'lookup failed',
			});
		});

		it('uses verified credentials when running supplyData', async () => {
			const schema = { type: 'object', properties: { query: { type: 'string' } } };
			let observedCredentials: Record<string, INodeCredentialsDetails> | undefined;
			const supplyData = vi.fn(function (this: ISupplyDataFunctions) {
				observedCredentials = this.getNode().credentials;
				return { response: { invoke: vi.fn(), schema } };
			});
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({ description: toolDescription, supplyData }),
			);
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				mock<CredentialsEntity>({
					id: 'c1',
					name: 'Prod Slack',
					type: 'slackApi',
				}),
			]);

			const result = await executor.introspectSupplyDataToolSchema({
				projectId: 'p-1',
				nodeType: '@n8n/n8n-nodes-langchain.toolWikipedia',
				nodeTypeVersion: 1,
				nodeParameters: {},
				credentials: {
					slackApi: { id: 'c1', name: 'Prod Slack', __aiGatewayManaged: false },
				},
			});

			expect(supplyData).toHaveBeenCalledTimes(1);
			expect(observedCredentials).toEqual({
				slackApi: { id: 'c1', name: 'Prod Slack' },
			});
			expect(result).toBe(schema);
		});

		it('returns null when the tool has no structured schema (base Tool/DynamicTool)', async () => {
			const dynamicTool = new DynamicTool({
				name: 'thinking_tool',
				description: 'Think about something',
				func: async (input) => input,
			});
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: toolDescription,
					supplyData: vi.fn().mockResolvedValue({
						response: dynamicTool,
					}),
				}),
			);

			const result = await executor.introspectSupplyDataToolSchema({
				projectId: 'p-1',
				nodeType: '@n8n/n8n-nodes-langchain.toolBasic',
				nodeTypeVersion: 1,
				nodeParameters: {},
			});

			expect(result).toBeNull();
		});

		it('returns null for a StructuredToolkit response (per-method introspection not yet wired)', async () => {
			// Toolkit carries N tools, each with its own schema — there's no
			// single schema to advertise, so we fall back to the factory's
			// `{ input: string }` default rather than crash on `.schema` lookup.
			const toolkit = new StructuredToolkit([
				mock<StructuredToolkit['tools'][number]>({ name: 'list-docs' }),
			]);
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: toolDescription,
					supplyData: vi.fn().mockResolvedValue({ response: toolkit }),
				}),
			);

			const result = await executor.introspectSupplyDataToolSchema({
				projectId: 'p-1',
				nodeType: '@n8n/n8n-nodes-langchain.mcpClientTool',
				nodeTypeVersion: 1,
				nodeParameters: {},
			});

			expect(result).toBeNull();
		});

		it('swallows introspection errors and returns null (keeps tool registration robust)', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: toolDescription,
					supplyData: vi.fn().mockRejectedValue(new Error('MCP server unreachable')),
				}),
			);

			const result = await executor.introspectSupplyDataToolSchema({
				projectId: 'p-1',
				nodeType: '@n8n/n8n-nodes-langchain.mcpClientTool',
				nodeTypeVersion: 1,
				nodeParameters: {},
			});

			expect(result).toBeNull();
			// Warn-level so MCP/credential introspection bugs surface in dev — a
			// silent failure here would let the LLM be told a different schema
			// than the one it's invoked against.
			expect(logger.warn).toHaveBeenCalledWith(
				'supplyData tool introspection failed',
				expect.objectContaining({ error: 'MCP server unreachable' }),
			);
		});
	});

	describe('executeInline → eval instrumentation', () => {
		it('applies the additionalData decoration and node name override when set', async () => {
			let executedNodeName: string | undefined;
			const execute = vi.fn().mockImplementation(async function (this: {
				getNode(): { name: string };
			}) {
				executedNodeName = this.getNode().name;
				return [[{ json: { ok: true } }]];
			});
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute,
			} as unknown as INodeType);

			const base: Record<string, unknown> = { credentialsHelper: {} };
			mockGetBase.mockResolvedValue(base);
			const configureAdditionalData = vi.fn((additionalData: Record<string, unknown>) => {
				additionalData.evalLlmMockHandler = vi.fn();
			});

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
				nodeName: 'Slack_Tool',
				configureAdditionalData: configureAdditionalData as unknown as (
					additionalData: IWorkflowExecuteAdditionalData,
				) => void,
			});

			expect(result.status).toBe('success');
			expect(configureAdditionalData).toHaveBeenCalledTimes(1);
			expect(configureAdditionalData).toHaveBeenCalledWith(base);
			expect(base.evalLlmMockHandler).toBeDefined();
			expect(executedNodeName).toBe('Slack_Tool');
		});

		it('keeps the default node name and untouched additionalData when unset', async () => {
			let executedNodeName: string | undefined;
			const execute = vi.fn().mockImplementation(async function (this: {
				getNode(): { name: string };
			}) {
				executedNodeName = this.getNode().name;
				return [[{ json: {} }]];
			});
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: toolDescription,
				execute,
			} as unknown as INodeType);

			const base: Record<string, unknown> = {};
			mockGetBase.mockResolvedValue(base);

			const result = await executor.executeInline({
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 1,
				nodeParameters: {},
				inputData: [],
				projectId: 'p-1',
			});

			expect(result.status).toBe('success');
			expect(executedNodeName).toBe('Target Node');
			expect(base.evalLlmMockHandler).toBeUndefined();
		});
	});

	it('resolves expressions in standalone tool contexts with the VM engine', async () => {
		await Expression.initExpressionEngine({
			engine: 'vm',
			bridgeTimeout: 1000,
			bridgeMemoryLimit: 128,
			poolSize: 1,
			maxCodeCacheSize: 10,
		});

		try {
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mockNodeType({
					description: {
						...toolDescription,
						properties: [
							{
								displayName: 'Value',
								name: 'value',
								type: 'string',
								default: '',
							},
						],
					},
					async supplyData(this: ISupplyDataFunctions) {
						const resolvedValue = this.getNodeParameter('value', 0);
						return {
							response: {
								invoke: async () => resolvedValue,
							},
						};
					},
				}),
			);

			const result = await executor.executeInline({
				nodeType: '@n8n/n8n-nodes-langchain.toolHttpRequest',
				nodeTypeVersion: 1,
				nodeParameters: { value: '={{ 1 + 1 }}' },
				inputData: [{ json: {} }],
				projectId: 'p-1',
			});

			expect(result).toEqual({
				status: 'success',
				data: [{ json: { response: 2 } }],
			});

			mockGetBase.mockResolvedValue({ variables: { increment: '3' } });
			const tool = {
				nodeType: '@n8n/n8n-nodes-langchain.toolWorkflow',
				nodeTypeVersion: 2.2,
				nodeParameters: {},
				projectId: 'p-1',
			};
			await expect(
				executor.evaluateExpressions(
					tool,
					{
						count: '={{ $json.count + Number($vars.increment) }}',
						options: '={{ { enabled: true, items: [1, 2] } }}',
						date: '={{ $now.toISODate() }}',
					},
					[{ json: { count: 4 } }],
				),
			).resolves.toEqual({
				count: 7,
				options: { enabled: true, items: [1, 2] },
				date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
			});
			await expect(
				executor.evaluateExpressions(tool, { broken: '={{ 1 + }}' }, []),
			).rejects.toThrow('Cannot resolve input "broken"');
			// A failed expression must release the single isolate for the next call.
			await expect(
				executor.evaluateExpressions(tool, { count: '={{ $json.count }}' }, [
					{ json: { count: 9 } },
				]),
			).resolves.toEqual({ count: 9 });
		} finally {
			await Expression.disposeExpressionEngine();
		}
	});
});

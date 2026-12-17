import { NodesConfig } from '@n8n/config';
import type { WorkflowEntity, WorkflowHistoryRepository, WorkflowRepository } from '@n8n/db';
import { PolicyCheckMetadata, type PolicedWorkflow } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { INode, INodeType } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { AgentPolicyService } from '@/modules/agents/agent-policy.service';

import type { NodeTypes } from '@/node-types';
import { withInlineAgentToolNodes } from '@/policy/policed-agent-nodes';

import { SoftExcludePolicyCheck } from '../node-soft-exclude.policy-check';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import type { SoftExcludeEntry } from '@/node-soft-exclude/node-soft-exclude.types';

const reason = { message: 'The Git node is deprecated.' };

const node = (overrides: Partial<INode> = {}): INode => ({
	id: 'git-1',
	name: 'Git',
	type: 'n8n-nodes-base.git',
	typeVersion: 1,
	position: [0, 0],
	parameters: { operation: 'clone' },
	...overrides,
});

const workflow = (nodes: INode[], id: string | null = 'wf-1'): PolicedWorkflow => ({
	id,
	name: 'Workflow',
	nodes,
});

describe('SoftExcludePolicyCheck', () => {
	const nodeTypes = mock<NodeTypes>();
	const workflowRepository = mock<WorkflowRepository>();
	const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
	const agentPolicyService = mock<AgentPolicyService>();
	Container.set(AgentPolicyService, agentPolicyService);
	let softExclude: NodeSoftExcludeService;
	let check: SoftExcludePolicyCheck;

	const withEntries = async (entries: SoftExcludeEntry[]) => {
		softExclude = new NodeSoftExcludeService(mock(), new NodesConfig());
		softExclude.registerSource({ id: 'test', load: async () => entries });
		await softExclude.load();
		check = new SoftExcludePolicyCheck(
			softExclude,
			nodeTypes,
			workflowRepository,
			workflowHistoryRepository,
		);
	};

	const stored = (nodes: INode[], activeVersionId: string | null = null) =>
		workflowRepository.findDraftNodesAndLiveVersionId.mockResolvedValue({
			id: 'wf-1',
			nodes,
			activeVersionId,
		} as WorkflowEntity);

	beforeEach(async () => {
		vi.resetAllMocks();
		nodeTypes.getByNameAndVersion.mockReturnValue(
			mock<INodeType>({
				description: {
					name: 'n8n-nodes-base.git',
					properties: [
						{ displayName: 'Operation', name: 'operation', type: 'string', default: '' },
					],
				},
			}),
		);
		workflowHistoryRepository.findNodesByVersionIds.mockResolvedValue([]);
		await withEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'blocked', reason }]);
	});

	it('registers itself as a policy check', () => {
		expect(Container.get(PolicyCheckMetadata).getClasses()).toContain(SoftExcludePolicyCheck);
	});

	describe('onWorkflowSave', () => {
		const save = async (nodes: INode[], storedNodes: INode[] | null) =>
			await check.onWorkflowSave({
				workflow: workflow(nodes),
				storedWorkflow: storedNodes ? workflow(storedNodes) : null,
				projectId: null,
			});

		it('refuses adding a blocked node', async () => {
			const { violations } = await save([node()], []);

			expect(violations).toEqual([
				{
					kind: 'node-type-deprecated',
					checkId: 'node-soft-exclude',
					message:
						'Cannot add or change the "n8n-nodes-base.git" node ("Git"): The Git node is deprecated. Remove it from the workflow.',
					subject: 'n8n-nodes-base.git',
					subjectType: 'nodeType',
					scope: 'instance',
					managedBy: 'n8n',
				},
			]);
		});

		it('refuses a blocked node in a new workflow', async () => {
			expect((await save([node()], null)).violations).toHaveLength(1);
		});

		it('refuses changing the parameters of a blocked node', async () => {
			const { violations } = await save([node({ parameters: { operation: 'push' } })], [node()]);

			expect(violations).toHaveLength(1);
		});

		it('allows an unchanged or moved blocked node', async () => {
			expect((await save([node()], [node()])).violations).toEqual([]);
			expect((await save([node({ position: [300, 200] })], [node()])).violations).toEqual([]);
		});

		it('refuses the AI tool variant of a blocked node', async () => {
			const tool = node({ id: 'tool-1', type: 'n8n-nodes-base.gitTool' });

			expect((await save([tool], [])).violations).toEqual([
				expect.objectContaining({ subject: 'n8n-nodes-base.gitTool' }),
			]);
		});

		it('refuses adding an excluded node', async () => {
			await withEntries([{ nodeType: 'n8n-nodes-base.git', mode: 'excluded', reason }]);

			expect((await save([node()], [])).violations).toEqual([
				expect.objectContaining({ kind: 'node-type-unavailable', subject: 'n8n-nodes-base.git' }),
			]);
		});

		it('ignores nodes that soft exclude does not cover', async () => {
			const other = node({ id: 'set-1', type: 'n8n-nodes-base.set' });

			expect((await save([other], [])).violations).toEqual([]);
		});

		it('allows a node that N8N_OVERRIDE_SOFT_EXCLUDE lists', async () => {
			const nodesConfig = new NodesConfig();
			nodesConfig.overrideSoftExclude = ['n8n-nodes-base.git'];
			softExclude = new NodeSoftExcludeService(mock(), nodesConfig);
			softExclude.registerSource({
				id: 'test',
				load: async () => [{ nodeType: 'n8n-nodes-base.git', mode: 'blocked', reason }],
			});
			await softExclude.load();
			check = new SoftExcludePolicyCheck(
				softExclude,
				nodeTypes,
				workflowRepository,
				workflowHistoryRepository,
			);

			expect((await save([node()], [])).violations).toEqual([]);
		});
	});

	describe('onWorkflowPublish', () => {
		const publish = async (nodes: INode[]) =>
			await check.onWorkflowPublish({ workflow: workflow(nodes), projectId: null });

		it('allows a blocked node that is unchanged from the draft', async () => {
			stored([node()]);

			expect((await publish([node()])).violations).toEqual([]);
		});

		it('allows a blocked node that is unchanged from the live version', async () => {
			const live = node({ parameters: { operation: 'pull' } });
			stored([node()], 'live-version');
			workflowHistoryRepository.findNodesByVersionIds.mockResolvedValue([
				{ versionId: 'live-version', nodes: [live] },
			]);

			expect((await publish([live])).violations).toEqual([]);
			expect(workflowHistoryRepository.findNodesByVersionIds).toHaveBeenCalledWith([
				'live-version',
			]);
		});

		it('refuses an older version whose blocked node differs from the draft and the live version', async () => {
			stored([node()]);

			const { violations } = await publish([node({ parameters: { operation: 'push' } })]);

			expect(violations).toHaveLength(1);
		});

		it('allows an unchanged blocked tool of an inline agent', async () => {
			const messageAnAgent = node({
				id: 'agent-node',
				name: 'Message an Agent',
				type: 'n8n-nodes-base.messageAnAgent',
				parameters: {
					agentSource: 'inline',
					inlineAgent: {
						config: {
							tools: [
								{
									type: 'node',
									name: 'Commit',
									node: {
										nodeType: 'n8n-nodes-base.gitTool',
										nodeTypeVersion: 1,
										nodeParameters: {},
									},
								},
							],
						},
					},
				},
			});
			stored([messageAnAgent]);

			// The enforcement adds the inline agent tools to the incoming workflow.
			const { violations } = await publish([...withInlineAgentToolNodes([messageAnAgent])]);

			expect(violations).toEqual([]);
		});

		it('reads nothing when the version has no soft-excluded node', async () => {
			const { violations } = await publish([node({ type: 'n8n-nodes-base.set' })]);

			expect(violations).toEqual([]);
			expect(workflowRepository.findDraftNodesAndLiveVersionId).not.toHaveBeenCalled();
		});

		describe('for an agent', () => {
			const publishAgent = async (nodes: INode[]) =>
				await check.onWorkflowPublish({
					workflow: { ...workflow(nodes, 'agent-1'), artifactKind: 'agent' },
					projectId: null,
				});

			it('compares with the stored agent, not with a workflow of the same id', async () => {
				agentPolicyService.findStoredNodes.mockResolvedValue([[node()]]);

				expect((await publishAgent([node()])).violations).toEqual([]);
				expect(agentPolicyService.findStoredNodes).toHaveBeenCalledWith('agent-1');
				expect(workflowRepository.findDraftNodesAndLiveVersionId).not.toHaveBeenCalled();
			});

			it('allows a blocked tool that is unchanged from the published version', async () => {
				const live = node({ parameters: { operation: 'pull' } });
				agentPolicyService.findStoredNodes.mockResolvedValue([[node()], [live]]);

				expect((await publishAgent([live])).violations).toEqual([]);
			});

			it('refuses a blocked tool when the agent does not exist', async () => {
				agentPolicyService.findStoredNodes.mockResolvedValue([]);

				expect((await publishAgent([node()])).violations).toHaveLength(1);
			});
		});
	});

	describe('onContentImport', () => {
		it('refuses a blocked node in an imported workflow that does not exist yet', async () => {
			workflowRepository.findDraftNodesAndLiveVersionId.mockResolvedValue(null);

			const { violations } = await check.onContentImport({
				workflow: workflow([node()]),
				projectId: null,
				transport: 'source-control',
			});

			expect(violations).toHaveLength(1);
		});

		it('allows an import that keeps the blocked node of the stored workflow', async () => {
			stored([node()]);

			const { violations } = await check.onContentImport({
				workflow: workflow([node()]),
				projectId: null,
				transport: 'cli',
			});

			expect(violations).toEqual([]);
		});

		it('ignores a credential import', async () => {
			const { violations } = await check.onContentImport({
				credential: { id: null, type: 'gitPassword' },
				projectId: null,
				transport: 'cli',
			});

			expect(violations).toEqual([]);
		});
	});
});

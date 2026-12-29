import { LockAcquisitionTimeoutError } from '@n8n/backend-common';
import type { LockService, Logger, ModuleRegistry } from '@n8n/backend-common';
import type { WorkflowEntity, WorkflowHistoryRepository, WorkflowRepository } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { AgentPolicyService } from '@/modules/agents/agent-policy.service';
import type { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

import type { HardeningRuleState } from '../database/entities/hardening-rule-state.entity';
import type { HardeningRuleStateRepository } from '../database/repositories/hardening-rule-state.repository';
import { GitNodeRule } from '../rules/git-node.rule';
import { startupRules } from '../rules/index';
import { NodeHardeningRule } from '../rules/node-hardening-rule';
import { HardeningRulesSoftExcludeSource } from '../hardening-rules-soft-exclude.source';
import { HardeningRuleRegistry } from '../hardening-rule-registry.service';
import { HardeningRuleRunner } from '../hardening-rule-runner.service';
import { HardeningRuleScanner } from '../hardening-rule-scanner';

const node = (type: string, typeVersion = 1) => ({ type, typeVersion }) as INode;

const workflow = (id: string, nodes: INode[], overrides: Partial<WorkflowEntity> = {}) =>
	({ id, nodes, versionId: `v-${id}`, activeVersionId: null, ...overrides }) as WorkflowEntity;

const row = (overrides: Partial<HardeningRuleState> = {}) =>
	({
		ruleId: 'git-node-risk',
		ranAt: new Date('2026-01-01'),
		scanResult: { decision: 'resolved' },
		...overrides,
	}) as HardeningRuleState;

const grouped = (...nodes: INode[]) => {
	const map = new Map<string, INode[]>();
	for (const n of nodes) map.set(n.type, [...(map.get(n.type) ?? []), n]);
	return map;
};

@Service()
class VersionRule extends NodeHardeningRule {
	readonly nodeType = 'n8n-nodes-base.git';

	override readonly version = 1;

	getMetadata() {
		return { id: 'git-v1', description: 'Old Git' };
	}
}

describe('NodeHardeningRule', () => {
	it('decides "kept" when a workflow uses the node', () => {
		const scan = new GitNodeRule().startScan();
		scan.inspectWorkflow('1', grouped(node('n8n-nodes-base.git')));
		scan.inspectWorkflow('2', grouped(node('n8n-nodes-base.set')));

		expect(scan.produceResult()).toEqual({ decision: 'kept' });
	});

	it('decides "kept" when a workflow uses the node only as an AI tool', () => {
		for (const type of ['n8n-nodes-base.gitTool', 'n8n-nodes-base.gitHitlTool']) {
			const scan = new GitNodeRule().startScan();
			scan.inspectWorkflow('1', grouped(node(type)));

			expect(scan.produceResult()).toEqual({ decision: 'kept' });
		}
	});

	it('decides "resolved" when no workflow uses the node', () => {
		const scan = new GitNodeRule().startScan();
		scan.inspectWorkflow('1', grouped(node('n8n-nodes-base.github')));

		expect(scan.produceResult()).toEqual({ decision: 'resolved' });
	});

	it('matches only the version that a version rule names', () => {
		const scan = new VersionRule().startScan();
		scan.inspectWorkflow('1', grouped(node('n8n-nodes-base.git', 1.1)));

		expect(scan.produceResult()).toEqual({ decision: 'resolved' });
	});

	it('keeps the state of two scans apart', () => {
		const rule = new GitNodeRule();
		const first = rule.startScan();
		const second = rule.startScan();
		first.inspectWorkflow('1', grouped(node('n8n-nodes-base.git')));

		expect(second.produceResult()).toEqual({ decision: 'resolved' });
	});
});

describe('HardeningRuleRegistry', () => {
	it('registers the rule classes it gets, in their order', () => {
		const registry = new HardeningRuleRegistry(mock<Logger>());

		registry.registerRules([GitNodeRule, VersionRule]);

		expect(registry.getStartupRules().map((rule) => rule.getMetadata().id)).toEqual([
			'git-node-risk',
			'git-v1',
		]);
	});

	it('skips a rule whose id is already registered', () => {
		const logger = mock<Logger>();
		const registry = new HardeningRuleRegistry(logger);

		registry.registerRules([GitNodeRule, GitNodeRule]);

		expect(registry.getStartupRules()).toHaveLength(1);
		expect(logger.warn).toHaveBeenCalledWith('Skipping a hardening rule with a duplicate id', {
			ruleId: 'git-node-risk',
		});
	});

	it('lists the Git node rule as a startup rule', () => {
		expect(startupRules).toContain(GitNodeRule);
	});
});

describe('HardeningRulesSoftExcludeSource', () => {
	const registry = mock<HardeningRuleRegistry>();
	const repository = mock<HardeningRuleStateRepository>();
	const logger = mock<Logger>();
	const source = new HardeningRulesSoftExcludeSource(logger, registry, repository);

	beforeEach(() => {
		registry.getNodeRules.mockReturnValue([new GitNodeRule()]);
	});

	it.each([
		['resolved', 'excluded'],
		['kept', 'blocked'],
	] as const)('maps decision %s to %s', async (decision, mode) => {
		repository.findAll.mockResolvedValue([row({ scanResult: { decision } })]);

		expect(await source.load()).toEqual([
			{
				nodeType: 'n8n-nodes-base.git',
				version: undefined,
				mode,
				reason: { message: expect.stringContaining('The Git node is deprecated') },
			},
		]);
	});

	it('gives no entry for a rule that has not run', async () => {
		repository.findAll.mockResolvedValue([]);

		expect(await source.load()).toEqual([]);
	});

	it('gives no entry and warns when the stored result does not match the rule schema', async () => {
		repository.findAll.mockResolvedValue([row({ scanResult: { decision: 'maybe' } })]);

		expect(await source.load()).toEqual([]);
		expect(logger.warn).toHaveBeenCalledWith(
			'Ignoring a stored hardening rule result with an unknown shape',
			{ ruleId: 'git-node-risk' },
		);
	});
});

describe('HardeningRuleScanner', () => {
	const workflowRepository = mock<WorkflowRepository>();
	const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
	const moduleRegistry = mock<ModuleRegistry>();
	const agentPolicyService = mock<AgentPolicyService>();
	Container.set(AgentPolicyService, agentPolicyService);
	const scanner = new HardeningRuleScanner(
		mock<Logger>(),
		workflowRepository,
		workflowHistoryRepository,
		moduleRegistry,
	);

	const gitTool = {
		type: 'node',
		name: 'Commit',
		node: { nodeType: 'n8n-nodes-base.gitTool', nodeTypeVersion: 1, nodeParameters: {} },
	};

	const agentToolNode = (type: string) =>
		({ id: 'agent-tool-0', name: 'Commit', type, typeVersion: 1 }) as INode;

	beforeEach(() => {
		vi.resetAllMocks();
		workflowHistoryRepository.findNodesByVersionIds.mockResolvedValue([]);
		agentPolicyService.findStoredNodesPage.mockResolvedValue([]);
	});

	it('scans once for all rules, with one prefilter that holds every node type', async () => {
		workflowRepository.findHardeningScanPage.mockResolvedValue([
			workflow('1', [node('n8n-nodes-base.git', 1)]),
		]);

		const decisions = await scanner.scan([new GitNodeRule(), new VersionRule()]);

		expect(workflowRepository.findHardeningScanPage).toHaveBeenCalledTimes(1);
		expect(workflowRepository.findHardeningScanPage).toHaveBeenCalledWith(undefined, 100, [
			'n8n-nodes-base.git',
		]);
		expect(decisions).toEqual(
			new Map([
				['git-node-risk', { decision: 'kept' }],
				['git-v1', { decision: 'kept' }],
			]),
		);
	});

	it('pages with the id of the last workflow until a page is not full', async () => {
		const fullPage = Array.from({ length: 100 }, (_, i) => workflow(`w${i}`, []));
		workflowRepository.findHardeningScanPage
			.mockResolvedValueOnce(fullPage)
			.mockResolvedValueOnce([workflow('last', [])]);

		await scanner.scan([new GitNodeRule()]);

		expect(workflowRepository.findHardeningScanPage).toHaveBeenCalledTimes(2);
		expect(workflowRepository.findHardeningScanPage).toHaveBeenLastCalledWith('w99', 100, [
			'n8n-nodes-base.git',
		]);
	});

	it('finds the node in a published version that differs from the draft', async () => {
		workflowRepository.findHardeningScanPage.mockResolvedValue([
			workflow('1', [], { activeVersionId: 'published', versionId: 'draft' }),
		]);
		workflowHistoryRepository.findNodesByVersionIds.mockResolvedValue([
			{ versionId: 'published', nodes: [node('n8n-nodes-base.git')] },
		]);

		expect((await scanner.scan([new GitNodeRule()])).get('git-node-risk')).toEqual({
			decision: 'kept',
		});
	});

	it('logs how many workflows it scanned and how long it took', async () => {
		const logger = mock<Logger>();
		const loggingScanner = new HardeningRuleScanner(
			logger,
			workflowRepository,
			workflowHistoryRepository,
			moduleRegistry,
		);
		workflowRepository.findHardeningScanPage.mockResolvedValue([
			workflow('1', [node('n8n-nodes-base.git')]),
			workflow('2', []),
		]);

		await loggingScanner.scan([new GitNodeRule()]);

		expect(logger.info).toHaveBeenCalledWith(
			expect.stringMatching(
				/^Hardening rules scanned 2 workflows and 0 agents in \d+\.\d{2} seconds$/,
			),
			expect.objectContaining({ ruleIds: ['git-node-risk'] }),
		);
	});

	it('finds the node as a tool of an inline agent in a workflow', async () => {
		workflowRepository.findHardeningScanPage.mockResolvedValue([
			workflow('1', [
				{
					id: 'n1',
					name: 'Message an Agent',
					type: 'n8n-nodes-base.messageAnAgent',
					typeVersion: 2,
					position: [0, 0],
					parameters: { agentSource: 'inline', inlineAgent: { config: { tools: [gitTool] } } },
				},
			]),
		]);

		expect((await scanner.scan([new GitNodeRule()])).get('git-node-risk')).toEqual({
			decision: 'kept',
		});
	});

	it('finds the node as a tool of an agent, and pages agents by id', async () => {
		moduleRegistry.isActive.mockReturnValue(true);
		workflowRepository.findHardeningScanPage.mockResolvedValue([]);
		const fullPage = Array.from({ length: 100 }, (_, i) => ({ id: `a${i}`, stored: [[]] }));
		agentPolicyService.findStoredNodesPage
			.mockResolvedValueOnce(fullPage)
			.mockResolvedValueOnce([
				{ id: 'last', stored: [[], [agentToolNode('n8n-nodes-base.gitTool')]] },
			]);

		expect((await scanner.scan([new GitNodeRule()])).get('git-node-risk')).toEqual({
			decision: 'kept',
		});
		expect(moduleRegistry.isActive).toHaveBeenCalledWith('agents');
		expect(agentPolicyService.findStoredNodesPage).toHaveBeenLastCalledWith('a99', 100);
	});

	it('reads no agents when the agents module is not active', async () => {
		moduleRegistry.isActive.mockReturnValue(false);
		workflowRepository.findHardeningScanPage.mockResolvedValue([]);
		agentPolicyService.findStoredNodesPage.mockResolvedValue([
			{ id: 'a1', stored: [[agentToolNode('n8n-nodes-base.gitTool')]] },
		]);

		expect((await scanner.scan([new GitNodeRule()])).get('git-node-risk')).toEqual({
			decision: 'resolved',
		});
		expect(agentPolicyService.findStoredNodesPage).not.toHaveBeenCalled();
	});

	it('gives no result to a rule that failed to inspect a workflow', async () => {
		workflowRepository.findHardeningScanPage.mockResolvedValue([workflow('1', [])]);
		const failingRule = new GitNodeRule();
		vi.spyOn(failingRule, 'startScan').mockReturnValue({
			inspectWorkflow: () => {
				throw new Error('broken');
			},
			produceResult: () => ({ decision: 'resolved' }),
		});

		expect((await scanner.scan([failingRule])).has('git-node-risk')).toBe(false);
	});

	it('skips workflows whose nodes are not an array, and nodes without a type', async () => {
		workflowRepository.findHardeningScanPage.mockResolvedValue([
			workflow('1', 'broken' as unknown as INode[]),
			workflow('2', [null, { name: 'no type' }] as unknown as INode[]),
		]);

		expect((await scanner.scan([new GitNodeRule()])).get('git-node-risk')).toEqual({
			decision: 'resolved',
		});
	});
});

describe('HardeningRuleRunner', () => {
	const rule = new GitNodeRule();
	const registry = mock<HardeningRuleRegistry>();
	const repository = mock<HardeningRuleStateRepository>();
	const scanner = mock<HardeningRuleScanner>();
	const lockService = mock<LockService>();
	const nodeSoftExclude = mock<NodeSoftExcludeService>();
	const logger = mock<Logger>();
	const runner = new HardeningRuleRunner(
		logger,
		registry,
		scanner,
		repository,
		lockService,
		nodeSoftExclude,
	);

	beforeEach(() => {
		vi.resetAllMocks();
		registry.getStartupRules.mockReturnValue([rule]);
		lockService.withLease.mockImplementation(
			async (_ns, _key, fn) => await fn(new AbortController().signal),
		);
		scanner.scan.mockResolvedValue(new Map([['git-node-risk', { decision: 'resolved' }]]));
	});

	it('runs a rule without a row and stores its scan result', async () => {
		repository.findAll.mockResolvedValue([]);

		expect(await runner.runStartupRules()).toBe(true);

		expect(scanner.scan).toHaveBeenCalledWith([rule]);
		expect(repository.insertResults).toHaveBeenCalledWith([
			expect.objectContaining({ ruleId: 'git-node-risk', scanResult: { decision: 'resolved' } }),
		]);
	});

	it('never runs a rule again once it has a row', async () => {
		repository.findAll.mockResolvedValue([row()]);

		expect(await runner.runStartupRules()).toBe(false);

		expect(lockService.withLease).not.toHaveBeenCalled();
		expect(scanner.scan).not.toHaveBeenCalled();
	});

	it('does not scan when another main wrote the row while this one waited for the lock', async () => {
		repository.findAll.mockResolvedValueOnce([]).mockResolvedValueOnce([row()]);

		expect(await runner.runStartupRules()).toBe(false);

		expect(scanner.scan).not.toHaveBeenCalled();
	});

	it('waits for the lock for a limited time', async () => {
		repository.findAll.mockResolvedValue([]);

		await runner.runStartupRules();

		expect(lockService.withLease).toHaveBeenCalledWith(
			expect.anything(),
			expect.any(String),
			expect.any(Function),
			{ waitTimeoutMs: 60_000 },
		);
	});

	describe('runAtStartup', () => {
		it('tells the running instances to reload when a rule decides', async () => {
			repository.findAll.mockResolvedValue([]);

			await runner.runAtStartup();

			expect(nodeSoftExclude.publishReload).toHaveBeenCalled();
		});

		it('tells no instance to reload when no rule decides', async () => {
			repository.findAll.mockResolvedValue([row()]);

			await runner.runAtStartup();

			expect(nodeSoftExclude.publishReload).not.toHaveBeenCalled();
		});

		it('logs a failed run and does not throw, so the startup continues', async () => {
			const error = new Error('database timeout');
			repository.findAll.mockResolvedValue([]);
			scanner.scan.mockRejectedValue(error);

			await expect(runner.runAtStartup()).resolves.toBeUndefined();

			expect(repository.insertResults).not.toHaveBeenCalled();
			expect(nodeSoftExclude.publishReload).not.toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledWith('Hardening rules failed to run at startup', {
				error,
			});
		});

		it('logs a warning and does not throw when the lock is not available in time', async () => {
			const error = new LockAcquisitionTimeoutError('timed out');
			repository.findAll.mockResolvedValue([]);
			lockService.withLease.mockRejectedValue(error);

			await expect(runner.runAtStartup()).resolves.toBeUndefined();

			expect(scanner.scan).not.toHaveBeenCalled();
			expect(nodeSoftExclude.publishReload).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				'Hardening rules did not run at startup: the lock is not available',
				{ error },
			);
			expect(logger.error).not.toHaveBeenCalled();
		});
	});
});

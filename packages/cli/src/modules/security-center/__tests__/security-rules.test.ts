import { LockAcquisitionTimeoutError } from '@n8n/backend-common';
import type { LockService, Logger } from '@n8n/backend-common';
import type { WorkflowEntity, WorkflowHistoryRepository, WorkflowRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

import type { SecurityRuleState } from '../database/entities/security-rule-state.entity';
import type { SecurityRuleStateRepository } from '../database/repositories/security-rule-state.repository';
import { GitNodeRule } from '../rules/git-node.rule';
import { startupRules } from '../rules/index';
import { NodeSecurityRule } from '../rules/node-security-rule';
import { SecurityCenterSoftExcludeSource } from '../security-center-soft-exclude.source';
import { SecurityRuleRegistry } from '../security-rule-registry.service';
import { SecurityRuleRunner } from '../security-rule-runner.service';
import { SecurityRuleScanner } from '../security-rule-scanner';

const node = (type: string, typeVersion = 1) => ({ type, typeVersion }) as INode;

const workflow = (id: string, nodes: INode[], overrides: Partial<WorkflowEntity> = {}) =>
	({ id, nodes, versionId: `v-${id}`, activeVersionId: null, ...overrides }) as WorkflowEntity;

const row = (overrides: Partial<SecurityRuleState> = {}) =>
	({
		ruleId: 'git-node-risk',
		ranAt: new Date('2026-01-01'),
		decision: 'resolved',
		...overrides,
	}) as SecurityRuleState;

const grouped = (...nodes: INode[]) => {
	const map = new Map<string, INode[]>();
	for (const n of nodes) map.set(n.type, [...(map.get(n.type) ?? []), n]);
	return map;
};

@Service()
class VersionRule extends NodeSecurityRule {
	readonly nodeType = 'n8n-nodes-base.git';

	override readonly version = 1;

	getMetadata() {
		return { id: 'git-v1', description: 'Old Git' };
	}
}

describe('NodeSecurityRule', () => {
	it('decides "kept" when a workflow uses the node', () => {
		const scan = new GitNodeRule().startScan();
		scan.inspectWorkflow('1', grouped(node('n8n-nodes-base.git')));
		scan.inspectWorkflow('2', grouped(node('n8n-nodes-base.set')));

		expect(scan.produceResult()).toBe('kept');
	});

	it('decides "kept" when a workflow uses the node only as an AI tool', () => {
		for (const type of ['n8n-nodes-base.gitTool', 'n8n-nodes-base.gitHitlTool']) {
			const scan = new GitNodeRule().startScan();
			scan.inspectWorkflow('1', grouped(node(type)));

			expect(scan.produceResult()).toBe('kept');
		}
	});

	it('decides "resolved" when no workflow uses the node', () => {
		const scan = new GitNodeRule().startScan();
		scan.inspectWorkflow('1', grouped(node('n8n-nodes-base.github')));

		expect(scan.produceResult()).toBe('resolved');
	});

	it('matches only the version that a version rule names', () => {
		const scan = new VersionRule().startScan();
		scan.inspectWorkflow('1', grouped(node('n8n-nodes-base.git', 1.1)));

		expect(scan.produceResult()).toBe('resolved');
	});

	it('keeps the state of two scans apart', () => {
		const rule = new GitNodeRule();
		const first = rule.startScan();
		const second = rule.startScan();
		first.inspectWorkflow('1', grouped(node('n8n-nodes-base.git')));

		expect(second.produceResult()).toBe('resolved');
	});
});

describe('SecurityRuleRegistry', () => {
	it('registers the rule classes it gets, in their order', () => {
		const registry = new SecurityRuleRegistry(mock<Logger>());

		registry.registerRules([GitNodeRule, VersionRule]);

		expect(registry.getStartupRules().map((rule) => rule.getMetadata().id)).toEqual([
			'git-node-risk',
			'git-v1',
		]);
	});

	it('skips a rule whose id is already registered', () => {
		const logger = mock<Logger>();
		const registry = new SecurityRuleRegistry(logger);

		registry.registerRules([GitNodeRule, GitNodeRule]);

		expect(registry.getStartupRules()).toHaveLength(1);
		expect(logger.warn).toHaveBeenCalledWith('Skipping a security rule with a duplicate id', {
			ruleId: 'git-node-risk',
		});
	});

	it('lists the Git node rule as a startup rule', () => {
		expect(startupRules).toContain(GitNodeRule);
	});
});

describe('SecurityCenterSoftExcludeSource', () => {
	const registry = mock<SecurityRuleRegistry>();
	const repository = mock<SecurityRuleStateRepository>();
	const source = new SecurityCenterSoftExcludeSource(registry, repository);

	beforeEach(() => {
		registry.getNodeRules.mockReturnValue([new GitNodeRule()]);
	});

	it.each([
		['resolved', 'excluded'],
		['kept', 'blocked'],
	] as const)('maps decision %s to %s', async (decision, mode) => {
		repository.findAll.mockResolvedValue([row({ decision })]);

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
});

describe('SecurityRuleScanner', () => {
	const workflowRepository = mock<WorkflowRepository>();
	const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
	const scanner = new SecurityRuleScanner(
		mock<Logger>(),
		workflowRepository,
		workflowHistoryRepository,
	);

	beforeEach(() => {
		vi.resetAllMocks();
		workflowHistoryRepository.findNodesByVersionIds.mockResolvedValue([]);
	});

	it('scans once for all rules, with one prefilter that holds every node type', async () => {
		workflowRepository.findSecurityScanPage.mockResolvedValue([
			workflow('1', [node('n8n-nodes-base.git', 1)]),
		]);

		const decisions = await scanner.scan([new GitNodeRule(), new VersionRule()]);

		expect(workflowRepository.findSecurityScanPage).toHaveBeenCalledTimes(1);
		expect(workflowRepository.findSecurityScanPage).toHaveBeenCalledWith(undefined, 100, [
			'n8n-nodes-base.git',
		]);
		expect(decisions).toEqual(
			new Map([
				['git-node-risk', 'kept'],
				['git-v1', 'kept'],
			]),
		);
	});

	it('pages with the id of the last workflow until a page is not full', async () => {
		const fullPage = Array.from({ length: 100 }, (_, i) => workflow(`w${i}`, []));
		workflowRepository.findSecurityScanPage
			.mockResolvedValueOnce(fullPage)
			.mockResolvedValueOnce([workflow('last', [])]);

		await scanner.scan([new GitNodeRule()]);

		expect(workflowRepository.findSecurityScanPage).toHaveBeenCalledTimes(2);
		expect(workflowRepository.findSecurityScanPage).toHaveBeenLastCalledWith('w99', 100, [
			'n8n-nodes-base.git',
		]);
	});

	it('finds the node in a published version that differs from the draft', async () => {
		workflowRepository.findSecurityScanPage.mockResolvedValue([
			workflow('1', [], { activeVersionId: 'published', versionId: 'draft' }),
		]);
		workflowHistoryRepository.findNodesByVersionIds.mockResolvedValue([
			{ versionId: 'published', nodes: [node('n8n-nodes-base.git')] },
		]);

		expect((await scanner.scan([new GitNodeRule()])).get('git-node-risk')).toBe('kept');
	});

	it('logs how many workflows it scanned and how long it took', async () => {
		const logger = mock<Logger>();
		const loggingScanner = new SecurityRuleScanner(
			logger,
			workflowRepository,
			workflowHistoryRepository,
		);
		workflowRepository.findSecurityScanPage.mockResolvedValue([
			workflow('1', [node('n8n-nodes-base.git')]),
			workflow('2', []),
		]);

		await loggingScanner.scan([new GitNodeRule()]);

		expect(logger.info).toHaveBeenCalledWith(
			expect.stringMatching(/^Security rules scanned 2 workflows in \d+\.\d{2} seconds$/),
			expect.objectContaining({ ruleIds: ['git-node-risk'] }),
		);
	});

	it('gives no result to a rule that failed to inspect a workflow', async () => {
		workflowRepository.findSecurityScanPage.mockResolvedValue([workflow('1', [])]);
		const failingRule = new GitNodeRule();
		vi.spyOn(failingRule, 'startScan').mockReturnValue({
			inspectWorkflow: () => {
				throw new Error('broken');
			},
			produceResult: () => 'resolved',
		});

		expect((await scanner.scan([failingRule])).has('git-node-risk')).toBe(false);
	});

	it('skips workflows whose nodes are not an array, and nodes without a type', async () => {
		workflowRepository.findSecurityScanPage.mockResolvedValue([
			workflow('1', 'broken' as unknown as INode[]),
			workflow('2', [null, { name: 'no type' }] as unknown as INode[]),
		]);

		expect((await scanner.scan([new GitNodeRule()])).get('git-node-risk')).toBe('resolved');
	});
});

describe('SecurityRuleRunner', () => {
	const rule = new GitNodeRule();
	const registry = mock<SecurityRuleRegistry>();
	const repository = mock<SecurityRuleStateRepository>();
	const scanner = mock<SecurityRuleScanner>();
	const lockService = mock<LockService>();
	const nodeSoftExclude = mock<NodeSoftExcludeService>();
	const logger = mock<Logger>();
	const runner = new SecurityRuleRunner(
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
		scanner.scan.mockResolvedValue(new Map([['git-node-risk', 'resolved']]));
	});

	it('runs a rule without a row and stores its decision', async () => {
		repository.findAll.mockResolvedValue([]);

		expect(await runner.runStartupRules()).toBe(true);

		expect(scanner.scan).toHaveBeenCalledWith([rule]);
		expect(repository.insertResults).toHaveBeenCalledWith([
			expect.objectContaining({ ruleId: 'git-node-risk', decision: 'resolved' }),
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
			expect(logger.error).toHaveBeenCalledWith('Security rules failed to run at startup', {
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
				'Security rules did not run at startup: the lock is not available',
				{ error },
			);
			expect(logger.error).not.toHaveBeenCalled();
		});
	});
});

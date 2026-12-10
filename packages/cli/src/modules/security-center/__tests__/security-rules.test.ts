import type { Logger } from '@n8n/backend-common';
import type { WorkflowEntity, WorkflowHistoryRepository, WorkflowRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { SecurityRuleState } from '../database/entities/security-rule-state.entity';
import type { SecurityRuleStateRepository } from '../database/repositories/security-rule-state.repository';
import { GitNodeRule } from '../rules/git-node.rule';
import { startupRules } from '../rules/index';
import { NodeSecurityRule } from '../rules/node-security-rule';
import { SecurityCenterSoftExcludeSource } from '../security-center-soft-exclude.source';
import { SecurityRuleRegistry } from '../security-rule-registry.service';
import { SecurityRuleScanner } from '../security-rule-scanner';
import { toItemState } from '../security-rule-state';
import type { ISecurityStartupRule, SecurityRuleScan } from '../security-rule.types';

const node = (type: string, typeVersion = 1) => ({ type, typeVersion }) as INode;

const workflow = (id: string, nodes: INode[], overrides: Partial<WorkflowEntity> = {}) =>
	({
		id,
		name: `Workflow ${id}`,
		nodes,
		versionId: `v-${id}`,
		activeVersionId: null,
		updatedAt: new Date('2026-01-01'),
		isArchived: false,
		...overrides,
	}) as WorkflowEntity;

const row = (overrides: Partial<SecurityRuleState>) =>
	({
		ruleId: 'git-node-risk',
		ranAt: new Date('2026-01-01'),
		decision: 'resolved',
		override: null,
		overriddenById: null,
		overriddenAt: null,
		...overrides,
	}) as SecurityRuleState;

@Service()
class VersionRule extends NodeSecurityRule {
	readonly nodeType = 'n8n-nodes-base.git';

	override readonly version = 1;

	getMetadata() {
		return { id: 'git-v1', title: 'Git v1', description: 'Old Git', severity: 'low' as const };
	}
}

describe('NodeSecurityRule', () => {
	it('decides "kept" when a workflow uses the node', () => {
		const scan = new GitNodeRule().startScan();
		scan.inspectWorkflow('1', new Map([['n8n-nodes-base.git', [node('n8n-nodes-base.git')]]]));
		scan.inspectWorkflow('2', new Map([['n8n-nodes-base.set', [node('n8n-nodes-base.set')]]]));

		expect(scan.produceResult()).toEqual({ decision: 'kept', affectedWorkflowIds: ['1'] });
	});

	it('decides "resolved" when no workflow uses the node', () => {
		const scan = new GitNodeRule().startScan();
		scan.inspectWorkflow('1', new Map());

		expect(scan.produceResult()).toEqual({ decision: 'resolved', affectedWorkflowIds: [] });
	});

	it('matches only the version that a version rule names', () => {
		const scan = new VersionRule().startScan();
		scan.inspectWorkflow('1', new Map([['n8n-nodes-base.git', [node('n8n-nodes-base.git', 1.1)]]]));

		expect(scan.produceResult().decision).toBe('resolved');
	});

	it('keeps the state of two scans apart', () => {
		const rule = new GitNodeRule();
		const first = rule.startScan();
		const second = rule.startScan();
		first.inspectWorkflow('1', new Map([['n8n-nodes-base.git', [node('n8n-nodes-base.git')]]]));

		expect(second.produceResult().affectedWorkflowIds).toEqual([]);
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
		expect(registry.getRule('git-v1')).toBeInstanceOf(VersionRule);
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

describe('toItemState', () => {
	it.each([
		[undefined, 'pending'],
		[row({ decision: 'resolved' }), 'resolvedAutomatically'],
		[row({ decision: 'kept' }), 'actionRecommended'],
		[row({ decision: 'kept', override: 'resolved' }), 'resolvedByOwner'],
	] as const)('maps %o to %s', (stored, state) => {
		expect(toItemState(stored)).toBe(state);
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
		['resolved', null, 'excluded'],
		['kept', null, 'blocked'],
		['kept', 'resolved', 'excluded'],
	] as const)('maps decision %s with override %s to %s', async (decision, override, mode) => {
		repository.findAll.mockResolvedValue([row({ decision, override })]);

		expect(await source.load()).toEqual([
			{
				nodeType: 'n8n-nodes-base.git',
				version: undefined,
				mode,
				reason: {
					message: expect.stringContaining('Git node is risky'),
					link: '/settings/security-center/git-node-risk',
				},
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

		const { results } = await scanner.scan([new GitNodeRule(), new VersionRule()]);

		expect(workflowRepository.findSecurityScanPage).toHaveBeenCalledTimes(1);
		expect(workflowRepository.findSecurityScanPage).toHaveBeenCalledWith(undefined, 100, [
			'n8n-nodes-base.git',
		]);
		expect(results.get('git-node-risk')?.affectedWorkflowIds).toEqual(['1']);
		expect(results.get('git-v1')?.affectedWorkflowIds).toEqual(['1']);
	});

	it('counts the workflows that use the node only as an AI tool', async () => {
		workflowRepository.findSecurityScanPage.mockResolvedValue([
			workflow('tool', [node('n8n-nodes-base.gitTool', 1)]),
			workflow('hitl', [node('n8n-nodes-base.gitHitlTool', 1)]),
			workflow('other', [node('n8n-nodes-base.github', 1)]),
		]);

		const { results } = await scanner.scan([new GitNodeRule()]);

		expect(results.get('git-node-risk')).toEqual({
			decision: 'kept',
			affectedWorkflowIds: ['tool', 'hitl'],
		});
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

		const { results, affectedWorkflows } = await scanner.scan([new GitNodeRule()]);

		expect(results.get('git-node-risk')?.decision).toBe('kept');
		expect(affectedWorkflows.get('1')?.name).toBe('Workflow 1');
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
			expect.objectContaining({ ruleIds: ['git-node-risk'], affectedWorkflows: 1 }),
		);
	});

	describe('instance rules', () => {
		const instanceScan = mock<SecurityRuleScan>();
		const instanceRule = mock<ISecurityStartupRule>({ prefilterNodeTypes: undefined });

		beforeEach(() => {
			instanceRule.getMetadata.mockReturnValue({
				id: 'instance-rule',
				title: 'Instance',
				description: 'Checks the instance',
				severity: 'high',
				scope: 'instance',
			});
			instanceRule.startScan.mockReturnValue(instanceScan);
			instanceScan.produceResult.mockReturnValue({ decision: 'kept', affectedWorkflowIds: [] });
		});

		it('reads no workflow when only instance rules scan', async () => {
			const { results } = await scanner.scan([instanceRule]);

			expect(workflowRepository.findSecurityScanPage).not.toHaveBeenCalled();
			expect(results.get('instance-rule')?.decision).toBe('kept');
		});

		it('keeps the prefilter of the workflow rules and gives no workflow to an instance rule', async () => {
			workflowRepository.findSecurityScanPage.mockResolvedValue([
				workflow('1', [node('n8n-nodes-base.git')]),
			]);

			const { results } = await scanner.scan([new GitNodeRule(), instanceRule]);

			expect(workflowRepository.findSecurityScanPage).toHaveBeenCalledWith(undefined, 100, [
				'n8n-nodes-base.git',
			]);
			expect(instanceScan.inspectWorkflow).not.toHaveBeenCalled();
			expect(results.get('git-node-risk')?.affectedWorkflowIds).toEqual(['1']);
			expect(results.get('instance-rule')?.decision).toBe('kept');
		});
	});

	it('gives no result to a rule that failed to inspect a workflow', async () => {
		workflowRepository.findSecurityScanPage.mockResolvedValue([workflow('1', [])]);
		const failingRule = new GitNodeRule();
		vi.spyOn(failingRule, 'startScan').mockReturnValue({
			inspectWorkflow: () => {
				throw new Error('broken');
			},
			produceResult: () => ({ decision: 'resolved', affectedWorkflowIds: [] }),
		});

		const { results } = await scanner.scan([failingRule]);

		expect(results.has('git-node-risk')).toBe(false);
	});

	it('skips workflows whose nodes are not an array', async () => {
		workflowRepository.findSecurityScanPage.mockResolvedValue([
			workflow('1', 'broken' as unknown as INode[]),
		]);

		const { results } = await scanner.scan([new GitNodeRule()]);

		expect(results.get('git-node-risk')?.decision).toBe('resolved');
	});
});

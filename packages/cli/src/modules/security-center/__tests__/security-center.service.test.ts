import type { LockService, Logger, ModuleRegistry } from '@n8n/backend-common';
import type {
	SharedWorkflowRepository,
	User,
	WorkflowEntity,
	WorkflowRepository,
	WorkflowStatisticsRepository,
} from '@n8n/db';
import { BadRequestError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

import type { SecurityRuleState } from '../database/entities/security-rule-state.entity';
import type { SecurityRuleStateRepository } from '../database/repositories/security-rule-state.repository';
import { GitNodeRule } from '../rules/git-node.rule';
import { SecurityCenterService } from '../security-center.service';
import type { SecurityRuleRegistry } from '../security-rule-registry.service';
import { SecurityRuleRunner } from '../security-rule-runner.service';
import type { ScannedWorkflowInfo, SecurityRuleScanner } from '../security-rule-scanner';
import type { ISecurityRuleFix } from '../security-rule.types';

const user = mock<User>({ id: 'user-1' });

const stored = (overrides: Partial<SecurityRuleState> = {}) =>
	({
		ruleId: 'git-node-risk',
		ranAt: new Date('2026-01-01'),
		scannedAt: new Date('2026-01-03'),
		decision: 'kept',
		override: null,
		overriddenById: null,
		overriddenAt: null,
		...overrides,
	}) as SecurityRuleState;

const scanned = (id: string, activeVersionId: string | null): ScannedWorkflowInfo => ({
	id,
	name: id,
	activeVersionId,
	updatedAt: new Date('2026-01-02'),
	isArchived: false,
});

describe('SecurityCenterService', () => {
	const rule = new GitNodeRule();
	const registry = mock<SecurityRuleRegistry>();
	const repository = mock<SecurityRuleStateRepository>();
	const scanner = mock<SecurityRuleScanner>();
	const runner = mock<SecurityRuleRunner>();
	const fix = mock<ISecurityRuleFix>({ description: 'Fix text', unpublishesWorkflows: true });
	const nodeSoftExclude = mock<NodeSoftExcludeService>();
	const moduleRegistry = mock<ModuleRegistry>();
	const workflows = mock<WorkflowRepository>();
	const statistics = mock<WorkflowStatisticsRepository>();
	const sharedWorkflows = mock<SharedWorkflowRepository>();

	const service = new SecurityCenterService(
		mock<Logger>(),
		registry,
		repository,
		scanner,
		runner,
		workflows,
		statistics,
		sharedWorkflows,
		nodeSoftExclude,
		moduleRegistry,
	);

	beforeEach(() => {
		vi.resetAllMocks();
		vi.spyOn(rule, 'fix', 'get').mockReturnValue(fix);
		fix.apply.mockResolvedValue({ fixedWorkflowIds: ['published'], failedWorkflowIds: [] });
		registry.getRule.mockReturnValue(rule);
		registry.getStartupRules.mockReturnValue([rule]);
		repository.findByRuleId.mockResolvedValue(stored());
		repository.findAll.mockResolvedValue([stored()]);
		repository.countAffectedWorkflows.mockResolvedValue(new Map([['git-node-risk', 5]]));
		scanner.scan.mockResolvedValue({
			results: new Map([
				['git-node-risk', { decision: 'kept', affectedWorkflowIds: ['published', 'draft'] }],
			]),
			affectedWorkflows: new Map([
				['published', scanned('published', 'version-1')],
				['draft', scanned('draft', null)],
			]),
		});
		repository.findAffectedWorkflowIds.mockResolvedValue(['published', 'draft']);
		workflows.findByIds.mockResolvedValue([
			scanned('published', 'version-1'),
			scanned('draft', null),
		] as WorkflowEntity[]);
		statistics.findByWorkflowIds.mockResolvedValue([]);
		sharedWorkflows.findOwnerProjectsByWorkflowIds.mockResolvedValue(new Map());
	});

	describe('fix', () => {
		it('runs the rule fix on a fresh scan, resolves the item and tells soft exclude', async () => {
			const result = await service.fix('git-node-risk', user);

			expect(fix.apply).toHaveBeenCalledWith(
				[scanned('published', 'version-1'), scanned('draft', null)],
				user,
			);
			expect(repository.markResolvedByOwner).toHaveBeenCalledWith('git-node-risk', 'user-1');
			expect(nodeSoftExclude.refresh).toHaveBeenCalled();
			expect(moduleRegistry.refreshModuleSettings).toHaveBeenCalledWith('security-center');
			expect(result).toEqual({
				fixed: true,
				fixedWorkflowIds: ['published'],
				failedWorkflowIds: [],
			});
		});

		it('stops before the decision changes when the fix fails for a workflow', async () => {
			fix.apply.mockResolvedValue({ fixedWorkflowIds: [], failedWorkflowIds: ['published'] });

			const result = await service.fix('git-node-risk', user);

			expect(result).toEqual({
				fixed: false,
				fixedWorkflowIds: [],
				failedWorkflowIds: ['published'],
			});
			expect(repository.markResolvedByOwner).not.toHaveBeenCalled();
			expect(nodeSoftExclude.refresh).not.toHaveBeenCalled();
		});

		it('refuses a rule without a fix', async () => {
			vi.spyOn(rule, 'fix', 'get').mockReturnValue(undefined as unknown as ISecurityRuleFix);

			await expect(service.fix('git-node-risk', user)).rejects.toThrow(BadRequestError);
		});

		it.each([
			['resolved automatically', stored({ decision: 'resolved' })],
			['already fixed', stored({ override: 'resolved' })],
			['not run yet', null],
		])('refuses a rule that is %s', async (_, state) => {
			repository.findByRuleId.mockResolvedValue(state);

			await expect(service.fix('git-node-risk', user)).rejects.toThrow(BadRequestError);
			expect(fix.apply).not.toHaveBeenCalled();
		});
	});

	describe('getOverview', () => {
		it('shows the count that the save listener keeps current', async () => {
			const {
				rules: [summary],
			} = await service.getOverview();

			expect(summary).toEqual(
				expect.objectContaining({
					ruleId: 'git-node-risk',
					scope: 'workflow',
					affectedWorkflowCount: 5,
				}),
			);
			expect(scanner.scan).not.toHaveBeenCalled();
		});

		it('gives the date of the latest scan', async () => {
			repository.findAll.mockResolvedValue([
				stored({ ruleId: 'a', scannedAt: new Date('2026-02-01') }),
				stored({ ruleId: 'b', scannedAt: new Date('2026-03-01') }),
			]);

			expect((await service.getOverview()).lastScannedAt).toBe('2026-03-01T00:00:00.000Z');
		});

		it('gives no scan date before the first scan', async () => {
			repository.findAll.mockResolvedValue([]);

			expect((await service.getOverview()).lastScannedAt).toBeUndefined();
		});

		it.each([
			['resolved automatically', stored({ decision: 'resolved' }), []],
			['resolved by an owner', stored({ override: 'resolved' }), ['resolvedByOwner']],
			['not run yet', undefined, ['pending']],
		] as const)('lists a rule that is %s accordingly', async (_, state, expected) => {
			repository.findAll.mockResolvedValue(state ? [state] : []);

			expect((await service.getOverview()).rules.map((summary) => summary.state)).toEqual(expected);
		});
	});

	describe('OVERRIDE_SOFT_EXCLUDE', () => {
		beforeEach(() => {
			nodeSoftExclude.isSoftExcludeOverridden.mockImplementation(
				(nodeType) => nodeType === 'n8n-nodes-base.git',
			);
		});

		it('marks a node rule whose node OVERRIDE_SOFT_EXCLUDE keeps', async () => {
			const detail = await service.getRuleDetail('git-node-risk');

			expect(detail.state).toBe('keptByOverride');
			expect(detail.fix).toBeUndefined();
		});

		it('lists the item even when the startup run resolved it', async () => {
			repository.findAll.mockResolvedValue([stored({ decision: 'resolved' })]);

			expect((await service.getOverview()).rules.map(({ state }) => state)).toEqual([
				'keptByOverride',
			]);
		});

		it('keeps a rule that has not run yet pending', async () => {
			repository.findAll.mockResolvedValue([]);

			expect((await service.getOverview()).rules.map(({ state }) => state)).toEqual(['pending']);
		});

		it('shows no banner and refuses the fix', async () => {
			expect(await service.getBanners()).toEqual([]);
			await expect(service.fix('git-node-risk', user)).rejects.toThrow(BadRequestError);
			expect(fix.apply).not.toHaveBeenCalled();
		});
	});

	describe('refresh', () => {
		it('scans again and returns the new overview', async () => {
			runner.rescanRules.mockResolvedValue(false);

			const overview = await service.refresh();

			expect(runner.rescanRules).toHaveBeenCalled();
			expect(overview.rules.map(({ ruleId }) => ruleId)).toEqual(['git-node-risk']);
			expect(nodeSoftExclude.refresh).not.toHaveBeenCalled();
		});

		it('updates the disabled nodes and the banners when a rule gets a decision', async () => {
			runner.rescanRules.mockResolvedValue(true);

			await service.refresh();

			expect(nodeSoftExclude.refresh).toHaveBeenCalled();
			expect(moduleRegistry.refreshModuleSettings).toHaveBeenCalledWith('security-center');
		});
	});

	describe('getRuleDetail', () => {
		it('counts the stored affected workflows, without a scan', async () => {
			expect((await service.getRuleDetail('git-node-risk')).affectedWorkflowCount).toBe(2);
			expect(scanner.scan).not.toHaveBeenCalled();
			expect(workflows.findByIds).toHaveBeenCalledWith(['published', 'draft'], {
				fields: ['name', 'activeVersionId', 'updatedAt', 'isArchived'],
			});
		});

		it('lists the stored workflows and offers the fix', async () => {
			const detail = await service.getRuleDetail('git-node-risk');

			expect(detail.state).toBe('actionRecommended');
			expect(detail.affectedWorkflows.map(({ id, active }) => ({ id, active }))).toEqual([
				{ id: 'published', active: true },
				{ id: 'draft', active: false },
			]);
			expect(detail.fix).toEqual({ description: 'Fix text', unpublishesWorkflows: true });
		});

		it('offers no fix for a rule that is already resolved', async () => {
			repository.findByRuleId.mockResolvedValue(stored({ decision: 'resolved' }));

			expect((await service.getRuleDetail('git-node-risk')).fix).toBeUndefined();
		});

		it('returns the rule texts without workflows or a fix when the rule has no result', async () => {
			repository.findByRuleId.mockResolvedValue(null);

			const detail = await service.getRuleDetail('git-node-risk');

			expect(detail).toMatchObject({
				ruleId: 'git-node-risk',
				title: rule.getMetadata().title,
				description: rule.getMetadata().description,
				scanFailed: true,
				affectedWorkflows: [],
				affectedWorkflowCount: 0,
			});
			expect(detail.fix).toBeUndefined();
		});
	});

	describe('getBanners', () => {
		it('shows the banner text of a rule while its item needs action', async () => {
			expect(await service.getBanners()).toEqual([
				{
					ruleId: 'git-node-risk',
					text: expect.stringMatching(/^Your instance uses the risky Git node/),
					severity: 'high',
				},
			]);
		});

		it('falls back to the description for a rule without a banner text', async () => {
			const { bannerText: _bannerText, ...metadata } = rule.getMetadata();
			vi.spyOn(rule, 'getMetadata').mockReturnValue(metadata);

			expect(await service.getBanners()).toEqual([
				expect.objectContaining({ text: metadata.description }),
			]);
		});

		it('shows no banner after the fix', async () => {
			repository.findAll.mockResolvedValue([stored({ override: 'resolved' })]);

			expect(await service.getBanners()).toEqual([]);
		});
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
		scanner.scan.mockResolvedValue({
			results: new Map([['git-node-risk', { decision: 'resolved', affectedWorkflowIds: [] }]]),
			affectedWorkflows: new Map(),
		});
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
		repository.findAll.mockResolvedValue([stored()]);

		expect(await runner.runStartupRules()).toBe(false);

		expect(lockService.withLease).not.toHaveBeenCalled();
		expect(scanner.scan).not.toHaveBeenCalled();
	});

	it('does not scan when another main wrote the row while this one waited for the lock', async () => {
		repository.findAll.mockResolvedValueOnce([]).mockResolvedValueOnce([stored()]);

		expect(await runner.runStartupRules()).toBe(false);

		expect(scanner.scan).not.toHaveBeenCalled();
	});

	describe('runAtStartup', () => {
		it('tells the running instances to reload when a rule decides', async () => {
			repository.findAll.mockResolvedValue([]);

			await runner.runAtStartup();

			expect(nodeSoftExclude.publishReload).toHaveBeenCalled();
		});

		it('tells no instance to reload when no rule decides', async () => {
			repository.findAll.mockResolvedValue([stored()]);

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
	});

	describe('rescanRules', () => {
		const pendingRule = new GitNodeRule();

		beforeEach(() => {
			vi.spyOn(pendingRule, 'getMetadata').mockReturnValue({
				...rule.getMetadata(),
				id: 'pending-rule',
			});
			registry.getStartupRules.mockReturnValue([rule, pendingRule]);
			repository.findAll.mockResolvedValue([stored()]);
			scanner.scan.mockResolvedValue({
				results: new Map([
					['git-node-risk', { decision: 'resolved', affectedWorkflowIds: ['new'] }],
					['pending-rule', { decision: 'kept', affectedWorkflowIds: ['w1'] }],
				]),
				affectedWorkflows: new Map(),
			});
		});

		it('scans every rule in one pass under the startup lock', async () => {
			await runner.rescanRules();

			expect(lockService.withLease).toHaveBeenCalledTimes(1);
			expect(scanner.scan).toHaveBeenCalledWith([rule, pendingRule]);
		});

		it('stores a decision for a rule without one, and keeps the decision of the others', async () => {
			expect(await runner.rescanRules()).toBe(true);

			expect(repository.insertResults).toHaveBeenCalledWith([
				expect.objectContaining({
					ruleId: 'pending-rule',
					decision: 'kept',
					affectedWorkflowIds: ['w1'],
				}),
			]);
			expect(repository.replaceAffectedWorkflows).toHaveBeenCalledWith(
				[{ ruleId: 'git-node-risk', affectedWorkflowIds: ['new'] }],
				expect.any(Date),
			);
		});

		it('reports no new decision when every rule already had one', async () => {
			repository.findAll.mockResolvedValue([stored(), stored({ ruleId: 'pending-rule' })]);

			expect(await runner.rescanRules()).toBe(false);
			expect(repository.insertResults).toHaveBeenCalledWith([]);
		});
	});
});

import type {
	SecurityCenterAffectedWorkflow,
	SecurityCenterFixResult,
	SecurityCenterOverview,
	SecurityCenterRuleDetail,
	SecurityCenterRuleSummary,
	SecurityRuleBanner,
	SecurityRuleItemState,
} from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import {
	SharedWorkflowRepository,
	WorkflowRepository,
	WorkflowStatisticsRepository,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import { summarizeExecutionStatistics } from '@/services/summarize-execution-statistics';

import { NodeSecurityRule } from './rules/node-security-rule';
import type { SecurityRuleState } from './database/entities/security-rule-state.entity';
import { SecurityRuleStateRepository } from './database/repositories/security-rule-state.repository';
import { SecurityRuleRegistry } from './security-rule-registry.service';
import { SecurityRuleRunner } from './security-rule-runner.service';
import { SecurityRuleScanner, type ScannedWorkflowInfo } from './security-rule-scanner';
import { toItemState } from './security-rule-state';
import type { ISecurityStartupRule } from './security-rule.types';

@Service()
export class SecurityCenterService {
	constructor(
		private readonly logger: Logger,
		private readonly registry: SecurityRuleRegistry,
		private readonly repository: SecurityRuleStateRepository,
		private readonly scanner: SecurityRuleScanner,
		private readonly runner: SecurityRuleRunner,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowStatisticsRepository: WorkflowStatisticsRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly nodeSoftExclude: NodeSoftExcludeService,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	/**
	 * The overview. The counts come from the table that the save listener keeps current. It leaves
	 * out the rules that resolved automatically.
	 */
	async getOverview(): Promise<SecurityCenterOverview> {
		const [rows, counts] = await Promise.all([
			this.repository.findAll(),
			this.repository.countAffectedWorkflows(),
		]);
		const rowsByRuleId = new Map(rows.map((row) => [row.ruleId, row]));
		const rules = this.registry
			.getStartupRules()
			.map((rule) => {
				const { id } = rule.getMetadata();
				return this.toSummary(rule, rowsByRuleId.get(id), counts.get(id) ?? 0);
			})
			// The startup run found nothing to fix, so there is nothing for the owner to see.
			.filter(({ state }) => state !== 'resolvedAutomatically');
		const lastScannedAt = rows.reduce<Date | undefined>(
			(latest, { scannedAt }) => (latest && latest >= scannedAt ? latest : scannedAt),
			undefined,
		);
		return { rules, lastScannedAt: lastScannedAt?.toISOString() };
	}

	/**
	 * Scans for every rule again and returns the new overview. A rule without a decision, for example
	 * after a failed startup run, gets one. The other rules keep theirs.
	 */
	async refresh(): Promise<SecurityCenterOverview> {
		const decided = await this.runner.rescanRules();
		if (decided) {
			// A new decision can disable a node or show a banner, here and on the other instances.
			await this.nodeSoftExclude.refresh();
			await this.moduleRegistry.refreshModuleSettings('security-center');
		}
		return await this.getOverview();
	}

	/**
	 * The rule's item, with the affected workflows of the last scan. The save listener keeps them
	 * current, and only a refresh scans again. A rule without a stored result, because its startup
	 * run failed, still returns its texts, so the view can show them with a retry.
	 */
	async getRuleDetail(ruleId: string): Promise<SecurityCenterRuleDetail> {
		const rule = this.getRuleOrFail(ruleId);
		const row = await this.repository.findByRuleId(ruleId);
		if (!row) {
			return { ...this.toSummary(rule, row, 0), affectedWorkflows: [], scanFailed: true };
		}

		const affected = await this.findStoredAffectedWorkflows(ruleId);
		const summary = this.toSummary(rule, row, affected.length);

		return {
			...summary,
			affectedWorkflows: await this.toAffectedWorkflows(affected),
			scanFailed: false,
			fix:
				rule.fix && summary.state === 'actionRecommended'
					? {
							description: rule.fix.description,
							unpublishesWorkflows: rule.fix.unpublishesWorkflows,
						}
					: undefined,
		};
	}

	/**
	 * Runs the rule's fix on the workflows of a fresh scan, then resolves the item. Stops before the
	 * decision changes when a workflow fails, so the item stays open and the user can retry.
	 */
	async fix(ruleId: string, user: User): Promise<SecurityCenterFixResult> {
		const rule = this.getRuleOrFail(ruleId);
		const row = await this.repository.findByRuleId(ruleId);
		if (!rule.fix || this.itemState(rule, row) !== 'actionRecommended') {
			throw new BadRequestError('This item has no fix in its current state.');
		}

		// Scan again, so the fix also covers workflows that changed after the view opened.
		const affected = await this.scanAffectedWorkflows(rule);
		if (!affected) throw new BadRequestError('The scan for this item failed. Try again.');
		const { fixedWorkflowIds, failedWorkflowIds } = await rule.fix.apply(affected, user);

		if (failedWorkflowIds.length > 0) {
			this.logger.warn('Security Center fix failed for some workflows', {
				ruleId,
				failedWorkflows: failedWorkflowIds.length,
			});
			return { fixed: false, fixedWorkflowIds, failedWorkflowIds };
		}

		await this.repository.markResolvedByOwner(ruleId, user.id);
		this.logger.info('Security Center fix ran', {
			ruleId,
			userId: user.id,
			fixedWorkflows: fixedWorkflowIds.length,
		});

		// A node rule then disables its node here and on the other instances, without a restart.
		await this.nodeSoftExclude.refresh();
		await this.moduleRegistry.refreshModuleSettings('security-center');

		return { fixed: true, fixedWorkflowIds, failedWorkflowIds };
	}

	/** Rule texts to show as banners: rules that ask for it, while their item needs action. */
	async getBanners(): Promise<SecurityRuleBanner[]> {
		const rows = new Map((await this.repository.findAll()).map((row) => [row.ruleId, row]));
		return this.registry.getStartupRules().flatMap((rule): SecurityRuleBanner[] => {
			const { id, description, severity, showBanner, bannerText } = rule.getMetadata();
			if (!showBanner || this.itemState(rule, rows.get(id)) !== 'actionRecommended') return [];
			return [{ ruleId: id, text: bannerText ?? description, severity }];
		});
	}

	/**
	 * The stored state, unless the admin lists the node of a node rule in `OVERRIDE_SOFT_EXCLUDE`. Soft
	 * exclude then keeps the node available, so the rule's decision does not apply.
	 */
	private itemState(
		rule: ISecurityStartupRule,
		row: SecurityRuleState | undefined | null,
	): SecurityRuleItemState {
		const state = toItemState(row);
		const keptByConfig =
			rule instanceof NodeSecurityRule &&
			this.nodeSoftExclude.isSoftExcludeOverridden(rule.nodeType);
		return state !== 'pending' && keptByConfig ? 'keptByOverride' : state;
	}

	private getRuleOrFail(ruleId: string): ISecurityStartupRule {
		const rule = this.registry.getRule(ruleId);
		if (!rule) throw new NotFoundError(`Security rule with ID '${ruleId}' not found.`);
		return rule;
	}

	private async findStoredAffectedWorkflows(ruleId: string): Promise<ScannedWorkflowInfo[]> {
		const ids = await this.repository.findAffectedWorkflowIds(ruleId);
		return await this.workflowRepository.findByIds(ids, {
			fields: ['name', 'activeVersionId', 'updatedAt', 'isArchived'],
		});
	}

	/** Returns `undefined` when the rule failed during the scan. */
	private async scanAffectedWorkflows(
		rule: ISecurityStartupRule,
	): Promise<ScannedWorkflowInfo[] | undefined> {
		const { results, affectedWorkflows } = await this.scanner.scan([rule]);
		const result = results.get(rule.getMetadata().id);
		if (!result) return undefined;
		return result.affectedWorkflowIds.flatMap((id) => {
			const workflow = affectedWorkflows.get(id);
			return workflow ? [workflow] : [];
		});
	}

	private toSummary(
		rule: ISecurityStartupRule,
		row: SecurityRuleState | undefined | null,
		affectedWorkflowCount: number,
	): SecurityCenterRuleSummary {
		const { id, title, description, severity, scope, documentationUrl } = rule.getMetadata();
		return {
			ruleId: id,
			scope: scope ?? 'workflow',
			title,
			description,
			severity,
			documentationUrl,
			state: this.itemState(rule, row),
			affectedWorkflowCount,
			ranAt: row?.ranAt.toISOString(),
			fixedAt: row?.overriddenAt?.toISOString(),
		};
	}

	private async toAffectedWorkflows(
		workflows: ScannedWorkflowInfo[],
	): Promise<SecurityCenterAffectedWorkflow[]> {
		if (workflows.length === 0) return [];

		const ids = workflows.map(({ id }) => id);
		const [statistics, projects] = await Promise.all([
			this.workflowStatisticsRepository.findByWorkflowIds(ids),
			this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds(ids),
		]);

		return workflows.map((workflow) => {
			const { numberOfExecutions, lastExecutedAt } = summarizeExecutionStatistics(
				statistics.filter((statistic) => statistic.workflowId === workflow.id),
			);
			const project = projects.get(workflow.id);
			return {
				id: workflow.id,
				name: workflow.name,
				active: workflow.activeVersionId !== null,
				isArchived: workflow.isArchived,
				numberOfExecutions,
				lastExecutedAt: lastExecutedAt?.toISOString(),
				lastUpdatedAt: workflow.updatedAt.toISOString(),
				homeProjectId: project?.id,
				homeProjectName: project?.name,
			};
		});
	}
}

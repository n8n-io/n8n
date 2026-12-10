import { LockNamespace, LockService, Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';

import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

import { SecurityRuleStateRepository } from './database/repositories/security-rule-state.repository';
import { SecurityRuleRegistry } from './security-rule-registry.service';
import { SecurityRuleScanner } from './security-rule-scanner';

const STARTUP_RULES_LOCK_KEY = 'security-center-startup-rules';

/** Runs each `on_startup` rule once in the life of the instance, before nodes become available. */
@Service()
export class SecurityRuleRunner {
	constructor(
		private readonly logger: Logger,
		private readonly registry: SecurityRuleRegistry,
		private readonly scanner: SecurityRuleScanner,
		private readonly repository: SecurityRuleStateRepository,
		private readonly lockService: LockService,
		private readonly nodeSoftExclude: NodeSoftExcludeService,
	) {}

	/**
	 * Runs the startup rules for the module's init. A failure must not stop the startup: the rules
	 * without a decision stay pending, run again on the next startup, and their nodes stay
	 * available until then.
	 */
	async runAtStartup(): Promise<void> {
		try {
			// This instance loads the decisions later in its startup. The running instances must reload.
			if (await this.runStartupRules()) await this.nodeSoftExclude.publishReload();
		} catch (error) {
			this.logger.error('Security rules failed to run at startup', { error });
		}
	}

	/** Main instances only. Returns whether a rule wrote a row. */
	async runStartupRules(): Promise<boolean> {
		if ((await this.findPendingRules()).length === 0) return false;

		// Only one main runs the rules. The others wait, then find the rows.
		return await this.lockService.withLease(
			LockNamespace.KNOWN_LOCKS,
			STARTUP_RULES_LOCK_KEY,
			async () => {
				const pending = await this.findPendingRules();
				if (pending.length === 0) return false;

				const { results } = await this.scanner.scan(pending);
				const ranAt = new Date();
				const rows = [...results].map(([ruleId, result]) => ({ ruleId, ranAt, ...result }));
				await this.repository.insertResults(rows);

				for (const row of rows) {
					this.logger.info('Security rule ran', {
						ruleId: row.ruleId,
						decision: row.decision,
						affectedWorkflows: row.affectedWorkflowIds.length,
					});
				}
				return rows.length > 0;
			},
		);
	}

	/**
	 * Scans for every startup rule in one pass. A rule without a decision runs as at startup. A rule
	 * with a decision keeps it and gets the affected workflows of the scan. Returns whether a rule
	 * wrote a decision.
	 */
	async rescanRules(): Promise<boolean> {
		return await this.lockService.withLease(
			LockNamespace.KNOWN_LOCKS,
			STARTUP_RULES_LOCK_KEY,
			async () => {
				const decided = new Set((await this.repository.findAll()).map(({ ruleId }) => ruleId));
				const { results } = await this.scanner.scan(this.registry.getStartupRules());
				const scannedAt = new Date();

				const newRows = [...results]
					.filter(([ruleId]) => !decided.has(ruleId))
					.map(([ruleId, result]) => ({ ruleId, ranAt: scannedAt, ...result }));
				const rescanned = [...results]
					.filter(([ruleId]) => decided.has(ruleId))
					.map(([ruleId, { affectedWorkflowIds }]) => ({ ruleId, affectedWorkflowIds }));

				await this.repository.insertResults(newRows);
				await this.repository.replaceAffectedWorkflows(rescanned, scannedAt);

				this.logger.info('Security rules scanned again', {
					newDecisions: newRows.map(({ ruleId, decision }) => ({ ruleId, decision })),
					rescannedRules: rescanned.length,
				});
				return newRows.length > 0;
			},
		);
	}

	private async findPendingRules() {
		const done = new Set((await this.repository.findAll()).map(({ ruleId }) => ruleId));
		return this.registry.getStartupRules().filter((rule) => !done.has(rule.getMetadata().id));
	}
}

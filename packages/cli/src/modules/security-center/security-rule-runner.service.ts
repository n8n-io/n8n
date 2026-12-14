import {
	LockAcquisitionTimeoutError,
	LockNamespace,
	LockService,
	Logger,
} from '@n8n/backend-common';
import { Service } from '@n8n/di';

import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

import { SecurityRuleStateRepository } from './database/repositories/security-rule-state.repository';
import { SecurityRuleRegistry } from './security-rule-registry.service';
import { SecurityRuleScanner } from './security-rule-scanner';

const STARTUP_RULES_LOCK_KEY = 'security-center-startup-rules';

// Without a limit, a lock backend that keeps failing stops the startup.
const STARTUP_RULES_LOCK_WAIT_MS = 60_000;

/** Runs each startup rule once in the life of the instance, before nodes become available. */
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
	 * without a decision run again on the next startup, and their nodes stay available until then.
	 */
	async runAtStartup(): Promise<void> {
		try {
			// This instance loads the decisions later in its startup. The running instances must reload.
			if (await this.runStartupRules()) await this.nodeSoftExclude.publishReload();
		} catch (error) {
			if (error instanceof LockAcquisitionTimeoutError) {
				this.logger.warn('Security rules did not run at startup: the lock is not available', {
					error,
				});
				return;
			}
			this.logger.error('Security rules failed to run at startup', { error });
		}
	}

	/** Main instances only. Returns whether a rule wrote a decision. */
	async runStartupRules(): Promise<boolean> {
		if ((await this.findPendingRules()).length === 0) return false;

		// Only one main runs the rules. The others wait, then find the rows.
		return await this.lockService.withLease(
			LockNamespace.KNOWN_LOCKS,
			STARTUP_RULES_LOCK_KEY,
			async () => {
				const pending = await this.findPendingRules();
				if (pending.length === 0) return false;

				const decisions = await this.scanner.scan(pending);
				const ranAt = new Date();
				const rows = [...decisions].map(([ruleId, decision]) => ({ ruleId, ranAt, decision }));
				await this.repository.insertResults(rows);

				for (const { ruleId, decision } of rows) {
					this.logger.debug('Security rule ran', { ruleId, decision });
				}
				return rows.length > 0;
			},
			{ waitTimeoutMs: STARTUP_RULES_LOCK_WAIT_MS },
		);
	}

	private async findPendingRules() {
		const done = new Set((await this.repository.findAll()).map(({ ruleId }) => ruleId));
		return this.registry.getStartupRules().filter((rule) => !done.has(rule.getMetadata().id));
	}
}

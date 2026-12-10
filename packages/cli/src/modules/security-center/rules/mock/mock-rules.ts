import { Logger } from '@n8n/backend-common';
import { Container, Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { setTimeout as sleep } from 'node:timers/promises';

import type { ScannedWorkflowInfo } from '../../security-rule-scanner';
import type {
	ISecurityRuleFix,
	ISecurityStartupRule,
	SecurityRuleFixOutcome,
	SecurityRuleInfo,
	SecurityRuleScan,
} from '../../security-rule.types';
import { scanForNodeType } from '../node-type-scan';

/**
 * Mock rules to try each path of the Security Center by hand. They load only outside production,
 * with `N8N_ENV_FEAT_SECURITY_CENTER_MOCK_RULES=true`. They change no workflow and disable no node.
 *
 * Each rule runs once. To run them again, delete their rows:
 * `DELETE FROM security_rule_state WHERE "ruleId" LIKE 'mock-%';`
 */

/** A node type that no workflow has, so a rule that looks for it always resolves. */
const UNUSED_NODE_TYPE = 'n8n-nodes-base.securityCenterMockNode';

/** Most workflows have a Manual Trigger, so a rule that looks for it keeps its item open. */
const COMMON_NODE_TYPE = 'n8n-nodes-base.manualTrigger';

const FIX_DELAY_MS = 1000;

@Service()
export class MockResolvedAutomaticallyRule implements ISecurityStartupRule {
	readonly prefilterNodeTypes = [UNUSED_NODE_TYPE];

	getMetadata(): SecurityRuleInfo {
		return {
			id: 'mock-resolved-automatically',
			title: '[Mock] Resolved automatically',
			description:
				'Mock rule. No workflow uses the node it looks for, so the startup run resolves it. The overview does not list it. Open it at /settings/security-center/mock-resolved-automatically.',
			severity: 'low',
		};
	}

	startScan(): SecurityRuleScan {
		return scanForNodeType(UNUSED_NODE_TYPE);
	}
}

@Service()
export class MockStartupFailureRule implements ISecurityStartupRule {
	readonly prefilterNodeTypes = [COMMON_NODE_TYPE];

	getMetadata(): SecurityRuleInfo {
		return {
			id: 'mock-startup-failure',
			title: '[Mock] Fails at startup',
			description:
				'Mock rule. Its startup run always fails, so it stores no decision, stays pending and runs again on the next startup.',
			severity: 'medium',
		};
	}

	startScan(): SecurityRuleScan {
		return {
			inspectWorkflow: () => {},
			produceResult: () => {
				throw new OperationalError('Mock security rule failed on purpose');
			},
		};
	}
}

@Service()
export class MockFixFailureRule implements ISecurityStartupRule {
	readonly prefilterNodeTypes = [COMMON_NODE_TYPE];

	readonly fix: ISecurityRuleFix = {
		description:
			'Mock fix. It always fails: it reports every affected workflow as failed, so the item stays open. With no affected workflow, the request fails with an error.',
		unpublishesWorkflows: false,
		apply: async (affected: ScannedWorkflowInfo[]): Promise<SecurityRuleFixOutcome> => {
			await sleep(FIX_DELAY_MS);
			if (affected.length === 0) {
				throw new OperationalError('Mock security fix failed on purpose');
			}
			return { fixedWorkflowIds: [], failedWorkflowIds: affected.map(({ id }) => id) };
		},
	};

	getMetadata(): SecurityRuleInfo {
		return {
			id: 'mock-fix-failure',
			title: '[Mock] Fix fails',
			description:
				'Mock rule. It finds the workflows with a Manual Trigger. Its fix always fails, so you can try the error path of Fix.',
			severity: 'critical',
			showBanner: true,
			bannerText: '[Mock] Workflows on your instance need a fix that always fails.',
		};
	}

	startScan(): SecurityRuleScan {
		return scanForNodeType(COMMON_NODE_TYPE);
	}
}

@Service()
export class MockMigrationRule implements ISecurityStartupRule {
	readonly prefilterNodeTypes = [COMMON_NODE_TYPE];

	readonly fix: ISecurityRuleFix = {
		description:
			'Mock fix. It pretends to migrate each affected workflow and changes nothing. Then the item resolves.',
		unpublishesWorkflows: false,
		apply: async (affected: ScannedWorkflowInfo[]): Promise<SecurityRuleFixOutcome> => {
			const logger = Container.get(Logger);
			await sleep(FIX_DELAY_MS);
			for (const workflow of affected) {
				logger.info('[Mock] Pretended to migrate a workflow', { workflowId: workflow.id });
			}
			return { fixedWorkflowIds: affected.map(({ id }) => id), failedWorkflowIds: [] };
		},
	};

	getMetadata(): SecurityRuleInfo {
		return {
			id: 'mock-migration',
			title: '[Mock] Fix migrates workflows',
			description:
				'Mock rule. It finds the workflows with a Manual Trigger. Its fix pretends to migrate them, then resolves the item.',
			severity: 'medium',
			showBanner: true,
			bannerText: '[Mock] Workflows on your instance need a migration.',
		};
	}

	startScan(): SecurityRuleScan {
		return scanForNodeType(COMMON_NODE_TYPE);
	}
}

@Service()
export class MockInstanceRule implements ISecurityStartupRule {
	readonly fix: ISecurityRuleFix = {
		description:
			'Mock fix. It pretends to change an instance setting and changes nothing. Then the item resolves.',
		unpublishesWorkflows: false,
		apply: async (): Promise<SecurityRuleFixOutcome> => {
			await sleep(FIX_DELAY_MS);
			Container.get(Logger).info('[Mock] Pretended to change an instance setting');
			return { fixedWorkflowIds: [], failedWorkflowIds: [] };
		},
	};

	getMetadata(): SecurityRuleInfo {
		return {
			id: 'mock-instance-setting',
			title: '[Mock] Instance setting',
			description:
				'Mock rule. It checks the instance, not the workflows, so it shows under Instance issues. It always needs action.',
			severity: 'high',
			scope: 'instance',
		};
	}

	startScan(): SecurityRuleScan {
		return {
			inspectWorkflow: () => {},
			produceResult: () => ({ decision: 'kept', affectedWorkflowIds: [] }),
		};
	}
}

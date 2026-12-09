import { inProduction, isEnvFeatureEnabled } from '@n8n/backend-common';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

/**
 * Security rules, their stored decisions and the Security Center page. The module only decides:
 * it gives its decisions to soft exclude as a source, and soft exclude applies them to the nodes.
 * The commands load soft exclude after the modules init, so the rules run before nodes are used.
 */
@BackendModule({ name: 'security-center', instanceTypes: ['main', 'worker', 'webhook'] })
export class SecurityCenterModule implements ModuleInterface {
	async init() {
		const { startupRules } = await import('./rules/index.js');
		const rules = [...startupRules];

		// Rules to try each Security Center path by hand. Never in production.
		if (!inProduction && isEnvFeatureEnabled('N8N_ENV_FEAT_SECURITY_CENTER_MOCK_RULES')) {
			const { mockStartupRules } = await import('./rules/mock/index.js');
			rules.push(...mockStartupRules);
		}

		const { SecurityRuleRegistry } = await import('./security-rule-registry.service.js');
		Container.get(SecurityRuleRegistry).registerRules(rules);

		// Every instance type applies the decisions, so workers run the same node set as mains.
		const { SecurityCenterSoftExcludeSource } = await import(
			'./security-center-soft-exclude.source.js'
		);
		Container.get(NodeSoftExcludeService).registerSource(
			Container.get(SecurityCenterSoftExcludeSource),
		);

		if (Container.get(InstanceSettings).instanceType !== 'main') return;

		const { SecurityRuleRunner } = await import('./security-rule-runner.service.js');
		await Container.get(SecurityRuleRunner).runStartupRules();

		// Keep the affected-workflow counts current between startups.
		const { SecurityRuleRecheckListener } = await import('./security-rule-recheck.listener.js');
		Container.get(SecurityRuleRecheckListener).init();

		await import('./security-center.controller.js');
	}

	async entities() {
		const { SecurityRuleState } = await import('./database/entities/security-rule-state.entity.js');
		const { SecurityRuleAffectedWorkflow } = await import(
			'./database/entities/security-rule-affected-workflow.entity.js'
		);
		return [SecurityRuleState, SecurityRuleAffectedWorkflow];
	}

	async settings() {
		// Banners are for the editor, which only mains serve.
		if (Container.get(InstanceSettings).instanceType !== 'main') return { banners: [] };

		const { SecurityCenterService } = await import('./security-center.service.js');
		return { banners: await Container.get(SecurityCenterService).getBanners() };
	}
}

import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

/**
 * Security rules and their stored decisions. The module only decides: it gives its decisions to
 * soft exclude as a source, and soft exclude applies them to the nodes. The commands load soft
 * exclude after the modules init, so the rules run before nodes are used.
 */
@BackendModule({ name: 'security-center', instanceTypes: ['main', 'worker', 'webhook'] })
export class SecurityCenterModule implements ModuleInterface {
	async init() {
		const { startupRules } = await import('./rules/index.js');
		const { SecurityRuleRegistry } = await import('./security-rule-registry.service.js');
		Container.get(SecurityRuleRegistry).registerRules(startupRules);

		// Every instance type applies the decisions, so workers run the same node set as mains.
		const { SecurityCenterSoftExcludeSource } = await import(
			'./security-center-soft-exclude.source.js'
		);
		Container.get(NodeSoftExcludeService).registerSource(
			Container.get(SecurityCenterSoftExcludeSource),
		);

		// Side-effecting import: `@PolicyCheck` registers the check that refuses adding or changing a
		// soft-excluded node, at every point that saves, publishes or imports a workflow.
		await import('@/node-soft-exclude/node-soft-exclude.policy-check.js');

		if (Container.get(InstanceSettings).instanceType !== 'main') return;

		const { SecurityRuleRunner } = await import('./security-rule-runner.service.js');
		await Container.get(SecurityRuleRunner).runAtStartup();
	}

	async entities() {
		const { SecurityRuleState } = await import('./database/entities/security-rule-state.entity.js');
		return [SecurityRuleState];
	}
}

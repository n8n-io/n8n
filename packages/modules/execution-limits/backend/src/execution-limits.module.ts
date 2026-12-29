import { ProjectMutationHooksProxy } from '@n8n/backend-services';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

/**
 * Has no licence flag: usage is counted before a licence or a limit exists, so a new
 * limit sees the earlier runs of its period. Each licensed part checks the licence on
 * each call, so runtime licence changes take effect without a restart.
 */
@BackendModule({ name: 'execution-limits' })
export class ExecutionLimitsModule implements ModuleInterface {
	async init() {
		await this.registerApi();
		await this.followProjectChanges();
		await this.loadLimits();
		await this.registerCheck();
		await this.loadUsage();
	}

	/** Loaded even when unlicensed so an unlicensed instance returns 403 instead of 404. */
	private async registerApi() {
		await import('./execution-limits.controller.js');
		await import('./execution-limit-policies.controller.js');
	}

	private async followProjectChanges() {
		const { ExecutionLimitProjectHooks } = await import('./execution-limit-project-hooks.js');
		Container.get(ProjectMutationHooksProxy).registerProvider(
			Container.get(ExecutionLimitProjectHooks),
		);
	}

	/** Loaded before the process takes work, so the first read already has the limits. */
	private async loadLimits() {
		const { ExecutionLimitsSnapshot } = await import('./execution-limits-snapshot.js');
		await Container.get(ExecutionLimitsSnapshot).start();
	}

	/** Workers register it too: the runs they admit do not count, so it stops before any read. */
	private async registerCheck() {
		await import('./execution-limit.check.js');
	}

	/** Only main and webhook processes admit runs, so only they need the usage. */
	private async loadUsage() {
		const { InstanceSettings } = await import('n8n-core');
		const { instanceType } = Container.get(InstanceSettings);
		if (instanceType !== 'main' && instanceType !== 'webhook') return;

		const { ExecutionUsageCache } = await import('./execution-usage-cache.js');
		await Container.get(ExecutionUsageCache).start();
	}

	async registerFoldSteps() {
		const { FoldStepRegistry } = await import('@n8n/db');
		const { ExecutionLimitUsageFoldStep } = await import('./execution-limit-usage.fold-step.js');

		Container.get(FoldStepRegistry).register(Container.get(ExecutionLimitUsageFoldStep));
	}

	async prometheusMetrics() {
		const { PrometheusExecutionLimitsMetricsService } = await import(
			'./execution-limits-metrics.service.js'
		);
		return [PrometheusExecutionLimitsMetricsService];
	}

	async systemTasks() {
		const { ExecutionLimitUsagePruningTask } = await import(
			'./execution-limit-usage-pruning.task.js'
		);
		return [ExecutionLimitUsagePruningTask];
	}

	async entities() {
		const { ExecutionLimitAudit } = await import('./execution-limit-audit.entity.js');
		const { ExecutionLimitInstanceUsage } = await import(
			'./execution-limit-instance-usage.entity.js'
		);
		const { ExecutionLimitPolicy } = await import('./execution-limit-policy.entity.js');
		const { ExecutionLimitPolicyAssignment } = await import(
			'./execution-limit-policy-assignment.entity.js'
		);
		const { ExecutionLimitPolicyScopeAssignment } = await import(
			'./execution-limit-policy-scope-assignment.entity.js'
		);
		const { ExecutionLimitUsage } = await import('./execution-limit-usage.entity.js');

		return [
			ExecutionLimitPolicy,
			ExecutionLimitPolicyAssignment,
			ExecutionLimitPolicyScopeAssignment,
			ExecutionLimitUsage,
			ExecutionLimitInstanceUsage,
			ExecutionLimitAudit,
		];
	}
}

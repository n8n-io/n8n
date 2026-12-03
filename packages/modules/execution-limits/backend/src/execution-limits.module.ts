import { LicenseState } from '@n8n/backend-common';
import { ProjectMutationHooksProxy } from '@n8n/backend-services';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

/**
 * Has no licence flag: usage is counted before a licence or a limit exists, so a new
 * limit sees the earlier runs of its period. `init` wires every part at boot and each
 * licensed part checks the licence on each call, so runtime licence changes take effect
 * without a restart.
 */
@BackendModule({ name: 'execution-limits' })
export class ExecutionLimitsModule implements ModuleInterface {
	async init() {
		const { FoldStepRegistry } = await import('@n8n/db');
		const { ExecutionLimitUsageFoldStep } = await import('./execution-limit-usage.fold-step.js');

		Container.get(FoldStepRegistry).register(Container.get(ExecutionLimitUsageFoldStep));

		// Loaded even when unlicensed so an unlicensed instance returns 403 instead of 404.
		await import('./execution-limits.controller.js');

		// Registered even when unlicensed: a limit set under an earlier licence still exists,
		// and the licence can change while n8n runs.
		const hooks = Container.get(ProjectMutationHooksProxy);
		hooks.registerProvider({
			beforeProjectDeleted: async ({ projectId, userId, loginId }, ctx) => {
				const { ExecutionLimitAssignmentService } = await import(
					'./execution-limit-assignment.service.js'
				);
				return await Container.get(ExecutionLimitAssignmentService).recordPolicyOfDeletedProject(
					projectId,
					userId,
					loginId,
					ctx,
				);
			},
			// The licence can change while n8n runs, so check it on each call.
			afterTeamProjectCreated: async (projectId) => {
				if (!Container.get(LicenseState).isExecutionLimitsLicensed()) return;
				const { ExecutionLimitAssignmentService } = await import(
					'./execution-limit-assignment.service.js'
				);
				await Container.get(ExecutionLimitAssignmentService).assignNewProjectsPolicyTo(projectId);
			},
		});

		// Loaded before the process takes work, so the first read already has the limits.
		const { ExecutionLimitsSnapshot } = await import('./execution-limits-snapshot.js');
		await Container.get(ExecutionLimitsSnapshot).start();

		// Workers register it too: the runs they admit do not count, so it stops before any read.
		await import('./execution-limit.check.js');

		// A worker does not admit runs, so it needs no usage.
		const { InstanceSettings } = await import('n8n-core');
		const { instanceType } = Container.get(InstanceSettings);
		if (instanceType !== 'main' && instanceType !== 'webhook') return;

		const { ExecutionUsageCache } = await import('./execution-usage-cache.js');
		await Container.get(ExecutionUsageCache).start();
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
		const { ProjectExecutionLimit } = await import('./project-execution-limit.entity.js');

		return [
			ProjectExecutionLimit,
			ExecutionLimitPolicy,
			ExecutionLimitPolicyAssignment,
			ExecutionLimitPolicyScopeAssignment,
			ExecutionLimitUsage,
			ExecutionLimitInstanceUsage,
			ExecutionLimitAudit,
		];
	}
}

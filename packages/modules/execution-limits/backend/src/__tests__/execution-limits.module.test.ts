import { LicenseState } from '@n8n/backend-common';
import { ProjectMutationHooksProxy } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { FoldStepRegistry } from '@n8n/db';
import { ControllerRegistryMetadata, ModuleMetadata, PolicyCheckMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { InstanceSettings } from 'n8n-core';

import { ExecutionLimitAudit } from '../execution-limit-audit.entity';
import { ExecutionLimitInstanceUsage } from '../execution-limit-instance-usage.entity';
import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitPolicyAssignment } from '../execution-limit-policy-assignment.entity';
import { ExecutionLimitPolicyScopeAssignment } from '../execution-limit-policy-scope-assignment.entity';
import { ExecutionLimitUsage } from '../execution-limit-usage.entity';
import { ExecutionLimitUsagePruningTask } from '../execution-limit-usage-pruning.task';
import { ExecutionUsageCache } from '../execution-usage-cache';
import { ExecutionLimitsModule } from '../execution-limits.module';
import { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitsSnapshot } from '../execution-limits-snapshot';
import { ProjectExecutionLimit } from '../project-execution-limit.entity';

const registeredCheckNames = () =>
	Container.get(PolicyCheckMetadata)
		.getClasses()
		.map((checkClass) => checkClass.name);

describe('ExecutionLimitsModule', () => {
	let registry: FoldStepRegistry;
	let licenseState: ReturnType<typeof mockInstance<LicenseState>>;
	let usageCache: ReturnType<typeof mockInstance<ExecutionUsageCache>>;
	let hooks: ReturnType<typeof mockInstance<ProjectMutationHooksProxy>>;

	beforeEach(() => {
		licenseState = mockInstance(LicenseState);
		usageCache = mockInstance(ExecutionUsageCache);
		hooks = mockInstance(ProjectMutationHooksProxy);
		mockInstance(ExecutionLimitsSnapshot);
		mockInstance(InstanceSettings, { instanceType: 'main' });
		registry = new FoldStepRegistry();
		Container.set(FoldStepRegistry, registry);
		// The repository of the step reads the manager when it is built.
		Container.set(DataSource, { manager: {} } as unknown as DataSource);
	});

	it('registers the module entrypoint', () => {
		expect(Container.get(ModuleMetadata).get('execution-limits')?.class).toBe(
			ExecutionLimitsModule,
		);
	});

	it('has no license flag, so init runs on an unlicensed instance', () => {
		expect(Container.get(ModuleMetadata).get('execution-limits')?.licenseFlag).toBeUndefined();
	});

	// By class name for the check: importing it here would register it and make the test vacuous.
	it('registers the fold step, controller and limit check and starts the caches when unlicensed', async () => {
		const controllerMetadata = new ControllerRegistryMetadata();
		Container.set(ControllerRegistryMetadata, controllerMetadata);
		licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
		const snapshot = mockInstance(ExecutionLimitsSnapshot);

		expect([...controllerMetadata.controllerClasses]).toEqual([]);

		await new ExecutionLimitsModule().init();

		const registeredControllers = [...controllerMetadata.controllerClasses];
		expect(registry.getAll().map((step) => step.name)).toEqual(['execution_limit_usage']);
		expect(registeredControllers).toHaveLength(1);
		const { ExecutionLimitsController } = await import('../execution-limits.controller.js');
		expect(registeredControllers).toEqual([ExecutionLimitsController]);
		expect(
			controllerMetadata.getControllerMetadata(ExecutionLimitsController as never).basePath,
		).toBe('/execution-limits');
		expect(registeredCheckNames()).toContain('ExecutionLimitPolicyCheck');
		expect(snapshot.start).toHaveBeenCalledTimes(1);
		expect(usageCache.start).toHaveBeenCalledTimes(1);
	});

	const registeredProvider = () => {
		expect(hooks.registerProvider).toHaveBeenCalledTimes(1);
		return hooks.registerProvider.mock.calls[0][0];
	};

	it.each([false, true])(
		'registers the project hooks at boot when licensed is %s',
		async (licensed) => {
			licenseState.isExecutionLimitsLicensed.mockReturnValue(licensed);

			await new ExecutionLimitsModule().init();

			expect(Object.keys(registeredProvider())).toEqual([
				'beforeProjectDeleted',
				'afterTeamProjectCreated',
			]);
		},
	);

	describe('project created hook', () => {
		let service: ReturnType<typeof mockInstance<ExecutionLimitAssignmentService>>;

		beforeEach(() => {
			service = mockInstance(ExecutionLimitAssignmentService);
		});

		it('does not call the service when unlicensed at the call', async () => {
			licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
			await new ExecutionLimitsModule().init();

			await registeredProvider().afterTeamProjectCreated?.('project-1');

			expect(service.assignNewProjectsPolicyTo).not.toHaveBeenCalled();
		});

		it('assigns the policy of the newProjects scope when licensed at the call', async () => {
			licenseState.isExecutionLimitsLicensed.mockReturnValue(true);
			await new ExecutionLimitsModule().init();

			await registeredProvider().afterTeamProjectCreated?.('project-1');

			expect(service.assignNewProjectsPolicyTo).toHaveBeenCalledExactlyOnceWith('project-1');
		});

		it('assigns the policy when the licence started after the boot', async () => {
			licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
			await new ExecutionLimitsModule().init();
			licenseState.isExecutionLimitsLicensed.mockReturnValue(true);

			await registeredProvider().afterTeamProjectCreated?.('project-1');

			expect(service.assignNewProjectsPolicyTo).toHaveBeenCalledExactlyOnceWith('project-1');
		});
	});

	it('records the policy of a deleted project also when unlicensed', async () => {
		licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
		const service = mockInstance(ExecutionLimitAssignmentService);
		const announce = async () => {};
		service.recordPolicyOfDeletedProject.mockResolvedValue(announce);
		await new ExecutionLimitsModule().init();
		const ctx = {};

		const result = await registeredProvider().beforeProjectDeleted?.(
			{ projectId: 'project-1', userId: 'user-1', loginId: 'login-1' },
			ctx,
		);

		expect(service.recordPolicyOfDeletedProject).toHaveBeenCalledExactlyOnceWith(
			'project-1',
			'user-1',
			'login-1',
			ctx,
		);
		expect(result).toBe(announce);
	});

	it.each([
		['worker', 0],
		['main', 1],
		['webhook', 1],
	] as const)('on a %s instance starts the usage cache %i times', async (instanceType, calls) => {
		licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
		mockInstance(InstanceSettings, { instanceType });

		await new ExecutionLimitsModule().init();

		expect(usageCache.start).toHaveBeenCalledTimes(calls);
	});

	it('loads the limits on init, before the process takes work', async () => {
		licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
		const snapshot = mockInstance(ExecutionLimitsSnapshot);
		let finishStart = () => {};
		snapshot.start.mockReturnValue(new Promise<void>((resolve) => (finishStart = resolve)));
		const onInitDone = vi.fn();

		const init = new ExecutionLimitsModule().init().then(onInitDone);
		await vi.waitFor(() => expect(snapshot.start).toHaveBeenCalledTimes(1));
		await new Promise(setImmediate);
		expect(onInitDone).not.toHaveBeenCalled();

		finishStart();
		await init;
		expect(onInitDone).toHaveBeenCalledTimes(1);
	});

	it('owns the project limit entity, the policy entities, the two usage entities and the audit entity', async () => {
		const module = new ExecutionLimitsModule();

		expect(await module.entities()).toEqual([
			ProjectExecutionLimit,
			ExecutionLimitPolicy,
			ExecutionLimitPolicyAssignment,
			ExecutionLimitPolicyScopeAssignment,
			ExecutionLimitUsage,
			ExecutionLimitInstanceUsage,
			ExecutionLimitAudit,
		]);
	});

	it('declares the usage pruning task', async () => {
		expect(await new ExecutionLimitsModule().systemTasks()).toEqual([
			ExecutionLimitUsagePruningTask,
		]);
	});
});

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
import { ExecutionLimitProjectHooks } from '../execution-limit-project-hooks';
import { ExecutionLimitsSnapshot } from '../execution-limits-snapshot';

const registeredCheckNames = () =>
	Container.get(PolicyCheckMetadata)
		.getClasses()
		.map((checkClass) => checkClass.name);

describe('ExecutionLimitsModule', () => {
	let licenseState: ReturnType<typeof mockInstance<LicenseState>>;
	let usageCache: ReturnType<typeof mockInstance<ExecutionUsageCache>>;
	let hooks: ReturnType<typeof mockInstance<ProjectMutationHooksProxy>>;

	beforeEach(() => {
		licenseState = mockInstance(LicenseState);
		usageCache = mockInstance(ExecutionUsageCache);
		hooks = mockInstance(ProjectMutationHooksProxy);
		mockInstance(ExecutionLimitsSnapshot);
		mockInstance(ExecutionLimitAssignmentService);
		mockInstance(InstanceSettings, { instanceType: 'main' });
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
	it('registers the controller and limit check and starts the caches when unlicensed', async () => {
		const controllerMetadata = new ControllerRegistryMetadata();
		Container.set(ControllerRegistryMetadata, controllerMetadata);
		licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
		const snapshot = mockInstance(ExecutionLimitsSnapshot);

		expect([...controllerMetadata.controllerClasses]).toEqual([]);

		await new ExecutionLimitsModule().init();

		const registeredControllers = [...controllerMetadata.controllerClasses];
		expect(registeredControllers).toHaveLength(2);
		const { ExecutionLimitsController } = await import('../execution-limits.controller.js');
		const { ExecutionLimitPoliciesController } = await import(
			'../execution-limit-policies.controller.js'
		);
		expect(registeredControllers).toEqual([
			ExecutionLimitsController,
			ExecutionLimitPoliciesController,
		]);
		expect(
			controllerMetadata.getControllerMetadata(ExecutionLimitsController as never).basePath,
		).toBe('/execution-limits');
		expect(
			controllerMetadata.getControllerMetadata(ExecutionLimitPoliciesController as never).basePath,
		).toBe('/execution-limits/policies');
		expect(registeredCheckNames()).toContain('ExecutionLimitPolicyCheck');
		expect(snapshot.start).toHaveBeenCalledTimes(1);
		expect(usageCache.start).toHaveBeenCalledTimes(1);
	});

	it.each([false, true])(
		'registers the project hooks at boot when licensed is %s',
		async (licensed) => {
			licenseState.isExecutionLimitsLicensed.mockReturnValue(licensed);

			await new ExecutionLimitsModule().init();

			expect(hooks.registerProvider).toHaveBeenCalledExactlyOnceWith(
				expect.any(ExecutionLimitProjectHooks),
			);
		},
	);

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

	it('owns the policy entities, the two usage entities and the audit entity', async () => {
		const module = new ExecutionLimitsModule();

		expect(await module.entities()).toEqual([
			ExecutionLimitPolicy,
			ExecutionLimitPolicyAssignment,
			ExecutionLimitPolicyScopeAssignment,
			ExecutionLimitUsage,
			ExecutionLimitInstanceUsage,
			ExecutionLimitAudit,
		]);
	});

	it('registers the usage fold step', async () => {
		const registry = new FoldStepRegistry();
		Container.set(FoldStepRegistry, registry);
		Container.set(DataSource, { manager: {} } as unknown as DataSource);

		await new ExecutionLimitsModule().registerFoldSteps();

		expect(registry.getAll().map((step) => step.name)).toEqual(['execution_limit_usage']);
	});

	it('declares the usage pruning task', async () => {
		expect(await new ExecutionLimitsModule().systemTasks()).toEqual([
			ExecutionLimitUsagePruningTask,
		]);
	});
});

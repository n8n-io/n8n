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

	it('removes the policy of a deleted project also when unlicensed', async () => {
		licenseState.isExecutionLimitsLicensed.mockReturnValue(false);
		const service = mockInstance(ExecutionLimitAssignmentService);
		const announce = async () => {};
		service.removePolicyOfDeletedProject.mockResolvedValue(announce);
		await new ExecutionLimitsModule().init();
		const ctx = {};

		const result = await registeredProvider().beforeProjectDeleted?.(
			{ projectId: 'project-1', userId: 'user-1', loginId: 'login-1' },
			ctx,
		);

		expect(service.removePolicyOfDeletedProject).toHaveBeenCalledExactlyOnceWith(
			'project-1',
			'user-1',
			'login-1',
			ctx,
		);
		expect(result).toBe(announce);
	});

	it.each([
		[false, false, 0],
		[true, false, 0],
		[false, true, 1],
		[true, true, 1],
	])(
		'when licensed at boot is %s and at the call is %s, assigns the newProjects policy %i times',
		async (bootLicensed, callLicensed, calls) => {
			const service = mockInstance(ExecutionLimitAssignmentService);
			licenseState.isExecutionLimitsLicensed.mockReturnValue(bootLicensed);
			await new ExecutionLimitsModule().init();
			licenseState.isExecutionLimitsLicensed.mockReturnValue(callLicensed);

			await registeredProvider().afterTeamProjectCreated?.('project-1');

			expect(service.assignPolicyToNewProject).toHaveBeenCalledTimes(calls);
			if (calls) expect(service.assignPolicyToNewProject).toHaveBeenCalledWith('project-1');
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

import { LicenseState, Logger } from '@n8n/backend-common';
import { ProjectMutationHooksProxy } from '@n8n/backend-services';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { FoldStepRegistry } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { ExecutionLimitAssignmentRepository } from '../execution-limit-assignment.repository';
import { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitInstanceUsage } from '../execution-limit-instance-usage.entity';
import { ExecutionLimitUsage } from '../execution-limit-usage.entity';
import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitPolicyCheck } from '../execution-limit.check';
import { ExecutionLimitsModule } from '../execution-limits.module';
import { ExecutionLimitsService } from '../execution-limits.service';
import { ExecutionLimitsSnapshot, REFRESH_INTERVAL_MS } from '../execution-limits-snapshot';
import { ExecutionUsageCache, USAGE_REFRESH_INTERVAL_MS } from '../execution-usage-cache';
import { toUtcDay } from '../execution-usage-period';
import { ExecutionUsageService } from '../execution-usage.service';
import { assignPolicyToProject, insertPolicy } from './policy-rows';

// The audit table stores the user id in a uuid column on Postgres.
const ADMIN_USER_ID = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e21';

describe('ExecutionLimitPolicyCheck with a database', () => {
	let isLicensedSpy: ReturnType<typeof vi.spyOn>;

	const admissionOf = (projectId: string) => ({
		artifact: { kind: 'workflow' as const, id: 'wf-1', name: 'Nightly sync' },
		projectId,
		projectType: 'team' as const,
		mode: 'trigger' as const,
		source: null,
		engine: 'v1' as const,
	});

	const admit = async (projectId: string) => {
		const licenseState = mock<LicenseState>();
		licenseState.isExecutionLimitsLicensed.mockReturnValue(true);
		const check = new ExecutionLimitPolicyCheck(
			Container.get(ExecutionLimitsService),
			Container.get(ExecutionUsageService),
			licenseState,
			Container.get(Logger),
		);

		return await check.onExecutionAdmission(admissionOf(projectId));
	};

	const usageRow = (startedCount: number) => ({
		day: toUtcDay(new Date()),
		entityType: 'workflow' as const,
		startedCount,
		blockedCount: 0,
		updatedAt: new Date(),
	});

	beforeAll(async () => {
		await testModules.loadModules(['execution-limits'], {
			'execution-limits': async () => await import('../execution-limits.module.js'),
		});
		await testDb.init();
	});

	beforeEach(async () => {
		isLicensedSpy = vi
			.spyOn(Container.get(LicenseState), 'isExecutionLimitsLicensed')
			.mockReturnValue(true);
		const dataSource = Container.get(DataSource);
		await dataSource.getRepository(ExecutionLimitUsage).clear();
		await dataSource.getRepository(ExecutionLimitInstanceUsage).clear();
		await dataSource.getRepository(ExecutionLimitPolicy).delete({});
		await testDb.truncate(['Project', 'Settings']);
	});

	afterEach(() => {
		isLicensedSpy.mockRestore();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('refuses a run from the loaded instance usage, after the usage rows are gone', async () => {
		const project = await createTeamProject();
		await Container.get(ExecutionLimitsService).updateSettings(
			{ periodUnit: 'month', instanceMaxExecutions: 5 },
			{ userId: ADMIN_USER_ID, publicApi: false },
		);
		const usageRows = Container.get(DataSource).getRepository(ExecutionLimitInstanceUsage);
		await usageRows.insert(usageRow(5));
		await Container.get(ExecutionLimitsSnapshot).reload();
		await Container.get(ExecutionUsageCache).refresh();

		// A refusal now can only come from memory.
		await usageRows.clear();

		const { violations } = await admit(project.id);

		expect(violations).toEqual([
			expect.objectContaining({ scope: 'instance', projectId: project.id, limit: 5, usage: 5 }),
		]);
	});

	it('refuses a run of a project with a policy at its limit and allows a project with none', async () => {
		const [limited, free] = [await createTeamProject(), await createTeamProject()];
		const policyId = await insertPolicy({ name: 'Free tier', maxExecutions: 5 });
		await assignPolicyToProject(policyId, limited.id);
		const usageRows = Container.get(DataSource).getRepository(ExecutionLimitUsage);
		await usageRows.insert([
			{ ...usageRow(5), projectId: limited.id },
			{ ...usageRow(50), projectId: free.id },
		]);
		await Container.get(ExecutionLimitsSnapshot).reload();
		await Container.get(ExecutionUsageCache).refresh();

		// A refusal now can only come from memory.
		await usageRows.clear();

		expect((await admit(limited.id)).violations).toEqual([
			expect.objectContaining({
				scope: 'project',
				projectId: limited.id,
				limit: 5,
				usage: 5,
				policyId,
				policyName: 'Free tier',
			}),
		]);
		expect((await admit(free.id)).violations).toEqual([]);
	});

	it('names no policy when the project has its own limits', async () => {
		const project = await createTeamProject();
		await Container.get(ExecutionLimitAssignmentService).setProjectSpecificLimits(
			project.id,
			{ periodUnit: 'month', maxExecutions: 5 },
			{ userId: ADMIN_USER_ID, publicApi: false },
		);
		const [own] = await Container.get(ExecutionLimitAssignmentRepository).findAssignmentsOfProjects(
			[project.id],
			{},
		);
		await Container.get(DataSource)
			.getRepository(ExecutionLimitUsage)
			.insert({ ...usageRow(5), projectId: project.id });
		await Container.get(ExecutionLimitsSnapshot).reload();
		await Container.get(ExecutionUsageCache).refresh();

		expect((await admit(project.id)).violations).toEqual([
			expect.objectContaining({ scope: 'project', policyId: own.policyId, policyName: null }),
		]);
	});

	it('refuses a run above the limit when the licence turns on after an unlicensed boot', async () => {
		const project = await createTeamProject();
		const dataSource = Container.get(DataSource);
		const usageRows = dataSource.getRepository(ExecutionLimitUsage);
		await assignPolicyToProject(await insertPolicy({ maxExecutions: 5 }), project.id);
		await usageRows.insert({ ...usageRow(5), projectId: project.id });

		const previousFoldSteps = Container.get(FoldStepRegistry);
		const previousHooks = Container.get(ProjectMutationHooksProxy);
		const snapshot = Container.get(ExecutionLimitsSnapshot);
		const usageCache = Container.get(ExecutionUsageCache);
		const usageService = Container.get(ExecutionUsageService);
		isLicensedSpy.mockReturnValue(false);

		Container.set(FoldStepRegistry, new FoldStepRegistry());
		Container.set(ProjectMutationHooksProxy, new ProjectMutationHooksProxy(mock<Logger>()));
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

		try {
			await new ExecutionLimitsModule().init();

			const check = Container.get(ExecutionLimitPolicyCheck);

			expect(snapshot.read(project.id)).toBeNull();
			expect(usageService.getCachedUsage({ type: 'project', projectId: project.id })).toBeNull();
			expect((await check.onExecutionAdmission(admissionOf(project.id))).violations).toEqual([]);

			isLicensedSpy.mockReturnValue(true);
			await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);
			await vi.waitFor(() => expect(snapshot.read(project.id)).not.toBeNull());
			await vi.advanceTimersByTimeAsync(USAGE_REFRESH_INTERVAL_MS);
			await vi.waitFor(() =>
				expect(
					usageService.getCachedUsage({ type: 'project', projectId: project.id }),
				).not.toBeNull(),
			);

			// Cleared after the caches loaded, so the check must use memory.
			await dataSource.getRepository(ExecutionLimitPolicy).delete({});
			await usageRows.clear();

			expect((await check.onExecutionAdmission(admissionOf(project.id))).violations).toEqual([
				expect.objectContaining({ scope: 'project', projectId: project.id, limit: 5, usage: 5 }),
			]);
		} finally {
			snapshot.stop();
			usageCache.stop();
			vi.useRealTimers();
			Container.set(FoldStepRegistry, previousFoldSteps);
			Container.set(ProjectMutationHooksProxy, previousHooks);
		}
	});
});

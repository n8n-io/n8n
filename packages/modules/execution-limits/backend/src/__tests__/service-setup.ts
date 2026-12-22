import type { ProjectType } from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { DatabaseConfig } from '@n8n/config';
import { DbLockService, SettingsRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { ExecutionLimitAudit } from '../execution-limit-audit.entity';
import { ExecutionLimitAssignmentRepository } from '../execution-limit-assignment.repository';
import { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitPolicy } from '../execution-limit-policy.entity';
import { ExecutionLimitsSnapshot } from '../execution-limits-snapshot';
import type { ExecutionLimitsEventMap } from '../execution-limits.events';
import type { ExecutionLimits } from '../execution-limits.types';
import { scopePolicyIds } from './policy-rows';

export const USER_ID = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e11';
export const ACTOR = { userId: USER_ID, publicApi: false } as const;
export const UNKNOWN_POLICY_ID = '0b0f6f3e-6a53-4f0c-9d3b-2f2a8f1c5e12';
export const SETTINGS_KEY = 'features.executionLimits';

export const events: Array<ExecutionLimitsEventMap['execution-limit-audit-recorded']> = [];

export function useServiceTestDb() {
	let isLicensedSpy: ReturnType<typeof vi.spyOn>;

	beforeAll(async () => {
		// Parallel writes must use separate Postgres connections, or the pool runs them in turn.
		Container.get(DatabaseConfig).postgresdb.poolSize = 4;
		await testModules.loadModules(['execution-limits'], {
			'execution-limits': async () => await import('../execution-limits.module.js'),
		});
		await testDb.init();
		Container.get(EventService).on('execution-limit-audit-recorded', (event) => events.push(event));
	});

	beforeEach(async () => {
		isLicensedSpy = vi
			.spyOn(Container.get(LicenseState), 'isExecutionLimitsLicensed')
			.mockReturnValue(true);
		// The delete of a project also deletes its limit.
		await testDb.truncate(['Project', 'Settings', 'ExecutionLimitAudit']);
		await Container.get(DataSource).getRepository(ExecutionLimitPolicy).delete({});
		events.length = 0;
	});

	afterEach(() => {
		isLicensedSpy.mockRestore();
	});

	afterAll(async () => {
		await testDb.terminate();
	});
}

export async function readAuditRows() {
	return await Container.get(DataSource).manager.find(ExecutionLimitAudit, {
		select: ['action', 'policyId', 'projectId', 'scope', 'before', 'after', 'updatedBy'],
		order: { id: 'ASC' },
	});
}

export const allPolicyRows = async () =>
	await Container.get(DataSource).getRepository(ExecutionLimitPolicy).find();
// Leaves out the instance policy, which each write of the instance limit makes or changes.
export const policyRows = async () => {
	const instancePolicyIds = await scopePolicyIds('instance');
	return (await allPolicyRows()).filter(({ id }) => !instancePolicyIds.includes(id));
};
export const assignments = () => Container.get(ExecutionLimitAssignmentRepository);
export const settingsRow = async () =>
	await Container.get(SettingsRepository).findByKey(SETTINGS_KEY);
export const spyOnWriteLock = () => {
	const lockSpy = vi.spyOn(Container.get(DbLockService), 'lockInTransaction');
	onTestFinished(() => lockSpy.mockRestore());
	return lockSpy;
};
export const reloadSnapshot = async () => await Container.get(ExecutionLimitsSnapshot).reload();
export const readLimits = (projectId: string, projectType: ProjectType = 'team') =>
	Container.get(ExecutionLimitsSnapshot).read(projectId, projectType);
export const policyIdsOf = async (projectId: string) =>
	(await assignments().findAssignmentsOfProjects([projectId], {})).map(({ policyId }) => policyId);
export const findPolicyRow = async (id: string) =>
	await Container.get(DataSource)
		.getRepository(ExecutionLimitPolicy)
		.findOne({
			where: { id },
			select: { id: true, name: true, description: true, periodUnit: true, maxExecutions: true },
		});
export const setProjectSpecific = async (projectId: string, limits: ExecutionLimits) => {
	await Container.get(ExecutionLimitAssignmentService).setProjectSpecificLimits(
		projectId,
		limits,
		ACTOR,
	);
	const [policyId] = await policyIdsOf(projectId);
	return policyId;
};
export const deleteProjectLimits = async (projectId: string) =>
	await Container.get(TransactionRunner).run(
		{},
		async (ctx) =>
			await Container.get(ExecutionLimitAssignmentService).removePolicyOfDeletedProject(
				projectId,
				USER_ID,
				undefined,
				ctx,
			),
	);

import type { SourceControlledFile } from '@n8n/api-types';
import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import {
	ExecutionLimitAssignmentService,
	ExecutionLimitPolicyService,
} from '@n8n/backend-module-execution-limits';
import { EventService } from '@n8n/backend-services';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { ProjectRepository, WorkflowRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { LicenseMocker } from '@test-integration/license';
import { mock } from 'vitest-mock-extended';

import { createOwner } from '../shared/db/users';

import { License } from '@/license';
import { packagedModules } from '@/modules/modules.manifest';
import { SourceControlImportService } from '@/modules/source-control.ee/source-control-import.service.ee';

describe('SourceControlImportService project deletion', () => {
	const changes: unknown[] = [];
	let importService: SourceControlImportService;
	let policyService: ExecutionLimitPolicyService;
	let assignmentService: ExecutionLimitAssignmentService;
	let owner: User;
	const actor = () => ({ userId: owner.id, publicApi: false }) as const;

	const assignmentsOf = async (projectId: string) =>
		(
			await Container.get(DataSource)
				.getRepository('ExecutionLimitPolicyAssignment')
				.findBy({ projectId })
		).map((row) => (row as { policyId: string }).policyId);

	const auditRows = async () =>
		await Container.get(DataSource).getRepository('ExecutionLimitAudit').find();

	const pullDeletes = async (project: { id: string; name: string }) =>
		await importService.deleteTeamProjectsNotInWorkfolder(
			owner,
			[mock<SourceControlledFile>({ id: project.id, name: project.name })],
			[],
		);

	beforeAll(async () => {
		await testModules.loadModules(['data-table', 'execution-limits'], packagedModules);
		await testDb.init();

		const license = new LicenseMocker();
		license.mock(Container.get(License));
		license.mockLicenseState(Container.get(LicenseState));
		license.enable('feat:executionLimits');
		await Container.get(ModuleRegistry).initModules('main', ['execution-limits']);

		importService = Container.get(SourceControlImportService);
		policyService = Container.get(ExecutionLimitPolicyService);
		assignmentService = Container.get(ExecutionLimitAssignmentService);
		Container.get(EventService).on('execution-limit-audit-recorded', (event) =>
			changes.push(event),
		);
	});

	beforeEach(async () => {
		owner = await createOwner();
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		changes.length = 0;
		await testDb.truncate([
			'User',
			'Project',
			'ProjectRelation',
			'Settings',
			'ExecutionLimitAudit',
		]);
		await Container.get(DataSource).getRepository('ExecutionLimitPolicy').delete({});
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('a project with a shared policy', () => {
		let projectId: string;
		let projectName: string;
		let policyId: string;

		beforeEach(async () => {
			const project = await createTeamProject('Limited', owner);
			({ id: projectId, name: projectName } = project);
			({ id: policyId } = await policyService.createPolicy(
				{ name: 'Limited', periodUnit: 'month', maxExecutions: 10 },
				actor(),
			));
			await assignmentService.assignPolicyToProjects(policyId, [projectId], actor());
			await Container.get(DataSource).getRepository('ExecutionLimitAudit').clear();
			changes.length = 0;
		});

		it('writes one unassigned row and keeps the policy when a pull deletes the project', async () => {
			await pullDeletes({ id: projectId, name: projectName });

			expect(await Container.get(ProjectRepository).findOneBy({ id: projectId })).toBeNull();
			expect(await assignmentsOf(projectId)).toEqual([]);
			expect(
				await Container.get(DataSource)
					.getRepository('ExecutionLimitPolicy')
					.findOneBy({ id: policyId }),
			).not.toBeNull();
			expect(await auditRows()).toEqual([
				expect.objectContaining({
					action: 'unassigned',
					policyId,
					projectId,
					updatedBy: owner.id,
					loginId: null,
				}),
			]);
			expect(changes).toEqual([
				{
					action: 'unassigned',
					policyId,
					projectId,
					scope: null,
					before: { name: 'Limited', periodUnit: 'month', maxExecutions: 10 },
					after: null,
					updatedBy: owner.id,
				},
			]);
		});

		it('writes no row and emits no event when the delete transaction rolls back', async () => {
			vi.spyOn(
				Container.get(WorkflowRepository),
				'removeMissingFromCallerAllowlists',
			).mockRejectedValueOnce(new Error('The allowlist purge failed'));

			await expect(pullDeletes({ id: projectId, name: projectName })).rejects.toThrow(
				'while pulling from source control: The allowlist purge failed',
			);

			expect(await Container.get(ProjectRepository).findOneBy({ id: projectId })).not.toBeNull();
			expect(await assignmentsOf(projectId)).toEqual([policyId]);
			expect(await auditRows()).toEqual([]);
			expect(changes).toEqual([]);
		});
	});

	it('writes one deleted row and deletes the own-limits policy when a pull deletes the project', async () => {
		const project = await createTeamProject('Project-specific limits', owner);
		await assignmentService.setProjectSpecificLimits(
			project.id,
			{ periodUnit: 'week', maxExecutions: 10 },
			actor(),
		);
		const [ownPolicyId] = await assignmentsOf(project.id);
		await Container.get(DataSource).getRepository('ExecutionLimitAudit').clear();
		changes.length = 0;

		await pullDeletes(project);

		expect(await Container.get(ProjectRepository).findOneBy({ id: project.id })).toBeNull();
		expect(
			await Container.get(DataSource)
				.getRepository('ExecutionLimitPolicy')
				.findOneBy({ id: ownPolicyId }),
		).toBeNull();
		expect(await auditRows()).toEqual([
			expect.objectContaining({
				action: 'deleted',
				policyId: ownPolicyId,
				updatedBy: owner.id,
				loginId: null,
			}),
		]);
		expect(changes).toEqual([
			{
				action: 'deleted',
				policyId: ownPolicyId,
				projectId: project.id,
				scope: null,
				before: { name: null, periodUnit: 'week', maxExecutions: 10 },
				after: null,
				updatedBy: owner.id,
			},
		]);
	});
});

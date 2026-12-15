import { EventService } from '@n8n/backend-services';
import { createTeamProject } from '@n8n/backend-test-utils';

import { Container } from '@n8n/di';
import { ConflictError } from '@n8n/errors';

import { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitPolicyService } from '../execution-limit-policy.service';
import type { ExecutionLimitsEventMap } from '../execution-limits.events';
import type { ExecutionLimits } from '../execution-limits.types';
import { ExecutionLimitsService } from '../execution-limits.service';

import {
	ACTOR,
	USER_ID,
	UNKNOWN_POLICY_ID,
	assignments,
	setProjectSpecific,
	deleteProjectLimits,
	useServiceTestDb,
} from './service-setup';

describe('execution limit services', () => {
	let service: ExecutionLimitsService;
	let policyService: ExecutionLimitPolicyService;
	let assignmentService: ExecutionLimitAssignmentService;

	useServiceTestDb();

	beforeAll(() => {
		service = Container.get(ExecutionLimitsService);
		policyService = Container.get(ExecutionLimitPolicyService);
		assignmentService = Container.get(ExecutionLimitAssignmentService);
	});

	describe('telemetry reports', () => {
		type SavedEvent = ExecutionLimitsEventMap['execution-limit-policy-saved'];
		type AssignmentsEvent = ExecutionLimitsEventMap['execution-limit-policy-assignments-updated'];
		const saved: SavedEvent[] = [];
		const assignmentsUpdated: AssignmentsEvent[] = [];
		const limits: ExecutionLimits = { periodUnit: 'week', maxExecutions: 40 };

		beforeAll(() => {
			const eventService = Container.get(EventService);
			eventService.on('execution-limit-policy-saved', (event) => saved.push(event));
			eventService.on('execution-limit-policy-assignments-updated', (event) =>
				assignmentsUpdated.push(event),
			);
		});

		const clearReports = () => {
			saved.length = 0;
			assignmentsUpdated.length = 0;
		};

		beforeEach(clearReports);

		const newPolicy = async (maxExecutions: number | null = 20) =>
			await policyService.createPolicy(
				{ name: `Policy ${Math.random()}`, periodUnit: 'month', maxExecutions },
				ACTOR,
			);

		it('reports a created shared policy', async () => {
			const policy = await policyService.createPolicy(
				{ name: 'Free tier', periodUnit: 'month', maxExecutions: 50 },
				ACTOR,
			);

			expect(saved).toEqual([
				{
					...ACTOR,
					action: 'created',
					policyScope: 'shared',
					policyId: policy.id,
					periodUnit: 'month',
					maxExecutions: 50,
					projectCount: 0,
				},
			]);
			expect(assignmentsUpdated).toEqual([]);
		});

		it('reports an updated shared policy with its new values and project count', async () => {
			const policy = await newPolicy();
			const project = await createTeamProject();
			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);
			clearReports();

			await policyService.updatePolicy(policy.id, { periodUnit: 'week', maxExecutions: 30 }, ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'updated',
					policyScope: 'shared',
					policyId: policy.id,
					periodUnit: 'week',
					maxExecutions: 30,
					projectCount: 1,
				}),
			]);
		});

		it('reports a duplicated policy with the id of the copy', async () => {
			const original = await newPolicy(25);
			clearReports();

			const copy = await policyService.duplicatePolicy(original.id, 'Copy', ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'duplicated',
					policyScope: 'shared',
					policyId: copy.id,
					maxExecutions: 25,
					projectCount: 0,
				}),
			]);
			expect(copy.id).not.toBe(original.id);
		});

		it('reports a deleted policy with the values it had', async () => {
			const policy = await newPolicy(null);
			clearReports();

			await policyService.deletePolicy(policy.id, ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'deleted',
					policyScope: 'shared',
					policyId: policy.id,
					periodUnit: 'month',
					maxExecutions: null,
					projectCount: 0,
				}),
			]);
		});

		it('reports the projects of an assign as a deduplicated count', async () => {
			const policy = await newPolicy();
			const [first, second] = [await createTeamProject(), await createTeamProject()];

			await assignmentService.assignPolicyToProjects(
				policy.id,
				[first.id, second.id, first.id],
				ACTOR,
			);

			expect(assignmentsUpdated).toEqual([
				{
					...ACTOR,
					action: 'assigned',
					target: 'projects',
					policyId: policy.id,
					projectCount: 2,
				},
			]);
		});

		it('reports an unassign of projects, counting a repeated id once', async () => {
			const policy = await newPolicy();
			const project = await createTeamProject();
			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);
			clearReports();

			await assignmentService.unassignPolicyFromProjects(
				policy.id,
				[project.id, project.id],
				ACTOR,
			);

			expect(assignmentsUpdated).toEqual([
				expect.objectContaining({
					action: 'unassigned',
					target: 'projects',
					policyId: policy.id,
					projectCount: 1,
				}),
			]);
		});

		it('reports the own limits that a shared policy replaces as deleted', async () => {
			const project = await createTeamProject();
			const policy = await newPolicy();
			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);
			clearReports();

			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'deleted',
					policyScope: 'project',
					periodUnit: 'week',
					maxExecutions: 40,
					projectCount: 0,
				}),
			]);
			expect(assignmentsUpdated).toEqual([
				expect.objectContaining({ action: 'assigned', policyId: policy.id, projectCount: 1 }),
			]);
		});

		it('reports one unassignment for each shared policy that an assign replaces', async () => {
			const [old, next] = [await newPolicy(), await newPolicy()];
			const [first, second, third] = [
				await createTeamProject(),
				await createTeamProject(),
				await createTeamProject(),
			];
			await assignmentService.assignPolicyToProjects(old.id, [first.id, second.id], ACTOR);
			await assignmentService.assignPolicyToProjects(next.id, [third.id], ACTOR);
			clearReports();

			await assignmentService.assignPolicyToProjects(
				next.id,
				[first.id, second.id, third.id],
				ACTOR,
			);

			expect(saved).toEqual([]);
			expect(assignmentsUpdated).toEqual([
				expect.objectContaining({ action: 'assigned', policyId: next.id, projectCount: 3 }),
				expect.objectContaining({ action: 'unassigned', policyId: old.id, projectCount: 2 }),
			]);
		});

		it('reports the shared policy that own limits replace as unassigned', async () => {
			const project = await createTeamProject();
			const policy = await newPolicy();
			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);
			clearReports();

			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({ action: 'created', policyScope: 'project' }),
			]);
			expect(assignmentsUpdated).toEqual([
				expect.objectContaining({
					action: 'unassigned',
					target: 'projects',
					policyId: policy.id,
					projectCount: 1,
				}),
			]);
		});

		it('reports no event when an unassign names no projects', async () => {
			const policy = await newPolicy();

			await assignmentService.unassignPolicyFromProjects(policy.id, [], ACTOR);

			expect(assignmentsUpdated).toEqual([]);
		});

		it('reports the first own limits of a project as created', async () => {
			const project = await createTeamProject();

			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);

			expect(saved).toEqual([
				{
					...ACTOR,
					action: 'created',
					policyScope: 'project',
					policyId: null,
					periodUnit: 'week',
					maxExecutions: 40,
					projectCount: 1,
				},
			]);
		});

		it('reports a change of own limits as updated', async () => {
			const project = await createTeamProject();
			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);
			clearReports();

			await assignmentService.setProjectSpecificLimits(
				project.id,
				{ periodUnit: 'day', maxExecutions: 5 },
				ACTOR,
			);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'updated',
					policyScope: 'project',
					policyId: null,
					periodUnit: 'day',
					maxExecutions: 5,
					projectCount: 1,
				}),
			]);
		});

		it('reports the removal of own limits with the old values', async () => {
			const project = await createTeamProject();
			await assignmentService.setProjectSpecificLimits(project.id, limits, ACTOR);
			clearReports();

			await assignmentService.removeProjectLimits(project.id, ACTOR);

			expect(saved).toEqual([
				expect.objectContaining({
					action: 'deleted',
					policyScope: 'project',
					policyId: null,
					periodUnit: 'week',
					maxExecutions: 40,
					projectCount: 0,
				}),
			]);
		});

		it('reports the removal of a shared policy as an unassignment', async () => {
			const project = await createTeamProject();
			const policy = await newPolicy();
			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);
			clearReports();

			await assignmentService.removeProjectLimits(project.id, ACTOR);

			expect(saved).toEqual([]);
			expect(assignmentsUpdated).toEqual([
				{
					...ACTOR,
					action: 'unassigned',
					target: 'projects',
					policyId: policy.id,
					projectCount: 1,
				},
			]);
		});

		it('reports the removal from the rows that it reads under the lock', async () => {
			const project = await createTeamProject();
			const policy = await newPolicy();
			await assignmentService.assignPolicyToProjects(policy.id, [project.id], ACTOR);
			clearReports();
			// The read before the lock sees project-specific limits that a later write replaced.
			const staleRead = vi.spyOn(assignments(), 'findAssignmentsOfProjects').mockResolvedValueOnce([
				{
					policyId: UNKNOWN_POLICY_ID,
					projectId: project.id,
					name: null,
					periodUnit: 'week',
					maxExecutions: 5,
				},
			]);

			try {
				await assignmentService.removeProjectLimits(project.id, ACTOR);
			} finally {
				staleRead.mockRestore();
			}

			expect(saved).toEqual([]);
			expect(assignmentsUpdated).toEqual([
				{
					...ACTOR,
					action: 'unassigned',
					target: 'projects',
					policyId: policy.id,
					projectCount: 1,
				},
			]);
		});

		it('reports nothing when the project has no limit to remove', async () => {
			const project = await createTeamProject();

			await assignmentService.removeProjectLimits(project.id, ACTOR);

			expect(saved).toEqual([]);
			expect(assignmentsUpdated).toEqual([]);
		});

		it('reports a policy assigned to the newProjects scope with no project count', async () => {
			const policy = await newPolicy();

			await assignmentService.assignPolicyToScope(policy.id, 'newProjects', ACTOR);

			expect(assignmentsUpdated).toEqual([
				{
					...ACTOR,
					action: 'assigned',
					target: 'newProjects',
					policyId: policy.id,
					projectCount: null,
				},
			]);
		});

		it('reports a policy removed from a scope with the id it had', async () => {
			const policy = await newPolicy();
			await assignmentService.assignPolicyToScope(policy.id, 'newProjects', ACTOR);
			clearReports();

			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);

			expect(assignmentsUpdated).toEqual([
				expect.objectContaining({
					action: 'unassigned',
					target: 'newProjects',
					policyId: policy.id,
					projectCount: null,
				}),
			]);
		});

		it('reports nothing when the scope has no policy to remove', async () => {
			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);
			clearReports();

			await assignmentService.unassignPolicyFromScope('newProjects', ACTOR);

			expect(assignmentsUpdated).toEqual([]);
		});

		it('reports an update of the instance limit with the instance values', async () => {
			await service.updateInstanceLimits({ periodUnit: 'week', maxExecutions: 1000 }, ACTOR);

			expect(saved).toEqual([
				{
					...ACTOR,
					action: 'updated',
					policyScope: 'instance',
					policyId: null,
					periodUnit: 'week',
					maxExecutions: 1000,
					projectCount: null,
				},
			]);
		});

		it('passes the public API client through to the report', async () => {
			const policy = await policyService.createPolicy(
				{ name: 'Public', periodUnit: 'month', maxExecutions: 10 },
				{ userId: USER_ID, publicApi: 'other' },
			);

			expect(saved).toEqual([
				expect.objectContaining({ userId: USER_ID, publicApi: 'other', policyId: policy.id }),
			]);
		});

		it('reports nothing when the write throws', async () => {
			await policyService.createPolicy(
				{ name: 'Taken', periodUnit: 'month', maxExecutions: 10 },
				ACTOR,
			);
			clearReports();

			await expect(
				policyService.createPolicy(
					{ name: 'Taken', periodUnit: 'month', maxExecutions: 10 },
					ACTOR,
				),
			).rejects.toThrow(ConflictError);

			expect(saved).toEqual([]);
		});

		it('reports nothing for the policy removal of a deleted project', async () => {
			const project = await createTeamProject();
			await setProjectSpecific(project.id, limits);
			clearReports();

			await deleteProjectLimits(project.id);

			expect(saved).toEqual([]);
			expect(assignmentsUpdated).toEqual([]);
		});
	});
});

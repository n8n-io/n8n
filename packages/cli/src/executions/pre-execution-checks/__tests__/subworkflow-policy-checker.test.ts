import { mockInstance } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import type { Project, User, WorkflowEntity } from '@n8n/db';
import type { INode, Workflow, WorkflowSettings } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';
import { mock } from 'vitest-mock-extended';

import {
	SUBWORKFLOW_AGENT_DENIAL_BASE_DESCRIPTION,
	SUBWORKFLOW_DENIAL_BASE_DESCRIPTION,
	SubworkflowPolicyDenialError,
} from '@/errors/subworkflow-policy-denial.error';
import type { AccessService } from '@/services/access.service';
import { OwnershipService } from '@/services/ownership.service';
import type { UrlService } from '@n8n/backend-services';
import { mockServiceAccount } from '@test/mock-objects';

import { SubworkflowPolicyChecker } from '../subworkflow-policy-checker';

describe('SubworkflowPolicyChecker', () => {
	const ownershipService = mockInstance(OwnershipService);
	const globalConfig = mock<GlobalConfig>({
		workflows: { callerPolicyDefaultOption: 'workflowsFromSameOwner' },
	});
	const accessService = mock<AccessService>();
	const urlService = mock<UrlService>();

	const checker = new SubworkflowPolicyChecker(
		mock(),
		ownershipService,
		globalConfig,
		accessService,
		urlService,
	);

	beforeEach(() => {
		vi.clearAllMocks();
		vi.restoreAllMocks();
		ownershipService.getWorkflowProjectCached.mockReset();
		ownershipService.getPersonalProjectOwnerCached.mockReset();
		accessService.hasReadAccess.mockReset();
		urlService.getInstanceBaseUrl.mockReset();
	});

	describe('no caller policy', () => {
		it('should fall back to `N8N_WORKFLOW_CALLER_POLICY_DEFAULT_OPTION`', async () => {
			globalConfig.workflows.callerPolicyDefaultOption = 'none';

			const parentWorkflow = mock<WorkflowEntity>();
			const subworkflowId = 'subworkflow-id';
			const subworkflow = mock<Workflow>({ id: subworkflowId }); // no caller policy

			const parentWorkflowProject = mock<Project>();
			const subworkflowProject = mock<Project>({ type: 'team' });
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(parentWorkflowProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(subworkflowProject);

			const check = checker.check(subworkflow, parentWorkflow.id);

			await expect(check).rejects.toThrowError(SubworkflowPolicyDenialError);

			globalConfig.workflows.callerPolicyDefaultOption = 'workflowsFromSameOwner';
		});
	});

	describe('`workflows-from-list` caller policy', () => {
		it('should allow if caller list contains parent workflow ID', async () => {
			const parentWorkflow = mock<WorkflowEntity>({ id: uuid() });

			const subworkflow = mock<Workflow>({
				settings: {
					callerPolicy: 'workflowsFromAList',
					callerIds: `123,456,bcdef,  ${parentWorkflow.id}`,
				},
			});

			const parentWorkflowProject = mock<Project>({ id: uuid() });
			const subworkflowProject = mock<Project>({ id: uuid() });
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(parentWorkflowProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(subworkflowProject);

			const check = checker.check(subworkflow, parentWorkflow.id);

			await expect(check).resolves.not.toThrow();
		});

		it('should deny if caller list does not contain parent workflow ID', async () => {
			const parentWorkflow = mock<WorkflowEntity>({ id: 'parent-workflow-id' });

			const parentWorkflowProject = mock<Project>({ id: uuid() });
			const subworkflowProject = mock<Project>({ id: uuid(), type: 'team' });
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(parentWorkflowProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(subworkflowProject);

			const subworkflowId = 'subworkflow-id';
			const subworkflow = mock<Workflow>({
				id: subworkflowId,
				settings: { callerPolicy: 'workflowsFromAList', callerIds: 'xyz' },
			});

			const check = checker.check(subworkflow, parentWorkflow.id);

			await expect(check).rejects.toThrowError(SubworkflowPolicyDenialError);
		});
	});

	describe('removed `any` caller policy', () => {
		it('should deny a cross-owner caller', async () => {
			const parentWorkflow = mock<WorkflowEntity>({ id: uuid() });
			const subworkflow = mock<Workflow>({
				id: 'subworkflow-id',
				settings: { callerPolicy: 'any' as WorkflowSettings.CallerPolicy },
			});

			const parentWorkflowProject = mock<Project>({ id: uuid() });
			const subworkflowProject = mock<Project>({ id: uuid(), type: 'team' });
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(parentWorkflowProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(subworkflowProject);

			const check = checker.check(subworkflow, parentWorkflow.id);

			await expect(check).rejects.toThrowError(SubworkflowPolicyDenialError);
		});

		it('should deny a same-owner caller', async () => {
			const parentWorkflow = mock<WorkflowEntity>({ id: uuid() });
			const subworkflow = mock<Workflow>({
				id: 'subworkflow-id',
				settings: { callerPolicy: 'any' as WorkflowSettings.CallerPolicy },
			});

			const bothWorkflowsProject = mock<Project>({ id: uuid(), type: 'team' });
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(bothWorkflowsProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(bothWorkflowsProject);

			const check = checker.check(subworkflow, parentWorkflow.id);

			await expect(check).rejects.toThrowError(SubworkflowPolicyDenialError);
		});

		it('should deny a project-scoped caller from the same project', async () => {
			const projectId = uuid();
			const subworkflow = mock<Workflow>({
				id: 'subworkflow-id',
				settings: { callerPolicy: 'any' as WorkflowSettings.CallerPolicy },
			});
			ownershipService.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: projectId, type: 'team' }),
			);

			await expect(checker.checkForProject(subworkflow, projectId)).rejects.toThrowError(
				SubworkflowPolicyDenialError,
			);
		});
	});

	describe('project-scoped caller', () => {
		it('should allow workflows owned by the caller project', async () => {
			const projectId = uuid();
			const subworkflow = mock<Workflow>({
				id: 'subworkflow-id',
				settings: { callerPolicy: 'workflowsFromSameOwner' },
			});
			ownershipService.getWorkflowProjectCached.mockResolvedValue(mock<Project>({ id: projectId }));

			await expect(checker.checkForProject(subworkflow, projectId)).resolves.not.toThrow();
		});

		it('should deny workflows owned by a different project', async () => {
			const subworkflow = mock<Workflow>({
				id: 'subworkflow-id',
				settings: { callerPolicy: 'workflowsFromSameOwner' },
			});
			ownershipService.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: uuid(), name: 'Engineering', type: 'team' }),
			);

			await expect(checker.checkForProject(subworkflow, uuid())).rejects.toMatchObject({
				message: 'The sub-workflow (subworkflow-id) cannot be called by this agent',
				description: `${SUBWORKFLOW_AGENT_DENIAL_BASE_DESCRIPTION} You will need an admin from the Engineering project to update the sub-workflow (subworkflow-id) settings to allow this agent to call it.`,
			});
		});

		it.each(['none', 'workflowsFromAList'] as const)(
			'should deny the `%s` caller policy',
			async (callerPolicy) => {
				const subworkflow = mock<Workflow>({
					id: 'subworkflow-id',
					settings: { callerPolicy },
				});
				ownershipService.getWorkflowProjectCached.mockResolvedValue(
					mock<Project>({ id: uuid(), type: 'team' }),
				);

				await expect(checker.checkForProject(subworkflow, uuid())).rejects.toThrowError(
					SubworkflowPolicyDenialError,
				);
			},
		);
	});

	describe('`workflows-from-same-owner` caller policy', () => {
		it('should deny if the two workflows are owned by different projects', async () => {
			const parentWorkflowProject = mock<Project>({ id: uuid() });
			const subworkflowProject = mock<Project>({ id: uuid(), type: 'team' });

			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(parentWorkflowProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(subworkflowProject);

			const subworkflowId = 'subworkflow-id';
			const subworkflow = mock<Workflow>({
				id: subworkflowId,
				settings: { callerPolicy: 'workflowsFromSameOwner' },
			});

			const check = checker.check(subworkflow, uuid());

			await expect(check).rejects.toThrowError(SubworkflowPolicyDenialError);
		});

		it('should allow if both workflows are owned by the same project', async () => {
			const parentWorkflow = mock<WorkflowEntity>();

			const bothWorkflowsProject = mock<Project>({ id: uuid() });

			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(bothWorkflowsProject); // parent workflow project
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(bothWorkflowsProject); // subworkflow project

			const subworkflow = mock<Workflow>({ settings: { callerPolicy: 'workflowsFromSameOwner' } });

			const check = checker.check(subworkflow, parentWorkflow.id);

			await expect(check).resolves.not.toThrow();
		});
	});

	describe('error details', () => {
		it('should contain description for accessible case', async () => {
			const parentWorkflow = mock<WorkflowEntity>({ id: uuid() });
			const subworkflowId = 'subworkflow-id';
			const subworkflow = mock<Workflow>({ id: subworkflowId, settings: { callerPolicy: 'none' } });

			const parentWorkflowProject = mock<Project>({ id: uuid() });
			const subworkflowProject = mock<Project>({ id: uuid() });
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(parentWorkflowProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(subworkflowProject);

			const subworkflowProjectOwner = Object.assign(new Person(), { id: uuid() });
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(subworkflowProjectOwner);
			accessService.hasReadAccess.mockResolvedValueOnce(true);

			const instanceUrl = 'https://n8n.test.com';
			urlService.getInstanceBaseUrl.mockReturnValueOnce(instanceUrl);

			const check = checker.check(
				subworkflow,
				parentWorkflow.id,
				mock<INode>(),
				subworkflowProjectOwner.id,
			);

			await expect(check).rejects.toMatchObject({
				message: `The sub-workflow (${subworkflowId}) cannot be called by this workflow`,
				description: `${SUBWORKFLOW_DENIAL_BASE_DESCRIPTION} <a href=\"${instanceUrl}/workflow/subworkflow-id\" target=\"_blank\">Update sub-workflow settings</a> to allow other workflows to call it.`,
			});
		});

		it('should contain description for inaccessible personal project case', async () => {
			const parentWorkflow = mock<WorkflowEntity>({ id: uuid() });
			const subworkflowId = 'subworkflow-id';
			const subworkflow = mock<Workflow>({ id: subworkflowId, settings: { callerPolicy: 'none' } });

			const parentWorkflowProject = mock<Project>({ id: uuid() });
			const subworkflowProject = mock<Project>({ id: uuid(), type: 'personal' });
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(parentWorkflowProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(subworkflowProject);

			const subworkflowProjectOwner = Object.assign(new Person(), {
				id: uuid(),
				firstName: 'John',
				lastName: 'Doe',
			});
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(subworkflowProjectOwner);
			accessService.hasReadAccess.mockResolvedValueOnce(false);

			const node = mock<INode>();

			const check = checker.check(subworkflow, parentWorkflow.id, node, subworkflowProjectOwner.id);

			await expect(check).rejects.toMatchObject({
				message: `The sub-workflow (${subworkflowId}) cannot be called by this workflow`,
				description: `${SUBWORKFLOW_DENIAL_BASE_DESCRIPTION} You will need John Doe to update the sub-workflow (${subworkflowId}) settings to allow this workflow to call it.`,
			});
		});

		it('should name a service account that owns the inaccessible personal project', async () => {
			const parentWorkflow = mock<WorkflowEntity>({ id: uuid() });
			const subworkflowId = 'subworkflow-id';
			const subworkflow = mock<Workflow>({ id: subworkflowId, settings: { callerPolicy: 'none' } });

			const parentWorkflowProject = mock<Project>({ id: uuid() });
			const subworkflowProject = mock<Project>({ id: uuid(), type: 'personal' });
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(parentWorkflowProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(subworkflowProject);
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(mockServiceAccount());
			accessService.hasReadAccess.mockResolvedValueOnce(false);

			const check = checker.check(subworkflow, parentWorkflow.id, mock<INode>(), 'caller-id');

			await expect(check).rejects.toMatchObject({
				description: `${SUBWORKFLOW_DENIAL_BASE_DESCRIPTION} You will need Deploy bot to update the sub-workflow (${subworkflowId}) settings to allow this workflow to call it.`,
			});
		});

		it('should contain description for inaccessible team project case', async () => {
			const parentWorkflow = mock<WorkflowEntity>({ id: uuid() });
			const subworkflowId = 'subworkflow-id';
			const subworkflow = mock<Workflow>({ id: subworkflowId, settings: { callerPolicy: 'none' } });

			const parentWorkflowProject = mock<Project>({ id: uuid() });
			const subworkflowProject = mock<Project>({ id: uuid(), type: 'team' });
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(parentWorkflowProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(subworkflowProject);

			const subworkflowProjectOwner = Object.assign(new Person(), {
				id: uuid(),
				firstName: 'John',
				lastName: 'Doe',
			});
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(subworkflowProjectOwner);
			accessService.hasReadAccess.mockResolvedValueOnce(false);

			const check = checker.check(
				subworkflow,
				parentWorkflow.id,
				mock<INode>(),
				subworkflowProjectOwner.id,
			);

			await expect(check).rejects.toMatchObject({
				message: `The sub-workflow (${subworkflowId}) cannot be called by this workflow`,
				description: `${SUBWORKFLOW_DENIAL_BASE_DESCRIPTION} You will need an admin from the ${subworkflowProject.name} project to update the sub-workflow (${subworkflowId}) settings to allow this workflow to call it.`,
			});
		});

		it('should contain description for default (e.g. error workflow) case', async () => {
			const parentWorkflow = mock<WorkflowEntity>({ id: uuid() });
			const subworkflowId = 'subworkflow-id';
			const subworkflow = mock<Workflow>({ id: subworkflowId, settings: { callerPolicy: 'none' } });

			const parentWorkflowProject = mock<Project>({ id: uuid() });
			const subworkflowProject = mock<Project>({ id: uuid() });
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(parentWorkflowProject);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(subworkflowProject);

			const subworkflowProjectOwner = Object.assign(new Person(), { id: uuid() });
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(subworkflowProjectOwner);
			accessService.hasReadAccess.mockResolvedValueOnce(true);

			const check = checker.check(subworkflow, parentWorkflow.id, mock<INode>());

			await expect(check).rejects.toMatchObject({
				message: `The sub-workflow (${subworkflowId}) cannot be called by this workflow`,
				description: SUBWORKFLOW_DENIAL_BASE_DESCRIPTION,
			});
		});
	});

	describe('isCallAllowed', () => {
		it('should allow a subworkflow without an ID, such as one loaded from a file', async () => {
			const subworkflow = mock<Workflow>({ id: '', settings: { callerPolicy: 'none' } });

			await expect(checker.isCallAllowed(subworkflow, uuid())).resolves.toBe(true);
		});

		it('should return false on denial, without throwing or logging', async () => {
			const subworkflow = mock<Workflow>({ id: uuid(), settings: { callerPolicy: 'none' } });
			ownershipService.getWorkflowProjectCached.mockResolvedValue(mock<Project>({ id: uuid() }));
			const logDenial = vi.spyOn(checker as never, 'logDenial');

			await expect(checker.isCallAllowed(subworkflow, uuid())).resolves.toBe(false);
			expect(logDenial).not.toHaveBeenCalled();
		});

		it('should return true when the policy allows the parent', async () => {
			const parentWorkflowId = uuid();
			const subworkflow = mock<Workflow>({
				id: uuid(),
				settings: { callerPolicy: 'workflowsFromAList', callerIds: parentWorkflowId },
			});

			await expect(checker.isCallAllowed(subworkflow, parentWorkflowId)).resolves.toBe(true);
		});
	});

	describe('isCallableByProject', () => {
		it('should allow a workflow owned by the caller project', async () => {
			const projectId = uuid();
			const subworkflow = mock<Workflow>({
				id: 'subworkflow-id',
				settings: { callerPolicy: 'workflowsFromSameOwner' },
			});
			ownershipService.getWorkflowProjectCached.mockResolvedValue(mock<Project>({ id: projectId }));

			await expect(checker.isCallableByProject(subworkflow, projectId)).resolves.toBe(true);
		});

		it.each(['none', 'workflowsFromAList', 'workflowsFromSameOwner'] as const)(
			'should return false for the `%s` caller policy of another project, without throwing or logging',
			async (callerPolicy) => {
				const subworkflow = mock<Workflow>({ id: 'subworkflow-id', settings: { callerPolicy } });
				ownershipService.getWorkflowProjectCached.mockResolvedValue(
					mock<Project>({ id: uuid(), type: 'team' }),
				);
				const logDenial = vi.spyOn(checker as never, 'logDenial');

				await expect(checker.isCallableByProject(subworkflow, uuid())).resolves.toBe(false);
				expect(logDenial).not.toHaveBeenCalled();
				expect(accessService.hasReadAccess).not.toHaveBeenCalled();
			},
		);
	});
});

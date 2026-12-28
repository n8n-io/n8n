import { LicenseState } from '@n8n/backend-common';
import type { RedactableExecution } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	shareWorkflowWithUsers,
	testDb,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import {
	CredentialsRepository,
	DeletedCredentialAccessRepository,
	ProjectRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';
import type { IRunData } from 'n8n-workflow';
import { createRunExecutionData } from 'n8n-workflow';

import { CredentialsService } from '@/credentials/credentials.service';
import { OwnershipTransferService } from '@/services/ownership-transfer/ownership-transfer.service';
import { ProjectService } from '@/services/project.service.ee';
import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import {
	createCredentials,
	shareCredentialWithProjects,
	shareCredentialWithUsers,
} from '@test-integration/db/credentials';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createMember, createOwner, createUser } from '@test-integration/db/users';

import { ExecutionRedactionService } from '../execution-redaction.service';

/**
 * When n8n deletes a credential, it records who could use it. A user who could
 * use the credential keeps seeing its executions. For a credential deleted
 * before n8n recorded this, n8n does not know who could use it. Its executions
 * stay redacted. A user with the global `credential:share` scope can reveal
 * them, and sees them directly when no redaction policy applies. The owner of
 * the personal project that holds the workflow saw the data before, so it stays
 * visible to them.
 */
describe('ExecutionRedactionService with deleted credentials (integration)', () => {
	mockInstance(InstanceRedactionEnforcementService);
	// Without the data-redaction license no redaction policy applies, so only the
	// credential check can redact.
	mockInstance(LicenseState).isDataRedactionLicensed.mockReturnValue(false);

	const OUTPUT = { email: 'alice@example.com' };

	let redaction: ExecutionRedactionService;
	let owner: User;
	let editor: User;

	const runData = (usedCredentialIds?: string[]): IRunData => ({
		Action: [
			{
				startTime: 1,
				executionTime: 1,
				executionIndex: 0,
				source: [],
				data: { main: [[{ json: OUTPUT }]] },
				...(usedCredentialIds && { usedCredentialIds }),
			},
		],
	});

	const executionUsing = (workflowId: string, credentialId: string): RedactableExecution => ({
		id: 'execution-1',
		mode: 'manual',
		workflowId,
		data: createRunExecutionData({ resultData: { runData: runData() } }),
		workflowData: {
			settings: {},
			nodes: [
				{
					id: 'action',
					name: 'Action',
					type: 'n8n-nodes-base.actionNetwork',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
					credentials: { actionNetworkApi: { id: credentialId, name: 'Credential' } },
				},
			],
		},
	});

	/** A parent execution: its own nodes use no credential, a sub-workflow reported one. */
	const parentExecutionReporting = (
		workflowId: string,
		credentialId: string,
	): RedactableExecution => ({
		id: 'execution-2',
		mode: 'manual',
		workflowId,
		data: createRunExecutionData({ resultData: { runData: runData([credentialId]) } }),
		workflowData: { settings: {}, nodes: [] },
	});

	const createDeletedCredential = async (home?: User) => {
		const credential = await createCredentials(
			{ name: 'Deleted Action Network', type: 'actionNetworkApi', data: '' },
			home
				? await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(home.id)
				: await createTeamProject('Credential home', owner),
		);
		await Container.get(CredentialsRepository).delete({ id: credential.id });
		return credential.id;
	};

	/** A team workflow that `editor` can open as a project editor. */
	const createTeamWorkflow = async () => {
		const project = await createTeamProject('Workflow home', owner);
		await linkUserToProject(editor, project, 'project:editor');
		return await createWorkflow({}, project);
	};

	const outputOf = (execution: RedactableExecution) =>
		execution.data.resultData.runData.Action[0].data?.main[0]?.[0].json;

	beforeAll(async () => {
		await testDb.init();
		redaction = Container.get(ExecutionRedactionService);
		owner = await createOwner();
		editor = await createMember();
	});

	afterEach(async () => {
		await testDb.truncate([
			'SharedWorkflow',
			'WorkflowEntity',
			'SharedCredentials',
			'CredentialsEntity',
			'DeletedCredentialSharing',
			'DeletedCredential',
		]);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('shows the execution to the owner when no redaction policy applies', async () => {
		const deletedId = await createDeletedCredential();
		const workflow = await createTeamWorkflow();

		const execution = await redaction.processExecution(executionUsing(workflow.id, deletedId), {
			user: owner,
		});

		expect(execution.data.redactionInfo).toBeUndefined();
		expect(outputOf(execution)).toEqual(OUTPUT);
	});

	it('shows the owner a parent execution whose sub-workflow used a deleted credential', async () => {
		const deletedId = await createDeletedCredential();
		const workflow = await createTeamWorkflow();

		const execution = await redaction.processExecution(
			parentExecutionReporting(workflow.id, deletedId),
			{ user: owner },
		);

		expect(execution.data.redactionInfo).toBeUndefined();
	});

	it('does not let a project editor reveal it', async () => {
		const deletedId = await createDeletedCredential();
		const workflow = await createTeamWorkflow();

		const execution = await redaction.processExecution(executionUsing(workflow.id, deletedId), {
			user: editor,
		});
		expect(execution.data.redactionInfo).toMatchObject({
			reason: 'credential_deleted',
			canReveal: false,
		});

		await expect(
			redaction.processExecution(executionUsing(workflow.id, deletedId), {
				user: editor,
				redactExecutionData: false,
			}),
		).rejects.toThrow(ForbiddenError);
	});

	describe('in a workflow of a personal project', () => {
		it('keeps showing a member their own execution after they delete their credential', async () => {
			const member = await createMember();
			const deletedId = await createDeletedCredential(member);
			const workflow = await createWorkflow({}, member);

			const execution = await redaction.processExecution(executionUsing(workflow.id, deletedId), {
				user: member,
			});

			expect(execution.data.redactionInfo).toBeUndefined();
			expect(outputOf(execution)).toEqual(OUTPUT);
		});

		it('does not let a member the workflow is shared with reveal it', async () => {
			const member = await createMember();
			const deletedId = await createDeletedCredential(member);
			const workflow = await createWorkflow({}, member);
			await shareWorkflowWithUsers(workflow, [editor]);

			const execution = await redaction.processExecution(executionUsing(workflow.id, deletedId), {
				user: editor,
			});
			expect(execution.data.redactionInfo).toMatchObject({
				reason: 'credential_deleted',
				canReveal: false,
			});

			await expect(
				redaction.processExecution(executionUsing(workflow.id, deletedId), {
					user: editor,
					redactExecutionData: false,
				}),
			).rejects.toThrow(ForbiddenError);
		});
	});

	it('lets a user with a custom role that has the credential:share scope reveal it', async () => {
		const deletedId = await createDeletedCredential();
		const role = await createCustomRoleWithScopeSlugs(['credential:share'], {
			roleType: 'global',
		});
		const credentialManager = await createUser({ role });
		const project = await createTeamProject('Workflow home', owner);
		await linkUserToProject(credentialManager, project, 'project:viewer');
		const workflow = await createWorkflow({}, project);

		const execution = await redaction.processExecution(executionUsing(workflow.id, deletedId), {
			user: credentialManager,
			redactExecutionData: false,
		});

		expect(outputOf(execution)).toEqual(OUTPUT);
	});

	describe('with the access recorded at deletion', () => {
		/** Deletes the credential the way a user does, which records its access. */
		const deleteCredential = async (credentialId: string) => {
			expect(await Container.get(CredentialsService).delete(owner, credentialId)).toBe(true);
		};

		const createCredentialIn = async (project: Project) =>
			await createCredentials(
				{ name: 'Action Network', type: 'actionNetworkApi', data: '' },
				project,
			);

		const expectVisible = async (user: User, workflowId: string, credentialId: string) => {
			const execution = await redaction.processExecution(executionUsing(workflowId, credentialId), {
				user,
			});
			expect(execution.data.redactionInfo).toBeUndefined();
			expect(outputOf(execution)).toEqual(OUTPUT);
		};

		const expectRedacted = async (
			user: User,
			workflowId: string,
			credentialId: string,
			canReveal: boolean,
		) => {
			const execution = await redaction.processExecution(executionUsing(workflowId, credentialId), {
				user,
			});
			expect(execution.data.redactionInfo).toEqual({
				isRedacted: true,
				reason: 'credential_deleted',
				canReveal,
			});
			expect(outputOf(execution)).toEqual({});
		};

		it('keeps showing the execution to the members who could use the credential', async () => {
			const project = await createTeamProject('Team', owner);
			await linkUserToProject(editor, project, 'project:editor');
			const credential = await createCredentialIn(project);
			const workflow = await createWorkflow({}, project);

			await deleteCredential(credential.id);

			await expectVisible(editor, workflow.id, credential.id);
			await expectVisible(owner, workflow.id, credential.id);
		});

		it('keeps showing the execution to a project viewer when a team project owned the credential', async () => {
			const project = await createTeamProject('Team', owner);
			const viewer = await createMember();
			await linkUserToProject(viewer, project, 'project:viewer');
			const credential = await createCredentialIn(project);
			const workflow = await createWorkflow({}, project);

			await deleteCredential(credential.id);

			await expectVisible(viewer, workflow.id, credential.id);
		});

		it('keeps showing the execution to a viewer of a project the personal credential was shared with', async () => {
			const credentialOwner = await createMember();
			const project = await createTeamProject('Team', owner);
			const viewer = await createMember();
			await linkUserToProject(viewer, project, 'project:viewer');
			const credential = await createCredentialIn(
				await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(credentialOwner.id),
			);
			await shareCredentialWithProjects(credential, [project]);
			const workflow = await createWorkflow({}, project);

			await deleteCredential(credential.id);

			await expectVisible(viewer, workflow.id, credential.id);
		});

		it('keeps showing the execution to a user the personal credential was shared with', async () => {
			const credentialOwner = await createMember();
			const credential = await createCredentialIn(
				await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(credentialOwner.id),
			);
			await shareCredentialWithUsers(credential, [editor]);
			const workflow = await createTeamWorkflow();

			await deleteCredential(credential.id);

			await expectVisible(editor, workflow.id, credential.id);
			await expectVisible(credentialOwner, workflow.id, credential.id);
		});

		it('redacts it for a member of a project the team credential was not shared with', async () => {
			const project = await createTeamProject('Team', owner);
			const credential = await createCredentialIn(project);
			const workflow = await createTeamWorkflow();

			await deleteCredential(credential.id);

			await expectRedacted(editor, workflow.id, credential.id, false);
			await expect(
				redaction.processExecution(executionUsing(workflow.id, credential.id), {
					user: editor,
					redactExecutionData: false,
				}),
			).rejects.toThrow(ForbiddenError);
			// The owner is an implicit member of every team project, so they could use it.
			await expectVisible(owner, workflow.id, credential.id);
		});

		it('redacts it for a user the personal credential was not shared with, who cannot reveal it', async () => {
			const credentialOwner = await createMember();
			const credential = await createCredentialIn(
				await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(credentialOwner.id),
			);
			const workflow = await createTeamWorkflow();

			await deleteCredential(credential.id);

			await expectRedacted(editor, workflow.id, credential.id, false);
			await expectVisible(credentialOwner, workflow.id, credential.id);
		});

		it('keeps showing the execution to all users when the credential was global', async () => {
			const credential = await createCredentialIn(await createTeamProject('Team', owner));
			await Container.get(CredentialsRepository).update(credential.id, { isGlobal: true });
			const workflow = await createTeamWorkflow();

			await deleteCredential(credential.id);

			await expectVisible(editor, workflow.id, credential.id);
		});

		it('moves the access with the resources of a project to another project', async () => {
			const projects = Container.get(ProjectRepository);
			const formerMember = await createMember();
			const successor = await createMember();
			const formerProject = await projects.getPersonalProjectForUserOrFail(formerMember.id);
			const successorProject = await projects.getPersonalProjectForUserOrFail(successor.id);
			const credential = await createCredentialIn(formerProject);
			const workflow = await createWorkflow({}, formerMember);
			await deleteCredential(credential.id);
			await expectRedacted(successor, workflow.id, credential.id, false);

			await Container.get(OwnershipTransferService).transferAllResources(
				[formerProject.id],
				successorProject.id,
			);

			await expectVisible(successor, workflow.id, credential.id);
			await expectRedacted(formerMember, workflow.id, credential.id, false);
		});

		it('moves the access to the target project when a project is deleted with a transfer', async () => {
			const formerProject = await createTeamProject('Former home', owner);
			const targetProject = await createTeamProject('New home', owner);
			const successor = await createMember();
			await linkUserToProject(successor, targetProject, 'project:viewer');
			const credential = await createCredentialIn(formerProject);
			const workflow = await createWorkflow({}, formerProject);
			await deleteCredential(credential.id);

			await Container.get(ProjectService).deleteProject(owner, formerProject.id, {
				migrateToProject: targetProject.id,
			});

			await expectVisible(successor, workflow.id, credential.id);
		});

		it('removes the access of a project when n8n deletes the project', async () => {
			const credentialProject = await createTeamProject('Credential home', owner);
			await linkUserToProject(editor, credentialProject, 'project:editor');
			const credential = await createCredentialIn(credentialProject);
			const workflow = await createTeamWorkflow();
			await deleteCredential(credential.id);
			await expectVisible(editor, workflow.id, credential.id);

			await Container.get(ProjectRepository).delete({ id: credentialProject.id });

			await expectRedacted(editor, workflow.id, credential.id, false);
			expect(
				await Container.get(DeletedCredentialAccessRepository).findRecordedIds([credential.id]),
			).toEqual(new Set([credential.id]));
		});
	});

	it('keeps an existing credential the viewer cannot use as the reason', async () => {
		const deletedId = await createDeletedCredential();
		const inaccessible = await createCredentials(
			{ name: 'Team Action Network', type: 'actionNetworkApi', data: '' },
			await createTeamProject('Other credential home'),
		);
		const workflow = await createTeamWorkflow();
		const execution = executionUsing(workflow.id, deletedId);
		execution.workflowData.nodes.push({
			...execution.workflowData.nodes[0],
			id: 'action-2',
			name: 'Action 2',
			credentials: { actionNetworkApi: { id: inaccessible.id, name: 'Credential' } },
		});

		const redacted = await redaction.processExecution(execution, { user: editor });

		expect(redacted.data.redactionInfo).toMatchObject({
			reason: 'credential_inaccessible',
			canReveal: false,
			credentialIds: [inaccessible.id],
		});
	});
});

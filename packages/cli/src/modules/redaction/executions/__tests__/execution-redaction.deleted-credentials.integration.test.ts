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
import type { User } from '@n8n/db';
import { CredentialsRepository, ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';
import type { IRunData } from 'n8n-workflow';
import { createRunExecutionData } from 'n8n-workflow';

import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import { createCredentials } from '@test-integration/db/credentials';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createMember, createOwner, createUser } from '@test-integration/db/users';

import { ExecutionRedactionService } from '../execution-redaction.service';

/**
 * Nobody can use a deleted credential, and n8n does not know who could use it
 * before. Its executions stay redacted. A user with the global
 * `credential:share` scope can reveal them, and so can the owner of the
 * personal project that holds the workflow.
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
		]);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('redacts the execution for the owner, who can reveal it', async () => {
		const deletedId = await createDeletedCredential();
		const workflow = await createTeamWorkflow();

		const redacted = await redaction.processExecution(executionUsing(workflow.id, deletedId), {
			user: owner,
		});
		expect(redacted.data.redactionInfo).toEqual({
			isRedacted: true,
			reason: 'credential_deleted',
			canReveal: true,
		});
		expect(outputOf(redacted)).toEqual({});

		const revealed = await redaction.processExecution(executionUsing(workflow.id, deletedId), {
			user: owner,
			redactExecutionData: false,
		});
		expect(revealed.data.redactionInfo).toBeUndefined();
		expect(outputOf(revealed)).toEqual(OUTPUT);
	});

	it('lets the owner reveal a parent execution whose sub-workflow used a deleted credential', async () => {
		const deletedId = await createDeletedCredential();
		const workflow = await createTeamWorkflow();

		const execution = await redaction.processExecution(
			parentExecutionReporting(workflow.id, deletedId),
			{ user: owner },
		);

		expect(execution.data.redactionInfo).toMatchObject({
			reason: 'credential_deleted',
			canReveal: true,
		});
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
		it('lets a member reveal their own execution after they delete their credential', async () => {
			const member = await createMember();
			const deletedId = await createDeletedCredential(member);
			const workflow = await createWorkflow({}, member);

			const redacted = await redaction.processExecution(executionUsing(workflow.id, deletedId), {
				user: member,
			});
			expect(redacted.data.redactionInfo).toMatchObject({
				reason: 'credential_deleted',
				canReveal: true,
			});

			const revealed = await redaction.processExecution(executionUsing(workflow.id, deletedId), {
				user: member,
				redactExecutionData: false,
			});
			expect(outputOf(revealed)).toEqual(OUTPUT);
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

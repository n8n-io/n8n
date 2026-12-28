import { LicenseState } from '@n8n/backend-common';
import type { RedactableExecution } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import type { CredentialsEntity, Project, User } from '@n8n/db';
import { CredentialsRepository, ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { createRunExecutionData } from 'n8n-workflow';

import { CredentialsService } from '@/credentials/credentials.service';
import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import {
	createCredentials,
	shareCredentialWithProjects,
	shareCredentialWithUsers,
} from '@test-integration/db/credentials';
import { createMember, createOwner } from '@test-integration/db/users';

import { ExecutionRedactionService } from '../execution-redaction.service';

/**
 * A deleted credential gives the same result as the live credential gave before the
 * deletion. Each scenario checks the execution with the live credential, deletes the
 * credential, and checks the execution again.
 */
describe('ExecutionRedactionService with live and deleted credentials (integration)', () => {
	mockInstance(InstanceRedactionEnforcementService);
	// Without the data-redaction license no redaction policy applies, so only the
	// credential check can redact.
	mockInstance(LicenseState).isDataRedactionLicensed.mockReturnValue(false);

	let redaction: ExecutionRedactionService;
	let owner: User;

	const executionUsing = (workflowId: string, credentialId: string): RedactableExecution => ({
		id: 'execution-1',
		mode: 'manual',
		workflowId,
		data: createRunExecutionData({
			resultData: {
				runData: {
					Action: [
						{
							startTime: 1,
							executionTime: 1,
							executionIndex: 0,
							source: [],
							data: { main: [[{ json: { email: 'alice@example.com' } }]] },
						},
					],
				},
			},
		}),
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

	/**
	 * A parent execution: a call of a stored sub-workflow, whose task carries the
	 * credential that the sub-workflow reported.
	 */
	const parentExecutionReporting = (
		workflowId: string,
		credentialId: string,
	): RedactableExecution => ({
		id: 'execution-2',
		mode: 'manual',
		workflowId,
		data: createRunExecutionData({
			resultData: {
				runData: {
					'Call sub-workflow': [
						{
							startTime: 1,
							executionTime: 1,
							executionIndex: 0,
							source: [],
							data: { main: [[{ json: { email: 'alice@example.com' } }]] },
							usedCredentialIds: [credentialId],
						},
					],
				},
			},
		}),
		workflowData: {
			settings: {},
			nodes: [
				{
					id: 'call',
					name: 'Call sub-workflow',
					type: 'n8n-nodes-base.executeWorkflow',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
		},
	});

	const createCredentialIn = async (project: Project) =>
		await createCredentials(
			{ name: 'Action Network', type: 'actionNetworkApi', data: '' },
			project,
		);

	const personalProjectOf = async (user: User) =>
		await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(user.id);

	type SetUp = {
		credential: CredentialsEntity;
		workflowId: string;
		viewer: User;
		/** True when a sub-workflow reported the credential to the execution. */
		reportedBySubWorkflow?: boolean;
	};

	const isRedacted = async ({ credential, workflowId, viewer, reportedBySubWorkflow }: SetUp) => {
		const execution = await redaction.processExecution(
			reportedBySubWorkflow
				? parentExecutionReporting(workflowId, credential.id)
				: executionUsing(workflowId, credential.id),
			{ user: viewer },
		);
		return execution.data.redactionInfo?.isRedacted === true;
	};

	type Scenario = {
		name: string;
		redacted: boolean;
		/** Creates the credential, the workflow, and the user who looks at the execution. */
		setUp: () => Promise<SetUp>;
	};

	/** A team project with a workflow, and a member with `role` in it. */
	const workflowProjectWith = async (role: 'project:editor' | 'project:viewer') => {
		const project = await createTeamProject('Workflow home', owner);
		const viewer = await createMember();
		await linkUserToProject(viewer, project, role);
		const workflow = await createWorkflow({}, project);
		return { project, viewer, workflowId: workflow.id };
	};

	const scenarios: Scenario[] = [
		{
			name: 'team credential of the workflow project, project editor',
			redacted: false,
			setUp: async () => {
				const { project, viewer, workflowId } = await workflowProjectWith('project:editor');
				return { credential: await createCredentialIn(project), workflowId, viewer };
			},
		},
		{
			name: 'team credential of the workflow project, project viewer',
			redacted: false,
			setUp: async () => {
				const { project, viewer, workflowId } = await workflowProjectWith('project:viewer');
				return { credential: await createCredentialIn(project), workflowId, viewer };
			},
		},
		{
			name: 'team credential of another project, shared with the workflow project, project viewer',
			redacted: false,
			setUp: async () => {
				const { project, viewer, workflowId } = await workflowProjectWith('project:viewer');
				const credential = await createCredentialIn(await createTeamProject('Other', owner));
				await shareCredentialWithProjects(credential, [project]);
				return { credential, workflowId, viewer };
			},
		},
		{
			name: 'team credential of another project, not shared, project editor',
			redacted: true,
			setUp: async () => {
				const { viewer, workflowId } = await workflowProjectWith('project:editor');
				const credential = await createCredentialIn(await createTeamProject('Other', owner));
				return { credential, workflowId, viewer };
			},
		},
		{
			name: 'personal credential shared with the user, project editor',
			redacted: false,
			setUp: async () => {
				const { viewer, workflowId } = await workflowProjectWith('project:editor');
				const credential = await createCredentialIn(await personalProjectOf(await createMember()));
				await shareCredentialWithUsers(credential, [viewer]);
				return { credential, workflowId, viewer };
			},
		},
		{
			name: 'personal credential shared with the workflow project, project viewer',
			redacted: false,
			setUp: async () => {
				const { project, viewer, workflowId } = await workflowProjectWith('project:viewer');
				const credential = await createCredentialIn(await personalProjectOf(await createMember()));
				await shareCredentialWithProjects(credential, [project]);
				return { credential, workflowId, viewer };
			},
		},
		{
			name: 'personal credential not shared, project editor',
			redacted: true,
			setUp: async () => {
				const { viewer, workflowId } = await workflowProjectWith('project:editor');
				const credential = await createCredentialIn(await personalProjectOf(await createMember()));
				return { credential, workflowId, viewer };
			},
		},
		{
			name: 'global credential of another project, project viewer',
			redacted: false,
			setUp: async () => {
				const { viewer, workflowId } = await workflowProjectWith('project:viewer');
				const credential = await createCredentialIn(await createTeamProject('Other', owner));
				await Container.get(CredentialsRepository).update(credential.id, { isGlobal: true });
				return { credential, workflowId, viewer };
			},
		},
		{
			name: 'team credential of another project, reported by a stored sub-workflow, project editor',
			redacted: false,
			setUp: async () => {
				const { viewer, workflowId } = await workflowProjectWith('project:editor');
				const credential = await createCredentialIn(await createTeamProject('Other', owner));
				return { credential, workflowId, viewer, reportedBySubWorkflow: true };
			},
		},
		{
			name: 'personal credential, reported by a stored sub-workflow, project editor',
			redacted: true,
			setUp: async () => {
				const { viewer, workflowId } = await workflowProjectWith('project:editor');
				const credential = await createCredentialIn(await personalProjectOf(await createMember()));
				return { credential, workflowId, viewer, reportedBySubWorkflow: true };
			},
		},
		{
			name: 'team credential of another project, instance owner',
			redacted: false,
			setUp: async () => {
				const { workflowId } = await workflowProjectWith('project:editor');
				const credential = await createCredentialIn(await createTeamProject('Other', owner));
				return { credential, workflowId, viewer: owner };
			},
		},
	];

	beforeAll(async () => {
		await testDb.init();
		redaction = Container.get(ExecutionRedactionService);
		owner = await createOwner();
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

	it.each(scenarios)(
		'gives the same result before and after the deletion: $name',
		async ({ redacted, setUp }) => {
			const scenario = await setUp();

			expect(await isRedacted(scenario)).toBe(redacted);

			expect(await Container.get(CredentialsService).delete(owner, scenario.credential.id)).toBe(
				true,
			);

			expect(await isRedacted(scenario)).toBe(redacted);
		},
	);

	it('uses the current owner of a credential that exists again after a deletion', async () => {
		const { viewer, workflowId } = await workflowProjectWith('project:editor');
		const teamCredential = await createCredentialIn(await createTeamProject('Other', owner));
		const { id } = teamCredential;
		await Container.get(CredentialsService).delete(owner, id);

		const credential = await createCredentials(
			{ id, name: 'Action Network', type: 'actionNetworkApi', data: '' },
			await personalProjectOf(await createMember()),
		);

		expect(await isRedacted({ credential, workflowId, viewer, reportedBySubWorkflow: true })).toBe(
			true,
		);
	});
});

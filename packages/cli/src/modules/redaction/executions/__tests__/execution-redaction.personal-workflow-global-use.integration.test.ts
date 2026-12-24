import { LicenseState } from '@n8n/backend-common';
import type { RedactableExecution } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { INode } from 'n8n-workflow';
import { createRunExecutionData } from 'n8n-workflow';

import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import { createCredentials } from '@test-integration/db/credentials';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createAdmin, createMember, createOwner, createUser } from '@test-integration/db/users';

import { ExecutionRedactionService } from '../execution-redaction.service';

/**
 * A user with an instance-wide `credential:use` can run any credential in a
 * workflow of their own personal project. The same user can see the data of
 * that run. Team projects keep the rule that the project must have the credential.
 */
describe('ExecutionRedactionService for a personal workflow of a user who may use any credential (integration)', () => {
	mockInstance(InstanceRedactionEnforcementService);
	// Without the data-redaction license no redaction policy applies, so only the
	// credential check can redact.
	mockInstance(LicenseState).isDataRedactionLicensed.mockReturnValue(false);

	const OUTPUT = { email: 'alice@example.com' };

	let redaction: ExecutionRedactionService;
	let owner: User;
	let admin: User;
	let member: User;

	const nodeUsing = (credentialId: string): INode => ({
		id: 'Action',
		name: 'Action',
		type: 'n8n-nodes-base.actionNetwork',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: { actionNetworkApi: { id: credentialId, name: 'Credential' } },
	});

	const executionOf = (
		workflowId: string,
		credentialId: string,
		{ reportedCredentialIds }: { reportedCredentialIds?: string[] } = {},
	): RedactableExecution => ({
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
							data: { main: [[{ json: OUTPUT }]] },
							...(reportedCredentialIds && { usedCredentialIds: reportedCredentialIds }),
						},
					],
				},
			},
		}),
		workflowData: { settings: {}, nodes: [nodeUsing(credentialId)] },
	});

	const createWorkflowIn = async (userOrProject: User | Project) =>
		await createWorkflow({ name: 'Workflow' }, userOrProject);

	const createPersonalCredential = async (user: User) =>
		await createCredentials(
			{ name: 'Personal Action Network', type: 'actionNetworkApi', data: '' },
			await getPersonalProject(user),
		);

	const expectVisible = (execution: RedactableExecution) => {
		expect(execution.data.redactionInfo).toBeUndefined();
		expect(execution.data.resultData.runData.Action[0].data?.main[0]?.[0].json).toEqual(OUTPUT);
	};

	const expectRedacted = (execution: RedactableExecution) => {
		expect(execution.data.redactionInfo).toMatchObject({
			reason: 'credential_inaccessible',
			canReveal: false,
		});
	};

	beforeAll(async () => {
		await testDb.init();
		redaction = Container.get(ExecutionRedactionService);
		owner = await createOwner();
		admin = await createAdmin();
		member = await createMember();
	});

	afterEach(async () => {
		await testDb.truncate([
			'SharedCredentials',
			'CredentialsEntity',
			'SharedWorkflow',
			'WorkflowEntity',
		]);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it.each([
		['owner', () => owner],
		['admin', () => admin],
	])(
		'shows the %s the data of their personal workflow that uses a personal credential of another user',
		async (_, getUser) => {
			const user = getUser();
			const workflow = await createWorkflowIn(user);
			const credential = await createPersonalCredential(member);

			const execution = await redaction.processExecution(executionOf(workflow.id, credential.id), {
				user,
			});

			expectVisible(execution);
		},
	);

	it('shows the data to a user with a custom role that may use any credential', async () => {
		const role = await createCustomRoleWithScopeSlugs(['credential:use'], {
			roleType: 'global',
		});
		const user = await createUser({ role });
		const workflow = await createWorkflowIn(user);
		const credential = await createPersonalCredential(member);

		const execution = await redaction.processExecution(executionOf(workflow.id, credential.id), {
			user,
		});

		expectVisible(execution);
	});

	it('redacts for a member who uses a personal credential of another user', async () => {
		const otherMember = await createMember();
		const workflow = await createWorkflowIn(member);
		const credential = await createPersonalCredential(otherMember);

		const execution = await redaction.processExecution(executionOf(workflow.id, credential.id), {
			user: member,
		});

		expectRedacted(execution);
	});

	it('redacts for the owner when the workflow is in a team project', async () => {
		const workflow = await createWorkflowIn(await createTeamProject('Project X'));
		const credential = await createPersonalCredential(member);

		const execution = await redaction.processExecution(executionOf(workflow.id, credential.id), {
			user: owner,
		});

		expectRedacted(execution);
	});

	it('redacts for the owner when the workflow is in the personal project of another user', async () => {
		const workflow = await createWorkflowIn(admin);
		const credential = await createPersonalCredential(member);

		const execution = await redaction.processExecution(executionOf(workflow.id, credential.id), {
			user: owner,
		});

		expectRedacted(execution);
	});

	it('redacts for the owner when a sub-workflow reported a credential they cannot use', async () => {
		const workflow = await createWorkflowIn(owner);
		const ownCredential = await createPersonalCredential(member);
		const subWorkflowCredential = await createPersonalCredential(admin);

		const execution = await redaction.processExecution(
			executionOf(workflow.id, ownCredential.id, {
				reportedCredentialIds: [subWorkflowCredential.id],
			}),
			{ user: owner },
		);

		expectRedacted(execution);
		expect(execution.data.redactionInfo?.credentialIds).toEqual([subWorkflowCredential.id]);
	});
});

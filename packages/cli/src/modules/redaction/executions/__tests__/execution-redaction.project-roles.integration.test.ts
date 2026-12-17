import { LicenseState } from '@n8n/backend-common';
import type { RedactableExecution } from '@n8n/backend-services';
import {
	createTeamProject,
	getPersonalProject,
	linkUserToProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { INode } from 'n8n-workflow';
import { createRunExecutionData } from 'n8n-workflow';

import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import { createCredentials, shareCredentialWithProjects } from '@test-integration/db/credentials';
import { createMember } from '@test-integration/db/users';

import { ExecutionRedactionService } from '../execution-redaction.service';

/** A project viewer sees the output of runs that use the project's credentials. */
describe('ExecutionRedactionService with project roles (integration)', () => {
	mockInstance(InstanceRedactionEnforcementService);
	// Without the data-redaction license no redaction policy applies, so only the
	// credential check can redact.
	const licenseState = mockInstance(LicenseState);
	licenseState.isDataRedactionLicensed.mockReturnValue(false);

	const OUTPUT = { email: 'alice@example.com' };

	let redaction: ExecutionRedactionService;
	let viewer: User;
	let editor: User;
	let credentialOwner: User;
	let project: Project;

	const nodeUsing = (credentialId: string): INode => ({
		id: 'Action',
		name: 'Action',
		type: 'n8n-nodes-base.actionNetwork',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: { actionNetworkApi: { id: credentialId, name: 'Credential' } },
	});

	type ExecutionOptions = {
		redactionPolicy?: 'all';
		usesDynamicCredentials?: boolean;
	};

	const executionUsing = (
		credentialId: string,
		{ redactionPolicy, usesDynamicCredentials }: ExecutionOptions = {},
	): RedactableExecution => ({
		id: 'execution-1',
		mode: 'manual',
		workflowId: 'workflow-1',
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
						},
					],
				},
			},
			...(usesDynamicCredentials && {
				executionData: {
					runtimeData: {
						version: 1,
						establishedAt: 1,
						source: 'manual',
						usesDynamicCredentials: true,
					},
				},
			}),
		}),
		workflowData: { settings: { redactionPolicy }, nodes: [nodeUsing(credentialId)] },
	});

	const processAs = async (user: User, credentialId: string, options?: ExecutionOptions) =>
		await redaction.processExecution(executionUsing(credentialId, options), { user });

	const createProjectCredential = async () =>
		await createCredentials(
			{ name: 'Team Action Network', type: 'actionNetworkApi', data: '' },
			project,
		);

	const createPersonalCredential = async () =>
		await createCredentials(
			{ name: 'Personal Action Network', type: 'actionNetworkApi', data: '' },
			await getPersonalProject(credentialOwner),
		);

	beforeAll(async () => {
		await testDb.init();
		redaction = Container.get(ExecutionRedactionService);
		viewer = await createMember();
		editor = await createMember();
		credentialOwner = await createMember();
		project = await createTeamProject('Project X');
		await linkUserToProject(viewer, project, 'project:viewer');
		await linkUserToProject(editor, project, 'project:editor');
	});

	afterEach(async () => {
		licenseState.isDataRedactionLicensed.mockReturnValue(false);
		await testDb.truncate(['SharedCredentials', 'CredentialsEntity']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it.each([
		['viewer', () => viewer],
		['editor', () => editor],
	])(
		'shows a project %s the data of an execution that uses a credential of the project',
		async (_, getUser) => {
			const credential = await createProjectCredential();

			const execution = await processAs(getUser(), credential.id);

			expect(execution.data.redactionInfo).toBeUndefined();
			expect(execution.data.resultData.runData.Action[0].data?.main[0]?.[0].json).toEqual(OUTPUT);
		},
	);

	it('shows a project viewer the data when a personal credential is shared with the project', async () => {
		const credential = await createPersonalCredential();
		await shareCredentialWithProjects(credential, [project]);

		const execution = await processAs(viewer, credential.id);

		expect(execution.data.redactionInfo).toBeUndefined();
	});

	it('redacts for a project viewer when the credential belongs to another user only', async () => {
		const credential = await createPersonalCredential();

		const execution = await processAs(viewer, credential.id);

		expect(execution.data.redactionInfo).toMatchObject({
			reason: 'credential_inaccessible',
			canReveal: false,
		});
	});

	it('redacts for a project viewer when the workflow redaction policy applies', async () => {
		licenseState.isDataRedactionLicensed.mockReturnValue(true);
		const credential = await createProjectCredential();

		const execution = await processAs(viewer, credential.id, { redactionPolicy: 'all' });

		expect(execution.data.redactionInfo).toMatchObject({
			reason: 'workflow_redaction_policy',
			canReveal: false,
		});
	});

	it('redacts for a project viewer when the run uses a dynamic credential', async () => {
		const credential = await createProjectCredential();

		const execution = await processAs(viewer, credential.id, { usesDynamicCredentials: true });

		expect(execution.data.redactionInfo).toMatchObject({
			reason: 'dynamic_credentials',
			canReveal: false,
		});
	});
});

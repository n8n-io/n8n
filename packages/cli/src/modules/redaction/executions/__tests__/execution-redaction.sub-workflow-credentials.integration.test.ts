import { LicenseState } from '@n8n/backend-common';
import type { RedactableExecution } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { ProjectRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';
import type { INode } from 'n8n-workflow';
import { createRunExecutionData } from 'n8n-workflow';

import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import { createCredentials, shareCredentialWithProjects } from '@test-integration/db/credentials';
import { createMember, createOwner } from '@test-integration/db/users';

import { ExecutionRedactionService } from '../execution-redaction.service';

/**
 * A workflow calls a sub-workflow in another project. Only a credential that a
 * team project owns does not redact the calling workflow's execution.
 */
describe('ExecutionRedactionService with credentials that a sub-workflow reported (integration)', () => {
	mockInstance(InstanceRedactionEnforcementService);
	// Without the data-redaction license no redaction policy applies, so only the
	// credential check can redact.
	mockInstance(LicenseState).isDataRedactionLicensed.mockReturnValue(false);

	const OUTPUT = { record: 'returned by the sub-workflow' };

	let redaction: ExecutionRedactionService;
	let owner: User;
	let author: User;
	let callerProject: Project;

	const createCredentialIn = async (project: Project) =>
		await createCredentials({ name: 'Shared tooling', type: 'httpHeaderAuth', data: '' }, project);

	const storedCall: INode = {
		id: 'call',
		name: 'Execute Workflow',
		type: 'n8n-nodes-base.executeWorkflow',
		typeVersion: 1.2,
		position: [0, 0],
		parameters: { source: 'database' },
	};

	const callerExecution = (
		workflowId: string,
		reportedCredentialId: string,
		nodes: INode[] = [storedCall],
	): RedactableExecution => ({
		id: 'execution-1',
		mode: 'webhook',
		workflowId,
		data: createRunExecutionData({
			resultData: {
				runData: {
					'Execute Workflow': [
						{
							startTime: 1,
							executionTime: 1,
							executionIndex: 0,
							source: [],
							data: { main: [[{ json: OUTPUT }]] },
							usedCredentialIds: [reportedCredentialId],
						},
					],
				},
			},
		}),
		workflowData: { settings: {}, nodes },
	});

	const outputOf = (execution: RedactableExecution) =>
		execution.data.resultData.runData['Execute Workflow'][0].data?.main[0]?.[0].json;

	beforeAll(async () => {
		await testDb.init();
		redaction = Container.get(ExecutionRedactionService);
		owner = await createOwner();
	});

	beforeEach(async () => {
		author = await createMember();
		callerProject = await createTeamProject('Caller', owner);
		await linkUserToProject(author, callerProject, 'project:editor');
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

	it("shows the data when the sub-workflow uses its own team project's credential", async () => {
		const credential = await createCredentialIn(await createTeamProject('Shared tooling', owner));
		const workflow = await createWorkflow({}, callerProject);

		const execution = await redaction.processExecution(
			callerExecution(workflow.id, credential.id),
			{ user: author },
		);

		expect(execution.data.redactionInfo).toBeUndefined();
		expect(outputOf(execution)).toEqual(OUTPUT);
	});

	it('redacts the data when the sub-workflow uses a personal credential shared with a team project', async () => {
		const colleague = await createMember();
		const credential = await createCredentialIn(
			await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(colleague.id),
		);
		await shareCredentialWithProjects(credential, [
			await createTeamProject('Shared tooling', owner),
		]);
		const workflow = await createWorkflow({}, callerProject);

		const execution = await redaction.processExecution(
			callerExecution(workflow.id, credential.id),
			{ user: author },
		);

		expect(execution.data.redactionInfo).toMatchObject({
			reason: 'credential_inaccessible',
			canReveal: false,
			credentialIds: [credential.id],
		});
		expect(outputOf(execution)).toEqual({});
	});

	it('redacts the data when the sub-workflow uses a personal credential of another user', async () => {
		const colleague = await createMember();
		const credential = await createCredentialIn(
			await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(colleague.id),
		);
		const workflow = await createWorkflow({}, callerProject);

		const execution = await redaction.processExecution(
			callerExecution(workflow.id, credential.id),
			{ user: author },
		);
		expect(execution.data.redactionInfo).toMatchObject({
			reason: 'credential_inaccessible',
			canReveal: false,
			credentialIds: [credential.id],
		});
		expect(outputOf(execution)).toEqual({});

		await expect(
			redaction.processExecution(callerExecution(workflow.id, credential.id), {
				user: author,
				redactExecutionData: false,
			}),
		).rejects.toThrow(ForbiddenError);
	});

	it("still redacts the data when the caller's own node uses another team project's credential", async () => {
		const credential = await createCredentialIn(await createTeamProject('Shared tooling', owner));
		const workflow = await createWorkflow({}, callerProject);
		const ownNode: INode = {
			id: 'action',
			name: 'Action',
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 4.2,
			position: [0, 0],
			parameters: {},
			credentials: { httpHeaderAuth: { id: credential.id, name: credential.name } },
		};

		const execution = await redaction.processExecution(
			callerExecution(workflow.id, credential.id, [storedCall, ownNode]),
			{ user: author },
		);

		expect(execution.data.redactionInfo).toMatchObject({
			reason: 'credential_inaccessible',
			canReveal: false,
		});
	});

	it("redacts the data when an inline sub-workflow uses another team project's credential", async () => {
		const credential = await createCredentialIn(await createTeamProject('Shared tooling', owner));
		const workflow = await createWorkflow({}, callerProject);
		const inlineCall: INode = {
			id: 'call',
			name: 'Execute Workflow',
			type: 'n8n-nodes-base.executeWorkflow',
			typeVersion: 1.2,
			position: [0, 0],
			parameters: { source: 'parameter', workflowJson: '{}' },
		};

		const execution = await redaction.processExecution(
			callerExecution(workflow.id, credential.id, [inlineCall]),
			{ user: author },
		);

		expect(execution.data.redactionInfo).toMatchObject({
			reason: 'credential_inaccessible',
			canReveal: false,
			credentialIds: [credential.id],
		});
	});
});

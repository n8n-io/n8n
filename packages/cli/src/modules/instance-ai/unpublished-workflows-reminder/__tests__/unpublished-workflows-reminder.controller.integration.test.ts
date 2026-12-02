// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import {
	createActiveWorkflow,
	createWorkflow,
	createWorkflowHistory,
	getPersonalProject,
	shareWorkflowWithUsers,
	testDb,
} from '@n8n/backend-test-utils';
import { UNPUBLISHED_WORKFLOWS_REMINDER_FLAG } from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import { InstanceAiConfig } from '@n8n/config';
import { type User, UserRepository, WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { stringify } from 'flatted';
import type { INode, IRunExecutionData, IWorkflowBase, WorkflowExecuteMode } from 'n8n-workflow';

import { createExecution } from '@test-integration/db/executions';
import { createMember, createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

// Only the instance-ai module loads here, so the agents tables the Assistant agent needs are missing.
Container.get(InstanceAiConfig).assistantAgentEnabled = false;

const testServer = setupTestServer({
	endpointGroups: ['instance-ai'],
	modules: ['instance-ai'],
});

let member: User;
let otherMember: User;
let instanceOwner: User;

const scheduleTrigger: INode = {
	id: 'trigger',
	name: 'Every day',
	type: 'n8n-nodes-base.scheduleTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const setNode: INode = {
	id: 'set',
	name: 'Set',
	type: 'n8n-nodes-base.set',
	typeVersion: 3,
	position: [200, 0],
	parameters: {},
};

const nodes = [scheduleTrigger, setNode];

const DAY_MS = 24 * 60 * 60 * 1000;

const stepRunData: Partial<IRunExecutionData> = {
	startData: { destinationNode: { nodeName: 'Every day', mode: 'inclusive' } },
};

/** A finished test run of the saved version of the workflow, unless the options say otherwise. */
async function addTestRun(
	workflow: IWorkflowBase,
	options: {
		mode?: WorkflowExecuteMode;
		status?: 'success' | 'error';
		data?: Partial<IRunExecutionData>;
		workflowVersionId?: string;
	} = {},
) {
	await createExecution(
		{
			mode: options.mode ?? 'manual',
			status: options.status ?? 'success',
			workflowVersionId: options.workflowVersionId ?? workflow.versionId,
			data: stringify({ startData: {}, resultData: { runData: {} }, ...options.data }),
		},
		workflow,
	);
}

async function fetchCandidates(user: User) {
	const project = await getPersonalProject(user);
	const response = await testServer
		.authAgentFor(user)
		.get(`/projects/${project.id}/unpublished-workflows-reminder/workflows`)
		.expect(200);
	return response.body.data.workflows;
}

beforeAll(async () => {
	member = await createMember();
	otherMember = await createMember();
	instanceOwner = await createOwner();
});

/** Sets the experiment variant that the server reads for every user. */
function mockVariant(variant: string | undefined) {
	vi.mocked(Container.get(PostHogClient).getFeatureFlags).mockResolvedValue(
		variant ? { [UNPUBLISHED_WORKFLOWS_REMINDER_FLAG]: variant } : {},
	);
}

beforeEach(() => mockVariant('control'));

afterEach(async () => {
	await Container.get(UserRepository).update(member.id, { settings: {} });
	await testDb.truncate(['ExecutionEntity', 'WorkflowEntity', 'SharedWorkflow']);
});

describe('GET /projects/:projectId/unpublished-workflows-reminder/workflows', () => {
	it('returns a tested, unpublished workflow of the own personal project as ready', async () => {
		const workflow = await createWorkflow({ name: 'Daily report', nodes }, member);
		await addTestRun(workflow);

		expect(await fetchCandidates(member)).toEqual([
			expect.objectContaining({ id: workflow.id, status: 'ready', testedAt: expect.any(String) }),
		]);
	});

	it('leaves out workflows that are published, archived, shared with the user, or never ran', async () => {
		const published = await createActiveWorkflow({ nodes }, member);
		await addTestRun(published);
		const archived = await createWorkflow({ nodes, isArchived: true }, member);
		await addTestRun(archived);
		const sharedWithMember = await createWorkflow({ nodes }, otherMember);
		await shareWorkflowWithUsers(sharedWithMember, [member]);
		await addTestRun(sharedWithMember);
		await createWorkflow({ nodes }, member);

		expect(await fetchCandidates(member)).toEqual([]);
	});

	it('needs a full test when only single steps ran or the workflow changed after its test', async () => {
		const stepsOnly = await createWorkflow({ name: 'Steps only', nodes }, member);
		await addTestRun(stepsOnly, { data: stepRunData });
		const changed = await createWorkflow({ name: 'Changed', nodes }, member);
		await addTestRun(changed, { workflowVersionId: 'an-older-version' });

		const candidates = await fetchCandidates(member);

		expect(candidates).toHaveLength(2);
		expect(candidates).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: stepsOnly.id, status: 'needsTest' }),
				expect.objectContaining({ id: changed.id, status: 'needsTest' }),
			]),
		);
	});

	it('reports a failed last test as failed', async () => {
		const workflow = await createWorkflow({ nodes }, member);
		await addTestRun(workflow, { status: 'error' });

		expect(await fetchCandidates(member)).toEqual([
			expect.objectContaining({ id: workflow.id, status: 'failed' }),
		]);
	});

	it('counts an Assistant test in trigger mode, and leaves out a workflow that was published before', async () => {
		const assistantTested = await createWorkflow({ nodes }, member);
		await addTestRun(assistantTested, { mode: 'trigger' });
		const unpublishedLater = await createWorkflow({ nodes }, member);
		await createWorkflowHistory(unpublishedLater, member, { event: 'activated' });
		await addTestRun(unpublishedLater);

		expect(await fetchCandidates(member)).toEqual([
			expect.objectContaining({ id: assistantTested.id, status: 'ready' }),
		]);
	});

	it('picks tested workflows over newer untested drafts, the most recently tested first', async () => {
		const testedEarlier = await createWorkflow({ name: 'Tested earlier', nodes }, member);
		await addTestRun(testedEarlier);
		const testedLater = await createWorkflow({ name: 'Tested later', nodes }, member);
		await addTestRun(testedLater);
		for (let i = 0; i < 5; i++) await createWorkflow({ name: `Draft ${i}`, nodes }, member);
		const triggerOnly = await createWorkflow({ nodes: [scheduleTrigger] }, member);
		await addTestRun(triggerOnly);

		const candidates = await fetchCandidates(member);

		expect(candidates.map((workflow: { id: string }) => workflow.id)).toEqual([
			testedLater.id,
			testedEarlier.id,
		]);
	});

	it('checks the nodes and the trigger before it keeps the 5 most recently tested', async () => {
		const eligible = await createWorkflow({ name: 'Eligible', nodes }, member);
		await addTestRun(eligible);
		for (let i = 0; i < 5; i++) {
			const triggerOnly = await createWorkflow(
				{ name: `Trigger only ${i}`, nodes: [scheduleTrigger] },
				member,
			);
			await addTestRun(triggerOnly);
		}

		const candidates = await fetchCandidates(member);

		expect(candidates.map((workflow: { id: string }) => workflow.id)).toEqual([eligible.id]);
	});

	it('returns nothing for 3 days after the modal opened, in any browser, and keeps the shown workflows', async () => {
		const workflow = await createWorkflow({ nodes }, member);
		await addTestRun(workflow);
		const project = await getPersonalProject(member);
		const [shown] = await fetchCandidates(member);
		const users = Container.get(UserRepository);
		const backdate = async (ms: number) => {
			const { settings } = await users.findOneByOrFail({ id: member.id });
			await users.update(member.id, {
				settings: {
					...settings,
					unpublishedWorkflowsReminder: {
						lastShownAt: Date.now() - ms,
						shownWorkflowIds: [shown.id],
					},
				},
			});
		};

		await testServer
			.authAgentFor(member)
			.post(`/projects/${project.id}/unpublished-workflows-reminder/shown`)
			.send({ workflowIds: [shown.id] })
			.expect(200);

		expect(await fetchCandidates(member)).toEqual([]);
		const { settings } = await users.findOneByOrFail({ id: member.id });
		expect(settings?.unpublishedWorkflowsReminder).toEqual({
			lastShownAt: expect.any(Number),
			shownWorkflowIds: [shown.id],
		});
		await backdate(3 * DAY_MS - 60_000);
		expect(await fetchCandidates(member)).toEqual([]);
		await backdate(3 * DAY_MS);
		expect(await fetchCandidates(member)).toEqual([shown]);
	});

	it('returns the current status of the shown workflows, in the order of the modal', async () => {
		const fixedLater = await createWorkflow({ name: 'Fixed later', nodes }, member);
		await addTestRun(fixedLater, { status: 'error' });
		const archivedLater = await createWorkflow({ name: 'Archived later', nodes }, member);
		await addTestRun(archivedLater);
		const project = await getPersonalProject(member);
		const candidates = await fetchCandidates(member);
		const shown = [fixedLater.id, archivedLater.id].map((id) =>
			candidates.find((workflow: { id: string }) => workflow.id === id),
		);
		await testServer
			.authAgentFor(member)
			.post(`/projects/${project.id}/unpublished-workflows-reminder/shown`)
			.send({ workflowIds: shown.map((workflow: { id: string }) => workflow.id) })
			.expect(200);

		await addTestRun(fixedLater);
		await Container.get(WorkflowRepository).update(archivedLater.id, { isArchived: true });

		const response = await testServer
			.authAgentFor(member)
			.get(`/projects/${project.id}/unpublished-workflows-reminder/shown`)
			.expect(200);
		expect(
			response.body.data.workflows.map((workflow: { id: string; status: string }) => [
				workflow.id,
				workflow.status,
			]),
		).toEqual([[fixedLater.id, 'ready']]);
	});

	it('returns 404 for a user without a variant of the experiment flag', async () => {
		mockVariant(undefined);
		const project = await getPersonalProject(member);

		await testServer
			.authAgentFor(member)
			.get(`/projects/${project.id}/unpublished-workflows-reminder/workflows`)
			.expect(404);
	});

	it("returns 403 for an instance owner who asks for a member's personal project", async () => {
		const project = await getPersonalProject(member);

		await testServer
			.authAgentFor(instanceOwner)
			.get(`/projects/${project.id}/unpublished-workflows-reminder/workflows`)
			.expect(403);
	});

	it("returns 403 for another user's personal project", async () => {
		const project = await getPersonalProject(member);

		await testServer
			.authAgentFor(otherMember)
			.get(`/projects/${project.id}/unpublished-workflows-reminder/workflows`)
			.expect(403);
	});
});
// EOF Experiment cleanup

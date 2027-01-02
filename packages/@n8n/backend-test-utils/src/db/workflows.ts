import type { SharedWorkflow, IWorkflowDb, WorkflowPublishHistory, WorkflowHistory } from '@n8n/db';
import {
	accountFullName,
	isPerson,
	isServiceAccount,
	Project,
	User,
	ProjectRepository,
	SharedWorkflowRepository,
	WorkflowRepository,
	WorkflowHistoryRepository,
	WorkflowPublishHistoryRepository,
	WorkflowPublishedVersionRepository,
	WorkflowDependencies,
	WorkflowDependencyRepository,
	WebhookRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { WorkflowSharingRole } from '@n8n/permissions';
import type { DeepPartial } from '@n8n/typeorm';
import type { IWorkflowBase } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

export function newWorkflow(attributes: Partial<IWorkflowDb> = {}): IWorkflowDb {
	const { active, isArchived, name, nodes, connections, versionId, settings, nodeGroups } =
		attributes;

	const workflowEntity = Container.get(WorkflowRepository).create({
		active: active ?? false,
		isArchived: isArchived ?? false,
		name: name ?? 'test workflow',
		nodes: nodes ?? [
			{
				id: 'uuid-1234',
				name: 'Schedule Trigger',
				parameters: {},
				position: [-20, 260],
				type: 'n8n-nodes-base.scheduleTrigger',
				typeVersion: 1,
			},
		],
		connections: connections ?? {},
		nodeGroups: nodeGroups ?? [],
		versionId: versionId ?? uuid(),
		settings: settings ?? {},
		...attributes,
	});

	return workflowEntity;
}

async function populateWorkflowDependencies(workflow: IWorkflowDb) {
	const dependencies = new WorkflowDependencies(workflow.id, workflow.versionCounter);

	for (const node of workflow.nodes) {
		if (node.type) {
			dependencies.add({
				dependencyType: 'nodeType',
				dependencyKey: node.type,
				dependencyInfo: { nodeId: node.id, nodeVersion: node.typeVersion },
			});
		}
	}

	if (dependencies.dependencies.length > 0) {
		await Container.get(WorkflowDependencyRepository).updateDependenciesForWorkflow(
			workflow.id,
			dependencies,
			{},
		);
	}
}

/**
 * Store a workflow in the DB (without a trigger) and optionally assign it to a user.
 * @param attributes workflow attributes
 * @param user user to assign the workflow to
 */
export async function createWorkflow(
	attributes: Partial<IWorkflowDb> = {},
	userOrProject?: User | Project,
) {
	const workflow = await Container.get(WorkflowRepository).save(newWorkflow(attributes));

	if (userOrProject instanceof User) {
		const user = userOrProject;
		const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(user.id);
		await Container.get(SharedWorkflowRepository).save(
			Container.get(SharedWorkflowRepository).create({
				project,
				workflow,
				role: 'workflow:owner',
			}),
		);
	}

	if (userOrProject instanceof Project) {
		const project = userOrProject;
		await Container.get(SharedWorkflowRepository).save(
			Container.get(SharedWorkflowRepository).create({
				project,
				workflow,
				role: 'workflow:owner',
			}),
		);
	}

	await populateWorkflowDependencies(workflow);

	return workflow;
}

export async function createManyWorkflows(
	amount: number,
	attributes: Partial<IWorkflowDb> = {},
	user?: User,
) {
	// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
	const workflowRequests = [...Array(amount)].map(
		async (_) => await createWorkflow(attributes, user),
	);
	return await Promise.all(workflowRequests);
}

export async function createManyActiveWorkflows(
	amount: number,
	attributes: Partial<IWorkflowDb> = {},
	userOrProject?: User | Project,
) {
	// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
	const workflowRequests = [...Array(amount)].map(
		async (_) => await createActiveWorkflow(attributes, userOrProject),
	);
	return await Promise.all(workflowRequests);
}

export async function shareWorkflowWithUsers(workflow: IWorkflowBase, users: User[]) {
	const sharedWorkflows: Array<DeepPartial<SharedWorkflow>> = await Promise.all(
		users.map(async (user) => {
			const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				user.id,
			);
			return {
				projectId: project.id,
				workflowId: workflow.id,
				role: 'workflow:editor',
			};
		}),
	);
	return await Container.get(SharedWorkflowRepository).save(sharedWorkflows);
}

export async function shareWorkflowWithProjects(
	workflow: IWorkflowBase,
	projectsWithRole: Array<{ project: Project; role?: WorkflowSharingRole }>,
) {
	const newSharedWorkflow = await Promise.all(
		projectsWithRole.map(async ({ project, role }) => {
			return Container.get(SharedWorkflowRepository).create({
				workflowId: workflow.id,
				role: role ?? 'workflow:editor',
				projectId: project.id,
			});
		}),
	);

	return await Container.get(SharedWorkflowRepository).save(newSharedWorkflow);
}

export async function getWorkflowSharing(workflow: IWorkflowBase) {
	return await Container.get(SharedWorkflowRepository).find({
		where: { workflowId: workflow.id },
		relations: { project: true },
	});
}

/**
 * Store a workflow in the DB (with a trigger) and optionally assign it to a user.
 * @param user user to assign the workflow to
 */
export async function createWorkflowWithTrigger(
	attributes: Partial<IWorkflowDb> = {},
	userOrProject?: User | Project,
) {
	const workflow = await createWorkflow(
		{
			nodes: [
				{
					id: 'uuid-1',
					parameters: {},
					name: 'Start',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [240, 300],
				},
				{
					id: 'uuid-2',
					parameters: { rule: { interval: [{ field: 'days' }] } },
					name: 'Schedule Trigger',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1,
					position: [500, 300],
				},
				{
					id: 'uuid-3',
					parameters: { options: {} },
					name: 'Set',
					type: 'n8n-nodes-base.set',
					typeVersion: 1,
					position: [780, 300],
				},
			],
			connections: {
				'Schedule Trigger': {
					main: [[{ node: 'Set', type: NodeConnectionTypes.Main, index: 0 }]],
				},
			},
			...attributes,
		},
		userOrProject,
	);

	return workflow;
}

/**
 * Store a workflow in the DB and create its workflow history.
 * @param attributes workflow attributes
 * @param userOrProject user or project to assign the workflow to
 */
export async function createWorkflowWithHistory(
	attributes: Partial<IWorkflowDb> = {},
	userOrProject?: User | Project,
	withPublishHistory?: Partial<WorkflowPublishHistory>,
) {
	const workflow = await createWorkflow(attributes, userOrProject);

	// Create workflow history for the initial version
	await createWorkflowHistory(workflow, userOrProject, withPublishHistory);

	return workflow;
}

/**
 * Store a workflow with trigger in the DB and create its workflow history.
 * @param attributes workflow attributes
 * @param user user to assign the workflow to
 */
export async function createWorkflowWithTriggerAndHistory(
	attributes: Partial<IWorkflowDb> = {},
	userOrProject?: User | Project,
	withPublishHistory?: Partial<WorkflowPublishHistory>,
) {
	const workflow = await createWorkflowWithTrigger(attributes, userOrProject);

	// Create workflow history for the initial version
	await createWorkflowHistory(workflow, userOrProject, withPublishHistory);

	return workflow;
}

export async function getAllWorkflows() {
	return await Container.get(WorkflowRepository).find();
}

export async function getAllSharedWorkflows() {
	return await Container.get(SharedWorkflowRepository).find();
}

export const getWorkflowById = async (id: string) =>
	await Container.get(WorkflowRepository).findOneBy({ id });

/**
 * Create a workflow history record for a workflow
 * @param workflow workflow to create history for
 * @param user user who created the version (optional)
 * @param withPublishHistory publish history to create (optional)
 * @param autosaved whether this is an autosave (optional)
 */
/** The author name that workflow history records: a service account by its name, a person by first and last name. */
function historyAuthor(user: User): string {
	if (isServiceAccount(user)) return accountFullName(user);
	if (isPerson(user) && user.firstName && user.lastName) {
		return `${user.firstName} ${user.lastName}`;
	}
	return 'Test User';
}

export async function createWorkflowHistory(
	workflow: IWorkflowDb,
	userOrProject?: User | Project,
	withPublishHistory?: Partial<WorkflowPublishHistory>,
	overrides: Partial<WorkflowHistory> = {},
): Promise<void> {
	const authors = userOrProject instanceof User ? historyAuthor(userOrProject) : 'Test User';

	const repo = Container.get(WorkflowHistoryRepository);
	await repo.insert(
		repo.create({
			workflowId: workflow.id,
			versionId: workflow.versionId,
			nodes: workflow.nodes,
			connections: workflow.connections,
			nodeGroups: workflow.nodeGroups ?? [],
			authors,
			autosaved: false,
			...overrides,
		}),
	);

	if (withPublishHistory) {
		// We wait a millisecond as createdAt order is often relevant for the publishing history
		await new Promise((res) => setTimeout(res, 1));
		await Container.get(WorkflowPublishHistoryRepository).insert({
			workflowId: workflow.id,
			versionId: workflow.versionId,
			event: 'activated',
			userId: userOrProject instanceof User ? userOrProject.id : undefined,
			...withPublishHistory,
		});
	}
}

/**
 * Set the active version for a workflow
 * @param workflowId workflow ID
 * @param versionId version ID to set as active
 */
export async function setActiveVersion(workflowId: string, versionId: string): Promise<void> {
	await Container.get(WorkflowRepository)
		.createQueryBuilder()
		.update()
		.set({ activeVersionId: versionId })
		.where('id = :workflowId', { workflowId })
		.execute();
}

/** Writes the published mapping under the project of the lowest owner row, or null if there is none. */
export async function setPublishedVersionAsOwner(
	workflowId: string,
	versionId: string,
): Promise<void> {
	const ownerProjectIds =
		await Container.get(SharedWorkflowRepository).findOwnerProjectIds(workflowId);
	await Container.get(WorkflowPublishedVersionRepository).setPublishedVersion(
		workflowId,
		versionId,
		ownerProjectIds[0] ?? null,
	);
}

/**
 * Create an active workflow with trigger, history, and activeVersionId set to the current version.
 * This simulates a workflow that has been activated and is running.
 * @param attributes workflow attributes
 * @param user user to assign the workflow to
 */
export async function createActiveWorkflow(
	attributes: Partial<IWorkflowDb> = {},
	userOrProject?: User | Project,
) {
	const workflow = await createWorkflowWithTriggerAndHistory(
		{ active: true, ...attributes },
		userOrProject,
		{},
	);

	await setActiveVersion(workflow.id, workflow.versionId);
	// The publication service serves webhooks and sub-workflow calls from this
	// mapping, so a "running" fixture needs it as well as `activeVersionId`.
	await setPublishedVersionAsOwner(workflow.id, workflow.versionId);

	workflow.activeVersionId = workflow.versionId;

	return workflow;
}

export async function deleteWorkflowAndWebhooks(workflowId: string) {
	// RESTRICT FK: the mapping must go before the workflow row.
	await Container.get(WorkflowPublishedVersionRepository).removePublishedVersion(workflowId);
	await Container.get(WorkflowRepository).delete({ id: workflowId });
	await Container.get(WebhookRepository).delete({ workflowId });
}

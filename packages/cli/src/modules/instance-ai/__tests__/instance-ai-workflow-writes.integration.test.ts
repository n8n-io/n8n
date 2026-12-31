import { LicenseState } from '@n8n/backend-common';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	shareWorkflowWithUsers,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import {
	AiBuilderTemporaryWorkflowRepository,
	ProjectRepository,
	WorkflowHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { WorkflowJSON } from '@n8n/workflow-sdk';
import type { IWorkflowBase } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { CollaborationService } from '@/collaboration/collaboration.service';
import { License } from '@/license';
import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import { Push } from '@/push';
import { CacheService, EventService, TelemetryProxy } from '@n8n/backend-services';
import { createFolder } from '@test-integration/db/folders';
import { createMember, createOwner } from '@test-integration/db/users';

import { InstanceAiAdapterService } from '../instance-ai.adapter.service';
import { InstanceAiThreadRepository } from '../repositories/instance-ai-thread.repository';

/**
 * Instance AI writes bypass the REST controller, so the editor write lock and
 * the `workflowUpdated` broadcast have to be enforced by the adapter itself.
 */
describe('Instance AI workflow writes (integration)', () => {
	mockInstance(ActiveWorkflowManager);
	mockInstance(TelemetryProxy);
	mockInstance(Push, new Push(mock(), mock(), mock(), mock(), mock(), mock()));

	const EDITOR_CLIENT_ID = 'editor-client-id';

	let pushService: Push;
	let collaborationService: CollaborationService;
	let cacheService: CacheService;
	let workflowRepository: WorkflowRepository;
	let adapterService: InstanceAiAdapterService;

	/** The user chatting with Instance AI. */
	let agentUser: User;
	/** A collaborator with the workflow open on the canvas. */
	let editingUser: User;
	let workflow: IWorkflowBase;

	const workflowJson = (name: string) =>
		({ name, nodes: [], connections: {} }) as unknown as WorkflowJSON;

	const instanceAiWorkflows = () =>
		adapterService.createContext(agentUser, { threadId: 'thread-1' }).workflowService;

	const openInEditor = async (user: User, clientId: string) =>
		await collaborationService.handleUserMessage(user.id, clientId, {
			type: 'workflowOpened',
			workflowId: workflow.id,
		});

	const acquireWriteLock = async (user: User, clientId: string) =>
		await collaborationService.handleUserMessage(user.id, clientId, {
			type: 'writeAccessRequested',
			workflowId: workflow.id,
		});

	const releaseWriteLock = async (user: User, clientId: string) =>
		await collaborationService.handleUserMessage(user.id, clientId, {
			type: 'writeAccessReleaseRequested',
			workflowId: workflow.id,
		});

	const storedWorkflow = async () => await workflowRepository.findOneByOrFail({ id: workflow.id });

	beforeAll(async () => {
		await testModules.loadModules(['instance-ai']);
		await testDb.init();
		Container.get(LicenseState).setLicenseProvider(Container.get(License));

		pushService = Container.get(Push);
		collaborationService = Container.get(CollaborationService);
		cacheService = Container.get(CacheService);
		workflowRepository = Container.get(WorkflowRepository);
		adapterService = Container.get(InstanceAiAdapterService);

		await cacheService.init();

		[agentUser, editingUser] = await Promise.all([createOwner(), createMember()]);
	});

	beforeEach(async () => {
		workflow = await createWorkflow({ name: 'Original name' }, agentUser);
		await shareWorkflowWithUsers(workflow, [editingUser]);
	});

	afterEach(async () => {
		vi.resetAllMocks();
		await cacheService.reset();
		await testDb.truncate(['WorkflowEntity', 'SharedWorkflow', 'WorkflowHistory']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('while another user holds the editor write lock', () => {
		beforeEach(async () => {
			await openInEditor(editingUser, EDITOR_CLIENT_ID);
			await acquireWriteLock(editingUser, EDITOR_CLIENT_ID);
		});

		it('rejects an update and leaves the stored workflow untouched', async () => {
			await expect(
				instanceAiWorkflows().updateFromWorkflowJSON(workflow.id, workflowJson('Renamed by AI')),
			).rejects.toThrow(/being edited/);

			expect((await storedWorkflow()).name).toBe('Original name');
		});

		it('rejects a publish', async () => {
			await expect(instanceAiWorkflows().publish(workflow.id)).rejects.toThrow(/being edited/);

			expect((await storedWorkflow()).activeVersionId).toBeNull();
		});

		it('rejects an archive', async () => {
			await expect(instanceAiWorkflows().archive(workflow.id)).rejects.toThrow(/being edited/);

			expect((await storedWorkflow()).isArchived).toBe(false);
		});

		it('allows the update once the lock is released', async () => {
			await releaseWriteLock(editingUser, EDITOR_CLIENT_ID);

			await instanceAiWorkflows().updateFromWorkflowJSON(
				workflow.id,
				workflowJson('Renamed by AI'),
			);

			expect((await storedWorkflow()).name).toBe('Renamed by AI');
		});
	});

	describe('when nobody holds the editor write lock', () => {
		it('notifies open editors that the workflow changed', async () => {
			await openInEditor(editingUser, EDITOR_CLIENT_ID);
			vi.mocked(pushService.sendToUsers).mockClear();

			await instanceAiWorkflows().updateFromWorkflowJSON(
				workflow.id,
				workflowJson('Renamed by AI'),
			);

			expect((await storedWorkflow()).name).toBe('Renamed by AI');
			expect(pushService.sendToUsers).toHaveBeenCalledWith(
				{ type: 'workflowUpdated', data: { workflowId: workflow.id, userId: agentUser.id } },
				expect.arrayContaining([editingUser.id]),
			);
		});

		it('does not notify anyone when the workflow is not open in an editor', async () => {
			await instanceAiWorkflows().updateFromWorkflowJSON(
				workflow.id,
				workflowJson('Renamed by AI'),
			);

			expect(pushService.sendToUsers).not.toHaveBeenCalled();
		});
	});

	describe('workflow engine', () => {
		// Source without settings must not move a v2 workflow back to v1.
		it('keeps the stored engine when the source sets no engine', async () => {
			await workflowRepository.update(workflow.id, { settings: { engineType: 'v2' } });

			await instanceAiWorkflows().updateFromWorkflowJSON(
				workflow.id,
				workflowJson('Renamed by AI'),
			);

			expect((await storedWorkflow()).settings?.engineType).toBe('v2');
		});

		it('changes the engine when the source sets one', async () => {
			await workflowRepository.update(workflow.id, { settings: { engineType: 'v2' } });

			await instanceAiWorkflows().updateFromWorkflowJSON(workflow.id, {
				...workflowJson('Renamed by AI'),
				settings: { engineType: 'v1' },
			} as WorkflowJSON);

			expect((await storedWorkflow()).settings?.engineType ?? 'v1').toBe('v1');
		});
	});

	describe('create', () => {
		const THREAD_ID = '6d5f3c1e-8f0a-4a57-9b0e-2f6f3b1c7a11';

		/** A member who builds in their own personal project. The marker needs a stored thread. */
		const memberWorkflows = async () => {
			const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				editingUser.id,
			);
			const threadRepository = Container.get(InstanceAiThreadRepository);
			await threadRepository.save(
				threadRepository.create({
					id: THREAD_ID,
					resourceId: editingUser.id,
					projectId: project.id,
					title: '',
					metadata: null,
				}),
			);
			return adapterService.createContext(editingUser, {
				threadId: THREAD_ID,
				projectId: project.id,
			}).workflowService;
		};

		it('marks a new temporary workflow', async () => {
			const workflows = await memberWorkflows();

			const created = await workflows.createFromWorkflowJSON(workflowJson('Built by AI'), {
				markAsAiTemporary: true,
			});

			expect(
				await Container.get(AiBuilderTemporaryWorkflowRepository).findByThread(THREAD_ID),
			).toMatchObject([{ workflowId: created.id }]);
		});

		it('archives the shell when the content cannot be saved', async () => {
			const workflows = await memberWorkflows();
			// A node without a name fails the structure check of the update.
			const invalidJson = {
				...workflowJson('Broken build'),
				nodes: [{ id: '1', name: '', type: 'n8n-nodes-base.manualTrigger', parameters: {} }],
			} as unknown as WorkflowJSON;

			await expect(
				workflows.createFromWorkflowJSON(invalidJson, { markAsAiTemporary: true }),
			).rejects.toThrow('Workflow structure is invalid');

			const shell = await workflowRepository.findOneByOrFail({ name: 'Broken build' });
			expect(shell).toMatchObject({ isArchived: true, nodes: [] });
		});

		it('stores only the filled version in the history', async () => {
			const workflows = await memberWorkflows();
			const filledJson = {
				...workflowJson('Built by AI'),
				nodes: [
					{
						id: '1',
						name: 'Start',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
			} as unknown as WorkflowJSON;

			const created = await workflows.createFromWorkflowJSON(filledJson);

			const versions = await Container.get(WorkflowHistoryRepository).findBy({
				workflowId: created.id,
			});
			expect(versions).toMatchObject([
				{ versionId: created.versionId, nodes: [expect.objectContaining({ name: 'Start' })] },
			]);
		});

		it('raises a weaker redaction policy from the source to the instance floor', async () => {
			const licensed = vi
				.spyOn(Container.get(LicenseState), 'isDataRedactionLicensed')
				.mockReturnValue(true);
			const floor = Container.get(InstanceRedactionEnforcementService);
			await floor.set('all');
			const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				agentUser.id,
			);

			try {
				const created = await adapterService
					.createContext(agentUser, { threadId: 'thread-1', projectId: project.id })
					.workflowService.createFromWorkflowJSON({
						...workflowJson('Built by AI'),
						settings: {
							redactionPolicy: 'none',
							timezone: 'Europe/Berlin',
							saveManualExecutions: false,
						},
					} as WorkflowJSON);

				// The other settings from the source stay as they are.
				const stored = await workflowRepository.findOneByOrFail({ id: created.id });
				expect(stored.settings).toMatchObject({
					redactionPolicy: 'all',
					timezone: 'Europe/Berlin',
					saveManualExecutions: false,
					executionOrder: 'v1',
				});
			} finally {
				await floor.set('off');
				licensed.mockRestore();
			}
		});

		it('drops a redaction policy from the source when the user may not set one', async () => {
			const licensed = vi
				.spyOn(Container.get(LicenseState), 'isDataRedactionLicensed')
				.mockReturnValue(true);
			const project = await createTeamProject();
			await linkUserToProject(editingUser, project, 'project:editor');

			try {
				const created = await adapterService
					.createContext(editingUser, { threadId: 'thread-1', projectId: project.id })
					.workflowService.createFromWorkflowJSON({
						...workflowJson('Built by AI'),
						settings: { redactionPolicy: 'all' },
					} as WorkflowJSON);

				const stored = await workflowRepository.findOneByOrFail({ id: created.id });
				expect(stored.settings?.redactionPolicy).toBeUndefined();
			} finally {
				licensed.mockRestore();
			}
		});

		it('creates the workflow in the requested folder', async () => {
			const foldersLicensed = vi.spyOn(Container.get(License), 'isLicensed').mockReturnValue(true);
			const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				agentUser.id,
			);
			const folder = await createFolder(project, { name: 'Reports' });

			try {
				const created = await adapterService
					.createContext(agentUser, {
						threadId: 'thread-1',
						projectId: project.id,
						folderExplorationEnabled: true,
					})
					.workflowService.createFromWorkflowJSON(workflowJson('Built by AI'), {
						folderId: folder.id,
					});

				const stored = await workflowRepository.findOneOrFail({
					where: { id: created.id },
					relations: { parentFolder: true },
				});
				expect(stored.parentFolder?.id).toBe(folder.id);
			} finally {
				foldersLicensed.mockRestore();
			}
		});

		it('emits workflow-created for the new workflow', async () => {
			const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
				agentUser.id,
			);
			const onWorkflowCreated = vi.fn();
			Container.get(EventService).once('workflow-created', onWorkflowCreated);

			const created = await adapterService
				.createContext(agentUser, { threadId: 'thread-1', projectId: project.id })
				.workflowService.createFromWorkflowJSON(workflowJson('Built by AI'));

			expect(onWorkflowCreated).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow: expect.objectContaining({ id: created.id, name: 'Built by AI' }),
					projectId: project.id,
					source: 'n8n-ai',
				}),
			);
		});
	});
});

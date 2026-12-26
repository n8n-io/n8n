import { EventService } from '@n8n/backend-services';
import {
	GLOBAL_OWNER_ROLE,
	Person,
	ServiceAccount,
	ServiceAccountDetails,
	User,
	type IWorkflowDb,
	type Role,
	type UserRepository,
} from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';
import type { INode, IRun, IWorkflowBase, RelatedAgentRun } from 'n8n-workflow';
import { ERROR_MESSAGE_REDACTED_MESSAGE } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { LogStreamingEventRelay } from '@/events/relays/log-streaming.event-relay';

describe('LogStreamingEventRelay', () => {
	const eventBus = mock<MessageEventBus>();
	const eventService = new EventService();
	const hostId = 'host-xyz';
	const instanceSettings = mock<InstanceSettings>({ hostId });
	const userRepository = mock<UserRepository>();
	new LogStreamingEventRelay(eventService, eventBus, instanceSettings, userRepository).init();

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('workflow events', () => {
		it('should log on `workflow-created` event', () => {
			const event: RelayEventMap['workflow-created'] = {
				user: {
					id: '123',
					email: 'john@n8n.io',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: 'owner' },
				},
				workflow: mock<IWorkflowBase>({
					id: 'wf123',
					name: 'Test Workflow',
				}),
				publicApi: false,
				projectId: 'proj123',
				projectType: 'personal',
			};

			eventService.emit('workflow-created', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.created',
				payload: {
					userId: '123',
					_email: 'john@n8n.io',
					_firstName: 'John',
					_lastName: 'Doe',
					globalRole: 'owner',
					workflowId: 'wf123',
					workflowName: 'Test Workflow',
				},
			});
		});

		it('should include the login id on `workflow-created` when one is set', () => {
			eventService.emit('workflow-created', {
				user: { id: 'sa-1', role: { slug: 'global:member' } },
				workflow: mock<IWorkflowBase>({ id: 'wf123', name: 'Test Workflow' }),
				publicApi: 'other',
				projectId: 'proj123',
				projectType: 'personal',
				loginId: 'login-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.created',
				payload: expect.objectContaining({ userId: 'sa-1', loginId: 'login-1' }),
			});
		});

		it('should omit the login id key on `workflow-created` when none is set', () => {
			eventService.emit('workflow-created', {
				user: { id: '123' },
				workflow: mock<IWorkflowBase>({ id: 'wf123', name: 'Test Workflow' }),
				publicApi: false,
				projectId: 'proj123',
				projectType: 'personal',
			});

			const [{ payload }] = eventBus.sendAuditEvent.mock.calls[0];
			expect(payload).not.toHaveProperty('loginId');
		});

		describe('login id on workflow lifecycle events', () => {
			const user = { id: 'sa-1' };
			const workflow = mock<IWorkflowDb>({ id: 'wf123', name: 'Test Workflow' });

			const cases = [
				{
					event: 'workflow-saved',
					auditName: 'n8n.audit.workflow.updated',
					payload: { user, workflow, publicApi: 'other' },
				},
				{
					event: 'workflow-activated',
					auditName: 'n8n.audit.workflow.activated',
					payload: { user, workflowId: 'wf123', workflow, publicApi: 'other' },
				},
				{
					event: 'workflow-deactivated',
					auditName: 'n8n.audit.workflow.deactivated',
					payload: {
						user,
						workflowId: 'wf123',
						workflow,
						publicApi: 'other',
						deactivatedVersionId: 'v1',
					},
				},
				{
					event: 'workflow-archived',
					auditName: 'n8n.audit.workflow.archived',
					payload: { user, workflowId: 'wf123', publicApi: 'other' },
				},
				{
					event: 'workflow-unarchived',
					auditName: 'n8n.audit.workflow.unarchived',
					payload: { user, workflowId: 'wf123', publicApi: 'other' },
				},
				{
					event: 'workflow-deleted',
					auditName: 'n8n.audit.workflow.deleted',
					payload: {
						user,
						workflowId: 'wf123',
						workflowName: 'Test Workflow',
						projectId: 'proj123',
						publicApi: 'other',
					},
				},
			] as const;

			it.each(cases)('should include the login id on `$event`', ({ event, auditName, payload }) => {
				eventService.emit(event, { ...payload, user: { ...user }, loginId: 'login-1' });

				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: auditName,
					payload: expect.objectContaining({ userId: 'sa-1', loginId: 'login-1' }),
				});
			});

			it.each(cases)(
				'should omit the login id key on `$event` when none is set',
				({ event, payload }) => {
					eventService.emit(event, { ...payload, user: { ...user } });

					const [{ payload: sent }] = eventBus.sendAuditEvent.mock.calls[0];
					expect(sent).not.toHaveProperty('loginId');
				},
			);
		});

		describe('source on workflow lifecycle events', () => {
			const user = { id: '123' };
			const workflow = mock<IWorkflowDb>({ id: 'wf123', name: 'Test Workflow' });

			const cases = [
				{
					event: 'workflow-created',
					auditName: 'n8n.audit.workflow.created',
					payload: {
						user,
						workflow,
						publicApi: false,
						projectId: 'proj123',
						projectType: 'personal',
					},
				},
				{
					event: 'workflow-saved',
					auditName: 'n8n.audit.workflow.updated',
					payload: { user, workflow, publicApi: false },
				},
				{
					event: 'workflow-activated',
					auditName: 'n8n.audit.workflow.activated',
					payload: { user, workflowId: 'wf123', workflow, publicApi: false },
				},
				{
					event: 'workflow-deactivated',
					auditName: 'n8n.audit.workflow.deactivated',
					payload: {
						user,
						workflowId: 'wf123',
						workflow,
						publicApi: false,
						deactivatedVersionId: 'v1',
					},
				},
				{
					event: 'workflow-archived',
					auditName: 'n8n.audit.workflow.archived',
					payload: { user, workflowId: 'wf123', publicApi: false },
				},
				{
					event: 'workflow-unarchived',
					auditName: 'n8n.audit.workflow.unarchived',
					payload: { user, workflowId: 'wf123', publicApi: false },
				},
				{
					event: 'workflow-version-updated',
					auditName: 'n8n.audit.workflow.version.updated',
					payload: {
						user,
						workflowId: 'wf123',
						workflowName: 'Test Workflow',
						versionId: 'v1',
						versionName: 'Release',
					},
				},
			] as const;

			it.each(cases)(
				'should report an Assistant change on `$event` as source `assistant`',
				({ event, auditName, payload }) => {
					eventService.emit(event, { ...payload, source: 'n8n-ai' });

					expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
						eventName: auditName,
						payload: expect.objectContaining({ userId: '123', source: 'assistant' }),
					});
				},
			);

			it.each(cases)(
				'should pass other sources through unchanged on `$event`',
				({ event, auditName, payload }) => {
					eventService.emit(event, { ...payload, source: 'n8n-mcp' });

					expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
						eventName: auditName,
						payload: expect.objectContaining({ userId: '123', source: 'n8n-mcp' }),
					});
				},
			);

			it.each(cases)(
				'should omit the source key on `$event` when none is set',
				({ event, payload }) => {
					eventService.emit(event, payload);

					const [{ payload: sent }] = eventBus.sendAuditEvent.mock.calls[0];
					expect(sent).not.toHaveProperty('source');
				},
			);
		});

		it('should log on `n8n-package-imported` event', () => {
			const event: RelayEventMap['n8n-package-imported'] = {
				user: {
					id: 'user-import',
					email: 'importer@example.com',
					firstName: 'Import',
					lastName: 'User',
					role: { slug: 'global:admin' },
				},
				projectIds: ['proj-brie', 'proj-stilton'],
				folderId: 'folder-cheese',
				workflowIds: ['wf-cheddar', 'wf-brie'],
				agentIds: ['agent1', 'agent2'],
				options: {
					workflowConflictPolicy: 'new-version',
					conflictPolicy: 'new-version',
					agentIdPolicy: 'source',
					agentPublishingPolicy: 'match-source',
					workflowIdPolicy: 'source',
					credentialMatchingMode: 'id-only',
					credentialMissingMode: 'must-preexist',
					credentialConflictPolicy: 'keep-existing',
					workflowPublishingPolicy: 'preserve-published-state',
					missingNodeTypeMode: 'fail',
					projectConflictPolicy: 'merge',
					folderConflictPolicy: 'merge',
					overwriteDeletionPolicy: 'archive',
					dataTableMatchingMode: 'by-id',
					dataTableMissingMode: 'create',
					dataTableSchemaConflictPolicy: 'keep-existing',
					variableMissingMode: 'create-stub',
					variableConflictPolicy: 'keep-existing',
					variableParentPolicy: 'project',
					tagMissingMode: 'create',
					tagConflictPolicy: 'skip',
				},
				packageSourceId: 'source-instance-1',
				packageVersion: '1',
				credentialIds: {
					matched: ['cred-1'],
					created: [],
					updated: [],
				},
				// Telemetry-only; must not appear in the audit payload below.
				counts: {
					agents: { created: 1, updated: 1, skipped: 1 },
					workflows: {
						created: 1,
						updated: 1,
						skipped: 0,
						archived: 1,
						deleted: 0,
					},
					folders: {
						removed: 1,
					},
					credentials: {
						matched: 1,
						created: 0,
						updated: 0,
						requirements: 1,
					},
					dataTables: {
						matched: 0,
						created: 1,
						updated: 0,
						requirements: 1,
					},
					variables: {
						matched: 0,
						missing: 1,
						created: 0,
						stubbed: 0,
						updated: 0,
						requirements: 1,
					},
					tags: {
						matched: 1,
						created: 0,
						renamed: 0,
						reconciled: 0,
						skipped: 0,
						requirements: 1,
					},
				},
			};

			eventService.emit('n8n-package-imported', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.n8n-package.import.success',
				payload: {
					userId: 'user-import',
					_email: 'importer@example.com',
					_firstName: 'Import',
					_lastName: 'User',
					globalRole: 'global:admin',
					projectIds: ['proj-brie', 'proj-stilton'],
					folderId: 'folder-cheese',
					workflowIds: ['wf-cheddar', 'wf-brie'],
					agentIds: ['agent1', 'agent2'],
					options: {
						workflowConflictPolicy: 'new-version',
						conflictPolicy: 'new-version',
						agentIdPolicy: 'source',
						agentPublishingPolicy: 'match-source',
						workflowIdPolicy: 'source',
						credentialMatchingMode: 'id-only',
						credentialMissingMode: 'must-preexist',
						credentialConflictPolicy: 'keep-existing',
						workflowPublishingPolicy: 'preserve-published-state',
						missingNodeTypeMode: 'fail',
						projectConflictPolicy: 'merge',
						folderConflictPolicy: 'merge',
						overwriteDeletionPolicy: 'archive',
						dataTableMatchingMode: 'by-id',
						dataTableMissingMode: 'create',
						dataTableSchemaConflictPolicy: 'keep-existing',
						variableMissingMode: 'create-stub',
						variableConflictPolicy: 'keep-existing',
						variableParentPolicy: 'project',
						tagMissingMode: 'create',
						tagConflictPolicy: 'skip',
					},
					packageSourceId: 'source-instance-1',
					packageVersion: '1',
					credentialIds: {
						matched: ['cred-1'],
						created: [],
						updated: [],
					},
				},
			});
		});

		it('should log on `n8n-package-exported` event', () => {
			const event: RelayEventMap['n8n-package-exported'] = {
				user: {
					id: 'user-export',
					email: 'exporter@example.com',
					firstName: 'Export',
					lastName: 'User',
					role: { slug: 'global:admin' },
				},
				agentIds: ['agent1'],
				workflowIds: ['wf-cheddar', 'wf-brie'],
				folderIds: ['folder-gouda'],
				projectIds: ['proj-stilton'],
				// Telemetry-only; must not appear in the audit payload below.
				counts: {
					agents: 1,
					workflows: 2,
					folders: 1,
					credentials: 1,
					dataTables: 1,
					variables: 1,
					tags: 1,
				},
				// Telemetry-only; must not appear in the audit payload below.
				credentialExportPolicy: 'expressions-and-settings',
				includeArchived: false,
			};

			eventService.emit('n8n-package-exported', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.n8n-package.export.success',
				payload: {
					userId: 'user-export',
					_email: 'exporter@example.com',
					_firstName: 'Export',
					_lastName: 'User',
					globalRole: 'global:admin',
					agentIds: ['agent1'],
					workflowIds: ['wf-cheddar', 'wf-brie'],
					folderIds: ['folder-gouda'],
					projectIds: ['proj-stilton'],
				},
			});
		});

		it('should log on `n8n-package-export-failed` event', () => {
			const event: RelayEventMap['n8n-package-export-failed'] = {
				user: {
					id: 'user-export',
					email: 'exporter@example.com',
					firstName: 'Export',
					lastName: 'User',
					role: { slug: 'global:admin' },
				},
				reason: 'access-denied',
				agentIds: ['agent1'],
				workflowIds: ['wf-stilton'],
			};

			eventService.emit('n8n-package-export-failed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.n8n-package.export.failed',
				payload: {
					userId: 'user-export',
					_email: 'exporter@example.com',
					_firstName: 'Export',
					_lastName: 'User',
					globalRole: 'global:admin',
					operation: 'export',
					reason: 'access-denied',
					agentIds: ['agent1'],
					workflowIds: ['wf-stilton'],
				},
			});
		});

		it('should log on `n8n-package-import-failed` event', () => {
			const event: RelayEventMap['n8n-package-import-failed'] = {
				user: {
					id: 'user-import',
					email: 'importer@example.com',
					firstName: 'Import',
					lastName: 'User',
					role: { slug: 'global:admin' },
				},
				reason: 'access-denied',
				projectId: 'proj-brie',
			};

			eventService.emit('n8n-package-import-failed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.n8n-package.import.failed',
				payload: {
					userId: 'user-import',
					_email: 'importer@example.com',
					_firstName: 'Import',
					_lastName: 'User',
					globalRole: 'global:admin',
					operation: 'import',
					reason: 'access-denied',
					projectId: 'proj-brie',
				},
			});
		});

		it('should log on `workflow-archived` event', () => {
			const event: RelayEventMap['workflow-archived'] = {
				user: {
					id: '456',
					email: 'jane@n8n.io',
					firstName: 'Jane',
					lastName: 'Smith',
					role: { slug: 'user' },
				},
				workflowId: 'wf789',
				publicApi: false,
			};

			eventService.emit('workflow-archived', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.archived',
				payload: {
					userId: '456',
					_email: 'jane@n8n.io',
					_firstName: 'Jane',
					_lastName: 'Smith',
					globalRole: 'user',
					workflowId: 'wf789',
				},
			});
		});

		it('should log on `workflow-unarchived` event', () => {
			const event: RelayEventMap['workflow-unarchived'] = {
				user: {
					id: '456',
					email: 'jane@n8n.io',
					firstName: 'Jane',
					lastName: 'Smith',
					role: { slug: 'user' },
				},
				workflowId: 'wf789',
				publicApi: false,
			};

			eventService.emit('workflow-unarchived', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.unarchived',
				payload: {
					userId: '456',
					_email: 'jane@n8n.io',
					_firstName: 'Jane',
					_lastName: 'Smith',
					globalRole: 'user',
					workflowId: 'wf789',
				},
			});
		});

		it('should log on `workflow-activated` event', () => {
			const event: RelayEventMap['workflow-activated'] = {
				user: {
					id: '123',
					email: 'john@n8n.io',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: 'owner' },
				},
				workflowId: 'wf123',
				workflow: mock<IWorkflowDb>({
					id: 'wf123',
					name: 'Test Workflow',
					activeVersionId: 'version-abc-123',
				}),
				publicApi: false,
			};

			eventService.emit('workflow-activated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.activated',
				payload: {
					userId: '123',
					_email: 'john@n8n.io',
					_firstName: 'John',
					_lastName: 'Doe',
					globalRole: 'owner',
					workflowId: 'wf123',
					workflowName: 'Test Workflow',
					activeVersionId: 'version-abc-123',
				},
			});
		});

		it('should log on `workflow-deactivated` event', () => {
			const event: RelayEventMap['workflow-deactivated'] = {
				user: {
					id: '456',
					email: 'jane@n8n.io',
					firstName: 'Jane',
					lastName: 'Smith',
					role: { slug: 'user' },
				},
				workflowId: 'wf789',
				workflow: mock<IWorkflowDb>({
					id: 'wf789',
					name: 'Deactivated Workflow',
					activeVersionId: null,
				}),
				publicApi: false,
				deactivatedVersionId: 'version-xyz-789',
			};

			eventService.emit('workflow-deactivated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.deactivated',
				payload: {
					userId: '456',
					_email: 'jane@n8n.io',
					_firstName: 'Jane',
					_lastName: 'Smith',
					globalRole: 'user',
					workflowId: 'wf789',
					workflowName: 'Deactivated Workflow',
					deactivatedVersionId: 'version-xyz-789',
				},
			});
		});

		it('should log the reason and the project when a move unpublished the workflow', () => {
			const event: RelayEventMap['workflow-deactivated'] = {
				user: {
					id: '456',
					email: 'jane@n8n.io',
					firstName: 'Jane',
					lastName: 'Smith',
					role: { slug: 'user' },
				},
				workflowId: 'wf789',
				workflow: mock<IWorkflowDb>({ id: 'wf789', name: 'Moved Workflow', activeVersionId: null }),
				publicApi: false,
				deactivatedVersionId: 'version-xyz-789',
				reason: 'review-required',
				projectId: 'project-1',
			};

			eventService.emit('workflow-deactivated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.deactivated',
				payload: expect.objectContaining({
					workflowId: 'wf789',
					deactivatedVersionId: 'version-xyz-789',
					reason: 'review-required',
					projectId: 'project-1',
				}),
			});
		});

		it('should log on `workflow-deactivated-by-system` event without a user', () => {
			const event: RelayEventMap['workflow-deactivated-by-system'] = {
				workflowId: 'wf789',
				workflowName: 'Deactivated Workflow',
				deactivatedVersionId: 'version-xyz-789',
				reason: 'memory-guard',
			};

			eventService.emit('workflow-deactivated-by-system', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.deactivated',
				payload: {
					userId: null,
					workflowId: 'wf789',
					workflowName: 'Deactivated Workflow',
					deactivatedVersionId: 'version-xyz-789',
					reason: 'memory-guard',
				},
			});
		});

		it('should log on `workflow-version-updated` event', () => {
			const event: RelayEventMap['workflow-version-updated'] = {
				user: {
					id: '789',
					email: 'john@n8n.io',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: 'admin' },
				},
				workflowId: 'wf-version-123',
				workflowName: 'Version Test Workflow',
				versionId: 'v-001',
				versionName: 'Production Release',
				versionDescription: 'Initial production release with all features',
			};

			eventService.emit('workflow-version-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.version.updated',
				payload: {
					userId: '789',
					_email: 'john@n8n.io',
					_firstName: 'John',
					_lastName: 'Doe',
					globalRole: 'admin',
					workflowId: 'wf-version-123',
					workflowName: 'Version Test Workflow',
					versionId: 'v-001',
					versionName: 'Production Release',
					versionDescription: 'Initial production release with all features',
				},
			});
		});

		it('should log on `workflow-deleted` event', () => {
			const event: RelayEventMap['workflow-deleted'] = {
				workflowName: 'Deleted Workflow',
				projectId: 'project789',
				user: {
					id: '456',
					email: 'jane@n8n.io',
					firstName: 'Jane',
					lastName: 'Smith',
					role: { slug: 'user' },
				},
				workflowId: 'wf789',
				publicApi: false,
			};

			eventService.emit('workflow-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.deleted',
				payload: {
					userId: '456',
					_email: 'jane@n8n.io',
					_firstName: 'Jane',
					_lastName: 'Smith',
					globalRole: 'user',
					workflowId: 'wf789',
				},
			});
		});

		it('should log on `workflow-saved` event', () => {
			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: '789',
					email: 'alex@n8n.io',
					firstName: 'Alex',
					lastName: 'Johnson',
					role: { slug: 'editor' },
				},
				workflow: mock<IWorkflowDb>({ id: 'wf101', name: 'Updated Workflow' }),
				publicApi: false,
			};

			eventService.emit('workflow-saved', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.updated',
				payload: {
					userId: '789',
					_email: 'alex@n8n.io',
					_firstName: 'Alex',
					_lastName: 'Johnson',
					globalRole: 'editor',
					workflowId: 'wf101',
					workflowName: 'Updated Workflow',
				},
			});
		});

		it('should log on `workflow-saved` event with settings changes', () => {
			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: '789',
					email: 'alex@n8n.io',
					firstName: 'Alex',
					lastName: 'Johnson',
					role: { slug: 'editor' },
				},
				workflow: mock<IWorkflowDb>({ id: 'wf101', name: 'Updated Workflow' }),
				publicApi: false,
				settingsChanged: {
					saveDataErrorExecution: {
						from: 'none',
						to: 'all',
					},
					saveManualExecutions: {
						from: false,
						to: true,
					},
				},
			};

			eventService.emit('workflow-saved', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.updated',
				payload: {
					userId: '789',
					_email: 'alex@n8n.io',
					_firstName: 'Alex',
					_lastName: 'Johnson',
					globalRole: 'editor',
					workflowId: 'wf101',
					workflowName: 'Updated Workflow',
					settingsChanged: {
						saveDataErrorExecution: {
							from: 'none',
							to: 'all',
						},
						saveManualExecutions: {
							from: false,
							to: true,
						},
					},
				},
			});
		});

		it('should not include settingsChanged when no settings changed', () => {
			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: '789',
					email: 'alex@n8n.io',
					firstName: 'Alex',
					lastName: 'Johnson',
					role: { slug: 'editor' },
				},
				workflow: mock<IWorkflowDb>({ id: 'wf101', name: 'Updated Workflow' }),
				publicApi: false,
				// settingsChanged is not included when no settings changed
			};

			eventService.emit('workflow-saved', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.updated',
				payload: {
					userId: '789',
					_email: 'alex@n8n.io',
					_firstName: 'Alex',
					_lastName: 'Johnson',
					globalRole: 'editor',
					workflowId: 'wf101',
					workflowName: 'Updated Workflow',
				},
			});
		});

		it('should log on `workflow-pre-execute` event', () => {
			const workflow = mock<IWorkflowBase>({
				id: 'wf202',
				name: 'Test Workflow',
				active: true,
				activeVersionId: 'some-version-id',
				nodes: [],
				connections: {},
				staticData: undefined,
				settings: {},
			});

			const event: RelayEventMap['workflow-pre-execute'] = {
				executionId: 'exec123',
				data: workflow,
				mode: 'trigger',
				projectId: 'proj-123',
				projectName: 'Test Project',
			};

			eventService.emit('workflow-pre-execute', event);

			expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
				eventName: 'n8n.workflow.started',
				payload: {
					executionId: 'exec123',
					userId: undefined,
					workflowId: 'wf202',
					isManual: false,
					mode: 'trigger',
					workflowName: 'Test Workflow',
					projectId: 'proj-123',
					projectName: 'Test Project',
				},
			});
		});

		it('should mark a manual `workflow-pre-execute` event with workflow data as manual', () => {
			const event: RelayEventMap['workflow-pre-execute'] = {
				executionId: 'exec-manual',
				userId: 'user-manual',
				data: mock<IWorkflowBase>({ id: 'wf-manual', name: 'Manual Workflow' }),
				mode: 'manual',
				projectId: 'proj-123',
				projectName: 'Test Project',
			};

			eventService.emit('workflow-pre-execute', event);

			expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
				eventName: 'n8n.workflow.started',
				payload: expect.objectContaining({
					executionId: 'exec-manual',
					userId: 'user-manual',
					workflowId: 'wf-manual',
					workflowName: 'Manual Workflow',
					isManual: true,
					mode: 'manual',
					projectId: 'proj-123',
					projectName: 'Test Project',
				}),
			});
		});

		it('should log on `workflow-post-execute` for successful execution', () => {
			// A plain object: a mock event would grow a key for each field that the relay reads.
			const payload: RelayEventMap['workflow-post-execute'] = {
				executionId: 'some-id',
				userId: 'some-id',
				workflow: mock<IWorkflowBase>({ id: 'some-id', name: 'some-name' }),
				runData: mock<IRun>({
					finished: true,
					status: 'success',
					mode: 'manual',
					data: { resultData: {} },
				} as never),
				projectId: 'proj-456',
				projectName: 'My Project',
			};

			eventService.emit('workflow-post-execute', payload);

			const { runData: _, workflow: __, projectId: ___, projectName: ____, ...rest } = payload;

			expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
				eventName: 'n8n.workflow.success',
				payload: {
					...rest,
					success: true, // same as finished
					isManual: true,
					mode: 'manual',
					workflowName: 'some-name',
					workflowId: 'some-id',
					projectId: 'proj-456',
					projectName: 'My Project',
				},
			});
		});

		it('should log job completion on `workflow-post-execute` for successful job', () => {
			const runData = mock<IRun>({
				finished: true,
				status: 'success',
				mode: 'manual',
				jobId: '12345',
				data: { resultData: {} },
			} as never);

			const event = {
				executionId: 'exec-123',
				userId: 'user-456',
				workflow: mock<IWorkflowBase>({ id: 'wf-789', name: 'Test Workflow' }),
				runData,
			};

			eventService.emit('workflow-post-execute', event);

			expect(eventBus.sendQueueEvent).toHaveBeenCalledWith({
				eventName: 'n8n.queue.job.completed',
				payload: {
					executionId: 'exec-123',
					workflowId: 'wf-789',
					hostId: 'host-xyz',
					jobId: '12345',
				},
			});
		});

		it('should log on `workflow-post-execute` event for failed execution', () => {
			const runData = mock<IRun>({
				status: 'error',
				mode: 'manual',
				finished: false,
				data: {
					resultData: {
						lastNodeExecuted: 'some-node',
						error: {
							node: mock<INode>({ type: 'some-type' }),
							message: 'some-message',
						},
						errorMessage: 'some-message',
					},
				},
			} as never) as unknown as IRun;

			const event = {
				executionId: 'some-id',
				userId: 'some-id',
				workflow: mock<IWorkflowBase>({ id: 'some-id', name: 'some-name' }),
				runData,
				projectId: 'proj-789',
				projectName: 'Failed Project',
			};

			eventService.emit('workflow-post-execute', event);

			const { runData: _, workflow: __, projectId: ___, projectName: ____, ...rest } = event;

			expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
				eventName: 'n8n.workflow.failed',
				payload: {
					...rest,
					success: false, // same as finished
					isManual: true,
					mode: 'manual',
					workflowName: 'some-name',
					workflowId: 'some-id',
					lastNodeExecuted: 'some-node',
					errorNodeType: 'some-type',
					errorMessage: 'some-message',
					projectId: 'proj-789',
					projectName: 'Failed Project',
				},
			});
		});

		describe('agent fields', () => {
			const parentAgentRun: RelatedAgentRun = {
				agentId: 'agent-1',
				projectId: 'proj-1',
				threadId: 'thread-1',
				runId: 'run-1',
				toolCallId: 'call-1',
				userId: 'user-1',
				agentServiceAccountId: 'sa-1',
				delegatingAgentId: 'agent-0',
			};
			const agentFields = {
				agentId: 'agent-1',
				agentServiceAccountId: 'sa-1',
				agentRunId: 'run-1',
				agentRunUserId: 'user-1',
				delegatingAgentId: 'agent-0',
			};
			const toolWorkflow = mock<IWorkflowBase>({ id: 'wf-tool', name: 'Lookup' });

			function successfulRun(mode: IRun['mode'] = 'manual') {
				return mock<IRun>({
					finished: true,
					status: 'success',
					mode,
					data: { resultData: {} },
				} as never);
			}

			function failedRun(mode: IRun['mode'] = 'manual') {
				return mock<IRun>({
					status: 'error',
					mode,
					finished: false,
					data: {
						resultData: {
							lastNodeExecuted: 'Stop and Error',
							error: { node: mock<INode>({ type: 'some-type' }), message: 'some-message' },
						},
					},
				} as never) as unknown as IRun;
			}

			function sentPayload() {
				expect(eventBus.sendWorkflowEvent).toHaveBeenCalledTimes(1);
				return eventBus.sendWorkflowEvent.mock.calls[0][0].payload;
			}

			it('adds the agent fields to `n8n.workflow.started`, without the rest of the marker', () => {
				eventService.emit('workflow-pre-execute', {
					executionId: 'exec-1',
					data: toolWorkflow,
					mode: 'manual',
					parentAgentRun,
				});

				expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
					eventName: 'n8n.workflow.started',
					payload: {
						executionId: 'exec-1',
						userId: undefined,
						workflowId: 'wf-tool',
						isManual: true,
						mode: 'manual',
						workflowName: 'Lookup',
						projectId: undefined,
						projectName: undefined,
						...agentFields,
					},
				});
			});

			it('adds the agent fields to `n8n.workflow.success`, without the rest of the marker', () => {
				eventService.emit('workflow-post-execute', {
					executionId: 'exec-1',
					workflow: toolWorkflow,
					runData: successfulRun(),
					parentAgentRun,
				});

				expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
					eventName: 'n8n.workflow.success',
					payload: {
						executionId: 'exec-1',
						success: true,
						isManual: true,
						mode: 'manual',
						workflowId: 'wf-tool',
						workflowName: 'Lookup',
						projectId: undefined,
						projectName: undefined,
						...agentFields,
					},
				});
			});

			it('adds the agent fields to `n8n.workflow.failed`, next to the error fields', () => {
				eventService.emit('workflow-post-execute', {
					executionId: 'exec-1',
					workflow: toolWorkflow,
					runData: failedRun(),
					parentAgentRun,
				});

				expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
					eventName: 'n8n.workflow.failed',
					payload: {
						executionId: 'exec-1',
						success: false,
						isManual: true,
						mode: 'manual',
						workflowId: 'wf-tool',
						workflowName: 'Lookup',
						projectId: undefined,
						projectName: undefined,
						lastNodeExecuted: 'Stop and Error',
						errorNodeType: 'some-type',
						errorMessage: 'some-message',
						...agentFields,
					},
				});
			});

			it('adds no agent fields when the marker has no service account', () => {
				const { agentServiceAccountId: _, ...markerWithoutAccount } = parentAgentRun;

				eventService.emit('workflow-pre-execute', {
					executionId: 'exec-1',
					data: toolWorkflow,
					mode: 'manual',
					parentAgentRun: markerWithoutAccount,
				});

				expect(sentPayload()).not.toHaveProperty('agentId');
			});

			it('adds no agent fields to the run of a standalone service account', () => {
				eventService.emit('workflow-post-execute', {
					executionId: 'exec-1',
					userId: 'standalone-sa',
					workflow: toolWorkflow,
					runData: successfulRun(),
				});

				const payload = sentPayload();
				expect(payload).toMatchObject({ userId: 'standalone-sa' });
				expect(payload).not.toHaveProperty('agentId');
				expect(payload).not.toHaveProperty('agentServiceAccountId');
			});

			it('adds no agent fields to a retry, which copies the run data of the agent tool run', () => {
				eventService.emit('workflow-pre-execute', {
					executionId: 'exec-2',
					userId: 'standalone-sa',
					data: toolWorkflow,
					mode: 'retry',
					parentAgentRun,
				});
				eventService.emit('workflow-post-execute', {
					executionId: 'exec-2',
					userId: 'standalone-sa',
					workflow: toolWorkflow,
					runData: failedRun('retry'),
					parentAgentRun,
				});

				expect(eventBus.sendWorkflowEvent).toHaveBeenCalledTimes(2);
				for (const [{ payload }] of eventBus.sendWorkflowEvent.mock.calls) {
					expect(payload).toMatchObject({ userId: 'standalone-sa' });
					expect(payload).not.toHaveProperty('agentId');
				}
			});

			it('adds only the ids that the marker has', () => {
				const { userId: _, delegatingAgentId: __, ...marker } = parentAgentRun;

				eventService.emit('workflow-pre-execute', {
					executionId: 'exec-1',
					data: toolWorkflow,
					mode: 'manual',
					parentAgentRun: marker,
				});

				const payload = sentPayload();
				expect(payload).toMatchObject({ agentId: 'agent-1', agentServiceAccountId: 'sa-1' });
				expect(payload).not.toHaveProperty('agentRunUserId');
				expect(payload).not.toHaveProperty('delegatingAgentId');
			});
		});

		it('should redact the error message on `workflow-post-execute` when the workflow policy covers the run', () => {
			const runData = mock<IRun>({
				status: 'error',
				mode: 'manual',
				finished: false,
				data: {
					resultData: {
						lastNodeExecuted: 'some-node',
						error: {
							name: 'NodeApiError',
							httpCode: '500',
							node: mock<INode>({ type: 'some-type' }),
							message: 'secret value',
						},
					},
				},
			} as never) as unknown as IRun;

			eventService.emit('workflow-post-execute', {
				executionId: 'some-id',
				workflow: mock<IWorkflowBase>({
					id: 'some-id',
					name: 'some-name',
					settings: { redactionPolicy: 'all' },
				}),
				runData,
			});

			expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
				eventName: 'n8n.workflow.failed',
				payload: expect.objectContaining({
					lastNodeExecuted: 'some-node',
					errorNodeType: 'some-type',
					errorMessage: ERROR_MESSAGE_REDACTED_MESSAGE,
					errorType: 'NodeApiError',
					errorHttpCode: '500',
				}),
			});
			expect(JSON.stringify(eventBus.sendWorkflowEvent.mock.calls)).not.toContain('secret value');
		});

		it('should redact the error message on `workflow-post-execute` when the run snapshot covers the mode', () => {
			const runData = mock<IRun>({
				status: 'error',
				mode: 'trigger',
				finished: false,
				data: {
					resultData: {
						error: { name: 'NodeOperationError', message: 'secret value' },
					},
					executionData: {
						runtimeData: { redaction: { version: 2, production: true, manual: false } },
					},
				},
			} as never) as unknown as IRun;

			eventService.emit('workflow-post-execute', {
				executionId: 'some-id',
				workflow: mock<IWorkflowBase>({ id: 'some-id', name: 'some-name', settings: {} }),
				runData,
			});

			expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
				eventName: 'n8n.workflow.failed',
				payload: expect.objectContaining({
					errorMessage: ERROR_MESSAGE_REDACTED_MESSAGE,
					errorType: 'NodeOperationError',
				}),
			});
			const [{ payload }] = eventBus.sendWorkflowEvent.mock.calls[0];
			expect(payload).not.toHaveProperty('errorHttpCode');
			expect(JSON.stringify(eventBus.sendWorkflowEvent.mock.calls)).not.toContain('secret value');
		});

		it('should keep the error message on `workflow-post-execute` when the policy does not cover the mode', () => {
			const runData = mock<IRun>({
				status: 'error',
				mode: 'manual',
				finished: false,
				data: {
					resultData: { error: { name: 'NodeOperationError', message: 'visible value' } },
					executionData: {
						runtimeData: { redaction: { version: 2, production: true, manual: false } },
					},
				},
			} as never) as unknown as IRun;

			eventService.emit('workflow-post-execute', {
				executionId: 'some-id',
				workflow: mock<IWorkflowBase>({ id: 'some-id', name: 'some-name', settings: {} }),
				runData,
			});

			expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
				eventName: 'n8n.workflow.failed',
				payload: expect.objectContaining({ errorMessage: 'visible value' }),
			});
			const [{ payload }] = eventBus.sendWorkflowEvent.mock.calls[0];
			expect(payload).not.toHaveProperty('errorType');
		});

		it('should log job failure on `workflow-post-execute` for failed job', () => {
			const runData = mock<IRun>({
				finished: false,
				status: 'error',
				mode: 'manual',
				jobId: '67890',
				data: {
					resultData: {
						lastNodeExecuted: 'some-node',
						error: {
							node: mock<INode>({ type: 'some-type' }),
							message: 'some-message',
						},
						errorMessage: 'some-message',
					},
				},
			} as never) as unknown as IRun;

			const event = {
				executionId: 'exec-456',
				userId: 'user-789',
				workflow: mock<IWorkflowBase>({ id: 'wf-101', name: 'Failed Workflow' }),
				runData,
			};

			eventService.emit('workflow-post-execute', event);

			expect(eventBus.sendQueueEvent).toHaveBeenCalledWith({
				eventName: 'n8n.queue.job.failed',
				payload: {
					executionId: 'exec-456',
					workflowId: 'wf-101',
					hostId: 'host-xyz',
					jobId: '67890',
				},
			});
		});
	});

	describe('sso events', () => {
		it('should log on `sso-settings-updated` event', () => {
			const event: RelayEventMap['sso-settings-updated'] = {
				user: {
					id: '123',
					email: 'owner@example.com',
					firstName: 'Olga',
					lastName: 'Owner',
					role: { slug: 'global:owner' },
				},
				protocol: 'oidc',
				loginEnabled: false,
				fieldsChanged: ['clientSecret', 'loginEnabled'],
				publicApi: true,
			};

			eventService.emit('sso-settings-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.sso.settings.updated',
				payload: {
					userId: '123',
					_email: 'owner@example.com',
					_firstName: 'Olga',
					_lastName: 'Owner',
					globalRole: 'global:owner',
					protocol: 'oidc',
					loginEnabled: false,
					fieldsChanged: ['clientSecret', 'loginEnabled'],
					publicApi: true,
				},
			});
		});
	});

	describe('user events', () => {
		it('should log on `user-updated` event', () => {
			const event: RelayEventMap['user-updated'] = {
				user: {
					id: 'user456',
					email: 'updated@example.com',
					firstName: 'Updated',
					lastName: 'User',
					role: { slug: 'global:member' },
				},
				fieldsChanged: ['firstName', 'lastName', 'password'],
			};

			eventService.emit('user-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.updated',
				payload: {
					userId: 'user456',
					_email: 'updated@example.com',
					_firstName: 'Updated',
					_lastName: 'User',
					globalRole: 'global:member',
					fieldsChanged: ['firstName', 'lastName', 'password'],
				},
			});
		});

		it('should log on `user-deleted` event', () => {
			const event: RelayEventMap['user-deleted'] = {
				user: {
					id: '123',
					email: 'john@n8n.io',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: 'some-role' },
				},
				targetUserOldStatus: 'active',
				targetUserKind: 'person',
				publicApi: false,
				migrationStrategy: 'transfer_data',
				targetUserId: '456',
				migrationUserId: '789',
			};

			eventService.emit('user-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.deleted',
				payload: {
					userId: '123',
					_email: 'john@n8n.io',
					_firstName: 'John',
					_lastName: 'Doe',
					globalRole: 'some-role',
				},
			});
		});

		it('names the system and the deleted user on a `user-deleted` event without a user', () => {
			const event: RelayEventMap['user-deleted'] = {
				user: null,
				source: 'scim',
				targetUserOldStatus: 'active',
				targetUserKind: 'person',
				publicApi: false,
				migrationStrategy: 'delete_data',
				targetUserId: '456',
			};

			eventService.emit('user-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.deleted',
				payload: { userId: null, source: 'scim', targetUserId: '456' },
			});
		});

		it.each([
			['service-account-disabled', 'n8n.audit.service-account.disabled'],
			['service-account-enabled', 'n8n.audit.service-account.enabled'],
			['service-account-deleted', 'n8n.audit.service-account.deleted'],
		] as const)('should log on `%s` event with the admin and the account', (event, eventName) => {
			eventService.emit(event, {
				user: { id: '123', email: 'john@n8n.io', role: { slug: 'global:admin' } },
				serviceAccountId: 'sa-1',
				serviceAccountName: 'Deploy bot',
				loginId: 'login-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName,
				payload: {
					userId: '123',
					_email: 'john@n8n.io',
					globalRole: 'global:admin',
					serviceAccountId: 'sa-1',
					serviceAccountName: 'Deploy bot',
					loginId: 'login-1',
				},
			});
		});

		it.each([
			['service-account-credential-created', 'n8n.audit.service-account.credential.created'],
			['service-account-credential-revoked', 'n8n.audit.service-account.credential.revoked'],
		] as const)(
			'should log on `%s` event with the admin, the account and the credential',
			(event, eventName) => {
				eventService.emit(event, {
					user: { id: '123', email: 'john@n8n.io', role: { slug: 'global:admin' } },
					serviceAccountId: 'sa-1',
					serviceAccountName: 'Deploy bot',
					credentialId: 'cred-1',
					credentialName: 'CI pipeline',
					loginId: 'login-1',
				});

				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName,
					payload: {
						userId: '123',
						_email: 'john@n8n.io',
						globalRole: 'global:admin',
						serviceAccountId: 'sa-1',
						serviceAccountName: 'Deploy bot',
						credentialId: 'cred-1',
						credentialName: 'CI pipeline',
						loginId: 'login-1',
					},
				});
			},
		);

		it('should log on `service-account-updated` event with the changed fields and roles', () => {
			eventService.emit('service-account-updated', {
				user: { id: '123', role: { slug: 'global:owner' } },
				serviceAccountId: 'sa-1',
				serviceAccountName: 'Release bot',
				changedFields: ['name', 'role'],
				previousRole: 'global:member',
				role: 'global:integration',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.service-account.updated',
				payload: {
					userId: '123',
					globalRole: 'global:owner',
					serviceAccountId: 'sa-1',
					serviceAccountName: 'Release bot',
					changedFields: ['name', 'role'],
					previousRole: 'global:member',
					role: 'global:integration',
				},
			});
		});

		it('should not log `user-deleted` for a service account, which has its own event', () => {
			eventService.emit('user-deleted', {
				user: { id: '123', role: { slug: 'global:owner' } },
				publicApi: false,
				targetUserOldStatus: 'active',
				targetUserId: 'sa-1',
				targetUserKind: 'service',
			});

			expect(eventBus.sendAuditEvent).not.toHaveBeenCalled();
		});

		it('should log on `service-account-created` event with the admin and the account', () => {
			eventService.emit('service-account-created', {
				user: {
					id: '123',
					email: 'john@n8n.io',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: 'global:admin' },
				},
				serviceAccountId: 'sa-1',
				serviceAccountName: 'Deploy bot',
				role: 'global:member',
				clientId: 'client-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.service-account.created',
				payload: {
					userId: '123',
					_email: 'john@n8n.io',
					_firstName: 'John',
					_lastName: 'Doe',
					globalRole: 'global:admin',
					serviceAccountId: 'sa-1',
					serviceAccountName: 'Deploy bot',
					role: 'global:member',
					clientId: 'client-1',
				},
			});
		});

		it('should log on `trusted-source-service-account-provisioned` event with the trusted source and no person', () => {
			eventService.emit('trusted-source-service-account-provisioned', {
				serviceAccountId: 'sa-1',
				serviceAccountName: 'Deploy bot',
				role: 'global:member',
				sourceId: 'source-1',
				issuer: 'https://idp.example.com',
				subject: 'client-a@clients',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.service-account.provisioned',
				// No person created the account, so the event names the system as the actor.
				payload: {
					userId: null,
					serviceAccountId: 'sa-1',
					serviceAccountName: 'Deploy bot',
					role: 'global:member',
					sourceId: 'source-1',
					issuer: 'https://idp.example.com',
					subject: 'client-a@clients',
				},
			});
		});

		it('should log on `service-account-login-succeeded` event', () => {
			const event: RelayEventMap['service-account-login-succeeded'] = {
				serviceAccountId: 'sa-1',
				clientId: 'client-1',
				credentialId: 'credential-1',
				loginId: 'login-1',
				loginSourceId: 'n8n-internal',
				resource: 'https://n8n.test/api/v1',
				surface: 'public-api',
				scopes: ['workflow:read'],
				clientIp: '203.0.113.7',
			};

			eventService.emit('service-account-login-succeeded', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.service-account.login.succeeded',
				payload: event,
			});
		});

		it('should log on `service-account-login-failed` event', () => {
			const event: RelayEventMap['service-account-login-failed'] = {
				serviceAccountId: 'sa-1',
				clientId: 'client-1',
				reason: 'wrong-secret',
				clientIp: '203.0.113.7',
			};

			eventService.emit('service-account-login-failed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.service-account.login.failed',
				payload: event,
			});
		});

		it('should log on `agent-service-account-created` event', () => {
			const event: RelayEventMap['agent-service-account-created'] = {
				user: {
					id: '123',
					email: 'john@n8n.io',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: 'some-role' },
				},
				serviceAccountId: 'sa-1',
				agentId: 'agent-1',
				projectId: 'proj-1',
			};

			eventService.emit('agent-service-account-created', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.agent.service-account.created',
				payload: {
					userId: '123',
					_email: 'john@n8n.io',
					_firstName: 'John',
					_lastName: 'Doe',
					globalRole: 'some-role',
					serviceAccountId: 'sa-1',
					agentId: 'agent-1',
					projectId: 'proj-1',
				},
			});
		});

		it('should log on `agent-run-started` event, with the agent account as the user', () => {
			eventService.emit('agent-run-started', {
				serviceAccountId: 'sa-1',
				agentId: 'agent-1',
				projectId: 'proj-1',
				runId: 'run-1',
				executionId: 'exec-1',
				source: 'chat',
				requesterId: 'user-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.agent.run.started',
				payload: {
					userId: 'sa-1',
					serviceAccountId: 'sa-1',
					agentId: 'agent-1',
					projectId: 'proj-1',
					runId: 'run-1',
					executionId: 'exec-1',
					source: 'chat',
					requesterId: 'user-1',
				},
			});
		});

		it('includes the login on an `agent-service-account-created` event of a service account', () => {
			eventService.emit('agent-service-account-created', {
				user: { id: 'user-1' },
				loginId: 'login-1',
				serviceAccountId: 'sa-1',
				agentId: 'agent-1',
				projectId: 'proj-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.agent.service-account.created',
				payload: expect.objectContaining({
					userId: 'user-1',
					loginId: 'login-1',
					serviceAccountId: 'sa-1',
				}),
			});
		});

		it('names the system on an `agent-service-account-created` event without a user', () => {
			eventService.emit('agent-service-account-created', {
				user: null,
				source: 'startup',
				serviceAccountId: 'sa-1',
				agentId: 'agent-1',
				projectId: null,
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.agent.service-account.created',
				payload: {
					userId: null,
					source: 'startup',
					serviceAccountId: 'sa-1',
					agentId: 'agent-1',
					projectId: null,
				},
			});
		});

		it('keeps the user and the source on an `agent-service-account-deleted` event of a project deletion', () => {
			eventService.emit('agent-service-account-deleted', {
				user: { id: 'user-1' },
				source: 'project-deletion',
				serviceAccountId: 'sa-1',
				agentId: 'agent-1',
				projectId: 'proj-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.agent.service-account.deleted',
				payload: expect.objectContaining({
					userId: 'user-1',
					source: 'project-deletion',
					serviceAccountId: 'sa-1',
					agentId: 'agent-1',
					projectId: 'proj-1',
				}),
			});
		});

		it('includes the execution on an `agent-service-account-created` event of a run', () => {
			eventService.emit('agent-service-account-created', {
				user: null,
				source: 'execution',
				executionId: 'exec-1',
				serviceAccountId: 'sa-1',
				agentId: 'agent-1',
				projectId: 'proj-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.agent.service-account.created',
				payload: expect.objectContaining({
					userId: null,
					source: 'execution',
					executionId: 'exec-1',
				}),
			});
		});

		it('names the system on an `agent-service-account-deleted` event without a user', () => {
			eventService.emit('agent-service-account-deleted', {
				user: null,
				source: 'scim',
				serviceAccountId: 'sa-1',
				agentId: 'agent-1',
				projectId: 'proj-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.agent.service-account.deleted',
				payload: {
					userId: null,
					source: 'scim',
					serviceAccountId: 'sa-1',
					agentId: 'agent-1',
					projectId: 'proj-1',
				},
			});
		});

		it('should log on `user-invited` event', () => {
			const event: RelayEventMap['user-invited'] = {
				user: {
					id: 'user101',
					email: 'inviter@example.com',
					firstName: 'Inviter',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				targetUserId: ['newUser123'],
				publicApi: false,
				emailSent: true,
				inviteeRole: 'global:member',
			};

			eventService.emit('user-invited', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.invited',
				payload: {
					userId: 'user101',
					_email: 'inviter@example.com',
					_firstName: 'Inviter',
					_lastName: 'User',
					globalRole: 'global:owner',
					targetUserId: ['newUser123'],
				},
			});
		});

		it('should log on `user-reinvited` event', () => {
			const event: RelayEventMap['user-reinvited'] = {
				user: {
					id: 'user202',
					email: 'reinviter@example.com',
					firstName: 'Reinviter',
					lastName: 'User',
					role: { slug: 'global:admin' },
				},
				targetUserId: ['existingUser456'],
			};

			eventService.emit('user-reinvited', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.reinvited',
				payload: {
					userId: 'user202',
					_email: 'reinviter@example.com',
					_firstName: 'Reinviter',
					_lastName: 'User',
					globalRole: 'global:admin',
					targetUserId: ['existingUser456'],
				},
			});
		});

		it('should log on `user-signed-up` event', () => {
			const event: RelayEventMap['user-signed-up'] = {
				user: {
					id: 'user303',
					email: 'newuser@example.com',
					firstName: 'New',
					lastName: 'User',
					role: { slug: 'global:member' },
				},
				userType: 'email',
				wasDisabledLdapUser: false,
			};

			eventService.emit('user-signed-up', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.signedup',
				payload: {
					userId: 'user303',
					_email: 'newuser@example.com',
					_firstName: 'New',
					_lastName: 'User',
					globalRole: 'global:member',
				},
			});
		});

		it('should log on `user-logged-in` event', () => {
			const event: RelayEventMap['user-logged-in'] = {
				user: {
					id: 'user404',
					email: 'loggedin@example.com',
					firstName: 'Logged',
					lastName: 'In',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				authenticationMethod: 'email',
			};

			eventService.emit('user-logged-in', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.login.success',
				payload: {
					userId: 'user404',
					_email: 'loggedin@example.com',
					_firstName: 'Logged',
					_lastName: 'In',
					globalRole: 'global:owner',
					authenticationMethod: 'email',
				},
			});
		});

		it('should log on `user-logged-out` event', () => {
			const event: RelayEventMap['user-logged-out'] = {
				user: {
					id: 'user405',
					email: 'loggedout@example.com',
					firstName: 'Logged',
					lastName: 'Out',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
			};

			eventService.emit('user-logged-out', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.logout',
				payload: {
					userId: 'user405',
					_email: 'loggedout@example.com',
					_firstName: 'Logged',
					_lastName: 'Out',
					globalRole: 'global:owner',
				},
			});
		});

		it('should log on `user-mfa-enabled` event', () => {
			const event: RelayEventMap['user-mfa-enabled'] = {
				user: {
					id: 'user505',
					email: 'mfauser@example.com',
					firstName: 'MFA',
					lastName: 'User',
					role: { slug: 'global:member' },
				},
			};

			eventService.emit('user-mfa-enabled', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.mfa.enabled',
				payload: {
					userId: 'user505',
					_email: 'mfauser@example.com',
					_firstName: 'MFA',
					_lastName: 'User',
					globalRole: 'global:member',
				},
			});
		});

		it('should log on `user-mfa-disabled` event with mfaCode method', () => {
			const event: RelayEventMap['user-mfa-disabled'] = {
				user: {
					id: 'user606',
					email: 'mfadisable@example.com',
					firstName: 'Disable',
					lastName: 'MFA',
					role: { slug: 'global:member' },
				},
				disableMethod: 'mfaCode',
			};

			eventService.emit('user-mfa-disabled', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.mfa.disabled',
				payload: {
					userId: 'user606',
					_email: 'mfadisable@example.com',
					_firstName: 'Disable',
					_lastName: 'MFA',
					globalRole: 'global:member',
					disableMethod: 'mfaCode',
				},
			});
		});

		it('should log on `user-mfa-disabled` event with recoveryCode method', () => {
			const event: RelayEventMap['user-mfa-disabled'] = {
				user: {
					id: 'user707',
					email: 'recovery@example.com',
					firstName: 'Recovery',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				disableMethod: 'recoveryCode',
			};

			eventService.emit('user-mfa-disabled', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.mfa.disabled',
				payload: {
					userId: 'user707',
					_email: 'recovery@example.com',
					_firstName: 'Recovery',
					_lastName: 'User',
					globalRole: 'global:owner',
					disableMethod: 'recoveryCode',
				},
			});
		});
	});

	describe('click events', () => {
		it('should log on `user-password-reset-request-click` event', () => {
			const event: RelayEventMap['user-password-reset-request-click'] = {
				user: {
					id: 'user101',
					email: 'user101@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: 'global:member' },
				},
			};

			eventService.emit('user-password-reset-request-click', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.reset.requested',
				payload: {
					userId: 'user101',
					_email: 'user101@example.com',
					_firstName: 'John',
					_lastName: 'Doe',
					globalRole: 'global:member',
				},
			});
		});

		it('should log on `user-invite-email-click` event', () => {
			const event: RelayEventMap['user-invite-email-click'] = {
				inviter: {
					id: '123',
					email: 'john@n8n.io',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: 'some-role' },
				},
				invitee: {
					id: '456',
					email: 'jane@n8n.io',
					firstName: 'Jane',
					lastName: 'Doe',
					role: { slug: 'some-other-role' },
				},
			};

			eventService.emit('user-invite-email-click', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.invitation.accepted',
				payload: {
					inviter: {
						userId: '123',
						_email: 'john@n8n.io',
						_firstName: 'John',
						_lastName: 'Doe',
						globalRole: 'some-role',
					},
					invitee: {
						userId: '456',
						_email: 'jane@n8n.io',
						_firstName: 'Jane',
						_lastName: 'Doe',
						globalRole: 'some-other-role',
					},
				},
			});
		});

		it('should log on `user-password-reset-email-click` event', () => {
			const event: RelayEventMap['user-password-reset-email-click'] = {
				user: {
					id: 'user505',
					email: 'resetuser@example.com',
					firstName: 'Reset',
					lastName: 'User',
					role: { slug: 'global:member' },
				},
			};

			eventService.emit('user-password-reset-email-click', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.reset',
				payload: {
					userId: 'user505',
					_email: 'resetuser@example.com',
					_firstName: 'Reset',
					_lastName: 'User',
					globalRole: 'global:member',
				},
			});
		});
	});

	describe('node events', () => {
		it('should log on `node-pre-execute` event', () => {
			const workflow = mock<IWorkflowBase>({
				id: 'wf303',
				name: 'Test Workflow with Nodes',
				active: true,
				activeVersionId: 'some-version-id',
				nodes: [
					{
						id: 'node1',
						name: 'Start Node',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [100, 200],
					},
					{
						id: 'node2',
						name: 'HTTP Request',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 1,
						position: [300, 200],
					},
				],
				connections: {},
				settings: {},
			});

			const event: RelayEventMap['node-pre-execute'] = {
				executionId: 'exec456',
				nodeName: 'HTTP Request',
				workflow,
				nodeId: 'node2',
				nodeType: 'n8n-nodes-base.httpRequest',
			};

			eventService.emit('node-pre-execute', event);

			expect(eventBus.sendNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.node.started',
				payload: {
					executionId: 'exec456',
					nodeName: 'HTTP Request',
					workflowId: 'wf303',
					workflowName: 'Test Workflow with Nodes',
					nodeType: 'n8n-nodes-base.httpRequest',
					nodeId: 'node2',
				},
			});
		});

		it('should log on `node-post-execute` event', () => {
			const workflow = mock<IWorkflowBase>({
				id: 'wf404',
				name: 'Test Workflow with Completed Node',
				active: true,
				activeVersionId: 'some-version-id',
				nodes: [
					{
						id: 'node1',
						name: 'Start Node',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [100, 200],
					},
					{
						id: 'node2',
						name: 'HTTP Response',
						type: 'n8n-nodes-base.httpResponse',
						typeVersion: 1,
						position: [300, 200],
					},
				],
				connections: {},
				settings: {},
			});

			const event: RelayEventMap['node-post-execute'] = {
				executionId: 'exec789',
				nodeName: 'HTTP Response',
				workflow,
				nodeId: 'node2',
				nodeType: 'n8n-nodes-base.httpResponse',
			};

			eventService.emit('node-post-execute', event);

			expect(eventBus.sendNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.node.finished',
				payload: {
					executionId: 'exec789',
					nodeName: 'HTTP Response',
					workflowId: 'wf404',
					workflowName: 'Test Workflow with Completed Node',
					nodeType: 'n8n-nodes-base.httpResponse',
					nodeId: 'node2',
				},
			});
		});
	});

	describe('credentials events', () => {
		it('should log on `credentials-shared` event', () => {
			const event: RelayEventMap['credentials-shared'] = {
				user: {
					id: 'user123',
					email: 'sharer@example.com',
					firstName: 'Alice',
					lastName: 'Sharer',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred789',
				credentialType: 'githubApi',
				userIdSharer: 'user123',
				userIdsShareesAdded: ['user456', 'user789'],
				shareesRemoved: null,
			};

			eventService.emit('credentials-shared', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.credentials.shared',
				payload: {
					userId: 'user123',
					_email: 'sharer@example.com',
					_firstName: 'Alice',
					_lastName: 'Sharer',
					globalRole: 'global:owner',
					credentialId: 'cred789',
					credentialType: 'githubApi',
					userIdSharer: 'user123',
					userIdsShareesAdded: ['user456', 'user789'],
					shareesRemoved: null,
				},
			});
		});

		it('should log on `credentials-created` event with `publicApi` as a boolean', () => {
			const event: RelayEventMap['credentials-created'] = {
				credentialName: 'My GitHub account',
				credentialDescriptionLength: 0,
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialType: 'githubApi',
				credentialId: 'cred456',
				publicApi: 'editor_ui',
				projectId: 'proj789',
				projectType: 'Personal',
			};

			eventService.emit('credentials-created', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.credentials.created',
				payload: {
					userId: 'user123',
					_email: 'user@example.com',
					_firstName: 'Test',
					_lastName: 'User',
					globalRole: 'global:owner',
					credentialType: 'githubApi',
					credentialId: 'cred456',
					publicApi: true,
					projectId: 'proj789',
					projectType: 'Personal',
				},
			});
		});

		it('should log on `credentials-data-read` event', () => {
			const event: RelayEventMap['credentials-data-read'] = {
				user: {
					id: 'user808',
					email: 'reader@example.com',
					firstName: 'Cred',
					lastName: 'Reader',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred808',
				credentialType: 'githubApi',
				publicApi: false,
			};

			eventService.emit('credentials-data-read', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.credentials.data.read',
				payload: {
					userId: 'user808',
					_email: 'reader@example.com',
					_firstName: 'Cred',
					_lastName: 'Reader',
					globalRole: GLOBAL_OWNER_ROLE.slug,
					credentialId: 'cred808',
					credentialType: 'githubApi',
					publicApi: false,
				},
			});
		});

		it('should log on `credentials-list-data-read` event', () => {
			const event: RelayEventMap['credentials-list-data-read'] = {
				user: {
					id: 'user809',
					email: 'reader@example.com',
					firstName: 'Cred',
					lastName: 'Reader',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialIds: ['cred1', 'cred2'],
				credentialCount: 2,
				chunk: 1,
				chunkCount: 1,
				publicApi: false,
			};

			eventService.emit('credentials-list-data-read', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.credentials.list.data.read',
				payload: {
					userId: 'user809',
					_email: 'reader@example.com',
					_firstName: 'Cred',
					_lastName: 'Reader',
					globalRole: GLOBAL_OWNER_ROLE.slug,
					credentialIds: ['cred1', 'cred2'],
					credentialCount: 2,
					chunk: 1,
					chunkCount: 1,
					publicApi: false,
				},
			});
		});

		it('should log on `credentials-deleted` event', () => {
			const event: RelayEventMap['credentials-deleted'] = {
				credentialName: 'Retired token',
				projectId: 'project707',
				user: {
					id: 'user707',
					email: 'creduser@example.com',
					firstName: 'Cred',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred789',
				credentialType: 'githubApi',
			};

			eventService.emit('credentials-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.credentials.deleted',
				payload: {
					userId: 'user707',
					_email: 'creduser@example.com',
					_firstName: 'Cred',
					_lastName: 'User',
					globalRole: 'global:owner',
					credentialId: 'cred789',
					credentialType: 'githubApi',
				},
			});
		});

		it('should log on `credentials-updated` event', () => {
			const event: RelayEventMap['credentials-updated'] = {
				credentialName: 'Rotated token',
				credentialDescriptionLength: 0,
				user: {
					id: 'user808',
					email: 'updatecred@example.com',
					firstName: 'Update',
					lastName: 'Cred',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred101',
				credentialType: 'slackApi',
			};

			eventService.emit('credentials-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.credentials.updated',
				payload: {
					userId: 'user808',
					_email: 'updatecred@example.com',
					_firstName: 'Update',
					_lastName: 'Cred',
					globalRole: 'global:owner',
					credentialId: 'cred101',
					credentialType: 'slackApi',
				},
			});
		});
	});

	describe('variable events', () => {
		it('should log on `variable-created` event with projectId', () => {
			const event: RelayEventMap['variable-created'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				variableId: 'var456',
				variableKey: 'MY_VARIABLE',
				projectId: 'proj789',
			};

			eventService.emit('variable-created', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.variable.created',
				payload: {
					userId: 'user123',
					_email: 'user@example.com',
					_firstName: 'Test',
					_lastName: 'User',
					globalRole: 'global:owner',
					variableId: 'var456',
					variableKey: 'MY_VARIABLE',
					projectId: 'proj789',
				},
			});
		});

		it('should log on `variable-created` event without projectId', () => {
			const event: RelayEventMap['variable-created'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				variableId: 'var456',
				variableKey: 'MY_GLOBAL_VARIABLE',
			};

			eventService.emit('variable-created', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.variable.created',
				payload: {
					userId: 'user123',
					_email: 'user@example.com',
					_firstName: 'Test',
					_lastName: 'User',
					globalRole: 'global:owner',
					variableId: 'var456',
					variableKey: 'MY_GLOBAL_VARIABLE',
				},
			});
		});

		it('should log on `variable-updated` event with projectId', () => {
			const event: RelayEventMap['variable-updated'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: 'global:member' },
				},
				variableId: 'var456',
				variableKey: 'MY_UPDATED_VARIABLE',
				projectId: 'proj789',
			};

			eventService.emit('variable-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.variable.updated',
				payload: {
					userId: 'user123',
					_email: 'user@example.com',
					_firstName: 'Test',
					_lastName: 'User',
					globalRole: 'global:member',
					variableId: 'var456',
					variableKey: 'MY_UPDATED_VARIABLE',
					projectId: 'proj789',
				},
			});
		});

		it('should log on `variable-updated` event without projectId', () => {
			const event: RelayEventMap['variable-updated'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: 'global:member' },
				},
				variableId: 'var456',
				variableKey: 'MY_UPDATED_GLOBAL_VARIABLE',
			};

			eventService.emit('variable-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.variable.updated',
				payload: {
					userId: 'user123',
					_email: 'user@example.com',
					_firstName: 'Test',
					_lastName: 'User',
					globalRole: 'global:member',
					variableId: 'var456',
					variableKey: 'MY_UPDATED_GLOBAL_VARIABLE',
				},
			});
		});

		it('should log on `variable-deleted` event with projectId', () => {
			const event: RelayEventMap['variable-deleted'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				variableId: 'var456',
				variableKey: 'MY_DELETED_VARIABLE',
				projectId: 'proj789',
			};

			eventService.emit('variable-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.variable.deleted',
				payload: {
					userId: 'user123',
					_email: 'user@example.com',
					_firstName: 'Test',
					_lastName: 'User',
					globalRole: 'global:owner',
					variableId: 'var456',
					variableKey: 'MY_DELETED_VARIABLE',
					projectId: 'proj789',
				},
			});
		});

		it('should log on `variable-deleted` event without projectId', () => {
			const event: RelayEventMap['variable-deleted'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				variableId: 'var456',
				variableKey: 'MY_DELETED_GLOBAL_VARIABLE',
			};

			eventService.emit('variable-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.variable.deleted',
				payload: {
					userId: 'user123',
					_email: 'user@example.com',
					_firstName: 'Test',
					_lastName: 'User',
					globalRole: 'global:owner',
					variableId: 'var456',
					variableKey: 'MY_DELETED_GLOBAL_VARIABLE',
				},
			});
		});
	});

	describe('Secret events', () => {
		it('should log on `external-secrets-provider-settings-saved`', () => {
			const event: RelayEventMap['external-secrets-provider-settings-saved'] = {
				userId: 'user123',
				vaultType: 'aws',
				isValid: true,
				isNew: false,
			};

			eventService.emit('external-secrets-provider-settings-saved', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.external-secrets.provider.settings.saved',
				payload: {
					userId: 'user123',
					vaultType: 'aws',
					isValid: true,
					isNew: false,
				},
			});
		});

		it('should log on `external-secrets-provider-reloaded`', () => {
			const event: RelayEventMap['external-secrets-provider-reloaded'] = {
				vaultType: 'aws',
			};

			eventService.emit('external-secrets-provider-reloaded', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.external-secrets.provider.reloaded',
				payload: {
					vaultType: 'aws',
				},
			});
		});

		it('should log on `external-secrets-connection-created`', () => {
			const event: RelayEventMap['external-secrets-connection-created'] = {
				userId: 'user123',
				providerKey: 'my-aws',
				vaultType: 'awsSecretsManager',
				projects: [
					{ id: 'proj1', name: 'Project 1' },
					{ id: 'proj2', name: 'Project 2' },
				],
			};

			eventService.emit('external-secrets-connection-created', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.external-secrets.connection.created',
				payload: event,
			});
		});

		it('should log on `external-secrets-connection-updated`', () => {
			const event: RelayEventMap['external-secrets-connection-updated'] = {
				userId: 'user123',
				providerKey: 'my-aws',
				vaultType: 'awsSecretsManager',
				projects: [{ id: 'proj1', name: 'Project 1' }],
			};

			eventService.emit('external-secrets-connection-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.external-secrets.connection.updated',
				payload: event,
			});
		});

		it('should log on `external-secrets-connection-deleted`', () => {
			const event: RelayEventMap['external-secrets-connection-deleted'] = {
				userId: 'user123',
				providerKey: 'my-aws',
				vaultType: 'awsSecretsManager',
				projects: [
					{ id: 'proj1', name: 'Project 1' },
					{ id: 'proj2', name: 'Project 2' },
				],
			};

			eventService.emit('external-secrets-connection-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.external-secrets.connection.deleted',
				payload: event,
			});
		});

		it('should log on `external-secrets-connection-tested`', () => {
			const event: RelayEventMap['external-secrets-connection-tested'] = {
				userId: 'user123',
				providerKey: 'my-aws',
				vaultType: 'awsSecretsManager',
				projects: [{ id: 'proj1', name: 'Project 1' }],
				isValid: true,
			};

			eventService.emit('external-secrets-connection-tested', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.external-secrets.connection.tested',
				payload: event,
			});
		});

		it('should log on `external-secrets-connection-tested` with error', () => {
			const event: RelayEventMap['external-secrets-connection-tested'] = {
				userId: 'user123',
				providerKey: 'my-aws',
				vaultType: 'awsSecretsManager',
				projects: [{ id: 'proj1', name: 'Project 1' }],
				isValid: false,
				errorMessage: 'Invalid credentials',
			};

			eventService.emit('external-secrets-connection-tested', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.external-secrets.connection.tested',
				payload: event,
			});
		});

		it('should log on `external-secrets-connection-reloaded`', () => {
			const event: RelayEventMap['external-secrets-connection-reloaded'] = {
				userId: 'user123',
				providerKey: 'my-aws',
				vaultType: 'awsSecretsManager',
				projects: [
					{ id: 'proj1', name: 'Project 1' },
					{ id: 'proj2', name: 'Project 2' },
				],
			};

			eventService.emit('external-secrets-connection-reloaded', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.external-secrets.connection.reloaded',
				payload: event,
			});
		});
	});

	describe('auth events', () => {
		it('should log on `user-login-failed` event', () => {
			const event: RelayEventMap['user-login-failed'] = {
				userEmail: 'user@example.com',
				authenticationMethod: 'email',
				reason: 'Invalid password',
				reasonCode: 'wrong_credentials',
			};

			eventService.emit('user-login-failed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.login.failed',
				payload: {
					userEmail: 'user@example.com',
					authenticationMethod: 'email',
					reason: 'Invalid password',
					reasonCode: 'wrong_credentials',
				},
			});
		});

		it('should log on `user-login-email-conflict` event', () => {
			const event: RelayEventMap['user-login-email-conflict'] = {
				user: {
					id: 'user404',
					email: 'linked@example.com',
					firstName: 'Linked',
					lastName: 'User',
					role: { slug: 'global:member' },
				},
				authenticationMethod: 'saml',
				assertedEmail: 'asserted@example.com',
			};

			eventService.emit('user-login-email-conflict', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.login.emailConflict',
				payload: {
					userId: 'user404',
					_email: 'linked@example.com',
					_firstName: 'Linked',
					_lastName: 'User',
					globalRole: 'global:member',
					authenticationMethod: 'saml',
					_assertedEmail: 'asserted@example.com',
				},
			});
		});

		it('should log on `auth-request-rejected` event with the user the credential resolved to', () => {
			const event: RelayEventMap['auth-request-rejected'] = {
				user: {
					id: 'user505',
					email: 'member@example.com',
					firstName: 'Mia',
					lastName: 'Member',
					role: { slug: 'global:member' },
				},
				apiKeyId: 'key-1',
				method: 'GET',
				endpoint: '/v1/workflows/:id',
				reason: 'scope',
				statusCode: 403,
			};

			eventService.emit('auth-request-rejected', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.auth.request.rejected',
				payload: {
					userId: 'user505',
					_email: 'member@example.com',
					_firstName: 'Mia',
					_lastName: 'Member',
					globalRole: 'global:member',
					apiKeyId: 'key-1',
					method: 'GET',
					endpoint: '/v1/workflows/:id',
					reason: 'scope',
					statusCode: 403,
				},
			});
		});

		it('should read the user fields when the gate only had the user id', async () => {
			userRepository.findByIdWithRole.mockResolvedValue(
				Object.assign(new Person(), {
					id: 'user505',
					email: 'member@example.com',
					firstName: 'Mia',
					lastName: 'Member',
					role: { slug: 'global:member' },
				}),
			);

			eventService.emit('auth-request-rejected', {
				user: { id: 'user505' },
				method: 'GET',
				endpoint: '/rest/settings',
				reason: 'session_expired',
				statusCode: 401,
			});

			await vi.waitFor(() =>
				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: 'n8n.audit.auth.request.rejected',
					payload: {
						userId: 'user505',
						_email: 'member@example.com',
						_firstName: 'Mia',
						_lastName: 'Member',
						globalRole: 'global:member',
						userKind: 'person',
						method: 'GET',
						endpoint: '/rest/settings',
						reason: 'session_expired',
						statusCode: 401,
					},
				}),
			);
			expect(userRepository.findByIdWithRole).toHaveBeenCalledWith('user505');
		});

		it('should read the kind and the name when the user id belongs to a service account', async () => {
			userRepository.findByIdWithRole.mockResolvedValue(
				Object.assign(new ServiceAccount(), {
					id: 'sa-1',
					details: Object.assign(new ServiceAccountDetails(), { name: 'Deploy bot' }),
					role: { slug: 'global:member' },
				}),
			);

			eventService.emit('auth-request-rejected', {
				user: { id: 'sa-1' },
				method: 'GET',
				endpoint: '/rest/settings',
				reason: 'session_expired',
				statusCode: 401,
			});

			await vi.waitFor(() =>
				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: 'n8n.audit.auth.request.rejected',
					payload: {
						userId: 'sa-1',
						_firstName: 'Deploy bot',
						globalRole: 'global:member',
						userKind: 'service',
						method: 'GET',
						endpoint: '/rest/settings',
						reason: 'session_expired',
						statusCode: 401,
					},
				}),
			);
		});

		it('should name the login on `auth-request-rejected` when the event has the user fields', () => {
			eventService.emit('auth-request-rejected', {
				user: {
					id: 'user505',
					email: 'member@example.com',
					firstName: 'Mia',
					lastName: 'Member',
					role: { slug: 'global:member' },
				},
				loginId: 'token-1',
				method: 'GET',
				endpoint: '/v1/workflows/:id',
				reason: 'scope',
				statusCode: 403,
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.auth.request.rejected',
				payload: expect.objectContaining({ userId: 'user505', loginId: 'token-1' }),
			});
		});

		it('should name the login on `auth-request-rejected` when the gate only had the user id', async () => {
			userRepository.findByIdWithRole.mockResolvedValue(
				mock<Person>({ id: 'user505', role: { slug: 'global:member' } }),
			);

			eventService.emit('auth-request-rejected', {
				user: { id: 'user505' },
				loginId: 'token-1',
				method: 'GET',
				endpoint: '/v1/workflows/:id',
				reason: 'scope',
				statusCode: 403,
			});

			await vi.waitFor(() =>
				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: 'n8n.audit.auth.request.rejected',
					payload: expect.objectContaining({ userId: 'user505', loginId: 'token-1' }),
				}),
			);
		});

		it('should log on `auth-request-rejected` event without a user', () => {
			eventService.emit('auth-request-rejected', {
				method: 'POST',
				endpoint: '/v1/workflows',
				reason: 'api_key_invalid',
				statusCode: 401,
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.auth.request.rejected',
				payload: {
					userId: null,
					method: 'POST',
					endpoint: '/v1/workflows',
					reason: 'api_key_invalid',
					statusCode: 401,
				},
			});
		});
	});

	describe('community package events', () => {
		it('should log on `community-package-updated` event', () => {
			const event: RelayEventMap['community-package-updated'] = {
				user: {
					id: 'user202',
					email: 'packageupdater@example.com',
					firstName: 'Package',
					lastName: 'Updater',
					role: { slug: 'global:admin' },
				},
				packageName: 'n8n-nodes-awesome-package',
				packageVersionCurrent: '1.0.0',
				packageVersionNew: '1.1.0',
				packageNodeNames: ['AwesomeNode1', 'AwesomeNode2'],
				packageAuthor: 'Jane Doe',
				packageAuthorEmail: 'jane@example.com',
			};

			eventService.emit('community-package-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.package.updated',
				payload: {
					userId: 'user202',
					_email: 'packageupdater@example.com',
					_firstName: 'Package',
					_lastName: 'Updater',
					globalRole: 'global:admin',
					packageName: 'n8n-nodes-awesome-package',
					packageVersionCurrent: '1.0.0',
					packageVersionNew: '1.1.0',
					packageNodeNames: ['AwesomeNode1', 'AwesomeNode2'],
					packageAuthor: 'Jane Doe',
					packageAuthorEmail: 'jane@example.com',
				},
			});
		});

		it('should log on `community-package-installed` event', () => {
			const event: RelayEventMap['community-package-installed'] = {
				user: {
					id: 'user789',
					email: 'admin@example.com',
					firstName: 'Admin',
					lastName: 'User',
					role: { slug: 'global:admin' },
				},
				inputString: 'n8n-nodes-custom-package',
				packageName: 'n8n-nodes-custom-package',
				success: true,
				packageVersion: '1.0.0',
				packageNodeNames: ['CustomNode1', 'CustomNode2'],
				packageAuthor: 'John Doe',
				packageAuthorEmail: 'john@example.com',
			};

			eventService.emit('community-package-installed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.package.installed',
				payload: {
					userId: 'user789',
					_email: 'admin@example.com',
					_firstName: 'Admin',
					_lastName: 'User',
					globalRole: 'global:admin',
					inputString: 'n8n-nodes-custom-package',
					packageName: 'n8n-nodes-custom-package',
					success: true,
					packageVersion: '1.0.0',
					packageNodeNames: ['CustomNode1', 'CustomNode2'],
					packageAuthor: 'John Doe',
					packageAuthorEmail: 'john@example.com',
				},
			});
		});

		it('should log on `community-package-deleted` event', () => {
			const event: RelayEventMap['community-package-deleted'] = {
				user: {
					id: 'user909',
					email: 'packagedeleter@example.com',
					firstName: 'Package',
					lastName: 'Deleter',
					role: { slug: 'global:admin' },
				},
				packageName: 'n8n-nodes-awesome-package',
				packageVersion: '1.0.0',
				packageNodeNames: ['AwesomeNode1', 'AwesomeNode2'],
				packageAuthor: 'John Doe',
				packageAuthorEmail: 'john@example.com',
			};

			eventService.emit('community-package-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.package.deleted',
				payload: {
					userId: 'user909',
					_email: 'packagedeleter@example.com',
					_firstName: 'Package',
					_lastName: 'Deleter',
					globalRole: 'global:admin',
					packageName: 'n8n-nodes-awesome-package',
					packageVersion: '1.0.0',
					packageNodeNames: ['AwesomeNode1', 'AwesomeNode2'],
					packageAuthor: 'John Doe',
					packageAuthorEmail: 'john@example.com',
				},
			});
		});
	});

	describe('email events', () => {
		it('should log on `email-failed` event', () => {
			const event: RelayEventMap['email-failed'] = {
				user: {
					id: 'user789',
					email: 'recipient@example.com',
					firstName: 'Failed',
					lastName: 'Recipient',
					role: { slug: 'global:member' },
				},
				messageType: 'New user invite',
				publicApi: false,
			};

			eventService.emit('email-failed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.email.failed',
				payload: {
					userId: 'user789',
					_email: 'recipient@example.com',
					_firstName: 'Failed',
					_lastName: 'Recipient',
					globalRole: 'global:member',
					messageType: 'New user invite',
				},
			});
		});
	});

	describe('public API events', () => {
		it('should log on `public-api-key-created` event', () => {
			const event: RelayEventMap['public-api-key-created'] = {
				user: {
					id: 'user101',
					email: 'apiuser@example.com',
					firstName: 'API',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				publicApi: false,
			};

			eventService.emit('public-api-key-created', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.api.created',
				payload: {
					userId: 'user101',
					_email: 'apiuser@example.com',
					_firstName: 'API',
					_lastName: 'User',
					globalRole: 'global:owner',
				},
			});
		});

		it('should log on `public-api-key-deleted` event when the user deletes their own key', () => {
			const event: RelayEventMap['public-api-key-deleted'] = {
				user: {
					id: 'user606',
					email: 'apiuser@example.com',
					firstName: 'API',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				publicApi: false,
				isOwn: true,
			};

			eventService.emit('public-api-key-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.api.deleted',
				payload: {
					userId: 'user606',
					_email: 'apiuser@example.com',
					_firstName: 'API',
					_lastName: 'User',
					globalRole: 'global:owner',
					is_own: true,
				},
			});
		});

		it('should log `is_own: false` on `public-api-key-deleted` event when an admin revokes another user’s key', () => {
			const event: RelayEventMap['public-api-key-deleted'] = {
				user: {
					id: 'admin-1',
					email: 'admin@example.com',
					firstName: 'Admin',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				publicApi: false,
				isOwn: false,
			};

			eventService.emit('public-api-key-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.api.deleted',
				payload: {
					userId: 'admin-1',
					_email: 'admin@example.com',
					_firstName: 'Admin',
					_lastName: 'User',
					globalRole: 'global:owner',
					is_own: false,
				},
			});
		});
	});

	describe('execution events', () => {
		it('should log on `execution-started-during-bootup` event', () => {
			const event: RelayEventMap['execution-started-during-bootup'] = {
				executionId: 'exec101010',
			};

			eventService.emit('execution-started-during-bootup', event);

			expect(eventBus.sendExecutionEvent).toHaveBeenCalledWith({
				eventName: 'n8n.execution.started-during-bootup',
				payload: {
					executionId: 'exec101010',
				},
			});
		});

		it('should log on `execution-throttled` event', () => {
			const event: RelayEventMap['execution-throttled'] = {
				executionId: 'exec123456',
				type: 'production',
			};

			eventService.emit('execution-throttled', event);

			expect(eventBus.sendExecutionEvent).toHaveBeenCalledWith({
				eventName: 'n8n.execution.throttled',
				payload: {
					executionId: 'exec123456',
					type: 'production',
				},
			});
		});

		it.each(['manual', 'timeout', 'shutdown'] as const)(
			'should log on `execution-cancelled` event with %s reason',
			(reason) => {
				const event: RelayEventMap['execution-cancelled'] = {
					executionId: 'exec-cancelled-123',
					workflowId: 'wf-456',
					workflowName: 'Cancelled Workflow',
					reason,
				};

				eventService.emit('execution-cancelled', event);

				expect(eventBus.sendWorkflowEvent).toHaveBeenCalledWith({
					eventName: 'n8n.workflow.cancelled',
					payload: {
						executionId: 'exec-cancelled-123',
						workflowId: 'wf-456',
						workflowName: 'Cancelled Workflow',
						reason,
					},
				});
			},
		);

		it('should log on `execution-deleted` event with multiple execution ids', () => {
			const event: RelayEventMap['execution-deleted'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: 'global:owner' },
				},
				executionIds: ['exec1', 'exec2'],
			};

			eventService.emit('execution-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.execution.deleted',
				payload: {
					userId: 'user123',
					_email: 'user@example.com',
					_firstName: 'Test',
					_lastName: 'User',
					globalRole: 'global:owner',
					executionIds: ['exec1', 'exec2'],
				},
			});
		});

		it('should log on `execution-deleted` event with single execution id', () => {
			const event: RelayEventMap['execution-deleted'] = {
				user: {
					id: 'user789',
					email: 'singledelete@example.com',
					firstName: 'Single',
					lastName: 'Deleter',
					role: { slug: 'global:member' },
				},
				executionIds: ['exec-single'],
			};

			eventService.emit('execution-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.execution.deleted',
				payload: {
					userId: 'user789',
					_email: 'singledelete@example.com',
					_firstName: 'Single',
					_lastName: 'Deleter',
					globalRole: 'global:member',
					executionIds: ['exec-single'],
				},
			});
		});

		it('should log on `execution-deleted` event with empty execution ids array', () => {
			const event: RelayEventMap['execution-deleted'] = {
				user: {
					id: 'user456',
					email: 'bulkdelete@example.com',
					firstName: 'Bulk',
					lastName: 'Deleter',
					role: { slug: 'global:owner' },
				},
				executionIds: [],
			};

			eventService.emit('execution-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.execution.deleted',
				payload: {
					userId: 'user456',
					_email: 'bulkdelete@example.com',
					_firstName: 'Bulk',
					_lastName: 'Deleter',
					globalRole: 'global:owner',
					executionIds: [],
				},
			});
		});

		it('should log on `execution-deleted` event with deleteBefore date filter', () => {
			const deleteBefore = new Date('2024-01-01T00:00:00.000Z');
			const event: RelayEventMap['execution-deleted'] = {
				user: {
					id: 'user999',
					email: 'datefilter@example.com',
					firstName: 'Date',
					lastName: 'Filter',
					role: { slug: 'global:owner' },
				},
				executionIds: [],
				deleteBefore,
			};

			eventService.emit('execution-deleted', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.execution.deleted',
				payload: {
					userId: 'user999',
					_email: 'datefilter@example.com',
					_firstName: 'Date',
					_lastName: 'Filter',
					globalRole: 'global:owner',
					executionIds: [],
					deleteBefore: '2024-01-01T00:00:00.000Z',
				},
			});
		});

		it('should log on `workflow-executed` event for manual user execution', () => {
			const event: RelayEventMap['workflow-executed'] = {
				user: {
					id: 'user789',
					email: 'executor@example.com',
					firstName: 'Manual',
					lastName: 'Executor',
					role: { slug: 'global:member' },
				},
				workflowId: 'wf-manual',
				workflowName: 'Manual Test Workflow',
				executionId: 'exec-manual-123',
				projectId: 'project-manual',
				projectName: 'Manual Project',
				source: 'user-manual',
			};

			eventService.emit('workflow-executed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.executed',
				payload: {
					userId: 'user789',
					_email: 'executor@example.com',
					_firstName: 'Manual',
					_lastName: 'Executor',
					globalRole: 'global:member',
					workflowId: 'wf-manual',
					workflowName: 'Manual Test Workflow',
					executionId: 'exec-manual-123',
					projectId: 'project-manual',
					projectName: 'Manual Project',
					source: 'user-manual',
				},
			});
		});

		it('should log on `execution-waiting` event', () => {
			const event: RelayEventMap['execution-waiting'] = {
				executionId: 'exec-waiting-123',
				workflowId: 'wf-waiting-456',
			};

			eventService.emit('execution-waiting', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.waiting',
				payload: {
					executionId: 'exec-waiting-123',
					workflowId: 'wf-waiting-456',
				},
			});
		});

		it('should log on `execution-resumed` event with resumeSource webhook', () => {
			const responseAt = new Date('2025-06-02T08:00:00.000Z');
			const event: RelayEventMap['execution-resumed'] = {
				executionId: 'exec-resumed-123',
				workflowId: 'wf-resumed-456',
				resumeSource: 'webhook',
				responseAt,
			};

			eventService.emit('execution-resumed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.resumed',
				payload: {
					executionId: 'exec-resumed-123',
					workflowId: 'wf-resumed-456',
					resumeSource: 'webhook',
					responseAt: responseAt.toISOString(),
				},
			});
		});

		it('should log on `workflow-executed` event for retry user execution', () => {
			const event: RelayEventMap['workflow-executed'] = {
				user: {
					id: 'user101',
					email: 'retrier@example.com',
					firstName: 'Retry',
					lastName: 'User',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflowId: 'wf-retry',
				workflowName: 'Retry Test Workflow',
				executionId: 'exec-retry-456',
				projectId: 'project-retry',
				projectName: 'Retry Project',
				source: 'user-retry',
			};

			eventService.emit('workflow-executed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.executed',
				payload: {
					userId: 'user101',
					_email: 'retrier@example.com',
					_firstName: 'Retry',
					_lastName: 'User',
					globalRole: 'global:owner',
					workflowId: 'wf-retry',
					workflowName: 'Retry Test Workflow',
					executionId: 'exec-retry-456',
					projectId: 'project-retry',
					projectName: 'Retry Project',
					source: 'user-retry',
				},
			});
		});

		it('should log on `workflow-executed` event for webhook execution', () => {
			const event: RelayEventMap['workflow-executed'] = {
				workflowId: 'wf-webhook',
				workflowName: 'Webhook Test Workflow',
				executionId: 'exec-webhook-123',
				projectId: 'project-webhook',
				projectName: 'Webhook Project',
				source: 'webhook',
			};

			eventService.emit('workflow-executed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.executed',
				payload: {
					workflowId: 'wf-webhook',
					workflowName: 'Webhook Test Workflow',
					executionId: 'exec-webhook-123',
					projectId: 'project-webhook',
					projectName: 'Webhook Project',
					source: 'webhook',
				},
			});
		});

		it('should log on `workflow-executed` event for trigger execution', () => {
			const event: RelayEventMap['workflow-executed'] = {
				workflowId: 'wf-trigger',
				workflowName: 'Trigger Test Workflow',
				executionId: 'exec-trigger-123',
				projectId: 'project-trigger',
				projectName: 'Trigger Project',
				source: 'trigger',
			};

			eventService.emit('workflow-executed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.executed',
				payload: {
					workflowId: 'wf-trigger',
					workflowName: 'Trigger Test Workflow',
					executionId: 'exec-trigger-123',
					projectId: 'project-trigger',
					projectName: 'Trigger Project',
					source: 'trigger',
				},
			});
		});

		it('should log on `workflow-executed` event for error workflow execution', () => {
			const event: RelayEventMap['workflow-executed'] = {
				workflowId: 'wf-error',
				workflowName: 'Error Test Workflow',
				executionId: 'exec-error-123',
				projectId: 'project-error',
				projectName: 'Error Project',
				source: 'error',
			};

			eventService.emit('workflow-executed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.executed',
				payload: {
					workflowId: 'wf-error',
					workflowName: 'Error Test Workflow',
					executionId: 'exec-error-123',
					projectId: 'project-error',
					projectName: 'Error Project',
					source: 'error',
				},
			});
		});

		it('should log on `workflow-executed` event for CLI execution', () => {
			const event: RelayEventMap['workflow-executed'] = {
				user: {
					id: 'user-cli',
				},
				workflowId: 'wf-cli',
				workflowName: 'CLI Test Workflow',
				executionId: 'exec-cli-123',
				projectId: 'project-cli',
				projectName: 'CLI Project',
				source: 'cli',
			};

			eventService.emit('workflow-executed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.executed',
				payload: {
					userId: 'user-cli',
					workflowId: 'wf-cli',
					workflowName: 'CLI Test Workflow',
					executionId: 'exec-cli-123',
					projectId: 'project-cli',
					projectName: 'CLI Project',
					source: 'cli',
				},
			});
		});

		it('should log on `workflow-executed` event for integrated/subworkflow execution', () => {
			const event: RelayEventMap['workflow-executed'] = {
				user: {
					id: 'user-integrated',
				},
				workflowId: 'wf-integrated',
				workflowName: 'Integrated Test Workflow',
				executionId: 'exec-integrated-123',
				projectId: 'project-integrated',
				projectName: 'Integrated Project',
				source: 'integrated',
			};

			eventService.emit('workflow-executed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.executed',
				payload: {
					userId: 'user-integrated',
					workflowId: 'wf-integrated',
					workflowName: 'Integrated Test Workflow',
					executionId: 'exec-integrated-123',
					projectId: 'project-integrated',
					projectName: 'Integrated Project',
					source: 'integrated',
				},
			});
		});

		it('should log on `workflow-executed` event for evaluation execution', () => {
			const event: RelayEventMap['workflow-executed'] = {
				user: {
					id: 'user-eval',
				},
				workflowId: 'wf-evaluation',
				workflowName: 'Evaluation Test Workflow',
				executionId: 'exec-evaluation-123',
				projectId: 'project-evaluation',
				projectName: 'Evaluation Project',
				source: 'evaluation',
			};

			eventService.emit('workflow-executed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.executed',
				payload: {
					userId: 'user-eval',
					workflowId: 'wf-evaluation',
					workflowName: 'Evaluation Test Workflow',
					executionId: 'exec-evaluation-123',
					projectId: 'project-evaluation',
					projectName: 'Evaluation Project',
					source: 'evaluation',
				},
			});
		});

		it('should log on `workflow-executed` event for chat execution', () => {
			const event: RelayEventMap['workflow-executed'] = {
				user: {
					id: 'user-chat',
				},
				workflowId: 'wf-chat',
				workflowName: 'Chat Test Workflow',
				executionId: 'exec-chat-123',
				projectId: 'project-chat',
				projectName: 'Chat Project',
				source: 'chat',
			};

			eventService.emit('workflow-executed', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.executed',
				payload: {
					userId: 'user-chat',
					workflowId: 'wf-chat',
					workflowName: 'Chat Test Workflow',
					executionId: 'exec-chat-123',
					projectId: 'project-chat',
					projectName: 'Chat Project',
					source: 'chat',
				},
			});
		});
	});

	describe('AI events', () => {
		it('should log on `ai-messages-retrieved-from-memory` event', () => {
			const payload: RelayEventMap['ai-messages-retrieved-from-memory'] = {
				msg: 'Hello, world!',
				executionId: 'exec789',
				nodeName: 'Memory',
				workflowId: 'wf123',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.memory',
			};

			eventService.emit('ai-messages-retrieved-from-memory', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.memory.get.messages',
				payload,
			});
		});

		it('should log on `ai-message-added-to-memory` event', () => {
			const payload: RelayEventMap['ai-message-added-to-memory'] = {
				msg: 'Test',
				executionId: 'exec456',
				nodeName: 'Memory',
				workflowId: 'wf789',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.memory',
			};

			eventService.emit('ai-message-added-to-memory', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.memory.added.message',
				payload,
			});
		});

		it('should log on `ai-output-parsed` event', () => {
			const payload: RelayEventMap['ai-output-parsed'] = {
				msg: 'Test',
				executionId: 'exec123',
				nodeName: 'Output Parser',
				workflowId: 'wf456',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.outputParser',
			};

			eventService.emit('ai-output-parsed', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.output.parser.parsed',
				payload,
			});
		});

		it('should log on `ai-documents-retrieved` event', () => {
			const payload: RelayEventMap['ai-documents-retrieved'] = {
				msg: 'Test',
				executionId: 'exec789',
				nodeName: 'Retriever',
				workflowId: 'wf123',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.retriever',
			};

			eventService.emit('ai-documents-retrieved', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.retriever.get.relevant.documents',
				payload,
			});
		});

		it('should log on `ai-document-embedded` event', () => {
			const payload: RelayEventMap['ai-document-embedded'] = {
				msg: 'Test',
				executionId: 'exec456',
				nodeName: 'Embeddings',
				workflowId: 'wf789',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.embeddings',
			};

			eventService.emit('ai-document-embedded', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.embeddings.embedded.document',
				payload,
			});
		});

		it('should log on `ai-query-embedded` event', () => {
			const payload: RelayEventMap['ai-query-embedded'] = {
				msg: 'Test',
				executionId: 'exec123',
				nodeName: 'Embeddings',
				workflowId: 'wf456',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.embeddings',
			};

			eventService.emit('ai-query-embedded', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.embeddings.embedded.query',
				payload,
			});
		});

		it('should log on `ai-document-processed` event', () => {
			const payload: RelayEventMap['ai-document-processed'] = {
				msg: 'Test',
				executionId: 'exec789',
				nodeName: 'Embeddings',
				workflowId: 'wf789',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.embeddings',
			};

			eventService.emit('ai-document-processed', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.document.processed',
				payload,
			});
		});

		it('should log on `ai-text-split` event', () => {
			const payload: RelayEventMap['ai-text-split'] = {
				msg: 'Test',
				executionId: 'exec456',
				nodeName: 'Text Splitter',
				workflowId: 'wf789',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.textSplitter',
			};

			eventService.emit('ai-text-split', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.text.splitter.split',
				payload,
			});
		});

		it('should log on `ai-tool-called` event', () => {
			const payload: RelayEventMap['ai-tool-called'] = {
				msg: 'Test',
				executionId: 'exec123',
				nodeName: 'Tool',
				workflowId: 'wf456',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.tool',
			};

			eventService.emit('ai-tool-called', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.tool.called',
				payload,
			});
		});

		it('should log on `ai-vector-store-searched` event', () => {
			const payload: RelayEventMap['ai-vector-store-searched'] = {
				msg: 'Test',
				executionId: 'exec789',
				nodeName: 'Vector Store',
				workflowId: 'wf123',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.vectorStore',
			};

			eventService.emit('ai-vector-store-searched', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.vector.store.searched',
				payload,
			});
		});

		it('should log on `ai-llm-generated-output` event', () => {
			const payload: RelayEventMap['ai-llm-generated-output'] = {
				msg: 'Test',
				executionId: 'exec456',
				nodeName: 'OpenAI',
				workflowId: 'wf789',
				workflowName: 'My Workflow',
				nodeType: '@n8n/n8n-nodes-langchain.openAi',
			};

			eventService.emit('ai-llm-generated-output', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.llm.generated',
				payload,
			});
		});

		it('should log on `ai-llm-errored` event', () => {
			const payload: RelayEventMap['ai-llm-errored'] = {
				msg: 'Test',
				executionId: 'exec789',
				nodeName: 'OpenAI',
				workflowId: 'wf123',
				workflowName: 'My Workflow',
				nodeType: '@n8n/n8n-nodes-langchain.openAi',
			};

			eventService.emit('ai-llm-errored', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.llm.error',
				payload,
			});
		});

		it('should log on `ai-vector-store-populated` event', () => {
			const payload: RelayEventMap['ai-vector-store-populated'] = {
				msg: 'Test',
				executionId: 'exec456',
				nodeName: 'Vector Store',
				workflowId: 'wf789',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.vectorStore',
			};

			eventService.emit('ai-vector-store-populated', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.vector.store.populated',
				payload,
			});
		});

		it('should log on `ai-vector-store-updated` event', () => {
			const payload: RelayEventMap['ai-vector-store-updated'] = {
				msg: 'Test',
				executionId: 'exec789',
				nodeName: 'Vector Store',
				workflowId: 'wf123',
				workflowName: 'My Workflow',
				nodeType: 'n8n-nodes-base.vectorStore',
			};

			eventService.emit('ai-vector-store-updated', payload);

			expect(eventBus.sendAiNodeEvent).toHaveBeenCalledWith({
				eventName: 'n8n.ai.vector.store.updated',
				payload,
			});
		});
	});

	describe('runner events', () => {
		it('should log on `runner-task-requested` event', () => {
			const event: RelayEventMap['runner-task-requested'] = {
				taskId: 't-1',
				nodeId: 'n-2',
				executionId: 'e-3',
				workflowId: 'w-4',
			};

			eventService.emit('runner-task-requested', event);

			expect(eventBus.sendRunnerEvent).toHaveBeenCalledWith({
				eventName: 'n8n.runner.task.requested',
				payload: {
					taskId: 't-1',
					nodeId: 'n-2',
					executionId: 'e-3',
					workflowId: 'w-4',
				},
			});
		});

		it('should log on `runner-response-received` event', () => {
			const event: RelayEventMap['runner-response-received'] = {
				taskId: 't-1',
				nodeId: 'n-2',
				executionId: 'e-3',
				workflowId: 'w-4',
			};

			eventService.emit('runner-response-received', event);

			expect(eventBus.sendRunnerEvent).toHaveBeenCalledWith({
				eventName: 'n8n.runner.response.received',
				payload: {
					taskId: 't-1',
					nodeId: 'n-2',
					executionId: 'e-3',
					workflowId: 'w-4',
				},
			});
		});
	});

	describe('job events', () => {
		it('should log on `job-enqueued` event', () => {
			const event: RelayEventMap['job-enqueued'] = {
				executionId: 'exec-1',
				workflowId: 'wf-2',
				hostId,
				jobId: 'job-4',
			};

			eventService.emit('job-enqueued', event);

			expect(eventBus.sendQueueEvent).toHaveBeenCalledWith({
				eventName: 'n8n.queue.job.enqueued',
				payload: {
					executionId: 'exec-1',
					workflowId: 'wf-2',
					hostId,
					jobId: 'job-4',
				},
			});
		});

		it('should log on `job-dequeued` event', () => {
			const event: RelayEventMap['job-dequeued'] = {
				executionId: 'exec-1',
				workflowId: 'wf-2',
				hostId,
				jobId: 'job-4',
			};

			eventService.emit('job-dequeued', event);

			expect(eventBus.sendQueueEvent).toHaveBeenCalledWith({
				eventName: 'n8n.queue.job.dequeued',
				payload: {
					executionId: 'exec-1',
					workflowId: 'wf-2',
					hostId,
					jobId: 'job-4',
				},
			});
		});

		it('should log on `job-stalled` event', () => {
			const event: RelayEventMap['job-stalled'] = {
				executionId: 'exec-1',
				workflowId: 'wf-2',
				hostId,
				jobId: 'job-4',
			};

			eventService.emit('job-stalled', event);

			expect(eventBus.sendQueueEvent).toHaveBeenCalledWith({
				eventName: 'n8n.queue.job.stalled',
				payload: {
					executionId: 'exec-1',
					workflowId: 'wf-2',
					hostId,
					jobId: 'job-4',
				},
			});
		});
	});

	describe('instance policies events', () => {
		it('should log `personal-publishing-restricted.enabled` when workflow_publishing is disabled', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user123',
					email: 'admin@example.com',
					firstName: 'Admin',
					lastName: 'User',
					role: { slug: 'global:owner' },
				},
				settingName: 'workflow_publishing',
				value: false,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.personal-publishing-restricted.enabled',
				payload: {
					userId: 'user123',
					_email: 'admin@example.com',
					_firstName: 'Admin',
					_lastName: 'User',
					globalRole: 'global:owner',
				},
			});
		});

		it('should log `personal-publishing-restricted.disabled` when workflow_publishing is enabled', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user456',
					email: 'admin2@example.com',
					firstName: 'Another',
					lastName: 'Admin',
					role: { slug: 'global:admin' },
				},
				settingName: 'workflow_publishing',
				value: true,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.personal-publishing-restricted.disabled',
				payload: {
					userId: 'user456',
					_email: 'admin2@example.com',
					_firstName: 'Another',
					_lastName: 'Admin',
					globalRole: 'global:admin',
				},
			});
		});

		it('should log `personal-sharing-restricted.enabled` when workflow_sharing is disabled', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user789',
					email: 'admin3@example.com',
					firstName: 'Third',
					lastName: 'Admin',
					role: { slug: 'global:owner' },
				},
				settingName: 'workflow_sharing',
				value: false,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.personal-sharing-restricted.enabled',
				payload: {
					userId: 'user789',
					_email: 'admin3@example.com',
					_firstName: 'Third',
					_lastName: 'Admin',
					globalRole: 'global:owner',
				},
			});
		});

		it('should log `personal-sharing-restricted.disabled` when workflow_sharing is enabled', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user101',
					email: 'admin4@example.com',
					firstName: 'Fourth',
					lastName: 'Admin',
					role: { slug: 'global:admin' },
				},
				settingName: 'workflow_sharing',
				value: true,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.personal-sharing-restricted.disabled',
				payload: {
					userId: 'user101',
					_email: 'admin4@example.com',
					_firstName: 'Fourth',
					_lastName: 'Admin',
					globalRole: 'global:admin',
				},
			});
		});

		it('should log `2fa-enforcement.enabled` when 2fa_enforcement is enabled', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user202',
					email: 'admin5@example.com',
					firstName: 'Fifth',
					lastName: 'Admin',
					role: { slug: 'global:admin' },
				},
				settingName: '2fa_enforcement',
				value: true,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.2fa-enforcement.enabled',
				payload: {
					userId: 'user202',
					_email: 'admin5@example.com',
					_firstName: 'Fifth',
					_lastName: 'Admin',
					globalRole: 'global:admin',
				},
			});
		});

		it('should log `2fa-enforcement.disabled` when 2fa_enforcement is disabled', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user303',
					email: 'admin6@example.com',
					firstName: 'Sixth',
					lastName: 'Admin',
					role: { slug: 'global:admin' },
				},
				settingName: '2fa_enforcement',
				value: false,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.2fa-enforcement.disabled',
				payload: {
					userId: 'user303',
					_email: 'admin6@example.com',
					_firstName: 'Sixth',
					_lastName: 'Admin',
					globalRole: 'global:admin',
				},
			});
		});

		it('does not emit an audit event for data_redaction_enforcement_floor (telemetry-only; audit is handled by redaction-enforcement-updated)', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user404',
					email: 'admin7@example.com',
					firstName: 'Seventh',
					lastName: 'Admin',
					role: { slug: 'global:admin' },
				},
				settingName: 'data_redaction_enforcement_floor',
				value: 'all',
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).not.toHaveBeenCalled();
		});

		it('should log `workflow-reviews.enabled` when workflow_reviews is turned on', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user505',
					email: 'admin8@example.com',
					firstName: 'Eighth',
					lastName: 'Admin',
					role: { slug: 'global:owner' },
				},
				settingName: 'workflow_reviews',
				value: true,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow-reviews.enabled',
				payload: {
					userId: 'user505',
					_email: 'admin8@example.com',
					_firstName: 'Eighth',
					_lastName: 'Admin',
					globalRole: 'global:owner',
				},
			});
		});

		it('should log `workflow-reviews.disabled` when workflow_reviews is turned off', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user606',
					email: 'admin9@example.com',
					firstName: 'Ninth',
					lastName: 'Admin',
					role: { slug: 'global:admin' },
				},
				settingName: 'workflow_reviews',
				value: false,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow-reviews.disabled',
				payload: {
					userId: 'user606',
					_email: 'admin9@example.com',
					_firstName: 'Ninth',
					_lastName: 'Admin',
					globalRole: 'global:admin',
				},
			});
		});

		it.each([
			[true, 'n8n.audit.workflow-reviews.approval-required.enabled'],
			[false, 'n8n.audit.workflow-reviews.approval-required.disabled'],
		])('should log the approval requirement set to %s as `%s`', (value, eventName) => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user707',
					email: 'admin10@example.com',
					firstName: 'Tenth',
					lastName: 'Admin',
					role: { slug: 'global:owner' },
				},
				settingName: 'workflow_reviews_approval_required',
				value,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName,
				payload: {
					userId: 'user707',
					_email: 'admin10@example.com',
					_firstName: 'Tenth',
					_lastName: 'Admin',
					globalRole: 'global:owner',
				},
			});
		});

		it('should log `public-api-rate-limit.enabled` when public_api_rate_limit is turned on', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user707',
					email: 'admin10@example.com',
					firstName: 'Tenth',
					lastName: 'Admin',
					role: { slug: 'global:owner' },
				},
				settingName: 'public_api_rate_limit',
				value: true,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.public-api-rate-limit.enabled',
				payload: {
					userId: 'user707',
					_email: 'admin10@example.com',
					_firstName: 'Tenth',
					_lastName: 'Admin',
					globalRole: 'global:owner',
				},
			});
		});

		it('should log `public-api-rate-limit.disabled` when public_api_rate_limit is turned off', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: {
					id: 'user707',
					email: 'admin10@example.com',
					firstName: 'Tenth',
					lastName: 'Admin',
					role: { slug: 'global:owner' },
				},
				settingName: 'public_api_rate_limit',
				value: false,
			};

			eventService.emit('instance-policies-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.public-api-rate-limit.disabled',
				payload: {
					userId: 'user707',
					_email: 'admin10@example.com',
					_firstName: 'Tenth',
					_lastName: 'Admin',
					globalRole: 'global:owner',
				},
			});
		});
	});

	describe('policy enforcement events', () => {
		const blocked: RelayEventMap['policy-decision-blocked'] = {
			point: 'workflowSave',
			outcome: 'violation',
			durationMs: 12,
			checkIds: ['node-types'],
			violations: [
				{
					checkId: 'node-types',
					kind: 'node-type-unavailable',
					subject: 'n8n-nodes-base.slack',
					subjectType: null,
					scope: null,
					managedBy: 'admin',
					matchedRuleId: null,
				},
			],
			policyVersions: [{ scope: 'instance', version: 4 }],
			workflowId: 'wf-1',
			workflowName: 'My workflow',
			projectId: 'proj-1',
			actorType: 'user',
			user: {
				id: 'user-1',
				email: 'alice@example.com',
				firstName: 'Alice',
				lastName: 'Admin',
				role: { slug: 'global:admin' },
			},
		};

		it('should log on `policy-decision-blocked` event, with the user redactable', () => {
			eventService.emit('policy-decision-blocked', { ...blocked });

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.policy.decision.blocked',
				payload: {
					userId: 'user-1',
					_email: 'alice@example.com',
					_firstName: 'Alice',
					_lastName: 'Admin',
					globalRole: 'global:admin',
					point: 'workflowSave',
					outcome: 'violation',
					durationMs: 12,
					checkIds: ['node-types'],
					violations: [
						{
							checkId: 'node-types',
							kind: 'node-type-unavailable',
							subject: 'n8n-nodes-base.slack',
							subjectType: null,
							scope: null,
							managedBy: 'admin',
							matchedRuleId: null,
						},
					],
					policyVersions: [{ scope: 'instance', version: 4 }],
					workflowId: 'wf-1',
					workflowName: 'My workflow',
					projectId: 'proj-1',
					actorType: 'user',
				},
			});
		});

		it('should send a null user id and the reason when no user asked for the action', () => {
			eventService.emit('policy-decision-blocked', {
				...blocked,
				point: 'workflowStart',
				outcome: 'checkFailure',
				correlationIds: ['corr-1'],
				policyVersions: undefined,
				actorType: 'system',
				user: null,
				systemReason: 'execution',
				executionId: 'exec-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.policy.decision.blocked',
				payload: expect.objectContaining({
					userId: null,
					actorType: 'system',
					systemReason: 'execution',
					executionId: 'exec-1',
					point: 'workflowStart',
					outcome: 'checkFailure',
					correlationIds: ['corr-1'],
					policyVersions: [],
				}),
			});
		});

		it('should not send an event when a destination credential was blocked', () => {
			eventService.emit('policy-decision-blocked', {
				...blocked,
				point: 'credentialDecrypt',
				actorType: 'system',
				user: null,
				systemReason: 'log-streaming',
			});

			expect(eventBus.sendAuditEvent).not.toHaveBeenCalled();
		});

		it('should read the user fields when the host passed only the user id', async () => {
			userRepository.findByIdWithRole.mockResolvedValue(
				Object.assign(new Person(), {
					id: 'user-1',
					email: 'alice@example.com',
					firstName: 'Alice',
					lastName: 'Admin',
					role: { slug: 'global:admin' },
				}),
			);

			eventService.emit('policy-decision-blocked', { ...blocked, user: { id: 'user-1' } });

			await vi.waitFor(() =>
				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: 'n8n.audit.policy.decision.blocked',
					payload: expect.objectContaining({
						userId: 'user-1',
						_email: 'alice@example.com',
						_firstName: 'Alice',
						_lastName: 'Admin',
						globalRole: 'global:admin',
						userKind: 'person',
					}),
				}),
			);
			expect(userRepository.findByIdWithRole).toHaveBeenCalledWith('user-1');
		});

		it.each([
			['no longer exists', () => userRepository.findByIdWithRole.mockResolvedValue(null)],
			[
				'cannot be read',
				() => userRepository.findByIdWithRole.mockRejectedValue(new Error('db down')),
			],
		])('should still send the event with the user id when the user %s', async (_, arrange) => {
			arrange();

			eventService.emit('policy-decision-blocked', { ...blocked, user: { id: 'user-1' } });

			await vi.waitFor(() =>
				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: 'n8n.audit.policy.decision.blocked',
					payload: expect.objectContaining({ userId: 'user-1', actorType: 'user' }),
				}),
			);
		});

		it('should not read the user when the host passed a full user', () => {
			eventService.emit('policy-decision-blocked', { ...blocked });

			expect(userRepository.findByIdWithRole).not.toHaveBeenCalled();
		});
	});

	describe('workflow review events', () => {
		const reviewer = {
			id: 'user123',
			email: 'reviewer@n8n.io',
			firstName: 'Rita',
			lastName: 'Reviewer',
			role: { slug: 'global:member' },
		};
		const redactedReviewer = {
			userId: 'user123',
			_email: 'reviewer@n8n.io',
			_firstName: 'Rita',
			_lastName: 'Reviewer',
			globalRole: 'global:member',
		};

		it('should log `workflow-review.requested` with the submitted version', () => {
			eventService.emit('workflow-review-requested', {
				user: reviewer,
				workflowReviewRequestId: 'review-1',
				projectId: 'project-1',
				workflowId: 'wf-1',
				workflowVersionId: 'ver-1',
				reviewerCount: 2,
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow-review.requested',
				payload: {
					...redactedReviewer,
					projectId: 'project-1',
					workflowId: 'wf-1',
					versionId: 'ver-1',
					workflowReviewRequestId: 'review-1',
				},
			});
		});

		it('should log `workflow-review.version-updated` with the newly pinned version', () => {
			eventService.emit('workflow-review-version-updated', {
				user: reviewer,
				workflowReviewRequestId: 'review-1',
				workflowId: 'wf-1',
				workflowVersionId: 'ver-2',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow-review.version-updated',
				payload: {
					...redactedReviewer,
					workflowId: 'wf-1',
					versionId: 'ver-2',
					workflowReviewRequestId: 'review-1',
				},
			});
		});

		it('should log `workflow-review.approved` with who was entitled to approve', () => {
			eventService.emit('workflow-review-decided', {
				user: reviewer,
				workflowReviewRequestId: 'review-1',
				workflowId: 'wf-1',
				workflowVersionId: 'ver-1',
				decision: 'approved',
				decidedVia: 'assigned-reviewer',
				reviewCreatedAt: new Date('2026-01-01T10:00:00.000Z'),
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow-review.approved',
				payload: {
					...redactedReviewer,
					workflowId: 'wf-1',
					versionId: 'ver-1',
					workflowReviewRequestId: 'review-1',
					decidedVia: 'assigned-reviewer',
				},
			});
		});

		// A separate name, because SIEM rules key on the event name and cannot filter on payload.
		it('should log `workflow-review.changes-requested` under its own name', () => {
			eventService.emit('workflow-review-decided', {
				user: reviewer,
				workflowReviewRequestId: 'review-1',
				workflowId: 'wf-1',
				workflowVersionId: null,
				decision: 'changes_requested',
				decidedVia: 'admin-override',
				reviewCreatedAt: new Date('2026-01-01T10:00:00.000Z'),
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow-review.changes-requested',
				payload: {
					...redactedReviewer,
					workflowId: 'wf-1',
					versionId: null,
					workflowReviewRequestId: 'review-1',
					decidedVia: 'admin-override',
				},
			});
		});

		it('should log `workflow-review.closed` with what made the workflow unreviewable and who caused it', () => {
			eventService.emit('workflow-review-closed', {
				workflowReviewRequestId: 'review-1',
				cause: { trigger: 'workflow-archived', actorKind: 'user', userId: 'user123' },
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow-review.closed',
				payload: {
					workflowReviewRequestId: 'review-1',
					causeTrigger: 'workflow-archived',
					causeActorKind: 'user',
					causeUserId: 'user123',
				},
			});
		});

		it.each([
			[true, 'n8n.audit.workflow-reviews.project-approval-required.enabled'],
			[false, 'n8n.audit.workflow-reviews.project-approval-required.disabled'],
		])(
			'should log the project approval requirement set to %s as `%s`',
			(requiredByProject, eventName) => {
				eventService.emit('project-workflow-review-settings-updated', {
					user: reviewer,
					projectId: 'project-1',
					requiredByProject,
					requiredByInstance: !requiredByProject,
				});

				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName,
					payload: { ...redactedReviewer, projectId: 'project-1' },
				});
			},
		);

		it.each([
			[
				'Required',
				true,
				'n8n.audit.workflow-reviews.project-approval-required-by-instance.enabled',
			],
			[
				'Not required',
				false,
				'n8n.audit.workflow-reviews.project-approval-required-by-instance.disabled',
			],
		])('should log %s for a project as `%s`', (_option, requiredByInstance, eventName) => {
			eventService.emit('project-workflow-review-required-by-instance-updated', {
				user: reviewer,
				projectId: 'project-1',
				requiredByProject: !requiredByInstance,
				requiredByInstance,
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName,
				payload: { ...redactedReviewer, projectId: 'project-1' },
			});
		});

		it('should log `workflow-review.closed-by-user` with the closer and the reviewed version', () => {
			eventService.emit('workflow-review-closed-by-user', {
				user: reviewer,
				workflowReviewRequestId: 'review-1',
				workflowId: 'wf-1',
				workflowVersionId: 'ver-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow-review.closed-by-user',
				payload: {
					...redactedReviewer,
					workflowId: 'wf-1',
					versionId: 'ver-1',
					workflowReviewRequestId: 'review-1',
				},
			});
		});
	});

	describe('redaction enforcement events', () => {
		it('should log `redaction-enforcement.updated` with redacted user and before/after payload', () => {
			const event: RelayEventMap['redaction-enforcement-updated'] = {
				user: {
					id: 'user404',
					email: 'admin7@example.com',
					firstName: 'Seventh',
					lastName: 'Admin',
					role: { slug: 'global:owner' },
				},
				before: 'off',
				after: 'production',
			};

			eventService.emit('redaction-enforcement-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.redaction-enforcement.updated',
				payload: {
					userId: 'user404',
					_email: 'admin7@example.com',
					_firstName: 'Seventh',
					_lastName: 'Admin',
					globalRole: 'global:owner',
					before: 'off',
					after: 'production',
				},
			});
		});

		it('should log `redaction-enforcement.updated` for downgrade (all -> production)', () => {
			const event: RelayEventMap['redaction-enforcement-updated'] = {
				user: {
					id: 'user404',
					email: 'admin7@example.com',
					firstName: 'Seventh',
					lastName: 'Admin',
					role: { slug: 'global:owner' },
				},
				before: 'all',
				after: 'production',
			};

			eventService.emit('redaction-enforcement-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.redaction-enforcement.updated',
				payload: {
					userId: 'user404',
					_email: 'admin7@example.com',
					_firstName: 'Seventh',
					_lastName: 'Admin',
					globalRole: 'global:owner',
					before: 'all',
					after: 'production',
				},
			});
		});

		it('should log `redaction-enforcement.updated` for upgrade to `all`', () => {
			const event: RelayEventMap['redaction-enforcement-updated'] = {
				user: {
					id: 'user404',
					email: 'admin7@example.com',
					firstName: 'Seventh',
					lastName: 'Admin',
					role: { slug: 'global:owner' },
				},
				before: 'production',
				after: 'all',
			};

			eventService.emit('redaction-enforcement-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.redaction-enforcement.updated',
				payload: {
					userId: 'user404',
					_email: 'admin7@example.com',
					_firstName: 'Seventh',
					_lastName: 'Admin',
					globalRole: 'global:owner',
					before: 'production',
					after: 'all',
				},
			});
		});
	});

	describe('public API rate limit events', () => {
		it('should log `public-api-rate-limit.updated` with redacted user and the changed values', () => {
			const event: RelayEventMap['public-api-rate-limit-updated'] = {
				user: {
					id: 'user404',
					email: 'admin7@example.com',
					firstName: 'Seventh',
					lastName: 'Admin',
					role: { slug: 'global:admin' },
				},
				before: { globalReadLimit: 1200 },
				after: { globalReadLimit: 100 },
			};

			eventService.emit('public-api-rate-limit-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.public-api-rate-limit.updated',
				payload: {
					userId: 'user404',
					_email: 'admin7@example.com',
					_firstName: 'Seventh',
					_lastName: 'Admin',
					globalRole: 'global:admin',
					before: { globalReadLimit: 1200 },
					after: { globalReadLimit: 100 },
				},
			});
		});
	});

	describe('promotion settings events', () => {
		it('should log `promotion-settings.updated` with redacted user and the changed settings', () => {
			const event: RelayEventMap['promotion-settings-updated'] = {
				user: {
					id: 'user405',
					email: 'admin8@example.com',
					firstName: 'Eighth',
					lastName: 'Admin',
					role: { slug: 'global:admin' },
				},
				before: { requireApproval: 'whenConfigured' },
				after: { requireApproval: 'alwaysRequired' },
			};

			eventService.emit('promotion-settings-updated', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.promotion-settings.updated',
				payload: {
					userId: 'user405',
					_email: 'admin8@example.com',
					_firstName: 'Eighth',
					_lastName: 'Admin',
					globalRole: 'global:admin',
					before: { requireApproval: 'whenConfigured' },
					after: { requireApproval: 'alwaysRequired' },
				},
			});
		});
	});

	describe('MCP server events', () => {
		it('sends an audit event when a builder publishes a custom MCP server', () => {
			eventService.emit('mcp-server-published', {
				userId: 'user-1',
				source: 'ui',
				serverId: 'server-1',
				projectId: 'project-1',
				versionNumber: 4,
				capabilityCount: 6,
				changedCapabilityCount: 2,
				firstPublish: false,
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.mcp-server.published',
				payload: {
					userId: 'user-1',
					serverId: 'server-1',
					projectId: 'project-1',
					versionNumber: 4,
					source: 'ui',
				},
			});
		});

		it('sends an audit event when a builder unpublishes a custom MCP server', () => {
			eventService.emit('mcp-server-unpublished', {
				userId: 'user-1',
				source: 'assistant',
				threadId: 'thread-1',
				serverId: 'server-1',
				projectId: 'project-1',
				versionNumber: 4,
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledExactlyOnceWith({
				eventName: 'n8n.audit.mcp-server.unpublished',
				payload: {
					userId: 'user-1',
					serverId: 'server-1',
					projectId: 'project-1',
					versionNumber: 4,
					source: 'assistant',
				},
			});
		});

		it('should log on `mcp-oauth-completed` event', () => {
			const event: RelayEventMap['mcp-oauth-completed'] = {
				userId: 'user-mcp-1',
				clientId: 'client-abc',
				clientName: 'Claude',
			};

			eventService.emit('mcp-oauth-completed', event);

			expect(eventBus.sendMcpEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.mcp.oauth.completed',
				payload: {
					userId: 'user-mcp-1',
					clientId: 'client-abc',
					clientName: 'Claude',
				},
			});
		});

		it('should log on `mcp-tool-called` event with redacted user and target workflow', () => {
			const event: RelayEventMap['mcp-tool-called'] = {
				user: {
					id: 'user-mcp-2',
					email: 'mcp@n8n.io',
					firstName: 'Em',
					lastName: 'Cp',
					role: { slug: 'global:member' },
				},
				toolName: 'execute_workflow',
				workflowId: 'wf-789',
				status: 'success',
				authType: 'oauth',
				clientId: 'client-abc',
				clientName: 'Cursor',
			};

			eventService.emit('mcp-tool-called', event);

			expect(eventBus.sendMcpEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.mcp.tool.called',
				payload: {
					userId: 'user-mcp-2',
					_email: 'mcp@n8n.io',
					_firstName: 'Em',
					_lastName: 'Cp',
					globalRole: 'global:member',
					toolName: 'execute_workflow',
					workflowId: 'wf-789',
					status: 'success',
					errorMessage: undefined,
					authType: 'oauth',
					clientId: 'client-abc',
					clientName: 'Cursor',
				},
			});
		});

		it('should log on `mcp-tool-called` event with error status', () => {
			const event: RelayEventMap['mcp-tool-called'] = {
				user: {
					id: 'user-mcp-3',
					email: 'err@n8n.io',
					firstName: 'Er',
					lastName: 'Ror',
					role: { slug: 'global:member' },
				},
				toolName: 'get_workflow_details',
				status: 'error',
				errorMessage: 'Workflow not found',
				authType: 'api_key',
			};

			eventService.emit('mcp-tool-called', event);

			expect(eventBus.sendMcpEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.mcp.tool.called',
				payload: {
					userId: 'user-mcp-3',
					_email: 'err@n8n.io',
					_firstName: 'Er',
					_lastName: 'Ror',
					globalRole: 'global:member',
					toolName: 'get_workflow_details',
					workflowId: undefined,
					status: 'error',
					errorMessage: 'Workflow not found',
					// An API-key caller has no OAuth client and reports no name
					authType: 'api_key',
					clientId: undefined,
					clientName: undefined,
				},
			});
		});

		it('should log on `mcp-access-updated` event with redacted user', () => {
			const event: RelayEventMap['mcp-access-updated'] = {
				user: {
					id: 'user-mcp-4',
					email: 'owner@n8n.io',
					firstName: 'Own',
					lastName: 'Er',
					role: { slug: 'global:owner' },
				},
				enabled: false,
			};

			eventService.emit('mcp-access-updated', event);

			expect(eventBus.sendMcpEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.mcp.access.updated',
				payload: {
					userId: 'user-mcp-4',
					_email: 'owner@n8n.io',
					_firstName: 'Own',
					_lastName: 'Er',
					globalRole: 'global:owner',
					enabled: false,
				},
			});
		});
	});

	describe('Assistant events', () => {
		const user = {
			id: 'user-1',
			email: 'owner@n8n.io',
			firstName: 'Own',
			lastName: 'Er',
			role: { slug: 'global:owner' },
		};
		const redactedUser = {
			userId: 'user-1',
			_email: 'owner@n8n.io',
			_firstName: 'Own',
			_lastName: 'Er',
			globalRole: 'global:owner',
		};

		it('should log a settings save with the changed values', () => {
			eventService.emit('assistant-admin-settings-saved', {
				user,
				settingsChanged: {
					sandboxEnabled: { from: false, to: true },
					modelCredentialId: { from: 'cred-1', to: 'cred-2' },
				},
				connectionsUpdated: ['model'],
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.assistant.settings.updated',
				payload: {
					...redactedUser,
					settingsChanged: {
						sandboxEnabled: { from: false, to: true },
						modelCredentialId: { from: 'cred-1', to: 'cred-2' },
					},
					connectionsUpdated: ['model'],
				},
			});
		});

		it('should log an approval mode change as a preferences update', () => {
			eventService.emit('assistant-approval-mode-updated', { user, from: 'manual', to: 'auto' });

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.assistant.preferences.updated',
				payload: {
					...redactedUser,
					settingsChanged: { approvalMode: { from: 'manual', to: 'auto' } },
				},
			});
		});

		it.each([
			[true, 'n8n.audit.assistant.approval.granted'],
			[false, 'n8n.audit.assistant.approval.denied'],
		] as const)('should log an approval with approved %s as %s', (approved, eventName) => {
			eventService.emit('assistant-approval-decided', {
				user,
				threadId: 'thread-1',
				runId: 'run-1',
				projectId: 'project-1',
				toolName: 'workflows',
				approved,
				scope: 'session',
				decidedBy: 'user',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName,
				payload: {
					...redactedUser,
					threadId: 'thread-1',
					runId: 'run-1',
					projectId: 'project-1',
					toolName: 'workflows',
					scope: 'session',
					decidedBy: 'user',
				},
			});
		});

		it.each([
			['assistant-thread-created', 'n8n.audit.assistant.thread.created'],
			['assistant-thread-deleted', 'n8n.audit.assistant.thread.deleted'],
		] as const)('should log `%s` as %s', (relayEvent, eventName) => {
			eventService.emit(relayEvent, { user, threadId: 'thread-1', projectId: 'project-1' });

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName,
				payload: { ...redactedUser, threadId: 'thread-1', projectId: 'project-1' },
			});
		});

		it('should log a message without its text', () => {
			const event = {
				user,
				threadId: 'thread-1',
				runId: 'run-1',
				projectId: 'project-1',
				message: 'secret prompt text',
			};
			eventService.emit('assistant-message-sent', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.assistant.message.sent',
				payload: { ...redactedUser, threadId: 'thread-1', runId: 'run-1', projectId: 'project-1' },
			});
			expect(JSON.stringify(eventBus.sendAuditEvent.mock.calls)).not.toContain(
				'secret prompt text',
			);
		});

		it.each([
			['assistant-mcp-connection-created', 'n8n.audit.assistant.mcp-connection.created'],
			['assistant-mcp-connection-deleted', 'n8n.audit.assistant.mcp-connection.deleted'],
		] as const)('should log `%s` as %s', (relayEvent, eventName) => {
			eventService.emit(relayEvent, {
				user,
				connectionId: 'conn-1',
				serverSlug: 'linear',
				credentialId: 'cred-1',
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName,
				payload: {
					...redactedUser,
					connectionId: 'conn-1',
					serverSlug: 'linear',
					credentialId: 'cred-1',
				},
			});
		});

		it('should log `assistant-mcp-connection-updated` with the changed values', () => {
			const settingsChanged = {
				credentialId: { from: 'cred-1', to: 'cred-2' },
				toolPermissions: {
					from: { categories: { read: 'always_allow', write: 'require_approval' } },
					to: { categories: { read: 'always_allow', write: 'always_allow' } },
				},
			};
			eventService.emit('assistant-mcp-connection-updated', {
				user,
				connectionId: 'conn-1',
				serverSlug: 'linear',
				credentialId: 'cred-2',
				settingsChanged,
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.assistant.mcp-connection.updated',
				payload: {
					...redactedUser,
					connectionId: 'conn-1',
					serverSlug: 'linear',
					credentialId: 'cred-2',
					settingsChanged,
				},
			});
		});
	});

	describe('instance reporting events', () => {
		it('should log on instance-report-delivered event', () => {
			eventService.emit('instance-report-delivered');

			expect(eventBus.send).toHaveBeenCalledWith(
				expect.objectContaining({ eventName: 'n8n.instanceReporting.success' }),
			);
		});

		it('should log on instance-report-failed event', () => {
			eventService.emit('instance-report-failed');

			expect(eventBus.send).toHaveBeenCalledWith(
				expect.objectContaining({ eventName: 'n8n.instanceReporting.failed' }),
			);
		});
	});
	describe('provisioning settings events', () => {
		const user = {
			id: 'user-1',
			email: 'owner@n8n.io',
			firstName: 'Own',
			lastName: 'Er',
			role: { slug: 'global:owner' },
		};
		const redactedUser = {
			userId: 'user-1',
			_email: 'owner@n8n.io',
			_firstName: 'Own',
			_lastName: 'Er',
			globalRole: 'global:owner',
		};

		it('should log a provisioning settings save with the state after it', () => {
			eventService.emit('provisioning-settings-updated', {
				user,
				authenticationMethod: 'oidc',
				assignmentMethod: 'instance_role',
				roleMappingMethod: 'idp_rule_mapping',
				instanceRuleCount: 0,
				projectRuleCount: 0,
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.provisioning.settings.updated',
				payload: {
					...redactedUser,
					authenticationMethod: 'oidc',
					assignmentMethod: 'instance_role',
					roleMappingMethod: 'idp_rule_mapping',
					instanceRuleCount: 0,
					projectRuleCount: 0,
				},
			});
		});
	});

	describe('SCIM events', () => {
		const user = {
			id: 'user-1',
			email: 'owner@n8n.io',
			firstName: 'Own',
			lastName: 'Er',
			role: { slug: 'global:owner' },
		};
		const redactedUser = {
			userId: 'user-1',
			_email: 'owner@n8n.io',
			_firstName: 'Own',
			_lastName: 'Er',
			globalRole: 'global:owner',
		};

		it.each([
			['enabled', true, 'n8n.audit.scim.enabled'],
			['disabled', false, 'n8n.audit.scim.disabled'],
			['token_created', true, 'n8n.audit.scim.token.created'],
			['token_rotated', true, 'n8n.audit.scim.token.rotated'],
			['token_revoked', false, 'n8n.audit.scim.token.revoked'],
		] as const)('should log a `%s` SCIM settings change', (change, isActive, auditEventName) => {
			eventService.emit('scim-settings-updated', { user, isActive, change, source: 'user' });

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: auditEventName,
				payload: { ...redactedUser, isActive, source: 'user' },
			});
		});

		it.each(['sso_off', 'startup'] as const)(
			'should log a SCIM turn-off by n8n without a user (%s)',
			(source) => {
				eventService.emit('scim-settings-updated', {
					user: null,
					isActive: false,
					change: 'disabled',
					source,
				});

				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: 'n8n.audit.scim.disabled',
					payload: { userId: null, isActive: false, source },
				});
			},
		);

		it('should log a deprovisioning policy change with both policies', () => {
			const before = {
				onDelete: 'disable',
				dataAction: 'transfer',
				transferProjectId: null,
			} as const;
			const after = { onDelete: 'delete', dataAction: 'delete', transferProjectId: null } as const;

			eventService.emit('scim-deprovisioning-policy-updated', {
				user,
				isActive: true,
				before,
				after,
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.scim.deprovisioning.updated',
				payload: { ...redactedUser, isActive: true, before, after },
			});
		});

		it.each([
			[
				'a 429 of the IP rate limit',
				{ operation: 'list_users', status: 429, reason: 'rate_limited' },
			],
			['a path without a route', { operation: 'other', status: 404, reason: 'not_found' }],
		] as const)('should not log %s', (_, event) => {
			eventService.emit('scim-request-rejected', event);

			expect(eventBus.sendAuditEvent).not.toHaveBeenCalled();
		});

		it('should log each rejected SCIM request', () => {
			const event = { operation: 'create_user', status: 409, reason: 'conflict' } as const;

			eventService.emit('scim-request-rejected', event);
			eventService.emit('scim-request-rejected', event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledTimes(2);
			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.scim.request.rejected',
				payload: { userId: null, ...event },
			});
		});
	});

	describe('trusted source events', () => {
		it.each([
			['created', 'n8n.audit.trusted-source.created'],
			['updated', 'n8n.audit.trusted-source.updated'],
			['login-removed', 'n8n.audit.trusted-source.updated'],
			['deleted', 'n8n.audit.trusted-source.deleted'],
		] as const)(
			'should log an SSO settings change `%s` as `%s` with the origin',
			(change, auditEventName) => {
				eventService.emit('sso-trusted-source-changed', {
					protocol: 'saml',
					origin: 'sso-settings',
					sourceId: 'source-1',
					issuer: 'https://idp.example.com',
					change,
				});

				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: auditEventName,
					payload: {
						sourceId: 'source-1',
						issuer: 'https://idp.example.com',
						origin: 'sso-settings',
						protocol: 'saml',
						ssoLoginChange: change,
					},
				});
			},
		);

		it.each([
			['trusted-source-created', 'n8n.audit.trusted-source.created'],
			['trusted-source-updated', 'n8n.audit.trusted-source.updated'],
			['trusted-source-deleted', 'n8n.audit.trusted-source.deleted'],
		] as const)('should log on `%s` event with redacted user', (eventName, auditEventName) => {
			const event = {
				user: {
					id: 'user-1',
					email: 'owner@n8n.io',
					firstName: 'Own',
					lastName: 'Er',
					role: { slug: 'global:owner' },
				},
				sourceId: 'source-1',
				issuer: 'https://idp.example.com',
			};

			eventService.emit(eventName, event);

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: auditEventName,
				payload: {
					userId: 'user-1',
					_email: 'owner@n8n.io',
					_firstName: 'Own',
					_lastName: 'Er',
					globalRole: 'global:owner',
					sourceId: 'source-1',
					issuer: 'https://idp.example.com',
				},
			});
		});

		it.each([
			['trusted-source-created', 'n8n.audit.trusted-source.created'],
			['trusted-source-updated', 'n8n.audit.trusted-source.updated'],
		] as const)(
			'keeps the config facets of `%s` out of the audit payload',
			(eventName, auditEventName) => {
				eventService.emit(eventName, {
					user: {
						id: 'user-1',
						email: 'owner@n8n.io',
						firstName: 'Own',
						lastName: 'Er',
						role: { slug: 'global:owner' },
					},
					sourceId: 'source-1',
					issuer: 'https://idp.example.com',
					facets: {
						discoveryMode: 'auto',
						clientKind: null,
						surfaces: ['public-api'],
						identitySubject: 'binding',
						linkByEmail: 'verified-only',
						provisionPerson: 'off',
						roleMappingMode: 'off',
					},
				});

				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: auditEventName,
					payload: {
						userId: 'user-1',
						_email: 'owner@n8n.io',
						_firstName: 'Own',
						_lastName: 'Er',
						globalRole: 'global:owner',
						sourceId: 'source-1',
						issuer: 'https://idp.example.com',
					},
				});
			},
		);
	});

	describe('promotion events', () => {
		const user = () => ({
			id: 'user-1',
			email: 'admin@n8n.io',
			firstName: 'Ad',
			lastName: 'Min',
			role: { slug: 'global:admin' },
		});
		const redactedUser = {
			userId: 'user-1',
			_email: 'admin@n8n.io',
			_firstName: 'Ad',
			_lastName: 'Min',
			globalRole: 'global:admin',
		};
		const provider = {
			providerId: 'prov-1',
			providerName: 'GitLab bot',
			providerType: 'gitlab',
			authType: 'token',
			hostBaseUrl: 'https://gitlab.example.com',
		} as const;
		const environment = {
			environmentId: 'env-1',
			environmentName: 'Production',
			providerId: 'prov-1',
			providerName: 'GitLab bot',
			repository: 'acme/workflows',
			direction: 'promote',
			environmentScope: 'instance',
		} as const;
		const projectLink = {
			environmentId: 'env-2',
			environmentName: 'Orders',
			direction: 'promote',
			projectId: 'project-1',
			instanceEnvironmentId: 'env-1',
			commitSha: 'a'.repeat(40),
		} as const;
		const projectUnlink = {
			environmentId: 'env-2',
			environmentName: 'Orders',
			direction: 'promote',
			projectId: 'project-1',
			commitSha: 'b'.repeat(40),
		} as const;

		it('should log provider and environment changes without telemetry-only fields', () => {
			eventService.emit('promotion-provider-created', {
				user: user(),
				...provider,
				outcome: 'success',
				durationMs: 300,
			});
			eventService.emit('promotion-provider-updated', {
				user: user(),
				...provider,
				changedFields: ['auth', 'config'],
				outcome: 'success',
				durationMs: 120,
			});
			eventService.emit('promotion-provider-deleted', { user: user(), ...provider });
			eventService.emit('promotion-environment-created', {
				user: user(),
				...environment,
				providerType: 'gitlab',
				createBranchOnPromotion: true,
			});
			eventService.emit('promotion-environment-updated', {
				user: user(),
				...environment,
				changedFields: ['provider'],
			});
			eventService.emit('promotion-environment-deleted', { user: user(), ...environment });
			eventService.emit('promotion-environment-project-linked', {
				user: user(),
				...projectLink,
			});
			eventService.emit('promotion-environment-project-unlinked', {
				user: user(),
				...projectUnlink,
			});

			expect(vi.mocked(eventBus.sendAuditEvent).mock.calls.map(([event]) => event)).toEqual([
				{
					eventName: 'n8n.audit.promotions.provider.created',
					payload: { ...redactedUser, ...provider },
				},
				{
					eventName: 'n8n.audit.promotions.provider.updated',
					payload: { ...redactedUser, ...provider, changedFields: ['auth', 'config'] },
				},
				{
					eventName: 'n8n.audit.promotions.provider.deleted',
					payload: { ...redactedUser, ...provider },
				},
				{
					eventName: 'n8n.audit.promotions.environment.created',
					payload: { ...redactedUser, ...environment },
				},
				{
					eventName: 'n8n.audit.promotions.environment.updated',
					payload: { ...redactedUser, ...environment, changedFields: ['provider'] },
				},
				{
					eventName: 'n8n.audit.promotions.environment.deleted',
					payload: { ...redactedUser, ...environment },
				},
				{
					eventName: 'n8n.audit.promotions.environment.project-linked',
					payload: { ...redactedUser, ...projectLink },
				},
				{
					eventName: 'n8n.audit.promotions.environment.project-unlinked',
					payload: { ...redactedUser, ...projectUnlink },
				},
			]);
		});

		it('should not log a provider create or update that failed', () => {
			eventService.emit('promotion-provider-created', {
				user: user(),
				providerType: 'gitlab',
				authType: 'token',
				outcome: 'failed',
				failureKind: 'user',
				durationMs: 300,
			});
			eventService.emit('promotion-provider-updated', {
				user: user(),
				providerId: 'prov-1',
				providerType: 'gitlab',
				authType: 'token',
				changedFields: ['auth'],
				outcome: 'failed',
				failureKind: 'user',
				durationMs: 120,
			});

			expect(eventBus.sendAuditEvent).not.toHaveBeenCalled();
		});
	});

	describe('login id on audit events', () => {
		type LoginIdCase = {
			[K in keyof RelayEventMap]: { event: K; auditName: string; payload: RelayEventMap[K] };
		}[keyof RelayEventMap];

		const user = { id: 'sa-1' };

		const itCarriesLoginId = (
			cases: readonly LoginIdCase[],
			sender: 'sendAuditEvent' | 'sendMcpEvent' = 'sendAuditEvent',
		) => {
			it.each(cases)('should include the login id on `$event`', ({ event, auditName, payload }) => {
				eventService.emit(event, { ...payload, loginId: 'login-1' });

				expect(eventBus[sender]).toHaveBeenCalledWith({
					eventName: auditName,
					payload: expect.objectContaining({ loginId: 'login-1' }),
				});
			});

			it.each(cases)(
				'should omit the login id key on `$event` when none is set',
				({ event, payload }) => {
					eventService.emit(event, { ...payload });

					expect(eventBus[sender]).toHaveBeenCalledTimes(1);
					const [{ payload: sent }] = eventBus[sender].mock.calls[0];
					expect(sent).not.toHaveProperty('loginId');
				},
			);
		};

		describe('credentials', () => {
			itCarriesLoginId([
				{
					event: 'credentials-created',
					auditName: 'n8n.audit.user.credentials.created',
					payload: {
						user,
						credentialType: 'githubApi',
						credentialId: 'cred-1',
						credentialName: 'GitHub',
						publicApi: 'other',
					},
				},
				{
					event: 'credentials-updated',
					auditName: 'n8n.audit.user.credentials.updated',
					payload: {
						user,
						credentialType: 'githubApi',
						credentialId: 'cred-1',
						credentialName: 'GitHub',
					},
				},
				{
					event: 'credentials-deleted',
					auditName: 'n8n.audit.user.credentials.deleted',
					payload: {
						user,
						credentialType: 'githubApi',
						credentialId: 'cred-1',
						credentialName: 'GitHub',
						projectId: 'proj-1',
					},
				},
			]);
		});

		describe('variables', () => {
			const variable = { user, variableId: 'var-1', variableKey: 'KEY', projectId: 'proj-1' };

			itCarriesLoginId([
				{ event: 'variable-created', auditName: 'n8n.audit.variable.created', payload: variable },
				{ event: 'variable-updated', auditName: 'n8n.audit.variable.updated', payload: variable },
				{ event: 'variable-deleted', auditName: 'n8n.audit.variable.deleted', payload: variable },
			]);
		});

		describe('users and email', () => {
			itCarriesLoginId([
				{
					event: 'user-deleted',
					auditName: 'n8n.audit.user.deleted',
					payload: {
						user,
						publicApi: 'other',
						targetUserOldStatus: 'active',
						targetUserKind: 'person',
						targetUserId: 'user-2',
					},
				},
				{
					event: 'user-invited',
					auditName: 'n8n.audit.user.invited',
					payload: {
						user,
						targetUserId: ['user-2'],
						publicApi: 'other',
						emailSent: true,
						inviteeRole: 'global:member',
					},
				},
				{
					event: 'email-failed',
					auditName: 'n8n.audit.user.email.failed',
					payload: { user, messageType: 'New user invite', publicApi: 'other' },
				},
			]);
		});

		describe('executions', () => {
			const executed = {
				workflowId: 'wf-1',
				workflowName: 'Test Workflow',
				executionId: 'exec-1',
				projectId: 'proj-1',
				projectName: 'Project',
				source: 'integrated',
			} as const;
			const reveal = {
				user,
				executionId: 'exec-1',
				workflowId: 'wf-1',
				ipAddress: '127.0.0.1',
				userAgent: 'test',
				redactionPolicy: 'all',
			} as const;

			itCarriesLoginId([
				{
					event: 'workflow-executed',
					auditName: 'n8n.audit.workflow.executed',
					payload: { ...executed, user },
				},
				{
					event: 'workflow-executed',
					auditName: 'n8n.audit.workflow.executed',
					payload: executed,
				},
				{
					event: 'execution-data-revealed',
					auditName: 'n8n.audit.execution.data.revealed',
					payload: reveal,
				},
				{
					event: 'execution-data-reveal-failure',
					auditName: 'n8n.audit.execution.data.reveal_failure',
					payload: { ...reveal, rejectionReason: 'denied' },
				},
			]);
		});

		describe('community packages', () => {
			itCarriesLoginId([
				{
					event: 'community-package-installed',
					auditName: 'n8n.audit.package.installed',
					payload: {
						user,
						inputString: 'n8n-nodes-test',
						packageName: 'n8n-nodes-test',
						success: true,
					},
				},
				{
					event: 'community-package-updated',
					auditName: 'n8n.audit.package.updated',
					payload: {
						user,
						packageName: 'n8n-nodes-test',
						packageVersionCurrent: '1.0.0',
						packageVersionNew: '1.1.0',
						packageNodeNames: ['Test'],
					},
				},
				{
					event: 'community-package-deleted',
					auditName: 'n8n.audit.package.deleted',
					payload: {
						user,
						packageName: 'n8n-nodes-test',
						packageVersion: '1.0.0',
						packageNodeNames: ['Test'],
					},
				},
			]);
		});

		describe('promotions', () => {
			const provider = {
				user,
				providerId: 'prov-1',
				providerName: 'GitLab bot',
				providerType: 'gitlab',
				authType: 'token',
			} as const;
			const environment = {
				user,
				environmentId: 'env-1',
				environmentName: 'Production',
				providerId: 'prov-1',
				providerName: 'GitLab bot',
				repository: 'acme/workflows',
				direction: 'promote',
				environmentScope: 'instance',
			} as const;

			itCarriesLoginId([
				{
					event: 'promotion-provider-created',
					auditName: 'n8n.audit.promotions.provider.created',
					payload: { ...provider, outcome: 'success', durationMs: 1 },
				},
				{
					event: 'promotion-provider-updated',
					auditName: 'n8n.audit.promotions.provider.updated',
					payload: { ...provider, changedFields: ['name'], outcome: 'success', durationMs: 1 },
				},
				{
					event: 'promotion-provider-deleted',
					auditName: 'n8n.audit.promotions.provider.deleted',
					payload: provider,
				},
				{
					event: 'promotion-environment-created',
					auditName: 'n8n.audit.promotions.environment.created',
					payload: { ...environment, providerType: 'gitlab' },
				},
				{
					event: 'promotion-environment-updated',
					auditName: 'n8n.audit.promotions.environment.updated',
					payload: { ...environment, changedFields: ['name'] },
				},
				{
					event: 'promotion-environment-deleted',
					auditName: 'n8n.audit.promotions.environment.deleted',
					payload: environment,
				},
				{
					event: 'promotion-environment-project-linked',
					auditName: 'n8n.audit.promotions.environment.project-linked',
					payload: {
						user,
						environmentId: 'env-1',
						environmentName: 'Orders',
						direction: 'apply',
						projectId: 'project-1',
					},
				},
				{
					event: 'promotion-environment-project-unlinked',
					auditName: 'n8n.audit.promotions.environment.project-unlinked',
					payload: {
						user,
						environmentId: 'env-1',
						environmentName: 'Orders',
						direction: 'apply',
						projectId: 'project-1',
					},
				},
			]);
		});

		describe('role mapping', () => {
			itCarriesLoginId([
				{
					event: 'role-mapping-rule-created',
					auditName: 'n8n.audit.role-mapping.rule.created',
					payload: {
						user,
						ruleId: 'rule-1',
						ruleType: 'instance',
						expression: 'true',
						role: 'global:member',
					},
				},
				{
					event: 'role-mapping-rule-updated',
					auditName: 'n8n.audit.role-mapping.rule.updated',
					payload: { user, ruleId: 'rule-1', ruleType: 'instance', patchedFields: ['role'] },
				},
				{
					event: 'role-mapping-rule-deleted',
					auditName: 'n8n.audit.role-mapping.rule.deleted',
					payload: { user, ruleId: 'rule-1', ruleType: 'instance' },
				},
			]);
		});

		describe('type policies', () => {
			const policy = { rules: [], version: 1 };
			const attachments = { attachments: [], version: 1 };

			itCarriesLoginId([
				{
					event: 'node-type-policy-scope-updated',
					auditName: 'n8n.audit.node-type-policy.scope.updated',
					payload: {
						updatedBy: 'sa-1',
						kind: 'node',
						projectId: null,
						scopeId: 'scope-1',
						before: null,
						after: { defaultAction: 'allow', version: 1 },
					},
				},
				{
					event: 'node-type-policy-document-created',
					auditName: 'n8n.audit.node-type-policy.document.created',
					payload: {
						updatedBy: 'sa-1',
						kind: 'node',
						policyId: 'policy-1',
						origin: 'document-api',
						after: policy,
					},
				},
				{
					event: 'node-type-policy-document-updated',
					auditName: 'n8n.audit.node-type-policy.document.updated',
					payload: {
						updatedBy: 'sa-1',
						kind: 'node',
						policyId: 'policy-1',
						origin: 'document-api',
						before: policy,
						after: policy,
					},
				},
				{
					event: 'node-type-policy-document-deleted',
					auditName: 'n8n.audit.node-type-policy.document.deleted',
					payload: { updatedBy: 'sa-1', kind: 'node', policyId: 'policy-1', before: policy },
				},
				{
					event: 'node-type-policy-scope-deleted',
					auditName: 'n8n.audit.node-type-policy.scope.deleted',
					payload: {
						updatedBy: 'sa-1',
						kind: 'node',
						projectId: 'project-1',
						scopeId: 'scope-1',
						before: { defaultAction: 'deny', ...attachments },
					},
				},
				{
					event: 'node-type-policy-attachments-updated',
					auditName: 'n8n.audit.node-type-policy.attachments.updated',
					payload: {
						updatedBy: 'sa-1',
						kind: 'node',
						projectId: null,
						scopeId: 'scope-1',
						before: attachments,
						after: attachments,
					},
				},
			]);

			it('should send the scope, its default action and its attachments on `node-type-policy-scope-deleted`', () => {
				eventService.emit('node-type-policy-scope-deleted', {
					updatedBy: 'user-1',
					kind: 'node-types',
					projectId: 'project-1',
					scopeId: 'scope-1',
					before: {
						defaultAction: 'deny',
						version: 3,
						attachments: [{ policyId: 'policy-1', rules: [], priority: 0, isFloor: false }],
					},
				});

				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: 'n8n.audit.node-type-policy.scope.deleted',
					payload: {
						updatedBy: 'user-1',
						kind: 'node-types',
						projectId: 'project-1',
						scopeId: 'scope-1',
						before: {
							defaultAction: 'deny',
							version: 3,
							attachments: [{ policyId: 'policy-1', rules: [], priority: 0, isFloor: false }],
						},
					},
				});
			});
		});

		describe('execution limits', () => {
			const values = { name: 'Free', periodUnit: 'month', maxExecutions: 10 } as const;
			const updated = {
				action: 'updated',
				policyId: 'policy-1',
				projectId: null,
				scope: null,
				before: values,
				after: { ...values, maxExecutions: 20 },
				updatedBy: 'sa-1',
			} as const;

			itCarriesLoginId([
				{
					event: 'execution-limit-audit-recorded',
					auditName: 'n8n.audit.execution-limit.policy.updated',
					payload: updated,
				},
			]);

			it.each([
				['created', 'n8n.audit.execution-limit.policy.created', null, values],
				['updated', 'n8n.audit.execution-limit.policy.updated', values, values],
				['deleted', 'n8n.audit.execution-limit.policy.deleted', values, null],
				['assigned', 'n8n.audit.execution-limit.policy.assigned', null, values],
				['unassigned', 'n8n.audit.execution-limit.policy.unassigned', values, null],
			] as const)(
				'should send %s as %s with the row as payload',
				(action, eventName, before, after) => {
					const row = {
						action,
						policyId: 'policy-1',
						projectId: 'project-1',
						scope: null,
						before,
						after,
						updatedBy: 'user-1',
					} as RelayEventMap['execution-limit-audit-recorded'];

					eventService.emit('execution-limit-audit-recorded', row);

					expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({ eventName, payload: row });
				},
			);

			it('should send no user for a row that n8n wrote', () => {
				eventService.emit('execution-limit-audit-recorded', { ...updated, updatedBy: null });

				expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
					eventName: 'n8n.audit.execution-limit.policy.updated',
					payload: { ...updated, updatedBy: null },
				});
			});
		});

		describe('settings', () => {
			itCarriesLoginId([
				{
					event: 'instance-policies-updated',
					auditName: 'n8n.audit.2fa-enforcement.enabled',
					payload: { user, settingName: '2fa_enforcement', value: true },
				},
				{
					event: 'redaction-enforcement-updated',
					auditName: 'n8n.audit.redaction-enforcement.updated',
					payload: { user, before: 'off', after: 'production' },
				},
			]);
		});

		describe('packages', () => {
			itCarriesLoginId([
				{
					event: 'n8n-package-imported',
					auditName: 'n8n.audit.n8n-package.import.success',
					payload: {
						user,
						projectIds: ['proj-1'],
						folderId: null,
						workflowIds: ['wf-1'],
						agentIds: [],
						options: mock<RelayEventMap['n8n-package-imported']['options']>(),
						packageSourceId: 'source-1',
						packageVersion: '1',
						credentialIds: { matched: [], created: [], updated: [] },
						counts: mock<RelayEventMap['n8n-package-imported']['counts']>(),
					},
				},
				{
					event: 'n8n-package-exported',
					auditName: 'n8n.audit.n8n-package.export.success',
					payload: {
						user,
						workflowIds: ['wf-1'],
						counts: {
							agents: 0,
							workflows: 1,
							folders: 0,
							credentials: 0,
							dataTables: 0,
							variables: 0,
							tags: 0,
						},
						credentialExportPolicy: 'expressions-and-settings',
						includeArchived: false,
					},
				},
				{
					event: 'n8n-package-import-failed',
					auditName: 'n8n.audit.n8n-package.import.failed',
					payload: { user, reason: 'access-denied', projectId: 'proj-1' },
				},
				{
					event: 'n8n-package-export-failed',
					auditName: 'n8n.audit.n8n-package.export.failed',
					payload: { user, reason: 'access-denied', workflowIds: ['wf-1'] },
				},
			]);
		});

		describe('agents', () => {
			itCarriesLoginId([
				{
					event: 'agent-archived',
					auditName: 'n8n.audit.agent.archived',
					payload: { user, agentId: 'agent-1', projectId: 'proj-1' },
				},
				{
					event: 'agent-unarchived',
					auditName: 'n8n.audit.agent.unarchived',
					payload: { user, agentId: 'agent-1', projectId: 'proj-1' },
				},
				{
					event: 'agent-service-account-deleted',
					auditName: 'n8n.audit.agent.service-account.deleted',
					payload: { user, serviceAccountId: 'sa-1', agentId: 'agent-1', projectId: 'proj-1' },
				},
			]);
		});

		describe('MCP', () => {
			itCarriesLoginId(
				[
					{
						event: 'mcp-tool-called',
						auditName: 'n8n.audit.mcp.tool.called',
						payload: { user, toolName: 'search_workflows', status: 'success' },
					},
				],
				'sendMcpEvent',
			);
		});
	});
	describe('login of a service account', () => {
		// This event repeats a stored row, and that row has no column for the source of a login.
		type EventOfStoredRow = 'execution-limit-audit-recorded';
		type EventWithLogin = Exclude<
			{
				[K in keyof RelayEventMap]: 'loginId' extends keyof RelayEventMap[K] ? K : never;
			}[keyof RelayEventMap],
			EventOfStoredRow
		>;
		type EventWithoutLoginSource = {
			[K in EventWithLogin]: 'loginSourceId' extends keyof RelayEventMap[K] ? never : K;
		}[EventWithLogin];

		// A login id is unique only within its trusted source, so an event must not name one alone.
		// This line compiles only when each event that names a login can also name its source.
		const everyLoginNamesItsSource: [EventWithoutLoginSource] extends [never] ? true : false = true;

		/**
		 * Each event that names a login, with the fields its handler needs beyond the common ones.
		 * The type refuses a missing key, so a new event with a login cannot skip this test.
		 */
		const eventsWithLogin: Record<EventWithLogin, Record<string, unknown>> = {
			'workflow-created': { workflow: { id: 'wf-1', name: 'Deploy' } },
			'n8n-package-imported': {},
			'n8n-package-exported': {},
			'n8n-package-export-failed': {},
			'n8n-package-import-failed': {},
			'workflow-deleted': {},
			'workflow-archived': {},
			'workflow-unarchived': {},
			'workflow-saved': { workflow: { id: 'wf-1', name: 'Deploy' } },
			'workflow-activated': { workflow: { id: 'wf-1', name: 'Deploy' } },
			'workflow-deactivated': { workflow: { id: 'wf-1', name: 'Deploy' } },
			'workflow-executed': {},
			'user-deleted': {},
			'user-invited': {},
			'auth-request-rejected': {},
			'email-failed': {},
			'credentials-created': {},
			'credentials-updated': {},
			'credentials-deleted': {},
			'community-package-installed': {},
			'community-package-updated': {},
			'community-package-deleted': {},
			'execution-data-revealed': {},
			'execution-data-reveal-failure': {},
			'variable-created': {},
			'variable-updated': {},
			'variable-deleted': {},
			'role-mapping-rule-created': {},
			'role-mapping-rule-updated': {},
			'role-mapping-rule-deleted': {},
			'service-account-login-succeeded': {},
			'agent-archived': {},
			'agent-unarchived': {},
			'agent-service-account-created': {},
			'agent-service-account-deleted': {},
			'service-account-created': {},
			'service-account-updated': {},
			'service-account-disabled': {},
			'service-account-enabled': {},
			'service-account-deleted': {},
			'service-account-credential-created': {},
			'service-account-credential-revoked': {},
			'instance-policies-updated': { settingName: 'workflow_publishing', value: true },
			'redaction-enforcement-updated': {},
			'promotion-settings-updated': {},
			'promotion-provider-created': { outcome: 'success' },
			'promotion-environment-created': {},
			'promotion-provider-updated': { outcome: 'success' },
			'promotion-provider-deleted': {},
			'promotion-environment-updated': {},
			'promotion-environment-deleted': {},
			'promotion-environment-project-linked': {},
			'promotion-environment-project-unlinked': {},
			'mcp-tool-called': {},
			'node-type-policy-scope-updated': {},
			'node-type-policy-document-created': { after: { rules: [], version: 2 } },
			'node-type-policy-document-updated': {
				before: { rules: [], version: 1 },
				after: { rules: [], version: 2 },
			},
			'node-type-policy-scope-deleted': {
				before: { defaultAction: 'allow', attachments: [], version: 1 },
			},
			'node-type-policy-document-deleted': { before: { rules: [], version: 1 } },
			'node-type-policy-attachments-updated': {
				before: { attachments: [], version: 1 },
				after: { attachments: [], version: 2 },
			},
		};

		const user = {
			id: 'user-1',
			email: 'bot@example.com',
			firstName: 'Deploy',
			lastName: 'Bot',
			role: { slug: 'global:member' },
		};

		const sendMethods = [
			'sendAuditEvent',
			'sendWorkflowEvent',
			'sendExecutionEvent',
			'sendNodeEvent',
			'sendAiNodeEvent',
			'sendMcpEvent',
		] as const;

		const sentPayloads = () =>
			sendMethods.flatMap((method) =>
				vi.mocked(eventBus[method]).mock.calls.map(([message]) => message.payload),
			);

		it('pairs each login with its source in the event types', () => {
			expect(everyLoginNamesItsSource).toBe(true);
		});

		const names = (field: 'loginId' | 'loginSourceId', value: string) =>
			sentPayloads().some((payload) => payload?.[field] === value);

		it.each(Object.entries(eventsWithLogin))(
			'forwards the login and its source on `%s`',
			async (name, fields) => {
				const event = { user, ...fields, loginId: 'login-1', loginSourceId: 'source-1' };

				eventService.emit(name as EventWithLogin, event as never);

				await vi.waitFor(() => expect(names('loginId', 'login-1')).toBe(true), { timeout: 200 });
				expect(names('loginSourceId', 'source-1')).toBe(true);
			},
		);

		const loginKeys = () =>
			sentPayloads().filter(
				(payload) =>
					Object.hasOwn(payload ?? {}, 'loginId') || Object.hasOwn(payload ?? {}, 'loginSourceId'),
			);

		// A payload must not carry one of the keys with the value `undefined`.
		it.each(Object.entries(eventsWithLogin))(
			'adds no key for the login or its source on `%s` when the event names no login',
			async (name, fields) => {
				eventService.emit(name as EventWithLogin, { user, ...fields } as never);

				await vi.waitFor(() => expect(sentPayloads()).not.toHaveLength(0), { timeout: 200 });
				expect(loginKeys()).toHaveLength(0);
			},
		);

		it('adds no key for the login or its source on `workflow-executed` without a user and without a login', () => {
			eventService.emit('workflow-executed', { workflowId: 'wf-1' } as never);

			expect(sentPayloads()).not.toHaveLength(0);
			expect(loginKeys()).toHaveLength(0);
		});

		// The table sends a user with each event, so it reaches only the handler for a user.
		it('forwards the login and its source on `workflow-executed` without a user', () => {
			const event = { workflowId: 'wf-1', loginId: 'login-1', loginSourceId: 'source-1' };

			eventService.emit('workflow-executed', event as never);

			expect(names('loginId', 'login-1')).toBe(true);
			expect(names('loginSourceId', 'source-1')).toBe(true);
		});
	});

	describe('account kind', () => {
		const role = { slug: 'global:member' } as Role;

		const person = () =>
			Object.assign(new Person(), {
				id: 'person-1',
				email: 'ada@example.com',
				firstName: 'Ada',
				lastName: 'Lovelace',
				role,
			});

		const serviceAccount = () =>
			Object.assign(new ServiceAccount(), {
				id: 'sa-1',
				details: Object.assign(new ServiceAccountDetails(), { name: 'Deploy bot' }),
				role,
			});

		const workflowDeleted = (user: User): RelayEventMap['workflow-deleted'] => ({
			user,
			workflowId: 'wf-1',
			workflowName: 'Test Workflow',
			projectId: 'project-1',
			publicApi: false,
		});

		it('should name a person, and keep the other fields', () => {
			eventService.emit('workflow-deleted', workflowDeleted(person()));

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.deleted',
				payload: {
					userId: 'person-1',
					_email: 'ada@example.com',
					_firstName: 'Ada',
					_lastName: 'Lovelace',
					globalRole: 'global:member',
					userKind: 'person',
					workflowId: 'wf-1',
				},
			});
		});

		it('should name a service account and send its name, with no email', () => {
			eventService.emit('workflow-deleted', workflowDeleted(serviceAccount()));

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.deleted',
				payload: {
					userId: 'sa-1',
					_firstName: 'Deploy bot',
					globalRole: 'global:member',
					userKind: 'service',
					workflowId: 'wf-1',
				},
			});
		});

		it('should send no kind, and the same fields as before, for an account of unknown kind', () => {
			// A query that did not select `kind` returns a bare `User`. Its class initializer
			// says `person`, which the payload must not repeat.
			const account = Object.assign(new User(), {
				id: 'user-1',
				email: 'unknown@example.com',
				firstName: 'Una',
				lastName: 'Known',
				role,
			});

			eventService.emit('workflow-deleted', workflowDeleted(account));

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.workflow.deleted',
				payload: {
					userId: 'user-1',
					_email: 'unknown@example.com',
					_firstName: 'Una',
					_lastName: 'Known',
					globalRole: 'global:member',
					workflowId: 'wf-1',
				},
			});
		});

		it('should leave the account on the emitted event unchanged, for the other listeners', () => {
			const account = serviceAccount();
			const event = workflowDeleted(account);

			eventService.emit('workflow-deleted', event);

			expect(event.user).toBe(account);
		});

		it('should name the inviter and the invitee of an accepted invitation', () => {
			eventService.emit('user-invite-email-click', {
				inviter: serviceAccount(),
				invitee: person(),
			});

			expect(eventBus.sendAuditEvent).toHaveBeenCalledWith({
				eventName: 'n8n.audit.user.invitation.accepted',
				payload: {
					inviter: {
						userId: 'sa-1',
						_firstName: 'Deploy bot',
						globalRole: 'global:member',
						userKind: 'service',
					},
					invitee: {
						userId: 'person-1',
						_email: 'ada@example.com',
						_firstName: 'Ada',
						_lastName: 'Lovelace',
						globalRole: 'global:member',
						userKind: 'person',
					},
				},
			});
		});
	});
});

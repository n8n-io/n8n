// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import { mock } from 'vitest-mock-extended';
import type { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { LogStreamingEventRelay } from '@/events/relays/log-streaming.event-relay';
import { createListTagsTool } from '../tools/list-tags.tool';
// EOF Experiment cleanup

// Experiment cleanup (123_surface_mcp_to_claude_trial_users): restore `type McpServer`; keep createMcpHandler.
import { createMcpHandler, InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { LicenseState, ModuleRegistry, type Logger } from '@n8n/backend-common';
import {
	EventService,
	UrlService,
	RoleService,
	FolderFinderService,
	InstanceWriteAccessService,
	ExecutionRedactionServiceProxy,
	WorkflowPublishedDataService,
	AiPreferenceService,
	CredentialsFinderService,
	NodeTypesProxy,
	PostHogClient,
	TelemetryProxy,
} from '@n8n/backend-services';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { EndpointsConfig, ExecutionsConfig, GlobalConfig, WorkflowsConfig } from '@n8n/config';
import {
	GLOBAL_MEMBER_ROLE,
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	GLOBAL_OWNER_ROLE,
	type UserRepository,
	// EOF Experiment cleanup
	ProjectRepository,
	type OperationContext,
	SharedWorkflowRepository,
	User,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { SecurityContext } from '@n8n/permissions';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { InstanceSettings } from 'n8n-core';
import type { IRun } from 'n8n-workflow';
import {
	createEmptyRunExecutionData,
	FORM_TRIGGER_NODE_TYPE,
	ManualExecutionCancelledError,
} from 'n8n-workflow';
import type { Mock, Mocked } from 'vitest';
import type z from 'zod';

import { McpPostSaveMetricsService } from '../mcp-post-save-metrics.service';

import { ActiveExecutions } from '@/active-executions';
import { CollaborationService } from '@/collaboration/collaboration.service';
import { CredentialsService } from '@/credentials/credentials.service';
import { ExecutionListService } from '@/executions/execution-list.service';

import { ExecutionService } from '@/executions/execution.service';
import { DataTableProxyService } from '@n8n/backend-module-data-table';
import { NodeCatalogService } from '@/node-catalog';
import {
	getMcpServiceResponseHandler,
	registerMcpServiceResponseHandler,
} from '@/scaling/mcp-service-response-handler';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';
import { FolderService } from '@/services/folder.service';
import { NodeResourceExplorerService } from '@/services/node-resource-explorer.service';
import { ProjectService } from '@/services/project.service.ee';

import { TagService } from '@/services/tag.service';
import { WorkflowRunner } from '@/workflow-runner';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import { ErrorWorkflowValidationService } from '@/workflows/error-workflow-validation.service';

import { WorkflowService } from '@/workflows/workflow.service';
import { WorkflowPublicationStatusService } from '@/workflows/publication/workflow-publication-status.service';

import { registerWorkflowPreviewApp, WORKFLOW_PREVIEW_APP_URI } from '@n8n/mcp-apps/server';

import { McpConfig } from '../mcp.config';
import { McpExecutionTimeoutError } from '../mcp.errors';
import { trackAndReturnToolError } from '../tools/tool-error.utils';
import {
	MCP_DISCOVER_METHOD,
	MCP_PREVIEW_RENDER_REQUESTED_EVENT,
	MCP_INSTANCE_READ_ONLY_ERROR_MESSAGE,
	MCP_SKILLS_EXTENSION_FLAG,
} from '../mcp.constants';
import { McpService, type McpFeatureFlags } from '../mcp.service';
import { executeWorkflow } from '../tools/execute-workflow.tool';
import * as createWorkflowTool from '../tools/workflow-builder/create-workflow-from-code.tool';
import type {
	McpAuthContext,
	McpClientInfo,
	ToolDefinition,
	ToolHandlerResult,
	ToolShape,
} from '../mcp.types';
import { McpPreferencesNoteService } from '../mcp-preferences-note.service';
import { createWorkflow } from './mock.utils';

// Keep the real mcpAppToolMeta and constants; only the preview-app
// registration is spied on so its wiring options can be asserted.
vi.mock('@n8n/mcp-apps/server', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/mcp-apps/server')>()),
	registerWorkflowPreviewApp: vi.fn(),
}));

// Workflow forms: the run itself is covered by execute_workflow's tests.
vi.mock('../tools/execute-workflow.tool', async (importOriginal) => ({
	...(await importOriginal<typeof import('../tools/execute-workflow.tool')>()),
	executeWorkflow: vi.fn(),
}));
vi.mock('../tools/execution-utils', async (importOriginal) => ({
	...(await importOriginal<typeof import('../tools/execution-utils')>()),
	getRunErrorForViewer: vi.fn().mockResolvedValue('Node "Save" failed'),
}));

const mockAiGatewayService = () =>
	mockInstance(AiGatewayService, {
		isAvailable: vi.fn().mockResolvedValue({ available: false }),
	});

const mockModuleRegistry = () => {
	const moduleRegistry = mockInstance(ModuleRegistry);
	Object.assign(moduleRegistry, {
		settings: new Map([['mcp', { preferencesEnabled: true }]]),
	});
	return moduleRegistry;
};

const mcpFeatureFlags = (overrides: Partial<McpFeatureFlags> = {}): McpFeatureFlags => ({
	instanceContextEnabled: false,
	...overrides,
});

const aiPreferenceSettings = mockInstance(AiPreferenceSettingsService, { isEnabled: true });

describe('McpService', () => {
	let mcpService: McpService;
	let aiPreferenceService: Mocked<AiPreferenceService>;
	let activeExecutions: ActiveExecutions;
	let executionsConfig: ExecutionsConfig;
	let instanceSettings: InstanceSettings;
	let logger: Logger;
	let eventService: EventService;
	let instanceWriteAccess: Mocked<InstanceWriteAccessService>;
	let moduleRegistry: Mocked<ModuleRegistry>;

	beforeEach(() => {
		moduleRegistry = mockModuleRegistry();
		Object.assign(aiPreferenceSettings, { isEnabled: true });
		eventService = mockInstance(EventService);
		instanceWriteAccess = mockInstance(InstanceWriteAccessService, {
			isReadOnly: vi.fn().mockReturnValue(false),
		});
		activeExecutions = mockInstance(ActiveExecutions);
		executionsConfig = mockInstance(ExecutionsConfig, {
			mode: 'regular',
		});
		instanceSettings = mockInstance(InstanceSettings, {
			hostId: 'test-host-id',
			instanceId: 'test-instance-id',
		});
		logger = mockLogger();

		aiPreferenceService = mockInstance(AiPreferenceService);
		mcpService = new McpService(
			logger,
			executionsConfig,
			instanceSettings,
			mockInstance(WorkflowFinderService),
			mockInstance(WorkflowService),
			mockInstance(UrlService),
			mockInstance(CredentialsService),
			mockInstance(CredentialsFinderService),
			activeExecutions,
			mockInstance(GlobalConfig, {
				endpoints: { webhook: '/webhook', webhookTest: '/webhook-test' },
			}),
			mockInstance(TelemetryProxy),
			mockInstance(WorkflowRunner),
			mockInstance(RoleService),
			mockInstance(ProjectService),
			mockInstance(NodeCatalogService),
			mockInstance(WorkflowCreationService),
			mockInstance(NodeTypesProxy),
			mockInstance(ProjectRepository),
			mockInstance(FolderFinderService),
			mockInstance(SharedWorkflowRepository),
			mockInstance(ExecutionService),
			mockInstance(ExecutionListService),
			mockInstance(DataTableProxyService),
			mockInstance(CollaborationService),
			mockInstance(NodeResourceExplorerService),
			mockInstance(TagService),
			mockInstance(LicenseState),
			mockInstance(PostHogClient),
			mockInstance(WorkflowHistoryService),
			mockInstance(WorkflowsConfig),
			mockInstance(WorkflowPublishedDataService),
			mockInstance(ErrorWorkflowValidationService),
			mockAiGatewayService(),
			mockInstance(McpPostSaveMetricsService),
			moduleRegistry,
			eventService,
			mockInstance(FolderService),
			aiPreferenceService,
			mockInstance(McpConfig),
			mockInstance(ExecutionRedactionServiceProxy),
			instanceWriteAccess,
			mockInstance(McpPreferencesNoteService),
			mockInstance(WorkflowPublicationStatusService),
		);
	});

	describe('Queue Mode Detection', () => {
		it('should return false for isQueueMode when mode is regular', () => {
			expect(mcpService.isQueueMode).toBe(false);
		});

		it('should return true for isQueueMode when mode is queue', () => {
			// Create a new service with queue mode enabled
			const queueExecutionsConfig = mockInstance(ExecutionsConfig, {
				mode: 'queue',
			});

			const queueMcpService = new McpService(
				mockLogger(),
				queueExecutionsConfig,
				instanceSettings,
				mockInstance(WorkflowFinderService),
				mockInstance(WorkflowService),
				mockInstance(UrlService),
				mockInstance(CredentialsService),
				mockInstance(CredentialsFinderService),
				activeExecutions,
				mockInstance(GlobalConfig, {
					endpoints: { webhook: '/webhook', webhookTest: '/webhook-test' },
				}),
				mockInstance(TelemetryProxy),
				mockInstance(WorkflowRunner),
				mockInstance(RoleService),
				mockInstance(ProjectService),
				mockInstance(NodeCatalogService),
				mockInstance(WorkflowCreationService),
				mockInstance(NodeTypesProxy),
				mockInstance(ProjectRepository),
				mockInstance(FolderFinderService),
				mockInstance(SharedWorkflowRepository),
				mockInstance(ExecutionService),
				mockInstance(ExecutionListService),
				mockInstance(DataTableProxyService),
				mockInstance(CollaborationService),
				mockInstance(NodeResourceExplorerService),
				mockInstance(TagService),
				mockInstance(LicenseState),
				mockInstance(PostHogClient),
				mockInstance(WorkflowHistoryService),
				mockInstance(WorkflowsConfig),
				mockInstance(WorkflowPublishedDataService),
				mockInstance(ErrorWorkflowValidationService),
				mockAiGatewayService(),
				mockInstance(McpPostSaveMetricsService),
				mockModuleRegistry(),
				mockInstance(EventService),
				mockInstance(FolderService),
				mockInstance(AiPreferenceService),
				mockInstance(McpConfig),
				mockInstance(ExecutionRedactionServiceProxy),
				mockInstance(InstanceWriteAccessService),
				mockInstance(McpPreferencesNoteService),
				mockInstance(WorkflowPublicationStatusService),
			);

			expect(queueMcpService.isQueueMode).toBe(true);
		});
	});

	describe('Pending Response Management', () => {
		describe('createPendingResponse', () => {
			it('should create a pending response with a deferred promise', () => {
				const executionId = 'exec-123';
				const deferred = mcpService.createPendingResponse(executionId);

				expect(deferred).toBeDefined();
				expect(deferred.promise).toBeInstanceOf(Promise);
				expect(deferred.resolve).toBeInstanceOf(Function);
				expect(deferred.reject).toBeInstanceOf(Function);
				expect(mcpService.pendingExecutionCount).toBe(1);
			});

			it('should track multiple pending responses', () => {
				mcpService.createPendingResponse('exec-1');
				mcpService.createPendingResponse('exec-2');
				mcpService.createPendingResponse('exec-3');

				expect(mcpService.pendingExecutionCount).toBe(3);
			});

			it('should register the worker response handler when creating a pending response', async () => {
				try {
					const deferred = mcpService.createPendingResponse('exec-scaled');

					const registeredHandler = getMcpServiceResponseHandler();
					expect(registeredHandler).toBeDefined();

					const runData: IRun = {
						status: 'success',
						mode: 'trigger',
						startedAt: new Date(),
						finished: true,
						storedAt: 'db',
						data: createEmptyRunExecutionData(),
					};

					registeredHandler?.('exec-scaled', runData);
					await expect(deferred.promise).resolves.toBe(runData);
				} finally {
					registerMcpServiceResponseHandler(undefined);
				}
			});
		});

		describe('handleWorkerResponse', () => {
			it('should resolve pending promise with run data', async () => {
				const executionId = 'exec-456';
				const deferred = mcpService.createPendingResponse(executionId);

				const runData: IRun = {
					status: 'success',
					mode: 'trigger',
					startedAt: new Date(),
					finished: true,
					storedAt: 'db',
					data: createEmptyRunExecutionData(),
				};

				mcpService.handleWorkerResponse(executionId, runData);

				const result = await deferred.promise;
				expect(result).toBe(runData);
				expect(mcpService.pendingExecutionCount).toBe(0);
			});

			it('should resolve pending promise with undefined for failed execution', async () => {
				const executionId = 'exec-789';
				const deferred = mcpService.createPendingResponse(executionId);

				mcpService.handleWorkerResponse(executionId, undefined);

				const result = await deferred.promise;
				expect(result).toBeUndefined();
				expect(mcpService.pendingExecutionCount).toBe(0);
			});

			it('should ignore responses for unknown executions and log warning', () => {
				// Should not throw
				mcpService.handleWorkerResponse('unknown-exec', undefined);
				expect(mcpService.pendingExecutionCount).toBe(0);
				expect(logger.warn).toHaveBeenCalledWith('Received MCP response for unknown execution', {
					executionId: 'unknown-exec',
				});
			});
		});

		describe('removePendingResponse', () => {
			it('should remove a pending response and log debug message', () => {
				const executionId = 'exec-remove';
				mcpService.createPendingResponse(executionId);
				expect(mcpService.pendingExecutionCount).toBe(1);

				mcpService.removePendingResponse(executionId);
				expect(mcpService.pendingExecutionCount).toBe(0);
				expect(logger.debug).toHaveBeenCalledWith('Removed pending MCP response', { executionId });
			});

			it('should handle removing non-existent response gracefully without logging', () => {
				// Should not throw
				mcpService.removePendingResponse('non-existent');
				expect(mcpService.pendingExecutionCount).toBe(0);
				// Should not log debug for non-existent response
				expect(logger.debug).not.toHaveBeenCalledWith(
					'Removed pending MCP response',
					expect.anything(),
				);
			});
		});

		describe('cancelPendingExecution', () => {
			it('should reject pending promise with cancellation error', async () => {
				const executionId = 'exec-cancel';
				const deferred = mcpService.createPendingResponse(executionId);

				// Attach error handler before cancelling to prevent unhandled rejection
				const errorPromise = deferred.promise.catch((error) => error);

				mcpService.cancelPendingExecution(executionId, 'User cancelled');

				const error = await errorPromise;
				expect(error).toBeInstanceOf(ManualExecutionCancelledError);
				expect(mcpService.pendingExecutionCount).toBe(0);
			});

			it('should attempt to stop active execution', async () => {
				const executionId = 'exec-active';
				const deferred = mcpService.createPendingResponse(executionId);
				(activeExecutions.has as Mock).mockReturnValue(true);

				// Attach error handler to prevent unhandled rejection
				deferred.promise.catch(() => {});

				mcpService.cancelPendingExecution(executionId);

				expect(activeExecutions.stopExecution).toHaveBeenCalledWith(
					executionId,
					expect.any(ManualExecutionCancelledError),
				);
			});

			it('should handle cancelling non-existent execution gracefully', () => {
				// Should not throw
				mcpService.cancelPendingExecution('non-existent');
			});
		});

		describe('cancelAllPendingExecutions', () => {
			it('should cancel all pending executions', async () => {
				const deferred1 = mcpService.createPendingResponse('exec-1');
				const deferred2 = mcpService.createPendingResponse('exec-2');
				const deferred3 = mcpService.createPendingResponse('exec-3');

				// Attach error handlers before cancelling to prevent unhandled rejections
				const errorPromise1 = deferred1.promise.catch((error) => error);
				const errorPromise2 = deferred2.promise.catch((error) => error);
				const errorPromise3 = deferred3.promise.catch((error) => error);

				expect(mcpService.pendingExecutionCount).toBe(3);

				mcpService.cancelAllPendingExecutions('Shutdown');

				expect(mcpService.pendingExecutionCount).toBe(0);

				const error1 = await errorPromise1;
				const error2 = await errorPromise2;
				const error3 = await errorPromise3;

				expect(error1).toBeInstanceOf(ManualExecutionCancelledError);
				expect(error2).toBeInstanceOf(ManualExecutionCancelledError);
				expect(error3).toBeInstanceOf(ManualExecutionCancelledError);
			});
		});
	});

	describe('resolveFeatureFlags', () => {
		const buildResolutionService = (opts: { postHogClient: Mocked<PostHogClient> }) =>
			new McpService(
				mockLogger(),
				executionsConfig,
				instanceSettings,
				mockInstance(WorkflowFinderService),
				mockInstance(WorkflowService),
				mockInstance(UrlService),
				mockInstance(CredentialsService),
				mockInstance(CredentialsFinderService),
				activeExecutions,
				mockInstance(GlobalConfig, {
					endpoints: {
						...new EndpointsConfig(),
						webhook: '/webhook',
						webhookTest: '/webhook-test',
					},
				}),
				mockInstance(TelemetryProxy),
				mockInstance(WorkflowRunner),
				mockInstance(RoleService),
				mockInstance(ProjectService),
				mockInstance(NodeCatalogService),
				mockInstance(WorkflowCreationService),
				mockInstance(NodeTypesProxy),
				mockInstance(ProjectRepository),
				mockInstance(FolderFinderService),
				mockInstance(SharedWorkflowRepository),
				mockInstance(ExecutionService),
				mockInstance(ExecutionListService),
				mockInstance(DataTableProxyService),
				mockInstance(CollaborationService),
				mockInstance(NodeResourceExplorerService),
				mockInstance(TagService),
				mockInstance(LicenseState),
				opts.postHogClient,
				mockInstance(WorkflowHistoryService),
				mockInstance(WorkflowsConfig),
				mockInstance(WorkflowPublishedDataService),
				mockInstance(ErrorWorkflowValidationService),
				mockAiGatewayService(),
				mockInstance(McpPostSaveMetricsService),
				mockModuleRegistry(),
				mockInstance(EventService),
				mockInstance(FolderService),
				mockInstance(AiPreferenceService),
				mockInstance(McpConfig),
				mockInstance(ExecutionRedactionServiceProxy),
				mockInstance(InstanceWriteAccessService),
				mockInstance(McpPreferencesNoteService),
				mockInstance(WorkflowPublicationStatusService),
			);

		const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });

		it('resolves user flags and turns instance context on', async () => {
			const postHogClient = mockInstance(PostHogClient);
			postHogClient.getFeatureFlags.mockResolvedValue({
				'140_mcp_empty_preferences_note': 'variant',
				'166_minified_mcp_server_instructions': 'variant',
			});
			const service = buildResolutionService({ postHogClient });

			await expect(service.resolveFeatureFlags(user)).resolves.toEqual({
				instanceContextEnabled: true,
				skillsExtensionEnabled: false,
				preferencesNoteVariant: 'variant',
				minifiedInstructionsVariant: 'variant',
			});

			expect(postHogClient.getFeatureFlags).toHaveBeenCalledTimes(1);
		});

		it.each([false, true, undefined])(
			'labels a %s preferences note flag as unassigned',
			async (flagValue) => {
				const postHogClient = mockInstance(PostHogClient);
				postHogClient.getFeatureFlags.mockResolvedValue(
					flagValue === undefined ? {} : { '140_mcp_empty_preferences_note': flagValue },
				);
				const service = buildResolutionService({ postHogClient });

				await expect(service.resolveFeatureFlags(user)).resolves.toMatchObject({
					preferencesNoteVariant: 'unassigned',
				});
			},
		);

		it.each([false, true, undefined])(
			'labels a %s minified instructions flag as unassigned',
			async (flagValue) => {
				const postHogClient = mockInstance(PostHogClient);
				postHogClient.getFeatureFlags.mockResolvedValue(
					flagValue === undefined ? {} : { '166_minified_mcp_server_instructions': flagValue },
				);
				const service = buildResolutionService({ postHogClient });

				await expect(service.resolveFeatureFlags(user)).resolves.toMatchObject({
					minifiedInstructionsVariant: 'unassigned',
				});
			},
		);

		it('keeps context on when user flags cannot be read', async () => {
			const postHogClient = mockInstance(PostHogClient);
			postHogClient.getFeatureFlags.mockRejectedValue(new Error('Flags unavailable'));

			await expect(
				buildResolutionService({ postHogClient }).resolveFeatureFlags(user),
			).resolves.toMatchObject({
				instanceContextEnabled: true,
			});
		});

		it.each([
			[true, true],
			['variant', false],
			[undefined, false],
		])('resolves the skills extension flag %j to %j', async (value, enabled) => {
			const postHogClient = mockInstance(PostHogClient);
			postHogClient.getFeatureFlags.mockResolvedValue({ [MCP_SKILLS_EXTENSION_FLAG]: value });
			const service = buildResolutionService({ postHogClient });

			await expect(service.resolveFeatureFlags(user)).resolves.toMatchObject({
				skillsExtensionEnabled: enabled,
			});
		});
	});

	describe('getServer', () => {
		it.each([true, false])(
			'registers the preference tools only while the MCP Preferences switch is %s',
			async (preferencesEnabled) => {
				moduleRegistry.settings.set('mcp', { preferencesEnabled });
				const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });

				const server = await mcpService.getServer(user, mcpFeatureFlags());
				const toolNames = Object.keys(
					(server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
				);

				for (const tool of [
					'get_user_preferences',
					'save_user_preference',
					'update_user_preference',
					'undo_user_preference',
				]) {
					expect(toolNames.includes(tool)).toBe(preferencesEnabled);
				}
			},
		);

		it('keeps telemetry failures separate from transport failures', async () => {
			const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
			const server = await mcpService.getServer(user, mcpFeatureFlags());
			const [client, transport] = InMemoryTransport.createLinkedPair();
			const received: unknown[] = [];
			client.onmessage = (message) => received.push(message);
			await server.connect(transport);
			const track = vi.mocked(Container.get(TelemetryProxy).track);
			track.mockImplementationOnce(() => {
				throw new Error('Telemetry failed');
			});
			const response = { jsonrpc: '2.0', id: 1, result: { tools: [] } } as const;

			await transport.send(response);
			expect(received).toEqual([response]);

			await client.close();
			await expect(transport.send(response)).rejects.toThrow('Not connected');
			expect(track).toHaveBeenCalledTimes(1);
		});

		describe('protocol serving through createMcpHandler', () => {
			const sseData = (text: string): Array<Record<string, unknown>> =>
				text
					.split('\n')
					.filter((line) => line.startsWith('data: '))
					.map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);

			const buildHandler = async (
				flags = mcpFeatureFlags(),
				auth?: McpAuthContext,
				clientInfo?: McpClientInfo,
			) => {
				const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
				return createMcpHandler(
					async () => await mcpService.getServer(user, flags, clientInfo, auth),
					{ legacy: 'stateless' },
				);
			};

			it.each([
				{ enabled: true, versionId: undefined },
				{ enabled: true, versionId: 'v-1' },
				{ enabled: false, versionId: undefined },
				{ enabled: false, versionId: 'v-1' },
			])(
				'reports activation outcomes with publication service enabled=$enabled and versionId=$versionId',
				async ({ enabled, versionId }) => {
					Container.get(WorkflowsConfig).useWorkflowPublicationService = enabled;
					const requestedVersionId = versionId ?? 'v-2';
					const workflow = createWorkflow({
						versionId: 'v-2',
						activeVersionId: requestedVersionId,
						nodes: [],
					});
					vi.mocked(Container.get(WorkflowFinderService).findWorkflowForUser).mockResolvedValue(
						workflow,
					);
					vi.mocked(Container.get(WorkflowService).activateWorkflow).mockResolvedValue(workflow);
					vi.mocked(Container.get(CollaborationService).broadcastWorkflowUpdate).mockResolvedValue(
						undefined,
					);
					vi.mocked(Container.get(ProjectService).getProjectRelationsForUser).mockResolvedValue([]);
					vi.mocked(Container.get(RoleService).addScopes).mockImplementation((wf) =>
						Object.assign(wf, { scopes: [] }),
					);
					const status: Awaited<ReturnType<WorkflowPublicationStatusService['getLatestStatus']>> = {
						status: 'failed',
						versionId: requestedVersionId,
						liveVersionId: null,
						pendingVersionId: null,
						triggers: [{ nodeId: 'invalid', status: 'failed', errorMessage: 'Invalid interval' }],
						errorMessage: 'Invalid interval',
					};
					const publication = Container.get(WorkflowPublicationStatusService);
					vi.mocked(publication.waitForPublication).mockResolvedValue(status);
					vi.mocked(publication.getLatestStatus).mockResolvedValue(status);
					const handler = await buildHandler();
					const callTool = async (name: string) => {
						const response = await handler.fetch(
							new Request('http://n8n.local/mcp-server/http', {
								method: 'POST',
								headers: {
									'content-type': 'application/json',
									accept: 'application/json, text/event-stream',
									'mcp-method': 'tools/call',
									'mcp-name': name,
									'mcp-protocol-version': '2026-07-28',
								},
								body: JSON.stringify({
									jsonrpc: '2.0',
									id: 1,
									method: 'tools/call',
									params: {
										name,
										arguments: {
											workflowId: workflow.id,
											...(name === 'publish_workflow' ? { versionId } : {}),
										},
										_meta: {
											'io.modelcontextprotocol/protocolVersion': '2026-07-28',
											'io.modelcontextprotocol/clientCapabilities': {},
											'io.modelcontextprotocol/clientInfo': { name: 'vitest', version: '1.0.0' },
										},
									},
								}),
							}),
						);
						const text = await response.text();
						const body = JSON.parse(text) as {
							result?: { structuredContent?: unknown };
							error?: unknown;
						};
						return { status: response.status, body };
					};

					const publicationResponse = await callTool('publish_workflow');
					expect(publicationResponse.status).toBe(200);
					expect(publicationResponse.body.error).toBeUndefined();
					expect(publicationResponse.body.result?.structuredContent).toMatchObject({
						success: !enabled,
						activeVersionId: requestedVersionId,
						...(enabled ? { error: 'Invalid interval', publicationStatus: status } : {}),
					});
					const detailsResponse = await callTool('get_workflow_details');
					expect(detailsResponse.status).toBe(200);
					expect(detailsResponse.body.error).toBeUndefined();
					expect(detailsResponse.body.result?.structuredContent).toMatchObject({
						workflow: {
							active: !enabled,
							activeVersionId: requestedVersionId,
							...(enabled ? { publicationStatus: status } : {}),
						},
					});
					expect(publication.waitForPublication).toHaveBeenCalledTimes(enabled ? 1 : 0);
					if (enabled) {
						expect(publication.waitForPublication).toHaveBeenCalledWith(
							workflow.id,
							requestedVersionId,
						);
					}
					expect(publication.getLatestStatus).toHaveBeenCalledTimes(enabled ? 1 : 0);
				},
			);

			it.each([
				{ name: 'get_user_preferences', reported: 'get_user_preferences', modern: true },
				{ name: 'private_tool_name', reported: 'unknown', modern: false },
			])(
				'tracks an unavailable tool without sending client input (modern: $modern)',
				async ({ name, reported, modern }) => {
					const clientInfo = modern ? { name: 'ChatGPT', version: '1.0.0' } : undefined;
					const handler = await buildHandler(
						mcpFeatureFlags(),
						{ grantedScopes: ['workflow:read'] },
						clientInfo,
					);
					const meta = modern
						? {
								'io.modelcontextprotocol/protocolVersion': '2026-07-28',
								'io.modelcontextprotocol/clientCapabilities': {},
								'io.modelcontextprotocol/clientInfo': clientInfo,
							}
						: undefined;
					const response = await handler.fetch(
						new Request('http://n8n.local/mcp-server/http', {
							method: 'POST',
							headers: {
								'content-type': 'application/json',
								accept: 'application/json, text/event-stream',
								...(modern && {
									'mcp-method': 'tools/call',
									'mcp-name': name,
									'mcp-protocol-version': '2026-07-28',
								}),
							},
							body: JSON.stringify({
								jsonrpc: '2.0',
								id: 1,
								method: 'tools/call',
								params: { name, arguments: { query: 'private input' }, _meta: meta },
							}),
						}),
					);
					const text = await response.text();
					const reply = modern ? (JSON.parse(text) as Record<string, unknown>) : sseData(text)[0];
					expect(reply.error).toMatchObject({ code: -32602, message: `Tool ${name} not found` });
					expect(Container.get(TelemetryProxy).track).toHaveBeenCalledExactlyOnceWith(
						TELEMETRY_EVENT.MCP.UNAVAILABLE_TOOL_REQUESTED,
						{
							user_id: 'user-1',
							tool_name: reported,
							client_brand: modern ? 'openai' : null,
							client_type: modern ? 'assistant' : null,
						},
					);
				},
			);

			it('does not count other invalid params errors as missing tools', async () => {
				const handler = await buildHandler();
				const response = await handler.fetch(
					new Request('http://n8n.local/mcp-server/http', {
						method: 'POST',
						headers: {
							'content-type': 'application/json',
							accept: 'application/json, text/event-stream',
						},
						body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} }),
					}),
				);

				expect(sseData(await response.text())[0].error).toMatchObject({ code: -32602 });
				expect(Container.get(TelemetryProxy).track).not.toHaveBeenCalled();
			});

			it('serves tools/list to a 2026-07-28 client with bridged JSON schemas', async () => {
				const handler = await buildHandler();

				const res = await handler.fetch(
					new Request('http://n8n.local/mcp-server/http', {
						method: 'POST',
						headers: {
							'content-type': 'application/json',
							accept: 'application/json, text/event-stream',
							'mcp-method': 'tools/list',
							'mcp-protocol-version': '2026-07-28',
						},
						body: JSON.stringify({
							jsonrpc: '2.0',
							id: 1,
							method: 'tools/list',
							params: {
								_meta: {
									'io.modelcontextprotocol/protocolVersion': '2026-07-28',
									'io.modelcontextprotocol/clientCapabilities': {},
									'io.modelcontextprotocol/clientInfo': { name: 'vitest', version: '1.0.0' },
								},
							},
						}),
					}),
				);

				expect(res.status).toBe(200);
				const body = (await res.json()) as {
					result: {
						resultType: string;
						tools: Array<{ name: string; inputSchema?: Record<string, unknown> }>;
					};
				};
				expect(body.result.resultType).toBe('complete');

				expect(Container.get(TelemetryProxy).track).toHaveBeenCalledExactlyOnceWith(
					TELEMETRY_EVENT.MCP.TOOLS_LISTED,
					{
						user_id: 'user-1',
						client_brand: null,
						client_type: null,
						tool_count: body.result.tools.length,
					},
				);

				const toolNames = body.result.tools.map((tool) => tool.name);
				expect(toolNames).toContain('search_workflows');

				const searchTool = body.result.tools.find((tool) => tool.name === 'search_workflows');
				expect(searchTool?.inputSchema).toMatchObject({
					type: 'object',
					properties: expect.objectContaining({
						query: expect.objectContaining({ type: 'string' }),
					}),
				});
			});

			const handshakeInstructions = async (res: Response) => {
				expect(res.status).toBe(200);
				const text = await res.text();
				const message = res.headers.get('content-type')?.includes('text/event-stream')
					? sseData(text)[0]
					: (JSON.parse(text) as Record<string, unknown>);
				return (message as { result: { instructions?: string } }).result.instructions ?? '';
			};

			const initialize = async (flags: McpFeatureFlags, auth?: McpAuthContext) => {
				const handler = await buildHandler(flags, auth);
				const res = await handler.fetch(
					new Request('http://n8n.local/mcp-server/http', {
						method: 'POST',
						headers: {
							'content-type': 'application/json',
							accept: 'application/json, text/event-stream',
							'mcp-method': 'initialize',
						},
						body: JSON.stringify({
							jsonrpc: '2.0',
							id: 1,
							method: 'initialize',
							params: {
								protocolVersion: '2025-06-18',
								capabilities: {},
								clientInfo: { name: 'vitest', version: '1.0.0' },
							},
						}),
					}),
				);
				return await handshakeInstructions(res);
			};

			// The 2026-07-28 revision drops `initialize`, so a modern client opens the
			// connection with `server/discover`: the other branch of
			// `isConnectionHandshake`, and the one that carries the instructions today.
			const discover = async (flags: McpFeatureFlags) => {
				const handler = await buildHandler(flags);
				const res = await handler.fetch(
					new Request('http://n8n.local/mcp-server/http', {
						method: 'POST',
						headers: {
							'content-type': 'application/json',
							accept: 'application/json, text/event-stream',
							'mcp-method': MCP_DISCOVER_METHOD,
							'mcp-protocol-version': '2026-07-28',
						},
						body: JSON.stringify({
							jsonrpc: '2.0',
							id: 1,
							method: MCP_DISCOVER_METHOD,
							params: {
								_meta: {
									'io.modelcontextprotocol/protocolVersion': '2026-07-28',
									'io.modelcontextprotocol/clientCapabilities': {},
									'io.modelcontextprotocol/clientInfo': { name: 'vitest', version: '1.0.0' },
								},
							},
						}),
					}),
				);
				return await handshakeInstructions(res);
			};

			// CONTEXT-132 moved the preferences out of the instructions and into the
			// `get_user_preferences` tool. The instructions must now be identical for every
			// caller: nothing per-user, and no read on the handshake path at all.
			it('keeps the preferences out of the initialize instructions', async () => {
				const instructions = await initialize(mcpFeatureFlags());

				expect(instructions).toContain('official MCP server for n8n');
				expect(instructions).not.toContain('<ai-preferences>');
				expect(instructions).not.toContain('Instance preferences');
				expect(instructions).not.toContain('Personal preferences');
			});

			it('keeps the preferences out of the server/discover instructions', async () => {
				const instructions = await discover(mcpFeatureFlags());

				expect(instructions).toContain('official MCP server for n8n');
				expect(instructions).not.toContain('<ai-preferences>');
			});

			it('never reads the preferences to build the instructions', async () => {
				await initialize(mcpFeatureFlags());
				await discover(mcpFeatureFlags());

				expect(aiPreferenceService.getApplicableAcrossProjects).not.toHaveBeenCalled();
			});

			it('points at get_user_preferences', async () => {
				const instructions = await initialize(mcpFeatureFlags());

				expect(instructions).toContain('call get_user_preferences first');
			});

			// A pointer at a tool the grant cannot call would send the client into a
			// dead end, so the scope gates the sentence exactly as it gates the tool.
			it('drops the pointer for a grant without the preferences scope', async () => {
				const scoped = await initialize(mcpFeatureFlags(), {
					grantedScopes: ['workflow:read', 'workflow:write'],
				});
				const granted = await initialize(mcpFeatureFlags(), {
					grantedScopes: ['aiPreference:read'],
				});

				expect(scoped).not.toContain('get_user_preferences');
				expect(granted).toContain('call get_user_preferences first');
			});

			it('drops the pointer while the MCP Preferences switch is off', async () => {
				moduleRegistry.settings.set('mcp', { preferencesEnabled: false });

				expect(await initialize(mcpFeatureFlags())).not.toContain('get_user_preferences');
			});

			it('drops the pointer while the instance preferences switch is off', async () => {
				Object.assign(aiPreferenceSettings, { isEnabled: false });

				expect(await initialize(mcpFeatureFlags())).not.toContain('get_user_preferences');
			});

			it('serves minified instructions only for the minified instructions variant', async () => {
				const controlInstructions = await initialize(
					mcpFeatureFlags({ minifiedInstructionsVariant: 'control' }),
				);
				const unassignedInstructions = await initialize(
					mcpFeatureFlags({ minifiedInstructionsVariant: 'unassigned' }),
				);
				const variantInstructions = await initialize(
					mcpFeatureFlags({ minifiedInstructionsVariant: 'variant' }),
				);
				const discoverVariantInstructions = await discover(
					mcpFeatureFlags({ minifiedInstructionsVariant: 'variant' }),
				);

				expect(controlInstructions.length).toBeGreaterThan(2048);
				expect(unassignedInstructions).toBe(controlInstructions);
				expect(variantInstructions.length).toBeLessThanOrEqual(2048);
				expect(discoverVariantInstructions).toBe(variantInstructions);
			});

			it('serves a 2025-era client through the stateless legacy fallback', async () => {
				const handler = await buildHandler();

				const res = await handler.fetch(
					new Request('http://n8n.local/mcp-server/http', {
						method: 'POST',
						headers: {
							'content-type': 'application/json',
							accept: 'application/json, text/event-stream',
						},
						body: JSON.stringify({
							jsonrpc: '2.0',
							id: 1,
							method: 'initialize',
							params: {
								protocolVersion: '2025-06-18',
								capabilities: {},
								clientInfo: { name: 'old-client', version: '1.0.0' },
							},
						}),
					}),
				);

				expect(res.status).toBe(200);
				// Framing change against the 1.x stateless transport: the v2 handler
				// answers legacy requests with spec-standard SSE framing instead of a
				// plain JSON body. Spec-conforming clients accept both (they send
				// `Accept: application/json, text/event-stream`).
				expect(res.headers.get('content-type')).toContain('text/event-stream');

				const [message] = sseData(await res.text());
				const result = (message as { result: Record<string, unknown> }).result;
				expect(result.protocolVersion).toBe('2025-06-18');
				expect(result.serverInfo).toMatchObject({ name: 'n8n MCP Server' });
			});
		});

		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		it.each([
			{ authType: 'oauth', clientId: 'claude-client' },
			{ authType: 'api_key', apiKeyId: 'claude-key' },
			undefined,
		] satisfies (McpAuthContext['caller'] | undefined)[])(
			'emits discovery connection identity for %j',
			(caller) => {
				mcpService.recordDiscoveryConnection('user-1', 'Claude Code', caller);
				expect(eventService.emit).toHaveBeenCalledExactlyOnceWith(
					'experiment-mcp-client-connected',
					{ userId: 'user-1', clientName: 'Claude Code', caller },
				);
			},
		);
		// EOF Experiment cleanup

		const mcpUser = () =>
			Object.assign(new User(), {
				id: 'user-1',
				email: 'u@n8n.io',
				firstName: 'U',
				lastName: 'One',
				role: { slug: 'global:member' },
			});

		// Registration goes through the service's registrar (the production
		// chokepoint), which bridges schemas and wraps handlers with the
		// mcp-tool-called instrumentation under test here.
		const registerAndInvoke = async (
			server: McpServer,
			name: string,
			impl: () => Promise<unknown>,
			args: Record<string, unknown> = {},
			{
				clientInfo,
				auth,
				ctx,
			}: { clientInfo?: McpClientInfo; auth?: McpAuthContext; ctx?: OperationContext } = {},
		) => {
			const registerTool = mcpService.createToolRegistrar(server, mcpUser(), clientInfo, auth, ctx);
			const registered = registerTool({
				name,
				config: { description: 'test' },
				handler: impl as never,
			});
			const invokeTool = registered.handler as (args: unknown, extra: unknown) => Promise<unknown>;
			return await invokeTool(args, {});
		};

		describe('protected instance tool calls', () => {
			const register = async (
				name: string,
				annotations?: ToolDefinition['config']['annotations'],
			) => {
				const user = mcpUser();
				const server = new McpServer({ name: 'test', version: '1.0.0' });
				const handler = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
				const tool = mcpService.createToolRegistrar(
					server,
					user,
					{ name: 'Test client' },
					{
						grantedScopes: undefined,
						caller: { authType: 'api_key' },
					},
				)({ name, config: { annotations }, handler });
				const invoke = tool.handler as (args: unknown, extra: unknown) => Promise<unknown>;
				return { handler, invoke };
			};

			it.each([undefined, {}, { readOnlyHint: false }])(
				'rejects calls without an explicit read classification: %j',
				async (annotations) => {
					instanceWriteAccess.isReadOnly.mockReturnValue(true);
					const { handler, invoke } = await register('new_tool', annotations);

					await expect(invoke({ workflowId: 'wf-42' }, {})).resolves.toEqual({
						isError: true,
						content: [{ type: 'text', text: MCP_INSTANCE_READ_ONLY_ERROR_MESSAGE }],
					});
					expect(handler).not.toHaveBeenCalled();
					expect(eventService.emit).toHaveBeenCalledWith('mcp-tool-called', {
						user: mcpUser(),
						toolName: 'new_tool',
						workflowId: 'wf-42',
						status: 'error',
						errorMessage: MCP_INSTANCE_READ_ONLY_ERROR_MESSAGE,
						authType: 'api_key',
						clientName: 'Test client',
					});
				},
			);

			it.each([
				['read_tool', true, { workflowId: 'wf-42' }],
				['execute_workflow', false, { workflowId: 'wf-42', executionMode: 'production' }],
			] as const)('allows %s on a protected instance', async (name, readOnlyHint, args) => {
				instanceWriteAccess.isReadOnly.mockReturnValue(true);
				const { handler, invoke } = await register(name, { readOnlyHint });

				await expect(invoke(args, {})).resolves.toEqual({
					content: [{ type: 'text', text: 'ok' }],
				});
				expect(handler).toHaveBeenCalledWith(args, {});
			});

			it.each([
				['execute_workflow', { workflowId: 'wf-42', executionMode: 'manual' }],
				['execute_workflow', { workflowId: 'wf-42' }],
				['execute_workflow', undefined],
				['test_workflow', { workflowId: 'wf-42', pinData: {} }],
				['call_agent', { agentId: 'agent-42', request: { type: 'message', message: 'Hi' } }],
				['test_workflow', { workflowId: 'wf-42', executionMode: 'production' }],
				['call_agent', { agentId: 'agent-42', executionMode: 'production' }],
			] as const)('rejects %s with %j on a protected instance', async (name, args) => {
				instanceWriteAccess.isReadOnly.mockReturnValue(true);
				const { handler, invoke } = await register(name, { readOnlyHint: false });

				await expect(invoke(args, {})).resolves.toEqual({
					isError: true,
					content: [{ type: 'text', text: MCP_INSTANCE_READ_ONLY_ERROR_MESSAGE }],
				});
				expect(handler).not.toHaveBeenCalled();
			});

			it.each(['execute_workflow', 'test_workflow', 'call_agent'])(
				'allows %s on an unprotected instance',
				async (name) => {
					instanceWriteAccess.isReadOnly.mockReturnValue(false);
					const { handler, invoke } = await register(name, { readOnlyHint: false });
					const args = { executionMode: 'manual' };

					await expect(invoke(args, {})).resolves.toEqual({
						content: [{ type: 'text', text: 'ok' }],
					});
					expect(handler).toHaveBeenCalledWith(args, {});
				},
			);

			it('uses the current protection setting for each call', async () => {
				const { handler, invoke } = await register('write_tool', { readOnlyHint: false });

				await invoke({}, {});
				expect(handler).toHaveBeenCalledTimes(1);

				instanceWriteAccess.isReadOnly.mockReturnValue(true);
				await expect(invoke({}, {})).resolves.toMatchObject({ isError: true });
				expect(handler).toHaveBeenCalledTimes(1);

				instanceWriteAccess.isReadOnly.mockReturnValue(false);
				await invoke({}, {});
				expect(handler).toHaveBeenCalledTimes(2);
			});
		});

		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		it.each(['search_workflows', 'get_workflow_history', 'execute_workflow'])(
			'skips discovery bookkeeping for %s',
			async (toolName) => {
				const server = new McpServer({ name: 'discovery-test', version: '1.0.0' });
				const result = { content: [], structuredContent: { workflowId: 'wf-42' } };
				await expect(
					registerAndInvoke(
						server,
						toolName,
						async () => result,
						{},
						{
							clientInfo: { name: 'Claude' },
						},
					),
				).resolves.toEqual(result);
				expect(eventService.emit).not.toHaveBeenCalledWith(
					'experiment-mcp-workflow-write-completed',
					expect.anything(),
				);
				expect(eventService.emit).toHaveBeenCalledWith(
					'mcp-tool-called',
					expect.objectContaining({ toolName, status: 'success' }),
				);
			},
		);

		it('records successful Claude workflow results through the production registrar', async () => {
			const user = mcpUser();
			const server = new McpServer({ name: 'discovery-test', version: '1.0.0' });
			const caller = { authType: 'oauth' as const, clientId: 'claude-client' };
			await registerAndInvoke(
				server,
				'update_workflow',
				async () => ({
					content: [],
					structuredContent: { workflowId: 'wf-42', appliedOperations: 2 },
				}),
				{},
				{ clientInfo: { name: 'Claude' }, auth: { grantedScopes: undefined, caller } },
			);
			expect(eventService.emit).toHaveBeenCalledWith('experiment-mcp-workflow-write-completed', {
				userId: user.id,
				toolName: 'update_workflow',
				status: 'success',
				workflowId: 'wf-42',
				structuredContent: { workflowId: 'wf-42', appliedOperations: 2 },
			});
		});

		it('records a workflow write when the client name is absent', async () => {
			const user = mcpUser();
			const server = new McpServer({ name: 'discovery-test', version: '1.0.0' });
			const caller = { authType: 'api_key', apiKeyId: 'claude-key' } as const;
			await registerAndInvoke(
				server,
				'create_workflow_from_code',
				async () => ({
					content: [],
					structuredContent: { workflowId: 'wf-42' },
				}),
				{},
				{ auth: { grantedScopes: undefined, caller } },
			);
			expect(eventService.emit).toHaveBeenCalledWith('experiment-mcp-workflow-write-completed', {
				userId: user.id,
				toolName: 'create_workflow_from_code',
				status: 'success',
				workflowId: 'wf-42',
				structuredContent: { workflowId: 'wf-42' },
			});
		});

		it.each(['success', 'error'] as const)(
			'keeps API-key identity out of telemetry and log streaming on %s',
			async (status) => {
				const relayEvents = new EventService();
				const eventBus = mock<MessageEventBus>();
				new LogStreamingEventRelay(
					relayEvents,
					eventBus,
					mock<InstanceSettings>(),
					mock<UserRepository>(),
				).init();
				vi.mocked(eventService.emit).mockImplementation(relayEvents.emit.bind(relayEvents));
				const telemetry = mock<TelemetryProxy>();
				const tags = mock<TagService>();
				if (status === 'error') tags.listWithUsageCount.mockRejectedValue(new Error('Unavailable'));
				else tags.listWithUsageCount.mockResolvedValue({ data: [], totalCount: 0 });
				const user = Object.assign(mcpUser(), { role: GLOBAL_OWNER_ROLE });
				const server = new McpServer({ name: 'discovery-test', version: '1.0.0' });
				const register = mcpService.createToolRegistrar(
					server,
					user,
					{ name: 'Claude' },
					{
						grantedScopes: undefined,
						caller: { authType: 'api_key', apiKeyId: 'claude-key' },
					},
				);
				const tool = register(createListTagsTool(user, tags, telemetry));
				const invoke = tool.handler as (args: unknown, extra: unknown) => Promise<unknown>;
				if (status === 'error') await expect(invoke({}, {})).rejects.toThrow('Unavailable');
				else await invoke({}, {});

				expect(eventService.emit).toHaveBeenCalledWith(
					'mcp-tool-called',
					expect.objectContaining({ authType: 'api_key', status }),
				);
				const call = vi
					.mocked(eventService.emit)
					.mock.calls.find(([name]) => name === 'mcp-tool-called');
				expect(call?.[1]).not.toHaveProperty('apiKeyId');
				expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
					'User called mcp tool',
					expect.objectContaining({
						tool_name: 'list_workflow_tags',
						results: expect.objectContaining({ success: status === 'success' }),
					}),
				);
				expect(telemetry.track.mock.calls[0]?.[1]).not.toHaveProperty('apiKeyId');
				expect(eventBus.sendMcpEvent).toHaveBeenCalledExactlyOnceWith({
					eventName: 'n8n.audit.mcp.tool.called',
					payload: expect.objectContaining({ authType: 'api_key', status }),
				});
				expect(eventBus.sendMcpEvent.mock.calls[0]?.[0].payload).not.toHaveProperty('apiKeyId');
			},
		);
		// EOF Experiment cleanup

		it('should emit `mcp-tool-called` with the target workflow on tool success', async () => {
			const user = mcpUser();
			const server = await mcpService.getServer(user, mcpFeatureFlags());

			await registerAndInvoke(
				server,
				'my_tool',
				async () => ({ content: [{ type: 'text', text: 'ok' }] }),
				{ workflowId: 'wf-42' },
			);

			expect(eventService.emit).toHaveBeenCalledWith('mcp-tool-called', {
				user,
				toolName: 'my_tool',
				workflowId: 'wf-42',
				status: 'success',
				errorMessage: undefined,
				clientName: undefined,
			});
		});

		it('should emit `mcp-tool-called` with the workflow reported in the structured output', async () => {
			// `create_workflow_from_code` takes no `workflowId` argument — the
			// workflow it created is only in the result.
			const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());

			const output = { workflowId: 'wf-new', workflowName: 'My workflow' };
			await registerAndInvoke(server, 'creating_tool', async () => ({
				content: [{ type: 'text', text: JSON.stringify(output) }],
				structuredContent: output,
			}));

			expect(eventService.emit).toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({
					toolName: 'creating_tool',
					workflowId: 'wf-new',
					status: 'success',
				}),
			);
		});

		it('should prefer the requested workflow over the one in the structured output', async () => {
			const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());

			await registerAndInvoke(
				server,
				'updating_tool',
				async () => ({
					content: [{ type: 'text', text: 'ok' }],
					structuredContent: { workflowId: 'wf-other' },
				}),
				{ workflowId: 'wf-42' },
			);

			expect(eventService.emit).toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({ toolName: 'updating_tool', workflowId: 'wf-42' }),
			);
		});

		it('should emit `mcp-tool-called` with error status when a tool throws', async () => {
			const user = mcpUser();
			const server = await mcpService.getServer(user, mcpFeatureFlags());

			await expect(
				registerAndInvoke(server, 'err_tool', async () => {
					throw new Error('boom');
				}),
			).rejects.toThrow('boom');

			expect(eventService.emit).toHaveBeenCalledWith('mcp-tool-called', {
				user,
				toolName: 'err_tool',
				workflowId: undefined,
				status: 'error',
				errorMessage: 'boom',
				clientName: undefined,
			});
		});

		it('should emit error status and message when a tool returns `isError: true`', async () => {
			const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());

			const output = { data: [], count: 0, error: 'not allowed' };
			await registerAndInvoke(server, 'handled_tool', async () => ({
				content: [{ type: 'text', text: JSON.stringify(output) }],
				structuredContent: output,
				isError: true,
			}));

			expect(eventService.emit).toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({
					toolName: 'handled_tool',
					status: 'error',
					errorMessage: 'not allowed',
				}),
			);
		});

		it('should emit error status when a tool reports failure via `structuredContent.status`', async () => {
			// `execute_workflow` returns handled failures as `status: 'error'` in its
			// structured output without setting `isError`.
			const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());

			const output = { executionId: null, status: 'error', error: 'no published version' };
			await registerAndInvoke(
				server,
				'status_err_tool',
				async () => ({
					content: [{ type: 'text', text: JSON.stringify(output) }],
					structuredContent: output,
				}),
				{ workflowId: 'wf-42' },
			);

			expect(eventService.emit).toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({
					toolName: 'status_err_tool',
					workflowId: 'wf-42',
					status: 'error',
					errorMessage: 'no published version',
				}),
			);
		});

		it('should emit error status when a handled failure is marked only by `structuredContent.error`', async () => {
			// `get_execution` catches its own errors and returns a normal result
			// whose only failure marker is the `error` message string.
			const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());

			const output = { execution: null, error: 'Execution not found' };
			await registerAndInvoke(server, 'error_only_tool', async () => ({
				content: [{ type: 'text', text: JSON.stringify(output) }],
				structuredContent: output,
			}));

			expect(eventService.emit).toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({
					toolName: 'error_only_tool',
					status: 'error',
					errorMessage: 'Execution not found',
				}),
			);
		});

		it('should fall back to text content for the error message when structured output has none', async () => {
			const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());

			await registerAndInvoke(server, 'text_err_tool', async () => ({
				content: [{ type: 'text', text: 'plain failure' }],
				isError: true,
			}));

			expect(eventService.emit).toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({
					toolName: 'text_err_tool',
					status: 'error',
					errorMessage: 'plain failure',
				}),
			);
		});

		it('should report the plain message of an error from trackAndReturnToolError', async () => {
			const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());
			const telemetry = { track: vi.fn() } as unknown as TelemetryProxy;

			await registerAndInvoke(server, 'helper_err_tool', async () =>
				trackAndReturnToolError(
					telemetry,
					{ tool_name: 'helper_err_tool' },
					new Error('Duplicate name'),
				),
			);

			expect(eventService.emit).toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({
					toolName: 'helper_err_tool',
					status: 'error',
					errorMessage: 'Duplicate name',
				}),
			);
		});

		it('should emit `mcp-tool-called` with the calling user and OAuth client', async () => {
			// `clientId` is the client the OAuth token was issued to, so usage can be
			// attributed per client. `clientName` is only what the client calls itself.
			const user = mcpUser();
			const server = await mcpService.getServer(user, mcpFeatureFlags());

			await registerAndInvoke(
				server,
				'my_tool',
				async () => ({ content: [{ type: 'text', text: 'ok' }] }),
				{},
				{
					clientInfo: { name: 'Claude', version: '1.2.3' },
					auth: {
						grantedScopes: undefined,
						caller: { authType: 'oauth', clientId: 'client-abc' },
					},
				},
			);

			expect(eventService.emit).toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({
					user,
					toolName: 'my_tool',
					authType: 'oauth',
					clientId: 'client-abc',
					clientName: 'Claude',
				}),
			);
		});

		it('should emit `mcp-tool-called` with the OAuth client when a tool fails', async () => {
			const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());

			await expect(
				registerAndInvoke(
					server,
					'err_tool',
					async () => {
						throw new Error('boom');
					},
					{},
					{
						auth: {
							grantedScopes: undefined,
							caller: { authType: 'oauth', clientId: 'client-abc' },
						},
					},
				),
			).rejects.toThrow('boom');

			expect(eventService.emit).toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({
					toolName: 'err_tool',
					status: 'error',
					authType: 'oauth',
					clientId: 'client-abc',
				}),
			);
		});

		it('should pass the resolved auth through to every tool the server registers', async () => {
			const user = mcpUser();
			const registrarSpy = vi.spyOn(mcpService, 'createToolRegistrar');
			const auth = {
				grantedScopes: undefined,
				caller: { authType: 'oauth' as const, clientId: 'client-abc' },
			};

			await mcpService.getServer(user, mcpFeatureFlags(), { name: 'Cursor' }, auth);

			expect(registrarSpy).toHaveBeenCalledWith(
				expect.anything(),
				user,
				{ name: 'Cursor' },
				auth,
				{},
			);
		});

		describe('login id of the caller', () => {
			const loginCtx = (): OperationContext => ({
				security: mock<SecurityContext>({
					subIdentityId: 'login-1',
					subjectClaim: { sourceId: 'source-1', issuer: 'https://idp.example', subject: 'bot' },
				}),
			});

			it('should pass the operation context to the registrar', async () => {
				const registrarSpy = vi.spyOn(mcpService, 'createToolRegistrar');
				const ctx = loginCtx();

				await mcpService.getServer(mcpUser(), mcpFeatureFlags(), undefined, undefined, ctx);

				expect(registrarSpy.mock.calls[0][4]).toBe(ctx);
			});

			it('should pass the operation context to the tools the server registers', async () => {
				const tools = new Map<string, ToolDefinition<ToolShape, ToolHandlerResult>>();
				const createRegistrar = mcpService.createToolRegistrar.bind(mcpService);
				vi.spyOn(mcpService, 'createToolRegistrar').mockImplementation((...args) => {
					const register = createRegistrar(...args);
					return (tool) => {
						tools.set(tool.name, tool);
						return register(tool);
					};
				});
				const ctx = loginCtx();
				const credentialsService = Container.get(CredentialsService);

				await mcpService.getServer(mcpUser(), mcpFeatureFlags(), undefined, undefined, ctx);
				await tools
					.get('update_credential_description')
					?.handler({ credentialId: 'cred-1', description: 'Reporting' });

				expect(vi.mocked(credentialsService.updateDescription).mock.calls[0][3]).toBe(ctx);
			});

			it.each([
				['succeeds', async () => ({ content: [{ type: 'text' as const, text: 'ok' }] })],
				[
					'throws',
					async () => {
						throw new Error('boom');
					},
				],
			])(
				'should emit `mcp-tool-called` with the login and its source when a tool %s',
				async (_, impl) => {
					const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());

					await registerAndInvoke(server, 'my_tool', impl, {}, { ctx: loginCtx() }).catch(
						() => undefined,
					);

					expect(eventService.emit).toHaveBeenCalledWith(
						'mcp-tool-called',
						expect.objectContaining({
							toolName: 'my_tool',
							loginId: 'login-1',
							loginSourceId: 'source-1',
						}),
					);
				},
			);

			it('should emit `mcp-tool-called` without a login id when there is no context', async () => {
				const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());

				await registerAndInvoke(server, 'my_tool', async () => ({
					content: [{ type: 'text', text: 'ok' }],
				}));

				const [, payload] = vi
					.mocked(eventService.emit)
					.mock.calls.find(([name]) => name === 'mcp-tool-called')!;
				expect(payload).toMatchObject({ toolName: 'my_tool' });
				expect((payload as { loginId?: string }).loginId).toBeUndefined();
				expect(payload).not.toHaveProperty('loginSourceId');
			});
		});

		describe('get_workflow_execution data size limit', () => {
			const captureTools = () => {
				const tools = new Map<string, ToolDefinition<ToolShape, ToolHandlerResult>>();
				const createRegistrar = mcpService.createToolRegistrar.bind(mcpService);
				vi.spyOn(mcpService, 'createToolRegistrar').mockImplementation((...args) => {
					const register = createRegistrar(...args);
					return (tool) => {
						tools.set(tool.name, tool);
						return register(tool);
					};
				});
				return tools;
			};

			it('should pass EXECUTIONS_DATA_MAX_DISPLAY_SIZE as the data size limit when includeData is true', async () => {
				const maxDisplaySize = 1024;
				Object.assign(executionsConfig, { maxDisplaySize });
				const executionService = Container.get(ExecutionService);
				const workflowFinderService = Container.get(WorkflowFinderService);
				vi.mocked(workflowFinderService.findWorkflowForUser).mockResolvedValue(
					createWorkflow({ id: 'workflow-1', settings: { availableInMCP: true } }),
				);
				vi.mocked(executionService.findOneAcrossEngines).mockResolvedValue(undefined);
				const tools = captureTools();

				await mcpService.getServer(mcpUser(), mcpFeatureFlags());
				const getExecutionTool = tools.get('get_workflow_execution');
				expect(getExecutionTool).toBeDefined();

				await getExecutionTool!.handler(
					{ workflowId: 'workflow-1', executionId: 'execution-1', includeData: true },
					{} as never,
				);

				expect(executionService.findOneAcrossEngines).toHaveBeenCalledWith(
					'execution-1',
					['workflow-1'],
					expect.objectContaining({ includeData: true, maxDataSizeBytes: maxDisplaySize }),
				);
			});
		});

		it('should report an API-key call as such, with no OAuth client', async () => {
			// One MCP API key exists per user, so there is no client to name and no
			// per-key identifier worth reporting beyond the user itself.
			const server = await mcpService.getServer(mcpUser(), mcpFeatureFlags());

			await registerAndInvoke(
				server,
				'my_tool',
				async () => ({ content: [{ type: 'text', text: 'ok' }] }),
				{},
				{ auth: { grantedScopes: undefined, caller: { authType: 'api_key' } } },
			);

			expect(eventService.emit).toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({ authType: 'api_key' }),
			);
			expect(eventService.emit).not.toHaveBeenCalledWith(
				'mcp-tool-called',
				expect.objectContaining({ clientId: expect.anything() }),
			);
		});

		it('should not register builder tools when mcpBuilderEnabled is false', async () => {
			const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
			const nodeCatalogService = mockInstance(NodeCatalogService);

			const service = new McpService(
				mockLogger(),
				executionsConfig,
				instanceSettings,
				mockInstance(WorkflowFinderService),
				mockInstance(WorkflowService),
				mockInstance(UrlService),
				mockInstance(CredentialsService),
				mockInstance(CredentialsFinderService),
				activeExecutions,
				mockInstance(GlobalConfig, {
					endpoints: {
						webhook: '/webhook',
						webhookTest: '/webhook-test',
						mcpBuilderEnabled: false,
					},
				}),
				mockInstance(TelemetryProxy),
				mockInstance(WorkflowRunner),
				mockInstance(RoleService),
				mockInstance(ProjectService),
				nodeCatalogService,
				mockInstance(WorkflowCreationService),
				mockInstance(NodeTypesProxy),
				mockInstance(ProjectRepository),
				mockInstance(FolderFinderService),
				mockInstance(SharedWorkflowRepository),
				mockInstance(ExecutionService),
				mockInstance(ExecutionListService),
				mockInstance(DataTableProxyService),
				mockInstance(CollaborationService),
				mockInstance(NodeResourceExplorerService),
				mockInstance(TagService),
				mockInstance(LicenseState),
				mockInstance(PostHogClient),
				mockInstance(WorkflowHistoryService),
				mockInstance(WorkflowsConfig),
				mockInstance(WorkflowPublishedDataService),
				mockInstance(ErrorWorkflowValidationService),
				mockAiGatewayService(),
				mockInstance(McpPostSaveMetricsService),
				mockModuleRegistry(),
				mockInstance(EventService),
				mockInstance(FolderService),
				mockInstance(AiPreferenceService),
				mockInstance(McpConfig),
				mockInstance(ExecutionRedactionServiceProxy),
				mockInstance(InstanceWriteAccessService),
				mockInstance(McpPreferencesNoteService),
				mockInstance(WorkflowPublicationStatusService),
			);

			const server = await service.getServer(user, mcpFeatureFlags());
			expect(server).toBeDefined();
			// Builder tools service should NOT have been initialized
			expect(nodeCatalogService.initialize).not.toHaveBeenCalled();
		});

		it('should register builder tools when mcpBuilderEnabled is true', async () => {
			const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
			const nodeCatalogService = mockInstance(NodeCatalogService);

			const service = new McpService(
				mockLogger(),
				executionsConfig,
				instanceSettings,
				mockInstance(WorkflowFinderService),
				mockInstance(WorkflowService),
				mockInstance(UrlService),
				mockInstance(CredentialsService),
				mockInstance(CredentialsFinderService),
				activeExecutions,
				mockInstance(GlobalConfig, {
					endpoints: {
						webhook: '/webhook',
						webhookTest: '/webhook-test',
						mcpBuilderEnabled: true,
					},
				}),
				mockInstance(TelemetryProxy),
				mockInstance(WorkflowRunner),
				mockInstance(RoleService),
				mockInstance(ProjectService),
				nodeCatalogService,
				mockInstance(WorkflowCreationService),
				mockInstance(NodeTypesProxy),
				mockInstance(ProjectRepository),
				mockInstance(FolderFinderService),
				mockInstance(SharedWorkflowRepository),
				mockInstance(ExecutionService),
				mockInstance(ExecutionListService),
				mockInstance(DataTableProxyService),
				mockInstance(CollaborationService),
				mockInstance(NodeResourceExplorerService),
				mockInstance(TagService),
				mockInstance(LicenseState),
				mockInstance(PostHogClient),
				mockInstance(WorkflowHistoryService),
				mockInstance(WorkflowsConfig),
				mockInstance(WorkflowPublishedDataService),
				mockInstance(ErrorWorkflowValidationService),
				mockAiGatewayService(),
				mockInstance(McpPostSaveMetricsService),
				mockModuleRegistry(),
				mockInstance(EventService),
				mockInstance(FolderService),
				mockInstance(AiPreferenceService),
				mockInstance(McpConfig),
				mockInstance(ExecutionRedactionServiceProxy),
				mockInstance(InstanceWriteAccessService),
				mockInstance(McpPreferencesNoteService),
				mockInstance(WorkflowPublicationStatusService),
			);

			const server = await service.getServer(user, mcpFeatureFlags());
			expect(server).toBeDefined();
			// Builder tools service should have been initialized
			expect(nodeCatalogService.initialize).toHaveBeenCalled();
		});

		it('propagates configured maxWorkflowCodeLength into builder tool schemas', async () => {
			const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
			const customLimit = 600_000;
			const service = new McpService(
				mockLogger(),
				executionsConfig,
				instanceSettings,
				mockInstance(WorkflowFinderService),
				mockInstance(WorkflowService),
				mockInstance(UrlService),
				mockInstance(CredentialsService),
				mockInstance(CredentialsFinderService),
				activeExecutions,
				mockInstance(GlobalConfig, {
					endpoints: {
						webhook: '/webhook',
						webhookTest: '/webhook-test',
						mcpBuilderEnabled: true,
					},
				}),
				mockInstance(TelemetryProxy),
				mockInstance(WorkflowRunner),
				mockInstance(RoleService),
				mockInstance(ProjectService),
				mockInstance(NodeCatalogService),
				mockInstance(WorkflowCreationService),
				mockInstance(NodeTypesProxy),
				mockInstance(ProjectRepository),
				mockInstance(FolderFinderService),
				mockInstance(SharedWorkflowRepository),
				mockInstance(ExecutionService),
				mockInstance(ExecutionListService),
				mockInstance(DataTableProxyService),
				mockInstance(CollaborationService),
				mockInstance(NodeResourceExplorerService),
				mockInstance(TagService),
				mockInstance(LicenseState),
				mockInstance(PostHogClient),
				mockInstance(WorkflowHistoryService),
				mockInstance(WorkflowsConfig),
				mockInstance(WorkflowPublishedDataService),
				mockInstance(ErrorWorkflowValidationService),
				mockAiGatewayService(),
				mockInstance(McpPostSaveMetricsService),
				mockModuleRegistry(),
				mockInstance(EventService),
				mockInstance(FolderService),
				mockInstance(AiPreferenceService),
				mockInstance(McpConfig, { maxWorkflowCodeLength: customLimit }),
				mockInstance(ExecutionRedactionServiceProxy),
				mockInstance(InstanceWriteAccessService),
				mockInstance(McpPreferencesNoteService),
				mockInstance(WorkflowPublicationStatusService),
			);

			const tools = new Map<string, ToolDefinition<ToolShape, ToolHandlerResult>>();
			const createRegistrar = service.createToolRegistrar.bind(service);
			vi.spyOn(service, 'createToolRegistrar').mockImplementation((...args) => {
				const register = createRegistrar(...args);
				return (tool) => {
					tools.set(tool.name, tool);
					return register(tool);
				};
			});

			await service.getServer(user, mcpFeatureFlags());

			for (const toolName of ['validate_workflow', 'create_workflow_from_code']) {
				const codeSchema = tools.get(toolName)?.config.inputSchema?.code as z.ZodString | undefined;
				expect(codeSchema).toBeDefined();
				expect(codeSchema?.description).toContain(`Max ${customLimit} characters.`);
				expect(codeSchema?.safeParse('a'.repeat(customLimit)).success).toBe(true);
				expect(codeSchema?.safeParse('a'.repeat(customLimit + 1)).success).toBe(false);
			}
		});

		it('falls back to the default maxWorkflowCodeLength when McpConfig leaves it unset', async () => {
			const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
			const service = new McpService(
				mockLogger(),
				executionsConfig,
				instanceSettings,
				mockInstance(WorkflowFinderService),
				mockInstance(WorkflowService),
				mockInstance(UrlService),
				mockInstance(CredentialsService),
				mockInstance(CredentialsFinderService),
				activeExecutions,
				mockInstance(GlobalConfig, {
					endpoints: {
						webhook: '/webhook',
						webhookTest: '/webhook-test',
						mcpBuilderEnabled: true,
					},
				}),
				mockInstance(TelemetryProxy),
				mockInstance(WorkflowRunner),
				mockInstance(RoleService),
				mockInstance(ProjectService),
				mockInstance(NodeCatalogService),
				mockInstance(WorkflowCreationService),
				mockInstance(NodeTypesProxy),
				mockInstance(ProjectRepository),
				mockInstance(FolderFinderService),
				mockInstance(SharedWorkflowRepository),
				mockInstance(ExecutionService),
				mockInstance(ExecutionListService),
				mockInstance(DataTableProxyService),
				mockInstance(CollaborationService),
				mockInstance(NodeResourceExplorerService),
				mockInstance(TagService),
				mockInstance(LicenseState),
				mockInstance(PostHogClient),
				mockInstance(WorkflowHistoryService),
				mockInstance(WorkflowsConfig),
				mockInstance(WorkflowPublishedDataService),
				mockInstance(ErrorWorkflowValidationService),
				mockAiGatewayService(),
				mockInstance(McpPostSaveMetricsService),
				mockModuleRegistry(),
				mockInstance(EventService),
				mockInstance(FolderService),
				mockInstance(AiPreferenceService),
				mockInstance(McpConfig),
				mockInstance(ExecutionRedactionServiceProxy),
				mockInstance(InstanceWriteAccessService),
				mockInstance(McpPreferencesNoteService),
				mockInstance(WorkflowPublicationStatusService),
			);

			const tools = new Map<string, ToolDefinition<ToolShape, ToolHandlerResult>>();
			const createRegistrar = service.createToolRegistrar.bind(service);
			vi.spyOn(service, 'createToolRegistrar').mockImplementation((...args) => {
				const register = createRegistrar(...args);
				return (tool) => {
					tools.set(tool.name, tool);
					return register(tool);
				};
			});

			await service.getServer(user, mcpFeatureFlags());

			for (const toolName of ['validate_workflow', 'create_workflow_from_code']) {
				const codeSchema = tools.get(toolName)?.config.inputSchema?.code as z.ZodString | undefined;
				expect(codeSchema).toBeDefined();
				expect(codeSchema?.description).toContain('Max 300000 characters.');
				expect(codeSchema?.safeParse('a'.repeat(300_000)).success).toBe(true);
				expect(codeSchema?.safeParse('a'.repeat(300_001)).success).toBe(false);
			}
		});

		describe('MCP Apps integration', () => {
			const flags = mcpFeatureFlags();
			const createAttempt = TELEMETRY_EVENT.MCP.WORKFLOW_CREATE_ATTEMPTED;
			type BuildServiceOpts = {
				appsEnabled?: boolean;
				builderEnabled?: boolean;
				diagnosticsEnabled?: boolean;
				instanceBaseUrl?: string;
				postHogClient?: Mocked<PostHogClient>;
				telemetry?: Mocked<TelemetryProxy>;
			};

			const buildService = ({
				appsEnabled = true,
				builderEnabled = true,
				diagnosticsEnabled = true,
				instanceBaseUrl = 'https://n8n.test',
				postHogClient = mockInstance(PostHogClient),
				telemetry = mockInstance(TelemetryProxy),
			}: BuildServiceOpts = {}) => {
				const urlService = mockInstance(UrlService);
				(urlService.getInstanceBaseUrl as Mock).mockReturnValue(instanceBaseUrl);

				return new McpService(
					mockLogger(),
					executionsConfig,
					instanceSettings,
					mockInstance(WorkflowFinderService),
					mockInstance(WorkflowService),
					urlService,
					mockInstance(CredentialsService),
					mockInstance(CredentialsFinderService),
					activeExecutions,
					mockInstance(GlobalConfig, {
						endpoints: {
							webhook: '/webhook',
							webhookTest: '/webhook-test',
							rest: 'rest',
							mcpAppsEnabled: appsEnabled,
							mcpBuilderEnabled: builderEnabled,
						},
						diagnostics: {
							enabled: diagnosticsEnabled,
							frontendConfig: 'test-key;https://telemetry.n8n.io',
						},
					}),
					telemetry,
					mockInstance(WorkflowRunner),
					mockInstance(RoleService),
					mockInstance(ProjectService),
					mockInstance(NodeCatalogService),
					mockInstance(WorkflowCreationService),
					mockInstance(NodeTypesProxy),
					mockInstance(ProjectRepository),
					mockInstance(FolderFinderService),
					mockInstance(SharedWorkflowRepository),
					mockInstance(ExecutionService),
					mockInstance(ExecutionListService),
					mockInstance(DataTableProxyService),
					mockInstance(CollaborationService),
					mockInstance(NodeResourceExplorerService),
					mockInstance(TagService),
					mockInstance(LicenseState),
					postHogClient,
					mockInstance(WorkflowHistoryService),
					mockInstance(WorkflowsConfig),
					mockInstance(WorkflowPublishedDataService),
					mockInstance(ErrorWorkflowValidationService),
					mockAiGatewayService(),
					mockInstance(McpPostSaveMetricsService),
					mockModuleRegistry(),
					mockInstance(EventService),
					mockInstance(FolderService),
					mockInstance(AiPreferenceService),
					mockInstance(McpConfig),
					mockInstance(ExecutionRedactionServiceProxy),
					mockInstance(InstanceWriteAccessService),
					mockInstance(McpPreferencesNoteService),
					mockInstance(WorkflowPublicationStatusService),
				);
			};

			const registeredCreateTool = (server: unknown) =>
				(
					server as {
						_registeredTools: Record<
							string,
							{ _meta?: Record<string, unknown>; handler: ToolDefinition['handler'] }
						>;
					}
				)._registeredTools.create_workflow_from_code;

			beforeEach(() => {
				(registerWorkflowPreviewApp as Mock).mockClear();
			});

			it.each([
				{ variant: 'control', registered: false },
				{ variant: 'test', registered: true },
			] as const)('tracks $variant on create', async ({ variant, registered }) => {
				const postHogClient = mock<PostHogClient>();
				postHogClient.getFeatureFlagForInstance.mockResolvedValue(variant);
				const telemetry = mock<TelemetryProxy>();
				const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
				const result = {
					content: [],
					structuredContent: { workflowId: 'wf-42', url: 'https://n8n.test/workflow/wf-42' },
				};
				vi.spyOn(createWorkflowTool, 'createCreateWorkflowFromCodeTool').mockReturnValue({
					name: 'create_workflow_from_code',
					config: {},
					handler: async () => result,
				});
				const server = await buildService({ postHogClient, telemetry }).getServer(user, flags, {
					name: 'Test client',
					version: '1.0',
				});
				const create = registeredCreateTool(server);

				expect(registerWorkflowPreviewApp).toHaveBeenCalledTimes(registered ? 1 : 0);
				expect(create._meta?.ui).toEqual(
					registered ? { resourceUri: WORKFLOW_PREVIEW_APP_URI } : undefined,
				);
				expect(telemetry.track).not.toHaveBeenCalled();
				await expect(create.handler({ code: 'workflow' })).resolves.toEqual(result);
				expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(createAttempt, {
					user_id: 'user-1',
					client_name: 'Test client',
					client_version: '1.0',
					variant,
					'$feature/179_mcp_workflow_preview': variant,
					preview_registered: registered,
					status: 'success',
					workflow_id: 'wf-42',
				});
			});

			it('records a thrown create error without sending input or error details', async () => {
				const postHogClient = mock<PostHogClient>();
				postHogClient.getFeatureFlagForInstance.mockResolvedValue('control');
				const telemetry = mock<TelemetryProxy>();
				const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
				telemetry.track.mockImplementation(() => {
					throw new Error('Telemetry failed');
				});
				const error = new Error('Create failed');
				vi.spyOn(createWorkflowTool, 'createCreateWorkflowFromCodeTool').mockReturnValue({
					name: 'create_workflow_from_code',
					config: {},
					handler: vi.fn().mockRejectedValue(error),
				});
				const server = await buildService({ postHogClient, telemetry }).getServer(user, flags);

				const create = registeredCreateTool(server);
				await expect(create.handler({ code: 'workflow' })).rejects.toBe(error);
				expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(createAttempt, {
					user_id: 'user-1',
					variant: 'control',
					'$feature/179_mcp_workflow_preview': 'control',
					preview_registered: false,
					status: 'error',
				});
			});

			it.each([false, 'unexpected', new Error('Flags unavailable')])(
				'keeps the preview without assigning a group for %s',
				async (flag) => {
					const postHogClient = mock<PostHogClient>();
					const resolveFlag = postHogClient.getFeatureFlagForInstance;
					if (flag instanceof Error) resolveFlag.mockRejectedValue(flag);
					else resolveFlag.mockResolvedValue(flag);
					const telemetry = mock<TelemetryProxy>();
					const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
					const server = await buildService({ postHogClient, telemetry }).getServer(user, flags);

					const create = registeredCreateTool(server);
					const result = await create.handler({ code: '', folderId: 'folder' });
					expect(result.isError).toBe(true);
					expect(registerWorkflowPreviewApp).toHaveBeenCalledTimes(1);
					expect(telemetry.track).toHaveBeenCalledWith(createAttempt, {
						user_id: 'user-1',
						variant: 'unassigned',
						preview_registered: true,
						status: 'error',
					});
				},
			);

			it('registers the preview app and marks the create tool with the app resource', async () => {
				const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
				const postHogClient = mockInstance(PostHogClient);

				const service = buildService({ postHogClient });
				const server = await service.getServer(user, flags);

				expect(registerWorkflowPreviewApp).toHaveBeenCalledTimes(1);
				const [, appOptions] = (registerWorkflowPreviewApp as Mock).mock.calls[0] as [
					unknown,
					{
						instanceOrigin: string;
						telemetry: Record<string, unknown>;
					},
				];
				expect(appOptions.instanceOrigin).toBe('https://n8n.test');
				expect(appOptions.telemetry).toEqual(
					expect.objectContaining({
						enabled: true,
						writeKey: 'test-key',
						dataPlaneUrl: 'https://n8n.test/rest/telemetry/proxy',
						configUrl: 'https://n8n.test/rest/telemetry/rudderstack',
						instanceId: 'test-instance-id',
						versionCli: expect.any(String),
					}),
				);

				expect(registeredCreateTool(server)?._meta).toMatchObject({
					ui: { resourceUri: WORKFLOW_PREVIEW_APP_URI },
				});

				expect(postHogClient.getFeatureFlagForInstance).toHaveBeenCalledWith(
					'179_mcp_workflow_preview',
				);
				expect(postHogClient.getFeatureFlags).not.toHaveBeenCalled();
			});

			it('does not inject write key or telemetry URLs when diagnostics are disabled', async () => {
				const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
				const postHogClient = mock<PostHogClient>();
				const telemetry = mock<TelemetryProxy>();
				const service = buildService({ diagnosticsEnabled: false, postHogClient, telemetry });

				const server = await service.getServer(user, flags);
				await registeredCreateTool(server).handler({ code: '', folderId: 'folder' });
				expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
				expect(telemetry.track).not.toHaveBeenCalledWith(createAttempt, expect.anything());

				const [, appOptions] = (registerWorkflowPreviewApp as Mock).mock.calls[0] as [
					unknown,
					{ instanceOrigin?: string; telemetry: Record<string, unknown> },
				];
				expect(appOptions.instanceOrigin).toBeUndefined();
				expect(appOptions.telemetry).toEqual(
					expect.objectContaining({
						enabled: false,
						writeKey: '',
						dataPlaneUrl: '',
						configUrl: '',
					}),
				);
			});

			it('disables app telemetry when the telemetry proxy URL is invalid', async () => {
				const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
				const service = buildService({ instanceBaseUrl: 'not-a-url' });

				await service.getServer(user, flags);

				const [, appOptions] = (registerWorkflowPreviewApp as Mock).mock.calls[0] as [
					unknown,
					{ instanceOrigin?: string; telemetry: Record<string, unknown> },
				];
				expect(appOptions.instanceOrigin).toBeUndefined();
				expect(appOptions.telemetry).toEqual(
					expect.objectContaining({
						enabled: false,
						writeKey: '',
						dataPlaneUrl: '',
						configUrl: '',
					}),
				);
			});

			it('tracks render requested when the preview resource is read', async () => {
				const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
				const telemetry = mockInstance(TelemetryProxy);

				const service = buildService({ telemetry });
				await service.getServer(user, flags, { name: 'Claude Desktop', version: '1.2.3' });

				const [, appOptions] = (registerWorkflowPreviewApp as Mock).mock.calls[0] as [
					unknown,
					{ onResourceRead: () => void },
				];
				appOptions.onResourceRead();

				expect(telemetry.track).toHaveBeenCalledWith(MCP_PREVIEW_RENDER_REQUESTED_EVENT, {
					user_id: 'user-1',
					client_name: 'Claude Desktop',
					client_version: '1.2.3',
				});
			});

			it('registers the create tool without the preview app when N8N_MCP_APPS_ENABLED is false', async () => {
				const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });

				const postHogClient = mock<PostHogClient>();
				postHogClient.getFeatureFlagForInstance.mockResolvedValue('test');
				const telemetry = mock<TelemetryProxy>();
				const service = buildService({ appsEnabled: false, postHogClient, telemetry });
				const server = await service.getServer(user, flags);
				await registeredCreateTool(server).handler({ code: '', folderId: 'folder' });

				expect(registerWorkflowPreviewApp).not.toHaveBeenCalled();
				expect(registeredCreateTool(server)._meta).toBeUndefined();
				expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
				expect(telemetry.track).not.toHaveBeenCalledWith(createAttempt, expect.anything());
			});

			it.each([
				{ builderEnabled: false, grantedScopes: undefined },
				{ builderEnabled: true, grantedScopes: ['workflow:read'] },
			])('skips ineligible grants: %o', async ({ builderEnabled, grantedScopes }) => {
				const user = Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
				const postHogClient = mock<PostHogClient>();
				const service = buildService({ builderEnabled, postHogClient });
				const server = await service.getServer(user, flags, undefined, { grantedScopes });

				expect(registeredCreateTool(server)).toBeUndefined();
				expect(registerWorkflowPreviewApp).not.toHaveBeenCalled();
				expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
			});
		});
	});

	describe('workflow forms', () => {
		const user = () => Object.assign(new User(), { id: 'user-1', role: GLOBAL_MEMBER_ROLE });
		const formNodes = (title: string) => [
			{
				id: 'form',
				name: 'Form',
				type: FORM_TRIGGER_NODE_TYPE,
				typeVersion: 2.5,
				position: [0, 0] as [number, number],
				parameters: {
					formTitle: title,
					formFields: { values: [{ fieldLabel: 'Item', requiredField: true }] },
				},
			},
		];
		const formWorkflow = createWorkflow({
			id: 'wf-1',
			activeVersionId: 'v-1',
			settings: { availableInMCP: true },
			activeVersion: { versionId: 'v-1', nodes: formNodes('Order equipment') } as never,
		});
		const call = async (server: McpServer, name: string, args: unknown) =>
			await (
				(server as unknown as { _registeredTools: Record<string, { handler: unknown }> })
					._registeredTools[name].handler as (a: unknown, e: unknown) => Promise<unknown>
			)(args, {});
		const toolNames = (server: McpServer) =>
			Object.keys((server as unknown as { _registeredTools: object })._registeredTools);
		const submit = async (server: McpServer) =>
			await call(server, 'submit_workflow_form', {
				workflowId: 'wf-1',
				values: { 'field-0': 'Monitor' },
			});
		const runEndsWith = (status: IRun['status'], error?: Error) => {
			const data = createEmptyRunExecutionData();
			if (error) data.resultData.error = error as never;
			vi.mocked(activeExecutions.getPostExecutePromise).mockResolvedValue({ status, data } as IRun);
		};

		beforeEach(() => {
			Container.get(McpConfig).workflowFormsEnabled = true;
			Container.get(GlobalConfig).endpoints.mcpAppsEnabled = true;
			Container.get(WorkflowsConfig).useWorkflowPublicationService = false;
			vi.mocked(Container.get(WorkflowFinderService).findWorkflowForUser).mockResolvedValue(
				formWorkflow,
			);
			vi.mocked(executeWorkflow).mockResolvedValue({ executionId: 'exec-1', status: 'started' });
			vi.mocked(activeExecutions.has).mockReturnValue(true);
		});

		it('registers one open tool and the submit tool without looking up workflows', async () => {
			const server = await mcpService.getServer(user(), mcpFeatureFlags());

			expect(toolNames(server)).toEqual(
				expect.arrayContaining(['open_workflow_form', 'submit_workflow_form']),
			);
			expect(Container.get(WorkflowFinderService).findWorkflowForUser).not.toHaveBeenCalled();
		});

		it('registers nothing while the forms are turned off', async () => {
			Container.get(McpConfig).workflowFormsEnabled = false;
			const server = await mcpService.getServer(user(), mcpFeatureFlags());

			expect(toolNames(server)).not.toContain('open_workflow_form');
			expect(toolNames(server)).not.toContain('submit_workflow_form');
		});

		it('opens the form of the published version under the publication service', async () => {
			Container.get(WorkflowsConfig).useWorkflowPublicationService = true;
			vi.mocked(
				Container.get(WorkflowPublishedDataService).getPublishedWorkflowData,
			).mockResolvedValue({ publishedVersion: { nodes: formNodes('Published title') } } as never);
			const server = await mcpService.getServer(user(), mcpFeatureFlags());

			expect(
				await call(server, 'open_workflow_form', { workflowId: 'wf-1', values: { Item: 'Desk' } }),
			).toMatchObject({
				structuredContent: { title: 'Published title', values: { 'field-0': 'Desk' } },
			});
		});

		it('submits by running the published workflow and waiting for it', async () => {
			runEndsWith('success');
			const server = await mcpService.getServer(user(), mcpFeatureFlags());

			expect(await submit(server)).toEqual({
				content: [{ type: 'text', text: 'The workflow ran successfully.' }],
			});
			expect(executeWorkflow).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				expect.anything(),
				mcpService,
				expect.anything(),
				expect.anything(),
				'wf-1',
				{ formData: { Item: 'Monitor' } },
				'production',
				'Form',
			);
		});

		it('says so when the run waits to continue later', async () => {
			runEndsWith('waiting');
			const server = await mcpService.getServer(user(), mcpFeatureFlags());

			expect(await submit(server)).toEqual({
				content: [{ type: 'text', text: 'The workflow started and is waiting to continue later.' }],
			});
		});

		it('reports a run that outlasts the reply wait as still running, without stopping it', async () => {
			vi.mocked(activeExecutions.getPostExecutePromise).mockRejectedValue(
				new McpExecutionTimeoutError('exec-1', 45_000),
			);
			const server = await mcpService.getServer(user(), mcpFeatureFlags());

			expect(await submit(server)).toEqual({
				content: [{ type: 'text', text: 'The workflow started and is still running.' }],
			});
			expect(activeExecutions.stopExecution).not.toHaveBeenCalled();
		});

		it('returns the error of a run that n8n refused to start, without waiting for it', async () => {
			vi.mocked(activeExecutions.has).mockReturnValue(false);
			const server = await mcpService.getServer(user(), mcpFeatureFlags());

			expect(await submit(server)).toEqual({
				isError: true,
				content: [{ type: 'text', text: 'Node "Save" failed' }],
			});
			expect(activeExecutions.getPostExecutePromise).not.toHaveBeenCalled();
		});

		it('reports a started run as still running when its result cannot be read', async () => {
			vi.mocked(activeExecutions.getPostExecutePromise).mockRejectedValue(new Error('gone'));
			const server = await mcpService.getServer(user(), mcpFeatureFlags());

			expect(await submit(server)).toEqual({
				content: [{ type: 'text', text: 'The workflow started and is still running.' }],
			});
		});

		it('returns the viewer-safe error of a failed run', async () => {
			runEndsWith('error', new Error('secret details'));
			const server = await mcpService.getServer(user(), mcpFeatureFlags());

			expect(await submit(server)).toEqual({
				isError: true,
				content: [{ type: 'text', text: 'Node "Save" failed' }],
			});
		});

		it.each(['crashed', 'canceled'] as const)(
			'reports a %s run as not finished',
			async (status) => {
				runEndsWith(status);
				const server = await mcpService.getServer(user(), mcpFeatureFlags());

				expect(await submit(server)).toEqual({
					isError: true,
					content: [{ type: 'text', text: `The workflow did not finish (${status}).` }],
				});
			},
		);

		it('lets a form submit run on a read-only instance, like a production execution', async () => {
			instanceWriteAccess.isReadOnly.mockReturnValue(true);
			runEndsWith('success');
			const server = await mcpService.getServer(user(), mcpFeatureFlags());

			expect(await submit(server)).not.toHaveProperty('isError');
		});
	});
});

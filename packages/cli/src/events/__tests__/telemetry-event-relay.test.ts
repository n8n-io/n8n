import type { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { EventService, type PostHogClient } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { EMPTY_CANVAS_GROUPS_FLAG } from '@n8n/api-types';
import { EngineConfig, type GlobalConfig } from '@n8n/config';
import {
	type CredentialsEntity,
	type CredentialsRepository,
	type DbConnection,
	type IWorkflowDb,
	type Person,
	type Project,
	type ProjectRelationRepository,
	type SharedWorkflowRepository,
	type User,
	type UserRepository,
	type WorkflowEntity,
	type WorkflowHistory,
	type WorkflowHistoryRepository,
	type WorkflowRepository,
	GLOBAL_MEMBER_ROLE,
	GLOBAL_OWNER_ROLE,
	In,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { TrustedSourceFacets } from '@n8n/inbound-auth';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { type BinaryDataConfig, InstanceSettings } from 'n8n-core';
import {
	createErrorExecutionData,
	createRunExecutionData,
	ERROR_MESSAGE_REDACTED_MESSAGE,
	type INode,
	type INodesGraphResult,
	type IRun,
	type ITaskData,
	type IWorkflowBase,
	NodeApiError,
	TelemetryHelpers,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { N8N_VERSION } from '@/constants';
import type { DynamicCredentialsProxy } from '@/credentials/dynamic-credentials-proxy';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { TelemetryEventRelay, getSemanticVersioning } from '@/events/relays/telemetry.event-relay';
import type { License } from '@/license';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { OtelConfig } from '@/modules/otel/otel.config';
import type { PolicyRule } from '@/modules/type-availability-policies/policy-rule.types';
import type { NodeTypes } from '@/node-types';
import type { OwnershipService } from '@/services/ownership.service';
import type { Telemetry } from '@/telemetry';
import { getCpuLimit, getMemoryLimit } from '@/utils/container-limits';
import { WorkflowEngineDefaults } from '@/workflows/workflow-engine-defaults';

// The runner may itself run in a container with limits.
vi.mock('@/utils/container-limits', () => ({
	getMemoryLimit: vi.fn(() => null),
	getCpuLimit: vi.fn(() => ({ limit: null, source: 'cgroup_v2' as const, weight: null })),
}));

const flushPromises = async () => await new Promise((resolve) => setImmediate(resolve));

const PLATFORM_ENV_VARS = [
	'ECS_CONTAINER_METADATA_URI_V4',
	'ECS_CONTAINER_METADATA_URI',
	'CONTAINER_APP_NAME',
	'WEBSITE_SITE_NAME',
	'K_SERVICE',
	'KUBERNETES_SERVICE_HOST',
];

const getDefaultInstanceSettingsLoaderConfig = () => ({
	ownerManagedByEnv: false,
	ssoManagedByEnv: false,
	securityPolicyManagedByEnv: false,
	logStreamingManagedByEnv: false,
	mcpManagedByEnv: false,
	communityPackagesManagedByEnv: false,
});

describe('TelemetryEventRelay', () => {
	const telemetry = mock<Telemetry>({
		sanitizeTelemetryProperties: vi.fn((data) => data),
	});
	const license = mock<License>();
	const licenseState = mock<LicenseState>();
	const globalConfig = mock<GlobalConfig>({
		deployment: {
			type: 'default',
			artifact: 'helm-chart/1.14.0',
		},
		userManagement: {
			emails: {
				mode: 'smtp',
			},
		},
		diagnostics: {
			enabled: true,
		},
		versionNotifications: {
			enabled: true,
		},
		publicApi: {
			disabled: false,
			swaggerUiDisabled: true,
		},
		executions: {
			mode: 'regular',
			timeout: -1,
			maxTimeout: 3600,
			saveDataOnError: 'all',
			saveDataOnSuccess: 'all',
			saveExecutionProgress: false,
			saveDataManualExecutions: true,
			pruneData: true,
			pruneDataMaxAge: 336,
		},
		endpoints: {
			disableProductionWebhooksOnMainProcess: false,
			metrics: {
				enable: true,
				includeDefaultMetrics: true,
				includeApiEndpoints: false,
				includeCacheMetrics: false,
				includeMessageEventBusMetrics: false,
				includeQueueMetrics: false,
				includeExecutionDataMetrics: false,
				includeWebhookMetrics: false,
				includeFormMetrics: false,
				includeWorkflowInfoMetrics: false,
			},
		},
		logging: {
			level: 'info',
			outputs: ['console'],
		},
		workflowHistoryCompaction: {
			batchDelayMs: 123,
			batchSize: 234,
			optimizingTimeWindowHours: 400,
			trimmingTimeWindowDays: 600,
		},
		host: 'localhost',
		generic: {
			timezone: 'UTC',
			releaseChannel: 'stable',
		},
		localization: { defaultLocale: 'en' },
		personalization: {
			enabled: true,
		},
		multiMainSetup: {
			enabled: false,
		},
		queue: {
			workerPool: { enabled: false },
		},
		taskRunners: {
			mode: 'external',
		},
		codeExecution: {
			backend: 'task-runners',
		},
		templates: {
			enabled: true,
		},
		ai: {
			enabled: false,
		},
		license: {
			tenantId: 1,
			autoRenewalEnabled: false,
			activationKey: '',
		},
		database: {
			type: 'sqlite',
		},
		instanceAi: {
			sandboxEnabled: false,
			sandboxProvider: 'n8n-sandbox',
			braveSearchApiKey: '',
			searxngUrl: '',
			model: 'anthropic/claude-sonnet-4',
			modelApiKey: '',
			modelUrl: '',
		},
		instanceSettingsLoader: getDefaultInstanceSettingsLoaderConfig(),
	});
	const binaryDataConfig = mock<BinaryDataConfig>({
		mode: 'filesystem',
		availableModes: ['filesystem', 's3'],
	});
	const instanceSettings = mockInstance(InstanceSettings, { isDocker: false, n8nFolder: '/test' });
	const workflowRepository = mock<WorkflowRepository>();
	const nodeTypes = mock<NodeTypes>();
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	const projectRelationRepository = mock<ProjectRelationRepository>();
	const credentialsRepository = mock<CredentialsRepository>();
	const dynamicCredentialsProxy = mock<DynamicCredentialsProxy>();
	const dbConnection = mock<DbConnection>();
	const loadNodesAndCredentials = mock<LoadNodesAndCredentials>();
	// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
	const postHogClient = mock<PostHogClient>();
	const ownershipService = mock<OwnershipService>();
	const moduleRegistry = mock<ModuleRegistry>();
	const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
	const userRepository = mock<UserRepository>();
	const eventService = new EventService();

	let telemetryEventRelay: TelemetryEventRelay;

	beforeAll(async () => {
		telemetryEventRelay = new TelemetryEventRelay(
			eventService,
			telemetry,
			license,
			licenseState,
			globalConfig,
			instanceSettings,
			binaryDataConfig,
			workflowRepository,
			nodeTypes,
			sharedWorkflowRepository,
			projectRelationRepository,
			credentialsRepository,
			dynamicCredentialsProxy,
			dbConnection,
			loadNodesAndCredentials,
			postHogClient,
			ownershipService,
			moduleRegistry,
			workflowHistoryRepository,
			userRepository,
		);

		await telemetryEventRelay.init();
	});

	beforeEach(() => {
		vi.clearAllMocks();
		// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
		postHogClient.getFeatureFlags.mockResolvedValue({ [EMPTY_CANVAS_GROUPS_FLAG]: true });
		ownershipService.hasInstanceOwner.mockResolvedValue(true);
		ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: 'owner123' }));
		globalConfig.diagnostics.enabled = true;
		Object.assign(globalConfig.instanceSettingsLoader, getDefaultInstanceSettingsLoaderConfig());
		const otelConfig = Container.get(OtelConfig);
		otelConfig.enabled = false;
		otelConfig.includeNodeSpans = true;
	});

	describe('init', () => {
		it('with diagnostics enabled, should init telemetry and register listeners', async () => {
			globalConfig.diagnostics.enabled = true;
			// Its own emitter, so later tests do not see every event tracked twice.
			const telemetryEventRelay = new TelemetryEventRelay(
				new EventService(),
				telemetry,
				license,
				licenseState,
				globalConfig,
				instanceSettings,
				binaryDataConfig,
				workflowRepository,
				nodeTypes,
				sharedWorkflowRepository,
				projectRelationRepository,
				credentialsRepository,
				dynamicCredentialsProxy,
				dbConnection,
				loadNodesAndCredentials,
				postHogClient,
				ownershipService,
				moduleRegistry,
				workflowHistoryRepository,
				userRepository,
			);
			const setupListenersSpy = vi.spyOn(telemetryEventRelay, 'setupListeners');

			await telemetryEventRelay.init();

			expect(telemetry.init).toHaveBeenCalled();
			expect(setupListenersSpy).toHaveBeenCalled();
		});

		// On its own emitter, so only the listeners this relay registered can answer.
		it('registers a listener for every trusted-source event', async () => {
			globalConfig.diagnostics.enabled = true;
			const ownEventService = new EventService();
			const telemetryEventRelay = new TelemetryEventRelay(
				ownEventService,
				telemetry,
				license,
				licenseState,
				globalConfig,
				instanceSettings,
				binaryDataConfig,
				workflowRepository,
				nodeTypes,
				sharedWorkflowRepository,
				projectRelationRepository,
				credentialsRepository,
				dynamicCredentialsProxy,
				dbConnection,
				loadNodesAndCredentials,
				postHogClient,
				ownershipService,
				moduleRegistry,
				workflowHistoryRepository,
				userRepository,
			);
			await telemetryEventRelay.init();
			const user = {
				id: 'user-1',
				email: 'owner@n8n.io',
				firstName: 'Own',
				lastName: 'Er',
				role: { slug: GLOBAL_OWNER_ROLE.slug },
			};
			const facets: TrustedSourceFacets = {
				discoveryMode: 'auto',
				clientKind: null,
				surfaces: ['public-api'],
				identitySubject: 'binding',
				linkByEmail: 'verified-only',
				provisionPerson: 'off',
				roleMappingMode: 'off',
			};

			ownEventService.emit('trusted-source-created', { user, sourceId: 's', issuer: 'i', facets });
			ownEventService.emit('trusted-source-updated', { user, sourceId: 's', issuer: 'i', facets });
			ownEventService.emit('trusted-source-deleted', { user, sourceId: 's', issuer: 'i' });
			ownEventService.emit('trusted-source-healthy', { sourceId: 's' });
			ownEventService.emit('trusted-source-first-authenticated', {
				sourceId: 's',
				surface: 'public-api',
			});

			const tracked = telemetry.track.mock.calls.map(([entry]) => entry);
			expect(tracked).toEqual([
				TELEMETRY_EVENT.TRUSTED_SOURCES.USER_CREATED_TRUSTED_SOURCE,
				TELEMETRY_EVENT.TRUSTED_SOURCES.USER_UPDATED_TRUSTED_SOURCE,
				TELEMETRY_EVENT.TRUSTED_SOURCES.USER_DELETED_TRUSTED_SOURCE,
				TELEMETRY_EVENT.TRUSTED_SOURCES.TRUSTED_SOURCE_BECAME_HEALTHY,
				TELEMETRY_EVENT.TRUSTED_SOURCES.TRUSTED_SOURCE_AUTHENTICATED_FIRST_REQUEST,
			]);
		});

		it('with diagnostics disabled, should neither init telemetry nor register listeners', async () => {
			globalConfig.diagnostics.enabled = false;
			const telemetryEventRelay = new TelemetryEventRelay(
				eventService,
				telemetry,
				license,
				licenseState,
				globalConfig,
				instanceSettings,
				binaryDataConfig,
				workflowRepository,
				nodeTypes,
				sharedWorkflowRepository,
				projectRelationRepository,
				credentialsRepository,
				dynamicCredentialsProxy,
				dbConnection,
				loadNodesAndCredentials,
				postHogClient,
				ownershipService,
				moduleRegistry,
				workflowHistoryRepository,
				userRepository,
			);
			const setupListenersSpy = vi.spyOn(telemetryEventRelay, 'setupListeners');

			await telemetryEventRelay.init();

			expect(telemetry.init).not.toHaveBeenCalled();
			expect(setupListenersSpy).not.toHaveBeenCalled();
		});
	});

	describe('memory guard events', () => {
		it('should track on `memory-guard-execution-stopped` event with the workflow owner and send it at once', async () => {
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(
				mock<Project>({ id: 'project123', type: 'personal' }),
			);
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValueOnce(
				mock<User>({ id: 'user123' }),
			);
			const event: RelayEventMap['memory-guard-execution-stopped'] = {
				executionId: 'execution123',
				workflowId: 'workflow123',
				mode: 'webhook',
				reason: 'critical',
				runningNodeType: 'n8n-nodes-base.httpRequest',
				largestDataNodeType: 'n8n-nodes-base.code',
				estimatedBytes: 300,
				memoryUsedBytes: 960,
				memoryLimitBytes: 1000,
				freedMemory: true,
				workflowDeactivationStarted: false,
			};

			eventService.emit('memory-guard-execution-stopped', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PLATFORM.MEMORY_GUARD_STOPPED_EXECUTION,
				{
					user_id: 'user123',
					workflow_id: 'workflow123',
					execution_mode: 'webhook',
					reason: 'critical',
					running_node_type: 'n8n-nodes-base.httpRequest',
					largest_data_node_type: 'n8n-nodes-base.code',
					estimated_bytes: 300,
					memory_used_bytes: 960,
					memory_limit_bytes: 1000,
					freed_memory: true,
					workflow_deactivation_started: false,
				},
			);
			expect(telemetry.flushQueue).toHaveBeenCalled();
		});

		it('should track on `memory-guard-execution-stopped` event with the instance owner for a team project', async () => {
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce(
				mock<Project>({ id: 'project123', type: 'team' }),
			);

			eventService.emit('memory-guard-execution-stopped', {
				executionId: 'execution123',
				workflowId: 'workflow123',
				mode: 'webhook',
				reason: 'threshold',
				runningNodeType: undefined,
				largestDataNodeType: undefined,
				estimatedBytes: 300,
				memoryUsedBytes: 960,
				memoryLimitBytes: 1000,
				freedMemory: false,
				workflowDeactivationStarted: false,
			});
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PLATFORM.MEMORY_GUARD_STOPPED_EXECUTION,
				expect.objectContaining({ user_id: 'owner123', workflow_id: 'workflow123' }),
			);
		});

		it('should track on `memory-guard-execution-stopped` event without a user when the owner lookup fails', async () => {
			ownershipService.getWorkflowProjectCached.mockRejectedValueOnce(new Error('db down'));

			eventService.emit('memory-guard-execution-stopped', {
				executionId: 'execution123',
				workflowId: 'workflow123',
				mode: 'webhook',
				reason: 'critical',
				runningNodeType: undefined,
				largestDataNodeType: undefined,
				estimatedBytes: 300,
				memoryUsedBytes: 960,
				memoryLimitBytes: 1000,
				freedMemory: true,
				workflowDeactivationStarted: false,
			});
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PLATFORM.MEMORY_GUARD_STOPPED_EXECUTION,
				expect.objectContaining({ user_id: undefined, workflow_id: 'workflow123' }),
			);
			expect(telemetry.flushQueue).toHaveBeenCalled();
		});
	});

	describe('project events', () => {
		it('should track on `team-project-updated` event', () => {
			const event: RelayEventMap['team-project-updated'] = {
				userId: 'user123',
				role: 'global:owner',
				members: [
					{ userId: 'user456', role: 'project:admin' },
					{ userId: 'user789', role: 'project:editor' },
				],
				projectId: 'project123',
			};

			eventService.emit('team-project-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('Project settings updated', {
				user_id: 'user123',
				role: 'global:owner',
				members: [
					{ user_id: 'user456', role: 'project:admin' },
					{ user_id: 'user789', role: 'project:editor' },
				],
				project_id: 'project123',
			});
		});

		it('should track on `team-project-updated` event without members', () => {
			const event: RelayEventMap['team-project-updated'] = {
				userId: 'user123',
				role: 'global:owner',
				projectId: 'project123',
			};

			eventService.emit('team-project-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('Project settings updated', {
				user_id: 'user123',
				role: 'global:owner',
				project_id: 'project123',
			});
		});

		it('should track project custom telemetry tag count on `team-project-updated` event', () => {
			const event: RelayEventMap['team-project-updated'] = {
				userId: 'user123',
				role: 'global:owner',
				projectId: 'project123',
				otelProjectCustomTagsCount: 2,
			};

			eventService.emit('team-project-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('Project settings updated', {
				user_id: 'user123',
				role: 'global:owner',
				project_id: 'project123',
				otel_project_custom_tags_count: 2,
			});
		});

		it('should track on `team-project-deleted` event', () => {
			const event: RelayEventMap['team-project-deleted'] = {
				userId: 'user123',
				role: 'global:owner',
				projectId: 'project123',
				removalType: 'delete',
			};

			eventService.emit('team-project-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted project', {
				user_id: 'user123',
				role: 'global:owner',
				project_id: 'project123',
				removal_type: 'delete',
				target_project_id: undefined,
			});
		});

		it('should track on `team-project-created` event', () => {
			const event: RelayEventMap['team-project-created'] = {
				userId: 'user123',
				role: 'global:owner',
			};

			eventService.emit('team-project-created', event);

			expect(telemetry.track).toHaveBeenCalledWith('User created project', {
				user_id: 'user123',
				role: 'global:owner',
			});
		});
	});

	describe('source control events', () => {
		it('should track on `source-control-settings-updated` event', () => {
			const event: RelayEventMap['source-control-settings-updated'] = {
				branchName: 'main',
				readOnlyInstance: false,
				repoType: 'github',
				connected: true,
				connectionType: 'ssh',
			};

			eventService.emit('source-control-settings-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated source control settings', {
				branch_name: 'main',
				read_only_instance: false,
				repo_type: 'github',
				connected: true,
				connection_type: 'ssh',
			});
		});

		it.each([
			['v2', TELEMETRY_EVENT.PROMOTIONS.USER_SWITCHED_TO_ENVIRONMENTS_V2],
			['v1', TELEMETRY_EVENT.PROMOTIONS.USER_SWITCHED_BACK_TO_ENVIRONMENTS_V1],
		] as const)(
			'should track the switch to %s on `source-control-environments-version-switched` event',
			(version, entry) => {
				eventService.emit('source-control-environments-version-switched', {
					userId: 'user123',
					version,
				});

				expect(telemetry.track).toHaveBeenCalledWith(entry, { user_id: 'user123' });
			},
		);

		it('should track on `source-control-user-started-pull-ui` event', () => {
			const event: RelayEventMap['source-control-user-started-pull-ui'] = {
				workflowUpdates: 5,
				workflowConflicts: 2,
				credConflicts: 1,
				publicApi: false,
			};

			eventService.emit('source-control-user-started-pull-ui', event);

			expect(telemetry.track).toHaveBeenCalledWith('User started pull via UI', {
				workflow_updates: 5,
				workflow_conflicts: 2,
				cred_conflicts: 1,
				public_api: false,
			});
		});

		it('should track on `source-control-user-started-pull-ui` event from a public API route', () => {
			const event: RelayEventMap['source-control-user-started-pull-ui'] = {
				workflowUpdates: 5,
				workflowConflicts: 2,
				credConflicts: 1,
				publicApi: 'other',
			};

			eventService.emit('source-control-user-started-pull-ui', event);

			expect(telemetry.track).toHaveBeenCalledWith('User started pull via UI', {
				workflow_updates: 5,
				workflow_conflicts: 2,
				cred_conflicts: 1,
				public_api: true,
				public_api_client: 'other',
			});
		});

		it('should track on `source-control-user-finished-pull-ui` event', () => {
			const event: RelayEventMap['source-control-user-finished-pull-ui'] = {
				userId: 'userId',
				workflowUpdates: 3,
			};

			eventService.emit('source-control-user-finished-pull-ui', event);

			expect(telemetry.track).toHaveBeenCalledWith('User finished pull via UI', {
				user_id: 'userId',
				workflow_updates: 3,
			});
		});

		it('should track on `source-control-user-pulled-api` event', () => {
			const event: RelayEventMap['source-control-user-pulled-api'] = {
				workflowUpdates: 2,
				forced: false,
			};

			eventService.emit('source-control-user-pulled-api', event);

			expect(telemetry.track).toHaveBeenCalledWith('User pulled via API', {
				workflow_updates: 2,
				forced: false,
			});
		});

		it('should track on `source-control-user-started-push-ui` event', () => {
			const event: RelayEventMap['source-control-user-started-push-ui'] = {
				userId: 'userId',
				workflowsEligible: 10,
				workflowsEligibleWithConflicts: 2,
				credsEligible: 5,
				credsEligibleWithConflicts: 1,
				variablesEligible: 3,
				publicApi: false,
			};

			eventService.emit('source-control-user-started-push-ui', event);

			expect(telemetry.track).toHaveBeenCalledWith('User started push via UI', {
				user_id: 'userId',
				workflows_eligible: 10,
				workflows_eligible_with_conflicts: 2,
				creds_eligible: 5,
				creds_eligible_with_conflicts: 1,
				variables_eligible: 3,
				public_api: false,
			});
		});

		it('should track on `source-control-user-started-push-ui` event from a public API route', () => {
			const event: RelayEventMap['source-control-user-started-push-ui'] = {
				userId: 'userId',
				workflowsEligible: 10,
				workflowsEligibleWithConflicts: 2,
				credsEligible: 5,
				credsEligibleWithConflicts: 1,
				variablesEligible: 3,
				publicApi: 'other',
			};

			eventService.emit('source-control-user-started-push-ui', event);

			expect(telemetry.track).toHaveBeenCalledWith('User started push via UI', {
				user_id: 'userId',
				workflows_eligible: 10,
				workflows_eligible_with_conflicts: 2,
				creds_eligible: 5,
				creds_eligible_with_conflicts: 1,
				variables_eligible: 3,
				public_api: true,
				public_api_client: 'other',
			});
		});

		it('should track on `source-control-user-finished-push-ui` event', () => {
			const event: RelayEventMap['source-control-user-finished-push-ui'] = {
				userId: 'userId',
				workflowsEligible: 10,
				workflowsPushed: 8,
				credsPushed: 5,
				variablesPushed: 3,
				publicApi: false,
			};

			eventService.emit('source-control-user-finished-push-ui', event);

			expect(telemetry.track).toHaveBeenCalledWith('User finished push via UI', {
				user_id: 'userId',
				workflows_eligible: 10,
				workflows_pushed: 8,
				creds_pushed: 5,
				variables_pushed: 3,
				public_api: false,
			});
		});

		it('should track on `source-control-user-finished-push-ui` event from a public API route', () => {
			const event: RelayEventMap['source-control-user-finished-push-ui'] = {
				userId: 'userId',
				workflowsEligible: 10,
				workflowsPushed: 8,
				credsPushed: 5,
				variablesPushed: 3,
				publicApi: 'other',
			};

			eventService.emit('source-control-user-finished-push-ui', event);

			expect(telemetry.track).toHaveBeenCalledWith('User finished push via UI', {
				user_id: 'userId',
				workflows_eligible: 10,
				workflows_pushed: 8,
				creds_pushed: 5,
				variables_pushed: 3,
				public_api: true,
				public_api_client: 'other',
			});
		});
	});

	describe('license events', () => {
		it('should track on `license-renewal-attempted` event', () => {
			const event: RelayEventMap['license-renewal-attempted'] = {
				success: true,
			};

			eventService.emit('license-renewal-attempted', event);

			expect(telemetry.track).toHaveBeenCalledWith('Instance attempted to refresh license', {
				success: true,
			});
		});
	});

	describe('variable events', () => {
		it('should track on `variable-created` event without projectId', () => {
			const event: RelayEventMap['variable-created'] = {
				user: {
					id: 'user123',
					email: 'test@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: 'global:owner' },
				},
				variableId: 'var456',
				variableKey: 'MY_VARIABLE',
			};

			eventService.emit('variable-created', event);

			expect(telemetry.track).toHaveBeenCalledWith('User created variable', {
				user_id: 'user123',
			});
		});

		it('should track on `variable-created` event with projectId', () => {
			const event: RelayEventMap['variable-created'] = {
				user: {
					id: 'user123',
					email: 'test@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: 'global:owner' },
				},
				variableId: 'var456',
				variableKey: 'MY_VARIABLE',
				projectId: 'projectId',
			};

			eventService.emit('variable-created', event);

			expect(telemetry.track).toHaveBeenCalledWith('User created variable', {
				user_id: 'user123',
				project_id: 'projectId',
			});
		});

		it('should track on `variable-updated` event without projectId', () => {
			const event: RelayEventMap['variable-updated'] = {
				user: {
					id: 'user123',
					email: 'test@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: 'global:owner' },
				},
				variableId: 'var456',
				variableKey: 'MY_VARIABLE',
			};

			eventService.emit('variable-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated variable', {
				user_id: 'user123',
			});
		});

		it('should track on `variable-updated` event with projectId', () => {
			const event: RelayEventMap['variable-updated'] = {
				user: {
					id: 'user123',
					email: 'test@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: 'global:owner' },
				},
				variableId: 'var456',
				variableKey: 'MY_VARIABLE',
				projectId: 'projectId',
			};

			eventService.emit('variable-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated variable', {
				user_id: 'user123',
				project_id: 'projectId',
			});
		});

		it('should track on `variable-deleted` event without projectId', () => {
			const event: RelayEventMap['variable-deleted'] = {
				user: {
					id: 'user123',
					email: 'test@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: 'global:owner' },
				},
				variableId: 'var456',
				variableKey: 'MY_VARIABLE',
			};

			eventService.emit('variable-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted variable', {
				user_id: 'user123',
			});
		});

		it('should track on `variable-deleted` event with projectId', () => {
			const event: RelayEventMap['variable-deleted'] = {
				user: {
					id: 'user123',
					email: 'test@example.com',
					firstName: 'Test',
					lastName: 'User',
					role: { slug: 'global:owner' },
				},
				variableId: 'var456',
				variableKey: 'MY_VARIABLE',
				projectId: 'projectId',
			};

			eventService.emit('variable-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted variable', {
				user_id: 'user123',
				project_id: 'projectId',
			});
		});
	});

	describe('node type policy events', () => {
		const denyRule: PolicyRule = {
			id: 'rule-1',
			action: 'deny',
			selector: { kind: 'name', value: 'n8n-nodes-base.executeCommand' },
		};
		const allowPackageRule: PolicyRule = {
			id: 'rule-2',
			action: 'allow',
			selector: { kind: 'package', value: 'n8n-nodes-base' },
		};
		const delegateRule: PolicyRule = {
			id: 'rule-3',
			action: 'delegate',
			selector: { kind: 'name', value: 'n8n-nodes-base.code' },
		};

		const savedEvent = (
			overrides: Partial<RelayEventMap['node-type-policy-saved']> = {},
		): RelayEventMap['node-type-policy-saved'] => ({
			updatedBy: 'user123',
			kind: 'node-types',
			projectId: null,
			scopeId: 'scope-1',
			before: null,
			after: { defaultAction: 'allow', version: 1 },
			rulesBefore: null,
			rulesAfter: [],
			shadowWarningCount: 0,
			notLoadedWarningCount: 0,
			blockedByInstanceWarningCount: 0,
			...overrides,
		});

		const knownTypes = (...names: string[]) =>
			Object.fromEntries(names.map((name) => [name, {}])) as ReturnType<NodeTypes['getKnownTypes']>;

		const knownCredentials = (...names: string[]) =>
			Object.fromEntries(
				names.map((name) => [name, {}]),
			) as LoadNodesAndCredentials['knownCredentials'];

		const makeLoader = (packageName: string, credentialNames: string[]) =>
			({
				packageName,
				known: {
					nodes: {},
					credentials: Object.fromEntries(credentialNames.map((name) => [name, {}])),
				},
			}) as unknown as LoadNodesAndCredentials['loaders'][string];

		beforeEach(() => {
			nodeTypes.getKnownTypes.mockReturnValue(
				knownTypes(
					'n8n-nodes-base.code',
					'n8n-nodes-base.executeCommand',
					'@acme/n8n-nodes-acme.thing',
				),
			);
			Object.defineProperty(loadNodesAndCredentials, 'knownCredentials', {
				configurable: true,
				value: knownCredentials('slackApi', 'notionApi', 'httpBasicAuth'),
			});
			loadNodesAndCredentials.loaders = {
				'n8n-nodes-base': makeLoader('n8n-nodes-base', ['slackApi', 'notionApi']),
				'@acme/n8n-nodes-acme': makeLoader('@acme/n8n-nodes-acme', ['httpBasicAuth']),
			};
			nodeTypes.resolveBaseName.mockImplementation((name) => ({
				baseName: name,
				isSyntheticTool: false,
			}));
		});

		it('should count a synthetic tool variant under the rule for its node', async () => {
			nodeTypes.getKnownTypes.mockReturnValue(
				knownTypes('n8n-nodes-base.executeCommand', 'n8n-nodes-base.executeCommandTool'),
			);
			nodeTypes.resolveBaseName.mockImplementation((name) => ({
				baseName:
					name === 'n8n-nodes-base.executeCommandTool' ? 'n8n-nodes-base.executeCommand' : name,
				isSyntheticTool: name === 'n8n-nodes-base.executeCommandTool',
			}));

			eventService.emit('node-type-policy-saved', savedEvent({ rulesAfter: [denyRule] }));
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
				expect.objectContaining({
					blocked_type_count: 2,
					blocked_types: ['n8n-nodes-base.executeCommand', 'n8n-nodes-base.executeCommandTool'],
				}),
			);
		});

		it('should track a first instance-scope save', async () => {
			const event = savedEvent({
				after: { defaultAction: 'deny', version: 1 },
				rulesAfter: [denyRule, allowPackageRule, delegateRule],
				shadowWarningCount: 2,
				notLoadedWarningCount: 1,
				blockedByInstanceWarningCount: 3,
			});

			eventService.emit('node-type-policy-saved', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
				{
					user_id: 'user123',
					source: 'user',
					kind: 'node-types',
					scope: 'instance',
					default_action: 'deny',
					previous_default_action: null,
					is_first_write: true,
					rule_count: 3,
					allow_rule_count: 1,
					deny_rule_count: 1,
					delegate_rule_count: 1,
					name_selector_count: 2,
					package_selector_count: 1,
					extends_selector_count: 0,
					evaluated_type_count: 3,
					blocked_type_count: 2,
					allowed_type_count: 1,
					delegated_type_count: 0,
					blocked_types: ['n8n-nodes-base.executeCommand', '@acme/n8n-nodes-acme.thing'],
					allowed_types: ['n8n-nodes-base.code'],
					previous_rule_count: null,
					shadow_warning_count: 2,
					not_loaded_warning_count: 1,
					blocked_by_instance_warning_count: 3,
					version: 1,
					origin: 'save',
				},
			);
		});

		it('should track the create of an empty project policy with its origin', async () => {
			eventService.emit(
				'node-type-policy-saved',
				savedEvent({
					kind: 'credential-types',
					projectId: 'project-1',
					origin: 'add-project-policy',
				}),
			);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
				expect.objectContaining({
					kind: 'credential-types',
					scope: 'project',
					project_id: 'project-1',
					default_action: 'allow',
					is_first_write: true,
					rule_count: 0,
					blocked_type_count: 0,
					origin: 'add-project-policy',
				}),
			);
		});

		it('should summarize a credential type policy save against known credentials, not known node types', async () => {
			const credentialDenyRule: PolicyRule = {
				id: 'rule-1',
				action: 'deny',
				selector: { kind: 'name', value: 'notionApi' },
			};

			const event = savedEvent({ kind: 'credential-types', rulesAfter: [credentialDenyRule] });

			eventService.emit('node-type-policy-saved', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
				expect.objectContaining({
					kind: 'credential-types',
					evaluated_type_count: 3,
					blocked_type_count: 1,
					allowed_type_count: 2,
					blocked_types: ['notionApi'],
					allowed_types: ['slackApi', 'httpBasicAuth'],
				}),
			);
		});

		it('should count a credential type built on the base an extends rule names as blocked', async () => {
			Object.defineProperty(loadNodesAndCredentials, 'knownCredentials', {
				configurable: true,
				value: {
					oAuth2Api: {},
					googleOAuth2Api: { extends: ['oAuth2Api'] },
					googleSheetsOAuth2Api: { extends: ['googleOAuth2Api'] },
					slackApi: {},
				},
			});

			eventService.emit(
				'node-type-policy-saved',
				savedEvent({
					kind: 'credential-types',
					rulesAfter: [
						{ id: 'rule-1', action: 'deny', selector: { kind: 'extends', value: 'oAuth2Api' } },
					],
				}),
			);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
				expect.objectContaining({
					extends_selector_count: 1,
					blocked_types: ['oAuth2Api', 'googleOAuth2Api', 'googleSheetsOAuth2Api'],
					allowed_types: ['slackApi'],
				}),
			);
		});

		it('should expand a credential type package rule using the credential loader package, not a dotted-type prefix', async () => {
			const credentialPackageDenyRule: PolicyRule = {
				id: 'rule-1',
				action: 'deny',
				selector: { kind: 'package', value: 'n8n-nodes-base' },
			};

			const event = savedEvent({
				kind: 'credential-types',
				rulesAfter: [credentialPackageDenyRule],
			});

			eventService.emit('node-type-policy-saved', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
				expect.objectContaining({
					kind: 'credential-types',
					blocked_type_count: 2,
					blocked_types: ['slackApi', 'notionApi'],
					allowed_type_count: 1,
					allowed_types: ['httpBasicAuth'],
				}),
			);
		});

		it('should drop an unrecognized kind instead of reporting it', async () => {
			const event = savedEvent({
				kind: 'not-a-registered-kind',
				after: { defaultAction: 'deny', version: 1 },
			});

			eventService.emit('node-type-policy-saved', event);
			await flushPromises();

			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('should track a project-scope save over an existing policy', async () => {
			const event = savedEvent({
				projectId: 'project-1',
				scopeId: 'scope-2',
				before: { defaultAction: 'allow', version: 4 },
				after: { defaultAction: 'deny', version: 5 },
				rulesBefore: [denyRule],
				rulesAfter: [allowPackageRule],
			});

			eventService.emit('node-type-policy-saved', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
				expect.objectContaining({
					scope: 'project',
					project_id: 'project-1',
					previous_default_action: 'allow',
					is_first_write: false,
					previous_rule_count: 1,
					rule_count: 1,
					allow_rule_count: 1,
					version: 5,
				}),
			);
		});

		it('should report an environment write as a source instead of a user', async () => {
			const event = savedEvent({
				updatedBy: 'environment',
				after: { defaultAction: 'deny', version: 1 },
			});

			eventService.emit('node-type-policy-saved', event);
			await flushPromises();

			const [, properties] = vi.mocked(telemetry.track).mock.calls.at(-1)!;
			expect(properties).not.toHaveProperty('user_id');
			expect(properties).not.toHaveProperty('acting_as');
			expect(properties).toMatchObject({ source: 'environment' });
			expect(userRepository.findByIdWithRole).not.toHaveBeenCalled();
		});

		describe('acting_as', () => {
			const instanceAdmin = mock<User>({ role: GLOBAL_OWNER_ROLE });
			const projectAdmin = mock<User>({ role: GLOBAL_MEMBER_ROLE });

			it.each([
				['an instance admin', 'instance_admin', instanceAdmin],
				['a user without the instance-wide scope', 'project_admin', projectAdmin],
			] as const)(
				'should report %s who saves a project policy as %s',
				async (_, actingAs, user) => {
					userRepository.findByIdWithRole.mockResolvedValueOnce(user);

					eventService.emit('node-type-policy-saved', savedEvent({ projectId: 'project-1' }));
					await flushPromises();

					expect(userRepository.findByIdWithRole).toHaveBeenCalledWith('user123');
					expect(telemetry.track).toHaveBeenCalledWith(
						TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
						expect.objectContaining({ user_id: 'user123', acting_as: actingAs }),
					);
				},
			);

			it('should check the manage scope of the kind of the policy', async () => {
				const nodePolicyAdmin = mock<User>({
					role: {
						...GLOBAL_MEMBER_ROLE,
						scopes: GLOBAL_OWNER_ROLE.scopes.filter(({ slug }) => slug === 'nodeTypePolicy:manage'),
					},
				});
				userRepository.findByIdWithRole.mockResolvedValueOnce(nodePolicyAdmin);

				eventService.emit(
					'node-type-policy-saved',
					savedEvent({ kind: 'credential-types', projectId: 'project-1' }),
				);
				await flushPromises();

				expect(telemetry.track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
					expect.objectContaining({ kind: 'credential-types', acting_as: 'project_admin' }),
				);
			});

			it('should leave out acting_as when the user no longer exists', async () => {
				userRepository.findByIdWithRole.mockResolvedValueOnce(null);

				eventService.emit('node-type-policy-saved', savedEvent());
				await flushPromises();

				const [, properties] = vi.mocked(telemetry.track).mock.calls.at(-1)!;
				expect(properties).toMatchObject({ user_id: 'user123', source: 'user' });
				expect(properties).not.toHaveProperty('acting_as');
			});

			it('should still track the save, with no acting_as, when the user read fails', async () => {
				userRepository.findByIdWithRole.mockRejectedValueOnce(new Error('connection lost'));

				eventService.emit('node-type-policy-saved', savedEvent());
				await flushPromises();

				const [, properties] = vi.mocked(telemetry.track).mock.calls.at(-1)!;
				expect(properties).toMatchObject({ user_id: 'user123', source: 'user' });
				expect(properties).not.toHaveProperty('acting_as');
			});

			it.each([
				[
					'an updated policy document',
					TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_UPDATED_TYPE_AVAILABILITY_POLICY_DOCUMENT,
					() =>
						eventService.emit('node-type-policy-document-updated', {
							updatedBy: 'user123',
							kind: 'node-types',
							policyId: 'policy-1',
							origin: 'document-api',
							before: { rules: [], version: 1 },
							after: { rules: [denyRule], version: 2 },
						}),
				],
				[
					'replaced attachments',
					TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES
						.USER_UPDATED_TYPE_AVAILABILITY_POLICY_ATTACHMENTS,
					() =>
						eventService.emit('node-type-policy-attachments-updated', {
							updatedBy: 'user123',
							kind: 'node-types',
							projectId: 'project-1',
							scopeId: 'scope-1',
							before: { attachments: [], version: 1 },
							after: { attachments: [], version: 2 },
						}),
				],
				[
					'a deleted project policy',
					TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_DELETED_TYPE_AVAILABILITY_POLICY,
					() =>
						eventService.emit('node-type-policy-scope-deleted', {
							updatedBy: 'user123',
							kind: 'node-types',
							projectId: 'project-1',
							scopeId: 'scope-1',
							before: { defaultAction: 'deny', version: 1, attachments: [] },
						}),
				],
			])('should report the role on %s', async (_, telemetryEvent, emit) => {
				userRepository.findByIdWithRole.mockResolvedValueOnce(instanceAdmin);

				emit();
				await flushPromises();

				expect(telemetry.track).toHaveBeenCalledWith(
					telemetryEvent,
					expect.objectContaining({ acting_as: 'instance_admin' }),
				);
			});
		});

		it('should track a created policy document', async () => {
			const event: RelayEventMap['node-type-policy-document-created'] = {
				updatedBy: 'user123',
				kind: 'node-types',
				policyId: 'policy-1',
				origin: 'document-api',
				after: { rules: [denyRule], version: 1 },
			};

			eventService.emit('node-type-policy-document-created', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_UPDATED_TYPE_AVAILABILITY_POLICY_DOCUMENT,
				{
					user_id: 'user123',
					source: 'user',
					kind: 'node-types',
					operation: 'created',
					policy_id: 'policy-1',
					rule_count: 1,
					allow_rule_count: 0,
					deny_rule_count: 1,
					delegate_rule_count: 0,
					previous_rule_count: null,
				},
			);
		});

		it('should report a credential type policy document with its own kind', async () => {
			const event: RelayEventMap['node-type-policy-document-created'] = {
				updatedBy: 'user123',
				kind: 'credential-types',
				policyId: 'policy-1',
				origin: 'document-api',
				after: { rules: [], version: 1 },
			};

			eventService.emit('node-type-policy-document-created', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_UPDATED_TYPE_AVAILABILITY_POLICY_DOCUMENT,
				expect.objectContaining({ kind: 'credential-types' }),
			);
		});

		it('should drop a policy document with an unrecognized kind instead of reporting it', async () => {
			const event: RelayEventMap['node-type-policy-document-created'] = {
				updatedBy: 'user123',
				kind: 'not-a-registered-kind',
				policyId: 'policy-1',
				origin: 'document-api',
				after: { rules: [], version: 1 },
			};

			eventService.emit('node-type-policy-document-created', event);
			await flushPromises();

			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('should track an updated policy document', async () => {
			const event: RelayEventMap['node-type-policy-document-updated'] = {
				updatedBy: 'user123',
				kind: 'node-types',
				policyId: 'policy-1',
				origin: 'document-api',
				before: { rules: [denyRule], version: 1 },
				after: { rules: [denyRule, allowPackageRule], version: 2 },
			};

			eventService.emit('node-type-policy-document-updated', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_UPDATED_TYPE_AVAILABILITY_POLICY_DOCUMENT,
				expect.objectContaining({
					operation: 'updated',
					rule_count: 2,
					previous_rule_count: 1,
				}),
			);
		});

		it('should report a deleted policy document as empty, keeping its prior size', async () => {
			const event: RelayEventMap['node-type-policy-document-deleted'] = {
				updatedBy: 'user123',
				kind: 'node-types',
				policyId: 'policy-1',
				before: { rules: [denyRule, allowPackageRule], version: 3 },
			};

			eventService.emit('node-type-policy-document-deleted', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_UPDATED_TYPE_AVAILABILITY_POLICY_DOCUMENT,
				expect.objectContaining({
					operation: 'deleted',
					rule_count: 0,
					deny_rule_count: 0,
					previous_rule_count: 2,
				}),
			);
		});

		it('should list the blocked types when the policy allows by default', async () => {
			eventService.emit('node-type-policy-saved', savedEvent({ rulesAfter: [denyRule] }));
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
				expect.objectContaining({
					blocked_type_count: 1,
					allowed_type_count: 2,
					blocked_types: ['n8n-nodes-base.executeCommand'],
					allowed_types: ['n8n-nodes-base.code', '@acme/n8n-nodes-acme.thing'],
				}),
			);
		});

		it('should expand a package rule into the types it actually blocks', async () => {
			eventService.emit(
				'node-type-policy-saved',
				savedEvent({ rulesAfter: [{ ...allowPackageRule, action: 'deny' }] }),
			);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
				expect.objectContaining({
					rule_count: 1,
					blocked_type_count: 2,
					blocked_types: ['n8n-nodes-base.code', 'n8n-nodes-base.executeCommand'],
				}),
			);
		});

		it('should cap the listed types and flag that it did', async () => {
			const names = Array.from({ length: 250 }, (_, i) => `n8n-nodes-base.node${i}`);
			nodeTypes.getKnownTypes.mockReturnValue(knownTypes(...names));

			eventService.emit(
				'node-type-policy-saved',
				savedEvent({
					after: { defaultAction: 'deny', version: 1 },
					rulesAfter: names.slice(0, 120).map((name, i) => ({
						id: `allow-${i}`,
						action: 'allow' as const,
						selector: { kind: 'name' as const, value: name },
					})),
				}),
			);
			await flushPromises();

			const properties = vi.mocked(telemetry.track).mock.calls.at(-1)?.[1];
			expect(properties).toMatchObject({
				evaluated_type_count: 250,
				allowed_type_count: 120,
				blocked_type_count: 130,
			});
			expect(properties?.blocked_types).toHaveLength(100);
			expect(properties?.allowed_types).toHaveLength(100);
		});

		it('should report every known type as blocked when nothing is allowed', async () => {
			eventService.emit(
				'node-type-policy-saved',
				savedEvent({ after: { defaultAction: 'deny', version: 1 } }),
			);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_SAVED_TYPE_AVAILABILITY_POLICY,
				expect.objectContaining({
					blocked_type_count: 3,
					allowed_type_count: 0,
					blocked_types: [
						'n8n-nodes-base.code',
						'n8n-nodes-base.executeCommand',
						'@acme/n8n-nodes-acme.thing',
					],
					allowed_types: [],
				}),
			);
		});

		it.each(['created', 'updated'] as const)(
			'should not report a composed save as a %s document, which would double-count it',
			async (operation) => {
				eventService.emit(`node-type-policy-document-${operation}`, {
					updatedBy: 'user123',
					kind: 'node-types',
					policyId: 'policy-1',
					origin: 'composed-save',
					before: { rules: [], version: 1 },
					after: { rules: [denyRule], version: 2 },
				});
				await flushPromises();

				expect(telemetry.track).not.toHaveBeenCalledWith(
					TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_UPDATED_TYPE_AVAILABILITY_POLICY_DOCUMENT,
					expect.anything(),
				);
			},
		);

		it('should track replaced attachments', async () => {
			const event: RelayEventMap['node-type-policy-attachments-updated'] = {
				updatedBy: 'user123',
				kind: 'node-types',
				projectId: 'project-1',
				scopeId: 'scope-2',
				before: {
					attachments: [{ policyId: 'policy-1', rules: [], priority: 0, isFloor: false }],
					version: 1,
				},
				after: {
					attachments: [
						{ policyId: 'policy-1', rules: [], priority: 0, isFloor: false },
						{ policyId: 'policy-2', rules: [denyRule], priority: 0, isFloor: true },
					],
					version: 2,
				},
			};

			eventService.emit('node-type-policy-attachments-updated', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES
					.USER_UPDATED_TYPE_AVAILABILITY_POLICY_ATTACHMENTS,
				{
					user_id: 'user123',
					source: 'user',
					kind: 'node-types',
					scope: 'project',
					project_id: 'project-1',
					scope_id: 'scope-2',
					attachment_count: 2,
					floor_attachment_count: 1,
					previous_attachment_count: 1,
				},
			);
		});

		it('should report credential type policy attachments with their own kind', async () => {
			const event: RelayEventMap['node-type-policy-attachments-updated'] = {
				updatedBy: 'user123',
				kind: 'credential-types',
				projectId: null,
				scopeId: 'scope-1',
				before: { attachments: [], version: 1 },
				after: { attachments: [], version: 2 },
			};

			eventService.emit('node-type-policy-attachments-updated', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES
					.USER_UPDATED_TYPE_AVAILABILITY_POLICY_ATTACHMENTS,
				expect.objectContaining({ kind: 'credential-types' }),
			);
		});

		it('should drop attachments with an unrecognized kind instead of reporting them', async () => {
			const event: RelayEventMap['node-type-policy-attachments-updated'] = {
				updatedBy: 'user123',
				kind: 'not-a-registered-kind',
				projectId: null,
				scopeId: 'scope-1',
				before: { attachments: [], version: 1 },
				after: { attachments: [], version: 2 },
			};

			eventService.emit('node-type-policy-attachments-updated', event);
			await flushPromises();

			expect(telemetry.track).not.toHaveBeenCalled();
		});

		describe('scope deleted', () => {
			const deletedScope = (
				overrides: Partial<RelayEventMap['node-type-policy-scope-deleted']> = {},
			): RelayEventMap['node-type-policy-scope-deleted'] => ({
				updatedBy: 'user123',
				kind: 'node-types',
				projectId: 'project-1',
				scopeId: 'scope-2',
				before: {
					defaultAction: 'deny',
					version: 4,
					attachments: [
						{ policyId: 'policy-1', rules: [denyRule], priority: 0, isFloor: false },
						{
							policyId: 'policy-2',
							rules: [allowPackageRule, denyRule],
							priority: 1,
							isFloor: true,
						},
					],
				},
				...overrides,
			});

			// What the deleted policy above reports, apart from who deleted it.
			const deletedPolicy = {
				kind: 'node-types',
				project_id: 'project-1',
				default_action: 'deny',
				rule_count: 3,
				allow_rule_count: 1,
				deny_rule_count: 2,
				delegate_rule_count: 0,
			};

			it('should report the rules of every attachment of the deleted project policy', async () => {
				eventService.emit('node-type-policy-scope-deleted', deletedScope());
				await flushPromises();

				expect(telemetry.track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_DELETED_TYPE_AVAILABILITY_POLICY,
					{ user_id: 'user123', source: 'user', ...deletedPolicy },
				);
			});

			it('should report a delete with no acting user as an environment write', async () => {
				eventService.emit(
					'node-type-policy-scope-deleted',
					deletedScope({ updatedBy: 'environment' }),
				);
				await flushPromises();

				expect(telemetry.track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_DELETED_TYPE_AVAILABILITY_POLICY,
					{ source: 'environment', ...deletedPolicy },
				);
			});

			it('should drop a delete with an unrecognized kind instead of reporting it', async () => {
				eventService.emit(
					'node-type-policy-scope-deleted',
					deletedScope({ kind: 'not-a-registered-kind' }),
				);
				await flushPromises();

				expect(telemetry.track).not.toHaveBeenCalled();
			});
		});
	});

	describe('policy enforcement events', () => {
		it('should track a user-blocked node-type violation on a workflow save', () => {
			const event: RelayEventMap['policy-decision-blocked'] = {
				actorType: 'user',
				user: { id: 'user-1' },
				point: 'workflowSave',
				outcome: 'violation',
				durationMs: 12,
				checkIds: ['node-type-availability'],
				violations: [
					{
						checkId: 'node-type-availability',
						kind: 'node-type-unavailable',
						subject: 'n8n-nodes-base.executeCommand',
						subjectType: 'nodeType',
						scope: 'instance',
						managedBy: 'n8n',
						matchedRuleId: 'rule-1',
					},
				],
				workflowId: 'workflow-1',
				projectId: 'project-1',
			};

			eventService.emit('policy-decision-blocked', event);

			expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.POLICIES.POLICY_BLOCKED_ACTION, {
				user_id: 'user-1',
				actor_type: 'user',
				point: 'workflowSave',
				outcome: 'violation',
				duration_ms: 12,
				check_ids: ['node-type-availability'],
				violation_count: 1,
				violations: [
					{
						check_id: 'node-type-availability',
						kind: 'node-type-unavailable',
						subject_type: 'nodeType',
						subject: 'n8n-nodes-base.executeCommand',
						scope: 'instance',
						managed_by: 'n8n',
						matched_rule: true,
					},
				],
				target_type: 'workflow',
				workflow_id: 'workflow-1',
				agent_id: undefined,
				credential_id: undefined,
				credential_type: undefined,
				consumer_node_type: undefined,
				project_id: 'project-1',
			});
		});

		it('should never leak workflow, agent, user, or audit-only names', () => {
			const event = {
				actorType: 'user',
				user: { id: 'user-1', email: 'alice@example.com' },
				point: 'workflowSave',
				outcome: 'violation',
				durationMs: 12,
				checkIds: ['node-type-availability'],
				violations: [
					{
						checkId: 'node-type-availability',
						kind: 'node-type-unavailable',
						subject: 'n8n-nodes-base.executeCommand',
						subjectType: 'nodeType',
						scope: 'instance',
						managedBy: 'admin',
						matchedRuleId: 'rule-1',
					},
				],
				policyVersions: [{ scope: 'instance', version: 1 }],
				correlationIds: ['corr-1'],
				workflowId: 'workflow-1',
				workflowName: 'My Secret Workflow',
				agentName: 'My Agent',
				projectId: 'project-1',
			} as RelayEventMap['policy-decision-blocked'];

			eventService.emit('policy-decision-blocked', event);

			const [, properties] = vi.mocked(telemetry.track).mock.calls.at(-1)!;
			expect(properties).not.toHaveProperty('workflowName');
			expect(properties).not.toHaveProperty('agentName');
			expect(properties).not.toHaveProperty('email');
			expect(properties).not.toHaveProperty('matchedRuleId');
			expect(properties).not.toHaveProperty('policyVersions');
			expect(properties).not.toHaveProperty('correlationIds');
			expect(JSON.stringify(properties)).not.toContain('alice@example.com');
			expect(JSON.stringify(properties)).not.toContain('My Secret Workflow');
			expect(JSON.stringify(properties)).not.toContain('My Agent');
		});

		it('should report a system actor without a user id', () => {
			const event: RelayEventMap['policy-decision-blocked'] = {
				actorType: 'system',
				user: null,
				systemReason: 'execution',
				executionId: 'exec-1',
				point: 'workflowStart',
				outcome: 'violation',
				durationMs: 5,
				checkIds: ['node-type-availability'],
				violations: [],
				projectId: null,
				projectType: 'personal',
			};

			eventService.emit('policy-decision-blocked', event);

			const [, properties] = vi.mocked(telemetry.track).mock.calls.at(-1)!;
			expect(properties).not.toHaveProperty('user_id');
			expect(properties).not.toHaveProperty('execution_id');
			expect(properties).toMatchObject({
				actor_type: 'system',
				system_reason: 'execution',
				project_type: 'personal',
			});
		});

		it('should null out the subject for a non-type-name subject type', () => {
			const event: RelayEventMap['policy-decision-blocked'] = {
				actorType: 'user',
				user: { id: 'user-1' },
				point: 'workflowSave',
				outcome: 'violation',
				durationMs: 5,
				checkIds: ['domain-restriction'],
				violations: [
					{
						checkId: 'domain-restriction',
						kind: 'domain-not-allowed',
						subject: 'internal.acme.com',
						subjectType: 'domain',
						scope: 'instance',
						managedBy: 'admin',
						matchedRuleId: null,
					},
				],
				workflowId: 'workflow-1',
				projectId: null,
			};

			eventService.emit('policy-decision-blocked', event);

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.POLICIES.POLICY_BLOCKED_ACTION,
				expect.objectContaining({
					violations: [expect.objectContaining({ subject_type: 'domain', subject: null })],
				}),
			);
		});

		it("should report matched_rule false when the scope's default action decided", () => {
			const event: RelayEventMap['policy-decision-blocked'] = {
				actorType: 'user',
				user: { id: 'user-1' },
				point: 'workflowSave',
				outcome: 'violation',
				durationMs: 5,
				checkIds: ['node-type-availability'],
				violations: [
					{
						checkId: 'node-type-availability',
						kind: 'node-type-unavailable',
						subject: 'n8n-nodes-base.executeCommand',
						subjectType: 'nodeType',
						scope: 'instance',
						managedBy: 'admin',
						matchedRuleId: null,
					},
				],
				workflowId: 'workflow-1',
				projectId: null,
			};

			eventService.emit('policy-decision-blocked', event);

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.POLICIES.POLICY_BLOCKED_ACTION,
				expect.objectContaining({
					violations: [expect.objectContaining({ matched_rule: false })],
				}),
			);
		});

		it('should target a credential on a credential decrypt block', () => {
			const event: RelayEventMap['policy-decision-blocked'] = {
				actorType: 'user',
				user: { id: 'user-1' },
				point: 'credentialDecrypt',
				outcome: 'violation',
				durationMs: 5,
				checkIds: ['credential-type-availability'],
				violations: [],
				credentialId: 'credential-1',
				credentialType: 'slackApi',
				consumerNodeType: 'n8n-nodes-base.slack',
				projectId: 'project-1',
			};

			eventService.emit('policy-decision-blocked', event);

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.POLICIES.POLICY_BLOCKED_ACTION,
				expect.objectContaining({
					target_type: 'credential',
					credential_type: 'slackApi',
					consumer_node_type: 'n8n-nodes-base.slack',
				}),
			);
		});

		it('should target an agent on an agent create block', () => {
			const event: RelayEventMap['policy-decision-blocked'] = {
				actorType: 'user',
				user: { id: 'user-1' },
				point: 'workflowSave',
				outcome: 'violation',
				durationMs: 5,
				checkIds: ['node-type-availability'],
				violations: [],
				agentId: null,
				agentName: 'My Agent',
				projectId: 'project-1',
			};

			eventService.emit('policy-decision-blocked', event);

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.POLICIES.POLICY_BLOCKED_ACTION,
				expect.objectContaining({ target_type: 'agent', agent_id: null }),
			);
		});

		it('should cap listed violations at 50 while keeping the true count', () => {
			const violations = Array.from({ length: 60 }, (_, index) => ({
				checkId: `check-${index}`,
				kind: 'node-type-unavailable',
				subject: `n8n-nodes-base.node${index}`,
				subjectType: 'nodeType',
				scope: 'instance',
				managedBy: 'admin' as const,
				matchedRuleId: null,
			}));

			const event: RelayEventMap['policy-decision-blocked'] = {
				actorType: 'user',
				user: { id: 'user-1' },
				point: 'workflowSave',
				outcome: 'violation',
				durationMs: 5,
				checkIds: ['node-type-availability'],
				violations,
				workflowId: 'workflow-1',
				projectId: null,
			};

			eventService.emit('policy-decision-blocked', event);

			const [, properties] = vi.mocked(telemetry.track).mock.calls.at(-1)!;
			expect(properties).toMatchObject({ violation_count: 60 });
			expect((properties as { violations: unknown[] }).violations).toHaveLength(50);
		});

		it('should track a checkFailure outcome without leaking correlation ids', () => {
			const event = {
				actorType: 'user',
				user: { id: 'user-1' },
				point: 'workflowSave',
				outcome: 'checkFailure',
				durationMs: 5,
				checkIds: ['node-type-availability'],
				violations: [],
				correlationIds: ['corr-1', 'corr-2'],
				workflowId: 'workflow-1',
				projectId: null,
			} as RelayEventMap['policy-decision-blocked'];

			eventService.emit('policy-decision-blocked', event);

			const [, properties] = vi.mocked(telemetry.track).mock.calls.at(-1)!;
			expect(properties).toMatchObject({ outcome: 'checkFailure' });
			expect(properties).not.toHaveProperty('correlation_ids');
			expect(properties).not.toHaveProperty('correlationIds');
		});
	});

	describe('execution limit events', () => {
		it('should track `execution-limit-policy-saved` with the registry entry and snake_case properties', () => {
			eventService.emit('execution-limit-policy-saved', {
				userId: 'user-1',
				publicApi: 'n8n_cli',
				action: 'duplicated',
				policyScope: 'shared',
				policyId: 'policy-1',
				periodUnit: 'week',
				maxExecutions: 500,
				projectCount: 3,
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAVED_EXECUTION_LIMIT_POLICY,
				{
					user_id: 'user-1',
					action: 'duplicated',
					policy_scope: 'shared',
					policy_id: 'policy-1',
					period_unit: 'week',
					max_executions: 500,
					project_count: 3,
					public_api: true,
					public_api_client: 'n8n_cli',
				},
			);
		});

		it('should track `execution-limit-policy-assignments-updated` with the registry entry and snake_case properties', () => {
			eventService.emit('execution-limit-policy-assignments-updated', {
				userId: 'user-1',
				publicApi: false,
				action: 'assigned',
				target: 'projects',
				policyId: 'policy-1',
				projectCount: 2,
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.EXECUTION_LIMITS.USER_UPDATED_EXECUTION_LIMIT_POLICY_ASSIGNMENTS,
				{
					user_id: 'user-1',
					action: 'assigned',
					target: 'projects',
					policy_id: 'policy-1',
					project_count: 2,
					public_api: false,
				},
			);
		});
	});

	describe('external secrets events', () => {
		it('should track on `external-secrets-provider-settings-saved` event', () => {
			const event: RelayEventMap['external-secrets-provider-settings-saved'] = {
				userId: 'user123',
				vaultType: 'aws',
				isValid: true,
				isNew: false,
			};

			eventService.emit('external-secrets-provider-settings-saved', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated external secrets settings', {
				user_id: 'user123',
				vault_type: 'aws',
				is_valid: true,
				is_new: false,
				error_message: undefined,
			});
		});

		it('should track on `external-secrets-provider-reloaded` event', () => {
			const event: RelayEventMap['external-secrets-provider-reloaded'] = {
				vaultType: 'aws',
			};

			eventService.emit('external-secrets-provider-reloaded', event);

			expect(telemetry.track).toHaveBeenCalledWith('User reloaded external secrets', {
				vault_type: 'aws',
			});
		});

		it('should track on `external-secrets-connection-created` event with global scope', () => {
			const event: RelayEventMap['external-secrets-connection-created'] = {
				userId: 'user123',
				userRole: 'global:owner',
				providerKey: 'provider-key-123',
				vaultType: 'gcp',
				projects: [],
			};

			eventService.emit('external-secrets-connection-created', event);

			expect(telemetry.track).toHaveBeenCalledWith('User created external secrets connection', {
				user_id: 'user123',
				user_role: 'global:owner',
				vault_type: 'gcp',
				scope: 'global',
				project_ids: [],
			});
		});

		it('should track on `external-secrets-connection-created` event with project scope', () => {
			const event: RelayEventMap['external-secrets-connection-created'] = {
				userId: 'user123',
				userRole: 'global:member',
				providerKey: 'provider-key-123',
				vaultType: 'gcp',
				projects: [
					{ id: 'project1', name: 'Project 1' },
					{ id: 'project2', name: 'Project 2' },
				],
			};

			eventService.emit('external-secrets-connection-created', event);

			expect(telemetry.track).toHaveBeenCalledWith('User created external secrets connection', {
				user_id: 'user123',
				user_role: 'global:member',
				vault_type: 'gcp',
				scope: 'project',
				project_ids: ['project1', 'project2'],
			});
		});

		it('should track on `external-secrets-connection-updated` event with global scope', () => {
			const event: RelayEventMap['external-secrets-connection-updated'] = {
				userId: 'user123',
				userRole: 'global:owner',
				providerKey: 'provider-key-123',
				vaultType: 'aws',
				projects: [],
			};

			eventService.emit('external-secrets-connection-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated external secrets connection', {
				user_id: 'user123',
				user_role: 'global:owner',
				vault_type: 'aws',
				scope: 'global',
				project_ids: [],
			});
		});

		it('should track on `external-secrets-connection-updated` event with project scope', () => {
			const event: RelayEventMap['external-secrets-connection-updated'] = {
				userId: 'user123',
				userRole: 'global:member',
				providerKey: 'provider-key-123',
				vaultType: 'aws',
				projects: [{ id: 'project1', name: 'Project 1' }],
			};

			eventService.emit('external-secrets-connection-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated external secrets connection', {
				user_id: 'user123',
				user_role: 'global:member',
				vault_type: 'aws',
				scope: 'project',
				project_ids: ['project1'],
			});
		});

		it('should track on `external-secrets-connection-deleted` event with global scope', () => {
			const event: RelayEventMap['external-secrets-connection-deleted'] = {
				userId: 'user123',
				userRole: 'global:owner',
				providerKey: 'provider-key-123',
				vaultType: 'vault',
				projects: [],
			};

			eventService.emit('external-secrets-connection-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted external secrets connection', {
				user_id: 'user123',
				user_role: 'global:owner',
				vault_type: 'vault',
				scope: 'global',
				project_ids: [],
			});
		});

		it('should track on `external-secrets-connection-deleted` event with project scope', () => {
			const event: RelayEventMap['external-secrets-connection-deleted'] = {
				userId: 'user123',
				userRole: 'global:member',
				providerKey: 'provider-key-123',
				vaultType: 'vault',
				projects: [
					{ id: 'project1', name: 'Project 1' },
					{ id: 'project2', name: 'Project 2' },
					{ id: 'project3', name: 'Project 3' },
				],
			};

			eventService.emit('external-secrets-connection-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted external secrets connection', {
				user_id: 'user123',
				user_role: 'global:member',
				vault_type: 'vault',
				scope: 'project',
				project_ids: ['project1', 'project2', 'project3'],
			});
		});
	});

	describe('custom role events', () => {
		it('should track on `custom-role-created` event', () => {
			const event: RelayEventMap['custom-role-created'] = {
				userId: 'user123',
				roleSlug: 'project:my-role-abc123',
				scopes: ['workflow:create', 'workflow:read', 'credential:read'],
				source: 'ui',
			};

			eventService.emit('custom-role-created', event);

			expect(telemetry.track).toHaveBeenCalledWith('User created custom role', {
				user_id: 'user123',
				role_slug: 'project:my-role-abc123',
				scopes: ['workflow:create', 'workflow:read', 'credential:read'],
				source: 'ui',
			});
		});

		it('should track on `custom-role-updated` event', () => {
			const event: RelayEventMap['custom-role-updated'] = {
				userId: 'user123',
				roleSlug: 'project:my-role-abc123',
				scopes: ['workflow:create', 'workflow:read'],
			};

			eventService.emit('custom-role-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated custom role', {
				user_id: 'user123',
				role_slug: 'project:my-role-abc123',
				scopes: ['workflow:create', 'workflow:read'],
			});
		});

		it('should track on `custom-role-deleted` event', () => {
			const event: RelayEventMap['custom-role-deleted'] = {
				userId: 'user123',
				roleSlug: 'project:my-role-abc123',
			};

			eventService.emit('custom-role-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted custom role', {
				user_id: 'user123',
				role_slug: 'project:my-role-abc123',
			});
		});
	});

	describe('public API events', () => {
		it('should buffer on `public-api-invoked` event', () => {
			const event: RelayEventMap['public-api-invoked'] = {
				userId: 'user123',
				userKind: 'person',
				route: 'GET /workflows',
				result: '2xx',
				apiVersion: 'v1',
				userAgent: 'n8n-cli',
				client: 'editor_ui',
			};

			eventService.emit('public-api-invoked', event);

			expect(telemetry.trackPublicApiInvocation).toHaveBeenCalledWith({
				user_id: 'user123',
				user_kind: 'person',
				route: 'GET /workflows',
				result: '2xx',
				api_version: 'v1',
				client: 'editor_ui',
				user_agent: 'n8n-cli',
			});
		});

		it.each(['service', 'person'] as const)(
			'should pass on the kind of a %s caller on `public-api-invoked` event',
			(userKind) => {
				const event: RelayEventMap['public-api-invoked'] = {
					userId: 'user123',
					userKind,
					route: 'GET /workflows',
					result: '2xx',
					apiVersion: 'v1',
					userAgent: 'n8n-cli',
					client: 'editor_ui',
				};

				eventService.emit('public-api-invoked', event);

				expect(telemetry.trackPublicApiInvocation).toHaveBeenCalledWith(
					expect.objectContaining({ user_id: 'user123', user_kind: userKind }),
				);
			},
		);

		it('should buffer on `internal-api-invoked` event', () => {
			const event: RelayEventMap['internal-api-invoked'] = {
				route: 'GET /rest/workflows/{workflowId}',
				client: 'other',
			};

			eventService.emit('internal-api-invoked', event);

			expect(telemetry.trackInternalApiInvocation).toHaveBeenCalledWith({
				route: 'GET /rest/workflows/{workflowId}',
				client: 'other',
			});
		});

		it('should track on `public-api-key-created` event', () => {
			const event: RelayEventMap['public-api-key-created'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				publicApi: 'other',
			};

			eventService.emit('public-api-key-created', event);

			expect(telemetry.track).toHaveBeenCalledWith('API key created', {
				user_id: 'user123',
				public_api: true,
				public_api_client: 'other',
			});
		});

		it('should track on `public-api-key-deleted` event', () => {
			const event: RelayEventMap['public-api-key-deleted'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				publicApi: 'other',
				isOwn: true,
			};

			eventService.emit('public-api-key-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('API key deleted', {
				user_id: 'user123',
				public_api: true,
				public_api_client: 'other',
				is_own: true,
			});
		});
	});

	describe('community package events', () => {
		it('should track on `community-package-installed` event', () => {
			const event: RelayEventMap['community-package-installed'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				inputString: 'n8n-nodes-package',
				packageName: 'n8n-nodes-package',
				success: true,
				packageVersion: '1.0.0',
				packageNodeNames: ['CustomNode1', 'CustomNode2'],
				packageAuthor: 'John Smith',
				packageAuthorEmail: 'john@example.com',
				source: 'mcp',
			};

			eventService.emit('community-package-installed', event);

			expect(telemetry.track).toHaveBeenCalledWith('cnr package install finished', {
				user_id: 'user123',
				input_string: 'n8n-nodes-package',
				package_name: 'n8n-nodes-package',
				success: true,
				package_version: '1.0.0',
				package_node_names: ['CustomNode1', 'CustomNode2'],
				package_author: 'John Smith',
				package_author_email: 'john@example.com',
				failure_reason: undefined,
				source: 'mcp',
			});
		});

		it('should track on `community-package-updated` event', () => {
			const event: RelayEventMap['community-package-updated'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				packageName: 'n8n-nodes-package',
				packageVersionCurrent: '1.0.0',
				packageVersionNew: '1.1.0',
				packageNodeNames: ['CustomNode1', 'CustomNode2'],
				packageAuthor: 'John Smith',
				packageAuthorEmail: 'john@example.com',
			};

			eventService.emit('community-package-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('cnr package updated', {
				user_id: 'user123',
				package_name: 'n8n-nodes-package',
				package_version_current: '1.0.0',
				package_version_new: '1.1.0',
				package_node_names: ['CustomNode1', 'CustomNode2'],
				package_author: 'John Smith',
				package_author_email: 'john@example.com',
			});
		});

		it('should track on `community-package-deleted` event', () => {
			const event: RelayEventMap['community-package-deleted'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				packageName: 'n8n-nodes-package',
				packageVersion: '1.0.0',
				packageNodeNames: ['CustomNode1', 'CustomNode2'],
				packageAuthor: 'John Smith',
				packageAuthorEmail: 'john@example.com',
			};

			eventService.emit('community-package-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('cnr package deleted', {
				user_id: 'user123',
				package_name: 'n8n-nodes-package',
				package_version: '1.0.0',
				package_node_names: ['CustomNode1', 'CustomNode2'],
				package_author: 'John Smith',
				package_author_email: 'john@example.com',
			});
		});
	});

	describe('credentials events', () => {
		it('keeps credential events unchanged when description metrics are absent', () => {
			const event = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialName: 'Reporting account',
				credentialType: 'github',
				credentialId: 'cred123',
				publicApi: false,
				projectId: 'project123',
				projectType: 'personal',
				isDynamic: false,
			} satisfies RelayEventMap['credentials-created'];

			eventService.emit('credentials-created', event);
			eventService.emit('credentials-updated', event);

			for (const eventName of [
				TELEMETRY_EVENT.CREDENTIALS.USER_CREATED_CREDENTIALS,
				TELEMETRY_EVENT.CREDENTIALS.USER_UPDATED_CREDENTIALS,
			]) {
				expect(telemetry.track).toHaveBeenCalledWith(
					eventName,
					expect.objectContaining({ credential_id: 'cred123' }),
				);
			}
			for (const [, properties] of telemetry.track.mock.calls) {
				expect(properties).not.toHaveProperty('has_description');
				expect(properties).not.toHaveProperty('description_length');
				expect(properties).not.toHaveProperty('source');
			}
		});

		it('omits unknown secret properties for a description-only update', () => {
			eventService.emit('credentials-updated', {
				user: { id: 'user123' },
				credentialId: 'cred123',
				credentialName: 'Reporting',
				credentialType: 'postgres',
				credentialDescriptionLength: 9,
				isDynamic: false,
				descriptionOnly: true,
			});
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CREDENTIALS.USER_UPDATED_CREDENTIALS,
				{
					source: 'backend',
					user_id: 'user123',
					user_role: undefined,
					credential_id: 'cred123',
					credential_type: 'postgres',
					has_description: true,
					description_length: 9,
					is_private: false,
				},
			);
		});

		it.each([
			{ descriptionLength: 0, publicApi: false, expected: { public_api: false } },
			{ descriptionLength: 18, publicApi: false, expected: { public_api: false } },
			{
				descriptionLength: 0,
				publicApi: 'editor_ui',
				expected: { public_api: true, public_api_client: 'editor_ui' },
			},
			{
				descriptionLength: 0,
				publicApi: 'n8n_node',
				expected: { public_api: true, public_api_client: 'n8n_node' },
			},
			{
				descriptionLength: 0,
				publicApi: 'n8n_cli',
				expected: { public_api: true, public_api_client: 'n8n_cli' },
			},
			{
				descriptionLength: 18,
				publicApi: 'other',
				expected: { public_api: true, public_api_client: 'other' },
			},
		] as const)(
			'tracks creation with description length $descriptionLength and public API $publicApi',
			({ descriptionLength, publicApi, expected }) => {
				const event: RelayEventMap['credentials-created'] = {
					credentialName: 'My GitHub account',
					credentialDescriptionLength: descriptionLength,
					user: {
						id: 'user123',
						email: 'user@example.com',
						firstName: 'John',
						lastName: 'Doe',
						role: { slug: GLOBAL_OWNER_ROLE.slug },
					},
					credentialType: 'github',
					credentialId: 'cred123',
					publicApi,
					projectId: 'project123',
					projectType: 'personal',
					isDynamic: false,
					supportsManagedAuth: true,
					usesManagedAuth: true,
				};

				eventService.emit('credentials-created', event);

				expect(telemetry.track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.CREDENTIALS.USER_CREATED_CREDENTIALS,
					{
						source: 'backend',
						...expected,
						user_id: 'user123',
						user_role: GLOBAL_OWNER_ROLE.slug,
						credential_type: 'github',
						credential_id: 'cred123',
						has_description: descriptionLength > 0,
						description_length: descriptionLength,
						project_id: 'project123',
						project_type: 'personal',
						is_private: false,
						uses_external_secrets: false,
						jwe_enabled: false,
						credential_supports_managed_auth: true,
						credential_uses_managed_auth: true,
					},
				);
			},
		);

		it.each(['credentials-created', 'credentials-updated'] as const)(
			'reports the managed app version on `%s`',
			(eventName) => {
				eventService.emit(eventName, {
					credentialName: 'My Notion account',
					user: {
						id: 'user123',
						email: 'user@example.com',
						firstName: 'John',
						lastName: 'Doe',
						role: { slug: GLOBAL_OWNER_ROLE.slug },
					},
					credentialType: 'notionOAuth2Api',
					credentialId: 'cred123',
					publicApi: false,
					supportsManagedAuth: true,
					usesManagedAuth: true,
					managedAppVersion: 2,
				});

				expect(telemetry.track).toHaveBeenCalledWith(
					eventName === 'credentials-created'
						? TELEMETRY_EVENT.CREDENTIALS.USER_CREATED_CREDENTIALS
						: TELEMETRY_EVENT.CREDENTIALS.USER_UPDATED_CREDENTIALS,
					expect.objectContaining({ credential_managed_app_version: 2 }),
				);
			},
		);

		it('should track on `credentials-shared` event', () => {
			const event: RelayEventMap['credentials-shared'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialType: 'github',
				credentialId: 'cred123',
				userIdSharer: 'user123',
				userIdsShareesAdded: ['user456', 'user789'],
				shareesRemoved: 1,
			};

			eventService.emit('credentials-shared', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated cred sharing', {
				user_id: 'user123',
				user_role: GLOBAL_OWNER_ROLE.slug,
				credential_type: 'github',
				credential_id: 'cred123',
				user_id_sharer: 'user123',
				user_ids_sharees_added: ['user456', 'user789'],
				sharees_removed: 1,
			});
		});

		it.each([0, 18])('tracks description length %i on update', (descriptionLength) => {
			const event: RelayEventMap['credentials-updated'] = {
				credentialName: 'Rotated token',
				credentialDescriptionLength: descriptionLength,
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred123',
				credentialType: 'github',
				isDynamic: true,
			};

			eventService.emit('credentials-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CREDENTIALS.USER_UPDATED_CREDENTIALS,
				{
					source: 'backend',
					has_description: descriptionLength > 0,
					description_length: descriptionLength,
					user_id: 'user123',
					user_role: GLOBAL_OWNER_ROLE.slug,
					credential_type: 'github',
					credential_id: 'cred123',
					is_private: true,
					uses_external_secrets: false,
					jwe_enabled: false,
					credential_supports_managed_auth: false,
					credential_uses_managed_auth: false,
				},
			);
		});

		it('should track on `credentials-deleted` event', () => {
			const event: RelayEventMap['credentials-deleted'] = {
				credentialName: 'Retired token',
				projectId: 'project123',
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred123',
				credentialType: 'github',
			};

			eventService.emit('credentials-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted credentials', {
				user_id: 'user123',
				user_role: GLOBAL_OWNER_ROLE.slug,
				credential_type: 'github',
				credential_id: 'cred123',
			});
		});

		it('should track on `credentials-probed` event', () => {
			const event: RelayEventMap['credentials-probed'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred123',
				outcome: 'rejected',
			};

			eventService.emit('credentials-probed', event);

			const payload = {
				user_id: 'user123',
				credential_id: 'cred123',
				outcome: 'rejected',
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CREDENTIALS.USER_PROBED_CREDENTIAL,
				payload,
			);
			expect(
				TELEMETRY_EVENT.CREDENTIALS.USER_PROBED_CREDENTIAL.getValidationError(payload),
			).toBeNull();
		});

		it('should track on `oauth-client-registered` event', () => {
			eventService.emit('oauth-client-registered', {
				userId: 'user123',
				credentialId: 'cred123',
				credentialType: 'mcpOAuth2Api',
				method: 'cimd',
				success: true,
				cimdEnabled: true,
				serverSupportsCimd: true,
				serverSupportsDcr: false,
			});

			const payload = {
				user_id: 'user123',
				credential_id: 'cred123',
				credential_type: 'mcpOAuth2Api',
				method: 'cimd',
				success: true,
				cimd_enabled: true,
				server_supports_cimd: true,
				server_supports_dcr: false,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CREDENTIALS.USER_REGISTERED_OAUTH_CLIENT,
				payload,
			);
			expect(
				TELEMETRY_EVENT.CREDENTIALS.USER_REGISTERED_OAUTH_CLIENT.getValidationError(payload),
			).toBeNull();
		});

		it('should track on `private-credential-created` event', () => {
			const event: RelayEventMap['private-credential-created'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred123',
				credentialType: 'gmailOAuth2',
				projectId: 'project456',
				projectType: 'personal',
			};

			eventService.emit('private-credential-created', event);

			expect(telemetry.track).toHaveBeenCalledWith('User created end-user credential', {
				user_id: 'user123',
				user_role: GLOBAL_OWNER_ROLE.slug,
				credential_type: 'gmailOAuth2',
				credential_id: 'cred123',
				project_id: 'project456',
				project_type: 'personal',
			});
		});

		it('should track on `private-credential-toggled-to-private` event', () => {
			const event: RelayEventMap['private-credential-toggled-to-private'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred123',
				credentialType: 'gmailOAuth2',
			};

			eventService.emit('private-credential-toggled-to-private', event);

			expect(telemetry.track).toHaveBeenCalledWith('User made credential end-user', {
				user_id: 'user123',
				user_role: GLOBAL_OWNER_ROLE.slug,
				credential_type: 'gmailOAuth2',
				credential_id: 'cred123',
			});
		});

		it('should track on `private-credential-toggled-to-static` event', () => {
			const event: RelayEventMap['private-credential-toggled-to-static'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred123',
				credentialType: 'gmailOAuth2',
			};

			eventService.emit('private-credential-toggled-to-static', event);

			expect(telemetry.track).toHaveBeenCalledWith('User made credential fixed', {
				user_id: 'user123',
				user_role: GLOBAL_OWNER_ROLE.slug,
				credential_type: 'gmailOAuth2',
				credential_id: 'cred123',
			});
		});

		it('should track on `private-credential-deleted` event', () => {
			const event: RelayEventMap['private-credential-deleted'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialId: 'cred123',
				credentialType: 'gmailOAuth2',
			};

			eventService.emit('private-credential-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted end-user credential', {
				user_id: 'user123',
				user_role: GLOBAL_OWNER_ROLE.slug,
				credential_type: 'gmailOAuth2',
				credential_id: 'cred123',
			});
		});

		it('should track on `private-credential-user-connected` event', () => {
			const event: RelayEventMap['private-credential-user-connected'] = {
				user: { id: 'user123' },
				credentialId: 'cred123',
				credentialType: 'gmailOAuth2',
				supportsManagedAuth: true,
				usesManagedAuth: true,
			};

			eventService.emit('private-credential-user-connected', event);

			expect(telemetry.track).toHaveBeenCalledWith('User connected to end-user credential', {
				user_id: 'user123',
				user_role: undefined,
				credential_type: 'gmailOAuth2',
				credential_id: 'cred123',
				credential_supports_managed_auth: true,
				credential_uses_managed_auth: true,
			});
		});
	});

	describe('LDAP events', () => {
		it('should track on `ldap-general-sync-finished` event', () => {
			const event: RelayEventMap['ldap-general-sync-finished'] = {
				type: 'full',
				succeeded: true,
				usersSynced: 10,
				error: '',
			};

			eventService.emit('ldap-general-sync-finished', event);

			expect(telemetry.track).toHaveBeenCalledWith('Ldap general sync finished', {
				type: 'full',
				succeeded: true,
				users_synced: 10,
				error: '',
			});
		});

		it('should track on `ldap-settings-updated` event', () => {
			const event: RelayEventMap['ldap-settings-updated'] = {
				userId: 'user123',
				loginIdAttribute: 'uid',
				firstNameAttribute: 'givenName',
				lastNameAttribute: 'sn',
				emailAttribute: 'mail',
				ldapIdAttribute: 'entryUUID',
				searchPageSize: 100,
				searchTimeout: 60,
				synchronizationEnabled: true,
				synchronizationInterval: 60,
				loginLabel: 'LDAP Login',
				loginEnabled: true,
			};

			eventService.emit('ldap-settings-updated', {
				...event,
			});

			const { userId: _, ...rest } = event;

			expect(telemetry.track).toHaveBeenCalledWith('User updated Ldap settings', {
				user_id: 'user123',
				...rest,
			});
		});

		it('should track on `ldap-login-sync-failed` event', () => {
			const event: RelayEventMap['ldap-login-sync-failed'] = {
				error: 'Connection failed',
			};

			eventService.emit('ldap-login-sync-failed', event);

			expect(telemetry.track).toHaveBeenCalledWith('Ldap login sync failed', {
				error: 'Connection failed',
			});
		});

		it('should track on `login-failed-due-to-ldap-disabled` event', () => {
			const event: RelayEventMap['login-failed-due-to-ldap-disabled'] = {
				userId: 'user123',
			};

			eventService.emit('login-failed-due-to-ldap-disabled', event);

			expect(telemetry.track).toHaveBeenCalledWith('User login failed since ldap disabled', {
				user_ud: 'user123',
			});
		});
	});

	describe('SSO events', () => {
		it('should track on `sso-user-project-access-updated` event', () => {
			const event: RelayEventMap['sso-user-project-access-updated'] = {
				userId: 'user123',
				projectsRemoved: 2,
				projectsAdded: 3,
			};

			eventService.emit('sso-user-project-access-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('Sso user project access update', {
				user_id: 'user123',
				projects_removed: 2,
				projects_added: 3,
			});
		});

		it('should track on `sso-user-instance-role-updated` event', () => {
			const event: RelayEventMap['sso-user-instance-role-updated'] = {
				userId: 'user123',
				role: 'global:admin',
			};

			eventService.emit('sso-user-instance-role-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('Sso user instance role update', {
				user_id: 'user123',
				role: 'global:admin',
			});
		});

		it('should track on `sso-settings-updated` event', () => {
			const event: RelayEventMap['sso-settings-updated'] = {
				user: {
					id: 'user123',
					email: 'owner@example.com',
					firstName: 'Olga',
					lastName: 'Owner',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				protocol: 'saml',
				loginEnabled: true,
				fieldsChanged: ['metadata', 'loginEnabled'],
				publicApi: false,
			};

			eventService.emit('sso-settings-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.SSO.USER_UPDATED_SSO_SETTINGS, {
				user_id: 'user123',
				authentication_method: 'saml',
				is_active: true,
				fields_changed: ['metadata', 'loginEnabled'],
				public_api: false,
			});
		});

		it('should track on `provisioning-settings-updated` event', () => {
			eventService.emit('provisioning-settings-updated', {
				user: { id: 'user123', email: 'user@example.com', role: { slug: GLOBAL_OWNER_ROLE.slug } },
				authenticationMethod: 'saml',
				assignmentMethod: 'instance_and_project_roles',
				roleMappingMethod: 'n8n_rule_mapping',
				instanceRuleCount: 2,
				projectRuleCount: 1,
			});

			const [, properties] = telemetry.track.mock.calls.find(
				([event]) =>
					(event as unknown) === TELEMETRY_EVENT.PROVISIONING.USER_UPDATED_PROVISIONING_SETTINGS,
			)!;
			expect(properties).toEqual({
				user_id: 'user123',
				authentication_method: 'saml',
				assignment_method: 'instance_and_project_roles',
				role_mapping_method: 'n8n_rule_mapping',
				instance_rule_count: 2,
				project_rule_count: 1,
			});
			expect(
				TELEMETRY_EVENT.PROVISIONING.USER_UPDATED_PROVISIONING_SETTINGS.getValidationError(
					properties,
				),
			).toBeNull();
		});
	});

	describe('workflow events', () => {
		it('should track on `workflow-created` event', async () => {
			const event: RelayEventMap['workflow-created'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowBase>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
					staticData: {},
				}),
				publicApi: false,
				projectId: 'project123',
				projectType: 'personal',
			};

			eventService.emit('workflow-created', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith('User created workflow', {
				user_id: 'user123',
				workflow_id: 'workflow123',
				node_graph_string: expect.any(String),
				public_api: false,
				project_id: 'project123',
				project_type: 'personal',
				otel_workflow_custom_tags_count: 0,
				otel_nodes_with_custom_tags_count: 0,
				otel_node_custom_tags_count: 0,
				time_saved_mode: 'fixed',
				time_saved_per_execution: undefined,
				time_saved_node_count: 0,
				time_saved_node_modes: { once: 0, per_item: 0 },
				source: 'ui',
			});
		});

		it('should track `workflow-created` for a `ui` create and not for an `n8n-ai` create', async () => {
			const event: RelayEventMap['workflow-created'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowBase>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
					staticData: {},
				}),
				publicApi: false,
				projectId: 'project123',
				projectType: 'personal',
			};

			eventService.emit('workflow-created', { ...event, source: 'n8n-ai' });
			await flushPromises();

			expect(telemetry.track).not.toHaveBeenCalledWith('User created workflow', expect.anything());

			eventService.emit('workflow-created', { ...event, source: 'ui' });
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'User created workflow',
				expect.objectContaining({ workflow_id: 'workflow123', source: 'ui' }),
			);
		});

		it('should track OTEL custom telemetry tag counts on `workflow-created` event', async () => {
			const event: RelayEventMap['workflow-created'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowBase>({
					id: 'workflow123',
					name: 'Test Workflow',
					connections: {},
					settings: {
						customTelemetryTags: [{ key: 'env', value: 'production' }],
					},
					nodes: [
						{
							id: 'node-1',
							name: 'Node 1',
							type: 'n8n-nodes-base.noOp',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							customTelemetryTags: {
								tag: [
									{ key: 'node-env', value: 'production' },
									{ key: 'node-team', value: 'engineering' },
								],
							},
						},
						{
							id: 'node-2',
							name: 'Node 2',
							type: 'n8n-nodes-base.noOp',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							customTelemetryTags: {
								tag: [{ key: 'node-region', value: 'eu' }],
							},
						},
					],
				}),
				publicApi: false,
				projectId: 'project123',
				projectType: 'personal',
			};

			eventService.emit('workflow-created', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'User created workflow',
				expect.objectContaining({
					otel_workflow_custom_tags_count: 1,
					otel_nodes_with_custom_tags_count: 2,
					otel_node_custom_tags_count: 3,
				}),
			);
		});

		it('should truncate node_graph_string when it exceeds size limit', async () => {
			const largeNodeGraph: INodesGraphResult = {
				nodeGraph: {
					node_types: Array.from({ length: 1000 }, (_, i) => `n8n-nodes-base.node${i}`),
					node_connections: Array.from({ length: 1000 }, (_, i) => ({
						start: `${i}`,
						end: `${i + 1}`,
					})),
					nodes: Object.fromEntries(
						Array.from({ length: 500 }, (_, i) => [
							`${i}`,
							{
								id: `node-${i}`,
								type: `n8n-nodes-base.veryLongNodeTypeName${i}`,
								version: 1,
								position: [i * 100, i * 100],
							},
						]),
					),
					notes: {},
					is_pinned: false,
				},
				nameIndices: {},
				webhookNodeNames: [],
				evaluationTriggerNodeNames: [],
			};

			vi.spyOn(TelemetryHelpers, 'generateNodesGraph').mockReturnValueOnce(largeNodeGraph);

			const event: RelayEventMap['workflow-created'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowBase>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
					staticData: {},
				}),
				publicApi: false,
				projectId: 'project123',
				projectType: 'personal',
			};

			eventService.emit('workflow-created', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith('User created workflow', {
				user_id: 'user123',
				workflow_id: 'workflow123',
				node_graph_string: '{}',
				public_api: false,
				project_id: 'project123',
				project_type: 'personal',
				otel_workflow_custom_tags_count: 0,
				otel_nodes_with_custom_tags_count: 0,
				otel_node_custom_tags_count: 0,
				time_saved_mode: 'fixed',
				time_saved_per_execution: undefined,
				time_saved_node_count: 0,
				time_saved_node_modes: { once: 0, per_item: 0 },
				source: 'ui',
			});
		});

		it('should track on `workflow-activated` event with source', async () => {
			const event: RelayEventMap['workflow-activated'] = {
				user: {
					id: 'user123',
					// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
					createdAt: new Date('2025-01-01T00:00:00.000Z'),
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				} as Person,
				workflowId: 'workflow123',
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
				}),
				publicApi: 'other',
				source: 'api',
			};

			eventService.emit('workflow-activated', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_ACTIVATED_WORKFLOW,
				{
					user_id: 'user123',
					workflow_id: 'workflow123',
					public_api: true,
					public_api_client: 'other',
					source: 'api',
					private_credentials_count: 0,
					private_credential_types: [],
					// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
					empty_group_count: 0,
				},
			);
		});

		it('should default source to ui on `workflow-activated` event', async () => {
			const event: RelayEventMap['workflow-activated'] = {
				user: {
					id: 'user123',
					// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
					createdAt: new Date('2025-01-01T00:00:00.000Z'),
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				} as Person,
				workflowId: 'workflow123',
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
				}),
				publicApi: false,
			};

			eventService.emit('workflow-activated', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_ACTIVATED_WORKFLOW,
				{
					user_id: 'user123',
					workflow_id: 'workflow123',
					public_api: false,
					source: 'ui',
					private_credentials_count: 0,
					private_credential_types: [],
					// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
					empty_group_count: 0,
				},
			);
		});

		describe('engine of the published version', () => {
			const httpRequestNode: INode = {
				id: 'node-1',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4,
				position: [0, 0],
				parameters: {},
			};

			const publishEvent = (
				engineType: 'v1' | 'v2',
				previousActiveVersionId?: string,
				nodes: INode[] = [],
			): RelayEventMap['workflow-activated'] => ({
				user: { id: 'user123', role: { slug: GLOBAL_OWNER_ROLE.slug } } as User,
				workflowId: 'workflow123',
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					nodes,
					connections: {},
					settings: {},
					activeVersion: mock<WorkflowHistory>({
						versionId: 'version-new',
						nodes,
						nodeGroups: [],
						connections: {},
						settings: { engineType },
					}),
				}),
				previousActiveVersionId,
				publicApi: false,
			});

			beforeEach(() => {
				moduleRegistry.isActive.mockImplementation((name) => name === 'engine-v2');
			});

			afterEach(() => {
				moduleRegistry.isActive.mockReset();
			});

			it('reports only the engine on a first publish', async () => {
				eventService.emit('workflow-activated', publishEvent('v2'));
				await flushPromises();

				const properties = telemetry.track.mock.calls[0][1];
				expect(properties).toMatchObject({ engine_type: 'v2' });
				expect(properties).not.toHaveProperty('previous_engine_type');
				expect(properties).not.toHaveProperty('engine_v2_incompatibilities');
				expect(workflowHistoryRepository.findVersionSettings).not.toHaveBeenCalled();
			});

			it('reports the previous engine on a change from v1 to v2', async () => {
				workflowHistoryRepository.findVersionSettings.mockResolvedValue({ engineType: 'v1' });

				eventService.emit('workflow-activated', publishEvent('v2', 'version-old'));
				await flushPromises();

				expect(workflowHistoryRepository.findVersionSettings).toHaveBeenCalledWith('version-old');
				const properties = telemetry.track.mock.calls[0][1];
				expect(properties).toMatchObject({ engine_type: 'v2', previous_engine_type: 'v1' });
				expect(properties).not.toHaveProperty('engine_v2_incompatibilities');
			});

			it('reports the engine v2 findings without node details on a change from v2 to v1', async () => {
				workflowHistoryRepository.findVersionSettings.mockResolvedValue({ engineType: 'v2' });
				const unsupportedNode: INode = {
					...httpRequestNode,
					id: 'node-2',
					name: 'Chat Trigger',
					type: '@n8n/n8n-nodes-langchain.chatTrigger',
					typeVersion: 1,
				};

				eventService.emit(
					'workflow-activated',
					publishEvent('v1', 'version-old', [unsupportedNode]),
				);
				await flushPromises();

				const properties = telemetry.track.mock.calls[0][1];
				expect(properties).toMatchObject({ engine_type: 'v1', previous_engine_type: 'v2' });
				const findings = properties?.engine_v2_incompatibilities as Array<Record<string, unknown>>;
				expect(findings.length).toBeGreaterThan(0);
				for (const finding of findings) {
					expect(Object.keys(finding).sort()).toEqual(['code', 'kind', 'severity']);
				}
			});

			it('reports no engine when the engine v2 module is not active', async () => {
				moduleRegistry.isActive.mockReturnValue(false);

				eventService.emit('workflow-activated', publishEvent('v1', 'version-old'));
				await flushPromises();

				const properties = telemetry.track.mock.calls[0][1];
				expect(properties).not.toHaveProperty('engine_type');
				expect(properties).not.toHaveProperty('previous_engine_type');
				expect(workflowHistoryRepository.findVersionSettings).not.toHaveBeenCalled();
			});
		});

		// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
		it('counts empty groups in the published workflow version', async () => {
			const anchor: INode = {
				id: 'anchor',
				name: 'Empty Group Anchor',
				type: 'n8n-nodes-base.noOp',
				typeVersion: 1,
				position: [0, 0],
				parameters: { emptyGroupAnchor: true },
			};
			const event: RelayEventMap['workflow-activated'] = {
				user: {
					id: 'user123',
					createdAt: new Date('2025-01-01T00:00:00.000Z'),
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				} as User,
				workflowId: 'workflow123',
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					nodes: [],
					nodeGroups: [],
					connections: {},
					activeVersion: mock<WorkflowHistory>({
						nodes: [anchor],
						nodeGroups: [{ id: 'group-1', name: 'Group 1', nodeIds: [anchor.id] }],
						connections: {},
					}),
				}),
				publicApi: false,
			};

			eventService.emit('workflow-activated', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_ACTIVATED_WORKFLOW,
				expect.objectContaining({ empty_group_count: 1 }),
			);
			expect(postHogClient.getFeatureFlags).toHaveBeenLastCalledWith({
				id: 'user123',
				createdAt: new Date('2025-01-01T00:00:00.000Z'),
			});
		});

		// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
		it('omits the empty group count when the feature is disabled', async () => {
			postHogClient.getFeatureFlags.mockResolvedValue({ [EMPTY_CANVAS_GROUPS_FLAG]: false });
			const event: RelayEventMap['workflow-activated'] = {
				user: {
					id: 'user123',
					createdAt: new Date('2025-01-01T00:00:00.000Z'),
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				} as User,
				workflowId: 'workflow123',
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					nodes: [],
					connections: {},
				}),
				publicApi: false,
			};

			eventService.emit('workflow-activated', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_ACTIVATED_WORKFLOW,
				expect.not.objectContaining({ empty_group_count: expect.anything() }),
			);
		});

		// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
		it('tracks workflow activation when feature flag lookup fails', async () => {
			postHogClient.getFeatureFlags.mockRejectedValueOnce(new Error('PostHog unavailable'));
			const event: RelayEventMap['workflow-activated'] = {
				user: {
					id: 'user123',
					createdAt: new Date('2025-01-01T00:00:00.000Z'),
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				} as User,
				workflowId: 'workflow123',
				workflow: mock<IWorkflowDb>({ nodes: [], connections: {} }),
				publicApi: false,
			};

			eventService.emit('workflow-activated', event);
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_ACTIVATED_WORKFLOW,
				expect.not.objectContaining({ empty_group_count: expect.anything() }),
			);
		});

		it('should track on `workflow-deactivated` event with source', () => {
			const event: RelayEventMap['workflow-deactivated'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflowId: 'workflow123',
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
				}),
				publicApi: 'other',
				deactivatedVersionId: 'version-abc-123',
				source: 'n8n-mcp',
			};

			eventService.emit('workflow-deactivated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deactivated workflow', {
				user_id: 'user123',
				workflow_id: 'workflow123',
				public_api: true,
				public_api_client: 'other',
				deactivated_version_id: 'version-abc-123',
				source: 'n8n-mcp',
			});
		});

		it('should default source to ui on `workflow-deactivated` event', () => {
			const event: RelayEventMap['workflow-deactivated'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflowId: 'workflow123',
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
				}),
				publicApi: false,
				deactivatedVersionId: null,
			};

			eventService.emit('workflow-deactivated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deactivated workflow', {
				user_id: 'user123',
				workflow_id: 'workflow123',
				public_api: false,
				deactivated_version_id: null,
				source: 'ui',
			});
		});

		it('should track on `workflow-archived` event', () => {
			const event: RelayEventMap['workflow-archived'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflowId: 'workflow123',
				publicApi: false,
			};

			eventService.emit('workflow-archived', event);

			expect(telemetry.track).toHaveBeenCalledWith('User archived workflow', {
				user_id: 'user123',
				workflow_id: 'workflow123',
				public_api: false,
			});
		});

		it('should track on `workflow-unarchived` event', () => {
			const event: RelayEventMap['workflow-unarchived'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflowId: 'workflow123',
				publicApi: false,
			};

			eventService.emit('workflow-unarchived', event);

			expect(telemetry.track).toHaveBeenCalledWith('User unarchived workflow', {
				user_id: 'user123',
				workflow_id: 'workflow123',
				public_api: false,
			});
		});

		it('should track on `workflow-deleted` event', () => {
			const event: RelayEventMap['workflow-deleted'] = {
				workflowName: 'Deleted Workflow',
				projectId: 'project123',
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflowId: 'workflow123',
				publicApi: false,
			};

			eventService.emit('workflow-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted workflow', {
				user_id: 'user123',
				workflow_id: 'workflow123',
				public_api: false,
			});
		});

		it('should track on `workflow-post-execute` event', async () => {
			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
				}),
				userId: 'user123',
				executionId: 'execution123',
			};

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith({
				execution_source: 'user',
				is_manual: false,
				success: false,
				user_id: 'user123',
				version_cli: N8N_VERSION,
				workflow_id: 'workflow123',
				used_end_user_credentials: false,
				end_user_credentials_attempted_count: 0,
				end_user_credentials_resolved_count: 0,
			});
		});

		it('should set `used_end_user_credentials` when an end-user credential resolution was attempted but failed', async () => {
			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
				}),
				userId: 'user123',
				executionId: 'execution123',
				runData: {
					data: {
						resultData: {
							runData: {
								// Node failed to resolve a private credential (e.g. user not connected):
								// `attemptedDynamicCredentials` is set even though `usedDynamicCredentials` is not.
								Slack: [{ attemptedDynamicCredentials: true, executionStatus: 'error' }],
							},
						},
					},
				} as unknown as IRun,
			};

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith(
				expect.objectContaining({
					used_end_user_credentials: true,
					end_user_credentials_attempted_count: 1,
					end_user_credentials_resolved_count: 0,
				}),
			);
		});

		it('should count attempted vs resolved end-user credentials and the effective resolver', async () => {
			dynamicCredentialsProxy.getEffectiveResolverId.mockReturnValueOnce('system-n8n');

			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
				}),
				userId: 'user123',
				executionId: 'execution123',
				runData: {
					data: {
						resultData: {
							runData: {
								Slack: [{ attemptedDynamicCredentials: true, usedDynamicCredentials: true }],
								// Attempted but not resolved (e.g. running user has not connected).
								Notion: [{ attemptedDynamicCredentials: true }],
							},
						},
					},
				} as unknown as IRun,
			};

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith(
				expect.objectContaining({
					used_end_user_credentials: true,
					end_user_credentials_attempted_count: 2,
					end_user_credentials_resolved_count: 1,
					credential_resolver_id: 'system-n8n',
				}),
			);
		});

		it('should track on `workflow-saved` event', async () => {
			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
				}),
				publicApi: false,
			};

			eventService.emit('workflow-saved', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith('User saved workflow', {
				user_id: 'user123',
				workflow_id: 'workflow123',
				node_graph_string: expect.any(String),
				notes_count_overlapping: 0,
				notes_count_non_overlapping: 0,
				version_cli: expect.any(String),
				num_tags: 0,
				public_api: false,
				sharing_role: undefined,
				meta: undefined, // workflow.meta is undefined in mock
				workflow_edited_no_pos: false,
				credential_edited: false,
				ai_builder_assisted: false,
				identity_extractor_changed: false,
				redaction_policy: undefined,
				private_credentials_count: 0,
				private_credential_types: [],
				otel_workflow_custom_tags_count: 0,
				otel_nodes_with_custom_tags_count: 0,
				otel_node_custom_tags_count: 0,
				time_saved_mode: 'fixed',
				time_saved_per_execution: undefined,
				time_saved_node_count: 0,
				time_saved_node_modes: { once: 0, per_item: 0 },
				source: 'ui',
			});
		});

		it('should track the time saved setup on `workflow-saved` event', async () => {
			const timeSavedNode = (name: string, parameters: INode['parameters']): INode => ({
				id: name,
				name,
				type: 'n8n-nodes-base.timeSaved',
				typeVersion: 1,
				position: [0, 0],
				parameters,
				disabled: false,
			});
			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					nodes: [timeSavedNode('A', {}), timeSavedNode('B', { mode: 'perItem' })],
					connections: {},
					settings: { timeSavedMode: 'dynamic', timeSavedPerExecution: 3 },
				}),
				publicApi: false,
				source: 'api',
			};

			eventService.emit('workflow-saved', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'User saved workflow',
				expect.objectContaining({
					time_saved_mode: 'dynamic',
					time_saved_per_execution: 3,
					time_saved_node_count: 2,
					time_saved_node_modes: { once: 1, per_item: 1 },
					source: 'api',
				}),
			);
		});

		it('should track each workflow a source control pull imported', async () => {
			eventService.emit('workflow-imported', {
				workflowId: 'workflow123',
				userId: 'user123',
				timeSaved: { mode: 'fixed', perExecution: 10, nodeModes: { once: 1, perItem: 0 } },
			});

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.INSTANCE_IMPORTED_WORKFLOW,
				{
					user_id: 'user123',
					workflow_id: 'workflow123',
					source: 'source-control',
					time_saved_mode: 'fixed',
					time_saved_per_execution: 10,
					time_saved_node_count: 1,
					time_saved_node_modes: { once: 1, per_item: 0 },
				},
			);
		});

		it('should track each workflow a CLI import wrote', async () => {
			eventService.emit('server-cli-import', {
				activeState: 'false',
				workflowCount: 2,
				separate: false,
				userId: 'user123',
				workflows: [
					{
						workflowId: 'workflow1',
						timeSaved: { mode: 'dynamic', nodeModes: { once: 0, perItem: 2 } },
					},
					{
						workflowId: 'workflow2',
						timeSaved: { mode: 'fixed', perExecution: 5, nodeModes: { once: 0, perItem: 0 } },
					},
				],
			});

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith('User imported workflows via server cli', {
				active_state: 'false',
				workflow_count: 2,
				separate: false,
			});
			expect(telemetry.track).toHaveBeenCalledTimes(3);
			expect(telemetry.track).toHaveBeenNthCalledWith(
				2,
				TELEMETRY_EVENT.WORKFLOW.INSTANCE_IMPORTED_WORKFLOW,
				{
					user_id: 'user123',
					workflow_id: 'workflow1',
					source: 'cli',
					time_saved_mode: 'dynamic',
					time_saved_per_execution: undefined,
					time_saved_node_count: 2,
					time_saved_node_modes: { once: 0, per_item: 2 },
				},
			);
			expect(telemetry.track).toHaveBeenNthCalledWith(
				3,
				TELEMETRY_EVENT.WORKFLOW.INSTANCE_IMPORTED_WORKFLOW,
				{
					user_id: 'user123',
					workflow_id: 'workflow2',
					source: 'cli',
					time_saved_mode: 'fixed',
					time_saved_per_execution: 5,
					time_saved_node_count: 0,
					time_saved_node_modes: { once: 0, per_item: 0 },
				},
			);
		});

		it('should track OTEL custom telemetry tag counts on `workflow-saved` event', async () => {
			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					connections: {},
					settings: {
						customTelemetryTags: [
							{ key: 'env', value: 'production' },
							{ key: 'team', value: 'engineering' },
						],
					},
					nodes: [
						{
							id: 'node-1',
							name: 'Node 1',
							type: 'n8n-nodes-base.noOp',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							customTelemetryTags: {
								tag: [
									{ key: 'node-env', value: 'production' },
									{ key: 'node-team', value: 'engineering' },
								],
							},
						},
						{
							id: 'node-2',
							name: 'Node 2',
							type: 'n8n-nodes-base.noOp',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							customTelemetryTags: {
								tag: [{ key: 'node-region', value: 'eu' }],
							},
						},
						{
							id: 'node-3',
							name: 'Node 3',
							type: 'n8n-nodes-base.noOp',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
					],
				}),
				publicApi: false,
			};

			eventService.emit('workflow-saved', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'User saved workflow',
				expect.objectContaining({
					otel_workflow_custom_tags_count: 2,
					otel_nodes_with_custom_tags_count: 2,
					otel_node_custom_tags_count: 3,
				}),
			);
		});

		it('should track resolver settings when credentialResolverId changes', async () => {
			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
					settings: {
						credentialResolverId: 'resolver-123',
						redactionPolicy: undefined,
						timeSavedPerExecution: undefined,
					},
				}),
				publicApi: false,
				settingsChanged: {
					credentialResolverId: {
						from: null,
						to: 'resolver-123',
					},
				},
			};

			eventService.emit('workflow-saved', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith('User saved workflow', {
				user_id: 'user123',
				workflow_id: 'workflow123',
				node_graph_string: expect.any(String),
				notes_count_overlapping: 0,
				notes_count_non_overlapping: 0,
				version_cli: expect.any(String),
				num_tags: 0,
				public_api: false,
				sharing_role: undefined,
				meta: undefined,
				workflow_edited_no_pos: false,
				credential_edited: false,
				ai_builder_assisted: false,
				credential_resolver_id: 'resolver-123',
				identity_extractor_changed: false,
				redaction_policy: undefined,
				private_credentials_count: 0,
				private_credential_types: [],
				otel_workflow_custom_tags_count: 0,
				otel_nodes_with_custom_tags_count: 0,
				otel_node_custom_tags_count: 0,
				time_saved_mode: 'fixed',
				time_saved_per_execution: undefined,
				time_saved_node_count: 0,
				time_saved_node_modes: { once: 0, per_item: 0 },
				source: 'ui',
			});
		});

		it('should emit the system resolver id when credentialResolverId is cleared', async () => {
			dynamicCredentialsProxy.getSystemResolverId.mockReturnValue('system-resolver');

			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
					settings: { credentialResolverId: undefined, redactionPolicy: undefined },
				}),
				publicApi: false,
				settingsChanged: {
					credentialResolverId: {
						from: 'resolver-123',
						to: null,
					},
				},
			};

			eventService.emit('workflow-saved', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'User saved workflow',
				expect.objectContaining({
					credential_resolver_id: 'system-resolver',
				}),
			);
		});

		it('should report private credential usage on `workflow-saved` event', async () => {
			licenseState.isDynamicCredentialsLicensed.mockReturnValueOnce(true);
			credentialsRepository.find.mockResolvedValueOnce([
				mock<CredentialsEntity>({ id: 'cred-1', type: 'slackApi' }),
				mock<CredentialsEntity>({ id: 'cred-2', type: 'notionApi' }),
			]);

			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					connections: {},
					nodes: [
						{
							id: 'node-1',
							name: 'Slack',
							type: 'n8n-nodes-base.slack',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							credentials: { slackApi: { id: 'cred-1', name: 'Slack account' } },
						},
						{
							id: 'node-2',
							name: 'Notion',
							type: 'n8n-nodes-base.notion',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							credentials: { notionApi: { id: 'cred-2', name: 'Notion account' } },
						},
					],
				}),
				publicApi: false,
			};

			eventService.emit('workflow-saved', event);

			await flushPromises();

			expect(credentialsRepository.find).toHaveBeenCalledWith({
				where: { id: In(['cred-1', 'cred-2']), isResolvable: true },
				select: ['id', 'type'],
			});
			expect(telemetry.track).toHaveBeenCalledWith(
				'User saved workflow',
				expect.objectContaining({
					private_credentials_count: 2,
					private_credential_types: ['slackApi', 'notionApi'],
				}),
			);
		});

		it('should report private credential usage on `workflow-activated` event', async () => {
			licenseState.isDynamicCredentialsLicensed.mockReturnValueOnce(true);
			credentialsRepository.find.mockResolvedValueOnce([
				mock<CredentialsEntity>({ id: 'cred-1', type: 'slackApi' }),
			]);

			const event: RelayEventMap['workflow-activated'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflowId: 'workflow123',
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					connections: {},
					nodes: [
						{
							id: 'node-1',
							name: 'Slack',
							type: 'n8n-nodes-base.slack',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							credentials: { slackApi: { id: 'cred-1', name: 'Slack account' } },
						},
					],
				}),
				publicApi: false,
			};

			eventService.emit('workflow-activated', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.USER_ACTIVATED_WORKFLOW,
				expect.objectContaining({
					private_credentials_count: 1,
					private_credential_types: ['slackApi'],
				}),
			);
		});

		it('should count each private credential but de-duplicate types when several share a type', async () => {
			licenseState.isDynamicCredentialsLicensed.mockReturnValueOnce(true);
			credentialsRepository.find.mockResolvedValueOnce([
				mock<CredentialsEntity>({ id: 'cred-1', type: 'slackApi' }),
				mock<CredentialsEntity>({ id: 'cred-2', type: 'slackApi' }),
				mock<CredentialsEntity>({ id: 'cred-3', type: 'notionApi' }),
			]);

			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					connections: {},
					nodes: [
						{
							id: 'node-1',
							name: 'Slack 1',
							type: 'n8n-nodes-base.slack',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							credentials: { slackApi: { id: 'cred-1', name: 'Slack account 1' } },
						},
						{
							id: 'node-2',
							name: 'Slack 2',
							type: 'n8n-nodes-base.slack',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							credentials: { slackApi: { id: 'cred-2', name: 'Slack account 2' } },
						},
						{
							id: 'node-3',
							name: 'Notion',
							type: 'n8n-nodes-base.notion',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							credentials: { notionApi: { id: 'cred-3', name: 'Notion account' } },
						},
					],
				}),
				publicApi: false,
			};

			eventService.emit('workflow-saved', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'User saved workflow',
				expect.objectContaining({
					// Three credentials, but only two distinct types.
					private_credentials_count: 3,
					private_credential_types: ['slackApi', 'notionApi'],
				}),
			);
		});

		it('should track redaction policy when it changes', async () => {
			const event: RelayEventMap['workflow-saved'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				workflow: mock<IWorkflowDb>({
					id: 'workflow123',
					name: 'Test Workflow',
					nodes: [],
					connections: {},
					settings: { redactionPolicy: 'all' },
				}),
				publicApi: false,
				settingsChanged: {
					redactionPolicy: {
						from: 'none',
						to: 'all',
					},
				},
			};

			eventService.emit('workflow-saved', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'User saved workflow',
				expect.objectContaining({
					redaction_policy: 'all',
				}),
			);
		});

		it('should track on `execution-data-revealed` event', () => {
			const event: RelayEventMap['execution-data-revealed'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				executionId: 'exec123',
				workflowId: 'workflow123',
				ipAddress: '127.0.0.1',
				userAgent: 'test-agent',
				redactionPolicy: 'all',
			};

			eventService.emit('execution-data-revealed', event);

			expect(telemetry.track).toHaveBeenCalledWith('User confirmed reveal data', {
				user_id: 'user123',
				execution_id: 'exec123',
				workflow_id: 'workflow123',
				redaction_policy: 'all',
			});
		});

		it('should track on `workflow-sharing-updated` event', () => {
			const event: RelayEventMap['workflow-sharing-updated'] = {
				workflowId: 'workflow123',
				userIdSharer: 'user123',
				userIdList: ['user456', 'user789'],
			};

			eventService.emit('workflow-sharing-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated workflow sharing', {
				workflow_id: 'workflow123',
				user_id_sharer: 'user123',
				user_id_list: ['user456', 'user789'],
			});
		});
	});

	describe('package import/export events', () => {
		it('should track on `n8n-package-imported` event with params and counts', () => {
			const event: RelayEventMap['n8n-package-imported'] = {
				user: { id: 'user123' },
				projectIds: ['project123'],
				folderId: 'folder123',
				workflowIds: ['wf1', 'wf2', 'wf3'],
				agentIds: ['agent1', 'agent2'],
				options: {
					workflowConflictPolicy: 'new-version',
					conflictPolicy: 'new-version',
					agentIdPolicy: 'source',
					agentPublishingPolicy: 'match-source',
					workflowIdPolicy: 'source',
					credentialMatchingMode: 'id-only',
					credentialMissingMode: 'must-preexist',
					credentialConflictPolicy: 'fail',
					workflowPublishingPolicy: 'preserve-published-state',
					missingNodeTypeMode: 'fail',
					projectConflictPolicy: 'merge',
					folderConflictPolicy: 'merge',
					overwriteDeletionPolicy: 'archive',
					dataTableMatchingMode: 'by-id',
					dataTableMissingMode: 'create',
					dataTableSchemaConflictPolicy: 'keep-existing',
					variableMissingMode: 'create-stub',
					variableConflictPolicy: 'overwrite',
					variableParentPolicy: 'global',
					tagMissingMode: 'create',
					tagConflictPolicy: 'rename',
				},
				packageSourceId: 'source-instance-1',
				packageVersion: '1',
				credentialIds: {
					matched: ['cred1', 'cred2'],
					created: [],
					updated: [],
				},
				counts: {
					agents: { created: 1, updated: 1, skipped: 1 },
					workflows: {
						created: 2,
						updated: 1,
						skipped: 1,
						archived: 3,
						deleted: 2,
					},
					folders: {
						removed: 1,
					},
					credentials: {
						matched: 2,
						created: 1,
						updated: 4,
						requirements: 3,
					},
					dataTables: {
						matched: 1,
						created: 1,
						updated: 1,
						requirements: 2,
					},
					variables: {
						matched: 1,
						missing: 1,
						created: 3,
						stubbed: 2,
						updated: 4,
						requirements: 2,
					},
					tags: {
						matched: 6,
						created: 7,
						renamed: 8,
						reconciled: 11,
						skipped: 9,
						requirements: 10,
					},
					skills: { created: 12, updated: 13, unchanged: 14, skipped: 15, deleted: 16 },
				},
			};

			eventService.emit('n8n-package-imported', event);

			expect(telemetry.track).toHaveBeenCalledWith('User imported n8n package', {
				user_id: 'user123',
				workflow_conflict_policy: 'new-version',
				conflict_policy: 'new-version',
				agent_id_policy: 'source',
				agent_publishing_policy: 'match-source',
				agents_created: 1,
				agents_updated: 1,
				agents_skipped: 1,
				skills_created: 12,
				skills_updated: 13,
				skills_unchanged: 14,
				skills_skipped: 15,
				skills_deleted: 16,
				workflow_id_policy: 'source',
				credential_matching_mode: 'id-only',
				credential_missing_mode: 'must-preexist',
				credential_conflict_policy: 'fail',
				workflow_publishing_policy: 'preserve-published-state',
				missing_node_type_mode: 'fail',
				project_conflict_policy: 'merge',
				folder_conflict_policy: 'merge',
				overwrite_deletion_policy: 'archive',
				data_table_matching_mode: 'by-id',
				data_table_missing_mode: 'create',
				data_table_schema_conflict_policy: 'keep-existing',
				variable_missing_mode: 'create-stub',
				variable_conflict_policy: 'overwrite',
				variable_parent_policy: 'global',
				tag_missing_mode: 'create',
				tag_conflict_policy: 'rename',
				workflows_created: 2,
				workflows_updated: 1,
				workflows_skipped: 1,
				workflows_archived: 3,
				workflows_deleted: 2,
				folders_removed: 1,
				credentials_matched: 2,
				credentials_created: 1,
				credentials_updated: 4,
				credentials_required: 3,
				data_tables_matched: 1,
				data_tables_created: 1,
				data_tables_updated: 1,
				data_tables_required: 2,
				variables_matched: 1,
				variables_missing: 1,
				variables_with_value_created: 3,
				variables_stubs_created: 2,
				variables_updated: 4,
				variables_required: 2,
				tags_matched: 6,
				tags_created: 7,
				tags_renamed: 8,
				tags_reconciled: 11,
				tags_skipped: 9,
				tags_required: 10,
			});
		});

		it.each([undefined, 5])('tracks n8n-package-exported with %s Skills', (skills) => {
			const event: RelayEventMap['n8n-package-exported'] = {
				user: { id: 'user123' },
				agentIds: ['agent1', 'agent2'],
				workflowIds: ['wf1', 'wf2', 'wf3'],
				projectIds: ['proj1'],
				counts: {
					agents: 2,
					skills,
					workflows: 3,
					folders: 1,
					credentials: 2,
					dataTables: 1,
					variables: 4,
					tags: 2,
				},
				credentialExportPolicy: 'expressions-and-settings',
				includeArchived: true,
			};

			eventService.emit('n8n-package-exported', event);

			expect(telemetry.track).toHaveBeenCalledWith('User exported n8n package', {
				user_id: 'user123',
				agent_count: 2,
				skill_count: skills ?? 0,
				workflow_count: 3,
				folder_count: 1,
				credential_count: 2,
				data_table_count: 1,
				variable_count: 4,
				tag_count: 2,
				credential_export_policy: 'expressions-and-settings',
				include_archived_workflows: true,
			});
		});

		it('should track on `n8n-package-export-failed` event with entity counts and reason only, not ids', () => {
			const event: RelayEventMap['n8n-package-export-failed'] = {
				user: { id: 'user123' },
				agentIds: ['agent1', 'agent2'],
				reason: 'access-denied',
				workflowIds: ['wf1', 'wf2'],
			};

			eventService.emit('n8n-package-export-failed', event);

			expect(telemetry.track).toHaveBeenCalledWith('User package export failed', {
				user_id: 'user123',
				agent_count: 2,
				reason: 'access-denied',
				workflow_count: 2,
				folder_count: 0,
				project_count: 0,
			});
		});

		it('should track on `n8n-package-import-failed` event with reason only, no project/folder ids', () => {
			const event: RelayEventMap['n8n-package-import-failed'] = {
				user: { id: 'user123' },
				reason: 'blocked',
				projectId: 'proj1',
			};

			eventService.emit('n8n-package-import-failed', event);

			expect(telemetry.track).toHaveBeenCalledWith('User package import failed', {
				user_id: 'user123',
				reason: 'blocked',
			});
		});
	});

	describe('SCIM events', () => {
		it('should track a SCIM settings change by a user', () => {
			eventService.emit('scim-settings-updated', {
				user: { id: 'user123', email: 'user@example.com', role: { slug: GLOBAL_OWNER_ROLE.slug } },
				isActive: true,
				change: 'token_rotated',
				source: 'user',
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SCIM.USER_UPDATED_SCIM_SETTINGS,
				{
					user_id: 'user123',
					is_active: true,
					change: 'token_rotated',
				},
			);
		});

		it.each(['sso_off', 'startup'] as const)(
			'should track a SCIM turn-off by n8n without a user (%s)',
			(source) => {
				eventService.emit('scim-settings-updated', {
					user: null,
					isActive: false,
					change: 'disabled',
					source,
				});

				const [, properties] = telemetry.track.mock.calls.find(
					([event]) => (event as unknown) === TELEMETRY_EVENT.SCIM.USER_UPDATED_SCIM_SETTINGS,
				)!;
				expect(properties).toEqual({
					user_id: undefined,
					is_active: false,
					change: 'disabled',
				});
				expect(
					TELEMETRY_EVENT.SCIM.USER_UPDATED_SCIM_SETTINGS.getValidationError(properties),
				).toBeNull();
			},
		);

		it('should not track a deprovisioning policy change', () => {
			eventService.emit('scim-deprovisioning-policy-updated', {
				user: { id: 'user123', email: 'user@example.com', role: { slug: GLOBAL_OWNER_ROLE.slug } },
				isActive: true,
				before: { onDelete: 'disable', dataAction: 'transfer', transferProjectId: null },
				after: { onDelete: 'delete', dataAction: 'transfer', transferProjectId: null },
			});

			expect(telemetry.track).not.toHaveBeenCalled();
		});

		describe('rejected SCIM requests', () => {
			// Other tests add relays to the shared event service, and each relay
			// keeps its own throttle. So these tests use their own relay.
			let scimEventService: EventService;

			const rejected = (reason: 'invalid_token' | 'conflict' = 'invalid_token') =>
				scimEventService.emit('scim-request-rejected', {
					operation: 'list_users',
					status: reason === 'invalid_token' ? 401 : 409,
					reason,
				});
			const rejectionCalls = () =>
				telemetry.track.mock.calls.filter(
					([event]) => (event as unknown) === TELEMETRY_EVENT.SCIM.SCIM_REQUEST_REJECTED,
				);

			beforeEach(async () => {
				vi.useFakeTimers({ now: new Date('2026-11-16T10:00:00Z') });
				scimEventService = new EventService();
				await new TelemetryEventRelay(
					scimEventService,
					telemetry,
					license,
					licenseState,
					globalConfig,
					instanceSettings,
					binaryDataConfig,
					workflowRepository,
					nodeTypes,
					sharedWorkflowRepository,
					projectRelationRepository,
					credentialsRepository,
					dynamicCredentialsProxy,
					dbConnection,
					loadNodesAndCredentials,
					postHogClient,
					ownershipService,
					moduleRegistry,
					workflowHistoryRepository,
					userRepository,
				).init();
			});

			afterEach(() => {
				vi.useRealTimers();
			});

			it('should report the first rejection of a reason at once', () => {
				rejected();

				expect(rejectionCalls()).toHaveLength(1);
				const [, properties] = rejectionCalls()[0];
				expect(properties).toEqual({
					operation: 'list_users',
					status: 401,
					reason: 'invalid_token',
					count: 1,
				});
				expect(
					TELEMETRY_EVENT.SCIM.SCIM_REQUEST_REJECTED.getValidationError(properties),
				).toBeNull();
			});

			it('should report a reason at most once an hour, with the count since the last report', () => {
				rejected();
				rejected();
				rejected();
				expect(rejectionCalls()).toHaveLength(1);

				vi.advanceTimersByTime(60 * 60 * 1000);
				rejected();

				expect(rejectionCalls()).toHaveLength(2);
				expect(rejectionCalls()[1][1]).toMatchObject({ reason: 'invalid_token', count: 3 });
			});

			it('should report each reason on its own', () => {
				rejected('invalid_token');
				rejected('conflict');

				expect(rejectionCalls().map(([, properties]) => properties)).toEqual([
					expect.objectContaining({ reason: 'invalid_token', count: 1 }),
					expect.objectContaining({ reason: 'conflict', count: 1 }),
				]);
			});
		});
	});

	describe('user events', () => {
		describe('on `user-updated` event', () => {
			const event: RelayEventMap['user-updated'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				fieldsChanged: ['firstName', 'lastName'],
			};

			it('should track without `user_email` on a self-hosted deployment', () => {
				eventService.emit('user-updated', event);

				expect(telemetry.identify).toHaveBeenCalledWith(
					{ user_role: GLOBAL_OWNER_ROLE.slug },
					'user123',
				);
				expect(telemetry.track).toHaveBeenCalledWith('User changed personal settings', {
					user_id: 'user123',
					fields_changed: ['firstName', 'lastName'],
				});
			});

			it('should add the source of a SCIM change', () => {
				eventService.emit('user-updated', {
					...event,
					fieldsChanged: ['disabled'],
					source: 'scim',
				});

				expect(telemetry.track).toHaveBeenCalledWith('User changed personal settings', {
					user_id: 'user123',
					fields_changed: ['disabled'],
					source: 'scim',
				});
			});

			it('should track with `user_email` on a cloud deployment', () => {
				globalConfig.deployment.type = 'cloud';
				try {
					eventService.emit('user-updated', event);
				} finally {
					globalConfig.deployment.type = 'default';
				}

				expect(telemetry.identify).toHaveBeenCalledWith(
					{ user_role: GLOBAL_OWNER_ROLE.slug, user_email: 'user@example.com' },
					'user123',
				);
			});
		});

		it('should send no telemetry on `user-deleted` for a service account', () => {
			eventService.emit('user-deleted', {
				user: { id: 'user123', role: { slug: GLOBAL_OWNER_ROLE.slug } },
				publicApi: false,
				targetUserOldStatus: 'active',
				targetUserId: 'sa-1',
				targetUserKind: 'service',
			});

			expect(telemetry.track).not.toHaveBeenCalledWith('User deleted user', expect.anything());
			expect(telemetry.identify).not.toHaveBeenCalledWith(expect.anything(), 'sa-1');
		});

		it('should track on `user-deleted` event', () => {
			const event: RelayEventMap['user-deleted'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				publicApi: false,
				targetUserOldStatus: 'active',
				targetUserKind: 'person',
				migrationStrategy: 'transfer_data',
				targetUserId: 'user456',
				migrationUserId: 'user789',
			};

			eventService.emit('user-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted user', {
				user_id: 'user123',
				public_api: false,
				target_user_old_status: 'active',
				migration_strategy: 'transfer_data',
				target_user_id: 'user456',
				migration_user_id: 'user789',
			});
			expect(telemetry.identify).toHaveBeenCalledWith(
				{
					deleted: true,
				},
				'user456',
			);
		});

		it('tracks a `user-deleted` event without a user with the source', () => {
			const event: RelayEventMap['user-deleted'] = {
				user: null,
				source: 'scim',
				publicApi: false,
				targetUserOldStatus: 'active',
				targetUserKind: 'person',
				migrationStrategy: 'delete_data',
				targetUserId: 'user456',
			};

			eventService.emit('user-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('User deleted user', {
				user_id: undefined,
				source: 'scim',
				public_api: false,
				target_user_old_status: 'active',
				migration_strategy: 'delete_data',
				target_user_id: 'user456',
				migration_user_id: undefined,
			});
		});

		it('should track on `user-invited` event', () => {
			const event: RelayEventMap['user-invited'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				targetUserId: ['user456'],
				publicApi: false,
				emailSent: true,
				inviteeRole: 'global:member',
			};

			eventService.emit('user-invited', event);

			expect(telemetry.track).toHaveBeenCalledWith('User invited new user', {
				user_id: 'user123',
				target_user_id: ['user456'],
				public_api: false,
				email_sent: true,
				invitee_role: 'global:member',
			});
		});

		it('should add the source of a SCIM sign-up to the event, not to the user traits', () => {
			const event: RelayEventMap['user-signed-up'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				userType: 'saml',
				wasDisabledLdapUser: false,
				source: 'scim',
			};

			eventService.emit('user-signed-up', event);

			expect(telemetry.identify).toHaveBeenCalledWith(
				{ user_id: 'user123', user_type: 'saml', was_disabled_ldap_user: false },
				'user123',
			);
			expect(telemetry.track).toHaveBeenCalledWith('User signed up', {
				user_id: 'user123',
				user_type: 'saml',
				was_disabled_ldap_user: false,
				source: 'scim',
			});
		});

		it('should track on `user-signed-up` event', () => {
			const event: RelayEventMap['user-signed-up'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				userType: 'email',
				wasDisabledLdapUser: false,
			};

			eventService.emit('user-signed-up', event);

			expect(telemetry.identify).toHaveBeenCalledWith(
				{
					user_id: 'user123',
					user_type: 'email',
					was_disabled_ldap_user: false,
				},
				'user123',
			);
			expect(telemetry.groupIdentify).toHaveBeenCalledWith({
				userId: 'user123',
			});
			expect(telemetry.track).toHaveBeenCalledWith('User signed up', {
				user_id: 'user123',
				user_type: 'email',
				was_disabled_ldap_user: false,
			});
		});

		it('should track on `user-mfa-enabled` event', () => {
			const event: RelayEventMap['user-mfa-enabled'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
			};

			eventService.emit('user-mfa-enabled', event);

			expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.AUTH.USER_ENABLED_MFA, {
				user_id: 'user123',
			});
		});

		it.each(['mfaCode', 'recoveryCode'] as const)(
			'should track on `user-mfa-disabled` event with %s',
			(disableMethod) => {
				const event: RelayEventMap['user-mfa-disabled'] = {
					user: {
						id: 'user123',
						email: 'user@example.com',
						firstName: 'John',
						lastName: 'Doe',
						role: { slug: GLOBAL_OWNER_ROLE.slug },
					},
					disableMethod,
				};

				eventService.emit('user-mfa-disabled', event);

				expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.AUTH.USER_DISABLED_MFA, {
					user_id: 'user123',
				});
			},
		);

		it('should track on `user-logged-out` event', () => {
			const event: RelayEventMap['user-logged-out'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
			};

			eventService.emit('user-logged-out', event);

			expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.AUTH.USER_LOGGED_OUT, {
				user_id: 'user123',
			});
		});

		it('should track on `user-logged-in` event', () => {
			const event: RelayEventMap['user-logged-in'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				authenticationMethod: 'email',
				usedMfa: true,
			};

			eventService.emit('user-logged-in', event);

			expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.AUTH.USER_LOGGED_IN, {
				user_id: 'user123',
				authentication_method: 'email',
				used_mfa: true,
			});
		});

		it('should report a single sign-on as a sign-in without MFA', () => {
			eventService.emit('user-logged-in', {
				user: { id: 'user123' },
				authenticationMethod: 'saml',
			});

			expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.AUTH.USER_LOGGED_IN, {
				user_id: 'user123',
				authentication_method: 'saml',
				used_mfa: false,
			});
		});

		it('should report which settings a single sign-on read', () => {
			eventService.emit('user-logged-in', {
				user: { id: 'user123' },
				authenticationMethod: 'saml',
				ssoLoginPath: 'settings-fallback',
			});

			expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.AUTH.USER_LOGGED_IN, {
				user_id: 'user123',
				authentication_method: 'saml',
				used_mfa: false,
				sso_login_path: 'settings-fallback',
			});
		});

		it('should not report a token exchange session as a sign-in', () => {
			eventService.emit('user-logged-in', {
				user: { id: 'user123' },
				authenticationMethod: 'token-exchange',
			});
			eventService.emit('user-login-failed', {
				userEmail: 'nobody@example.com',
				authenticationMethod: 'token-exchange',
				reasonCode: 'other',
			});

			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('should track on `user-login-failed` event without the email that was tried', () => {
			eventService.emit('user-login-failed', {
				userEmail: 'nobody@example.com',
				authenticationMethod: 'ldap',
				reason: 'wrong credentials',
				reasonCode: 'wrong_credentials',
			});

			expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.AUTH.USER_LOGIN_FAILED, {
				authentication_method: 'ldap',
				reason: 'wrong_credentials',
			});
		});

		it('should track on `user-submitted-personalization-survey` event', () => {
			const event: RelayEventMap['user-submitted-personalization-survey'] = {
				userId: 'user123',
				answers: {
					version: 'v4',
					personalization_survey_n8n_version: '1.0.0',
					personalization_survey_submitted_at: '2021-10-01T00:00:00.000Z',
					companySize: '1-10',
				},
			};

			eventService.emit('user-submitted-personalization-survey', event);

			expect(telemetry.track).toHaveBeenCalledWith('User responded to personalization questions', {
				user_id: 'user123',
				version: 'v4',
				personalization_survey_n8n_version: '1.0.0',
				personalization_survey_submitted_at: '2021-10-01T00:00:00.000Z',
				company_size: '1-10',
			});
		});

		it('should track on `user-changed-role` event', () => {
			const event: RelayEventMap['user-changed-role'] = {
				userId: 'user123',
				targetUserId: 'user456',
				targetUserNewRole: 'global:member',
				publicApi: false,
			};

			eventService.emit('user-changed-role', event);

			expect(telemetry.identify).toHaveBeenCalledWith(
				{
					user_role: 'global:member',
				},
				'user456',
			);
			expect(telemetry.track).toHaveBeenCalledWith('User changed role', {
				user_id: 'user123',
				target_user_id: 'user456',
				target_user_new_role: 'global:member',
				public_api: false,
			});
		});

		it('should track on `user-retrieved-user` event', () => {
			const event: RelayEventMap['user-retrieved-user'] = {
				userId: 'user123',
				publicApi: false,
			};

			eventService.emit('user-retrieved-user', event);

			expect(telemetry.track).toHaveBeenCalledWith('User retrieved user', {
				user_id: 'user123',
				public_api: false,
			});
		});

		it('should track on `user-retrieved-all-users` event', () => {
			const event: RelayEventMap['user-retrieved-all-users'] = {
				userId: 'user123',
				publicApi: false,
			};

			eventService.emit('user-retrieved-all-users', event);

			expect(telemetry.track).toHaveBeenCalledWith('User retrieved all users', {
				user_id: 'user123',
				public_api: false,
			});
		});
	});

	describe('lifecycle events', () => {
		beforeEach(() => {
			mockInstance(WorkflowEngineDefaults, {
				getSetup: () => ({ engineV2Available: false, newWorkflowEngine: 'v1' }),
			});
			mockInstance(EngineConfig, { mode: 'in-process' });
			dbConnection.getDbVersion.mockResolvedValue(null);
			license.getPlanName.mockReturnValue('Community');
			// The runner may itself run on a platform that sets these.
			for (const name of PLATFORM_ENV_VARS) vi.stubEnv(name, '');
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		it('should report the runtime on `server-started`', async () => {
			vi.stubEnv('KUBERNETES_SERVICE_HOST', '10.0.0.1');

			eventService.emit('server-started');
			await flushPromises();

			expect(telemetry.identify).toHaveBeenCalledWith(
				expect.objectContaining({
					system_info: expect.objectContaining({
						runtime: 'kubernetes',
						kubernetes_provider: expect.any(String),
					}),
				}),
			);
		});

		it('should report the memory and CPU limits in KiB and CPUs on `server-started`', async () => {
			vi.mocked(getMemoryLimit).mockReturnValueOnce(1024 ** 3);
			vi.mocked(getCpuLimit).mockReturnValueOnce({ limit: 0.5, source: 'cgroup_v2', weight: 39 });

			eventService.emit('server-started');
			await flushPromises();

			expect(telemetry.identify).toHaveBeenCalledWith(
				expect.objectContaining({
					system_info: expect.objectContaining({
						memory_limit: 1024 ** 2,
						cpu_limit: 0.5,
						cpu_limit_source: 'cgroup_v2',
						cpu_weight: 39,
					}),
				}),
			);
		});

		it('should report the managed database and Redis vendors, never the host names', async () => {
			const original = { database: globalConfig.database, queue: globalConfig.queue };
			const originalMode = globalConfig.executions.mode;
			Object.assign(globalConfig, {
				database: {
					type: 'postgresdb',
					postgresdb: { host: 'db.abc.eu-west-1.rds.amazonaws.com' },
				},
				queue: {
					...globalConfig.queue,
					bull: { redis: { host: 'n8n.abc.cache.amazonaws.com', clusterNodes: '' } },
				},
			});
			globalConfig.executions.mode = 'queue';
			dbConnection.getManagedPostgresMarkers.mockResolvedValue({
				aurora: false,
				rds: true,
				azure: false,
				cloudSql: false,
			});
			try {
				eventService.emit('server-started');
				await flushPromises();
			} finally {
				Object.assign(globalConfig, original);
				globalConfig.executions.mode = originalMode;
			}

			expect(telemetry.identify).toHaveBeenCalledWith(
				expect.objectContaining({ db_vendor: 'rds', redis_vendor: 'elasticache' }),
			);
			expect(JSON.stringify(telemetry.identify.mock.calls)).not.toContain('amazonaws.com');
		});

		it('should report the workflow engine, Code tasks backend and worker pools on `server-started`', async () => {
			mockInstance(WorkflowEngineDefaults, {
				getSetup: () => ({ engineV2Available: true, newWorkflowEngine: 'v2' }),
			});
			mockInstance(EngineConfig, { mode: 'remote' });
			licenseState.isWorkerPoolsLicensed.mockReturnValue(true);
			globalConfig.codeExecution.backend = 'sandbox';
			globalConfig.queue.workerPool.enabled = true;
			try {
				eventService.emit('server-started');
				await flushPromises();
			} finally {
				globalConfig.codeExecution.backend = 'task-runners';
				globalConfig.queue.workerPool.enabled = false;
				licenseState.isWorkerPoolsLicensed.mockReset();
			}

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
				expect.objectContaining({
					workflow_engine: {
						engine_v2_enabled: true,
						new_workflow_engine: 'v2',
						engine_v2_mode: 'remote',
					},
					code_tasks_backend: 'sandbox',
					worker_pools_enabled: true,
				}),
			);
			expect(telemetry.groupIdentify).toHaveBeenCalledWith(
				expect.objectContaining({
					traits: expect.objectContaining({
						code_tasks_backend: 'sandbox',
						license: expect.objectContaining({
							features: expect.objectContaining({ workerPools: true }),
						}),
					}),
				}),
			);
		});

		it('should leave out the engine v2 mode when the engine-v2 module is off', async () => {
			eventService.emit('server-started');
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
				expect.objectContaining({
					workflow_engine: {
						engine_v2_enabled: false,
						new_workflow_engine: 'v1',
						engine_v2_mode: undefined,
					},
					code_tasks_backend: 'task-runners',
					worker_pools_enabled: false,
				}),
			);
		});

		it('should leave out both vendors on SQLite without queue mode', async () => {
			eventService.emit('server-started');
			await flushPromises();

			const [info] = telemetry.identify.mock.calls[0];
			expect(info?.db_vendor).toBeUndefined();
			expect(info?.redis_vendor).toBeUndefined();
		});

		it('should leave out the Kubernetes kind outside Kubernetes', async () => {
			vi.stubEnv('ECS_CONTAINER_METADATA_URI_V4', 'http://169.254.170.2/v4/abc');

			eventService.emit('server-started');
			await flushPromises();

			expect(telemetry.identify).toHaveBeenCalledWith(
				expect.objectContaining({
					system_info: expect.objectContaining({ runtime: 'ecs', kubernetes_provider: undefined }),
				}),
			);
		});

		it('should track on `server-started` event', async () => {
			const firstWorkflow = mock<WorkflowEntity>({ createdAt: new Date() });
			workflowRepository.findOne.mockResolvedValue(firstWorkflow);
			Object.assign(globalConfig.instanceSettingsLoader, {
				ownerManagedByEnv: true,
				ssoManagedByEnv: true,
				securityPolicyManagedByEnv: true,
				logStreamingManagedByEnv: true,
				mcpManagedByEnv: true,
				communityPackagesManagedByEnv: true,
			});

			eventService.emit('server-started');

			await flushPromises();

			const instanceGroupFacts = expect.objectContaining({
				n8n_host: expect.any(String),
				version_cli: N8N_VERSION,
				n8n_deployment_type: 'default',
				n8n_deployment_artifact: 'helm-chart/1.14.0',
			});
			expect(telemetry.groupIdentify).toHaveBeenCalledWith({
				traits: instanceGroupFacts,
				postHog: { userId: 'owner123', traits: instanceGroupFacts },
			});
			expect(telemetry.identify).toHaveBeenCalledWith(
				expect.objectContaining({
					version_cli: N8N_VERSION,
					metrics: {
						metrics_category_cache: false,
						metrics_category_default: true,
						metrics_category_logs: false,
						metrics_category_queue: false,
						metrics_category_routes: false,
						metrics_category_execution_data: false,
						metrics_category_webhooks: false,
						metrics_category_forms: false,
						metrics_category_workflow_info: false,
						metrics_enabled: true,
					},
					n8n_binary_data_mode: 'filesystem',
					n8n_deployment_type: 'default',
					n8n_deployment_artifact: 'helm-chart/1.14.0',
					public_api_disabled: false,
					public_api_swagger_ui_disabled: true,
					saml_enabled: false,
					smtp_set_up: true,
					system_info: {
						is_docker: false,
						runtime: 'other',
						memory_limit: null,
						cpu_limit: null,
						cpu_limit_source: 'cgroup_v2',
						cpu_weight: null,
						cpus: expect.objectContaining({
							count: expect.any(Number),
							model: expect.any(String),
							speed: expect.any(Number),
						}),
						memory: expect.any(Number),
						os: expect.objectContaining({
							type: expect.any(String),
							version: expect.any(String),
						}),
					},
				}),
			);
			expect(telemetry.identify).toHaveBeenCalledWith(
				expect.not.objectContaining({
					otel: expect.anything(),
				}),
			);
			expect(telemetry.identify).toHaveBeenCalledWith(
				expect.not.objectContaining({
					settings_managed_by_env_vars: expect.anything(),
				}),
			);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
				expect.objectContaining({
					earliest_workflow_created: firstWorkflow.createdAt,
					settings_managed_by_env_vars: {
						owner_managed_by_env: true,
						sso_managed_by_env: true,
						security_policy_managed_by_env: true,
						log_streaming_managed_by_env: true,
						mcp_managed_by_env: true,
						community_packages_managed_by_env: true,
					},
					metrics: {
						metrics_enabled: true,
						metrics_category_webhooks: false,
						metrics_category_forms: false,
						metrics_category_workflow_info: false,
						metrics_category_default: true,
						metrics_category_routes: false,
						metrics_category_cache: false,
						metrics_category_logs: false,
						metrics_category_queue: false,
						metrics_category_execution_data: false,
					},
					otel: {
						enabled: false,
						include_node_spans: true,
					},
				}),
			);
		});

		it('should leave out the deployment artifact on `server-started` when it is unset', async () => {
			globalConfig.deployment.artifact = '';
			try {
				eventService.emit('server-started');
				await flushPromises();
			} finally {
				globalConfig.deployment.artifact = 'helm-chart/1.14.0';
			}

			const [{ traits }] = telemetry.groupIdentify.mock.calls[0];
			const [info] = telemetry.identify.mock.calls[0];
			expect(traits?.n8n_deployment_artifact).toBeUndefined();
			expect(info?.n8n_deployment_artifact).toBeUndefined();
		});

		it('should send the license consumer ID on `server-started` when the instance has a license', async () => {
			license.isEphemeral.mockReturnValueOnce(false);
			license.getConsumerId.mockReturnValueOnce('test-consumer-id');

			eventService.emit('server-started');
			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
				expect.objectContaining({ license_consumer_id: 'test-consumer-id' }),
			);
		});

		it.each([
			{ name: 'no license', isEphemeral: false, consumerId: 'unknown' },
			{ name: 'an ephemeral license', isEphemeral: true, consumerId: 'shared-placeholder-id' },
		])(
			'should leave out the license consumer ID on `server-started` with $name',
			async ({ isEphemeral, consumerId }) => {
				license.isEphemeral.mockReturnValueOnce(isEphemeral);
				license.getConsumerId.mockReturnValue(consumerId);

				eventService.emit('server-started');
				await flushPromises();

				const startupEvent = telemetry.track.mock.calls.find(
					([event]) => (event as unknown) === TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
				);
				expect(startupEvent?.[1]).toHaveProperty('license_consumer_id', undefined);
				license.getConsumerId.mockReset();
			},
		);

		it('should skip the PostHog group update on `server-started` before owner setup', async () => {
			workflowRepository.findOne.mockResolvedValue(null);
			ownershipService.hasInstanceOwner.mockResolvedValue(false);

			eventService.emit('server-started');

			await flushPromises();

			expect(ownershipService.getInstanceOwner).not.toHaveBeenCalled();
			expect(telemetry.groupIdentify).toHaveBeenCalledWith({
				traits: expect.objectContaining({ version_cli: N8N_VERSION }),
				postHog: {
					userId: undefined,
					traits: expect.objectContaining({ version_cli: N8N_VERSION }),
				},
			});
		});

		it('should report the database version on `server-started` event', async () => {
			workflowRepository.findOne.mockResolvedValue(null);
			dbConnection.getDbVersion.mockResolvedValue('16.11');

			eventService.emit('server-started');

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
				expect.objectContaining({ db_type: 'sqlite', db_version: '16.11' }),
			);
			expect(telemetry.identify).toHaveBeenCalledWith(
				expect.objectContaining({ db_type: 'sqlite', db_version: '16.11' }),
			);
			expect(telemetry.groupIdentify).toHaveBeenCalledWith(
				expect.objectContaining({
					traits: expect.objectContaining({ db_type: 'sqlite', db_version: '16.11' }),
				}),
			);
		});

		it('should emit a payload that satisfies the registry schema', async () => {
			workflowRepository.findOne.mockResolvedValue(mock<WorkflowEntity>({ createdAt: new Date() }));
			dbConnection.getDbVersion.mockResolvedValue('17.6');

			eventService.emit('server-started');

			await flushPromises();

			const startupEvent = telemetry.track.mock.calls.find(
				([event]) => (event as unknown) === TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
			);
			expect(
				TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED.getValidationError(startupEvent?.[1]),
			).toBeNull();
		});

		it('should report a `null` database version when it cannot be determined', async () => {
			workflowRepository.findOne.mockResolvedValue(null);
			dbConnection.getDbVersion.mockResolvedValue(null);

			eventService.emit('server-started');

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
				expect.objectContaining({ db_type: 'sqlite', db_version: null }),
			);
		});

		it('should track instance settings env management on `server-started` event', async () => {
			workflowRepository.findOne.mockResolvedValue(null);
			Object.assign(globalConfig.instanceSettingsLoader, {
				ownerManagedByEnv: true,
				ssoManagedByEnv: true,
				securityPolicyManagedByEnv: true,
				logStreamingManagedByEnv: true,
				mcpManagedByEnv: true,
				communityPackagesManagedByEnv: true,
			});

			eventService.emit('server-started');

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
				expect.objectContaining({
					settings_managed_by_env_vars: {
						owner_managed_by_env: true,
						sso_managed_by_env: true,
						security_policy_managed_by_env: true,
						log_streaming_managed_by_env: true,
						mcp_managed_by_env: true,
						community_packages_managed_by_env: true,
					},
				}),
			);
			expect(telemetry.identify).toHaveBeenCalledWith(
				expect.not.objectContaining({
					settings_managed_by_env_vars: expect.anything(),
				}),
			);
			expect(telemetry.groupIdentify).toHaveBeenCalledWith(
				expect.objectContaining({
					traits: expect.not.objectContaining({
						settings_managed_by_env_vars: expect.anything(),
					}),
				}),
			);
		});

		it('should not include sensitive instance settings loader values in startup telemetry', async () => {
			workflowRepository.findOne.mockResolvedValue(null);
			Object.assign(globalConfig.instanceSettingsLoader, {
				ownerManagedByEnv: true,
				ownerEmail: 'owner@example.com',
				ownerPasswordHash: '$2b$12$012345678901234567890u012345678901234567890123456789012',
				ssoManagedByEnv: true,
				oidcClientId: 'oidc-client-id',
				oidcClientSecret: 'oidc-client-secret',
				oidcDiscoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
				samlMetadata: '<EntityDescriptor entityID="sensitive-idp" />',
				samlMetadataUrl: 'https://idp.example.com/metadata',
				logStreamingManagedByEnv: true,
				logStreamingDestinations: '[{"type":"webhook","url":"https://hooks.example.com/audit"}]',
				mcpManagedByEnv: true,
				mcpAccessEnabled: true,
				communityPackagesManagedByEnv: true,
				communityPackages: '[{"name":"n8n-nodes-sensitive","version":"1.2.3"}]',
			});

			eventService.emit('server-started');

			await flushPromises();

			const startupEvent = telemetry.track.mock.calls.find(
				([event]) => (event as unknown) === TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
			);
			expect(startupEvent).toBeDefined();
			if (!startupEvent) throw new Error('Expected Instance started telemetry event');

			const telemetryPayload = JSON.stringify(startupEvent[1]);

			expect(telemetryPayload).not.toContain('owner@example.com');
			expect(telemetryPayload).not.toContain('$2b$12$012345678901234567890u');
			expect(telemetryPayload).not.toContain('oidc-client-id');
			expect(telemetryPayload).not.toContain('oidc-client-secret');
			expect(telemetryPayload).not.toContain('idp.example.com');
			expect(telemetryPayload).not.toContain('sensitive-idp');
			expect(telemetryPayload).not.toContain('hooks.example.com');
			expect(telemetryPayload).not.toContain('n8n-nodes-sensitive');
		});

		it('should track OTEL startup configuration on `server-started` event', async () => {
			const otelConfig = Container.get(OtelConfig);
			otelConfig.enabled = true;
			otelConfig.includeNodeSpans = false;
			workflowRepository.findOne.mockResolvedValue(null);

			eventService.emit('server-started');

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
				expect.objectContaining({
					otel: {
						enabled: true,
						include_node_spans: false,
					},
				}),
			);
			expect(telemetry.groupIdentify).toHaveBeenCalledWith(
				expect.objectContaining({
					traits: expect.not.objectContaining({
						otel: expect.anything(),
					}),
				}),
			);
		});

		it('should track instance AI sandbox and search configuration on `server-started` event', async () => {
			workflowRepository.findOne.mockResolvedValue(null);
			Object.assign(globalConfig.instanceAi, {
				sandboxEnabled: true,
				sandboxProvider: 'daytona',
				braveSearchApiKey: 'some-api-key',
				searxngUrl: '',
			});

			eventService.emit('server-started');

			await flushPromises();

			const startupEvent = telemetry.track.mock.calls.find(
				([event]) => (event as unknown) === TELEMETRY_EVENT.INSTANCE.INSTANCE_STARTED,
			);
			expect(startupEvent).toBeDefined();
			expect(startupEvent?.[1]).toEqual(
				expect.objectContaining({
					instance_ai: {
						sandbox_enabled: true,
						sandbox_provider: 'daytona',
						search_brave_set: true,
						search_searxng_set: false,
						model_env_set: false,
						model_id: 'anthropic/claude-sonnet-4',
					},
				}),
			);
			// Key values must never leave the instance — only set/unset booleans
			expect(JSON.stringify(startupEvent?.[1])).not.toContain('some-api-key');

			Object.assign(globalConfig.instanceAi, {
				sandboxEnabled: false,
				sandboxProvider: 'n8n-sandbox',
				braveSearchApiKey: '',
				searxngUrl: '',
			});
		});

		it('should track on `session-started` event', () => {
			const event: RelayEventMap['session-started'] = {
				pushRef: 'ref123',
			};

			eventService.emit('session-started', event);

			expect(telemetry.track).toHaveBeenCalledWith('Session started', {
				session_id: 'ref123',
			});
		});

		it('should track on `instance-stopped` event', () => {
			eventService.emit('instance-stopped', {});

			expect(telemetry.track).toHaveBeenCalledWith('User instance stopped');
		});

		it('should track on `instance-owner-setup` event', async () => {
			const event: RelayEventMap['instance-owner-setup'] = {
				userId: 'user123',
			};

			eventService.emit('instance-owner-setup', event);

			await flushPromises();

			expect(telemetry.groupIdentify).toHaveBeenCalledWith({
				userId: 'user123',
				postHog: {
					userId: 'user123',
					traits: expect.objectContaining({
						version_cli: N8N_VERSION,
						n8n_deployment_type: 'default',
					}),
				},
			});
			expect(telemetry.track).toHaveBeenCalledWith('Owner finished instance setup', {
				user_id: 'user123',
			});
		});
	});

	describe('workflow execution events', () => {
		it('should track on `first-production-workflow-succeeded` event for personal project', () => {
			const event: RelayEventMap['first-production-workflow-succeeded'] = {
				projectId: 'project123',
				workflowId: 'workflow123',
				userId: 'user123',
			};

			eventService.emit('first-production-workflow-succeeded', event);

			expect(telemetry.track).toHaveBeenCalledWith('Workflow first prod success', {
				project_id: 'project123',
				workflow_id: 'workflow123',
				user_id: 'user123',
			});
		});

		it('should track on `first-production-workflow-succeeded` event for team project with null userId', () => {
			const event: RelayEventMap['first-production-workflow-succeeded'] = {
				projectId: 'project123',
				workflowId: 'workflow123',
				userId: null,
			};

			eventService.emit('first-production-workflow-succeeded', event);

			expect(telemetry.track).toHaveBeenCalledWith('Workflow first prod success', {
				project_id: 'project123',
				workflow_id: 'workflow123',
				user_id: undefined,
			});
		});

		it('should track on `first-workflow-data-loaded` event', () => {
			const event: RelayEventMap['first-workflow-data-loaded'] = {
				userId: 'user123',
				workflowId: 'workflow123',
				nodeType: 'http',
				nodeId: 'node123',
				credentialType: 'oAuth2',
				credentialId: 'cred123',
			};

			eventService.emit('first-workflow-data-loaded', event);

			expect(telemetry.track).toHaveBeenCalledWith('Workflow first data fetched', {
				user_id: 'user123',
				workflow_id: 'workflow123',
				node_type: 'http',
				node_id: 'node123',
				credential_type: 'oAuth2',
				credential_id: 'cred123',
			});
		});
	});

	describe('engine v2 events', () => {
		it('should count a v2 run on `engine-v2-execution-finished` event, apart from v1 counts', async () => {
			const event: RelayEventMap['engine-v2-execution-finished'] = {
				workflowId: 'workflow123',
				mode: 'production',
				status: 'failed',
			};

			eventService.emit('engine-v2-execution-finished', event);
			await flushPromises();

			expect(telemetry.trackEngineV2Execution).toHaveBeenCalledExactlyOnceWith(event);
			expect(telemetry.trackWorkflowExecution).not.toHaveBeenCalled();
		});
	});

	describe('email events', () => {
		it('should track on `email-failed` event', () => {
			const event: RelayEventMap['email-failed'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				messageType: 'New user invite',
				publicApi: false,
			};

			eventService.emit('email-failed', event);

			expect(telemetry.track).toHaveBeenCalledWith(
				'Instance failed to send transactional email to user',
				{
					user_id: 'user123',
					message_type: 'New user invite',
					public_api: false,
				},
			);
		});
	});

	describe('Community+ registered', () => {
		it('should track `license-community-plus-registered` event', () => {
			const event: RelayEventMap['license-community-plus-registered'] = {
				userId: 'user123',
				email: 'user@example.com',
				licenseKey: 'license123',
			};

			eventService.emit('license-community-plus-registered', event);

			expect(telemetry.track).toHaveBeenCalledWith('User registered for license community plus', {
				user_id: 'user123',
				email: 'user@example.com',
				licenseKey: 'license123',
			});
		});
	});

	describe('workflow post execute events', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		const mockWorkflowBase = mock<IWorkflowBase>({
			id: 'workflow123',
			name: 'Test Workflow',
			active: true,
			activeVersionId: 'some-version-id',
			nodes: [
				{
					id: 'node1',
					name: 'Start',
					type: 'n8n-nodes-base.manualTrigger',
					parameters: {},
					typeVersion: 1,
					position: [100, 200],
				},
			],
			connections: {},
			createdAt: new Date(),
			updatedAt: new Date(),
			staticData: {},
			settings: {},
		});

		it('should not track when workflow has no id', async () => {
			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: { ...mockWorkflowBase, id: '' },
				executionId: 'execution123',
				userId: 'user123',
			};

			eventService.emit('workflow-post-execute', event);

			expect(telemetry.trackWorkflowExecution).not.toHaveBeenCalled();
		});

		it('should track successful workflow execution', async () => {
			const runData = {
				finished: true,
				status: 'success',
				mode: 'manual',
				data: { resultData: { runData: {} } },
			} as unknown as IRun;

			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mockWorkflowBase,
				executionId: 'execution123',
				userId: 'user123',
				runData,
			};

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow_id: 'workflow123',
					user_id: 'user123',
					success: true,
					is_manual: true,
					execution_mode: 'manual',
				}),
			);
		});

		it('should add Instance AI execution metadata to workflow execution telemetry', async () => {
			const runData = {
				finished: true,
				status: 'success',
				mode: 'manual',
				data: { resultData: { runData: {} } },
			} as unknown as IRun;

			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mockWorkflowBase,
				executionId: 'execution123',
				userId: 'user123',
				runData,
				source: 'instance_ai',
				telemetryMetadata: {
					mockDataSources: ['trigger_input', 'verification_pin_data'],
				},
			};

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			const expectedProperties = expect.objectContaining({
				execution_source: 'instance_ai',
				mock_data_sources: 'trigger_input,verification_pin_data',
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				'Manual workflow exec finished',
				expectedProperties,
			);
			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith(expectedProperties);
		});

		it('should add the personal credentials count to workflow execution telemetry', async () => {
			const runData = {
				finished: true,
				status: 'success',
				mode: 'trigger',
				data: { resultData: { runData: {} } },
			} as unknown as IRun;

			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mockWorkflowBase,
				executionId: 'execution123',
				userId: 'user123',
				runData,
				telemetryMetadata: { personalCredentialsCount: 2 },
			};

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith(
				expect.objectContaining({ execution_source: 'user', personal_credentials_count: 2 }),
			);
		});

		describe('trigger node and caller', () => {
			const createRunData = (
				triggerNodeType?: string | null,
				extraData: Parameters<typeof createRunExecutionData>[0] = {},
			) =>
				mock<IRun>({
					finished: true,
					status: 'success',
					mode: 'webhook',
					data: createRunExecutionData({ startData: { triggerNodeType }, ...extraData }),
				});

			const getTrackedProperties = () =>
				vi.mocked(telemetry.trackWorkflowExecution).mock.calls[0][0];

			it('reads the recorded trigger without node results', async () => {
				eventService.emit('workflow-post-execute', {
					workflow: mockWorkflowBase,
					executionId: 'execution123',
					runData: createRunData('n8n-nodes-base.webhook'),
				});

				await flushPromises();

				expect(getTrackedProperties()).toMatchObject({
					execution_mode: 'webhook',
					trigger_node_type: 'n8n-nodes-base.webhook',
				});
			});

			it.each([null, undefined])(
				'does not infer a trigger from previous node results when the recorded trigger is %s',
				async (triggerNodeType) => {
					const webhook = mock<INode>({ name: 'Webhook', type: 'n8n-nodes-base.webhook' });
					eventService.emit('workflow-post-execute', {
						workflow: { ...mockWorkflowBase, nodes: [webhook] },
						executionId: 'execution123',
						runData: createRunData(triggerNodeType, {
							resultData: { runData: { Webhook: [mock<ITaskData>({ startTime: 1000 })] } },
						}),
					});

					await flushPromises();

					expect(getTrackedProperties()).not.toHaveProperty('trigger_node_type');
				},
			);

			it('should add the caller recorded when the execution was created', async () => {
				eventService.emit('workflow-post-execute', {
					workflow: mockWorkflowBase,
					executionId: 'execution123',
					runData: createRunData('n8n-nodes-base.webhook'),
					telemetryMetadata: { origin: { caller: 'public_api' } },
				});

				await flushPromises();

				expect(getTrackedProperties().execution_caller).toBe('public_api');
			});

			it('should not set a caller when no origin was recorded', async () => {
				eventService.emit('workflow-post-execute', {
					workflow: mockWorkflowBase,
					executionId: 'execution123',
					runData: createRunData('n8n-nodes-base.webhook'),
				});

				await flushPromises();
				expect(getTrackedProperties()).not.toHaveProperty('execution_caller');
			});
		});

		it('should call telemetry.track when manual node execution finished', async () => {
			sharedWorkflowRepository.findSharingRole.mockResolvedValue('workflow:editor');
			credentialsRepository.findOneBy.mockResolvedValue(
				mock<CredentialsEntity>({ type: 'openAiApi', isManaged: false }),
			);

			const errorNode: INode = {
				id: '1',
				typeVersion: 1,
				name: 'Jira',
				type: 'n8n-nodes-base.jira',
				parameters: {},
				position: [100, 200],
			};

			const error = new NodeApiError(
				errorNode,
				{
					message: 'Error message',
					description: 'Incorrect API key provided',
					httpCode: '401',
					stack: '',
				},
				{
					message: 'Error message',
					description: 'Error description',
					level: 'warning',
					functionality: 'regular',
				},
			);

			const runData = {
				status: 'error',
				mode: 'manual',
				data: createErrorExecutionData(errorNode, error),
			} as IRun;

			const nodeGraph: INodesGraphResult = {
				nodeGraph: { node_types: [], node_connections: [], webhookNodeNames: [] },
				nameIndices: {
					Jira: '1',
					OpenAI: '1',
				},
			} as unknown as INodesGraphResult;

			vi.spyOn(TelemetryHelpers, 'generateNodesGraph').mockImplementation(() => nodeGraph);

			vi.spyOn(TelemetryHelpers, 'getNodeTypeForName').mockImplementation(
				() => ({ type: 'n8n-nodes-base.jira', version: 1, name: 'Jira' }) as unknown as INode,
			);

			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mockWorkflowBase,
				executionId: 'execution123',
				userId: 'user123',
				runData,
			};

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'Manual node exec finished',
				expect.objectContaining({
					webhook_domain: null,
					user_id: 'user123',
					workflow_id: 'workflow123',
					status: 'error',
					executionStatus: 'error',
					sharing_role: 'sharee',
					error_message: 'Error message',
					error_node_type: 'n8n-nodes-base.jira',
					error_node_id: '1',
					node_id: '1',
					node_type: 'n8n-nodes-base.jira',
					is_managed: false,
					credential_type: null,
					node_graph_string: JSON.stringify(nodeGraph.nodeGraph),
				}),
			);

			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow_id: 'workflow123',
					success: false,
					is_manual: true,
					execution_mode: 'manual',
					version_cli: N8N_VERSION,
					error_message: 'Error message',
					error_node_type: 'n8n-nodes-base.jira',
					node_graph_string: JSON.stringify(nodeGraph.nodeGraph),
					error_node_id: '1',
				}),
			);
		});

		it('should redact the error message when the workflow policy covers the run', async () => {
			sharedWorkflowRepository.findSharingRole.mockResolvedValue('workflow:editor');
			credentialsRepository.findOneBy.mockResolvedValue(
				mock<CredentialsEntity>({ type: 'openAiApi', isManaged: false }),
			);

			const errorNode: INode = {
				id: '1',
				typeVersion: 1,
				name: 'Jira',
				type: 'n8n-nodes-base.jira',
				parameters: {},
				position: [100, 200],
			};
			const error = new NodeApiError(
				errorNode,
				{ message: 'secret value', httpCode: '401', stack: '' },
				{ message: 'secret value', level: 'warning', functionality: 'regular' },
			);
			const runData = {
				status: 'error',
				mode: 'manual',
				data: createErrorExecutionData(errorNode, error),
			} as IRun;

			vi.spyOn(TelemetryHelpers, 'generateNodesGraph').mockImplementation(
				() =>
					({
						nodeGraph: { node_types: [], node_connections: [], webhookNodeNames: [] },
						nameIndices: { Jira: '1' },
					}) as unknown as INodesGraphResult,
			);
			vi.spyOn(TelemetryHelpers, 'getNodeTypeForName').mockImplementation(
				() => ({ type: 'n8n-nodes-base.jira', version: 1, name: 'Jira' }) as unknown as INode,
			);

			eventService.emit('workflow-post-execute', {
				workflow: { ...mockWorkflowBase, settings: { redactionPolicy: 'all' } },
				executionId: 'execution123',
				userId: 'user123',
				runData,
			});

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'Manual node exec finished',
				expect.objectContaining({ error_message: ERROR_MESSAGE_REDACTED_MESSAGE }),
			);
			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith(
				expect.objectContaining({
					error_message: ERROR_MESSAGE_REDACTED_MESSAGE,
					error_node_type: 'n8n-nodes-base.jira',
				}),
			);
			expect(JSON.stringify(vi.mocked(telemetry.track).mock.calls)).not.toContain('secret value');
			expect(JSON.stringify(vi.mocked(telemetry.trackWorkflowExecution).mock.calls)).not.toContain(
				'secret value',
			);
		});

		it('should call telemetry.track when manual node execution finished with canceled error message', async () => {
			sharedWorkflowRepository.findSharingRole.mockResolvedValue('workflow:owner');

			const errorNode: INode = {
				id: '1',
				typeVersion: 1,
				name: 'Jira',
				type: 'n8n-nodes-base.jira',
				parameters: {},
				position: [100, 200],
			};

			const error = new NodeApiError(
				errorNode,
				{
					message: 'Error message',
					description: 'Incorrect API key provided',
					httpCode: '401',
					stack: '',
				},
				{
					message: 'Error message canceled',
					description: 'Error description',
					level: 'warning',
					functionality: 'regular',
				},
			);

			const runData = {
				status: 'error',
				mode: 'manual',
				data: createErrorExecutionData(errorNode, error),
			} as IRun;

			const nodeGraph: INodesGraphResult = {
				nodeGraph: { node_types: [], node_connections: [] },
				nameIndices: {
					Jira: '1',
					OpenAI: '1',
				},
			} as unknown as INodesGraphResult;

			vi.spyOn(TelemetryHelpers, 'generateNodesGraph').mockImplementation(() => nodeGraph);

			vi.spyOn(TelemetryHelpers, 'getNodeTypeForName').mockImplementation(
				() => ({ type: 'n8n-nodes-base.jira', version: 1, name: 'Jira' }) as unknown as INode,
			);

			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mockWorkflowBase,
				executionId: 'execution123',
				userId: 'user123',
				runData,
			};

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'Manual node exec finished',
				expect.objectContaining({
					webhook_domain: null,
					user_id: 'user123',
					workflow_id: 'workflow123',
					status: 'canceled',
					executionStatus: 'canceled',
					sharing_role: 'owner',
					error_message: 'Error message canceled',
					error_node_type: 'n8n-nodes-base.jira',
					error_node_id: '1',
					node_id: '1',
					node_type: 'n8n-nodes-base.jira',
					node_graph_string: JSON.stringify(nodeGraph.nodeGraph),
				}),
			);

			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow_id: 'workflow123',
					success: false,
					is_manual: true,
					execution_mode: 'manual',
					version_cli: N8N_VERSION,
					error_message: 'Error message canceled',
					error_node_type: 'n8n-nodes-base.jira',
					node_graph_string: JSON.stringify(nodeGraph.nodeGraph),
					error_node_id: '1',
				}),
			);
		});

		it('should call telemetry.track when manual workflow execution finished', async () => {
			sharedWorkflowRepository.findSharingRole.mockResolvedValue('workflow:owner');

			const runData = {
				status: 'error',
				mode: 'manual',
				data: {
					startData: {
						runNodeFilter: ['OpenAI'],
					},
					resultData: {
						runData: {
							Jira: [
								{
									data: { main: [[{ json: { headers: { origin: 'https://www.test.com' } } }]] },
								},
							],
						},
						lastNodeExecuted: 'OpenAI',
						error: new NodeApiError(
							{
								id: '1',
								typeVersion: 1,
								name: 'Jira',
								type: 'n8n-nodes-base.jira',
								parameters: {},
								position: [100, 200],
							},
							{
								message: 'Error message',
								description: 'Incorrect API key provided',
								httpCode: '401',
								stack: '',
							},
							{
								message: 'Error message',
								description: 'Error description',
								level: 'warning',
								functionality: 'regular',
							},
						),
					},
				},
			} as unknown as IRun;

			const nodeGraph: INodesGraphResult = {
				webhookNodeNames: ['Jira'],
				nodeGraph: { node_types: [], node_connections: [] },
				nameIndices: {
					Jira: '1',
					OpenAI: '1',
				},
			} as unknown as INodesGraphResult;

			vi.spyOn(TelemetryHelpers, 'generateNodesGraph').mockImplementation(() => nodeGraph);

			vi.spyOn(TelemetryHelpers, 'getNodeTypeForName').mockImplementation(
				() => ({ type: 'n8n-nodes-base.jira', version: 1, name: 'Jira' }) as unknown as INode,
			);

			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mockWorkflowBase,
				executionId: 'execution123',
				userId: 'user123',
				runData,
			};

			// The handler `await import('psl')`s before tracking. Pre-warm the
			// module cache so that import resolves on a microtask and the single
			// `flushPromises()` below is enough to observe the tracked event.
			await import('psl');

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith(
				'Manual workflow exec finished',
				expect.objectContaining({
					webhook_domain: 'test.com',
					user_id: 'user123',
					workflow_id: 'workflow123',
					status: 'error',
					executionStatus: 'error',
					sharing_role: 'owner',
					error_message: 'Error message',
					error_node_type: 'n8n-nodes-base.jira',
					error_node_id: '1',
					node_graph_string: JSON.stringify(nodeGraph.nodeGraph),
				}),
			);

			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow_id: 'workflow123',
					success: false,
					is_manual: true,
					execution_mode: 'manual',
					version_cli: N8N_VERSION,
					error_message: 'Error message',
					error_node_type: 'n8n-nodes-base.jira',
					node_graph_string: JSON.stringify(nodeGraph.nodeGraph),
					error_node_id: '1',
				}),
			);
		});

		it('should call telemetry.track when manual node execution finished with is_managed and credential_type properties', async () => {
			sharedWorkflowRepository.findSharingRole.mockResolvedValue('workflow:editor');
			credentialsRepository.findOneBy.mockResolvedValue(
				mock<CredentialsEntity>({ type: 'openAiApi', isManaged: true }),
			);

			const errorNode: INode = {
				id: '1',
				typeVersion: 1,
				name: 'Jira',
				type: 'n8n-nodes-base.jira',
				parameters: {},
				position: [100, 200],
			};

			const error = new NodeApiError(
				errorNode,
				{
					message: 'Error message',
					description: 'Incorrect API key provided',
					httpCode: '401',
					stack: '',
				},
				{
					message: 'Error message',
					description: 'Error description',
					level: 'warning',
					functionality: 'regular',
				},
			);

			const data = createErrorExecutionData(errorNode, error);
			// Override executionData to include credentials for this test
			data.executionData!.nodeExecutionStack = [
				{ node: { credentials: { openAiApi: { id: 'nhu-l8E4hX' } } } } as any,
			];

			const runData = {
				status: 'error',
				mode: 'manual',
				data,
			} as unknown as IRun;

			const nodeGraph: INodesGraphResult = {
				nodeGraph: { node_types: [], node_connections: [], webhookNodeNames: [] },
				nameIndices: {
					Jira: '1',
					OpenAI: '1',
				},
			} as unknown as INodesGraphResult;

			vi.spyOn(TelemetryHelpers, 'generateNodesGraph').mockImplementation(() => nodeGraph);

			vi.spyOn(TelemetryHelpers, 'getNodeTypeForName').mockImplementation(
				() => ({ type: 'n8n-nodes-base.jira', version: 1, name: 'Jira' }) as unknown as INode,
			);

			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mockWorkflowBase,
				executionId: 'execution123',
				userId: 'user123',
				runData,
			};

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			expect(credentialsRepository.findOneBy).toHaveBeenCalledWith({
				id: 'nhu-l8E4hX',
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				'Manual node exec finished',
				expect.objectContaining({
					webhook_domain: null,
					user_id: 'user123',
					workflow_id: 'workflow123',
					status: 'error',
					executionStatus: 'error',
					sharing_role: 'sharee',
					error_message: 'Error message',
					error_node_type: 'n8n-nodes-base.jira',
					error_node_id: '1',
					node_id: '1',
					node_type: 'n8n-nodes-base.jira',

					is_managed: true,
					credential_type: 'openAiApi',
					node_graph_string: JSON.stringify(nodeGraph.nodeGraph),
				}),
			);

			expect(telemetry.trackWorkflowExecution).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow_id: 'workflow123',
					success: false,
					is_manual: true,
					execution_mode: 'manual',
					version_cli: N8N_VERSION,
					error_message: 'Error message',
					error_node_type: 'n8n-nodes-base.jira',
					node_graph_string: JSON.stringify(nodeGraph.nodeGraph),
					error_node_id: '1',
				}),
			);
		});

		it('should call telemetry.track when user ran out of free AI credits', async () => {
			sharedWorkflowRepository.findSharingRole.mockResolvedValue('workflow:editor');
			credentialsRepository.findOneBy.mockResolvedValue(
				mock<CredentialsEntity>({ type: 'openAiApi', isManaged: true }),
			);

			const runData = {
				status: 'error',
				mode: 'trigger',
				data: {
					startData: {
						destinationNode: 'OpenAI',
						runNodeFilter: ['OpenAI'],
					},
					executionData: {
						nodeExecutionStack: [{ node: { credentials: { openAiApi: { id: 'nhu-l8E4hX' } } } }],
					},
					resultData: {
						runData: {},
						lastNodeExecuted: 'OpenAI',
						error: new NodeApiError(
							{
								id: '1',
								typeVersion: 1,
								name: 'OpenAI',
								type: '@n8n/n8n-nodes-langchain.openAi',
								parameters: {},
								position: [100, 200],
							},
							{
								message: `400 - ${JSON.stringify({
									error: {
										message: 'error message',
										type: 'error_type',
										code: 200,
									},
								})}`,
								error: {
									message: 'error message',
									type: 'error_type',
									code: 200,
								},
							},
							{
								httpCode: '400',
							},
						),
					},
				},
			} as unknown as IRun;

			vi.spyOn(TelemetryHelpers, 'userInInstanceRanOutOfFreeAiCredits').mockImplementation(
				() => true,
			);

			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mockWorkflowBase,
				executionId: 'execution123',
				userId: 'user123',
				runData,
			};

			eventService.emit('workflow-post-execute', event);

			await flushPromises();

			expect(telemetry.track).toHaveBeenCalledWith('User ran out of free AI credits');
		});
	});
	describe('migration report events', () => {
		it('tracks the overview counts when the report is viewed', () => {
			const payload: RelayEventMap['migration-report-viewed'] = {
				user: { id: 'user-1' },
				targetVersion: 'v3',
				refreshed: true,
				report: {
					report: {
						generatedAt: new Date('2026-01-01T00:00:00.000Z'),
						targetVersion: 'v3',
						currentVersion: '2.0.0',
						instanceResults: [
							{
								ruleId: 'docker-only-deployment-v3',
								ruleTitle: 'Title',
								ruleDescription: 'Description',
								ruleImpact: 'upgradeBlocked',
								ruleDocumentationUrl: 'https://docs.n8n.io',
								recommendations: [],
								migratable: false,
								instanceIssues: [],
							},
						],
						workflowResults: [
							{
								ruleId: 'removed-nodes-v3',
								ruleTitle: 'Title',
								ruleDescription: 'Description',
								ruleImpact: 'executionsFail',
								ruleDocumentationUrl: 'https://docs.n8n.io',
								recommendations: [],
								migratable: false,
								nbAffectedWorkflows: 4,
								nbWontFixWorkflows: 1,
							},
						],
					},
					totalWorkflows: 10,
					totalAffectedWorkflows: 4,
					shouldCache: false,
				},
			};

			eventService.emit('migration-report-viewed', payload);

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.MIGRATION_REPORT.USER_VIEWED_MIGRATION_REPORT,
				{
					user_id: 'user-1',
					target_version: 'v3',
					refreshed: true,
					total_workflows: 10,
					affected_workflows: 4,
					affected_instance_rules: 1,
					rules: [{ rule_id: 'removed-nodes-v3', impact: 'executionsFail', affected_workflows: 4 }],
					synced_at: '2026-01-01T00:00:00.000Z',
				},
			);
		});

		it('omits synced_at when the report has no sync time', () => {
			eventService.emit('migration-report-viewed', {
				user: { id: 'user-1' },
				targetVersion: 'v3',
				refreshed: false,
				report: {
					report: {
						targetVersion: 'v3',
						currentVersion: '2.0.0',
						instanceResults: [],
						workflowResults: [],
					},
					totalWorkflows: 0,
					totalAffectedWorkflows: 0,
					shouldCache: false,
				},
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.MIGRATION_REPORT.USER_VIEWED_MIGRATION_REPORT,
				expect.objectContaining({ synced_at: undefined }),
			);
		});
	});

	describe('workflow history compaction events', () => {
		it('should call telemetry.track when compacting history finishes', async () => {
			const payload = {
				compactionStartTime: new Date('2026-01-23T09:44:49.792Z'),
				durationMs: 3500,
				windowStartIso: '2026-01-22T09:44:49.792Z',
				windowEndIso: '2026-01-22T10:44:49.792Z',
				errorCount: 3,
				totalVersionsSeen: 25,
				totalVersionsDeleted: 23,
				workflowsProcessed: 3,
			} satisfies RelayEventMap['history-compacted'];

			eventService.emit('history-compacted', payload);

			expect(telemetry.track).toHaveBeenCalledWith('Instance compacted workflow history', {
				workflows_processed: payload['workflowsProcessed'],
				total_versions_seen: payload['totalVersionsSeen'],
				total_versions_deleted: payload['totalVersionsDeleted'],
				window_start_iso: new Date(payload['windowStartIso']),
				window_end_iso: new Date(payload['windowEndIso']),
				error_count: payload['errorCount'],
				compaction_start_time_iso: payload['compactionStartTime'],
				compaction_duration_ms: payload['durationMs'],
				compaction_batch_delay_ms: globalConfig.workflowHistoryCompaction.batchDelayMs,
				compaction_batch_size: globalConfig.workflowHistoryCompaction.batchSize,
				compaction_trimming_optimizing_time_window_hours:
					globalConfig.workflowHistoryCompaction.optimizingTimeWindowHours,
				compaction_trimming_time_window_days:
					globalConfig.workflowHistoryCompaction.trimmingTimeWindowDays,
			});
		});
	});

	describe('instance policies events', () => {
		it('should track workflow_publishing update', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: { id: 'user123' },
				settingName: 'workflow_publishing',
				value: true,
			};

			eventService.emit('instance-policies-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated instance policies', {
				user_id: 'user123',
				workflow_publishing: true,
			});
		});

		it('should track workflow_sharing update', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: { id: 'user789' },
				settingName: 'workflow_sharing',
				value: true,
			};

			eventService.emit('instance-policies-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated instance policies', {
				user_id: 'user789',
				workflow_sharing: true,
			});
		});

		it('should track 2fa_enforcement update', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: { id: 'user456' },
				settingName: '2fa_enforcement',
				value: false,
			};

			eventService.emit('instance-policies-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated instance policies', {
				user_id: 'user456',
				'2fa_enforcement': false,
			});
		});

		it('should track data_redaction_enforcement_floor update', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: { id: 'user-redaction' },
				settingName: 'data_redaction_enforcement_floor',
				value: 'all',
			};

			eventService.emit('instance-policies-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated instance policies', {
				user_id: 'user-redaction',
				data_redaction_enforcement_floor: 'all',
			});
		});

		it('should track public_api_rate_limit update', () => {
			const event: RelayEventMap['instance-policies-updated'] = {
				user: { id: 'user-rate-limit' },
				settingName: 'public_api_rate_limit',
				value: true,
			};

			eventService.emit('instance-policies-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated instance policies', {
				user_id: 'user-rate-limit',
				public_api_rate_limit: true,
			});
		});
	});

	describe('promotion events', () => {
		const user = { id: 'user123' };

		it('should track a failed provider create without a provider id', () => {
			eventService.emit('promotion-provider-created', {
				user,
				providerType: 'gitlab',
				authType: 'token',
				outcome: 'failed',
				failureKind: 'user',
				durationMs: 300,
			});

			const payload = {
				user_id: 'user123',
				provider_id: undefined,
				provider_type: 'gitlab',
				auth_type: 'token',
				outcome: 'failed',
				failure_kind: 'user',
				duration_ms: 300,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_CREATED_PROMOTION_PROVIDER,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_CREATED_PROMOTION_PROVIDER.getValidationError(payload),
			).toBeNull();
		});

		it('should track a created environment with its direction and scope', () => {
			eventService.emit('promotion-environment-created', {
				user,
				environmentId: 'env-1',
				environmentName: 'Production',
				providerId: 'prov-1',
				providerName: 'Deploy key',
				providerType: 'git',
				repository: 'git@github.com:o/r.git',
				direction: 'promote',
				environmentScope: 'instance',
				createBranchOnPromotion: true,
			});

			const payload = {
				user_id: 'user123',
				environment_id: 'env-1',
				provider_type: 'git',
				direction: 'promote',
				environment_scope: 'instance',
				create_branch_on_promotion: true,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_CREATED_PROMOTION_ENVIRONMENT,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_CREATED_PROMOTION_ENVIRONMENT.getValidationError(payload),
			).toBeNull();
		});

		it('should track an updated provider with the fields that changed', () => {
			eventService.emit('promotion-provider-updated', {
				user,
				providerId: 'prov-1',
				providerType: 'gitlab',
				authType: 'token',
				changedFields: ['name', 'auth'],
				outcome: 'success',
				durationMs: 120,
			});

			const payload = {
				user_id: 'user123',
				provider_id: 'prov-1',
				provider_type: 'gitlab',
				changed_fields: ['name', 'auth'],
				outcome: 'success',
				failure_kind: undefined,
				duration_ms: 120,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_UPDATED_PROMOTION_PROVIDER,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_UPDATED_PROMOTION_PROVIDER.getValidationError(payload),
			).toBeNull();
		});

		it('should track a deleted provider', () => {
			eventService.emit('promotion-provider-deleted', {
				user,
				providerId: 'prov-1',
				providerName: 'Deploy key',
				providerType: 'git',
				authType: 'ssh-key',
			});

			const payload = { user_id: 'user123', provider_id: 'prov-1', provider_type: 'git' };
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_DELETED_PROMOTION_PROVIDER,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_DELETED_PROMOTION_PROVIDER.getValidationError(payload),
			).toBeNull();
		});

		it('should track an updated environment with the fields that changed', () => {
			eventService.emit('promotion-environment-updated', {
				user,
				environmentId: 'env-1',
				environmentName: 'Production',
				providerId: 'prov-1',
				providerName: 'Deploy key',
				repository: 'git@github.com:o/r.git',
				direction: 'apply',
				environmentScope: 'instance',
				changedFields: ['provider', 'settings'],
			});

			const payload = {
				user_id: 'user123',
				environment_id: 'env-1',
				direction: 'apply',
				changed_fields: ['provider', 'settings'],
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_UPDATED_PROMOTION_ENVIRONMENT,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_UPDATED_PROMOTION_ENVIRONMENT.getValidationError(payload),
			).toBeNull();
		});

		it('should track a deleted environment with its direction and scope', () => {
			eventService.emit('promotion-environment-deleted', {
				user,
				environmentId: 'env-1',
				environmentName: 'Production',
				providerId: 'prov-1',
				providerName: 'Deploy key',
				repository: 'git@github.com:o/r.git',
				direction: 'promote',
				environmentScope: 'projects',
			});

			const payload = {
				user_id: 'user123',
				environment_id: 'env-1',
				direction: 'promote',
				environment_scope: 'projects',
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_DELETED_PROMOTION_ENVIRONMENT,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_DELETED_PROMOTION_ENVIRONMENT.getValidationError(payload),
			).toBeNull();
		});

		it('should track a failed connect with its failure kind', () => {
			eventService.emit('promotion-environment-connected', {
				user,
				environmentId: 'env-1',
				direction: 'apply',
				outcome: 'failed',
				failureKind: 'git_remote',
				durationMs: 120,
			});

			const payload = {
				user_id: 'user123',
				environment_id: 'env-1',
				direction: 'apply',
				outcome: 'failed',
				failure_kind: 'git_remote',
				duration_ms: 120,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_CONNECTED_PROMOTION_ENVIRONMENT,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_CONNECTED_PROMOTION_ENVIRONMENT.getValidationError(payload),
			).toBeNull();
		});

		it('should track a project promotion with the per-type counts', () => {
			eventService.emit('promotion-promoted', {
				user,
				environmentId: 'env-1',
				scope: 'project',
				projectId: 'project-1',
				outcome: 'success_with_warnings',
				durationMs: 900,
				counts: {
					workflows: 3,
					folders: 1,
					credentials: 2,
					dataTables: 0,
					variables: 4,
					tags: 5,
				},
				selectedWorkflowCount: 3,
				openedReview: false,
				confirmedMissingDependencyCount: 1,
			});

			const payload = {
				user_id: 'user123',
				environment_id: 'env-1',
				scope: 'project',
				project_id: 'project-1',
				outcome: 'success_with_warnings',
				failure_kind: undefined,
				duration_ms: 900,
				workflow_count: 3,
				folder_count: 1,
				credential_count: 2,
				data_table_count: 0,
				variable_count: 4,
				tag_count: 5,
				selected_workflow_count: 3,
				opened_review: false,
				confirmed_missing_dependency_count: 1,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_PROMOTED_CHANGES,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_PROMOTED_CHANGES.getValidationError(payload),
			).toBeNull();
		});

		it('should track a promotion that stopped on missing dependencies without counts', () => {
			eventService.emit('promotion-promoted', {
				user,
				environmentId: 'env-1',
				scope: 'instance',
				outcome: 'missing_dependencies',
				durationMs: 40,
			});

			const payload = {
				user_id: 'user123',
				environment_id: 'env-1',
				scope: 'instance',
				outcome: 'missing_dependencies',
				duration_ms: 40,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_PROMOTED_CHANGES,
				expect.objectContaining({ ...payload, confirmed_missing_dependency_count: undefined }),
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_PROMOTED_CHANGES.getValidationError(payload),
			).toBeNull();
		});

		it('should track a failed instance promotion without counts', () => {
			eventService.emit('promotion-promoted', {
				user,
				environmentId: 'env-1',
				scope: 'instance',
				outcome: 'failed',
				failureKind: 'user',
				durationMs: 15,
			});

			const payload = expect.objectContaining({
				outcome: 'failed',
				failure_kind: 'user',
				workflow_count: undefined,
			});
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_PROMOTED_CHANGES,
				payload,
			);
		});

		it('should track an applied instance change with the workflow totals', () => {
			eventService.emit('promotion-applied', {
				user,
				environmentId: 'env-1',
				scope: 'instance',
				outcome: 'applied',
				durationMs: 2000,
				workflowsChanged: 6,
				workflowsFailedToPublish: 1,
				confirmedMissingDependencyCount: 2,
			});

			const payload = {
				user_id: 'user123',
				environment_id: 'env-1',
				scope: 'instance',
				project_id: undefined,
				outcome: 'applied',
				failure_kind: undefined,
				duration_ms: 2000,
				workflows_changed: 6,
				workflows_failed_to_publish: 1,
				confirmed_missing_dependency_count: 2,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_APPLIED_PROMOTION_CHANGES,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_APPLIED_PROMOTION_CHANGES.getValidationError(payload),
			).toBeNull();
		});

		it('should track a changed Apply preview without workflow totals', () => {
			eventService.emit('promotion-applied', {
				user,
				environmentId: 'env-1',
				scope: 'project',
				projectId: 'project-1',
				outcome: 'preview_changed',
				durationMs: 20,
			});

			const payload = {
				user_id: 'user123',
				environment_id: 'env-1',
				scope: 'project',
				project_id: 'project-1',
				outcome: 'preview_changed',
				failure_kind: undefined,
				duration_ms: 20,
				workflows_changed: undefined,
				workflows_failed_to_publish: undefined,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_APPLIED_PROMOTION_CHANGES,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_APPLIED_PROMOTION_CHANGES.getValidationError(payload),
			).toBeNull();
		});

		it('should track an opened merge request', () => {
			eventService.emit('promotion-merge-request-opened', {
				user,
				environmentId: 'env-1',
				reviewType: 'gitlab',
				hasConflicts: false,
			});

			const payload = {
				user_id: 'user123',
				environment_id: 'env-1',
				review_type: 'gitlab',
				has_conflicts: false,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_OPENED_PROMOTION_MERGE_REQUEST,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_OPENED_PROMOTION_MERGE_REQUEST.getValidationError(payload),
			).toBeNull();
		});

		it('should track an approved review, including one whose environment was deleted', () => {
			eventService.emit('promotion-review-approved', {
				user,
				reviewId: 'review-1',
				environmentId: null,
				reviewType: 'gitlab',
				reviewAgeMs: 3600000,
				outcome: 'failed',
				failureKind: 'user',
				durationMs: 80,
			});

			const payload = {
				user_id: 'user123',
				promotion_review_id: 'review-1',
				environment_id: null,
				review_type: 'gitlab',
				review_age_ms: 3600000,
				outcome: 'failed',
				failure_kind: 'user',
				duration_ms: 80,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_APPROVED_PROMOTION_REVIEW,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_APPROVED_PROMOTION_REVIEW.getValidationError(payload),
			).toBeNull();
		});

		it('should track a closed review, with what the host reported', () => {
			eventService.emit('promotion-review-closed', {
				user,
				reviewId: 'review-1',
				environmentId: 'env-1',
				reviewType: 'gitlab',
				reviewAgeMs: 3600000,
				hostStatus: 'not_found',
				outcome: 'closed',
				durationMs: 40,
			});

			const payload = {
				user_id: 'user123',
				promotion_review_id: 'review-1',
				environment_id: 'env-1',
				review_type: 'gitlab',
				review_age_ms: 3600000,
				host_status: 'not_found',
				outcome: 'closed',
				failure_kind: undefined,
				duration_ms: 40,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_CLOSED_PROMOTION_REVIEW,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_CLOSED_PROMOTION_REVIEW.getValidationError(payload),
			).toBeNull();
		});

		it('should track a failed close that never reached the host', () => {
			eventService.emit('promotion-review-closed', {
				user,
				reviewId: 'review-1',
				environmentId: 'env-1',
				reviewType: 'gitlab',
				reviewAgeMs: 1000,
				hostStatus: null,
				outcome: 'failed',
				failureKind: 'user',
				durationMs: 5,
			});

			const payload = {
				user_id: 'user123',
				promotion_review_id: 'review-1',
				environment_id: 'env-1',
				review_type: 'gitlab',
				review_age_ms: 1000,
				host_status: null,
				outcome: 'failed',
				failure_kind: 'user',
				duration_ms: 5,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PROMOTIONS.USER_CLOSED_PROMOTION_REVIEW,
				payload,
			);
			expect(
				TELEMETRY_EVENT.PROMOTIONS.USER_CLOSED_PROMOTION_REVIEW.getValidationError(payload),
			).toBeNull();
		});
	});

	describe('workflow review events', () => {
		it.each([
			{
				event: 'project-workflow-review-settings-updated' as const,
				changedSetting: 'required_by_project',
				role: 'global:member',
			},
			{
				event: 'project-workflow-review-required-by-instance-updated' as const,
				changedSetting: 'required_by_instance',
				role: 'global:owner',
			},
		])(
			'should track $changedSetting changes with both requirements after the change',
			({ event, changedSetting, role }) => {
				eventService.emit(event, {
					user: { id: 'user123', role: { slug: role } },
					projectId: 'project-1',
					requiredByProject: true,
					requiredByInstance: false,
				});

				const payload = {
					user_id: 'user123',
					user_role: role,
					project_id: 'project-1',
					changed_setting: changedSetting,
					required_by_project: true,
					required_by_instance: false,
				};
				expect(telemetry.track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_UPDATED_PROJECT_WORKFLOW_REVIEW_REQUIREMENT,
					payload,
				);
				expect(
					TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_UPDATED_PROJECT_WORKFLOW_REVIEW_REQUIREMENT.getValidationError(
						payload,
					),
				).toBeNull();
			},
		);

		it('should track a workflow submitted for review, with how many reviewers were asked', () => {
			eventService.emit('workflow-review-requested', {
				user: { id: 'user123' },
				workflowReviewRequestId: 'review-1',
				projectId: 'project-1',
				workflowId: 'wf-1',
				workflowVersionId: 'ver-1',
				reviewerCount: 2,
			});

			const payload = {
				user_id: 'user123',
				workflow_review_request_id: 'review-1',
				project_id: 'project-1',
				workflow_id: 'wf-1',
				workflow_version_id: 'ver-1',
				reviewer_count: 2,
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_REQUESTED_WORKFLOW_REVIEW,
				payload,
			);
			expect(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_REQUESTED_WORKFLOW_REVIEW.getValidationError(payload),
			).toBeNull();
		});

		it('should track a review re-pinned to another version', () => {
			eventService.emit('workflow-review-version-updated', {
				user: { id: 'user123' },
				workflowReviewRequestId: 'review-1',
				workflowId: 'wf-1',
				workflowVersionId: 'ver-2',
			});

			const payload = {
				user_id: 'user123',
				workflow_review_request_id: 'review-1',
				workflow_id: 'wf-1',
				workflow_version_id: 'ver-2',
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_UPDATED_WORKFLOW_VERSION_UNDER_REVIEW,
				payload,
			);
			expect(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_UPDATED_WORKFLOW_VERSION_UNDER_REVIEW.getValidationError(
					payload,
				),
			).toBeNull();
		});

		it('should track an approval, when the review opened, and who was entitled to decide', () => {
			eventService.emit('workflow-review-decided', {
				user: { id: 'user123' },
				workflowReviewRequestId: 'review-1',
				workflowId: 'wf-1',
				workflowVersionId: 'ver-1',
				decision: 'approved',
				decidedVia: 'assigned-reviewer',
				reviewCreatedAt: new Date('2026-01-01T10:00:00.000Z'),
			});

			const payload = {
				user_id: 'user123',
				workflow_review_request_id: 'review-1',
				workflow_id: 'wf-1',
				workflow_version_id: 'ver-1',
				decision: 'approved',
				decided_via: 'assigned-reviewer',
				review_created_at: '2026-01-01T10:00:00.000Z',
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_DECIDED_WORKFLOW_REVIEW,
				payload,
			);
			expect(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_DECIDED_WORKFLOW_REVIEW.getValidationError(payload),
			).toBeNull();
		});

		it('should track a change request decided by an admin on a review whose version was pruned', () => {
			eventService.emit('workflow-review-decided', {
				user: { id: 'user123' },
				workflowReviewRequestId: 'review-1',
				workflowId: 'wf-1',
				workflowVersionId: null,
				decision: 'changes_requested',
				decidedVia: 'admin-override',
				reviewCreatedAt: new Date('2026-01-01T10:00:00.000Z'),
			});

			const payload = {
				user_id: 'user123',
				workflow_review_request_id: 'review-1',
				workflow_id: 'wf-1',
				workflow_version_id: null,
				decision: 'changes_requested',
				decided_via: 'admin-override',
				review_created_at: '2026-01-01T10:00:00.000Z',
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_DECIDED_WORKFLOW_REVIEW,
				payload,
			);
			expect(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_DECIDED_WORKFLOW_REVIEW.getValidationError(payload),
			).toBeNull();
		});

		it('should track a review closed with no trigger recorded, never the acting user', () => {
			eventService.emit('workflow-review-closed', {
				workflowReviewRequestId: 'review-1',
				cause: { trigger: 'unknown', actorKind: 'system', userId: null },
			});

			const payload = {
				workflow_review_request_id: 'review-1',
				cause_trigger: 'unknown',
				cause_actor_kind: 'system',
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.WORKFLOW_REVIEW_CLOSED,
				payload,
			);
			expect(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.WORKFLOW_REVIEW_CLOSED.getValidationError(payload),
			).toBeNull();
		});

		it('should track a review a user closed with the closer and the reviewed version', () => {
			eventService.emit('workflow-review-closed-by-user', {
				user: { id: 'user123' },
				workflowReviewRequestId: 'review-1',
				workflowId: 'wf-1',
				workflowVersionId: 'ver-1',
			});

			const payload = {
				user_id: 'user123',
				workflow_review_request_id: 'review-1',
				workflow_id: 'wf-1',
				workflow_version_id: 'ver-1',
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_CLOSED_WORKFLOW_REVIEW,
				payload,
			);
			expect(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_CLOSED_WORKFLOW_REVIEW.getValidationError(payload),
			).toBeNull();
		});

		it('should track a comment on a review, never its body', () => {
			eventService.emit('workflow-review-comment-created', {
				user: { id: 'user123' },
				workflowReviewRequestId: 'review-1',
			});

			const payload = {
				user_id: 'user123',
				workflow_review_request_id: 'review-1',
			};
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_COMMENTED_ON_WORKFLOW_REVIEW,
				payload,
			);
			expect(
				TELEMETRY_EVENT.WORKFLOW_REVIEWS.USER_COMMENTED_ON_WORKFLOW_REVIEW.getValidationError(
					payload,
				),
			).toBeNull();
		});
	});

	describe('instance AI MCP events', () => {
		it('tracks on `assistant-mcp-connection-created`', () => {
			eventService.emit('assistant-mcp-connection-created', {
				user: { id: 'user-1' },
				connectionId: 'conn-1',
				serverSlug: 'linear',
				credentialId: 'cred-1',
			});

			expect(telemetry.track).toHaveBeenCalledWith('Instance AI mcp connected', {
				user_id: 'user-1',
				server_slug: 'linear',
			});
		});

		it('tracks on `assistant-mcp-connection-deleted`', () => {
			eventService.emit('assistant-mcp-connection-deleted', {
				user: { id: 'user-1' },
				connectionId: 'conn-1',
				serverSlug: 'linear',
				credentialId: 'cred-1',
			});

			expect(telemetry.track).toHaveBeenCalledWith('Instance AI mcp disconnected', {
				user_id: 'user-1',
				server_slug: 'linear',
			});
		});
	});

	describe('getSemanticVersioning', () => {
		it('should parse standard semantic version', () => {
			const result = getSemanticVersioning('2.11.0');
			expect(result).toEqual({ major: 2, minor: 11, patch: 0 });
		});

		it('should parse version with pre-release', () => {
			const result = getSemanticVersioning('2.11.0-beta.1');
			expect(result).toEqual({ major: 2, minor: 11, patch: 0 });
		});

		it('should parse version with pre-release rc', () => {
			const result = getSemanticVersioning('2.11.0-rc.5');
			expect(result).toEqual({ major: 2, minor: 11, patch: 0 });
		});

		it('should parse version with build metadata', () => {
			const result = getSemanticVersioning('2.11.0+build.123');
			expect(result).toEqual({ major: 2, minor: 11, patch: 0 });
		});

		it('should parse version with pre-release and build metadata', () => {
			const result = getSemanticVersioning('2.11.0-alpha.1+build.456');
			expect(result).toEqual({ major: 2, minor: 11, patch: 0 });
		});

		it('should handle single digit versions', () => {
			const result = getSemanticVersioning('1.0.0');
			expect(result).toEqual({ major: 1, minor: 0, patch: 0 });
		});

		it('should handle large version numbers', () => {
			const result = getSemanticVersioning('100.200.300');
			expect(result).toEqual({ major: 100, minor: 200, patch: 300 });
		});

		it('should return null for invalid version', () => {
			const result = getSemanticVersioning('invalid');
			expect(result).toEqual({ major: null, minor: null, patch: null });
		});

		it('should return null for empty string', () => {
			const result = getSemanticVersioning('');
			expect(result).toEqual({ major: null, minor: null, patch: null });
		});

		it('should return null for malformed version', () => {
			const result = getSemanticVersioning('a.b.c');
			expect(result).toEqual({ major: null, minor: null, patch: null });
		});

		it('should return null for version with only major.minor', () => {
			const result = getSemanticVersioning('2.11');
			expect(result).toEqual({ major: null, minor: null, patch: null });
		});

		it('should handle errors gracefully', () => {
			const result = getSemanticVersioning('very.weird.version.string');
			expect(result).toEqual({ major: null, minor: null, patch: null });
		});

		it('should parse the current N8N_VERSION', () => {
			const result = getSemanticVersioning(N8N_VERSION);
			expect(result.major).not.toBeNull();
			expect(result.minor).not.toBeNull();
			expect(result.patch).not.toBeNull();
			expect(typeof result.major).toBe('number');
			expect(typeof result.minor).toBe('number');
			expect(typeof result.patch).toBe('number');
		});
	});

	describe('HITL events', () => {
		it('should track on `hitl-response-actioned` event', () => {
			const event: RelayEventMap['hitl-response-actioned'] = {
				nodeType: 'n8n-nodes-base.slack',
				approved: true,
				authorized: false,
				executionId: 'exec1',
				workflowId: 'wf1',
			};

			eventService.emit('hitl-response-actioned', event);

			expect(telemetry.track).toHaveBeenCalledWith('Advanced HITL response actioned', {
				node_type: 'n8n-nodes-base.slack',
				is_approved: true,
				is_authorized: false,
			});
		});
	});

	describe('data table events', () => {
		it('tracks the storage limit with the existing event name and properties', () => {
			eventService.emit('data-table-storage-limit-reached', { totalBytes: 200, maxBytes: 100 });

			expect(telemetry.track).toHaveBeenCalledWith('User hit data table storage limit', {
				total_bytes: 200,
				max_bytes: 100,
			});
		});
	});

	describe('runner events', () => {
		it('should track on `runner-disconnected` event', () => {
			const event: RelayEventMap['runner-disconnected'] = {
				reason: 'failed-heartbeat-check',
				mode: 'internal',
			};

			eventService.emit('runner-disconnected', event);

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.PLATFORM.TASK_RUNNER_DISCONNECTED,
				{
					reason: 'failed-heartbeat-check',
					mode: 'internal',
				},
			);
		});
	});

	describe('trusted source events', () => {
		const user = {
			id: 'user-1',
			email: 'owner@n8n.io',
			firstName: 'Own',
			lastName: 'Er',
			role: { slug: GLOBAL_OWNER_ROLE.slug },
		};
		const issuer = 'https://idp.example.com';
		const facets: TrustedSourceFacets = {
			discoveryMode: 'manual',
			clientKind: 'registered',
			surfaces: ['public-api', 'instance-mcp'],
			identitySubject: 'binding',
			linkByEmail: 'verified-only',
			provisionPerson: 'jit',
			roleMappingMode: 'on-provision',
		};
		const trackedFacets = {
			discovery_mode: 'manual',
			client_kind: 'registered',
			surfaces: ['public-api', 'instance-mcp'],
			identity_subject: 'binding',
			link_by_email: 'verified-only',
			provision_human: 'jit',
			provision_person: 'jit',
			role_mapping_mode: 'on-provision',
		};

		it.each([
			['trusted-source-created', TELEMETRY_EVENT.TRUSTED_SOURCES.USER_CREATED_TRUSTED_SOURCE],
			['trusted-source-updated', TELEMETRY_EVENT.TRUSTED_SOURCES.USER_UPDATED_TRUSTED_SOURCE],
		] as const)('should track on `%s` event with the config facets', (eventName, entry) => {
			eventService.emit(eventName, { user, sourceId: 'source-1', issuer, facets });

			expect(telemetry.track).toHaveBeenCalledWith(entry, {
				user_id: 'user-1',
				source_id: 'source-1',
				...trackedFacets,
			});
		});

		it('should track on `trusted-source-deleted` event', () => {
			eventService.emit('trusted-source-deleted', { user, sourceId: 'source-1', issuer });

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TRUSTED_SOURCES.USER_DELETED_TRUSTED_SOURCE,
				{ user_id: 'user-1', source_id: 'source-1' },
			);
		});

		it('should track on `trusted-source-healthy` event', () => {
			eventService.emit('trusted-source-healthy', { sourceId: 'source-1' });

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TRUSTED_SOURCES.TRUSTED_SOURCE_BECAME_HEALTHY,
				{ source_id: 'source-1' },
			);
		});

		it('should track on `trusted-source-unhealthy` event with the reason', () => {
			eventService.emit('trusted-source-unhealthy', {
				sourceId: 'source-1',
				reason: 'request_failed',
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TRUSTED_SOURCES.TRUSTED_SOURCE_BECAME_UNHEALTHY,
				{ source_id: 'source-1', reason: 'request_failed' },
			);
		});

		it('should track on `sso-trusted-source-changed` event without the issuer', () => {
			eventService.emit('sso-trusted-source-changed', {
				protocol: 'saml',
				origin: 'sso-settings',
				sourceId: 'source-1',
				issuer,
				change: 'login-removed',
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TRUSTED_SOURCES.SSO_SETTINGS_CHANGED_TRUSTED_SOURCE,
				{
					source_id: 'source-1',
					protocol: 'saml',
					origin: 'sso-settings',
					change: 'login-removed',
				},
			);
			expect(JSON.stringify(telemetry.track.mock.calls)).not.toContain('idp.example.com');
		});

		it('should track on `sso-trusted-source-startup-checked` event', () => {
			eventService.emit('sso-trusted-source-startup-checked', {
				protocol: 'oidc',
				outcome: 'created',
				loginEnabled: true,
			});
			eventService.emit('sso-trusted-source-startup-checked', {
				protocol: 'saml',
				outcome: 'failed',
				reason: 'invalid_metadata',
				loginEnabled: null,
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TRUSTED_SOURCES.INSTANCE_CHECKED_SSO_TRUSTED_SOURCE_AT_STARTUP,
				{ protocol: 'oidc', outcome: 'created', reason: null, login_enabled: true },
			);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TRUSTED_SOURCES.INSTANCE_CHECKED_SSO_TRUSTED_SOURCE_AT_STARTUP,
				{ protocol: 'saml', outcome: 'failed', reason: 'invalid_metadata', login_enabled: null },
			);
		});

		it('should track on `trusted-source-first-authenticated` event with the surface', () => {
			eventService.emit('trusted-source-first-authenticated', {
				sourceId: 'source-1',
				surface: 'instance-mcp',
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TRUSTED_SOURCES.TRUSTED_SOURCE_AUTHENTICATED_FIRST_REQUEST,
				{ source_id: 'source-1', surface: 'instance-mcp' },
			);
		});

		it('should track on `oidc-trusted-source-sync-failed` event', () => {
			eventService.emit('oidc-trusted-source-sync-failed', {
				reason: 'discovery_failed',
				hadSource: true,
				loginEnabled: null,
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TRUSTED_SOURCES.OIDC_TRUSTED_SOURCE_SYNC_FAILED,
				{ reason: 'discovery_failed', had_source: true, login_enabled: null },
			);
		});

		it('should track on `oidc-login-fallback-used` event', () => {
			eventService.emit('oidc-login-fallback-used', { reason: 'no-holder', stage: 'callback' });

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TRUSTED_SOURCES.OIDC_LOGIN_USED_FALLBACK,
				{ reason: 'no-holder', stage: 'callback' },
			);
		});

		it('never sends the issuer of a trusted source', () => {
			eventService.emit('trusted-source-created', { user, sourceId: 'source-1', issuer, facets });
			eventService.emit('trusted-source-updated', { user, sourceId: 'source-1', issuer, facets });
			eventService.emit('trusted-source-deleted', { user, sourceId: 'source-1', issuer });

			// The `init` tests above leave extra relays listening, so the call count is not asserted.
			expect(telemetry.track).toHaveBeenCalled();
			expect(JSON.stringify(telemetry.track.mock.calls)).not.toContain('idp.example.com');
		});
	});

	describe('app events', () => {
		const appId = 'app-1';
		// The init tests register a second relay on the shared emitter, so this block uses its own.
		const appEventService = new EventService();

		beforeAll(async () => {
			await new TelemetryEventRelay(
				appEventService,
				telemetry,
				license,
				licenseState,
				globalConfig,
				instanceSettings,
				binaryDataConfig,
				workflowRepository,
				nodeTypes,
				sharedWorkflowRepository,
				projectRelationRepository,
				credentialsRepository,
				dynamicCredentialsProxy,
				dbConnection,
				loadNodesAndCredentials,
				postHogClient,
				ownershipService,
				moduleRegistry,
				workflowHistoryRepository,
				userRepository,
			).init();
		});

		it.each([
			[
				'app-created',
				{ userId: 'user-1', threadId: 'thread-1', appId, projectId: 'p-1' },
				TELEMETRY_EVENT.APPS.USER_CREATED_APP,
				{
					app_id: appId,
					project_id: 'p-1',
					user_id: 'user-1',
					thread_id: 'thread-1',
				},
			],
			[
				'app-deleted',
				{ userId: 'user-1', appId, wasPublished: true },
				TELEMETRY_EVENT.APPS.USER_DELETED_APP,
				{ app_id: appId, user_id: 'user-1', was_published: true },
			],
			[
				'app-published',
				{ userId: 'user-1', appId, versionId: 'v-1', isFirstPublish: true },
				TELEMETRY_EVENT.APPS.USER_PUBLISHED_APP,
				{
					app_id: appId,
					version_id: 'v-1',
					user_id: 'user-1',
					is_first_publish: true,
				},
			],
			[
				'app-unpublished',
				{ userId: 'user-1', appId },
				TELEMETRY_EVENT.APPS.USER_UNPUBLISHED_APP,
				{ app_id: appId, user_id: 'user-1' },
			],
			[
				'app-build-finished',
				{
					userId: 'user-1',
					threadId: 'thread-1',
					appId,
					versionId: 'v-1',
					changeSource: 'chat',
					status: 'failed',
					attempts: 2,
					durationMs: 1200,
				},
				TELEMETRY_EVENT.APPS.APP_BUILD_FINISHED,
				{
					app_id: appId,
					version_id: 'v-1',
					user_id: 'user-1',
					thread_id: 'thread-1',
					change_source: 'chat',
					status: 'failed',
					attempts: 2,
					duration_ms: 1200,
				},
			],
			[
				'app-opened',
				{ appId, versionId: 'v-1', userId: 'user-1', isPreview: false },
				TELEMETRY_EVENT.APPS.USER_INTERACTED_WITH_APP,
				{
					app_id: appId,
					version_id: 'v-1',
					user_id: 'user-1',
					interaction_type: 'app_opened',
					is_preview: false,
				},
			],
			[
				'app-bindings-changed',
				{
					appId,
					projectId: 'project-1',
					versionId: 'v-2',
					userId: 'user-1',
					threadId: 'thread-1',
					source: 'assistant',
					workflowCount: 1,
					dataTableCount: 2,
					agentCount: 0,
					addedCount: 1,
					removedCount: 0,
				},
				TELEMETRY_EVENT.APPS.USER_CHANGED_APP_BINDINGS,
				{
					app_id: appId,
					project_id: 'project-1',
					version_id: 'v-2',
					user_id: 'user-1',
					thread_id: 'thread-1',
					source: 'assistant',
					workflow_count: 1,
					data_table_count: 2,
					agent_count: 0,
					added_count: 1,
					removed_count: 0,
				},
			],
			[
				'app-interacted',
				{
					appId,
					versionId: 'v-1',
					userId: 'user-1',
					interactionType: 'workflow_run',
					isPreview: true,
				},
				TELEMETRY_EVENT.APPS.USER_INTERACTED_WITH_APP,
				{
					app_id: appId,
					version_id: 'v-1',
					user_id: 'user-1',
					interaction_type: 'workflow_run',
					is_preview: true,
				},
			],
		] as const)('should track on `%s` event', (eventName, payload, entry, properties) => {
			appEventService.emit(eventName, payload);

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(entry, properties);
		});
	});

	describe('custom MCP server events', () => {
		// The init tests register a second relay on the shared emitter, so this block uses its own.
		const mcpEventService = new EventService();

		beforeAll(async () => {
			await new TelemetryEventRelay(
				mcpEventService,
				telemetry,
				license,
				licenseState,
				globalConfig,
				instanceSettings,
				binaryDataConfig,
				workflowRepository,
				nodeTypes,
				sharedWorkflowRepository,
				projectRelationRepository,
				credentialsRepository,
				dynamicCredentialsProxy,
				dbConnection,
				loadNodesAndCredentials,
				postHogClient,
				ownershipService,
				moduleRegistry,
				workflowHistoryRepository,
				userRepository,
			).init();
		});

		it('should track on `mcp-server-created` event with the user and the source', () => {
			mcpEventService.emit('mcp-server-created', {
				serverId: 'server-1',
				projectId: 'p-1',
				userId: 'user-1',
				source: 'ui',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CREATED_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					project_id: 'p-1',
					user_id: 'user-1',
					source: 'ui',
					thread_id: undefined,
				},
			);
		});

		it('tracks server updates with changed fields', () => {
			mcpEventService.emit('mcp-server-updated', {
				serverId: 'server-1',
				userId: 'user-1',
				fields: ['name', 'description'],
				source: 'ui',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_UPDATED_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					fields: ['name', 'description'],
					source: 'ui',
					thread_id: undefined,
				},
			);
		});

		it('tracks server deletion with server age and tool count', () => {
			mcpEventService.emit('mcp-server-deleted', {
				serverId: 'server-1',
				projectId: 'p-1',
				userId: 'user-1',
				serverAgeSeconds: 3600,
				toolCount: 4,
				source: 'ui',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_DELETED_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					project_id: 'p-1',
					user_id: 'user-1',
					server_age_seconds: 3600,
					tool_count: 4,
					source: 'ui',
					thread_id: undefined,
				},
			);
		});

		it('tracks a tool that a builder added, with tool_id, draft_source, user id, and source', () => {
			mcpEventService.emit('mcp-server-tool-added', {
				serverId: 'server-1',
				userId: 'user-1',
				toolId: 'tool-1',
				source: 'ui',
				toolKind: 'workflow',
				draftSource: 'ai',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_ADDED_TOOL_TO_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					tool_id: 'tool-1',
					source: 'ui',
					thread_id: undefined,
					tool_kind: 'workflow',
					draft_source: 'ai',
					workflow_trigger: undefined,
				},
			);
		});

		it('tracks the trigger of an added workflow tool', () => {
			mcpEventService.emit('mcp-server-tool-added', {
				serverId: 'server-1',
				userId: 'user-1',
				toolId: 'tool-1',
				source: 'ui',
				toolKind: 'workflow',
				draftSource: 'defaults',
				workflowTrigger: 'formTrigger',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_ADDED_TOOL_TO_CUSTOM_MCP_SERVER,
				expect.objectContaining({
					tool_id: 'tool-1',
					tool_kind: 'workflow',
					draft_source: 'defaults',
					workflow_trigger: 'formTrigger',
				}),
			);
		});

		it('tracks tool updates and tool removals', () => {
			mcpEventService.emit('mcp-server-tool-updated', {
				serverId: 'server-1',
				userId: 'user-1',
				toolId: 'tool-1',
				toolKind: 'workflow',
				fields: ['tool_name', 'inputs'],
				draftSource: 'edited',
				source: 'ui',
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_UPDATED_CUSTOM_MCP_SERVER_TOOL,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					tool_id: 'tool-1',
					tool_kind: 'workflow',
					fields: ['tool_name', 'inputs'],
					draft_source: 'edited',
					source: 'ui',
					thread_id: undefined,
				},
			);

			mcpEventService.emit('mcp-server-tool-removed', {
				serverId: 'server-1',
				userId: 'user-1',
				toolId: 'tool-1',
				toolKind: 'workflow',
				toolAgeSeconds: 180,
				source: 'assistant',
				threadId: 'thread-1',
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_REMOVED_TOOL_FROM_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					tool_id: 'tool-1',
					tool_kind: 'workflow',
					tool_age_seconds: 180,
					source: 'assistant',
					thread_id: 'thread-1',
				},
			);
		});

		it('tracks a tool draft, with the field, status, and duration_ms', () => {
			mcpEventService.emit('mcp-server-tool-drafted', {
				serverId: 'server-1',
				userId: 'user-1',
				source: 'ui',
				field: 'both',
				stage: 'add_step',
				status: 'invalid_answer',
				durationMs: 850,
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_DRAFTED_TOOL_OF_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					source: 'ui',
					thread_id: undefined,
					field: 'both',
					stage: 'add_step',
					status: 'invalid_answer',
					duration_ms: 850,
				},
			);
		});

		it.each([
			[
				'a signed-in person',
				{ serverId: 'server-1', userId: 'user-1', canConnect: true, result: 'found' },
				{
					server_id: 'server-1',
					user_id: 'user-1',
					signed_in: true,
					can_connect: true,
					result: 'found',
				},
			],
			[
				'a person who is not signed in, on a link that finds no server',
				{ canConnect: false, result: 'not_found' },
				{
					server_id: undefined,
					user_id: undefined,
					signed_in: false,
					can_connect: false,
					result: 'not_found',
				},
			],
		] as const)('tracks a share page view of %s', (_case, payload, properties) => {
			mcpEventService.emit('mcp-server-share-viewed', payload);

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_VIEWED_MCP_SERVER_SHARE_PAGE,
				properties,
			);
		});

		it('tracks a signed-out share page client click with signed_in: false and no user_id', () => {
			mcpEventService.emit('mcp-server-share-clicked', {
				serverId: 'server-1',
				client: 'cursor',
				method: 'deep_link',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE,
				{
					server_id: 'server-1',
					client: 'cursor',
					method: 'deep_link',
					signed_in: false,
				},
			);
		});

		it('tracks a tool call with tool_id, error_reason, refusal_reason, is_creator, client brand/type, version, and result_bytes', () => {
			mcpEventService.emit('mcp-server-tool-called', {
				serverId: 'server-1',
				userId: 'user-1',
				toolId: 'tool-1',
				clientName: 'Claude Code',
				isCreator: true,
				toolKind: 'workflow',
				versionNumber: 3,
				isPreview: false,
				workflowTrigger: 'webhook',
				status: 'error',
				errorReason: 'refused',
				refusalReason: 'not_published',
				durationMs: 1200,
				resultBytes: 94,
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CALLED_CUSTOM_MCP_SERVER_TOOL,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					tool_id: 'tool-1',
					client_name: 'Claude Code',
					client_brand: 'claude',
					client_type: 'cli',
					is_creator: true,
					tool_kind: 'workflow',
					version_number: 3,
					is_preview: false,
					workflow_trigger: 'webhook',
					status: 'error',
					error_reason: 'refused',
					refusal_reason: 'not_published',
					duration_ms: 1200,
					result_bytes: 94,
				},
			);
		});

		it('tracks a skill read with client brand and type', () => {
			mcpEventService.emit('mcp-server-skill-read', {
				serverId: 'server-1',
				userId: 'user-1',
				clientName: 'Claude Code',
				skillId: 'skill-1',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_READ_CUSTOM_MCP_SERVER_SKILL,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					client_name: 'Claude Code',
					client_brand: 'claude',
					client_type: 'cli',
					skill_id: 'skill-1',
				},
			);
		});

		it('tracks a file read with client brand, type, and how it was read', () => {
			mcpEventService.emit('mcp-server-file-read', {
				serverId: 'server-1',
				userId: 'user-1',
				clientName: 'Claude Code',
				fileId: 'file-1',
				via: 'tool',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_READ_CUSTOM_MCP_SERVER_FILE,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					client_name: 'Claude Code',
					client_brand: 'claude',
					client_type: 'cli',
					file_id: 'file-1',
					via: 'tool',
				},
			);
		});

		it('tracks a new connection with is_creator, client brand, client type, and target', () => {
			mcpEventService.emit('mcp-server-connected', {
				serverId: 'server-1',
				userId: 'user-1',
				clientName: 'Claude Code',
				isCreator: false,
				target: 'preview',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CONNECTED_TO_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					client_name: 'Claude Code',
					client_brand: 'claude',
					client_type: 'cli',
					is_creator: false,
					target: 'preview',
				},
			);
		});

		it('tracks agent run hard stop and client initialize events', () => {
			mcpEventService.emit('mcp-server-agent-run-stopped', {
				serverId: 'server-1',
				userId: 'user-1',
				toolId: 'tool-1',
				durationMs: 300_000,
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_SERVER_AGENT_RUN_STOPPED,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					tool_id: 'tool-1',
					duration_ms: 300_000,
				},
			);

			mcpEventService.emit('mcp-server-client-initialized', {
				serverId: 'server-1',
				userId: 'user-1',
				clientName: 'Cursor',
				clientVersion: '0.50.0',
				protocolVersion: '2025-06-18',
				capabilities: ['extensions', 'roots'],
				extensions: ['io.modelcontextprotocol/skills'],
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_CLIENT_INITIALIZED,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					client_name: 'Cursor',
					client_brand: 'cursor',
					client_type: 'ide',
					client_version: '0.50.0',
					protocol_version: '2025-06-18',
					capabilities: ['extensions', 'roots'],
					extensions: ['io.modelcontextprotocol/skills'],
				},
			);
		});

		it('tracks daily snapshot and hourly requests summary events', () => {
			mcpEventService.emit('mcp-server-snapshot', {
				enabled: true,
				serverCount: 3,
				projectCount: 2,
				serversWithoutTools: 1,
				toolCountByKind: { workflow: 4, agent: 1, node: 0, skill: 2 },
				brokenToolCountByReason: { deleted: 1 },
				activeConnectionCount: 5,
				blockedPersonCount: 1,
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_SERVERS_SNAPSHOT,
				{
					enabled: true,
					server_count: 3,
					project_count: 2,
					servers_without_tools: 1,
					tool_count_by_kind: { workflow: 4, agent: 1, node: 0, skill: 2 },
					broken_tool_count_by_reason: { deleted: 1 },
					active_connection_count: 5,
					blocked_person_count: 1,
				},
			);

			const requests = [{ method: 'tools/call', outcome: 'ok' as const, count: 10 }];
			const durations = [{ method: 'tools/call', count: 10, p50: 100, p95: 300, max: 500 }];
			const oauthSteps = [{ step: 'authorize' as const, outcome: 'ok' as const, count: 2 }];
			mcpEventService.emit('mcp-server-requests-summary', {
				requests,
				durations,
				oauthSteps,
				serverCountWithRequests: 2,
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_SERVER_REQUESTS_SUMMARY,
				{
					requests: JSON.stringify(requests),
					durations: JSON.stringify(durations),
					oauth: JSON.stringify(oauthSteps),
					server_count_with_requests: 2,
				},
			);
		});

		it('tracks a block with the blocked person and the source', () => {
			mcpEventService.emit('mcp-server-person-blocked', {
				serverId: 'server-1',
				userId: 'user-1',
				blockedUserId: 'user-2',
				source: 'ui',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_BLOCKED_PERSON_FROM_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					blocked_user_id: 'user-2',
					source: 'ui',
					thread_id: undefined,
				},
			);
		});

		it('tracks a restored access with the person and the source', () => {
			mcpEventService.emit('mcp-server-access-restored', {
				serverId: 'server-1',
				userId: 'user-1',
				restoredUserId: 'user-2',
				source: 'assistant',
				threadId: 'thread-1',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_RESTORED_ACCESS_TO_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					restored_user_id: 'user-2',
					source: 'assistant',
					thread_id: 'thread-1',
				},
			);
		});

		it('tracks a publish with the version and the capability counts', () => {
			mcpEventService.emit('mcp-server-published', {
				serverId: 'server-1',
				projectId: 'project-1',
				userId: 'user-1',
				versionNumber: 4,
				capabilityCount: 6,
				changedCapabilityCount: 2,
				firstPublish: false,
				source: 'ui',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_PUBLISHED_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					project_id: 'project-1',
					user_id: 'user-1',
					version_number: 4,
					capability_count: 6,
					changed_capability_count: 2,
					first_publish: false,
					source: 'ui',
					thread_id: undefined,
				},
			);
		});

		it('tracks the version a builder unpublished and the source of the action', () => {
			mcpEventService.emit('mcp-server-unpublished', {
				serverId: 'server-1',
				projectId: 'project-1',
				userId: 'user-1',
				versionNumber: 4,
				source: 'assistant',
				threadId: 'thread-1',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_UNPUBLISHED_CUSTOM_MCP_SERVER,
				{
					server_id: 'server-1',
					project_id: 'project-1',
					user_id: 'user-1',
					version_number: 4,
					source: 'assistant',
					thread_id: 'thread-1',
				},
			);
		});

		it('tracks a URL change with the server and the count of connections', () => {
			mcpEventService.emit('mcp-server-url-changed', {
				serverId: 'server-1',
				userId: 'user-1',
				connectionCount: 4,
				source: 'ui',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CHANGED_CUSTOM_MCP_SERVER_URL,
				{
					server_id: 'server-1',
					user_id: 'user-1',
					connection_count: 4,
					source: 'ui',
					thread_id: undefined,
				},
			);
		});

		it('tracks a failed builder action with server_id, tool_kind, and thread_id when present', () => {
			mcpEventService.emit('mcp-server-builder-action-failed', {
				action: 'add_tool',
				errorReason: 'conflict',
				errorName: 'McpServerToolNameTakenError',
				serverId: 'server-1',
				toolKind: 'workflow',
				userId: 'user-1',
				source: 'assistant',
				threadId: 'thread-1',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_SERVER_BUILDER_ACTION_FAILED,
				{
					action: 'add_tool',
					error_reason: 'conflict',
					error_name: 'McpServerToolNameTakenError',
					server_id: 'server-1',
					tool_kind: 'workflow',
					user_id: 'user-1',
					source: 'assistant',
					thread_id: 'thread-1',
				},
			);
		});

		it('tracks a failed create_server action without server_id, tool_kind, or thread_id', () => {
			mcpEventService.emit('mcp-server-builder-action-failed', {
				action: 'create_server',
				errorReason: 'conflict',
				errorName: 'McpServerUrlTakenError',
				userId: 'user-1',
				source: 'mcp',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.CUSTOM_MCP_SERVER_BUILDER_ACTION_FAILED,
				{
					action: 'create_server',
					error_reason: 'conflict',
					error_name: 'McpServerUrlTakenError',
					server_id: undefined,
					tool_kind: undefined,
					user_id: 'user-1',
					source: 'mcp',
					thread_id: undefined,
				},
			);
		});
	});

	describe('token exchange events', () => {
		const grantType = 'urn:ietf:params:oauth:grant-type:token-exchange';

		it('should track on `token-exchange-succeeded` event with how the user was resolved', () => {
			eventService.emit('token-exchange-succeeded', {
				subject: 'ext-sub-1',
				grantType,
				issuer: 'https://idp.example.com',
				clientIp: '127.0.0.1',
				userId: 'user-1',
				jitProvisioned: true,
				identityLinked: false,
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TOKEN_EXCHANGE.TOKEN_EXCHANGE_SUCCEEDED,
				{ user_id: 'user-1', jit_provisioned: true, identity_linked: false },
			);
		});

		it('should track on `token-exchange-failed` event with the reason only', () => {
			eventService.emit('token-exchange-failed', {
				subject: 'ext-sub-1',
				failureReason: 'token_replay',
				grantType,
				clientIp: '127.0.0.1',
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TOKEN_EXCHANGE.TOKEN_EXCHANGE_FAILED,
				{ reason: 'token_replay' },
			);
		});

		it('should track on `embed-login` event with how the user was resolved', () => {
			eventService.emit('embed-login', {
				subject: 'ext-sub-1',
				issuer: 'https://idp.example.com',
				kid: 'key-1',
				clientIp: '127.0.0.1',
				userId: 'user-1',
				jitProvisioned: false,
				identityLinked: true,
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TOKEN_EXCHANGE.EMBED_LOGIN_SUCCEEDED,
				{ user_id: 'user-1', jit_provisioned: false, identity_linked: true },
			);
		});

		it('should track on `embed-login-failed` event with the reason only', () => {
			eventService.emit('embed-login-failed', {
				failureReason: 'unknown_key',
				clientIp: '127.0.0.1',
			});

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.TOKEN_EXCHANGE.EMBED_LOGIN_FAILED,
				{ reason: 'unknown_key' },
			);
		});
	});
});

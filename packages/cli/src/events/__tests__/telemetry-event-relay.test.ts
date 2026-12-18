import type { NodeTypes } from '@/node-types';
import { mockInstance } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import {
	type CredentialsEntity,
	type CredentialsRepository,
	type IWorkflowDb,
	type ProjectRelationRepository,
	type SharedWorkflowRepository,
	type WorkflowEntity,
	type WorkflowRepository,
	GLOBAL_OWNER_ROLE,
} from '@n8n/db';
import { mock } from 'jest-mock-extended';
import { type BinaryDataConfig, InstanceSettings } from 'n8n-core';
import {
	createErrorExecutionData,
	type INode,
	type INodesGraphResult,
	type IRun,
	type IWorkflowBase,
	NodeApiError,
	TelemetryHelpers,
} from 'n8n-workflow';

import { N8N_VERSION } from '@/constants';
import { EventService } from '@/events/event.service';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { TelemetryEventRelay } from '@/events/relays/telemetry.event-relay';
import type { License } from '@/license';
import type { Telemetry } from '@/telemetry';

const flushPromises = async () => await new Promise((resolve) => setImmediate(resolve));

describe('TelemetryEventRelay', () => {
	const telemetry = mock<Telemetry>();
	const license = mock<License>();
	const globalConfig = mock<GlobalConfig>({
		deployment: {
			type: 'default',
		},
		userManagement: {
			emails: {
				mode: 'smtp',
			},
		},
		diagnostics: {
			enabled: true,
		},
		endpoints: {
			metrics: {
				enable: true,
				includeDefaultMetrics: true,
				includeApiEndpoints: false,
				includeCacheMetrics: false,
				includeMessageEventBusMetrics: false,
				includeQueueMetrics: false,
			},
		},
		logging: {
			level: 'info',
			outputs: ['console'],
		},
	});
	const binaryDataConfig = mock<BinaryDataConfig>({
		mode: 'default',
		availableModes: ['default', 'filesystem', 's3'],
	});
	const instanceSettings = mockInstance(InstanceSettings, { isDocker: false, n8nFolder: '/test' });
	const workflowRepository = mock<WorkflowRepository>();
	const nodeTypes = mock<NodeTypes>();
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	const projectRelationRepository = mock<ProjectRelationRepository>();
	const credentialsRepository = mock<CredentialsRepository>();
	const eventService = new EventService();

	let telemetryEventRelay: TelemetryEventRelay;

	beforeAll(async () => {
		telemetryEventRelay = new TelemetryEventRelay(
			eventService,
			telemetry,
			license,
			globalConfig,
			instanceSettings,
			binaryDataConfig,
			workflowRepository,
			nodeTypes,
			sharedWorkflowRepository,
			projectRelationRepository,
			credentialsRepository,
		);

		await telemetryEventRelay.init();
	});

	beforeEach(() => {
		jest.clearAllMocks();
		globalConfig.diagnostics.enabled = true;
	});

	describe('init', () => {
		it('with diagnostics enabled, should init telemetry and register listeners', async () => {
			globalConfig.diagnostics.enabled = true;
			const telemetryEventRelay = new TelemetryEventRelay(
				eventService,
				telemetry,
				license,
				globalConfig,
				instanceSettings,
				binaryDataConfig,
				workflowRepository,
				nodeTypes,
				sharedWorkflowRepository,
				projectRelationRepository,
				credentialsRepository,
			);
			// @ts-expect-error Private method
			const setupListenersSpy = jest.spyOn(telemetryEventRelay, 'setupListeners');

			await telemetryEventRelay.init();

			expect(telemetry.init).toHaveBeenCalled();
			expect(setupListenersSpy).toHaveBeenCalled();
		});

		it('with diagnostics disabled, should neither init telemetry nor register listeners', async () => {
			globalConfig.diagnostics.enabled = false;
			const telemetryEventRelay = new TelemetryEventRelay(
				eventService,
				telemetry,
				license,
				globalConfig,
				instanceSettings,
				binaryDataConfig,
				workflowRepository,
				nodeTypes,
				sharedWorkflowRepository,
				projectRelationRepository,
				credentialsRepository,
			);
			// @ts-expect-error Private method
			const setupListenersSpy = jest.spyOn(telemetryEventRelay, 'setupListeners');

			await telemetryEventRelay.init();

			expect(telemetry.init).not.toHaveBeenCalled();
			expect(setupListenersSpy).not.toHaveBeenCalled();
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

		it('should track on `source-control-user-started-pull-ui` event', () => {
			const event: RelayEventMap['source-control-user-started-pull-ui'] = {
				workflowUpdates: 5,
				workflowConflicts: 2,
				credConflicts: 1,
			};

			eventService.emit('source-control-user-started-pull-ui', event);

			expect(telemetry.track).toHaveBeenCalledWith('User started pull via UI', {
				workflow_updates: 5,
				workflow_conflicts: 2,
				cred_conflicts: 1,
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
			};

			eventService.emit('source-control-user-started-push-ui', event);

			expect(telemetry.track).toHaveBeenCalledWith('User started push via UI', {
				user_id: 'userId',
				workflows_eligible: 10,
				workflows_eligible_with_conflicts: 2,
				creds_eligible: 5,
				creds_eligible_with_conflicts: 1,
				variables_eligible: 3,
			});
		});

		it('should track on `source-control-user-finished-push-ui` event', () => {
			const event: RelayEventMap['source-control-user-finished-push-ui'] = {
				userId: 'userId',
				workflowsEligible: 10,
				workflowsPushed: 8,
				credsPushed: 5,
				variablesPushed: 3,
			};

			eventService.emit('source-control-user-finished-push-ui', event);

			expect(telemetry.track).toHaveBeenCalledWith('User finished push via UI', {
				user_id: 'userId',
				workflows_eligible: 10,
				workflows_pushed: 8,
				creds_pushed: 5,
				variables_pushed: 3,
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
		it('should track on `variable-created` event', () => {
			eventService.emit('variable-created', {});

			expect(telemetry.track).toHaveBeenCalledWith('User created variable', {});

			eventService.emit('variable-created', { projectId: 'projectId' });

			expect(telemetry.track).toHaveBeenCalledWith('User created variable', {
				project_id: 'projectId',
			});
		});

		it('should track on `variable-updated` event', () => {
			eventService.emit('variable-updated', {});

			expect(telemetry.track).toHaveBeenCalledWith('User updated variable', {});

			eventService.emit('variable-updated', { projectId: 'projectId' });

			expect(telemetry.track).toHaveBeenCalledWith('User updated variable', {
				project_id: 'projectId',
			});
		});
<<<<<<< HEAD
=======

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
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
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
	});

	describe('public API events', () => {
		it('should track on `public-api-invoked` event', () => {
			const event: RelayEventMap['public-api-invoked'] = {
				userId: 'user123',
				path: '/api/v1/workflows',
				method: 'GET',
				apiVersion: 'v1',
			};

			eventService.emit('public-api-invoked', event);

			expect(telemetry.track).toHaveBeenCalledWith('User invoked API', {
				user_id: 'user123',
				path: '/api/v1/workflows',
				method: 'GET',
				api_version: 'v1',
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
				publicApi: true,
			};

			eventService.emit('public-api-key-created', event);

			expect(telemetry.track).toHaveBeenCalledWith('API key created', {
				user_id: 'user123',
				public_api: true,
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
				publicApi: true,
			};

			eventService.emit('public-api-key-deleted', event);

			expect(telemetry.track).toHaveBeenCalledWith('API key deleted', {
				user_id: 'user123',
				public_api: true,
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
		it('should track on `credentials-created` event', () => {
			const event: RelayEventMap['credentials-created'] = {
				user: {
					id: 'user123',
					email: 'user@example.com',
					firstName: 'John',
					lastName: 'Doe',
					role: { slug: GLOBAL_OWNER_ROLE.slug },
				},
				credentialType: 'github',
				credentialId: 'cred123',
				publicApi: false,
				projectId: 'project123',
				projectType: 'personal',
			};

			eventService.emit('credentials-created', event);

			expect(telemetry.track).toHaveBeenCalledWith('User created credentials', {
				user_id: 'user123',
				credential_type: 'github',
				credential_id: 'cred123',
				project_id: 'project123',
				project_type: 'personal',
			});
		});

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
				credential_type: 'github',
				credential_id: 'cred123',
				user_id_sharer: 'user123',
				user_ids_sharees_added: ['user456', 'user789'],
				sharees_removed: 1,
			});
		});

		it('should track on `credentials-updated` event', () => {
			const event: RelayEventMap['credentials-updated'] = {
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

			eventService.emit('credentials-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User updated credentials', {
				user_id: 'user123',
				credential_type: 'github',
				credential_id: 'cred123',
			});
		});

		it('should track on `credentials-deleted` event', () => {
			const event: RelayEventMap['credentials-deleted'] = {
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
				credential_type: 'github',
				credential_id: 'cred123',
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
				workflow: mock<IWorkflowBase>({ id: 'workflow123', name: 'Test Workflow', nodes: [] }),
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
				is_manual: false,
				success: false,
				user_id: 'user123',
				version_cli: N8N_VERSION,
				workflow_id: 'workflow123',
			});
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
				workflow: mock<IWorkflowDb>({ id: 'workflow123', name: 'Test Workflow', nodes: [] }),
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

	describe('user events', () => {
		it('should track on `user-updated` event', () => {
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

			eventService.emit('user-updated', event);

			expect(telemetry.track).toHaveBeenCalledWith('User changed personal settings', {
				user_id: 'user123',
				fields_changed: ['firstName', 'lastName'],
			});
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

			expect(telemetry.track).toHaveBeenCalledWith('User signed up', {
				user_id: 'user123',
				user_type: 'email',
				was_disabled_ldap_user: false,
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
		it('should track on `server-started` event', async () => {
			const firstWorkflow = mock<WorkflowEntity>({ createdAt: new Date() });
			workflowRepository.findOne.mockResolvedValue(firstWorkflow);

			eventService.emit('server-started');

			await flushPromises();

			expect(telemetry.identify).toHaveBeenCalledWith(
				expect.objectContaining({
					version_cli: N8N_VERSION,
					metrics: {
						metrics_category_cache: false,
						metrics_category_default: true,
						metrics_category_logs: false,
						metrics_category_queue: false,
						metrics_category_routes: false,
						metrics_enabled: true,
					},
					n8n_binary_data_mode: 'default',
					n8n_deployment_type: 'default',
					saml_enabled: false,
					smtp_set_up: true,
					system_info: {
						is_docker: false,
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
			expect(telemetry.track).toHaveBeenCalledWith(
				'Instance started',
				expect.objectContaining({
					earliest_workflow_created: firstWorkflow.createdAt,
					metrics: {
						metrics_enabled: true,
						metrics_category_default: true,
						metrics_category_routes: false,
						metrics_category_cache: false,
						metrics_category_logs: false,
						metrics_category_queue: false,
					},
				}),
			);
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

		it('should track on `instance-owner-setup` event', () => {
			const event: RelayEventMap['instance-owner-setup'] = {
				userId: 'user123',
			};

			eventService.emit('instance-owner-setup', event);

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
			jest.clearAllMocks();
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
					type: 'n8n-nodes-base.start',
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
			const runData = mock<IRun>({
				finished: true,
				status: 'success',
				mode: 'manual',
				data: { resultData: {} },
			});

			const event: RelayEventMap['workflow-post-execute'] = {
				workflow: mockWorkflowBase,
				executionId: 'execution123',
				userId: 'user123',
				runData: runData as unknown as IRun,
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

			jest.spyOn(TelemetryHelpers, 'generateNodesGraph').mockImplementation(() => nodeGraph);

			jest
				.spyOn(TelemetryHelpers, 'getNodeTypeForName')
				.mockImplementation(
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

			jest.spyOn(TelemetryHelpers, 'generateNodesGraph').mockImplementation(() => nodeGraph);

			jest
				.spyOn(TelemetryHelpers, 'getNodeTypeForName')
				.mockImplementation(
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

			jest.spyOn(TelemetryHelpers, 'generateNodesGraph').mockImplementation(() => nodeGraph);

			jest
				.spyOn(TelemetryHelpers, 'getNodeTypeForName')
				.mockImplementation(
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

			jest.spyOn(TelemetryHelpers, 'generateNodesGraph').mockImplementation(() => nodeGraph);

			jest
				.spyOn(TelemetryHelpers, 'getNodeTypeForName')
				.mockImplementation(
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
								type: 'n8n-nodes-base.openAi',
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

			jest
				.spyOn(TelemetryHelpers, 'userInInstanceRanOutOfFreeAiCredits')
				.mockImplementation(() => true);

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
});

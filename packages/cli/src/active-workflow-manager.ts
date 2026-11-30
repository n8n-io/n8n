/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { Logger } from '@n8n/backend-common';
import { Publisher, WorkflowVersionedSettingsService } from '@n8n/backend-services';
import { WorkflowsConfig } from '@n8n/config';
import type { WorkflowEntity, WorkflowHistory, IWorkflowDb } from '@n8n/db';
import { WorkflowRepository } from '@n8n/db';
import {
	OnLeaderStepdown,
	OnLeaderTakeover,
	OnPubSubEvent,
	OnShutdown,
	PubSubCommandMap,
} from '@n8n/decorators';
import { Service } from '@n8n/di';
import { UnexpectedError, UserError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import chunk from 'lodash/chunk';
import {
	ActiveWorkflowTriggers,
	ErrorReporter,
	InstanceSettings,
	type IGetExecutePollFunctions,
	type IGetExecuteTriggerFunctions,
} from 'n8n-core';
import type {
	ExecutionError,
	INode,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
	WorkflowActivateMode,
	WorkflowExecuteMode,
	INodeType,
	WorkflowId,
} from 'n8n-workflow';
import {
	Workflow,
	WorkflowActivationError,
	WebhookPathTakenError,
	IsolateError,
	validateWorkflowHasTriggerLikeNode,
} from 'n8n-workflow';
import { strict } from 'node:assert';

import { ActivationErrorsService } from '@/activation-errors.service';
import {
	STARTING_NODES,
	TRIGGER_COUNT_EXCLUDED_NODES,
	WORKFLOW_REACTIVATE_INITIAL_TIMEOUT,
	WORKFLOW_REACTIVATE_MAX_TIMEOUT,
	WORKFLOW_REACTIVATE_STABLE_PERIOD,
} from '@/constants';
import { PublisherLookupError } from '@/errors/publisher-lookup.error';
import { TriggerCredentialAccessError } from '@/errors/trigger-credential-access.error';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { ExternalHooks } from '@/external-hooks';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import { NodeTypes } from '@/node-types';
import { enforceWorkflowPublishPolicy } from '@/policy/enforce-workflow-publish';
import type { PolicyActor } from '@/policy/policy-enforcement-backend';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { isPolicyRefusal } from '@/policy/policy-violation.error';
import { PollTriggerJobRegistrar } from '@/scheduling/poll-trigger-node/poll-trigger-job-registrar';
import type { ScheduleTriggerCollectionSession } from '@/scheduling/schedule-trigger-node/schedule-trigger-job-registrar';
import { ScheduleTriggerJobRegistrar } from '@/scheduling/schedule-trigger-node/schedule-trigger-job-registrar';
import { ActiveWorkflowsService } from '@/services/active-workflows.service';
import { OwnershipService } from '@/services/ownership.service';
import * as WebhookHelpers from '@/webhooks/webhook-helpers';
import { WebhookService } from '@/webhooks/webhook.service';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';
import { TriggerExecutionContextFactory } from '@/workflows/triggers/trigger-execution-context.factory';
import { getErrorDescription, getErrorNodeId } from '@/workflows/utils';
import { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';
import { WorkflowPushNotifier } from '@/workflows/workflow-push-notifier.service';
import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';
import { formatWorkflow } from '@/workflows/workflow.formatter';

interface QueuedActivation {
	activationMode: WorkflowActivateMode;
	lastTimeout: number;
	timeout: NodeJS.Timeout;
	workflowData: IWorkflowDb;
}

/**
 * The reason for an activation refusal that holds until someone changes the
 * policy, the workflow or the credential access, or `null` for any other error.
 * A retry cannot succeed, so a refusal gets no fault report, no error workflow
 * and no retry.
 */
function getPermanentRefusalReason(error: unknown): string | null {
	if (isPolicyRefusal(error)) return 'policy';
	if (error instanceof TriggerCredentialAccessError) return 'credential access';
	return null;
}

/** The wait before the last reactivation attempt, so a quick failure continues the backoff. */
interface RecentReactivation {
	lastTimeout: number;
	/** When the activation call returned. Unset while it still runs. */
	activatedAt?: number;
}

@Service()
export class ActiveWorkflowManager {
	private queuedActivations: Record<WorkflowId, QueuedActivation> = {};

	private readonly recentReactivations = new Map<WorkflowId, RecentReactivation>();

	constructor(
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly activeWorkflowTriggers: ActiveWorkflowTriggers,
		private readonly externalHooks: ExternalHooks,
		private readonly nodeTypes: NodeTypes,
		private readonly webhookService: WebhookService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly activationErrorsService: ActivationErrorsService,
		private readonly workflowStaticDataService: WorkflowStaticDataService,
		private readonly activeWorkflowsService: ActiveWorkflowsService,
		private readonly instanceSettings: InstanceSettings,
		private readonly publisher: Publisher,
		private readonly workflowsConfig: WorkflowsConfig,
		private readonly triggerExecutionContextFactory: TriggerExecutionContextFactory,
		private readonly eventBus: MessageEventBus,
		private readonly scheduleTriggerJobRegistrar: ScheduleTriggerJobRegistrar,
		private readonly pollTriggerJobRegistrar: PollTriggerJobRegistrar,
		private readonly workflowPushNotifier: WorkflowPushNotifier,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly ownershipService: OwnershipService,
		private readonly credentialsPermissionChecker: CredentialsPermissionChecker,
		private readonly workflowPublisherService: WorkflowPublisherService,
		private readonly workflowVersionedSettings: WorkflowVersionedSettingsService,
		private readonly leasedTriggerPolicy: LeasedTriggerPolicy,
	) {
		this.logger = this.logger.scoped(['workflow-activation']);
	}

	async init() {
		strict(
			this.instanceSettings.instanceRole !== 'unset',
			'Active workflow manager expects instance role to be set',
		);

		await this.addActiveWorkflows('init');

		await this.externalHooks.run('activeWorkflows.initialized');
	}

	async getAllWorkflowActivationErrors() {
		return await this.activationErrorsService.getAll();
	}

	/**
	 * Removes all the currently active workflows from memory.
	 */
	async removeAll() {
		let activeWorkflowIds: string[] = [];
		this.logger.debug('Call to remove all active workflows received (removeAll)');

		activeWorkflowIds.push(...this.activeWorkflowTriggers.allActiveWorkflows());

		const activeWorkflows = await this.activeWorkflowsService.getAllActiveIdsInStorage();
		activeWorkflowIds = [...activeWorkflowIds, ...activeWorkflows];
		// Make sure IDs are unique
		activeWorkflowIds = Array.from(new Set(activeWorkflowIds));

		const removePromises = [];
		for (const workflowId of activeWorkflowIds) {
			removePromises.push(this.remove(workflowId));
		}

		await Promise.all(removePromises);
	}

	/**
	 * Returns the ids of the currently active workflows from memory.
	 */
	allActiveInMemory() {
		return this.activeWorkflowTriggers.allActiveWorkflows();
	}

	/**
	 * Register workflow-defined webhooks in the `workflow_entity` table.
	 */
	async addWebhooks(
		workflow: Workflow,
		additionalData: IWorkflowExecuteAdditionalData,
		mode: WorkflowExecuteMode,
		activation: WorkflowActivateMode,
		nodeIds?: Set<string>,
	) {
		let webhooks = WebhookHelpers.getWorkflowWebhooks(workflow, additionalData, undefined, true);

		if (nodeIds) {
			webhooks = webhooks.filter((webhookData) =>
				nodeIds.has(workflow.getNode(webhookData.node)?.id ?? ''),
			);
		}

		if (webhooks.length === 0) return false;

		for (const webhookData of webhooks) {
			const node = workflow.getNode(webhookData.node) as INode;
			node.name = webhookData.node;

			const webhook = this.webhookService.createWebhook(
				{
					workflowId: webhookData.workflowId,
					webhookPath: webhookData.path,
					node: node.name,
					method: webhookData.httpMethod,
				},
				node.webhookId,
			);

			try {
				// `storeWebhook` registers the webhook atomically on the
				// (webhookPath, method) primary key and rejects a path already owned
				// by another workflow. The `catch` below still cleans up any webhooks
				// already registered for this workflow if a later step fails.
				await this.webhookService.storeWebhook(webhook);
				await this.webhookService.createWebhookIfNotExists(workflow, webhookData, mode, activation);
			} catch (error) {
				if (
					['init', 'leadershipChange'].includes(activation) &&
					error.name === 'QueryFailedError'
				) {
					// n8n does not remove the registered webhooks on exit.
					// This means that further initializations will always fail
					// when inserting to database. This is why we ignore this error
					// as it's expected to happen.

					continue;
				}

				try {
					await this.clearWebhooks(workflow.id);
				} catch (error1) {
					this.errorReporter.error(error1);
					this.logger.error(
						`Could not remove webhooks of workflow "${workflow.id}" because of error: "${error1.message}"`,
					);
				}

				// if it's a workflow from the insert
				// TODO check if there is standard error code for duplicate key violation that works
				// with all databases
				if (error instanceof Error && error.name === 'QueryFailedError') {
					error = new WebhookPathTakenError(webhook.node, error);
				} else if (error.detail) {
					// it's a error running the webhook methods (checkExists, create)
					// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
					error.message = error.detail;
				}

				throw error;
			}
		}

		await this.workflowStaticDataService.saveStaticData(workflow);

		this.logger.debug(`Added webhooks for workflow "${workflow.name}" (ID ${workflow.id})`, {
			workflowId: workflow.id,
		});

		return true;
	}

	/**
	 * Remove all webhooks of a workflow from the database, and
	 * deregister those webhooks from external services.
	 */
	async clearWebhooks(workflowId: WorkflowId) {
		const workflowData = await this.workflowRepository.findOne({
			where: { id: workflowId },
			relations: { activeVersion: true },
		});

		if (workflowData === null) {
			throw new UnexpectedError('Could not find workflow', { extra: { workflowId } });
		}

		if (!workflowData.activeVersion) {
			throw new UnexpectedError('Active version not found for workflow', {
				extra: { workflowId },
			});
		}

		const { nodes, connections } = workflowData.activeVersion;

		const workflow = new Workflow({
			id: workflowId,
			name: workflowData.name,
			nodes,
			connections,
			active: true,
			nodeTypes: this.nodeTypes,
			staticData: workflowData.staticData,
			settings: workflowData.settings,
		});

		const additionalData = await WorkflowExecuteAdditionalData.getBase({
			workflowId: workflow.id,
			workflowSettings: workflowData.settings,
		});

		await this.deregisterWebhooks(workflow, additionalData);

		await this.webhookService.deleteWorkflowWebhooks(workflowId);
	}

	/**
	 * Deregisters a workflow's webhooks from external services and persists any
	 * resulting static data. When `nodeIds` is given, only the webhooks of those
	 * nodes are deregistered. Returns the names of the nodes whose webhooks were
	 * deregistered.
	 */
	private async deregisterWebhooks(
		workflow: Workflow,
		additionalData: IWorkflowExecuteAdditionalData,
		nodeIds?: Set<string>,
	) {
		const removedNodeNames: string[] = [];

		await workflow.expression.acquireIsolate();
		try {
			const webhooks = WebhookHelpers.getWorkflowWebhooks(
				workflow,
				additionalData,
				undefined,
				true,
			);

			for (const webhookData of webhooks) {
				if (nodeIds && !nodeIds.has(workflow.getNode(webhookData.node)?.id ?? '')) {
					continue;
				}
				await this.webhookService.deleteWebhook(workflow, webhookData, 'internal', 'update');
				removedNodeNames.push(webhookData.node);
			}
		} finally {
			await workflow.expression.releaseIsolate();
		}

		await this.workflowStaticDataService.saveStaticData(workflow);

		return removedNodeNames;
	}

	/**
	 * Return poll function which gets the global functions from n8n-core
	 * and overwrites the emit to be able to start it in subprocess
	 */
	getExecutePollFunctions(
		workflowData: IWorkflowDb,
		additionalData: IWorkflowExecuteAdditionalData,
		mode: WorkflowExecuteMode,
		activation: WorkflowActivateMode,
		resolveWorkflowData: () => Promise<IWorkflowBase>,
	): IGetExecutePollFunctions {
		return this.triggerExecutionContextFactory.getExecutePollFunctions(
			workflowData,
			additionalData,
			mode,
			activation,
			resolveWorkflowData,
		);
	}

	/**
	 * Return trigger function which gets the global functions from n8n-core
	 * and overwrites the emit to be able to start it in subprocess
	 */
	getExecuteTriggerFunctions(
		workflowData: IWorkflowDb,
		additionalData: IWorkflowExecuteAdditionalData,
		mode: WorkflowExecuteMode,
		activation: WorkflowActivateMode,
		resolveWorkflowData: () => Promise<IWorkflowBase>,
		scheduleCollectionSession: ScheduleTriggerCollectionSession,
	): IGetExecuteTriggerFunctions {
		return this.triggerExecutionContextFactory.getExecuteTriggerFunctions(
			workflowData,
			additionalData,
			mode,
			activation,
			resolveWorkflowData,
			({
				error,
				node,
				workflowData: failedWorkflowData,
				mode: failureMode,
				activation: failureActivation,
			}) => {
				this.logger.info(
					`The trigger node "${node.name}" of workflow "${failedWorkflowData.name}" failed with the error: "${error.message}". Will try to reactivate.`,
					{
						nodeName: node.name,
						workflowId: failedWorkflowData.id,
						workflowName: failedWorkflowData.name,
					},
				);
				void this.activeWorkflowTriggers.remove(failedWorkflowData.id);
				void this.activationErrorsService.register(failedWorkflowData.id, error.message);
				const activationError = new WorkflowActivationError(
					`The workflow was deactivated because its trigger node "${node.name}" failed`,
					{ cause: error, node },
				);
				this.executeErrorWorkflow(activationError, failedWorkflowData, failureMode);
				this.addQueuedWorkflowActivation(failureActivation, failedWorkflowData as WorkflowEntity);
			},
			scheduleCollectionSession,
		);
	}

	executeErrorWorkflow(
		error: ExecutionError,
		workflowData: IWorkflowBase,
		mode: WorkflowExecuteMode,
	): void {
		this.triggerExecutionContextFactory.executeErrorWorkflow(error, workflowData, mode);
	}

	private isActivationInProgress = false;

	/**
	 * Register as active in memory all workflows stored as `active`,
	 * only on instance init or (in multi-main setup) on leadership change.
	 */
	async addActiveWorkflows(activationMode: 'init' | 'leadershipChange') {
		if (this.isActivationInProgress) {
			this.logger.debug(`Skipping activation - already in progress for mode: ${activationMode}`);
			return;
		}

		this.isActivationInProgress = true;
		try {
			const dbWorkflowIds = await this.workflowRepository.getAllActiveIds();

			if (dbWorkflowIds.length === 0) return;

			if (this.instanceSettings.isLeader) {
				this.logger.info('Start Active Workflows:');
			}

			const batches = chunk(dbWorkflowIds, this.workflowsConfig.activationBatchSize);

			for (const batch of batches) {
				const activationPromises = batch.map(async (dbWorkflowId) => {
					await this.activateWorkflow(dbWorkflowId, activationMode);
				});

				await Promise.all(activationPromises);
			}

			this.logger.debug('Finished activating all workflows');
		} finally {
			this.isActivationInProgress = false;
		}
	}

	private async activateWorkflow(
		workflowId: WorkflowId,
		activationMode: 'init' | 'leadershipChange',
	) {
		const dbWorkflow = await this.workflowRepository.findById(workflowId);
		if (!dbWorkflow) return;

		// With the default batch size of 1, this is the last line before a crash during registration
		this.logger.info(`Activating workflow ${formatWorkflow(dbWorkflow)}`, {
			workflowName: dbWorkflow.name,
			workflowId: dbWorkflow.id,
		});

		try {
			const added = await this.add(dbWorkflow.id, activationMode, dbWorkflow, {
				shouldPublish: false,
			});

			if (added.webhooks || added.triggersAndPollers) {
				this.logger.info(`Activated workflow ${formatWorkflow(dbWorkflow)}`, {
					workflowName: dbWorkflow.name,
					workflowId: dbWorkflow.id,
				});

				void this.eventBus.sendAuditEvent({
					eventName: 'n8n.audit.workflow.activated',
					payload: {
						workflowId: dbWorkflow.id,
						workflowName: dbWorkflow.name,
						activeVersionId: dbWorkflow.activeVersionId,
						activationMode,
					},
				});
			}
		} catch (error) {
			// An expected refusal: no fault report, no error workflow and no retry,
			// or every restart alerts.
			const refusalReason = getPermanentRefusalReason(error);
			if (refusalReason) {
				this.logger.warn(
					`Publication of ${formatWorkflow(dbWorkflow)} blocked by ${refusalReason}`,
					{ workflowId: dbWorkflow.id },
				);

				return;
			}

			this.errorReporter.error(error);
			this.logger.error(
				`Issue on initial workflow activation try of ${formatWorkflow(dbWorkflow)} (startup)`,
				{
					error,
					workflowName: dbWorkflow.name,
					workflowId: dbWorkflow.id,
				},
			);

			if (!dbWorkflow.activeVersion) {
				throw new UnexpectedError('Active version not found for workflow', {
					extra: { workflowId: dbWorkflow.id },
				});
			}

			const { nodes, connections } = dbWorkflow.activeVersion;
			const workflowForError = { ...dbWorkflow, nodes, connections };

			// eslint-disable-next-line @typescript-eslint/no-unsafe-argument
			this.executeErrorWorkflow(error, workflowForError, 'internal');

			// do not keep trying to activate on authorization error
			// eslint-disable-next-line @typescript-eslint/no-unsafe-call
			if (error.message.includes('Authorization')) return;

			this.addQueuedWorkflowActivation('init', dbWorkflow);
		}
	}

	async clearAllActivationErrors() {
		this.logger.debug('Clearing all activation errors');

		await this.activationErrorsService.clearAll();
	}

	@OnLeaderTakeover()
	async addAllNonWebhookTriggerWorkflows() {
		// Feature flag whether the activation is handled via outbox
		if (this.workflowsConfig.useWorkflowPublicationService) return;

		await this.addActiveWorkflows('leadershipChange');
	}

	@OnLeaderStepdown()
	@OnShutdown()
	async removeAllNonWebhookTriggerWorkflows() {
		// Feature flag whether the activation is handled via outbox
		if (this.workflowsConfig.useWorkflowPublicationService) return;

		this.removeAllQueuedWorkflowActivations();
		await this.activeWorkflowTriggers.removeAllNonWebhookTriggerWorkflows();
	}

	/**
	 * Register a workflow as active.
	 *
	 * An activatable workflow may start from:
	 *
	 * - A webhook trigger, invoked by an HTTP request.
	 * - A poll trigger, which regularly checks an external service.
	 * - An active trigger, which keeps a listener or persistent connection open.
	 * - A schedule trigger, which registers its own crons.
	 *
	 * Note that despite the name, most "trigger" nodes are actually webhook-based
	 * and so qualify as webhook triggers, e.g. Stripe Trigger.
	 *
	 * Active triggers, poll triggers, and schedule triggers are registered as
	 * active in memory at `ActiveWorkflowTriggers`, but webhook triggers are registered
	 * by being entered in the `webhook_entity` table, since webhooks do not
	 * require continuous execution.
	 *
	 * Returns whether this operation added webhooks and/or non-webhook triggers.
	 */
	async add(
		workflowId: WorkflowId,
		activationMode: WorkflowActivateMode,
		existingWorkflow?: WorkflowEntity,
		{
			shouldPublish = true,
			actor = { kind: 'system', reason: 'activation' },
			credentialsCheckedVersionId,
			publisherId,
		}: {
			shouldPublish?: boolean;
			actor?: PolicyActor;
			/** The version whose trigger credentials the caller already checked. */
			credentialsCheckedVersionId?: string;
			/** The user this activation records as publisher, when the record is not written yet. */
			publisherId?: string;
		} = {},
	) {
		const added = { webhooks: false, triggersAndPollers: false };

		const dbWorkflow = existingWorkflow ?? (await this.workflowRepository.findById(workflowId));

		if (!dbWorkflow) {
			throw new WorkflowActivationError(`Failed to find workflow with ID "${workflowId}"`, {
				level: 'warning',
			});
		}

		if (dbWorkflow.isArchived) {
			this.logger.debug('Cannot publish archived Workflow', { workflowId: dbWorkflow.id });
			return added;
		}

		let workflow: Workflow;

		const shouldAddWebhooks = this.shouldAddWebhooks(activationMode);
		const shouldAddNonWebhookTriggers = this.shouldAddNonWebhookTriggers();

		try {
			if (['init', 'leadershipChange'].includes(activationMode) && !dbWorkflow.activeVersion) {
				this.logger.debug(
					`Skipping workflow ${formatWorkflow(dbWorkflow)} as it is no longer active`,
					{ workflowId: dbWorkflow.id },
				);

				return added;
			}

			// Get workflow data from the active version
			if (!dbWorkflow.activeVersion) {
				throw new UnexpectedError('Active version not found for workflow', {
					extra: { workflowId: dbWorkflow.id },
				});
			}

			const { nodes, connections } = dbWorkflow.activeVersion;

			dbWorkflow.nodes = nodes;
			dbWorkflow.connections = connections;
			// The in-memory runs of the legacy path read these settings, so they take the
			// version-scoped settings of the active version, such as its engine.
			dbWorkflow.settings = this.workflowVersionedSettings.forPublishedRun(
				dbWorkflow.settings,
				dbWorkflow.activeVersion,
			);

			// Trigger and poller nodes run code at registration, so this gates startup
			// and leadership change too, not just the activate button.
			await enforceWorkflowPublishPolicy(
				this.policyEnforcementService,
				this.ownershipService,
				{ id: dbWorkflow.id, name: dbWorkflow.name, nodes },
				actor,
			);

			// Another version can be active by the time a forwarded command arrives, so
			// only the version that the sending main checked skips the check.
			if (credentialsCheckedVersionId !== dbWorkflow.activeVersion.versionId) {
				await this.checkTriggerCredentialAccess(
					dbWorkflow.id,
					dbWorkflow.activeVersion,
					publisherId,
				);
			}

			// This check answers the caller. The leader checks again as `system` before it
			// registers, so a check that depends on the actor can still refuse there.
			if (this.instanceSettings.isMultiMain && shouldPublish) {
				void this.publisher.publishCommand({
					command: 'add-webhooks-triggers-and-pollers',
					payload: {
						workflowId,
						activeVersionId: dbWorkflow.activeVersion.versionId,
						activationMode,
					},
				});

				return added;
			}

			workflow = new Workflow({
				id: dbWorkflow.id,
				name: dbWorkflow.name,
				nodes,
				connections,
				active: true,
				nodeTypes: this.nodeTypes,
				staticData: dbWorkflow.staticData,
				settings: dbWorkflow.settings,
			});

			const validation = validateWorkflowHasTriggerLikeNode(
				workflow.nodes,
				this.nodeTypes,
				STARTING_NODES,
			);

			if (!validation.isValid) {
				throw new WorkflowActivationError(
					`Workflow ${formatWorkflow(dbWorkflow)} has no node to start the workflow - at least one active trigger, poll trigger, webhook trigger, or schedule trigger node is required`,
					{ level: 'warning' },
				);
			}

			// Carries no user: a registration outlives any number of republishes, so
			// the publishing user is resolved at emit instead, next to the fresh
			// workflow data the run actually uses.
			const additionalData = await WorkflowExecuteAdditionalData.getBase({
				workflowId: workflow.id,
				workflowSettings: dbWorkflow.settings,
			});

			let triggerCount = 0;
			await workflow.expression.acquireIsolate();
			try {
				if (shouldAddWebhooks) {
					added.webhooks = await this.addWebhooks(
						workflow,
						additionalData,
						'trigger',
						activationMode,
					);
				}

				// When the flag is on, non-webhook trigger emit callbacks re-read the
				// published version from the DB so they pick up updates without deactivate/reactivate.
				// When the flag is off, they use the in-memory workflowData (same as before).
				//
				// Note: we intentionally load the latest published version when the trigger
				// fires so all triggers are updated at the same time without any downtime.
				// The workflow publication service is responsible for ensuring that
				// removed/disabled triggers in a new workflow version are deactivated before
				// updating the published version.
				const resolveWorkflowData = this.workflowsConfig.useWorkflowPublicationService
					? async () =>
							await this.triggerExecutionContextFactory.loadPublishedWorkflowData(dbWorkflow.id)
					: async () => dbWorkflow as IWorkflowBase;

				if (shouldAddNonWebhookTriggers) {
					added.triggersAndPollers = await this.addNonWebhookTriggers(dbWorkflow, workflow, {
						activationMode,
						executionMode: 'trigger',
						additionalData,
						resolveWorkflowData,
					});
				}

				triggerCount = this.countTriggers(workflow, additionalData);
			} finally {
				await workflow.expression.releaseIsolate();
			}

			// Workflow got now successfully activated so make sure nothing is left in the queue
			this.removeQueuedWorkflowActivation(workflowId);

			await this.activationErrorsService.deregister(workflowId);

			await this.workflowRepository.updateWorkflowTriggerCount(workflow.id, triggerCount);
		} catch (e) {
			const error = e instanceof Error ? e : new Error(`${e}`);
			await this.activationErrorsService.register(workflowId, error.message);

			throw e;
		}

		// If for example webhooks get created it sometimes has to save the
		// id of them in the static data. So make sure that data gets persisted.
		await this.workflowStaticDataService.saveStaticData(workflow);

		return added;
	}

	@OnPubSubEvent('display-workflow-activation', { instanceType: 'main' })
	async handleDisplayWorkflowActivation({
		workflowId,
		activeVersionId,
	}: PubSubCommandMap['display-workflow-activation']) {
		await this.workflowPushNotifier.notify(workflowId, {
			type: 'workflowActivated',
			data: { workflowId, activeVersionId },
		});
	}

	@OnPubSubEvent('display-workflow-deactivation', { instanceType: 'main' })
	async handleDisplayWorkflowDeactivation({ workflowId }: { workflowId: string }) {
		await this.workflowPushNotifier.notify(workflowId, {
			type: 'workflowDeactivated',
			data: { workflowId },
		});
	}

	@OnPubSubEvent('display-workflow-activation-error', { instanceType: 'main' })
	async handleDisplayWorkflowActivationError({
		workflowId,
		errorMessage,
		errorDescription,
		nodeId,
	}: {
		workflowId: string;
		errorMessage: string;
		errorDescription?: string;
		nodeId?: string;
	}) {
		await this.workflowPushNotifier.notify(workflowId, {
			type: 'workflowFailedToActivate',
			data: { workflowId, errorMessage, errorDescription, nodeId },
		});
	}

	/**
	 * Checks the nodes of the active version as the user its runs act as: the
	 * version's publisher. The actor is not used, because a user who only moves
	 * the workflow does not become its publisher. All nodes, not only triggers:
	 * a trigger can load its sub-nodes, with their credentials, in the webhook phase.
	 */
	private async checkTriggerCredentialAccess(
		workflowId: WorkflowId,
		activeVersion: WorkflowHistory,
		publisherId: string | undefined,
	) {
		let actingUserId = publisherId;
		if (actingUserId === undefined) {
			try {
				actingUserId = await this.workflowPublisherService.findPublisherUserIdForAccessCheck(
					workflowId,
					activeVersion.versionId,
				);
			} catch (error) {
				throw new PublisherLookupError(workflowId, error);
			}
		}

		try {
			await this.credentialsPermissionChecker.check(workflowId, activeVersion.nodes, actingUserId);
		} catch (error) {
			if (error instanceof UserError) throw new TriggerCredentialAccessError(error);
			throw error;
		}
	}

	@OnPubSubEvent('add-webhooks-triggers-and-pollers', {
		instanceType: 'main',
		instanceRole: 'leader',
	})
	async handleAddWebhooksAndNonWebhookTriggers({
		workflowId,
		activeVersionId,
		activationMode,
	}: PubSubCommandMap['add-webhooks-triggers-and-pollers']) {
		try {
			await this.add(workflowId, activationMode, undefined, {
				shouldPublish: false, // prevent leader from re-publishing message.
				// The sending main checked this version as the acting user. The leader cannot
				// repeat it: the publish record that names that user can be written later.
				credentialsCheckedVersionId: activeVersionId,
			});
		} catch (e) {
			const error = ensureError(e);
			const { message } = error;
			const nodeId = getErrorNodeId(e);
			const errorDescription = getErrorDescription(e);

			// Both are transient, so the workflow stays published and the activation is retried.
			if (error instanceof IsolateError || error instanceof PublisherLookupError) {
				this.logger.warn(
					`Transient error activating workflow "${workflowId}", queuing for retry: "${message}"`,
					{ workflowId },
				);

				const dbWorkflow = await this.workflowRepository.findById(workflowId);
				if (dbWorkflow) this.addQueuedWorkflowActivation(activationMode, dbWorkflow);

				return;
			}

			// A policy refusal happens before anything is registered, so there is
			// nothing to tear down — and unpublishing is not this path's call to make.
			if (!isPolicyRefusal(error)) {
				const dbWorkflow = await this.workflowRepository.findById(workflowId);

				// Activation may have failed partway with triggers already registered,
				// in memory and as durable jobs. Tear them down before the
				// deactivation below so the active version is still resolvable, or
				// they keep firing a workflow marked inactive. Each teardown is caught
				// on its own so a webhook failure never skips the durable-job cleanup.
				// A credential refusal happens before registration: skip the teardown,
				// because it calls the trigger nodes with the refused credentials.
				if (!(error instanceof TriggerCredentialAccessError)) {
					try {
						await this.clearWebhooks(workflowId);
					} catch (cleanupError) {
						this.logger.error(`Failed to remove webhooks of workflow "${workflowId}"`, {
							workflowId,
							error: ensureError(cleanupError),
						});
					}

					try {
						await this.removeNonWebhookTriggers(workflowId);
					} catch (cleanupError) {
						this.logger.error(`Failed to remove triggers of workflow "${workflowId}"`, {
							workflowId,
							error: ensureError(cleanupError),
						});
					}
				}

				// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column in sync with publication state.
				await this.workflowRepository.update(workflowId, { active: false, activeVersionId: null });

				// A user may have unpublished it before this command arrived.
				if (dbWorkflow?.activeVersionId) {
					void this.eventBus.sendAuditEvent({
						eventName: 'n8n.audit.workflow.deactivated',
						payload: {
							workflowId,
							workflowName: dbWorkflow.name,
							deactivatedVersionId: dbWorkflow.activeVersionId,
							activationMode,
							reason: error.name,
						},
					});
				}
			}

			await this.workflowPushNotifier.notify(workflowId, {
				type: 'workflowFailedToActivate',
				data: { workflowId, errorMessage: message, nodeId, errorDescription },
			});

			await this.publisher.publishCommand({
				command: 'display-workflow-activation-error',
				payload: { workflowId, errorMessage: message, nodeId, errorDescription },
			}); // instruct followers to show activation error in UI

			return;
		}

		// Activation already succeeded above; notifying about it happens
		// outside the try/catch so it can't be mistaken for an activation failure.
		await this.workflowPushNotifier.notify(workflowId, {
			type: 'workflowActivated',
			data: { workflowId, activeVersionId },
		});

		// Not awaited: a relay failure must not fail this pubsub handler.
		void this.publisher
			.publishCommand({
				command: 'display-workflow-activation',
				payload: { workflowId, activeVersionId },
			}) // instruct followers to show activation in UI
			.catch((error) => this.errorReporter.error(ensureError(error), { shouldBeLogged: true }));
	}

	/**
	 * Count all triggers in the workflow, excluding Manual Trigger and other n8n-internal triggers.
	 */
	private countTriggers(workflow: Workflow, additionalData: IWorkflowExecuteAdditionalData) {
		const triggerFilter = (nodeType: INodeType) =>
			!!nodeType.trigger &&
			!nodeType.description.name.includes('manualTrigger') &&
			!TRIGGER_COUNT_EXCLUDED_NODES.some((x) => x.endsWith(nodeType.description.name));

		// Retrieve unique webhooks as some nodes have multiple webhooks
		const workflowWebhooks = WebhookHelpers.getWorkflowWebhooks(
			workflow,
			additionalData,
			undefined,
			true,
		);

		const uniqueWebhooks = workflowWebhooks.reduce<Set<string>>((acc, webhook) => {
			acc.add(webhook.node);
			return acc;
		}, new Set());

		return (
			workflow.queryNodes(triggerFilter).length +
			workflow.getPollNodes().length +
			uniqueWebhooks.size
		);
	}

	/**
	 * Add a workflow to the activation queue.
	 * Meaning it will keep on trying to activate it in regular
	 * amounts indefinitely.
	 */
	private addQueuedWorkflowActivation(
		activationMode: WorkflowActivateMode,
		workflowData: WorkflowEntity,
	) {
		const workflowId = workflowData.id;
		const workflowName = workflowData.name;
		const own: { activation?: QueuedActivation } = {};

		const retryFunction = async () => {
			this.logger.info(`Try to activate workflow "${workflowName}" (${workflowId})`, {
				workflowId,
				workflowName,
			});
			const attempt: RecentReactivation = {
				lastTimeout: own.activation?.lastTimeout ?? WORKFLOW_REACTIVATE_INITIAL_TIMEOUT,
			};
			this.recentReactivations.set(workflowId, attempt);
			try {
				await this.add(workflowId, activationMode, workflowData, { shouldPublish: false });
			} catch (error) {
				// An expected refusal: no fault report, and leave the queue rather than
				// retrying forever.
				const refusalReason = getPermanentRefusalReason(error);
				if (refusalReason) {
					this.logger.warn(`Publication of workflow "${workflowId}" blocked by ${refusalReason}`, {
						workflowId,
					});

					// Only our own entry: a newer failure may have replaced it since.
					if (this.queuedActivations[workflowId] === own.activation) {
						this.removeQueuedWorkflowActivation(workflowId);
					}
					if (this.recentReactivations.get(workflowId) === attempt) {
						this.recentReactivations.delete(workflowId);
					}

					return;
				}

				this.errorReporter.error(error);

				const queuedActivation = this.queuedActivations[workflowId];
				if (!queuedActivation) {
					return;
				}

				let lastTimeout = queuedActivation.lastTimeout;
				if (!(error instanceof IsolateError) && lastTimeout < WORKFLOW_REACTIVATE_MAX_TIMEOUT) {
					lastTimeout = Math.min(lastTimeout * 2, WORKFLOW_REACTIVATE_MAX_TIMEOUT);
				}

				this.logger.info(
					`Activation of workflow "${workflowName}" (${workflowId}) did fail with error: "${
						error.message as string
					}" | retry in ${Math.floor(lastTimeout / 1000)} seconds`,
					{
						error,
						workflowId,
						workflowName,
					},
				);

				queuedActivation.lastTimeout = lastTimeout;
				queuedActivation.timeout = setTimeout(retryFunction, lastTimeout);
				return;
			}
			if (this.recentReactivations.get(workflowId) === attempt) attempt.activatedAt = Date.now();
			this.logger.info(`Activation of workflow "${workflowName}" (${workflowId}) was successful!`, {
				workflowId,
				workflowName,
			});
		};

		// Just to be sure that there is not chance that for any reason
		// multiple run in parallel
		this.removeQueuedWorkflowActivation(workflowId);

		const initialTimeout = this.getReactivationTimeout(workflowId);
		own.activation = {
			activationMode,
			lastTimeout: initialTimeout,
			timeout: setTimeout(retryFunction, initialTimeout),
			workflowData,
		};
		this.queuedActivations[workflowId] = own.activation;
	}

	/**
	 * A trigger that fails again soon after a successful reactivation continues the backoff
	 * instead of starting over, or a trigger that dies right after it connects is retried
	 * every second without end. The backoff starts over once the trigger has stayed up for
	 * `WORKFLOW_REACTIVATE_STABLE_PERIOD` after its activation call returned.
	 */
	private getReactivationTimeout(workflowId: WorkflowId) {
		const recent = this.recentReactivations.get(workflowId);
		if (!recent) return WORKFLOW_REACTIVATE_INITIAL_TIMEOUT;

		const { activatedAt } = recent;
		if (activatedAt !== undefined && Date.now() - activatedAt > WORKFLOW_REACTIVATE_STABLE_PERIOD) {
			this.recentReactivations.delete(workflowId);
			return WORKFLOW_REACTIVATE_INITIAL_TIMEOUT;
		}

		return Math.min(recent.lastTimeout * 2, WORKFLOW_REACTIVATE_MAX_TIMEOUT);
	}

	/**
	 * Remove a workflow from the activation queue
	 */
	private removeQueuedWorkflowActivation(workflowId: WorkflowId) {
		if (this.queuedActivations[workflowId]) {
			clearTimeout(this.queuedActivations[workflowId].timeout);
			delete this.queuedActivations[workflowId];
		}
	}

	/**
	 * Remove all workflows from the activation queue
	 */
	removeAllQueuedWorkflowActivations() {
		for (const workflowId in this.queuedActivations) {
			this.removeQueuedWorkflowActivation(workflowId);
		}
		this.recentReactivations.clear();
	}

	/**
	 * Makes a workflow inactive
	 *
	 * @param {string} workflowId The id of the workflow to deactivate
	 */
	// TODO: this should happen in a transaction
	// maybe, see: https://github.com/n8n-io/n8n/pull/8904#discussion_r1530150510
	async remove(workflowId: WorkflowId) {
		if (this.instanceSettings.isMultiMain) {
			try {
				await this.clearWebhooks(workflowId);
			} catch (error) {
				this.errorReporter.error(error);
				this.logger.error(
					`Could not remove webhooks of workflow "${workflowId}" because of error: "${error.message}"`,
				);
			}

			// Drop the durable jobs here rather than leaving it to the fire-and-forget
			// command below: they are DB state, so removal is leader-independent, and a
			// lost command would otherwise leak them, firing an inactive workflow.
			await this.removeDurableJobs(workflowId);

			void this.publisher.publishCommand({
				command: 'remove-triggers-and-pollers',
				payload: { workflowId },
			});

			return;
		}

		try {
			await this.clearWebhooks(workflowId);
		} catch (error) {
			this.errorReporter.error(error);
			this.logger.error(
				`Could not remove webhooks of workflow "${workflowId}" because of error: "${error.message}"`,
			);
		}

		await this.activationErrorsService.deregister(workflowId);

		if (this.queuedActivations[workflowId] !== undefined) {
			this.removeQueuedWorkflowActivation(workflowId);
		}
		this.recentReactivations.delete(workflowId);

		// If it is active in memory, it is a non-webhook trigger workflow.
		await this.removeNonWebhookTriggers(workflowId);
	}

	@OnPubSubEvent('remove-triggers-and-pollers', { instanceType: 'main', instanceRole: 'leader' })
	async handleRemoveNonWebhookTriggers({
		workflowId,
	}: PubSubCommandMap['remove-triggers-and-pollers']) {
		await this.removeActivationError(workflowId);
		this.recentReactivations.delete(workflowId);
		await this.removeNonWebhookTriggers(workflowId);

		await this.workflowPushNotifier.notify(workflowId, {
			type: 'workflowDeactivated',
			data: { workflowId },
		});

		// instruct followers to show workflow deactivation in UI
		await this.publisher.publishCommand({
			command: 'display-workflow-deactivation',
			payload: { workflowId },
		});
	}

	/**
	 * Remove a workflow's durable jobs. The registrars run independently so a
	 * failure in one cannot skip the other and leak its jobs.
	 */
	private async removeDurableJobs(workflowId: WorkflowId) {
		const results = await Promise.allSettled([
			this.scheduleTriggerJobRegistrar.removeWorkflow(workflowId),
			this.pollTriggerJobRegistrar.removeWorkflow(workflowId),
		]);

		for (const result of results) {
			if (result.status === 'rejected') {
				this.errorReporter.error(result.reason);
				this.logger.error(
					`Could not remove durable jobs of workflow "${workflowId}" because of error: "${ensureError(result.reason).message}"`,
				);
			}
		}
	}

	/**
	 * Stop running active, poll, and schedule triggers for a workflow,
	 * and drop the durable jobs its activation committed.
	 */
	async removeNonWebhookTriggers(workflowId: WorkflowId) {
		// `activeWorkflowTriggers.remove` is idempotent and always deregisters the workflow's
		// crons, to ensure they stop running on a deactivated workflow
		const wasRemoved = await this.activeWorkflowTriggers.remove(workflowId);

		// A deactivation through this legacy path must also deprovision the durable
		// jobs that addNonWebhookTriggers committed, exactly like the publication
		// path's deregister does. Otherwise the durable scheduler keeps firing the
		// trigger nodes of a workflow now marked inactive. Keyed by the workflow
		// alone, not the node ids registered in memory: those are already gone if
		// an earlier removal failed here, and a retry must stay idempotent. A no-op
		// for workflows without durable rows. Leader stepdown/shutdown must NOT
		// reach this: they tear down in-memory state via
		// removeAllNonWebhookTriggerWorkflows.
		//
		// Guarded so a deprovision failure cannot abort deactivation: the in-memory
		// triggers are already gone above, and this call is idempotent, so a later
		// (re)activation cycle retries it. In the pubsub path an unhandled throw
		// here would also skip the workflowDeactivated broadcast, leaving the UI
		// showing a torn-down workflow as active. Report and continue, mirroring
		// how clearWebhooks failures are handled.
		await this.removeDurableJobs(workflowId);

		if (wasRemoved) {
			this.logger.debug(`Removed non-webhook triggers for workflow "${workflowId}"`, {
				workflowId,
			});
		}
	}

	/**
	 * Register a workflow's active, poll, and schedule triggers in memory.
	 */
	async addNonWebhookTriggers(
		dbWorkflow: WorkflowEntity,
		workflow: Workflow,
		{
			activationMode,
			executionMode,
			additionalData,
			resolveWorkflowData,
			nodeIds,
		}: {
			activationMode: WorkflowActivateMode;
			executionMode: WorkflowExecuteMode;
			additionalData: IWorkflowExecuteAdditionalData;
			resolveWorkflowData: () => Promise<IWorkflowBase>;
			nodeIds?: Set<string>;
		},
	) {
		const scheduleCollectionSession = this.scheduleTriggerJobRegistrar.createSession();

		const getTriggerFunctions = this.getExecuteTriggerFunctions(
			dbWorkflow,
			additionalData,
			executionMode,
			activationMode,
			resolveWorkflowData,
			scheduleCollectionSession,
		);

		const getPollFunctions = this.getExecutePollFunctions(
			dbWorkflow,
			additionalData,
			executionMode,
			activationMode,
			resolveWorkflowData,
		);

		const { leaderOwned } = this.leasedTriggerPolicy.partition(
			[...workflow.getTriggerNodes(), ...workflow.getPollNodes()],
			workflow.settings,
		);
		const triggerAndPollNodeIds = leaderOwned.map((node) => node.id);
		const nodeIdsToAdd = nodeIds
			? triggerAndPollNodeIds.filter((id) => nodeIds.has(id))
			: triggerAndPollNodeIds;

		if (nodeIdsToAdd.length === 0) {
			return false;
		}

		// The durable Schedule Trigger wiring targets the publication activation
		// path only (NonWebhookTriggerRegistrar).
		// This legacy manager is slated for removal.
		// But a few flows still reactivate through here with the publication flag on:
		// - workflow/folder transfer (workflow.service.ee.ts)
		// - credential-resolver cleanup
		//
		// And with N8N_SCHEDULER_ENABLED the trigger context then hands schedule nodes
		// the durable collector on this path too.
		// Persist or drop what it collected, exactly like the publication path does,
		// or the rules leak uncommitted and the node's durable jobs are never reconciled.
		//
		// Delete this along with the manager, or once those flows go through the publication outbox.
		try {
			await this.activeWorkflowTriggers.addTriggers(
				workflow.id,
				workflow,
				nodeIdsToAdd,
				additionalData,
				executionMode,
				activationMode,
				getTriggerFunctions,
				getPollFunctions,
			);
			for (const nodeId of nodeIdsToAdd) {
				await scheduleCollectionSession.commit(workflow.id, nodeId);
			}
		} finally {
			for (const nodeId of nodeIdsToAdd) {
				scheduleCollectionSession.discard(workflow.id, nodeId);
			}
		}

		return true;
	}

	async removeActivationError(workflowId: WorkflowId) {
		await this.activationErrorsService.deregister(workflowId);
	}

	/**
	 * Whether this instance may add webhooks to the `webhook_entity` table.
	 */
	shouldAddWebhooks(activationMode: WorkflowActivateMode) {
		// Always try to populate the webhook entity table as well as register the webhooks
		// to prevent issues with users upgrading from a version < 1.15, where the webhook entity
		// was cleared on shutdown to anything past 1.28.0, where we stopped populating it on init,
		// causing all webhooks to break
		if (['init', 'leadershipChange'].includes(activationMode)) return true;

		return this.instanceSettings.isLeader; // 'update' or 'activate'
	}

	/**
	 * Whether this instance may add active, poll, and schedule triggers to memory.
	 *
	 * In both single- and multi-main setup, only the leader is allowed to manage
	 * non-webhook triggers in memory, to ensure they are not duplicated.
	 */
	shouldAddNonWebhookTriggers() {
		return this.instanceSettings.isLeader;
	}
}

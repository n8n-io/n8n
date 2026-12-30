import { Logger } from '@n8n/backend-common';
import { ExecutionsConfig } from '@n8n/config';
import {
	type IExecutionResponse,
	ExecutionRepository,
	ProjectRelationRepository,
	WorkflowEntity,
	WorkflowRepository,
	User,
} from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { PROJECT_ADMIN_ROLE_SLUG, PROJECT_OWNER_ROLE_SLUG } from '@n8n/permissions';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { sleep } from '@n8n/utils/sleep';
import type { DateTime } from 'luxon';
import { InstanceSettings } from 'n8n-core';
import { createEmptyRunExecutionData } from 'n8n-workflow';
import type { IRun, ITaskData } from 'n8n-workflow';

import { ARTIFICIAL_TASK_DATA } from '@/constants';
import { NodeCrashedError } from '@/errors/node-crashed.error';
import { WorkflowCrashedError } from '@/errors/workflow-crashed.error';
import { getLifecycleHooksForRegularMain } from '@/execution-lifecycle/execution-lifecycle-hooks';
import { ExecutionCrashService } from '@/executions/execution-crash.service';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { Push } from '@/push';
import { OwnershipService } from '@/services/ownership.service';
import {
	type AutodeactivationReason,
	UserManagementMailer,
} from '@/user-management/email/user-management-mailer';
import { WorkflowPushNotifier } from '@/workflows/workflow-push-notifier.service';

import { isNodeEventMessage, type EventMessageTypes } from '../eventbus/event-message-classes';

/**
 * Service for recovering key properties in executions.
 */
export type AutodeactivationOutcome = 'deactivated' | 'inactive' | 'missing' | 'failed';

@Service()
export class ExecutionRecoveryService {
	constructor(
		private readonly logger: Logger,
		private readonly instanceSettings: InstanceSettings,
		private readonly push: Push,
		private readonly executionRepository: ExecutionRepository,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly executionsConfig: ExecutionsConfig,
		private readonly workflowRepository: WorkflowRepository,
		private readonly userManagementMailer: UserManagementMailer,
		private readonly ownershipService: OwnershipService,
		private readonly projectRelationRepository: ProjectRelationRepository,
		private readonly workflowPushNotifier: WorkflowPushNotifier,
		private readonly executionCrashService: ExecutionCrashService,
	) {}

	async autoDeactivateWorkflowsIfNeeded(workflowIds: Set<string>) {
		for (const workflowId of workflowIds) {
			const maxLastExecutions = this.executionsConfig.recovery.maxLastExecutions;
			const lastExecutions = await this.executionRepository.findMultipleExecutions({
				select: ['id', 'status'],
				where: { workflowId },
				order: { startedAt: 'DESC' },
				take: maxLastExecutions,
				withDeleted: true,
			});
			const numberOfCrashedExecutions = lastExecutions.filter((e) => e.status === 'crashed').length;

			// If all of the last N executions are crashed, deactivate the workflow
			if (
				lastExecutions.length >= maxLastExecutions &&
				lastExecutions.length === numberOfCrashedExecutions
			) {
				const outcome = await this.autoDeactivateWorkflow(workflowId);
				if (outcome === 'missing') continue;

				await this.executionCrashService.markWorkflowExecutionsAsCrashed(workflowId);
			}
		}
	}

	async autoDeactivateWorkflow(
		workflowId: string,
		reason: Exclude<AutodeactivationReason, 'memory-pressure'> = 'crashes',
	): Promise<AutodeactivationOutcome> {
		// Get workflow to preserve existing meta
		const workflow = await this.workflowRepository.findOne({ where: { id: workflowId } });

		if (!workflow) {
			this.logger.warn(`Workflow ${workflowId} not found, skipping workflow auto-deactivation`);
			return 'missing';
		}

		if (workflow.activeVersionId === null) return 'inactive';

		try {
			// Lazy resolution breaks the DI cycle: WorkflowService →
			// ActiveWorkflowManager → MessageEventBus → this service
			const { WorkflowService } = await import('@/workflows/workflow.service.js');
			await Container.get(WorkflowService).deactivateWorkflowAsSystem(workflowId, 'crash-recovery');
		} catch (error) {
			// A throw here would abort startup recovery for the remaining
			// workflows and leave the event bus's recovery-in-progress marker
			// behind, making every future startup skip recovery entirely.
			this.logger.error(`Failed to auto-deactivate workflow ${workflowId}`, {
				workflowId,
				error: ensureError(error),
			});
			return 'failed';
		}
		const cause =
			reason === 'crashes'
				? 'too many crashed executions'
				: 'repeated crashes of n8n while it was running';
		this.logger.warn(`Autodeactivated workflow ${workflowId} due to ${cause}.`);

		try {
			const recipient = await this.getAutodeactivationRecipient(workflow);
			await this.userManagementMailer.notifyWorkflowAutodeactivated({
				recipient,
				workflow,
				reason,
			});

			this.push.once('editorUiConnected', async () => {
				await sleep(1000);
				await this.workflowPushNotifier.notify(workflowId, {
					type: 'workflowAutoDeactivated',
					data: { workflowId },
				});
			});
		} catch (error) {
			this.logger.error(`Failed to notify about the auto-deactivation of workflow ${workflowId}`, {
				workflowId,
				error: ensureError(error),
			});
		}

		return 'deactivated';
	}

	/**
	 * Recover key properties of a truncated execution using event logs.
	 */
	async recoverFromLogs(executionId: string, messages: EventMessageTypes[]) {
		if (this.instanceSettings.isFollower) return;

		const amendedExecution = await this.amend(executionId, messages);

		if (!amendedExecution) return null;

		this.logger.info('[Recovery] Logs available, amended execution', {
			executionId: amendedExecution.id,
		});

		await this.executionPersistence.updateExistingExecution(executionId, amendedExecution);

		await this.runHooks(amendedExecution);

		const { workflowId } = amendedExecution;

		this.push.once('editorUiConnected', async () => {
			await sleep(1000);
			await this.workflowPushNotifier.notify(workflowId, {
				type: 'executionRecovered',
				data: { executionId },
			});
		});

		return amendedExecution;
	}

	// ----------------------------------
	//             private
	// ----------------------------------

	/**
	 * Amend `status`, `stoppedAt`, and (if possible) `data` of an execution using event logs.
	 */
	private async amend(executionId: string, messages: EventMessageTypes[]) {
		if (messages.length === 0) return await this.amendWithoutLogs(executionId);

		const { nodeMessagesByName, workflowMessages } = this.toRelevantMessages(messages);

		if (Object.keys(nodeMessagesByName).length === 0) return null;

		const execution = await this.executionPersistence.findSingleExecution(executionId, {
			includeData: true,
			unflattenData: true,
		});

		/**
		 * The event bus is unable to correctly identify unfinished executions in workers,
		 * because execution lifecycle hooks cause worker event logs to be partitioned.
		 * Hence we need to filter out finished executions here.
		 * */
		if (
			!execution ||
			(['success', 'error', 'canceled', 'crashed'].includes(execution.status) && execution.data)
		) {
			return null;
		}

		const runExecutionData = execution.data ?? createEmptyRunExecutionData();

		// CAT-752: runData can be missing even tho according to the type it shouldn't be.
		// We initialize it to avoid referencing a property of undefined later on.
		runExecutionData.resultData.runData ??= {};

		for (const node of execution.workflowData.nodes) {
			const nodeMessages = nodeMessagesByName[node.name] ?? [];
			const nodeStartedMessage = nodeMessages.find(
				(m) => m.payload.nodeName === node.name && m.eventName === 'n8n.node.started',
			);

			if (!nodeStartedMessage) continue;

			const nodeHasRunData = runExecutionData.resultData.runData[node.name] !== undefined;

			if (nodeHasRunData) continue; // when saving execution progress

			const nodeFinishedMessage = nodeMessages.find(
				(m) => m.payload.nodeName === node.name && m.eventName === 'n8n.node.finished',
			);

			const taskData: ITaskData = {
				startTime: nodeStartedMessage.ts.toUnixInteger(),
				executionIndex: 0,
				executionTime: -1,
				source: [null],
			};

			if (nodeFinishedMessage) {
				taskData.executionStatus = 'success';
				taskData.data ??= ARTIFICIAL_TASK_DATA;
				taskData.executionTime = nodeFinishedMessage.ts.diff(nodeStartedMessage.ts).toMillis();
			} else {
				taskData.executionStatus = 'crashed';
				taskData.error = new NodeCrashedError(node);
				taskData.executionTime = 0;
				runExecutionData.resultData.error = new WorkflowCrashedError();
			}

			runExecutionData.resultData.lastNodeExecuted = node.name;
			runExecutionData.resultData.runData[node.name] = [taskData];
		}

		const stoppedAt = this.toStoppedAt(
			this.latestNodeEventTs(nodeMessagesByName),
			workflowMessages,
		);

		// A finished row that lost its data is past the claim's status guard, so it is amended directly.
		if (!['success', 'error', 'canceled'].includes(execution.status)) {
			const [claimed] = await this.executionCrashService.markAsCrashedWithoutCounting(
				executionId,
				'startup-recovery',
				{ stoppedAt },
			);

			// Another detector crashed it first, or it moved on to a status that must be kept.
			if (!claimed) return null;
		}

		return {
			...execution,
			status: execution.status === 'error' ? 'error' : 'crashed',
			stoppedAt,
			// The claim clears `waitTill`, so the later write must not restore the stale value.
			waitTill: null,
			data: runExecutionData,
		} as IExecutionResponse;
	}

	private async amendWithoutLogs(executionId: string) {
		const exists = await this.executionRepository.exists({ where: { id: executionId } });

		if (!exists) return null;

		const execution = await this.executionPersistence.findSingleExecution(executionId, {
			includeData: true,
			unflattenData: true,
		});

		const [claimed] = await this.executionCrashService.markAsCrashedWithoutCounting(
			executionId,
			'startup-recovery',
		);

		if (!execution || !claimed) return null;

		return {
			...execution,
			status: 'crashed',
			stoppedAt: claimed.stoppedAt,
			waitTill: null,
		} as IExecutionResponse;
	}

	private toRelevantMessages(messages: EventMessageTypes[]) {
		return messages.reduce<{
			nodeMessagesByName: Record<string, EventMessageTypes[]>;
			workflowMessages: EventMessageTypes[];
		}>(
			(acc, cur) => {
				if (isNodeEventMessage(cur)) {
					const nodeName = cur.payload.nodeName;
					acc.nodeMessagesByName[nodeName] ??= [];
					acc.nodeMessagesByName[nodeName].push(cur);
				} else if (cur.eventName.startsWith('n8n.workflow.')) {
					acc.workflowMessages.push(cur);
				}

				return acc;
			},
			{ nodeMessagesByName: {}, workflowMessages: [] },
		);
	}

	/** The node list follows canvas order, not run order, so pick the latest event by time. */
	private latestNodeEventTs(nodeMessagesByName: Record<string, EventMessageTypes[]>) {
		let latest: DateTime | undefined;

		for (const { ts } of Object.values(nodeMessagesByName).flat()) {
			if (!latest || ts > latest) latest = ts;
		}

		return latest;
	}

	private toStoppedAt(timestamp: DateTime | undefined, messages: EventMessageTypes[]) {
		if (timestamp) return timestamp.toJSDate();

		const WORKFLOW_END_EVENTS = new Set([
			'n8n.workflow.success',
			'n8n.workflow.crashed',
			'n8n.workflow.failed',
		]);

		return (
			messages.find((m) => WORKFLOW_END_EVENTS.has(m.eventName)) ??
			messages.find((m) => m.eventName === 'n8n.workflow.started')
		)?.ts.toJSDate();
	}

	private async runHooks(execution: IExecutionResponse) {
		execution.data ??= createEmptyRunExecutionData();

		const lifecycleHooks = getLifecycleHooksForRegularMain(
			{
				userId: '',
				workflowData: execution.workflowData,
				executionMode: execution.mode,
				executionData: execution.data,
				runData: execution.data.resultData.runData,
				retryOf: execution.retryOf ?? undefined,
			},
			execution.id,
		);

		const run: IRun = {
			data: execution.data,
			// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy execution field for existing consumers.
			finished: false,
			mode: execution.mode,
			waitTill: execution.waitTill ?? undefined,
			startedAt: execution.startedAt,
			stoppedAt: execution.stoppedAt,
			status: execution.status,
			storedAt: execution.storedAt,
		};

		await lifecycleHooks.runHook('workflowExecuteAfter', [run]);
	}

	async getAutodeactivationRecipient(workflow: WorkflowEntity): Promise<User> {
		const project = await this.ownershipService.getWorkflowProjectCached(workflow.id);

		const roleSlug = project.type === 'team' ? PROJECT_ADMIN_ROLE_SLUG : PROJECT_OWNER_ROLE_SLUG;
		const projectRelations = await this.projectRelationRepository.find({
			where: {
				projectId: project.id,
				role: { slug: roleSlug },
			},
			relations: { user: true },
		});

		if (projectRelations.length > 0) {
			return projectRelations[0].user;
		} else {
			return await this.ownershipService.getInstanceOwner();
		}
	}
}

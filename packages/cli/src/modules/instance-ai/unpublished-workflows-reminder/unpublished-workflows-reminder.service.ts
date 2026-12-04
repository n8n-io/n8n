// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import type {
	UnpublishedWorkflowsReminderCandidate,
	UnpublishedWorkflowsReminderCandidatesResponse,
	UnpublishedWorkflowsReminderShownDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { InstanceAiConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { STICKY_NODE_TYPE } from 'n8n-workflow';

import { ExecutionPersistence } from '@/executions/execution-persistence';
import { UserService } from '@/services/user.service';

import {
	findWorkflowTrigger,
	toUnpublishedWorkflowsReminderStatus,
	type DecidingTestRun,
} from './unpublished-workflows-reminder-eligibility';
import {
	UnpublishedWorkflowsReminderRepository,
	type TestRunRow,
} from './unpublished-workflows-reminder.repository';

/**
 * The eligible workflows that the reminder returns, the most recently tested first. The modal
 * shows 3, and most new users have only one unpublished workflow.
 */
const MAX_CANDIDATE_WORKFLOWS = 5;

/**
 * Tested, unpublished workflows that one check loads, before the node and trigger checks. This
 * keeps the check fast for a user with many workflows. Most new users have only a few.
 */
const MAX_SCANNED_WORKFLOWS = 50;
/**
 * Test runs per workflow that the reminder reads to find the last full run. In new Cloud
 * signups, 5 runs find the last full run for about 96% of workflows, and 2 runs for 90%.
 */
const MAX_RUNS_PER_WORKFLOW = 5;
/** Run data reads for one request, so that a user with many runs does not slow down the app load. */
const MAX_RUN_DATA_READS = 15;
/**
 * Run data above this size is not loaded. We do not know if such a run tested the whole
 * workflow, so we count it as partial. The workflow goes to the Assistant, not straight to Publish.
 */
const MAX_RUN_DATA_BYTES = 256 * 1024;

type RunKind = 'full' | 'partial';

/** The run data reads that one request has left. */
type CheckBudget = { readsLeft: number };

@Service()
export class UnpublishedWorkflowsReminderService {
	constructor(
		private readonly logger: Logger,
		private readonly repository: UnpublishedWorkflowsReminderRepository,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly userService: UserService,
		private readonly config: InstanceAiConfig,
	) {}

	/**
	 * Workflows of the personal project of the user that the reminder can offer: never published,
	 * not archived, with a trigger, and with a finished test run by the user or the Assistant.
	 * The last full run decides the status. Without a full run, the last run of single steps
	 * decides it. Workflows that never ran, or that have only a trigger, are left out. The
	 * order is the order of the last test run, newest first. Nothing while the modal opened
	 * too recently, so the scan does not run then.
	 */
	async findCandidates(
		user: User,
		projectId: string,
	): Promise<UnpublishedWorkflowsReminderCandidatesResponse> {
		await this.ensurePersonalProject(user, projectId);
		const userActivated = user.settings?.userActivated === true;
		const lastShownAt = user.settings?.unpublishedWorkflowsReminder?.lastShownAt;
		// The modal opens again only after the interval, in server time. 3 days by default, because
		// every day is too often during a trial. Test instances can shorten it.
		const intervalMs =
			this.config.unpublishedWorkflowsReminderIntervalMinutes * Time.minutes.toMilliseconds;
		if (lastShownAt !== undefined && Date.now() - lastShownAt < intervalMs) {
			return { workflows: [], userActivated };
		}
		return { workflows: await this.classifyWorkflows(projectId), userActivated };
	}

	/**
	 * The current status of the workflows that the last modal showed, in the order of the modal.
	 * The workflow cards use it, so that a fix, a new test or a publish after the modal shows.
	 * A workflow that no longer qualifies (published, archived, deleted) is left out.
	 */
	async findShownWorkflows(
		user: User,
		projectId: string,
	): Promise<UnpublishedWorkflowsReminderCandidate[]> {
		await this.ensurePersonalProject(user, projectId);
		const shownIds = user.settings?.unpublishedWorkflowsReminder?.shownWorkflowIds ?? [];
		if (shownIds.length === 0) return [];
		const current = await this.classifyWorkflows(projectId, shownIds);
		return shownIds.flatMap((id) => current.find((workflow) => workflow.id === id) ?? []);
	}

	/** The workflow with its current status, or `undefined` when it does not qualify anymore. */
	async findWorkflow(
		projectId: string,
		workflowId: string,
	): Promise<UnpublishedWorkflowsReminderCandidate | undefined> {
		const [workflow] = await this.classifyWorkflows(projectId, [workflowId]);
		return workflow;
	}

	/** Stamps the time on the user, so that every browser of the user waits for the interval. */
	async markShown(
		user: User,
		projectId: string,
		{ workflowIds }: UnpublishedWorkflowsReminderShownDto,
	): Promise<void> {
		await this.ensurePersonalProject(user, projectId);
		await this.userService.updateSettings(user.id, {
			unpublishedWorkflowsReminder: { lastShownAt: Date.now(), shownWorkflowIds: workflowIds },
		});
	}

	/** The reminder is about the user's own work, so even an admin gets only their own project. */
	private async ensurePersonalProject(user: User, projectId: string) {
		if (!(await this.repository.isPersonalProjectOf(projectId, user.id, {}))) {
			throw new ForbiddenError(
				'The unpublished workflows reminder is only available for your personal project',
			);
		}
	}

	private async classifyWorkflows(
		projectId: string,
		workflowIds?: string[],
	): Promise<UnpublishedWorkflowsReminderCandidate[]> {
		const budget: CheckBudget = { readsLeft: MAX_RUN_DATA_READS };
		const workflows = await this.repository.findNeverPublishedTestedWorkflows(
			projectId,
			MAX_SCANNED_WORKFLOWS,
			{},
			workflowIds,
		);

		// The workflows come newest test first. The node and trigger checks run before the limit,
		// so a newer workflow that is left out does not push out an older eligible one.
		const candidates: UnpublishedWorkflowsReminderCandidate[] = [];
		for (const workflow of workflows) {
			if (candidates.length >= MAX_CANDIDATE_WORKFLOWS) break;
			const nodes = workflow.nodes ?? [];
			// A trigger alone does nothing useful when it runs. Disabled nodes do not run.
			if (nodes.filter((node) => node.type !== STICKY_NODE_TYPE && !node.disabled).length < 2)
				continue;
			const trigger = findWorkflowTrigger(nodes);
			if (!trigger) continue;

			const run = await this.findDecidingTestRun(workflow.id, workflow.versionId, budget);
			if (!run) continue;

			const hasPinData = Object.keys(workflow.pinData ?? {}).length > 0;
			const status = toUnpublishedWorkflowsReminderStatus(run, trigger, hasPinData);
			if (!status) continue;

			candidates.push({
				id: workflow.id,
				name: workflow.name,
				updatedAt: workflow.updatedAt.toISOString(),
				status,
				testedAt: run.testedAt.toISOString(),
			});
		}
		return candidates;
	}

	/** The newest full test run, or else the newest run of single steps. */
	private async findDecidingTestRun(
		workflowId: string,
		currentVersionId: string,
		budget: CheckBudget,
	): Promise<DecidingTestRun | undefined> {
		const runs = await this.repository.findLatestFinishedTestRuns(
			workflowId,
			MAX_RUNS_PER_WORKFLOW,
			{},
		);
		const toDeciding = (run: TestRunRow, isFull: boolean): DecidingTestRun => ({
			status: run.status,
			isFull,
			testedCurrentVersion: run.workflowVersionId === currentVersionId,
			testedAt: run.stoppedAt ?? run.createdAt,
		});

		let newestPartial: TestRunRow | undefined;
		for (const run of runs) {
			// The workflow was never published, so a run in a trigger mode is an Assistant test.
			// Assistant tests run the whole workflow.
			if (run.mode !== 'manual') return toDeciding(run, true);
			const kind = await this.classifyRun(run, workflowId, budget);
			if (kind === 'full') return toDeciding(run, true);
			if (kind === 'partial') newestPartial ??= run;
		}
		return newestPartial ? toDeciding(newestPartial, false) : undefined;
	}

	/**
	 * A manual run of a single node or of the nodes up to one node stores that node as
	 * `startData.destinationNode`. A run of the whole workflow has none.
	 */
	private async classifyRun(
		run: TestRunRow,
		workflowId: string,
		budget: CheckBudget,
	): Promise<RunKind | undefined> {
		if (budget.readsLeft <= 0) return undefined;
		budget.readsLeft--;
		try {
			const execution = await this.executionPersistence.findOneInWorkflows(run.id, [workflowId], {
				includeData: true,
				includeAnnotation: false,
				maxDataSizeBytes: MAX_RUN_DATA_BYTES,
			});
			if (!execution || !('data' in execution)) return undefined;
			// Without the data, the run cannot prove a full test, so Publish is never offered for it.
			if (execution.dataTooLargeToDisplay) return 'partial';
			return execution.data.startData?.destinationNode === undefined ? 'full' : 'partial';
		} catch (error) {
			this.logger.debug('Unpublished workflows reminder could not read a test run', {
				executionId: run.id,
				error: ensureError(error).message,
			});
			return undefined;
		}
	}
}
// EOF Experiment cleanup

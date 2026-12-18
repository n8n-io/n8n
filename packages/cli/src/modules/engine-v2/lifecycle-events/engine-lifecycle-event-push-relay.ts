import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type { LifecycleEvent, StepDetail, StepError, StepJournalEntryDetail } from '@n8n/engine';
import {
	fromStepInputs,
	fromV1ErrorDetails,
	isSubNodeRunJournalEntry,
	isV1Action,
	toJournalSource,
	toJournalTaskData,
	toToolCallData,
	toToolSource,
} from '@n8n/node-engine-compatibility';
import type { ExecutionStatus, INodeExecutionData, ISourceData, ITaskData } from 'n8n-workflow';

import type { ExecutionIdV2 } from '@/executions/execution-id';
import { Push } from '@/push';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';
import type { EngineV2PushSession } from '@/services/engine-v2-push-session';
import { EngineV2StepRun } from '@/services/engine-v2-push-session';
import { getItemCountByConnectionType } from '@/utils/get-item-count-by-connection-type';

/** A lifecycle event scoped to one step. */
type StepUpdate = Extract<LifecycleEvent, { stepId: string }>;

type ExecutionStarted = Extract<LifecycleEvent, { type: 'execution:started' }>;

type StepOutcomeUpdate = Extract<LifecycleEvent, { type: 'step:completed' | 'step:failed' }>;

/**
 * How a step settled. A completed step may have no outputs: the channel
 * sender drops them from the event when the frame is over its size limit.
 */
type StepOutcome =
	| { status: 'success'; outputs: INodeExecutionData[][] | undefined }
	| { status: 'error'; error: StepError };

/** What a `nodeExecuteAfter` message reports: an outcome, or a wait with none yet. */
type StepReport = StepOutcome | { status: 'waiting' };

/** What the relay read for an event. */
type StepRead = { entries: StepJournalEntryDetail[]; step?: StepDetail };

/**
 * Relays engine lifecycle events to the editor as push messages.
 *
 * Reuses the push messages v1 runs already send, so the frontend needs no
 * engine-specific code.
 *
 * An agent step shows its tool calls, chat model calls and memory calls as
 * runs of the sub-nodes. A tool call is a spawned step: its event has no
 * input, so the relay reads the call from the step when the step starts. A
 * chat model call or a memory call is an entry of the step journal: an event
 * that points to journal entries makes the relay read them.
 */
@Service()
export class EngineLifecycleEventPushRelay {
	constructor(
		private readonly registry: EngineV2PushRegistry,
		private readonly push: Push,
		private readonly dataPlane: EngineDataPlaneProxyService,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('engine-v2');
	}

	/**
	 * Resolves when every event is relayed. An event that needs no read, with
	 * no event before it that waits for a read, is relayed before this returns.
	 */
	async relay(events: LifecycleEvent[]): Promise<void> {
		const pending: Array<Promise<void>> = [];
		for (const update of events) {
			const session = this.registry.get(update.executionId);
			// No session means nothing is watching this run — safe to drop.
			if (!session) continue;

			const relayed = this.enqueue(update, session);
			if (relayed) pending.push(relayed);
		}
		await Promise.all(pending);
	}

	/** Relays the event now, or after its read and the events of its execution that wait. */
	private enqueue(update: LifecycleEvent, session: EngineV2PushSession): Promise<void> | undefined {
		const read = this.read(update);
		if (!read && !session.pending) {
			this.isolate(update, () => this.relayOne(update, session));
			return undefined;
		}

		const relayed = Promise.all([session.pending, read]).then(([, found]) => {
			// A terminal event before this one released the session: the editor has the end of the run.
			if (this.registry.get(update.executionId) !== session) return;
			// The calls go first, so the editor shows them under the agent before the agent ends.
			if (found) this.isolate(update, () => this.sendJournalRuns(update, found.entries, session));
			this.isolate(update, () => this.relayOne(update, session, found?.step));
		});
		session.pending = relayed;
		void relayed.finally(() => {
			if (session.pending === relayed) session.pending = undefined;
		});
		return relayed;
	}

	/** Isolates failures so one bad event doesn't drop the rest of the batch. */
	private isolate(update: LifecycleEvent, relay: () => void): void {
		try {
			relay();
		} catch (error) {
			this.logger.error('Failed to relay engine lifecycle event to the editor', {
				executionId: update.executionId,
				type: update.type,
				error,
			});
		}
	}

	/**
	 * Starts the reads that the event needs. Returns `undefined` when it needs none.
	 * - The journal entries that the run of the step wrote. The event points to them.
	 * - The step, for a spawned step that starts: the event has no tool input.
	 * - The step, for a spawned step that completed without outputs in the event.
	 *
	 * A failed read is logged, and the event is relayed without it.
	 */
	private read(update: LifecycleEvent): Promise<StepRead> | undefined {
		if (!('stepId' in update)) return undefined;
		const journal = 'journal' in update ? update.journal : undefined;
		const readsStep =
			update.spawnedBy !== undefined &&
			(update.type === 'step:started' || (update.type === 'step:completed' && !update.outputs));
		if (!journal && !readsStep) return undefined;

		const executionId = update.executionId as ExecutionIdV2;
		return Promise.all([
			journal ? this.dataPlane.getStepJournal(executionId, update.stepId, journal) : [],
			readsStep ? this.dataPlane.getStep(executionId, update.stepId) : undefined,
		]).then(
			([entries, step]) => ({ entries, step }),
			(error: unknown) => {
				this.logger.error('Failed to read the agent runs of an engine v2 execution', {
					executionId: update.executionId,
					type: update.type,
					error,
				});
				return { entries: [] };
			},
		);
	}

	/**
	 * Reports each chat model call and memory call of the entries that the
	 * editor does not have yet, under the run of the step that wrote it. A
	 * step that waits and resumes writes the same entries again.
	 */
	private sendJournalRuns(
		update: LifecycleEvent,
		entries: StepJournalEntryDetail[],
		session: EngineV2PushSession,
	): void {
		for (const entry of entries) {
			const parent = session.steps.get(entry.stepId)?.parent;
			if (!parent || session.journalRuns.has(entry.id)) continue;
			if (!isSubNodeRunJournalEntry(entry.payload)) continue;

			const { node, parentNode } = entry.payload;
			const taskData = toJournalTaskData(entry.payload);
			const source = toJournalSource(parent, parentNode);
			const run = this.newSubNodeRun(node, taskData.startTime, source, session);
			session.journalRuns.add(entry.id);
			this.sendNodeExecuteBefore(update.executionId, node, run, session);
			this.sendTaskData(update.executionId, node, session, {
				...taskData,
				executionIndex: run.executionIndex,
				source: run.source,
			});
		}
	}

	/**
	 * A new run of a sub-node. As in the read path, its run index is the
	 * number of runs of the sub-node so far.
	 */
	private newSubNodeRun(
		nodeName: string,
		startTime: number,
		source: ISourceData,
		session: EngineV2PushSession,
	): EngineV2StepRun {
		const index = session.subNodeRuns.get(nodeName) ?? 0;
		session.subNodeRuns.set(nodeName, index + 1);
		const run = new EngineV2StepRun(session.nextExecutionIndex++, startTime);
		run.parent = { name: nodeName, run: index };
		run.source = [source];
		return run;
	}

	private relayOne(update: LifecycleEvent, session: EngineV2PushSession, step?: StepDetail): void {
		switch (update.type) {
			case 'execution:started':
				return this.onExecutionStarted(update, session);
			case 'step:started':
				return this.onStepStarted(update, session, step);
			case 'step:completed':
			case 'step:failed':
				return this.onStepOutcome(update, session, step);
			case 'step:waiting':
				return this.onStepWaiting(update, session);
			case 'step:round-recorded':
				// The step waits for its spawned steps, but the editor shows it as
				// running until it settles, as in a v1 run. Its calls went out first.
				return;
			case 'execution:completed':
				return this.onExecutionFinished(update.executionId, update.workflowId, 'success', session);
			case 'execution:failed':
				return this.onExecutionFinished(update.executionId, update.workflowId, 'error', session);
			case 'execution:cancelled':
				return this.onExecutionFinished(update.executionId, update.workflowId, 'canceled', session);
			case 'execution:waiting':
				// The editor shows a wait on its node from `step:waiting`, and has no
				// message for a waiting execution.
				return;
		}
	}

	/**
	 * Announces the run, then reports the trigger's run, since the engine never
	 * announces it as a step.
	 *
	 * `executionStarted` is what a run the editor did not start over REST (a
	 * test webhook, an Instance AI run) initialises from. The editor replaces
	 * its staged run data with `flattedRunData`, so it holds all the run data
	 * the run reuses.
	 */
	private onExecutionStarted(update: ExecutionStarted, session: EngineV2PushSession): void {
		const { executionId, at } = update;
		const { start, trigger } = session;
		// Clear before use so a redelivery can't re-emit either message or hold
		// onto the (possibly large) run and pinned data.
		session.start = undefined;
		session.trigger = undefined;

		if (start) {
			this.push.send(
				{
					type: 'executionStarted',
					data: {
						executionId,
						mode: start.mode,
						source: start.source,
						startedAt: new Date(at),
						workflowId: update.workflowId,
						workflowName: start.workflowName,
						flattedRunData: start.flattedRunData,
					},
				},
				session.pushRef,
				session.userId,
			);
		}

		// No trigger, no node to report outputs for.
		if (!trigger) return;

		// The trigger has no step id, so it isn't tracked in `steps`.
		const run = new EngineV2StepRun(session.nextExecutionIndex++, Date.parse(at));

		this.sendNodeExecuteBefore(executionId, trigger.nodeName, run, session);
		this.sendNodeExecuteAfter(executionId, trigger.nodeName, run, session, {
			executionTime: 0,
			report: { status: 'success', outputs: trigger.outputs },
		});
	}

	/**
	 * Opens the run of the step. A tool call shows under its sub-node, with
	 * the input that the read found. Without the call, the run shows as for a
	 * graph step.
	 */
	private onStepStarted(update: StepUpdate, session: EngineV2PushSession, step?: StepDetail): void {
		const known = session.steps.get(update.stepId);
		if (known?.waiting && !known.settled) {
			// A resumed wait. Keep the first start time: the editor's logs drop a
			// start that matches an existing run, and would keep a newer one as a
			// stale "running" row.
			this.sendNodeExecuteBefore(
				update.executionId,
				this.nodeNameOf(update, known),
				known,
				session,
			);
			known.waiting = false;
			return;
		}
		if (known) return;

		const action = isV1Action(step?.actionContext) ? step.actionContext : undefined;
		const parent = update.spawnedBy && session.steps.get(update.spawnedBy.stepId)?.parent;
		let run: EngineV2StepRun;
		if (action && parent) {
			const source = toToolSource(parent, action, session.subNodeRuns);
			run = this.newSubNodeRun(action.nodeName, Date.parse(update.at), source, session);
			run.action = action;
			session.steps.set(update.stepId, run);
		} else {
			run = this.newStepRun(update, session);
		}
		this.sendNodeExecuteBefore(update.executionId, this.nodeNameOf(update, run), run, session);
	}

	/**
	 * Reports the outcome of a step. A tool call that completed with no
	 * outputs in the event takes them from the read.
	 */
	private onStepOutcome(
		update: StepOutcomeUpdate,
		session: EngineV2PushSession,
		step?: StepDetail,
	): void {
		const run = this.runFor(update, session);
		if (run.settled) return;

		const outputs = update.type === 'step:completed' ? (update.outputs ?? step?.outputs) : null;
		this.sendNodeExecuteAfter(update.executionId, this.nodeNameOf(update, run), run, session, {
			executionTime: this.executionTimeOf(update, run),
			report:
				update.type === 'step:completed'
					? { status: 'success', outputs: outputs ? fromStepInputs(outputs) : undefined }
					: { status: 'error', error: update.error },
		});

		run.settled = true;
	}

	/**
	 * Shows the node as waiting. The step's outcome comes later, with the same
	 * `executionIndex`, and the editor replaces the waiting run with it.
	 */
	private onStepWaiting(update: StepUpdate, session: EngineV2PushSession): void {
		const started = session.steps.get(update.stepId);
		if (started?.settled || started?.waiting) return;

		const run = this.runFor(update, session);
		this.sendNodeExecuteAfter(update.executionId, this.nodeNameOf(update, run), run, session, {
			executionTime: this.executionTimeOf(update, run),
			report: { status: 'waiting' },
		});

		run.waiting = true;
	}

	/** The run `step:started` opened, or a new one so a lost start loses nothing else. */
	private runFor(update: StepUpdate, session: EngineV2PushSession): EngineV2StepRun {
		return session.steps.get(update.stepId) ?? this.newStepRun(update, session);
	}

	/** A new run of a graph step, or of a tool step whose call is not known. */
	private newStepRun(update: StepUpdate, session: EngineV2PushSession): EngineV2StepRun {
		const run = new EngineV2StepRun(session.nextExecutionIndex++, Date.parse(update.at));
		run.parent = { name: update.nodeName, run: update.iteration };
		session.steps.set(update.stepId, run);
		return run;
	}

	/** A tool call shows under the name of its sub-node. */
	private nodeNameOf(update: StepUpdate, run: EngineV2StepRun): string {
		return run.action?.nodeName ?? update.nodeName;
	}

	private executionTimeOf(update: StepUpdate, run: EngineV2StepRun): number {
		// Same clock, same process — the difference is safe to trust.
		return Math.max(0, Date.parse(update.at) - run.startTime);
	}

	private onExecutionFinished(
		executionId: string,
		workflowId: string,
		status: ExecutionStatus,
		session: EngineV2PushSession,
	): void {
		this.push.send(
			{ type: 'executionFinished', data: { executionId, workflowId, status } },
			session.pushRef,
			session.userId,
		);

		// Releasing here makes a redelivered terminal event a no-op.
		this.registry.release(executionId);
	}

	private sendNodeExecuteBefore(
		executionId: string,
		nodeName: string,
		run: EngineV2StepRun,
		session: EngineV2PushSession,
	): void {
		this.push.send(
			{
				type: 'nodeExecuteBefore',
				data: {
					executionId,
					nodeName,
					sequenceNumber: session.sequenceNumber++,
					data: {
						startTime: run.startTime,
						executionIndex: run.executionIndex,
						source: run.source,
					},
				},
			},
			session.pushRef,
			session.userId,
		);
	}

	private sendNodeExecuteAfter(
		executionId: string,
		nodeName: string,
		run: EngineV2StepRun,
		session: EngineV2PushSession,
		result: { executionTime: number; report: StepReport },
	): void {
		const { executionTime, report } = result;
		const outputs = report.status === 'success' ? report.outputs : undefined;

		const taskData: ITaskData = {
			startTime: run.startTime,
			executionIndex: run.executionIndex,
			source: run.source,
			executionTime,
			executionStatus: report.status,
			// A graph step has only `main` outputs. A tool call has its input and its connection type.
			...(run.action
				? toToolCallData(run.action, outputs)
				: { data: outputs ? { main: outputs } : undefined }),
			...(report.status === 'error'
				? {
						error: fromV1ErrorDetails(
							report.error.name,
							report.error.message,
							report.error.details,
						),
					}
				: {}),
		};

		this.sendTaskData(executionId, nodeName, session, taskData);
	}

	/** Sends the outcome of a run, then its data, if it has data. */
	private sendTaskData(
		executionId: string,
		nodeName: string,
		session: EngineV2PushSession,
		taskData: ITaskData,
	): void {
		const { data } = taskData;
		const itemCountByConnectionType = getItemCountByConnectionType(data);
		const { data: _withheld, ...trimmed } = taskData;

		this.push.send(
			{
				type: 'nodeExecuteAfter',
				data: {
					executionId,
					nodeName,
					sequenceNumber: session.sequenceNumber++,
					data: trimmed,
					itemCountByConnectionType,
				},
			},
			session.pushRef,
			session.userId,
		);

		// No data, no second message: the step failed, waits, or its outputs were withheld.
		if (!data) return;

		// TODO(CAT-2878 follow-up): redact this before sending; needs a resolved
		// user, which isn't available here yet.

		// Binary avoids a copy: the editor hands it straight to a worker.
		const asBinary = true;
		this.push.send(
			{
				type: 'nodeExecuteAfterData',
				data: { executionId, nodeName, data: taskData, itemCountByConnectionType },
			},
			session.pushRef,
			session.userId,
			asBinary,
		);
	}
}

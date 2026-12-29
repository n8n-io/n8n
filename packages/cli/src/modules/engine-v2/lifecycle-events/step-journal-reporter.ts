import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type { LifecycleEvent, StepJournalEntryDetail } from '@n8n/engine';
import {
	isSubNodeRunJournalEntry,
	toJournalSource,
	toJournalTaskData,
} from '@n8n/node-engine-compatibility';

import type { ExecutionIdV2 } from '@/executions/execution-id';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';
import type { EngineV2PushSession } from '@/services/engine-v2-push-session';

import { EngineV2RunMessages } from './engine-v2-run-messages';

/**
 * Shows the chat model calls and memory calls of an agent step as runs of its
 * sub-nodes in the editor. The step writes them to the step journal, and an
 * event of the step points to the entries. The reporter loads them from the
 * data plane, so they reach the editor after the event.
 */
@Service()
export class StepJournalReporter {
	/** The ids of the journal entries that the editor has, for each session. */
	private readonly reported = new WeakMap<EngineV2PushSession, Set<string>>();

	constructor(
		private readonly registry: EngineV2PushRegistry,
		private readonly dataPlane: EngineDataPlaneProxyService,
		private readonly messages: EngineV2RunMessages,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('engine-v2');
	}

	/**
	 * Loads the journal entries that the event points to, and reports them.
	 * Does nothing when the event points to none. When the execution ends
	 * during the load, it drops the calls: the editor loads them with the saved
	 * execution.
	 */
	async report(update: LifecycleEvent, session: EngineV2PushSession): Promise<void> {
		if (!('journalRef' in update) || !update.journalRef) return;

		let entries: StepJournalEntryDetail[];
		try {
			entries = await this.dataPlane.getStepJournal(
				update.executionId as ExecutionIdV2,
				update.stepId,
				update.journalRef,
			);
		} catch (error) {
			this.logger.error('Failed to read the agent runs of an engine v2 execution', {
				executionId: update.executionId,
				type: update.type,
				error,
			});
			return;
		}
		if (this.registry.get(update.executionId) !== session) return;

		try {
			this.send(update.executionId, entries, session);
		} catch (error) {
			this.logger.error('Failed to relay engine lifecycle event to the editor', {
				executionId: update.executionId,
				type: update.type,
				error,
			});
		}
	}

	/**
	 * Reports each call that the editor does not have yet, under the run of the
	 * step that wrote it. A failed step reads all rounds of its attempt again,
	 * and an event can be delivered twice.
	 */
	private send(
		executionId: string,
		entries: StepJournalEntryDetail[],
		session: EngineV2PushSession,
	): void {
		const reported = this.reportedIn(session);
		for (const entry of entries) {
			const parent = session.steps.get(entry.stepId)?.nodeRun;
			if (!parent || reported.has(entry.id)) continue;
			if (!isSubNodeRunJournalEntry(entry.payload)) continue;

			const { node, parentNode } = entry.payload;
			const taskData = toJournalTaskData(entry.payload);
			const source = toJournalSource(parent, parentNode);
			const run = session.openSubNodeRun(node, taskData.startTime, source);
			reported.add(entry.id);
			this.messages.sendNodeExecuteBefore(session, executionId, node, run);
			this.messages.sendNodeExecuteAfter(session, executionId, node, {
				...taskData,
				executionIndex: run.executionIndex,
				source: run.source,
			});
		}
	}

	private reportedIn(session: EngineV2PushSession): Set<string> {
		let reported = this.reported.get(session);
		if (!reported) {
			reported = new Set();
			this.reported.set(session, reported);
		}
		return reported;
	}
}

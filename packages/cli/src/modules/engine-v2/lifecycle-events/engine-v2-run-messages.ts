import { Service } from '@n8n/di';
import type { ITaskData } from 'n8n-workflow';

import { Push } from '@/push';
import type { EngineV2PushSession, EngineV2StepRun } from '@/services/engine-v2-push-session';
import { getItemCountByConnectionType } from '@/utils/get-item-count-by-connection-type';

/** Sends the v1 push messages that open and close a node run in the editor. */
@Service()
export class EngineV2RunMessages {
	constructor(private readonly push: Push) {}

	sendNodeExecuteBefore(
		session: EngineV2PushSession,
		executionId: string,
		nodeName: string,
		run: EngineV2StepRun,
	): void {
		this.push.send(
			{
				type: 'nodeExecuteBefore',
				data: {
					executionId,
					nodeName,
					sequenceNumber: session.nextSequenceNumber(),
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

	/** Sends the outcome of a run, then its data, if it has data. */
	sendNodeExecuteAfter(
		session: EngineV2PushSession,
		executionId: string,
		nodeName: string,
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
					sequenceNumber: session.nextSequenceNumber(),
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

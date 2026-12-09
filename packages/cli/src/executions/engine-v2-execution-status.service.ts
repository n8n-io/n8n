import type { ExecutionStatusResponse } from '@n8n/api-types';
import {
	ExecutionRedactionServiceProxy,
	toWorkflowSnapshot,
	type WorkflowRunDocument,
} from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import type { ExecutionStatusSnapshot } from '@n8n/engine';
import { createRunExecutionData, type IRunData } from 'n8n-workflow';

import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';

import { asWorkflowSnapshot } from './engine-v2-execution-reader.service';
import { toV1Mode, toV1Status } from './engine-v2-mapping';
import type { ExecutionIdV2 } from './execution-id';

/** Who asks, for the redaction of the data that the answer carries. */
export interface ExecutionStatusRequester {
	user: User;
	ipAddress: string;
	userAgent: string;
}

/**
 * Reads where an engine v2 execution and its nodes stand. The read is light:
 * the data plane loads the data of a node, and the workflow that redaction
 * needs, only for a node that the caller names and that has ended.
 */
@Service()
export class EngineV2ExecutionStatusService {
	constructor(
		private readonly dataPlane: EngineDataPlaneProxyService,
		private readonly executionRedactionServiceProxy: ExecutionRedactionServiceProxy,
	) {}

	/**
	 * `undefined` for absent and for inaccessible alike, so neither reveals the
	 * other.
	 *
	 * @param workflowIds The workflows of which the requester may read the executions.
	 * @param dataForNodeIds The nodes to return the data of.
	 */
	async find(
		executionId: ExecutionIdV2,
		workflowIds: string[],
		dataForNodeIds: readonly string[],
		requester: ExecutionStatusRequester,
	): Promise<ExecutionStatusResponse | undefined> {
		// TODO(CAT-4235): mirror this metadata on the control plane, so we can
		// authorize before reading.
		const snapshot = await this.dataPlane.getExecutionStatus(executionId, {
			resultsFor: dataForNodeIds,
		});
		if (!snapshot) return undefined;
		if (!workflowIds.includes(snapshot.workflowId)) return undefined;

		// The data of a node is returned only through redaction, and redaction
		// reads its rules from the node in the workflow of the run. So a result
		// counts only when that workflow holds the node of its step.
		const workflow = snapshot.results ? asWorkflowSnapshot(snapshot.results.workflow) : undefined;
		const namesById = new Map(workflow?.nodes.map((node) => [node.id, node.name]));
		const nodeIdOfStep = new Map(snapshot.steps.map((step) => [step.id, step.nodeId]));
		const results = (snapshot.results?.steps ?? []).filter((result) =>
			namesById.has(nodeIdOfStep.get(result.id) ?? ''),
		);

		// Lazily imported: a top-level import would pull `@n8n/engine` into every
		// n8n process, including ones with the module off.
		const { toV1RunDataByNodeId } = await import('@n8n/node-engine-compatibility');
		const runDataByNodeId = toV1RunDataByNodeId(
			{ steps: snapshot.steps, subExecutions: snapshot.subExecutions, results },
			namesById,
		);

		if (workflow && results.length > 0) {
			const nodeIds = new Set(results.flatMap((result) => nodeIdOfStep.get(result.id) ?? []));
			await this.redact(snapshot, workflow, runDataByNodeId, nodeIds, namesById, requester);
		}

		return {
			id: snapshot.id,
			workflowId: snapshot.workflowId,
			status: toV1Status(snapshot.status),
			runDataByNodeId,
		};
	}

	/** Redacts the runs of `nodeIds` in `runDataByNodeId` for the requester, in place. */
	private async redact(
		snapshot: ExecutionStatusSnapshot,
		workflow: WorkflowRunDocument,
		runDataByNodeId: IRunData,
		nodeIds: Set<string>,
		namesById: Map<string, string>,
		requester: ExecutionStatusRequester,
	): Promise<void> {
		// Redaction reads the rules of a node by its name, as the run data of an
		// execution is keyed.
		const runDataByName: IRunData = {};
		const nodeIdByName = new Map<string, string>();
		for (const nodeId of nodeIds) {
			const name = namesById.get(nodeId);
			if (name === undefined) continue;
			runDataByName[name] = runDataByNodeId[nodeId];
			nodeIdByName.set(name, nodeId);
		}

		const redacted = await this.executionRedactionServiceProxy.processExecution(
			{
				id: snapshot.id,
				workflowId: snapshot.workflowId,
				mode: toV1Mode(snapshot),
				data: createRunExecutionData({
					resultData: { runData: runDataByName },
					executionData: null,
					resumeToken: '',
				}),
				workflowData: toWorkflowSnapshot(workflow),
				customData: {},
			},
			requester,
		);

		for (const [name, nodeId] of nodeIdByName) {
			runDataByNodeId[nodeId] = redacted.data.resultData.runData?.[name] ?? [];
		}
	}
}

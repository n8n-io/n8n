import type { ExecutionStatusResponse } from '@n8n/api-types';
import {
	ExecutionRedactionServiceProxy,
	toWorkflowSnapshot,
	type WorkflowRunDocument,
} from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import type { ExecutionStatusSnapshot, StepResultDetail } from '@n8n/engine';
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
		const results: StepResultDetail[] = [];
		const nodeIdByName = new Map<string, string>();
		for (const result of snapshot.results?.steps ?? []) {
			const nodeId = nodeIdOfStep.get(result.id);
			const name = nodeId === undefined ? undefined : namesById.get(nodeId);
			if (nodeId === undefined || name === undefined) continue;
			results.push(result);
			nodeIdByName.set(name, nodeId);
		}

		// Lazily imported: a top-level import would pull `@n8n/engine` into every
		// n8n process, including ones with the module off.
		const { toV1RunDataByNodeId } = await import('@n8n/node-engine-compatibility');
		const runDataByNodeId = toV1RunDataByNodeId(
			{ steps: snapshot.steps, subExecutions: snapshot.subExecutions, results },
			namesById,
		);

		if (workflow && nodeIdByName.size > 0) {
			await this.redact(snapshot, workflow, runDataByNodeId, nodeIdByName, requester);
		}

		return {
			id: snapshot.id,
			workflowId: snapshot.workflowId,
			status: toV1Status(snapshot.status),
			runDataByNodeId,
		};
	}

	/**
	 * Redacts the runs of the nodes in `nodeIdByName` for the requester, and
	 * puts what redaction returns in `runDataByNodeId`.
	 */
	private async redact(
		snapshot: ExecutionStatusSnapshot,
		workflow: WorkflowRunDocument,
		runDataByNodeId: IRunData,
		nodeIdByName: Map<string, string>,
		requester: ExecutionStatusRequester,
	): Promise<void> {
		// Redaction reads the rules of a node by its name, as the run data of an
		// execution is keyed.
		// No prototype: a node name can be any string.
		const runDataByName: IRunData = Object.create(null);
		for (const [name, nodeId] of nodeIdByName) runDataByName[name] = runDataByNodeId[nodeId];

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

		// A run that redaction does not return is not safe to report.
		const redactedRunData = redacted.data.resultData.runData ?? {};
		for (const [name, nodeId] of nodeIdByName) {
			runDataByNodeId[nodeId] = Object.hasOwn(redactedRunData, name) ? redactedRunData[name] : [];
		}
	}
}

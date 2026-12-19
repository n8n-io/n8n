import {
	InstanceWriteAccessService,
	WorkflowPublishedDataService,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import { WorkflowsConfig } from '@n8n/config';
import type { WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import { WEBHOOK_NODE_TYPE, type IWorkflowBase } from 'n8n-workflow';

import type { RunInput } from './index';
import { readResult } from './result';
import { resolveTrigger } from './trigger';
import { type Call, OperationError } from '../../operation';

import { ExecutionService } from '@/executions/execution.service';
import { getBase } from '@/workflow-execute-additional-data';
import { WorkflowExecutionService } from '@/workflows/workflow-execution.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowService } from '@/workflows/workflow.service';

async function loadWorkflow(
	{ user, ctx }: Call,
	{ workflowId, mode }: RunInput,
): Promise<WorkflowEntity> {
	const useMapping = Container.get(WorkflowsConfig).useWorkflowPublicationService;
	const workflow = await Container.get(WorkflowFinderService).findWorkflowForUser(
		workflowId,
		user,
		['workflow:execute'],
		{ ctx, includeActiveVersion: mode === 'production' && !useMapping },
	);
	if (!workflow || workflow.isArchived) {
		throw new OperationError('Workflow not available.');
	}
	if (mode === 'manual') return workflow;

	const version = useMapping
		? (await Container.get(WorkflowPublishedDataService).getPublishedWorkflowData(workflowId, ctx))
				?.publishedVersion
		: workflow.activeVersion;
	if (!version) throw new OperationError('No published version.');
	return Object.assign(workflow, {
		nodes: version.nodes,
		connections: version.connections,
		versionId: version.versionId,
		activeVersionId: version.versionId,
		settings: Container.get(WorkflowVersionedSettingsService).forPublishedRun(
			workflow.settings,
			version,
		),
		pinData: undefined,
	});
}

async function start({ user, signal }: Call, input: RunInput, workflow: IWorkflowBase) {
	const { destinationNode } = input;
	const { node, items } = await resolveTrigger(workflow, input);
	const service = Container.get(WorkflowExecutionService);
	if (input.mode === 'production') {
		if (!items) throw new OperationError('Trigger input required.');
		const data = await getBase({
			userId: user.id,
			workflowId: workflow.id,
			workflowSettings: workflow.settings,
		});
		signal.throwIfAborted();
		return await service.runWorkflow(
			workflow,
			node,
			[items],
			data,
			node.type === WEBHOOK_NODE_TYPE ? 'webhook' : 'trigger',
		);
	}

	signal.throwIfAborted();
	const result = await service.executeManually({
		user,
		workflowData: items
			? { ...workflow, pinData: { ...workflow.pinData, [node.name]: items } }
			: workflow,
		payload: {
			triggerToStartFrom: { name: node.name },
			...(destinationNode && { destinationNode: { nodeName: destinationNode, mode: 'inclusive' } }),
		},
		waitForWebhook: false,
	});
	if (!('executionId' in result)) throw new OperationError('Trigger input required.');
	return result.executionId;
}

async function cancel({ user, scopes }: Call, workflowId: string, executionId: string) {
	if (!scopes.includes('execution:stop')) return;
	const allowed = await Container.get(WorkflowFinderService).findWorkflowHeadForUser(
		workflowId,
		user,
		['workflow:execute'],
	);
	if (allowed) await Container.get(ExecutionService).stop(executionId, [workflowId]);
}

export async function execute(call: Call, input: RunInput) {
	if (Container.get(InstanceWriteAccessService).isReadOnly()) {
		throw new OperationError('Instance is read-only.');
	}
	if (input.mode === 'production' && input.destinationNode) {
		throw new OperationError('Partial runs require manual mode.');
	}
	const workflow = await loadWorkflow(call, input);
	const executionId = await start(call, input, workflow);
	try {
		await Container.get(WorkflowService).emitWorkflowExecuted(call.user, workflow, executionId);
		return await readResult(call, input, executionId);
	} catch {
		// A result read failure must not make a caller repeat a run that already started.
		return { executionId, status: 'unknown' };
	} finally {
		if (call.signal.aborted) {
			// A run can finish before the stop request arrives.
			await cancel(call, workflow.id, executionId).catch(() => {});
			call.signal.throwIfAborted();
		}
	}
}

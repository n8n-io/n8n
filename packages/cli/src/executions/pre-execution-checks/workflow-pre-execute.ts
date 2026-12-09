import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import type {
	INode,
	IPinData,
	IWorkflowBase,
	WorkflowExecuteMode,
	WorkflowExecutionSource,
} from 'n8n-workflow';
import { Workflow } from 'n8n-workflow';

import { getWorkflowActiveStatusFromWorkflowData } from '../execution.utils';
import { SubWorkflowCallCarrier } from './sub-workflow-call-carrier';

import { PreExecuteBlockedError } from '@/errors/pre-execute-blocked.error';
import { ExternalHooks } from '@/external-hooks';
import { NodeTypes } from '@/node-types';
import { admitExecution } from '@/policy/admit-execution';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { OwnershipService } from '@/services/ownership.service';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';

@Service()
export class WorkflowPreExecute {
	constructor(
		private readonly externalHooks: ExternalHooks,
		private readonly workflowContext: WorkflowHookContextService,
		private readonly nodeTypes: NodeTypes,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly ownershipService: OwnershipService,
	) {}

	async run(
		workflowData: IWorkflowBase,
		mode: WorkflowExecuteMode,
		source?: WorkflowExecutionSource,
		pinData?: IPinData,
		projectId?: string,
		parentWorkflowId?: string,
	): Promise<Workflow | undefined> {
		// A refused run must not reach the hook, where n8n Cloud counts its quota.
		await admitExecution(this.policyEnforcementService, this.ownershipService, {
			workflow: workflowData,
			mode,
			source,
			projectId,
		});

		const carrier = await this.runSubWorkflowCallHook(workflowData, parentWorkflowId);

		if (!this.externalHooks.hasHook('workflow.preExecute')) {
			return;
		}

		const workflow = new Workflow({
			id: workflowData.id,
			name: workflowData.name,
			nodes: workflowData.nodes ?? [],
			connections: workflowData.connections ?? {},
			active: getWorkflowActiveStatusFromWorkflowData(workflowData),
			nodeTypes: this.nodeTypes,
			staticData: workflowData.staticData,
			settings: workflowData.settings ?? {},
			pinData,
		});

		try {
			await this.externalHooks.run('workflow.preExecute', [
				workflow,
				mode,
				this.workflowContext,
				source,
				parentWorkflowId ? { id: parentWorkflowId } : undefined,
				carrier,
			]);
		} catch (error) {
			throw new PreExecuteBlockedError(ensureError(error));
		}

		this.writeHookMutations(workflowData, workflow, pinData !== undefined);
		return workflow;
	}

	private async runSubWorkflowCallHook(
		workflowData: IWorkflowBase,
		parentWorkflowId?: string,
	): Promise<SubWorkflowCallCarrier | undefined> {
		if (!parentWorkflowId || !this.externalHooks.hasHook('workflow.preSubWorkflowCall')) {
			return undefined;
		}

		const carrier = new SubWorkflowCallCarrier();
		try {
			await this.externalHooks.run('workflow.preSubWorkflowCall', [
				{
					callerWorkflowId: parentWorkflowId,
					targetWorkflowId: workflowData.id,
					targetWorkflowName: workflowData.name,
				},
				carrier,
			]);
		} catch (error) {
			throw new PreExecuteBlockedError(ensureError(error));
		}
		return carrier;
	}

	private writeHookMutations(
		workflowData: IWorkflowBase,
		workflow: Workflow,
		pinDataWasSupplied: boolean,
	) {
		workflowData.staticData = workflow.staticData;
		workflowData.settings = workflow.settings;
		workflowData.connections = workflow.connectionsBySourceNode;
		if (workflow.name !== undefined) {
			workflowData.name = workflow.name;
		}
		if (pinDataWasSupplied || workflow.pinData !== undefined) {
			workflowData.pinData = workflow.pinData;
		}
		workflowData.nodes = this.nodesFromWorkflow(workflow, workflowData.nodes ?? []);
	}

	private nodesFromWorkflow(workflow: Workflow, originalNodes: INode[]): INode[] {
		const seen = new Set<string>();
		const nodes: INode[] = [];

		for (const node of originalNodes) {
			const current = workflow.nodes[node.name];
			if (current === undefined) continue;
			nodes.push(current);
			seen.add(node.name);
		}

		for (const [name, node] of Object.entries(workflow.nodes)) {
			if (seen.has(name)) continue;
			nodes.push(node);
		}

		return nodes;
	}
}

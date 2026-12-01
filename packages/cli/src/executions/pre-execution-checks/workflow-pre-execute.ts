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

import { PreExecuteBlockedError } from '@/errors/pre-execute-blocked.error';
import { ExternalHooks } from '@/external-hooks';
import { NodeTypes } from '@/node-types';
import { admitExecution } from '@/policy/admit-execution';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { OwnershipService } from '@/services/ownership.service';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';

/**
<<<<<<< HEAD
 * Runs `workflow.preExecute` before an execution row is created and writes
 * hook mutations back onto `workflowData`. A throw means the run never
 * started — no row, no Insights/license count.
=======
 * Runs the checks that can refuse a run before its execution row is created: the
 * `executionAdmission` policy, then the `workflow.preExecute` hook. A throw means the run
 * never started — no row, no Insights/license count.
 *
 * When `N8N_PRE_EXECUTE_ERROR_CREATES_EXECUTION` is true, only the policy runs here; the
 * lifecycle hook then runs after persist (legacy).
>>>>>>> 170aacd52cdd7a09b18c8ec2920556c7b01e11e8
 */
@Service()
export class WorkflowPreExecute {
	constructor(
		private readonly externalHooks: ExternalHooks,
		private readonly workflowContext: WorkflowHookContextService,
		private readonly nodeTypes: NodeTypes,
<<<<<<< HEAD
=======
		private readonly executionsConfig: ExecutionsConfig,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly ownershipService: OwnershipService,
>>>>>>> 170aacd52cdd7a09b18c8ec2920556c7b01e11e8
	) {}

	async run(
		workflowData: IWorkflowBase,
		mode: WorkflowExecuteMode,
		source?: WorkflowExecutionSource,
		pinData?: IPinData,
		projectId?: string,
	): Promise<Workflow | undefined> {
<<<<<<< HEAD
=======
		// A refused run must not reach the hook, where n8n Cloud counts its quota.
		await admitExecution(this.policyEnforcementService, this.ownershipService, {
			workflow: workflowData,
			mode,
			source,
			projectId,
		});

		if (this.executionsConfig.preExecuteErrorCreatesExecution) {
			return;
		}

>>>>>>> 170aacd52cdd7a09b18c8ec2920556c7b01e11e8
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
			]);
		} catch (error) {
			throw new PreExecuteBlockedError(ensureError(error));
		}

		this.writeHookMutations(workflowData, workflow, pinData !== undefined);
		return workflow;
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

import { SUPPORTED_PRODUCTION_MCP_TRIGGERS } from '@n8n/api-types';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import {
	getChildNodes,
	getParentNodes,
	type INode,
	type IWorkflowBase,
	MANUAL_TRIGGER_NODE_TYPE,
	mapConnectionsByDestination,
	toExecutionContextEstablishmentHookParameter,
	WEBHOOK_NODE_TYPE,
} from 'n8n-workflow';

import type { RunInput } from './index';
import { OperationError } from '../../operation';

import { toSubWorkflowTriggerOutput } from '@/workflows/callable/callable-workflow-input';
import {
	buildCallableTriggerPinData,
	checkCallableWorkflowCompatibility,
	findCallableTriggerNode,
	inferCallableTriggerInputSchema,
} from '@/workflows/callable/callable-workflow-triggers';

function isProductionTrigger(type: string): type is keyof typeof SUPPORTED_PRODUCTION_MCP_TRIGGERS {
	return Object.hasOwn(SUPPORTED_PRODUCTION_MCP_TRIGGERS, type);
}

function checkNonInteractiveRun(
	{ nodes, connections }: IWorkflowBase,
	trigger: INode,
	destination?: string,
) {
	// The input represents a single output. Each HTTP method has its own output.
	const { httpMethod, multipleMethods } = trigger.parameters;
	if (
		trigger.type === WEBHOOK_NODE_TYPE &&
		(Array.isArray(httpMethod) ? httpMethod.length !== 1 : multipleMethods)
	) {
		throw new OperationError('Select a webhook with a single HTTP method.');
	}

	// The compatibility check starts at the first matching trigger. Keep only the selected
	// trigger and the nodes that the engine can run up to the optional destination.
	const parents = destination
		? new Set([
				destination,
				...getParentNodes(mapConnectionsByDestination(connections), destination, 'ALL'),
			])
		: undefined;
	const manual = trigger.type === MANUAL_TRIGGER_NODE_TYPE;
	const children = manual ? new Set(getChildNodes(connections, trigger.name)) : undefined;
	const branch = nodes.filter((node) => {
		if (node.type === trigger.type) return node === trigger;
		if (parents && !parents.has(node.name)) return false;
		return !children || children.has(node.name);
	});
	const reason = checkCallableWorkflowCompatibility(
		{ nodes: branch, connections },
		isProductionTrigger(trigger.type) ? [trigger.type] : [],
	);
	if (reason === 'incompatible_nodes') {
		throw new OperationError('This run needs an interactive form or chat session.');
	}
}

export async function resolveTrigger(
	workflow: IWorkflowBase,
	{ mode, triggerNode, destinationNode, inputs }: RunInput,
) {
	const candidates = workflow.nodes.filter((node) => {
		if (node.disabled || (triggerNode && node.name !== triggerNode)) return false;
		const manual = mode === 'manual' && node.type === MANUAL_TRIGGER_NODE_TYPE;
		if (!manual && !isProductionTrigger(node.type)) return false;
		return (
			!destinationNode ||
			node.name === destinationNode ||
			getChildNodes(workflow.connections, node.name).includes(destinationNode)
		);
	});
	if (
		destinationNode &&
		!workflow.nodes.some((node) => node.name === destinationNode && !node.disabled)
	) {
		throw new OperationError('No enabled destination node with this name.');
	}
	if (candidates.length !== 1) {
		throw new OperationError('Select one enabled trigger that reaches the destination.');
	}
	const [node] = candidates;
	checkNonInteractiveRun(workflow, node, destinationNode);
	if (mode === 'production') {
		const hooks = toExecutionContextEstablishmentHookParameter(node.parameters);
		const auth = node.parameters.authentication;
		if (
			(auth && auth !== 'none') ||
			(hooks && (!hooks.success || hooks.data.contextEstablishmentHooks.hooks.length))
		) {
			throw new OperationError('Use the original trigger to authenticate this request.');
		}
	} else if (!inputs && workflow.pinData?.[node.name]) {
		return { node };
	}
	if (!isProductionTrigger(node.type)) {
		return { node, items: inputs && [{ json: inputs }] };
	}
	const trigger = findCallableTriggerNode({ nodes: [node] }, [node.type]);
	if (!trigger) throw new OperationError('Unsupported trigger.');
	const parsed = inferCallableTriggerInputSchema(trigger)
		.strict()
		.safeParse(inputs ?? {});
	if (!parsed.success) throw new OperationError('The inputs do not match the trigger.');
	// The engine skips the trigger when a manual run uses pinned output.
	if (mode === 'manual' && trigger.triggerType === 'executeWorkflow') {
		return { node, items: [{ json: toSubWorkflowTriggerOutput(node, parsed.data) }] };
	}
	const pins = await buildCallableTriggerPinData(
		trigger,
		parsed.data,
		workflow,
		Container.get(GlobalConfig).generic.timezone,
	);
	return { node, items: pins[node.name] };
}

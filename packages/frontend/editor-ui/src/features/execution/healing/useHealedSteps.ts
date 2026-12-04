import { computed, toValue, type MaybeRefOrGetter } from 'vue';
import type { IRunData } from 'n8n-workflow';
import type { WorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import {
	isSameBrowserClick,
	singleMainParent,
} from '@/features/execution/healing/insertBrowserSteps';

export interface HealedTargetChange {
	/** What the step used before, such as `button "Send reminder"`. */
	before: string;
	/** What self-healing found, such as `button "Chase payment"`. */
	after: string;
	/** The parameters to set on the node. */
	parameters: Record<string, string>;
}

export interface AddedBrowserStep {
	/** The element to click, such as `button "More actions"`. */
	element: string;
	/** The parameters of the new Browser node. */
	parameters: Record<string, string>;
}

export interface HealedStep {
	nodeId: string;
	nodeName: string;
	intent: string;
	/** Not set when the node already uses the new element. */
	targetChange?: HealedTargetChange;
	/** Clicks that self-healing added before the step and that the workflow does not have yet. */
	addedSteps: AddedBrowserStep[];
	/** The node that the added steps go before: the healed node, or a click before it that is already there. */
	insertBefore: string;
}

const describe = (role: unknown, name: unknown) =>
	[role, typeof name === 'string' && name ? `"${name}"` : ''].filter(Boolean).join(' ');

/**
 * The added clicks that are not yet directly before the node. A click counts as there when a
 * Browser click on the same element sits in its place in the chain.
 */
function pendingAddedSteps(
	documentStore: WorkflowDocumentStore,
	nodeName: string,
	added: Array<Record<string, string>>,
): { pending: Array<Record<string, string>>; insertBefore: string } {
	let insertBefore = nodeName;
	let remaining = added.length;
	while (remaining > 0) {
		const parent = singleMainParent(documentStore, insertBefore);
		if (!parent || !isSameBrowserClick(parent, added[remaining - 1])) break;
		insertBefore = parent.name;
		remaining--;
	}
	return { pending: added.slice(0, remaining), insertBefore };
}

/**
 * The steps that self-healing repaired in a run and that the workflow does not yet use.
 * `documentStore` is the workflow that the changes would apply to.
 */
export function useHealedSteps(source: {
	runData: MaybeRefOrGetter<IRunData | undefined>;
	documentStore: MaybeRefOrGetter<WorkflowDocumentStore>;
}) {
	const steps = computed<HealedStep[]>(() => {
		const runData = toValue(source.runData);
		if (!runData) return [];
		const documentStore = toValue(source.documentStore);

		return Object.entries(runData).flatMap(([nodeName, runs]) => {
			const node = documentStore.getNodeByName(nodeName);
			const hint = runs.at(-1)?.hints?.find((item) => item.suggestedParameters);
			const suggested = hint?.suggestedParameters;
			if (!node || !suggested) return [];

			// The user may have applied or changed the step since the run.
			const upToDate = Object.entries(suggested).every(
				([key, value]) => (node.parameters[key] ?? '') === value,
			);
			const { pending, insertBefore } = pendingAddedSteps(
				documentStore,
				nodeName,
				hint?.suggestedNodesBefore ?? [],
			);
			if (upToDate && pending.length === 0) return [];

			return [
				{
					nodeId: node.id,
					nodeName,
					intent: typeof node.parameters.intent === 'string' ? node.parameters.intent : '',
					targetChange: upToDate
						? undefined
						: {
								before: describe(node.parameters.targetRole, node.parameters.targetName),
								after: describe(suggested.targetRole, suggested.targetName),
								parameters: suggested,
							},
					addedSteps: pending.map((parameters) => ({
						element: describe(parameters.targetRole, parameters.targetName),
						parameters,
					})),
					insertBefore,
				},
			];
		});
	});

	return { steps };
}

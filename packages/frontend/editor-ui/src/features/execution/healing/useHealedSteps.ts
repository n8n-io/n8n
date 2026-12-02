import { computed, toValue, type MaybeRefOrGetter } from 'vue';
import type { IRunData } from 'n8n-workflow';
import type { WorkflowDocumentStore } from '@/app/stores/workflowDocument.store';

export interface HealedStep {
	nodeId: string;
	nodeName: string;
	intent: string;
	/** What the step used before, such as `button "Send reminder"`. */
	before: string;
	/** What self-healing found, such as `button "Chase payment"`. */
	after: string;
	/** The parameters to set on the node. */
	parameters: Record<string, string>;
}

const describe = (role: unknown, name: unknown) =>
	[role, typeof name === 'string' && name ? `"${name}"` : ''].filter(Boolean).join(' ');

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
			const suggested = runs
				.at(-1)
				?.hints?.find((hint) => hint.suggestedParameters)?.suggestedParameters;
			if (!node || !suggested) return [];

			// The user may have applied or changed the step since the run.
			const upToDate = Object.entries(suggested).every(
				([key, value]) => (node.parameters[key] ?? '') === value,
			);
			if (upToDate) return [];

			return [
				{
					nodeId: node.id,
					nodeName,
					intent: typeof node.parameters.intent === 'string' ? node.parameters.intent : '',
					before: describe(node.parameters.targetRole, node.parameters.targetName),
					after: describe(suggested.targetRole, suggested.targetName),
					parameters: suggested,
				},
			];
		});
	});

	return { steps };
}

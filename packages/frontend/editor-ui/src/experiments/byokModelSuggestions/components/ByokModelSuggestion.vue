<script setup lang="ts">
import { N8nButton, N8nCallout, N8nIcon, N8nText } from '@n8n/design-system';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, watch } from 'vue';

import type { INodeUi } from '@/Interface';
import { useAiGateway } from '@/app/composables/useAiGateway';
import { useCanvasOperations } from '@/app/composables/useCanvasOperations';
import { useInstanceAiEditorCapability } from '@/app/composables/useInstanceAiEditorCapability';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { useByokModelSuggestionsStore } from '@/experiments/byokModelSuggestions/stores/byokModelSuggestions.store';
import {
	SUGGESTED_MODELS,
	getOwnCredentialType,
	isSuggestibleChatModel,
	type SuggestedModel,
} from '@/experiments/byokModelSuggestions/modelSuggestions';

const props = defineProps<{ node: INodeUi }>();

const i18n = useI18n();
const toast = useToast();
const aiGateway = useAiGateway();
const nodeTypesStore = useNodeTypesStore();
const canvasOperations = useCanvasOperations();
const instanceAiCapability = useInstanceAiEditorCapability();
const store = useByokModelSuggestionsStore();
const workflowDocumentStore = injectWorkflowDocumentStore();

function getLatestVersion(nodeType: string): number | undefined {
	const version = nodeTypesStore.getNodeType(nodeType)?.version;
	return Array.isArray(version) ? Math.max(...version) : version;
}

const ownCredentialType = computed(() => getOwnCredentialType(props.node.credentials));

const availableModels = computed(() =>
	SUGGESTED_MODELS.filter((model) => {
		const version = getLatestVersion(model.nodeType);
		return (
			version !== undefined &&
			aiGateway.isCredentialTypeSupported(model.credentialType) &&
			aiGateway.isNodeTypeVersionSupported(model.nodeType, version)
		);
	}),
);

/** Whether the suggestion applies, regardless of the variant. */
const isEligible = computed(
	() =>
		aiGateway.isEnabled.value &&
		isSuggestibleChatModel(props.node.type) &&
		!!ownCredentialType.value &&
		availableModels.value.length > 0,
);

const canCompare = computed(() => !!instanceAiCapability.openWorkflow);

watch(
	isEligible,
	(eligible) => {
		if (eligible) store.trackExposure();
	},
	{ immediate: true },
);

async function tryModel(model: SuggestedModel) {
	store.trackClicked(props.node.type, 'try_model', model.nodeType);
	// Close the panel first. When the panel switches directly to the new node, its
	// parameter inputs mount before the node is ready and do not load the model list.
	const ndvStore = useNDVStore(workflowDocumentStore.value.documentId);
	if (ndvStore.activeNode) {
		ndvStore.unsetActiveNodeName();
		await nextTick();
	}
	const { addedNodes } = await canvasOperations.addNodesAndConnections(
		[
			{
				type: model.nodeType,
				credentials: { [model.credentialType]: { id: null, name: '', __aiGatewayManaged: true } },
				openDetail: true,
			},
		],
		[],
		{ replaceNodeId: props.node.id, trackHistory: true },
	);
	if (addedNodes.length === 0) return;

	toast.showMessage({
		type: 'success',
		title: i18n.baseText('experiments.byokModelSuggestions.replaced.title'),
		message: i18n.baseText('experiments.byokModelSuggestions.replaced.message', {
			interpolate: { model: model.label },
		}),
	});
}

async function compareModels() {
	store.trackClicked(props.node.type, 'compare_models');
	await instanceAiCapability.openWorkflow?.('byok_model_suggestion', {
		message: i18n.baseText('experiments.byokModelSuggestions.compare.message'),
		prefillType: 'byok_model_comparison',
	});
}
</script>

<template>
	<N8nCallout
		v-if="isEligible && store.shouldShowSuggestion"
		theme="secondary"
		icon="sparkles"
		:class="$style.callout"
		data-test-id="byok-model-suggestion"
	>
		<div :class="$style.content">
			<N8nText bold size="small">
				{{ i18n.baseText('experiments.byokModelSuggestions.title') }}
			</N8nText>
			<N8nText size="small">
				{{ i18n.baseText('experiments.byokModelSuggestions.description') }}
			</N8nText>
			<div :class="$style.actions">
				<N8nButton
					v-for="model in availableModels"
					:key="model.nodeType"
					variant="outline"
					size="small"
					:label="
						i18n.baseText('experiments.byokModelSuggestions.tryModel', {
							interpolate: { model: model.label },
						})
					"
					:data-test-id="`byok-model-suggestion-try-${model.label.toLowerCase()}`"
					data-attr="byok-model-suggestion-try"
					@click="tryModel(model)"
				/>
				<N8nButton
					v-if="canCompare"
					variant="ghost"
					size="small"
					:label="i18n.baseText('experiments.byokModelSuggestions.compare')"
					data-test-id="byok-model-suggestion-compare"
					data-attr="byok-model-suggestion-compare"
					@click="compareModels"
				/>
			</div>
		</div>
		<template #trailingContent>
			<N8nIcon
				icon="x"
				size="small"
				class="clickable"
				:title="i18n.baseText('experiments.byokModelSuggestions.dismiss')"
				data-test-id="byok-model-suggestion-dismiss"
				@click="store.dismiss(props.node.type)"
			/>
		</template>
	</N8nCallout>
</template>

<style lang="scss" module>
.callout {
	margin-top: var(--spacing--sm);
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.actions {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
	margin-top: var(--spacing--3xs);
}
</style>

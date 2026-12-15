<script setup lang="ts">
import {
	N8nButton,
	N8nIcon,
	N8nIconButton,
	N8nLink,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { computed, h, nextTick, watch } from 'vue';
import { I18nT } from 'vue-i18n';
import { deepCopy } from 'n8n-workflow';

import type { AddedNode, INodeUi } from '@/Interface';
import { useAiGateway } from '@/app/composables/useAiGateway';
import { useCanvasOperations } from '@/app/composables/useCanvasOperations';
import { useInstanceAiEditorCapability } from '@/app/composables/useInstanceAiEditorCapability';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { useByokModelSuggestionsStore } from '@/experiments/byokModelSuggestions/stores/byokModelSuggestions.store';
import {
	SUGGESTED_MODELS,
	getCheaperModelOffers,
	getCurrentCatalogIds,
	getCurrentModel,
	getOwnCredentialType,
	isSuggestibleChatModel,
	type ModelOffer,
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

const currentModel = computed(() => getCurrentModel(props.node.parameters));
const currentCatalogIds = computed(() =>
	getCurrentCatalogIds(props.node.type, props.node.parameters),
);

/** Whether a suggestion can apply. The prices then decide if a model is cheap enough. */
const canSuggest = computed(
	() =>
		aiGateway.isEnabled.value &&
		isSuggestibleChatModel(props.node.type) &&
		!!ownCredentialType.value &&
		availableModels.value.length > 0 &&
		currentCatalogIds.value.length > 0,
);

watch(
	[canSuggest, currentCatalogIds],
	([can]) => {
		if (!can) return;
		void store.loadPrices(currentCatalogIds.value);
	},
	{ immediate: true },
);

/** Models that cost at least 20% less than the current one, at most one per family. */
const offers = computed<ModelOffer[]>(() =>
	canSuggest.value
		? getCheaperModelOffers(currentCatalogIds.value, availableModels.value, store.prices)
		: [],
);

/** Whether the suggestion applies, regardless of the variant. */
const isEligible = computed(() => offers.value.length > 0);

/** The one model to show. Kimi comes first; Compare shows all options. */
const bestOffer = computed<ModelOffer | undefined>(() => offers.value[0]);

const canCompare = computed(() => !!instanceAiCapability.openWorkflow);

watch(
	isEligible,
	(eligible) => {
		if (eligible) store.trackExposure();
	},
	{ immediate: true },
);

/** The provider part of a chat model node name, such as "OpenAI" for "OpenAI Chat Model". */
function getProviderName(node: Pick<INodeUi, 'type' | 'typeVersion' | 'name'>): string {
	const displayName = nodeTypesStore.getNodeType(node.type, node.typeVersion)?.displayName;
	return displayName?.replace(/\s+Chat Model$/i, '') || displayName || node.name;
}

/** Close the panel, so a node that opens next mounts with its node type ready. */
async function closePanel() {
	const ndvStore = useNDVStore(workflowDocumentStore.value.documentId);
	if (!ndvStore.activeNode) return;
	ndvStore.unsetActiveNodeName();
	await nextTick();
}

function toSuggested(offer: ModelOffer) {
	return {
		nodeType: offer.suggestion.nodeType,
		model: offer.candidate.model,
		savingsPercent: offer.savingsPercent,
	};
}

async function switchBack(original: AddedNode, replacementId: string, offer: ModelOffer) {
	if (!workflowDocumentStore.value.getNodeById(replacementId)) return;
	store.trackClicked(original.type, 'switch_back', toSuggested(offer));
	await closePanel();
	await canvasOperations.addNodesAndConnections([original], [], {
		replaceNodeId: replacementId,
		trackHistory: true,
	});
}

async function tryModel(offer: ModelOffer) {
	const { suggestion, candidate } = offer;
	store.trackClicked(props.node.type, 'try_model', toSuggested(offer));
	// Keep a copy, so the user can switch back to this node from the toast.
	const original: AddedNode = {
		type: props.node.type,
		typeVersion: props.node.typeVersion,
		name: props.node.name,
		parameters: deepCopy(props.node.parameters),
		...(props.node.credentials && { credentials: deepCopy(props.node.credentials) }),
	};
	const provider = getProviderName(props.node);
	// When the panel switches directly to the new node, its parameter inputs mount
	// before the node is ready and do not load the model list.
	await closePanel();
	const { addedNodes } = await canvasOperations.addNodesAndConnections(
		[
			{
				type: suggestion.nodeType,
				parameters: { model: candidate.model },
				credentials: {
					[suggestion.credentialType]: { id: null, name: '', __aiGatewayManaged: true },
				},
				openDetail: true,
			},
		],
		[],
		{ replaceNodeId: props.node.id, trackHistory: true },
	);
	const replacement = addedNodes[0];
	if (!replacement) return;

	const notification = toast.showMessage({
		type: 'success',
		duration: 10000,
		title: i18n.baseText('experiments.byokModelSuggestions.replaced.title'),
		message: h('span', [
			i18n.baseText('experiments.byokModelSuggestions.replaced.message', {
				interpolate: { model: candidate.label },
			}),
			' ',
			h(
				N8nLink,
				{
					size: 'small',
					'data-test-id': 'byok-model-suggestion-switch-back',
					onClick: (event: MouseEvent) => {
						event.preventDefault();
						notification.close();
						void switchBack(original, replacement.id, offer);
					},
				},
				() =>
					i18n.baseText('experiments.byokModelSuggestions.replaced.switchBack', {
						interpolate: { provider },
					}),
			),
		]),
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
	<div
		v-if="bestOffer && store.shouldShowSuggestion"
		:class="$style.suggestion"
		data-test-id="byok-model-suggestion"
	>
		<N8nIcon icon="sparkles" size="small" :class="$style.icon" />
		<N8nText size="small" :class="$style.text">
			<I18nT keypath="experiments.byokModelSuggestions.offer" scope="global">
				<template #model>
					<strong>{{ bestOffer.candidate.label }}</strong>
				</template>
				<template #savings>{{ bestOffer.savingsPercent }}</template>
			</I18nT>
		</N8nText>
		<N8nTooltip placement="top">
			<template #content>
				{{
					i18n.baseText('experiments.byokModelSuggestions.tooltip', {
						interpolate: { model: currentModel ?? '' },
					})
				}}
			</template>
			<N8nIcon icon="circle-help" size="small" :class="$style.muted" />
		</N8nTooltip>
		<N8nButton
			variant="outline"
			size="xsmall"
			:label="i18n.baseText('experiments.byokModelSuggestions.tryIt')"
			data-test-id="byok-model-suggestion-try"
			data-attr="byok-model-suggestion-try"
			@click="tryModel(bestOffer)"
		/>
		<N8nLink
			v-if="canCompare"
			size="small"
			data-test-id="byok-model-suggestion-compare"
			data-attr="byok-model-suggestion-compare"
			@click="compareModels"
		>
			{{ i18n.baseText('experiments.byokModelSuggestions.compare') }}
		</N8nLink>
		<N8nIconButton
			icon="x"
			variant="ghost"
			size="xsmall"
			:aria-label="i18n.baseText('experiments.byokModelSuggestions.dismiss')"
			data-test-id="byok-model-suggestion-dismiss"
			@click="store.dismiss(props.node.type)"
		/>
	</div>
</template>

<style lang="scss" module>
.suggestion {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-top: var(--spacing--sm);
	padding: var(--spacing--2xs) var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--color--background--light-2);
}

.icon {
	flex-shrink: 0;
	color: var(--color--secondary);
}

.text {
	flex: 1;
	min-width: 0;
}

.muted {
	flex-shrink: 0;
	color: var(--color--text--tint-1);
}
</style>

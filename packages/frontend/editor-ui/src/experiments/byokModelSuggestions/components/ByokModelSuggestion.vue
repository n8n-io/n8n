<script setup lang="ts">
import { N8nButton, N8nIcon, N8nIconButton, N8nText, N8nTooltip } from '@n8n/design-system';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { isNodeTypeRestricted } from '@n8n/frontend-module-type-availability-policies';
import pick from 'lodash/pick';
import { computed, h, nextTick, watch } from 'vue';
import { I18nT } from 'vue-i18n';
import { deepCopy } from 'n8n-workflow';

import type { AddedNode, INodeUi } from '@/Interface';
import { useAiGateway } from '@/app/composables/useAiGateway';
import { useCanvasOperations } from '@/app/composables/useCanvasOperations';
import { useEditorContext } from '@/app/composables/useEditorContext';
import { useInstanceAiEditorCapability } from '@/app/composables/useInstanceAiEditorCapability';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { injectCanvasEventBus } from '@/features/workflows/canvas/canvas.eventBus';
import { useGatewayCreditsByokFallbackStore } from '@/experiments/gatewayCreditsByokFallback/stores/gatewayCreditsByokFallback.store';
import { useByokModelSuggestionsStore } from '@/experiments/byokModelSuggestions/stores/byokModelSuggestions.store';
import {
	SUGGESTED_MODELS,
	getCheaperModelOffers,
	getCurrentCatalogIds,
	getCurrentModel,
	getOwnCredentialType,
	getPortableOptions,
	isSuggestibleChatModel,
	refersToNode,
	usesProviderFeatures,
	type ModelOffer,
} from '@/experiments/byokModelSuggestions/modelSuggestions';

/** Settings that do not depend on the model. The replacement keeps them. */
const NODE_SETTINGS = [
	'disabled',
	'notes',
	'notesInFlow',
	'onError',
	'retryOnFail',
	'maxTries',
	'waitBetweenTries',
] as const;

const props = defineProps<{ node: INodeUi }>();

const i18n = useI18n();
const toast = useToast();
const aiGateway = useAiGateway();
const nodeTypesStore = useNodeTypesStore();
const credentialsStore = useCredentialsStore();
const canvasOperations = useCanvasOperations();
const canvasEventBus = injectCanvasEventBus();
const { instanceAi } = useEditorContext();
const instanceAiReady = useInstanceAiReady();
const instanceAiCapability = useInstanceAiEditorCapability();
const settingsStore = useSettingsStore();
const store = useByokModelSuggestionsStore();
const backupStore = useGatewayCreditsByokFallbackStore();
const workflowDocumentStore = injectWorkflowDocumentStore();

function getLatestVersion(nodeType: string): number | undefined {
	const version = nodeTypesStore.getNodeType(nodeType)?.version;
	return Array.isArray(version) ? Math.max(...version) : version;
}

const ownCredential = computed(() => {
	const type = getOwnCredentialType(props.node.credentials);
	const id = type && props.node.credentials?.[type]?.id;
	const credential = id ? credentialsStore.getCredentialById(id) : undefined;
	// n8n made and pays for a managed credential, such as the free OpenAI credits.
	return credential?.isManaged ? undefined : credential;
});

const availableModels = computed(() =>
	SUGGESTED_MODELS.filter((model) => {
		const version = getLatestVersion(model.nodeType);
		return (
			version !== undefined &&
			!isNodeTypeRestricted(model.nodeType) &&
			aiGateway.canServeCredentialType(model.credentialType) &&
			aiGateway.isNodeTypeVersionSupported(model.nodeType, version)
		);
	}),
);

const currentModel = computed(() => getCurrentModel(props.node.parameters));
const currentCatalogIds = computed(() =>
	getCurrentCatalogIds(props.node.type, props.node.parameters),
);

const isReferencedByName = computed(() =>
	workflowDocumentStore.value.allNodes.some(({ parameters }) =>
		refersToNode(parameters, props.node.name),
	),
);

/** Whether the node can get a suggestion. Outside the experiment this is always false. */
const isNodeSuitable = computed(
	() =>
		store.isInExperiment &&
		aiGateway.isEnabled.value &&
		(aiGateway.balance.value ?? 0) > 0 &&
		isSuggestibleChatModel(props.node.type) &&
		!usesProviderFeatures(props.node.parameters) &&
		availableModels.value.length > 0 &&
		currentCatalogIds.value.length > 0 &&
		!isReferencedByName.value,
);

watch(
	() => (isNodeSuitable.value ? ownCredential.value : undefined),
	(credential) => {
		if (credential) void backupStore.checkAvailability(credential);
	},
	{ immediate: true },
);

/**
 * Whether a suggestion can apply. The prices then decide if a model is cheap enough.
 * A custom URL is often a company proxy, and its prices are not the list prices.
 */
const canSuggest = computed(
	() =>
		isNodeSuitable.value &&
		!!ownCredential.value &&
		backupStore.usesDefaultUrl(ownCredential.value),
);

// The ids are a new array after each parameter edit, so compare them by value.
watch(
	[canSuggest, () => currentCatalogIds.value.join(',')],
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

const canCompare = computed(
	() =>
		instanceAi.value &&
		instanceAiReady.value &&
		settingsStore.isAiDataSharingEnabled &&
		!!instanceAiCapability.openWorkflow,
);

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

/** Select the new node, because the focus panel shows the selected node. */
function selectNode(id: string) {
	// The canvas renders the new node first.
	setTimeout(() => canvasEventBus.emit('nodes:select', { ids: [id] }));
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
	const { addedNodes } = await canvasOperations.addNodesAndConnections([original], [], {
		replaceNodeId: replacementId,
		trackHistory: true,
	});
	if (addedNodes[0]) selectNode(addedNodes[0].id);
}

async function tryModel(offer: ModelOffer) {
	const { suggestion, candidate } = offer;
	store.trackClicked(props.node.type, 'try_model', toSuggested(offer));
	// Keep a full copy, so the user can switch back to this node from the toast. The
	// replacement gets a new id and keeps the position of the node that it replaces.
	const { id: _id, position: _position, ...snapshot } = deepCopy(props.node);
	const original: AddedNode = snapshot;
	const provider = getProviderName(props.node);
	// When the panel switches directly to the new node, its parameter inputs mount
	// before the node is ready and do not load the model list.
	await closePanel();
	const { addedNodes } = await canvasOperations.addNodesAndConnections(
		[
			{
				...pick(original, NODE_SETTINGS),
				type: suggestion.nodeType,
				parameters: { model: candidate.model, ...getPortableOptions(props.node.parameters) },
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
	selectNode(replacement.id);

	const notification = toast.showMessage({
		type: 'success',
		duration: 0,
		// The user decides after a run whether to keep the model.
		keepOnRun: true,
		title: i18n.baseText('experiments.byokModelSuggestions.replaced.title'),
		message: h('span', [
			i18n.baseText('experiments.byokModelSuggestions.replaced.message', {
				interpolate: { model: candidate.label },
			}),
			' ',
			h(N8nButton, {
				variant: 'ghost',
				size: 'xsmall',
				label: i18n.baseText('experiments.byokModelSuggestions.replaced.switchBack', {
					interpolate: { provider },
				}),
				'data-test-id': 'byok-model-suggestion-switch-back',
				onClick: () => {
					notification.close();
					void switchBack(original, replacement.id, offer);
				},
			}),
		]),
	});
}

let isHandingOff = false;

async function compareModels() {
	// The hand-off saves the workflow first, so a second click must not start a second thread.
	if (isHandingOff) return;
	isHandingOff = true;
	store.trackClicked(props.node.type, 'compare_models');
	try {
		await instanceAiCapability.openWorkflow?.('byok_model_suggestion', {
			message: i18n.baseText('experiments.byokModelSuggestions.compare.message'),
			prefillType: 'byok_model_comparison',
		});
	} finally {
		isHandingOff = false;
	}
}
</script>

<template>
	<div
		v-if="bestOffer && store.shouldShowSuggestion"
		:class="$style.suggestion"
		data-test-id="byok-model-suggestion"
	>
		<N8nIcon icon="sparkles" size="small" :class="$style.icon" />
		<N8nText step="xs" :class="$style.text">
			<I18nT keypath="experiments.byokModelSuggestions.offer" scope="global">
				<template #model>
					<N8nText tag="strong" step="xs" bold>{{ bestOffer.candidate.label }}</N8nText>
				</template>
				<template #savings>{{ bestOffer.savingsPercent }}</template>
			</I18nT>
		</N8nText>
		<N8nTooltip as-child placement="top">
			<template #content>
				<I18nT keypath="experiments.byokModelSuggestions.tooltip" scope="global">
					<template #model>{{ currentModel }}</template>
				</I18nT>
			</template>
			<N8nIconButton
				icon="circle-help"
				variant="ghost"
				size="xsmall"
				:aria-label="i18n.baseText('experiments.byokModelSuggestions.priceInfo')"
				data-test-id="byok-model-suggestion-price-info"
			/>
		</N8nTooltip>
		<N8nButton
			variant="outline"
			size="xsmall"
			:label="i18n.baseText('experiments.byokModelSuggestions.tryIt')"
			data-test-id="byok-model-suggestion-try"
			data-attr="byok-model-suggestion-try"
			@click="tryModel(bestOffer)"
		/>
		<N8nButton
			v-if="canCompare"
			variant="ghost"
			size="xsmall"
			:label="i18n.baseText('experiments.byokModelSuggestions.compare')"
			data-test-id="byok-model-suggestion-compare"
			data-attr="byok-model-suggestion-compare"
			@click="compareModels"
		/>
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
</style>

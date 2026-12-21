<script setup lang="ts">
/**
 * Starts a model comparison: the gold cases to replay (all, or the ones that stay checked), the
 * models to compare with, and the runs for each case. It shows a rough size and cost before the
 * click. A comparison spends the credits of the user, so the size is never a surprise.
 */
import type { ModelComparisonEstimate, ModelRef } from '@n8n/api-types';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import {
	N8nButton,
	N8nCallout,
	N8nCheckbox,
	N8nIconButton,
	N8nInput,
	N8nTag,
	N8nText,
} from '@n8n/design-system';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { useI18n } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { useDebounceFn } from '@vueuse/core';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { useUIStore } from '@/app/stores/ui.store';
import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';
import type { StartComparisonInput } from '@/features/agents/agentComparisons.api';
import { useAgentModelCredentials } from '@/features/agents/composables/useAgentModelCredentials';
import { useModelCatalog } from '@/features/agents/composables/useModelCatalog';
import {
	AGENT_BUILDER_VIEW,
	COMPARISON_QUERY_PARAM,
	COMPARISON_REPEATS,
	IMPROVE_SECTION_KEY,
} from '@/features/agents/constants';
import type { AgentModelProvider, AgentModelSelection } from '@/features/agents/model-providers';
import { formatCostUsd } from '@/features/agents/utils/comparison-format';
import { sanitizeModelId } from '@/features/agents/utils/model-string';

import AgentModelSelector from './AgentModelSelector.vue';
import AgentModal from './modals/AgentModal.vue';

const props = defineProps<{
	modalName: string;
	data: {
		projectId: string;
		agentId: string;
		/**
		 * Opens the report of the new comparison. Without it, the modal opens the report in the
		 * Improve tab through the URL. An embedded builder must not change the URL of its host.
		 */
		onStarted?: (comparisonId: string) => void;
	};
}>();

const i18n = useI18n();
const router = useRouter();
const uiStore = useUIStore();
const usersStore = useUsersStore();
const goldCasesStore = useAgentGoldCasesStore();
const comparisonsStore = useAgentComparisonsStore();

const projectId = computed(() => props.data.projectId);
const agentId = computed(() => props.data.agentId);
const modalOpen = computed(() => uiStore.modalsById[props.modalName]?.open === true);

const { ensureLoaded, getModelsForPicker, isLoading } = useModelCatalog();
const { credentialsByProvider, selectCredential } = useAgentModelCredentials(
	usersStore.currentUserId ?? 'anonymous',
	projectId,
);
const modelsByProvider = computed(() => getModelsForPicker(credentialsByProvider.value));

// The cases the user unchecked. Every case starts checked, also one that loads later.
const unchecked = ref(new Set<string>());
const models = ref<ModelRef[]>([]);
const repeats = ref<number>(COMPARISON_REPEATS.default);
const estimate = ref<ModelComparisonEstimate | null>(null);
const estimateError = ref<string | null>(null);
const startError = ref<string | null>(null);
const starting = ref(false);

// The store can hold the cases of another agent, for example when the modal opens from the
// comparisons list. The modal shows cases and allows a comparison only after its own load succeeds.
const casesLoad = ref<'loading' | 'loaded' | 'failed'>('loading');
let casesRequest = 0;
const goldCases = computed(() =>
	casesLoad.value === 'loaded' && goldCasesStore.isLoadedFor(projectId.value, agentId.value)
		? goldCasesStore.goldCases
		: [],
);
const selectedIds = computed(() =>
	goldCases.value.map(({ id }) => id).filter((id) => !unchecked.value.has(id)),
);

const input = computed<StartComparisonInput>(() => ({
	models: models.value,
	repeats: repeats.value,
	// Without ids the comparison runs all gold cases, also those that the user marks later.
	goldCaseIds: selectedIds.value.length < goldCases.value.length ? selectedIds.value : undefined,
}));

const error = computed(() => startError.value ?? estimateError.value);
const canCompare = computed(
	() =>
		casesLoad.value === 'loaded' &&
		models.value.length > 0 &&
		selectedIds.value.length > 0 &&
		!starting.value &&
		!estimateError.value,
);

/**
 * The newest start. A start that ends after the modal closed, or opened again for another agent,
 * changes nothing in the modal and does not navigate.
 */
let startRequest = 0;

function reset() {
	startRequest += 1;
	starting.value = false;
	unchecked.value = new Set();
	models.value = [];
	repeats.value = COMPARISON_REPEATS.default;
	estimate.value = null;
	estimateError.value = null;
	startError.value = null;
}

async function loadCases() {
	// A response for an agent that the modal left must not change the state.
	const own = ++casesRequest;
	casesLoad.value = 'loading';
	try {
		await goldCasesStore.load(projectId.value, agentId.value);
		if (own !== casesRequest) return;
		// Another view can load another agent at the same time. Then the cases are not for this agent.
		casesLoad.value = goldCasesStore.isLoadedFor(projectId.value, agentId.value)
			? 'loaded'
			: 'failed';
	} catch {
		if (own === casesRequest) casesLoad.value = 'failed';
	}
}

watch(
	[modalOpen, projectId, agentId],
	([open]) => {
		if (!open) {
			casesRequest += 1;
			startRequest += 1;
			return;
		}
		reset();
		void loadCases();
		if (projectId.value) void ensureLoaded(projectId.value);
	},
	{ immediate: true },
);

function toggleCase(id: string, checked: boolean) {
	const next = new Set(unchecked.value);
	if (checked) next.delete(id);
	else next.add(id);
	unchecked.value = next;
}

function onModelPicked(selection: AgentModelSelection) {
	// The picker asks for a credential when the provider has none.
	const credential = credentialsByProvider.value?.[selection.provider];
	if (!credential) return;
	const model = `${selection.provider}/${sanitizeModelId(selection.provider, selection.model)}`;
	if (models.value.some((item) => item.model === model && item.credential === credential)) return;
	models.value = [...models.value, { model, credential }];
}

function onSelectCredential(provider: AgentModelProvider, credentialId: string | null) {
	selectCredential(provider, credentialId);
}

function removeModel(model: ModelRef) {
	models.value = models.value.filter(
		(item) => !(item.model === model.model && item.credential === model.credential),
	);
}

function onRepeatsInput(value: string | number) {
	const count = Math.round(Number(value));
	repeats.value = Number.isNaN(count)
		? COMPARISON_REPEATS.default
		: Math.min(COMPARISON_REPEATS.max, Math.max(COMPARISON_REPEATS.min, count));
}

// A response for an older choice must not replace the estimate of the newest one.
let estimateRequest = 0;
const runEstimate = useDebounceFn(async () => {
	const own = ++estimateRequest;
	if (models.value.length === 0 || selectedIds.value.length === 0) {
		estimate.value = null;
		estimateError.value = null;
		return;
	}
	try {
		const result = await comparisonsStore.estimate(projectId.value, agentId.value, input.value);
		if (own !== estimateRequest) return;
		estimate.value = result;
		estimateError.value = null;
	} catch (cause) {
		if (own !== estimateRequest) return;
		estimate.value = null;
		estimateError.value = getErrorMessage(cause);
	}
}, getDebounceTime(DEBOUNCE_TIME.INPUT.TEXT_CHANGE));

watch([models, repeats, selectedIds], () => {
	estimateRequest += 1;
	startError.value = null;
	void runEstimate();
});

const estimateText = computed(() => {
	const current = estimate.value;
	if (!current) return '';
	return current.estimatedCostUsd === null
		? i18n.baseText('agentComparison.modal.estimateUnknown', {
				interpolate: { runs: current.runs },
			})
		: i18n.baseText('agentComparison.modal.estimate', {
				interpolate: { runs: current.runs, cost: formatCostUsd(current.estimatedCostUsd) },
			});
});

function closeModal() {
	uiStore.closeModal(props.modalName);
}

async function onCompare() {
	if (!canCompare.value) return;
	const own = ++startRequest;
	// The values of this start. The modal can open again for another agent while it runs.
	const { onStarted } = props.data;
	const project = projectId.value;
	const agent = agentId.value;
	starting.value = true;
	startError.value = null;
	try {
		const { id } = await comparisonsStore.start(project, agent, input.value);
		// The caller gets every start, also a late one, and checks that it still applies.
		if (onStarted) onStarted(id);
		if (own !== startRequest) return;
		// Without a caller, the report opens in the Improve tab of the agent.
		if (!onStarted) {
			await router.push({
				name: AGENT_BUILDER_VIEW,
				params: { projectId: project, agentId: agent },
				query: { section: IMPROVE_SECTION_KEY, [COMPARISON_QUERY_PARAM]: id },
			});
		}
		closeModal();
	} catch (cause) {
		if (own === startRequest) startError.value = getErrorMessage(cause);
	} finally {
		if (own === startRequest) starting.value = false;
	}
}
</script>

<template>
	<AgentModal
		:open="modalOpen"
		:title="i18n.baseText('agentComparison.modal.title')"
		size="large"
		:busy="starting"
		data-testid="agent-model-comparison-modal"
		@update:open="!$event && closeModal()"
	>
		<div :class="$style.content">
			<N8nText size="small" color="text-base">
				{{ i18n.baseText('agentComparison.modal.description') }}
			</N8nText>

			<section :class="$style.section">
				<N8nText bold>{{ i18n.baseText('agentComparison.modal.cases') }}</N8nText>
				<div :class="$style.cases" data-test-id="comparison-modal-cases">
					<N8nCallout
						v-if="casesLoad === 'failed'"
						theme="danger"
						data-test-id="comparison-modal-cases-error"
					>
						{{ i18n.baseText('agentSessions.goldCase.loadError.title') }}
						<template #trailingContent>
							<N8nButton
								variant="outline"
								size="small"
								icon="refresh-cw"
								data-test-id="comparison-modal-cases-retry"
								@click="loadCases"
							>
								{{ i18n.baseText('generic.retry') }}
							</N8nButton>
						</template>
					</N8nCallout>
					<N8nText
						v-else-if="casesLoad === 'loading'"
						size="small"
						color="text-light"
						data-test-id="comparison-modal-cases-loading"
					>
						{{ i18n.baseText('agentComparison.modal.casesLoading') }}
					</N8nText>
					<N8nText v-else-if="goldCases.length === 0" size="small" color="text-light">
						{{ i18n.baseText('agentComparison.modal.casesEmpty') }}
					</N8nText>
					<N8nCheckbox
						v-for="goldCase in goldCases"
						:key="goldCase.id"
						:model-value="!unchecked.has(goldCase.id)"
						:label="goldCase.firstUserMessage || goldCase.threadId"
						@update:model-value="toggleCase(goldCase.id, $event === true)"
					/>
				</div>
			</section>

			<section :class="$style.section">
				<N8nText bold>{{ i18n.baseText('agentComparison.modal.models') }}</N8nText>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('agentComparison.modal.modelsHint') }}
				</N8nText>
				<ul :class="$style.models">
					<li v-for="item in models" :key="`${item.model}@${item.credential}`">
						<N8nTag
							:text="item.model"
							:clickable="false"
							size="md"
							data-test-id="comparison-modal-model"
						>
							<template #tag>
								<span :class="$style.model">
									{{ item.model }}
									<N8nIconButton
										icon="x"
										variant="ghost"
										size="xsmall"
										:aria-label="
											i18n.baseText('agentComparison.modal.removeModel', {
												interpolate: { model: item.model },
											})
										"
										data-test-id="comparison-modal-remove-model"
										@click="removeModel(item)"
									/>
								</span>
							</template>
						</N8nTag>
					</li>
				</ul>
				<!-- The picker is an "add" control: it has no selection, and every pick joins the list. -->
				<AgentModelSelector
					:selected-model="null"
					:credentials="credentialsByProvider"
					:models-by-provider="modelsByProvider"
					:is-loading="isLoading"
					:project-id="projectId"
					credential-modal-append-to-body
					data-test-id="comparison-modal-model-selector"
					@change="onModelPicked"
					@select-credential="onSelectCredential"
				/>
			</section>

			<section :class="$style.section">
				<N8nText bold>{{ i18n.baseText('agentComparison.modal.repeats') }}</N8nText>
				<N8nInput
					type="number"
					:model-value="repeats"
					:min="COMPARISON_REPEATS.min"
					:max="COMPARISON_REPEATS.max"
					data-test-id="comparison-modal-repeats"
					@update:model-value="onRepeatsInput"
				/>
			</section>

			<N8nText v-if="estimateText" size="small" data-test-id="comparison-modal-estimate">
				{{ estimateText }}
			</N8nText>
			<N8nText v-if="error" size="small" color="danger" data-test-id="comparison-modal-error">
				{{ error }}
			</N8nText>
			<!-- Fixed advice, not an urgent error: a note, not an alert. -->
			<N8nCallout theme="warning" role="note" data-test-id="comparison-modal-warning">
				{{ i18n.baseText('agentComparison.modal.warning') }}
			</N8nCallout>
		</div>
		<template #footerActions>
			<N8nButton
				variant="solid"
				:disabled="!canCompare"
				:loading="starting"
				data-test-id="comparison-modal-compare"
				@click="onCompare"
			>
				{{ i18n.baseText('agentComparison.modal.compare') }}
			</N8nButton>
		</template>
	</AgentModal>
</template>

<style module lang="scss">
.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.cases {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	max-height: 12rem;
	overflow-y: auto;
}

.models {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.model {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}
</style>

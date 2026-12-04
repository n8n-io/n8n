<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
	N8nButton,
	N8nCheckbox,
	N8nCombobox2,
	N8nSelect2,
	N8nText,
	type ComboboxItem,
	type SelectItem,
} from '@n8n/design-system';
import {
	N8N_ROUTER_TARGET_PROVIDERS,
	N8N_ROUTER_TIERS,
	type N8nRouterCustomPreset,
	type N8nRouterTier,
} from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	type AgentModelsByProvider,
} from '@/features/agents/model-providers';
import AgentModal from './modals/AgentModal.vue';

type TargetProvider = (typeof N8N_ROUTER_TARGET_PROVIDERS)[number];
type TierChoice = { provider: TargetProvider; model: string };

const props = withDefaults(
	defineProps<{
		open: boolean;
		/** The saved preset in edit mode. Absent for a new preset. */
		preset?: N8nRouterCustomPreset | null;
		/** Models that the agent can use, for each provider. */
		modelsByProvider: AgentModelsByProvider;
		disabled?: boolean;
	}>(),
	{ preset: null, disabled: false },
);

const emit = defineEmits<{
	'update:open': [open: boolean];
	save: [preset: N8nRouterCustomPreset];
}>();

const i18n = useI18n();

/** Router targets that have models to offer. */
const providers = computed<TargetProvider[]>(() =>
	N8N_ROUTER_TARGET_PROVIDERS.filter(
		(provider) => (props.modelsByProvider[provider]?.models.length ?? 0) > 0,
	),
);

const useJudge = ref(false);
const useFallback = ref(false);
const submitted = ref(false);
const tiers = reactive<Record<N8nRouterTier, TierChoice>>({
	simple: { provider: 'openai', model: '' },
	moderate: { provider: 'openai', model: '' },
	complex: { provider: 'openai', model: '' },
});

watch(
	() => props.open,
	(open) => {
		if (!open) return;
		submitted.value = false;
		useJudge.value = props.preset?.useJudge === true;
		useFallback.value = props.preset?.fallback === true;
		const fallback = providers.value[0] ?? 'openai';
		for (const tier of N8N_ROUTER_TIERS) {
			const saved = props.preset?.tiers[tier];
			tiers[tier] = saved ? { ...saved } : { provider: fallback, model: '' };
		}
	},
	{ immediate: true },
);

function modelsFor(provider: TargetProvider) {
	return props.modelsByProvider[provider]?.models ?? [];
}

const providerItems = computed<SelectItem[]>(() =>
	providers.value.map((provider) => ({
		value: provider,
		label: AGENT_MODEL_PROVIDER_DEFINITIONS[provider].displayName,
	})),
);

function modelItems(provider: TargetProvider): ComboboxItem[] {
	return modelsFor(provider).map((option) => ({ value: option.model, label: option.name }));
}

function onModelChange(tier: N8nRouterTier, model: unknown) {
	tiers[tier].model = typeof model === 'string' ? model : '';
}

function isTargetProvider(value: unknown): value is TargetProvider {
	return (N8N_ROUTER_TARGET_PROVIDERS as readonly unknown[]).includes(value);
}

function onProviderChange(tier: N8nRouterTier, provider: unknown) {
	if (!isTargetProvider(provider)) return;
	const keepModel = modelsFor(provider).some((m) => m.model === tiers[tier].model);
	tiers[tier] = { provider, model: keepModel ? tiers[tier].model : '' };
}

function tierError(tier: N8nRouterTier): boolean {
	return submitted.value && tiers[tier].model === '';
}

const isValid = computed(() => N8N_ROUTER_TIERS.every((tier) => tiers[tier].model !== ''));

function errorId(tier: N8nRouterTier): string {
	return `agent-n8n-router-model-error-${tier}`;
}

/** Move focus to the model select of the first tier that has no model. */
function focusFirstInvalidTier() {
	const tier = N8N_ROUTER_TIERS.find(tierError);
	if (!tier) return;
	const root = document.querySelector<HTMLElement>(
		`[data-testid="agent-n8n-router-model-${tier}"]`,
	);
	(root?.querySelector('input') ?? root)?.focus();
}

function onSave() {
	submitted.value = true;
	if (!isValid.value) {
		focusFirstInvalidTier();
		return;
	}
	emit('save', {
		// The name is not editable: keep a saved label, or use the default one.
		label: props.preset?.label ?? i18n.baseText('agents.n8nRouterPreset.defaultName'),
		tiers: {
			simple: { ...tiers.simple },
			moderate: { ...tiers.moderate },
			complex: { ...tiers.complex },
		},
		...(useJudge.value && { useJudge: true }),
		...(useFallback.value && { fallback: true }),
	});
	emit('update:open', false);
}
</script>

<template>
	<AgentModal
		:open="open"
		:title="i18n.baseText('agents.n8nRouterPreset.defaultName')"
		data-testid="agent-n8n-router-preset-modal"
		@update:open="emit('update:open', $event)"
	>
		<div :class="$style.content">
			<N8nText step="sm" color="text-light">
				{{ i18n.baseText('agents.n8nRouterPreset.intro') }}
			</N8nText>

			<div :class="$style.tiers">
				<div
					v-for="tier in N8N_ROUTER_TIERS"
					:key="tier"
					:class="$style.tier"
					:data-testid="`agent-n8n-router-tier-${tier}`"
				>
					<div :class="$style.tierHeading">
						<N8nText step="sm" bold>
							{{ i18n.baseText(`agents.n8nRouterPreset.tier.${tier}.label`) }}
						</N8nText>
						<N8nText step="xs" color="text-light">
							{{ i18n.baseText(`agents.n8nRouterPreset.tier.${tier}.description`) }}
						</N8nText>
					</div>

					<div :class="$style.field">
						<N8nText step="xs" bold>
							{{ i18n.baseText('agents.n8nRouterPreset.provider') }}
						</N8nText>
						<N8nSelect2
							:model-value="tiers[tier].provider"
							:items="providerItems"
							size="small"
							:teleported="false"
							:disabled="disabled"
							:aria-label="i18n.baseText('agents.n8nRouterPreset.provider')"
							:data-testid="`agent-n8n-router-provider-${tier}`"
							@update:model-value="onProviderChange(tier, $event)"
						/>
					</div>

					<div :class="$style.field">
						<N8nText step="xs" bold>
							{{ i18n.baseText('agents.n8nRouterPreset.model') }}
						</N8nText>
						<N8nCombobox2
							:model-value="tiers[tier].model || undefined"
							:items="modelItems(tiers[tier].provider)"
							size="small"
							:teleported="false"
							:placeholder="i18n.baseText('agents.modelSelector.defaultLabel')"
							:disabled="disabled"
							:aria-label="i18n.baseText('agents.n8nRouterPreset.model')"
							:aria-invalid="tierError(tier)"
							:aria-describedby="tierError(tier) ? errorId(tier) : undefined"
							:data-testid="`agent-n8n-router-model-${tier}`"
							@update:model-value="onModelChange(tier, $event)"
						/>
						<N8nText
							v-if="tierError(tier)"
							:id="errorId(tier)"
							step="xs"
							color="danger"
							:data-testid="errorId(tier)"
						>
							{{ i18n.baseText('agents.n8nRouterPreset.modelRequired') }}
						</N8nText>
					</div>
				</div>
			</div>

			<div :class="$style.option">
				<N8nCheckbox
					v-model="useJudge"
					:disabled="disabled"
					:label="i18n.baseText('agents.n8nRouterPreset.judge.label')"
					data-testid="agent-n8n-router-judge"
				/>
				<N8nText step="xs" color="text-light">
					{{ i18n.baseText('agents.n8nRouterPreset.judge.description') }}
				</N8nText>
			</div>

			<div :class="$style.option">
				<N8nCheckbox
					v-model="useFallback"
					:disabled="disabled"
					:label="i18n.baseText('agents.n8nRouterPreset.fallback.label')"
					data-testid="agent-n8n-router-fallback"
				/>
				<N8nText step="xs" color="text-light">
					{{ i18n.baseText('agents.n8nRouterPreset.fallback.description') }}
				</N8nText>
			</div>
		</div>

		<template #footerActions>
			<N8nButton
				variant="solid"
				:disabled="disabled"
				data-testid="agent-n8n-router-preset-save"
				@click="onSave"
			>
				{{ i18n.baseText('generic.save') }}
			</N8nButton>
		</template>
	</AgentModal>
</template>

<style module lang="scss">
.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

/* Three columns side by side, stacked when the dialog is narrow. */
.tiers {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
	gap: var(--spacing--sm);
}

/* Each column spans three rows of the parent grid (heading, provider, model), so
   the fields line up across columns when a description wraps to more lines. */
.tier {
	display: grid;
	grid-row: span 3;
	grid-template-rows: subgrid;
	row-gap: var(--spacing--sm);
	min-width: 0;
	padding: var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius--md);
}

.tierHeading,
.field,
.option {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.field {
	gap: var(--spacing--2xs);
}
</style>

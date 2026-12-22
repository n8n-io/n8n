<script setup lang="ts">
/**
 * DESIGN PREVIEW ONLY. NOT CONNECTED TO THE BACKEND.
 *
 * How a project behaves with self-healing: who reviews, a spend limit, and per kind of result
 * whether the Assistant only tells or also prepares a change. The choices stay in this browser.
 * Shows only in a dev build when localStorage N8N_DEV_INBOX_FINDINGS_PREVIEW is 'true'.
 */
import {
	N8nInputNumber,
	N8nPreviewBadge,
	N8nSegmentControl,
	N8nSelect2,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref, watch } from 'vue';

type Mode = 'notify' | 'suggest';
type Behavior = {
	reviewerIds: string[];
	limit: number;
	period: 'week' | 'month';
	failures: Mode;
	improvements: Mode;
};

const props = defineProps<{
	projectId: string;
	members: Array<{ id: string; name: string }>;
}>();
const i18n = useI18n();

const storageKey = computed(() => `N8N_DEV_SELF_HEALING_BEHAVIOR_${props.projectId}`);

function load(): Behavior {
	const fallback: Behavior = {
		reviewerIds: props.members.slice(0, 1).map(({ id }) => id),
		limit: 100,
		period: 'month',
		failures: 'suggest',
		improvements: 'notify',
	};
	try {
		const saved = globalThis.localStorage?.getItem(storageKey.value);
		return saved ? { ...fallback, ...(JSON.parse(saved) as Partial<Behavior>) } : fallback;
	} catch {
		return fallback;
	}
}

const behavior = ref<Behavior>(load());
watch(
	behavior,
	(value) => {
		try {
			globalThis.localStorage?.setItem(storageKey.value, JSON.stringify(value));
		} catch {
			// A preview without storage keeps the choice until reload.
		}
	},
	{ deep: true },
);

const reviewerItems = computed(() =>
	props.members.map(({ id, name }) => ({ value: id, label: name })),
);
const periodOptions = computed(() => [
	{ value: 'week', label: i18n.baseText('selfHealing.findings.budget.week') },
	{ value: 'month', label: i18n.baseText('selfHealing.findings.budget.month') },
]);
// "Apply automatically" is planned, so it shows as a disabled third option.
const modeOptions = computed(() => [
	{ value: 'notify', label: i18n.baseText('selfHealing.findings.mode.notify') },
	{ value: 'suggest', label: i18n.baseText('selfHealing.findings.mode.suggest') },
	{ value: 'auto', label: i18n.baseText('selfHealing.findings.mode.auto'), disabled: true },
]);
// Mock spend, so the row shows how the limit reads in use.
const used = computed(() => Math.round(behavior.value.limit * 0.75));

function modeDescription(kind: 'failures' | 'improvements') {
	return `${i18n.baseText(`selfHealing.findings.${kind}.description`)}. ${i18n.baseText(`selfHealing.findings.mode.${behavior.value[kind]}.description`)}.`;
}

function onReviewers(value: unknown) {
	if (Array.isArray(value)) behavior.value.reviewerIds = value.map(String);
}
function onPeriod(value: string | boolean) {
	if (value === 'week' || value === 'month') behavior.value.period = value;
}
function onMode(kind: 'failures' | 'improvements', value: string | boolean) {
	if (value === 'notify' || value === 'suggest') behavior.value[kind] = value;
}
function onLimit(value: number | null | undefined) {
	behavior.value.limit = Math.max(0, value ?? 0);
}
</script>

<template>
	<fieldset :class="$style.section" data-test-id="self-healing-behavior-preview">
		<h3 :class="$style.heading">
			<label>{{ i18n.baseText('selfHealing.findings.heading') }}</label>
			<N8nPreviewBadge size="xsmall" />
		</h3>
		<N8nSettingsRowGroup>
			<N8nSettingsRow
				:title="i18n.baseText('selfHealing.findings.reviewers')"
				:description="i18n.baseText('selfHealing.findings.reviewers.description')"
			>
				<template #action>
					<N8nSelect2
						:model-value="behavior.reviewerIds"
						:items="reviewerItems"
						multiple
						size="small"
						:class="$style.reviewers"
						:placeholder="i18n.baseText('selfHealing.findings.reviewers.placeholder')"
						:aria-label="i18n.baseText('selfHealing.findings.reviewers')"
						data-test-id="self-healing-behavior-reviewers"
						@update:model-value="onReviewers"
					/>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				:title="i18n.baseText('selfHealing.findings.failures')"
				:description="modeDescription('failures')"
			>
				<template #action>
					<N8nSegmentControl
						:model-value="behavior.failures"
						:options="modeOptions"
						size="small"
						data-test-id="self-healing-behavior-failures"
						@update:model-value="onMode('failures', $event)"
					>
						<template #option="option">
							<N8nTooltip
								v-if="option.disabled"
								:content="i18n.baseText('selfHealing.findings.mode.auto.later')"
								placement="top"
							>
								<span :class="$style.later">{{ option.label }}</span>
							</N8nTooltip>
							<template v-else>{{ option.label }}</template>
						</template>
					</N8nSegmentControl>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				:title="i18n.baseText('selfHealing.findings.improvements')"
				:description="modeDescription('improvements')"
			>
				<template #action>
					<N8nSegmentControl
						:model-value="behavior.improvements"
						:options="modeOptions"
						size="small"
						data-test-id="self-healing-behavior-improvements"
						@update:model-value="onMode('improvements', $event)"
					>
						<template #option="option">
							<N8nTooltip
								v-if="option.disabled"
								:content="i18n.baseText('selfHealing.findings.mode.auto.later')"
								placement="top"
							>
								<span :class="$style.later">{{ option.label }}</span>
							</N8nTooltip>
							<template v-else>{{ option.label }}</template>
						</template>
					</N8nSegmentControl>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				:title="i18n.baseText('selfHealing.findings.budget.limit')"
				:description="i18n.baseText('selfHealing.findings.budget.limit.description')"
			>
				<template #action>
					<div :class="$style.budget">
						<N8nInputNumber
							:model-value="behavior.limit"
							:min="0"
							:step="10"
							size="small"
							:class="$style.amount"
							:aria-label="i18n.baseText('selfHealing.findings.budget.limit')"
							data-test-id="self-healing-behavior-limit"
							@update:model-value="onLimit"
						/>
						<N8nSegmentControl
							:model-value="behavior.period"
							:options="periodOptions"
							size="small"
							data-test-id="self-healing-behavior-period"
							@update:model-value="onPeriod"
						/>
					</div>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				:title="i18n.baseText(`selfHealing.findings.budget.used.${behavior.period}`)"
				:description="i18n.baseText('selfHealing.findings.budget.used.description')"
			>
				<template #action>
					<N8nText size="small" color="text-dark" data-test-id="self-healing-behavior-used">{{
						i18n.baseText('selfHealing.findings.budget.used.value', {
							interpolate: { used: String(used), limit: String(behavior.limit) },
						})
					}}</N8nText>
				</template>
			</N8nSettingsRow>
		</N8nSettingsRowGroup>
	</fieldset>
</template>

<style module lang="scss">
.section {
	min-width: 0;
	margin-top: var(--spacing--lg);
}
.heading {
	display: flex;
	align-items: baseline;
	gap: var(--spacing--2xs);
	margin-bottom: var(--spacing--sm);
}
/* A disabled option does not get pointer events, so the label carries the tooltip target. */
.later {
	pointer-events: auto;
}
.reviewers {
	width: 16rem;
}
.budget {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}
.amount {
	width: 7rem;
}
</style>

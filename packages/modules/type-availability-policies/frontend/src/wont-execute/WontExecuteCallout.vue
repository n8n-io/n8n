<script setup lang="ts">
import type { WorkflowExecutionBlockCause, WorkflowExecutionBlockCounts } from '@n8n/api-types';
import { N8nButton, N8nCallout, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';
import { I18nT } from 'vue-i18n';

import ContactAdminModal from '../components/ContactAdminModal.vue';
import { EXECUTION_BLOCK_CAUSE_COPY } from './wontExecute';

const { count, causes, causeCounts } = defineProps<{
	count: number;
	causes: WorkflowExecutionBlockCause[];
	/** The listed workflows that each selected cause matches. */
	causeCounts?: WorkflowExecutionBlockCounts;
}>();

const emit = defineEmits<{ clear: [] }>();

const i18n = useI18n();

const isContactAdminOpen = ref(false);

// A selected cause that no listed workflow matches is left out, so the callout does not blame it.
// Counts that do not give a value for each selected cause come from an older request, so they
// are ignored. If the counts leave out every cause, the callout names all of them.
const listedCauses = computed(() => {
	if (!causeCounts || causes.some((cause) => causeCounts[cause] === undefined)) return causes;

	const listed = causes.filter((cause) => causeCounts[cause] !== 0);
	return listed.length > 0 ? listed : causes;
});

const summary = computed(() =>
	i18n.baseText('typeAvailabilityPolicies.wontExecute.callout.summary', {
		adjustToNumber: count,
		interpolate: { count: String(count) },
	}),
);

const reasons = computed(() =>
	new Intl.ListFormat(i18n.locale, { style: 'long', type: 'disjunction' }).format(
		listedCauses.value.map((cause) => i18n.baseText(EXECUTION_BLOCK_CAUSE_COPY[cause].reason)),
	),
);

// One cause gets its own fix. Several causes share one line, so the callout keeps two lines.
const fix = computed(() =>
	i18n.baseText(
		listedCauses.value.length === 1
			? EXECUTION_BLOCK_CAUSE_COPY[listedCauses.value[0]].fix
			: 'typeAvailabilityPolicies.wontExecute.fix.several',
	),
);

const policyKinds = computed(() =>
	listedCauses.value.map((cause) => EXECUTION_BLOCK_CAUSE_COPY[cause].policyKind),
);

const canAdminLift = computed(() => policyKinds.value.some((kind) => kind !== null));

// The dialog lists the users who can manage this kind of policy.
const contactKind = computed(() => (policyKinds.value.includes('node') ? 'node' : 'credential'));
</script>

<template>
	<N8nCallout theme="warning" data-test-id="wont-execute-callout">
		<div :class="$style.text">
			<I18nT keypath="typeAvailabilityPolicies.wontExecute.callout.title" tag="span" scope="global">
				<template #summary>
					<N8nText tag="strong" size="small" bold>{{ summary }}</N8nText>
				</template>
				<template #reasons>{{ reasons }}</template>
			</I18nT>
			<span data-test-id="wont-execute-callout-fix">
				{{ fix }}
				<I18nT
					v-if="canAdminLift"
					keypath="typeAvailabilityPolicies.wontExecute.callout.adminCanLift"
					tag="span"
					scope="global"
				>
					<template #admin>
						<!-- An action, so a native button that looks like the callout's links. -->
						<button
							type="button"
							:class="$style.adminLink"
							data-test-id="wont-execute-callout-admin"
							@click="isContactAdminOpen = true"
						>
							{{ i18n.baseText('typeAvailabilityPolicies.wontExecute.callout.admin') }}
						</button>
					</template>
				</I18nT>
			</span>
			<!-- The dialog renders in a portal, so the callout keeps one root element. -->
			<ContactAdminModal
				v-model:open="isContactAdminOpen"
				:kind="contactKind"
				audience="instance"
				telemetry-source="workflow_list"
			/>
		</div>
		<template #trailingContent>
			<N8nButton
				variant="ghost"
				size="small"
				data-test-id="wont-execute-callout-clear"
				@click="emit('clear')"
			>
				{{ i18n.baseText('typeAvailabilityPolicies.wontExecute.callout.clear') }}
			</N8nButton>
		</template>
	</N8nCallout>
</template>

<style module lang="scss">
.text {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.adminLink {
	padding: 0;
	border: none;
	background: none;
	// The same color as the callout text, so the link does not stand out from the warning.
	color: inherit;
	font: inherit;
	font-weight: var(--font-weight--medium);
	text-decoration-line: underline;
	cursor: pointer;

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
	}
}
</style>

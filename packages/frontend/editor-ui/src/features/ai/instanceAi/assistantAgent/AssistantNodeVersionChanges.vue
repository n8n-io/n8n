<script setup lang="ts">
import type { InstanceAiNodeVersionChange, InstanceAiNodeVersionOutcome } from '@n8n/api-types';
import { N8nCard, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed } from 'vue';

type Kind = InstanceAiNodeVersionOutcome['kind'];

const props = defineProps<{ changes: InstanceAiNodeVersionChange[] }>();

const i18n = useI18n();

// The order and the wording of the node version change banner.
const KINDS: Kind[] = ['setAside', 'changedDefault', 'mapped'];
const BUCKETS = {
	setAside: {
		summaryKey: 'nodeSettings.versionChange.setAside.summary',
		testId: 'assistant-node-version-set-aside',
	},
	changedDefault: {
		summaryKey: 'nodeSettings.versionChange.changedDefaults.summary',
		testId: 'assistant-node-version-defaults',
	},
	mapped: {
		summaryKey: 'nodeSettings.versionChange.mapped.summary',
		testId: 'assistant-node-version-mapped',
	},
} satisfies Record<Kind, { summaryKey: BaseTextKey; testId: string }>;

const entries = computed(() =>
	props.changes.map((change) => ({
		...change,
		buckets: KINDS.map((kind) => ({
			kind,
			...BUCKETS[kind],
			rows: change.outcomes.filter((outcome) => outcome.kind === kind),
		})).filter((bucket) => bucket.rows.length > 0),
	})),
);

const countText = (key: BaseTextKey, count: number) =>
	i18n.baseText(key, { adjustToNumber: count, interpolate: { count } });

function formatValue(value: string | boolean) {
	if (typeof value !== 'boolean') return value;
	return i18n.baseText(value ? 'nodeSettings.versionChange.on' : 'nodeSettings.versionChange.off');
}
</script>

<template>
	<N8nCard :class="$style.card" data-test-id="assistant-node-version-changes">
		<div
			v-for="(entry, entryIndex) in entries"
			:key="entryIndex"
			:class="$style.body"
			data-test-id="assistant-node-version-change"
		>
			<div :class="$style.header">
				<N8nText step="2xs" bold>{{ entry.nodeName }}</N8nText>
				<N8nText step="2xs">
					{{
						i18n.baseText('nodeSettings.versionChange.updated', {
							interpolate: { version: String(entry.toVersion) },
						})
					}}
				</N8nText>
			</div>

			<!-- No design-system primitive fits: N8nCollapsiblePanel is a titled panel. -->
			<details
				v-for="bucket in entry.buckets"
				:key="bucket.kind"
				:class="$style.bucket"
				:data-test-id="bucket.testId"
			>
				<summary :class="$style.summary">
					<N8nText step="2xs">{{ countText(bucket.summaryKey, bucket.rows.length) }}</N8nText>
					<N8nIcon icon="chevron-down" size="small" :class="$style.chevron" />
				</summary>
				<ul :class="$style.rows" role="list">
					<li v-for="(row, rowIndex) in bucket.rows" :key="rowIndex" :class="$style.row">
						<N8nText step="2xs">{{ row.label }}</N8nText>
						<!-- N8nBadge does not wrap its text, and a value can have 120 characters. -->
						<span :class="$style.chip">{{ formatValue(row.oldValue) }}</span>
						<span v-if="row.newValue !== undefined" :class="$style.change">
							<span role="img" :aria-label="i18n.baseText('nodeSettings.versionChange.changedTo')"
								>→</span
							>
							<span :class="$style.chip">{{ formatValue(row.newValue) }}</span>
						</span>
					</li>
				</ul>
			</details>

			<N8nText v-if="entry.outcomesOmitted" step="2xs">
				{{ countText('nodeSettings.versionChange.omitted', entry.outcomesOmitted) }}
			</N8nText>
			<N8nText step="2xs" color="text-light">
				{{ i18n.baseText('nodeSettings.versionChange.behavior') }}
			</N8nText>
		</div>
	</N8nCard>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;

.card {
	--n8n--card-body--gap: var(--spacing--xs);
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	line-height: var(--line-height--md);
	overflow-wrap: anywhere;
}

.header {
	display: flex;
	flex-wrap: wrap;
	align-items: baseline;
	gap: var(--spacing--3xs);
}

.summary {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	width: fit-content;
	cursor: pointer;
	text-decoration: underline;
	list-style: none;

	&::-webkit-details-marker {
		display: none;
	}

	@include focus.focus-visible-ring;
}

.chevron {
	.bucket[open] & {
		transform: rotate(180deg);
	}
}

.rows {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	margin-top: var(--spacing--3xs);
	padding: 0;
	list-style: none;
}

.row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
	font-size: var(--font-size--2xs);
}

// One item, so the arrow stays on the line of the new value when a long row wraps.
.change {
	display: flex;
	align-items: baseline;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.chip {
	padding: 0 var(--spacing--3xs);
	border: var(--border);
	border-radius: var(--radius);
	font-family: var(--font-family--monospace);
}
</style>

<script setup lang="ts">
/**
 * DESIGN PREVIEW ONLY. A row for a mock Inbox item. It matches the rows of real items. One muted
 * line under the title: the kind and the workflow or agent on the left (cut with "…" when long), and
 * a short role and a short time on the right (never cut).
 * The project filter covers the project.
 */
import { N8nCard, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import type { InboxFinding } from './inboxFindings';

const props = defineProps<{ finding: InboxFinding; selected: boolean }>();
const emit = defineEmits<{ select: [] }>();
const i18n = useI18n();

const kindLabel = computed(() => i18n.baseText(`inbox.findings.kind.${props.finding.kind}`));

/** "Fix for Sync Zendesk tickets", without the role and the time. */
const lead = computed(() => {
	const { source } = props.finding;
	if (!source) return kindLabel.value;
	return i18n.baseText('inbox.findings.meta.source', {
		interpolate: { kind: kindLabel.value, source: source.name },
	});
});

/** Only reviewers and followers get a role in the row. "Why you got this" is in the detail. */
const role = computed(() => {
	if (props.finding.reason === 'reviewer') return i18n.baseText('inbox.findings.role.reviewer');
	if (props.finding.reason === 'follower') return i18n.baseText('inbox.findings.role.follower');
	return undefined;
});

/** A short time: "12m", "3h", "1d". The full date is in the tooltip. */
const shortTime = computed(() => {
	const minutes = Math.max(
		0,
		Math.floor((Date.now() - new Date(props.finding.updatedAt).getTime()) / 60_000),
	);
	if (minutes < 60)
		return i18n.baseText('inbox.findings.time.minutes', { interpolate: { count: minutes } });
	const hours = Math.floor(minutes / 60);
	if (hours < 24)
		return i18n.baseText('inbox.findings.time.hours', { interpolate: { count: hours } });
	return i18n.baseText('inbox.findings.time.days', {
		interpolate: { count: Math.floor(hours / 24) },
	});
});

const trail = computed(() => (role.value ? `${role.value}, ${shortTime.value}` : shortTime.value));
const fullDate = computed(() => new Date(props.finding.updatedAt).toLocaleString());

/** Color only when something needs you now: the paused budget gets the warning dot. */
const needsAttention = computed(
	() =>
		props.finding.state === 'open' &&
		props.finding.kind === 'spend' &&
		props.finding.percent === 100,
);
</script>

<template>
	<N8nCard
		:class="[$style.card, { [$style.selected]: selected }]"
		role="button"
		tabindex="0"
		:aria-current="selected ? 'true' : undefined"
		:data-source="finding.kind"
		data-test-id="inbox-row"
		@click="emit('select')"
		@keydown.enter.prevent="emit('select')"
		@keydown.space.prevent="emit('select')"
	>
		<div :class="$style.cardContent">
			<div :class="$style.cardHeader">
				<N8nText bold tag="h3" :class="$style.cardTitle">{{ finding.title }}</N8nText>
				<N8nTooltip
					v-if="needsAttention"
					:content="i18n.baseText('inbox.findings.needsAttention')"
					:show-after="300"
				>
					<span
						:class="$style.statusDot"
						role="img"
						:aria-label="i18n.baseText('inbox.findings.needsAttention')"
						data-test-id="inbox-row-attention"
					/>
				</N8nTooltip>
			</div>
			<N8nText size="small" color="text-light" :class="$style.meta" data-test-id="inbox-row-meta">
				<span :class="$style.lead">{{ lead }}</span>
				<span :class="$style.trail" :title="fullDate" data-test-id="inbox-row-trail">{{
					trail
				}}</span>
			</N8nText>
		</div>
	</N8nCard>
</template>

<style module lang="scss">
/* Same as InboxListItem.vue, so a preview row looks like a real row. */
.card {
	cursor: pointer;
	padding: var(--spacing--xs);
	align-items: stretch;
	border: var(--border-width) solid var(--border-color);
}
.card:hover:not(.selected) {
	background-color: var(--background--hover);
	border-color: transparent;
}
.selected {
	background-color: var(--background--active);
	border-color: transparent;
}
.card:focus-visible {
	border-color: var(--focus--border-color);
}
.cardContent {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--4xs);
	min-width: 0;
	width: 100%;
}
.cardHeader {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	width: 100%;
	min-width: 0;
}
.cardTitle {
	flex: 1;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	min-width: 0;
	font-size: var(--font-size--sm);
}
/* Under the title, in line with it. */
/* Only the workflow or agent name truncates. The role and the time stay whole on the right. */
.meta {
	display: flex;
	justify-content: space-between;
	gap: var(--spacing--xs);
	width: 100%;
	min-width: 0;
	white-space: nowrap;
}
.lead {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
}
.trail {
	flex-shrink: 0;
}
.statusDot {
	display: block;
	flex-shrink: 0;
	width: var(--font-size--3xs);
	height: var(--font-size--3xs);
	border-radius: 50%;
	background-color: var(--color--yellow-500);
}
</style>

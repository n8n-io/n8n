<script setup lang="ts">
/** DESIGN PREVIEW ONLY. A row for a mock Inbox item. It matches the rows of real items. */
import {
	N8nAssistantAvatar,
	N8nBadge,
	N8nCard,
	N8nIcon,
	N8nText,
	N8nTimeAgo,
	N8nTooltip,
	type IconName,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed } from 'vue';

import type { InboxFinding } from './inboxFindings';

const props = defineProps<{ finding: InboxFinding; selected: boolean }>();
const emit = defineEmits<{ select: [] }>();
const i18n = useI18n();
const rootStore = useRootStore();

const kindIcon = {
	workflow_fix: 'workflow',
	better_model: 'bot',
	spend_alert: 'circle-dollar-sign',
	access_request: 'key-round',
} satisfies Record<InboxFinding['kind'], IconName>;

/** The Assistant made workflow fixes and model results, so they show its avatar. */
const fromAssistant = computed(
	() => props.finding.kind === 'workflow_fix' || props.finding.kind === 'better_model',
);
const badgeLabel = computed(
	() => props.finding.source?.name ?? i18n.baseText(`inbox.findings.kind.${props.finding.kind}`),
);
/** Workflows and agents show whether you review or follow them. Other kinds show nothing. */
const relation = computed(() => {
	if (!props.finding.source) return undefined;
	if (props.finding.reason === 'reviewer')
		return {
			icon: 'user-check' as const,
			label: i18n.baseText('inbox.findings.relation.reviewer'),
		};
	if (props.finding.reason === 'follower')
		return { icon: 'eye' as const, label: i18n.baseText('inbox.findings.relation.follower') };
	return undefined;
});
const statusClass = computed(() => {
	if (props.finding.state === 'closed') return 'closed';
	return props.finding.kind === 'spend_alert' && props.finding.percent === 100
		? 'needsAttention'
		: 'open';
});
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
				<N8nAssistantAvatar v-if="fromAssistant" size="mini" :class="$style.assistantAvatar" />
				<N8nText bold tag="h3" :class="$style.cardTitle">{{ finding.title }}</N8nText>
				<N8nTooltip
					:content="i18n.baseText(`inbox.findings.kind.${finding.kind}`)"
					:show-after="300"
				>
					<span
						:class="[$style.statusDot, $style[statusClass]]"
						role="img"
						:aria-label="i18n.baseText(`inbox.findings.kind.${finding.kind}`)"
					/>
				</N8nTooltip>
			</div>
			<div :class="$style.meta">
				<N8nBadge
					variant="outline"
					:leading-icon="kindIcon[finding.kind]"
					:class="$style.sourceBadge"
					:title="badgeLabel"
					>{{ badgeLabel }}</N8nBadge
				>
				<div :class="$style.trailing">
					<N8nTooltip v-if="relation" :content="relation.label" :show-after="300">
						<span
							:class="$style.relation"
							role="img"
							:aria-label="relation.label"
							:data-test-id="`inbox-row-relation-${finding.reason}`"
						>
							<N8nIcon :icon="relation.icon" size="medium" color="text-light" />
						</span>
					</N8nTooltip>
					<N8nText :class="$style.time" size="xsmall" color="text-light">
						<N8nTimeAgo :date="finding.updatedAt" :locale="rootStore.defaultLocale" />
					</N8nText>
				</div>
			</div>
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
	gap: var(--spacing--2xs);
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
.assistantAvatar {
	flex-shrink: 0;
}
.meta {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	width: 100%;
	min-width: 0;
}
.sourceBadge {
	flex: 0 1 auto;
	min-width: 0;
	border: var(--border);
	border-radius: var(--radius);
	padding: var(--spacing--4xs) var(--spacing--2xs);
	color: var(--color--text);
	> span {
		max-width: 100%;
	}
}
.trailing {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	margin-left: auto;
	color: var(--color--text--tint-1);
}
.relation {
	display: inline-flex;
}
.time {
	white-space: nowrap;
}
.statusDot {
	display: block;
	flex-shrink: 0;
	width: var(--font-size--3xs);
	height: var(--font-size--3xs);
	border-radius: 50%;
}
.open {
	background-color: var(--color--blue-500);
}
.needsAttention {
	background-color: var(--color--yellow-500);
}
.closed {
	background-color: var(--color--neutral-500);
}
</style>

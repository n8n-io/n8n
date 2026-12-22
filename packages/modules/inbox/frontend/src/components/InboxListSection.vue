<script setup lang="ts">
import { N8nButton, N8nCount, N8nIcon, N8nText } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';

import InboxFindingListItem from '../findings/InboxFindingListItem.vue';
import { isFinding, type InboxListEntry, type InboxOpenGroup } from '../findings/inboxFindings';
import type { CollapsibleReviewInboxSection } from '../composables/useReviewInboxSectionCollapse';
import type { InboxSectionKey } from '../inbox.constants';
import InboxListItem from './InboxListItem.vue';

export type InboxListSection = {
	key: InboxSectionKey;
	/** Real items. The design preview adds mock items (see findings/inboxFindings.ts). */
	items: InboxListEntry[];
	loading: boolean;
	loadingMore: boolean;
	hasMore: boolean;
	error: Error | null;
	failedRequest: 'list' | 'loadMore' | null;
	partial: boolean;
	/** DESIGN PREVIEW: the open tab shows "Needs you" and "For your info" instead of Waiting. */
	group?: InboxOpenGroup;
};

const props = defineProps<{
	section: InboxListSection;
	collapsed: boolean;
	selectedKey: string | null;
}>();
const emit = defineEmits<{
	select: [item: InboxListEntry];
	toggle: [key: CollapsibleReviewInboxSection];
	loadMore: [];
	retry: [];
	refreshSection: [];
}>();
const i18n = useI18n();
const usersStore = useUsersStore();

function sectionTitle(key: 'waiting' | 'authored') {
	if (props.section.group) return i18n.baseText(`inbox.findings.section.${props.section.group}`);
	return key === 'waiting' && usersStore.isAdminOrOwner
		? i18n.baseText('workflowReviews.sidebar.section.waiting.titleAdmin')
		: i18n.baseText(`workflowReviews.sidebar.section.${key}.title`);
}
</script>

<template>
	<div :class="$style.section" :data-section="section.group ?? section.key">
		<button
			v-if="section.key !== 'closed'"
			:id="`inbox-section-header-${section.group ?? section.key}`"
			type="button"
			:class="$style.sectionHeader"
			:aria-expanded="!collapsed"
			:aria-controls="`inbox-section-${section.group ?? section.key}`"
			data-test-id="inbox-section-header"
			@click="emit('toggle', section.key)"
		>
			<N8nIcon
				icon="chevron-down"
				size="small"
				:class="[$style.chevron, { [$style.chevronCollapsed]: collapsed }]"
			/>
			<N8nText bold size="small" color="text-base">{{ sectionTitle(section.key) }}</N8nText>
			<N8nCount v-if="section.group" :count="section.items.length" />
		</button>
		<div
			:id="`inbox-section-${section.group ?? section.key}`"
			:class="$style.group"
			role="list"
			:aria-labelledby="
				section.key !== 'closed'
					? `inbox-section-header-${section.group ?? section.key}`
					: undefined
			"
			:aria-label="section.key === 'closed' ? i18n.baseText('inbox.tabs.closed') : undefined"
		>
			<template v-if="!collapsed">
				<div v-for="item in section.items" :key="`${item.type}:${item.id}`" role="listitem">
					<InboxFindingListItem
						v-if="isFinding(item)"
						:finding="item"
						:selected="selectedKey === `${item.type}:${item.id}`"
						@select="emit('select', item)"
					/>
					<InboxListItem
						v-else
						:item="item"
						:selected="selectedKey === `${item.type}:${item.id}`"
						@select="emit('select', item)"
					/>
				</div>
			</template>
		</div>
		<template v-if="!collapsed">
			<div v-if="section.loadingMore" :class="$style.loadingMore">
				<N8nLoading :loading="true" :rows="1" />
			</div>
			<div v-if="section.partial" :class="$style.notice" role="status" data-test-id="inbox-partial">
				<N8nText size="small">{{ i18n.baseText('inbox.partial') }}</N8nText>
				<N8nButton
					size="mini"
					variant="outline"
					:label="i18n.baseText('generic.retry')"
					@click="emit('refreshSection')"
				/>
			</div>
			<div v-if="section.error" :class="$style.notice" role="alert" data-test-id="inbox-list-error">
				<N8nText color="danger" size="small">{{ i18n.baseText('inbox.loadError') }}</N8nText>
				<N8nButton
					size="mini"
					variant="outline"
					:label="i18n.baseText('generic.retry')"
					@click="emit('retry')"
				/>
			</div>
			<N8nButton
				v-if="section.key !== 'closed' && section.hasMore"
				:class="$style.loadMore"
				size="small"
				variant="outline"
				:loading="section.loadingMore"
				:disabled="section.loading"
				:label="i18n.baseText('inbox.loadMore')"
				data-test-id="inbox-load-more"
				@click="emit('loadMore')"
			/>
		</template>
	</div>
</template>

<style module lang="scss">
.section,
.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.sectionHeader {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	width: 100%;
	padding: var(--spacing--3xs) var(--spacing--2xs);
	border: none;
	border-radius: var(--radius);
	background: transparent;
	cursor: pointer;
	text-align: left;
}
.sectionHeader:hover {
	background-color: var(--background--active);
}
.sectionHeader:focus-visible {
	outline: var(--border-width) solid var(--focus--border-color);
}
.chevron {
	transition: transform var(--duration--snappy) ease;
	color: var(--color--text--tint-1);
}
.chevronCollapsed {
	transform: rotate(-90deg);
}
.notice {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
	padding: 0 var(--spacing--2xs);
}

.loadMore {
	align-self: center;
}

.loadingMore {
	padding: var(--spacing--sm);
}
</style>

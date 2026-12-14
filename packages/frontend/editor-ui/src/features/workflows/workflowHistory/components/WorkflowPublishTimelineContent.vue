<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import dateformat from 'dateformat';
// Experiment cleanup (169_clarify_publishing): restore `useI18n` from '@n8n/i18n' and `const i18n = useI18n();`
import { useClarifyPublishingI18n } from '@/experiments/clarifyPublishing/composables/useClarifyPublishingI18n';
// EOF Experiment cleanup
import { useToast } from '@n8n/composables/useToast';
import { N8nText, N8nIcon, N8nTooltip, N8nButton } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import type { PublishTimelineEvent } from '@n8n/rest-api-client/api/workflowHistory';
import { formatPublicationDuration } from '@/app/utils/publicationHistoryUtils';
import { useIntersectionObserver } from '@/app/composables/useIntersectionObserver';
import { useWorkflowHistoryStore } from '../workflowHistory.store';
import { formatTimestamp, generateVersionLabelFromId } from '../utils';
import WorkflowHistoryPublishedTooltip from './WorkflowHistoryPublishedTooltip.vue';
import WorkflowVersionEngineBadge from './WorkflowVersionEngineBadge.vue';
import type { WorkflowHistoryVersionStatus } from '../types';

/** Brief unpublished gaps shorter than this are version-change artefacts, not real deactivations */
const TRANSIENT_DEACTIVATION_MS = 2000;
/** Adoption point for publish-timeline tracking — older events may be incomplete */
const ADOPTION_VERSION = { major: 2, minor: 17, patch: 0 } as const;
const PAGE_SIZE = 100;

const props = defineProps<{
	workflowId: string;
	selectedVersionId?: string;
}>();

const emit = defineEmits<{
	selectVersion: [versionId: string];
}>();

// Experiment cleanup (169_clarify_publishing)
const i18n = useClarifyPublishingI18n();
// EOF Experiment cleanup
const toast = useToast();
const workflowHistoryStore = useWorkflowHistoryStore();

const isLoading = ref(true);
const isLoadingMore = ref(false);
const hasLoadError = ref(false);
const hasMore = ref(false);
const events = ref<PublishTimelineEvent[]>([]);
const fetchedCount = ref(0);
const adoptionDate = ref<Date | null>(null);
const contentElement = ref<HTMLElement | null>(null);
const loadMoreSentinel = ref<HTMLElement | null>(null);
let disposed = false;

type EntryStatus = 'published' | 'unpublished';

type TimelineEntry = {
	status: EntryStatus;
	startedAt: Date;
	endedAt: Date | null;
	versionId: string | null;
	user: string | null;
	isLatest: boolean;
	isClickable: boolean;
	isSelected: boolean;
	isDeletedVersion: boolean;
	settings: PublishTimelineEvent['settings'];
	title: string;
	durationLabel: string;
	shortDate: string;
	tooltipLabel: string;
	tooltipStatus: WorkflowHistoryVersionStatus;
	tooltipSecondaryText: string;
};

// ---- formatters --------------------------------------------------------

const isToday = (date: Date) => {
	const now = new Date();
	return (
		date.getDate() === now.getDate() &&
		date.getMonth() === now.getMonth() &&
		date.getFullYear() === now.getFullYear()
	);
};

const formatShortDate = (date: Date) => {
	if (isToday(date)) return dateformat(date, 'HH:MM');
	const format = date.getFullYear() !== new Date().getFullYear() ? 'd mmm yyyy' : 'd mmm';
	return dateformat(date, format);
};

// ---- entry construction ------------------------------------------------

const titleFor = (event: PublishTimelineEvent): string => {
	if (event.event === 'deactivated') {
		return event.versionName
			? i18n.baseText('workflowHistory.publishTimeline.event.deactivatedVersion', {
					interpolate: { version: event.versionName },
				})
			: i18n.baseText('workflowHistory.publishTimeline.event.deactivated');
	}
	if (!event.versionId) {
		return i18n.baseText('workflowHistory.publishTimeline.event.activatedDeletedVersion');
	}
	if (event.versionName) {
		return i18n.baseText('workflowHistory.publishTimeline.event.activatedVersion', {
			interpolate: { version: event.versionName },
		});
	}
	return i18n.baseText('workflowHistory.publishTimeline.event.activated');
};

const tooltipLabelFor = (event: PublishTimelineEvent): string => {
	if (!event.versionId) {
		return event.event === 'deactivated'
			? i18n.baseText('workflowHistory.publishTimeline.event.deactivated')
			: i18n.baseText('workflowHistory.publishTimeline.event.activatedDeletedVersion');
	}
	return event.versionName ?? generateVersionLabelFromId(event.versionId);
};

const buildSecondaryText = (event: PublishTimelineEvent, user: string | null): string => {
	const action =
		event.event === 'activated'
			? i18n.baseText('workflowHistory.publishTimeline.event.activated')
			: i18n.baseText('workflowHistory.publishTimeline.event.deactivated');
	const { date, time } = formatTimestamp(event.createdAt);
	const datetime = i18n.baseText('workflowHistory.item.createdAt', {
		interpolate: { date, time },
	});

	if (user) {
		return i18n.baseText('workflowHistory.publishTimeline.tooltip.byUser', {
			interpolate: { action, user, datetime },
		});
	}
	return i18n.baseText('workflowHistory.publishTimeline.tooltip.noUser', {
		interpolate: { action, datetime },
	});
};

const buildEntry = (
	event: PublishTimelineEvent,
	next: PublishTimelineEvent | undefined,
): TimelineEntry => {
	const status: EntryStatus = event.event === 'activated' ? 'published' : 'unpublished';
	const startedAt = new Date(event.createdAt);
	const endedAt = next ? new Date(next.createdAt) : null;
	const versionId = event.versionId;
	const user = event.user ? `${event.user.firstName} ${event.user.lastName}` : null;
	const isLatest = !next;
	const durationKey =
		status === 'published'
			? 'workflowHistory.publishTimeline.activeDuration'
			: 'workflowHistory.publishTimeline.inactiveDuration';

	return {
		status,
		startedAt,
		endedAt,
		versionId,
		user,
		isLatest,
		isClickable: !!versionId,
		isSelected: !!versionId && versionId === props.selectedVersionId,
		isDeletedVersion: status === 'published' && !versionId,
		settings: event.settings,
		title: titleFor(event),
		durationLabel: i18n.baseText(durationKey, {
			interpolate: { duration: formatPublicationDuration(startedAt, endedAt ?? new Date()) },
		}),
		shortDate: formatShortDate(startedAt),
		tooltipLabel: tooltipLabelFor(event),
		tooltipStatus: isLatest && status === 'published' ? 'published' : 'default',
		tooltipSecondaryText: buildSecondaryText(event, user),
	};
};

const isMeaningfulEntry = (entry: TimelineEntry) => {
	if (entry.status !== 'unpublished' || entry.endedAt === null) return true;
	return entry.endedAt.getTime() - entry.startedAt.getTime() >= TRANSIENT_DEACTIVATION_MS;
};

// ---- computed ----------------------------------------------------------

const entries = computed<TimelineEntry[]>(() =>
	events.value
		.map((event, idx) => buildEntry(event, events.value[idx + 1]))
		.toReversed()
		.filter(isMeaningfulEntry),
);

const showDeletedVersionsDisclaimer = computed(() => {
	if (adoptionDate.value === null || hasMore.value) return false;
	const adoptionTime = adoptionDate.value.getTime();
	return events.value.some((e) => new Date(e.createdAt).getTime() < adoptionTime);
});

const adoptionShortDate = computed(() =>
	adoptionDate.value ? formatShortDate(adoptionDate.value) : '',
);

// ---- actions -----------------------------------------------------------

const handleSelect = (entry: TimelineEntry) => {
	if (entry.versionId) emit('selectVersion', entry.versionId);
};

const oldestFirst = (a: PublishTimelineEvent, b: PublishTimelineEvent) =>
	new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || a.id - b.id;

const fetchNextPage = async () => {
	const page = await workflowHistoryStore.getPublishTimeline(props.workflowId, {
		take: PAGE_SIZE,
		skip: fetchedCount.value,
	});
	if (disposed) return;
	fetchedCount.value += page.length;
	hasMore.value = page.length === PAGE_SIZE;
	// A publish while scrolling shifts the pages, so they can overlap.
	const loadedIds = new Set(events.value.map(({ id }) => id));
	events.value = [...events.value, ...page.filter(({ id }) => !loadedIds.has(id))].sort(
		oldestFirst,
	);
};

const loadTimeline = async () => {
	if (disposed) return;
	isLoading.value = true;
	hasLoadError.value = false;
	try {
		const [, firstAdoptionDate] = await Promise.all([
			fetchNextPage(),
			workflowHistoryStore.getVersionFirstAdoptionDate(ADOPTION_VERSION).catch(() => null),
		]);
		if (!disposed) {
			adoptionDate.value = firstAdoptionDate ? new Date(firstAdoptionDate) : null;
		}
	} catch (error) {
		if (!disposed) {
			hasLoadError.value = true;
			toast.showError(error, i18n.baseText('workflowHistory.title'));
		}
	} finally {
		if (!disposed) isLoading.value = false;
	}
};

const loadMore = async () => {
	if (disposed || isLoadingMore.value || !hasMore.value) return;
	isLoadingMore.value = true;
	hasLoadError.value = false;
	try {
		await fetchNextPage();
	} catch (error) {
		if (!disposed) {
			hasLoadError.value = true;
			toast.showError(error, i18n.baseText('workflowHistory.title'));
		}
	} finally {
		if (!disposed) isLoadingMore.value = false;
	}
};

const retry = async () => {
	if (disposed || isLoading.value || isLoadingMore.value) return;
	if (fetchedCount.value === 0) await loadTimeline();
	else await loadMore();
};

const { observe: observeForLoadMore } = useIntersectionObserver({
	root: contentElement,
	onIntersect: async () => await loadMore(),
	// Keep observing so a later scroll can retry a failed page.
	once: false,
});

watch([loadMoreSentinel, hasMore, fetchedCount], ([sentinel, canLoadMore]) => {
	if (sentinel && canLoadMore) observeForLoadMore(sentinel);
});

onMounted(loadTimeline);

onBeforeUnmount(() => {
	disposed = true;
});
</script>

<template>
	<div ref="contentElement" :class="$style.content">
		<N8nLoading v-if="isLoading" :rows="4" />
		<div v-else-if="entries.length === 0 && !hasMore && !hasLoadError" :class="$style.empty">
			<N8nText size="small" color="text-light">
				{{ i18n.baseText('workflowHistory.publishTimeline.empty') }}
			</N8nText>
		</div>
		<template v-else>
			<div :class="$style.timeline">
				<WorkflowHistoryPublishedTooltip
					v-for="(entry, idx) in entries"
					:key="idx"
					placement="left"
					:label="entry.tooltipLabel"
					:status="entry.tooltipStatus"
					:secondary-text="entry.tooltipSecondaryText"
				>
					<div
						:class="[
							$style.timelineItem,
							entry.isClickable && $style.timelineItemClickable,
							entry.isSelected && $style.timelineItemSelected,
						]"
						:role="entry.isClickable ? 'button' : undefined"
						:tabindex="entry.isClickable ? 0 : undefined"
						@click="entry.isClickable && handleSelect(entry)"
						@keydown.enter="entry.isClickable && handleSelect(entry)"
						@keydown.space.prevent="entry.isClickable && handleSelect(entry)"
					>
						<div :class="$style.timelineIndicator">
							<span
								:class="[
									$style.timelineLine,
									$style.timelineLineAbove,
									idx === 0 && $style.timelineLineHidden,
								]"
							/>
							<span v-if="entry.status === 'unpublished'" :class="$style.timelineUnpublished">
								<N8nIcon icon="x" size="small" />
							</span>
							<span
								v-else
								:class="[
									$style.timelineDot,
									entry.isLatest ? $style.dotPublished : $style.dotPastPublished,
								]"
							/>
							<span
								:class="[
									$style.timelineLine,
									$style.timelineLineBelow,
									idx === entries.length - 1 && $style.timelineLineHidden,
								]"
							/>
						</div>
						<div :class="$style.timelineContent">
							<div :class="$style.durationRow">
								<N8nText size="xsmall" color="text-base">
									{{ entry.durationLabel }}
								</N8nText>
								<WorkflowVersionEngineBadge
									v-if="entry.versionId"
									:settings="entry.settings"
									size="xxsmall"
									:class="$style.engineBadge"
								/>
							</div>
							<div :class="$style.timelineHeader">
								<div :class="$style.timelineTitle">
									<N8nText
										:bold="true"
										size="small"
										color="text-dark"
										:class="$style.timelineTitleText"
									>
										{{ entry.title }}
									</N8nText>
									<N8nTooltip
										v-if="entry.isDeletedVersion"
										placement="top"
										:content="
											i18n.baseText(
												'workflowHistory.publishTimeline.event.activatedDeletedVersion.tooltip',
											)
										"
									>
										<N8nIcon icon="info" size="small" :class="$style.deletedVersionHint" />
									</N8nTooltip>
								</div>
								<N8nText size="small" color="text-base" :class="$style.dateText">
									{{ entry.shortDate }}
								</N8nText>
							</div>
						</div>
					</div>
				</WorkflowHistoryPublishedTooltip>
			</div>
			<div v-if="hasMore" ref="loadMoreSentinel" :class="$style.sentinel" aria-hidden="true" />
			<N8nLoading v-if="isLoadingMore" :rows="1" />
			<N8nButton
				v-if="hasLoadError"
				variant="outline"
				size="small"
				:disabled="isLoading || isLoadingMore"
				@click="retry"
			>
				{{ i18n.baseText('generic.retry') }}
			</N8nButton>
			<N8nTooltip
				v-if="showDeletedVersionsDisclaimer"
				placement="top"
				:content="
					i18n.baseText('workflowHistory.publishTimeline.deletedVersionsDisclaimer.tooltip')
				"
			>
				<N8nText size="small" color="text-light" :class="$style.deletedVersionsDisclaimer">
					{{
						i18n.baseText('workflowHistory.publishTimeline.deletedVersionsDisclaimer', {
							interpolate: { date: adoptionShortDate },
						})
					}}
					<N8nIcon icon="info" size="small" />
				</N8nText>
			</N8nTooltip>
		</template>
	</div>
</template>

<style module lang="scss">
.content {
	position: absolute;
	left: 0;
	top: 0;
	width: 100%;
	height: 100%;
	overflow-y: auto;
	padding: var(--spacing--2xs);
}

.sentinel {
	height: 1px;
}

.empty {
	display: flex;
	align-items: center;
	justify-content: center;
	text-align: center;
	padding: var(--spacing--xl) var(--spacing--m);
	height: 100%;
}

.timeline {
	display: flex;
	flex-direction: column;
}

.timelineItem {
	// The vertical padding of the item. The timeline line spans it.
	--timeline-item-padding: var(--spacing--xs);
	// Fixed row heights keep rows with and without the engine badge the same height.
	--timeline-row-height: var(--height--2xs);
	--timeline-header-height: var(--timeline-row-height);
	--timeline-marker-size: 12px;
	// Centers the marker on the header row.
	--timeline-indicator-padding: calc(
		(var(--timeline-header-height) - var(--timeline-marker-size)) / 2
	);

	display: flex;
	gap: var(--spacing--xs);
	padding: var(--timeline-item-padding) var(--spacing--2xs);
	border-radius: var(--radius);

	&.timelineItemClickable {
		cursor: pointer;

		&:hover,
		&:focus-visible {
			background-color: var(--color--background--light-1);
			outline: none;
		}
	}

	&.timelineItemSelected {
		background-color: var(--color--background--light-1);
	}
}

.timelineIndicator {
	display: flex;
	flex-direction: column;
	align-items: center;
	flex-shrink: 0;
	width: 11px;
	position: relative;
	padding-bottom: var(--timeline-indicator-padding);
}

.timelineDot {
	width: 11px;
	height: 11px;
	border-radius: 50%;
	flex-shrink: 0;
}

.dotPublished {
	background-color: var(--color--mint-600);
}

.dotPastPublished {
	border: var(--border-width) solid var(--color--text--tint-2);
}

.timelineUnpublished {
	display: flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	width: var(--timeline-marker-size);
	height: var(--timeline-marker-size);
	color: var(--color--warning);
}

.timelineLine {
	width: var(--border-width);
	background-color: var(--color--foreground);

	// Runs up through the item's top padding, to meet the line of the item above.
	&.timelineLineAbove {
		flex: 1;
		margin-top: calc((-1 * var(--timeline-item-padding)));
	}

	// Runs down through the item's bottom padding, to meet the line of the item below.
	&.timelineLineBelow {
		position: absolute;
		top: calc(100% - var(--timeline-indicator-padding));
		left: 0;
		right: 0;
		margin-inline: auto;
		height: calc(var(--timeline-item-padding) + var(--timeline-indicator-padding));
	}

	&.timelineLineHidden {
		visibility: hidden;
	}
}

.timelineContent {
	display: flex;
	flex-direction: column;
	justify-content: center;
	gap: var(--spacing--sm);
	flex-grow: 1;
	min-width: 0;
}

.timelineHeader {
	display: flex;
	align-items: center;
	min-height: var(--timeline-header-height);
	gap: var(--spacing--2xs);
}

.timelineTitle {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	flex: 1;
	min-width: 0;
}

.timelineTitleText {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.deletedVersionHint {
	flex-shrink: 0;
	color: var(--color--text--tint-2);
}

.dateText {
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}

.durationRow {
	display: flex;
	align-items: center;
	min-height: var(--timeline-row-height);
	gap: var(--spacing--4xs);
	color: var(--color--text--tint-2);
}

.engineBadge {
	margin-left: auto;
}

.deletedVersionsDisclaimer {
	display: flex;
	justify-content: center;
	align-items: center;
	gap: var(--spacing--4xs);
	padding: var(--spacing--sm) 0;
}
</style>

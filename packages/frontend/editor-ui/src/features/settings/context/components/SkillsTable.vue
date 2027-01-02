<script setup lang="ts">
import { computed, useCssModule } from 'vue';
import type {
	SkillListCollapsedSource,
	SkillListItem,
	SkillListSourceRange,
	SkillSourceListItem,
} from '@n8n/api-types';
import {
	N8nActionDropdown,
	N8nBadge,
	N8nIcon,
	N8nSpinner,
	N8nStatusDot,
	N8nText,
	N8nTooltip,
	N8nUserInfo,
	type ActionDropdownItem,
} from '@n8n/design-system';
import { N8nDataTableServer } from '@n8n/design-system/legacy';
import type { TableHeader, TableOptions } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';

import TimeAgo from '@/app/components/TimeAgo.vue';

import SkillAgentsCell from './SkillAgentsCell.vue';
import SkillScopeBadge from './SkillScopeBadge.vue';
import SkillSourceHealth from './SkillSourceHealth.vue';
import { PREFERENCES_PAGE_SIZES } from '../context.constants';
import { useSkillDeleteRule } from '../skills.utils';

type SkillAction = 'edit' | 'timeline' | 'download' | 'move' | 'stopSyncing' | 'delete';

type SourceAction =
	| 'checkNow'
	| 'reviewSkills'
	| 'openInGitHub'
	| 'changeScope'
	| 'replaceCredential'
	| 'deleteSource';

const props = defineProps<{
	skills: SkillListItem[];
	itemsLength: number;
	pageCount?: number;
	loading?: boolean;
	showAssistantAvailability?: boolean;
	/** The table renders its cover row whenever the slot exists, so the slot is withheld. */
	showEmpty?: boolean;
	showMcpAvailability?: boolean;
	/** Enables source rows. Skills must arrive grouped by source. */
	sources?: SkillSourceListItem[];
	collapsedSourceIds?: string[];
	/** Where each folded or empty source sits on the page. */
	collapsedSources?: SkillListCollapsedSource[];
	sourceRanges?: SkillListSourceRange[];
	checkingSourceIds?: string[];
	/** Source row navigated to programmatically, such as from View source or ?sourceId. */
	focusedSourceId?: string | null;
}>();

const emit = defineEmits<{
	open: [skill: SkillListItem];
	timeline: [skill: SkillListItem];
	download: [skill: SkillListItem];
	move: [skill: SkillListItem];
	toggleSource: [sourceId: string];
	checkSource: [source: SkillSourceListItem];
	moveSource: [source: SkillSourceListItem];
	/** Open the review of the updates of a source. */
	reviewSource: [source: SkillSourceListItem];
	/** Open the import of the skills of a source that are not imported yet. */
	importNewSkills: [source: SkillSourceListItem];
	deleteSource: [source: SkillSourceListItem];
	replaceCredential: [source: SkillSourceListItem];
	stopSyncing: [skill: SkillListItem];
	delete: [skill: SkillListItem];
	clearFocusedSource: [];
	'update:options': [payload: TableOptions];
}>();

const tableOptions = defineModel<TableOptions>('tableOptions', {
	default: () => ({ page: 0, itemsPerPage: 10, sortBy: [] }),
});

const i18n = useI18n();
const $style = useCssModule();
const { deleteBlockedReason } = useSkillDeleteRule();
const usersStore = useUsersStore();

function actionsFor(skill: SkillListItem): Array<ActionDropdownItem<SkillAction>> {
	const deleteBlocked = deleteBlockedReason(skill);
	return [
		{
			id: 'edit',
			// A read-only skill still opens, to read it.
			label: i18n.baseText(
				skill.canEdit
					? 'settings.context.skills.actions.edit'
					: 'settings.context.skills.actions.view',
			),
			icon: skill.canEdit ? 'pencil' : 'eye',
		},
		{
			id: 'timeline',
			label: i18n.baseText('settings.context.skills.actions.timeline'),
			icon: 'history',
		},
		{
			id: 'download',
			label: i18n.baseText('settings.context.skills.actions.download'),
			icon: 'download',
		},
		// A synced skill moves with its source. A move takes the skill out of its scope, so it
		// needs the delete permission there.
		...(skill.canDelete && !skill.sourceId
			? [
					{
						id: 'move' as const,
						label: i18n.baseText('settings.context.skills.actions.move'),
						icon: 'folder' as const,
					},
				]
			: []),
		// Only a synced skill that the user may stop syncing.
		...(skill.canStopSyncing
			? [
					{
						id: 'stopSyncing' as const,
						label: i18n.baseText('settings.context.skills.stopSyncing.action'),
						icon: 'unlink' as const,
					},
				]
			: []),
		{
			id: 'delete',
			label: i18n.baseText('settings.context.skills.actions.delete'),
			icon: 'trash-2',
			disabled: deleteBlocked !== undefined,
			tooltip: deleteBlocked,
			// The shared destructive style is red only on hover, and it colors the icon too.
			customClass: $style.deleteAction,
		},
	];
}

function onAction(skill: SkillListItem, action: SkillAction) {
	if (action === 'edit') emit('open', skill);
	else if (action === 'timeline') emit('timeline', skill);
	else if (action === 'download') emit('download', skill);
	else if (action === 'move') emit('move', skill);
	else if (action === 'stopSyncing') emit('stopSyncing', skill);
	else emit('delete', skill);
}

const sourcesById = computed(
	() => new Map((props.sources ?? []).map((source) => [source.id, source])),
);

const collapsed = computed(() => new Set(props.collapsedSourceIds ?? []));

const sourceRangesById = computed(
	() => new Map((props.sourceRanges ?? []).map((range) => [range.sourceId, range])),
);

const collapsedSourceCounts = computed(
	() =>
		new Map(
			(props.collapsedSources ?? []).map(({ sourceId, skillCount }) => [sourceId, skillCount]),
		),
);

function groupOf(skill: SkillListItem): string | undefined {
	return skill.sourceId ?? undefined;
}

const extraGroups = computed(() =>
	(props.collapsedSources ?? []).map(({ sourceId, index }) => ({ group: sourceId, index })),
);

/** A source with no synced skills has nothing to fold. */
function canFold(sourceId: string): boolean {
	return collapsedSourceCounts.value.get(sourceId) !== 0;
}

function sourceNote(sourceId: string): string | undefined {
	const range = sourceRangesById.value.get(sourceId);
	if (collapsed.value.has(sourceId)) {
		const count =
			range?.total ??
			collapsedSourceCounts.value.get(sourceId) ??
			sourcesById.value.get(sourceId)?.skillCount;
		if (!count) return undefined;
		return i18n.baseText('settings.context.skills.sources.collapsedCount', {
			interpolate: { count: count.toLocaleString(i18n.locale) },
			adjustToNumber: count,
		});
	}
	if (!range || (range.start === 1 && range.end === range.total)) return undefined;
	return i18n.baseText(
		range.start === range.end
			? 'settings.context.skills.sources.pagePosition'
			: 'settings.context.skills.sources.pageRange',
		{
			interpolate: {
				start: range.start.toLocaleString(i18n.locale),
				end: range.end.toLocaleString(i18n.locale),
				count: range.total.toLocaleString(i18n.locale),
			},
		},
	);
}

function toggleSource(sourceId: string) {
	if (canFold(sourceId)) emit('toggleSource', sourceId);
}

/** `owner/repository · branch`, the one format for a repository everywhere. */
function sourceName(sourceId: string): string {
	const source = sourcesById.value.get(sourceId);
	// A source of a type that this build cannot read, or one that has not loaded yet.
	if (!source) return i18n.baseText('settings.context.skills.sources.unknown');
	return [source.label, source.ref].filter(Boolean).join(' · ');
}

function scopeOf(source: SkillSourceListItem) {
	return {
		scope: source.projectId ? ('project' as const) : ('instance' as const),
		projectId: source.projectId,
		projectName: source.projectName,
		projectType: source.projectType,
	};
}

/** The updates that wait for review. Users without update rights see no count. */
function updateCount(source: SkillSourceListItem): number {
	return source.canReview ? source.updatesAvailable + source.updatesBlocked : 0;
}

function sourceActions(source: SkillSourceListItem): Array<ActionDropdownItem<SourceAction>> {
	const items: Array<ActionDropdownItem<SourceAction>> = [];
	if (source.canReview) {
		items.push({
			id: 'reviewSkills',
			label: i18n.baseText('settings.context.skills.sources.reviewSkills'),
			icon: 'book-open',
		});
		items.push({
			id: 'checkNow',
			label: i18n.baseText('settings.context.skills.checkForUpdates.action'),
			icon: 'refresh-cw',
		});
	}
	if (source.canMove) {
		items.push({
			id: 'changeScope',
			label: i18n.baseText('settings.context.skills.moveSource.action'),
			icon: 'folder',
		});
	}
	items.push({
		id: 'openInGitHub',
		label: i18n.baseText('settings.context.skills.sources.openInGitHub'),
		icon: 'external-link',
	});
	if (source.canReplaceCredential) {
		items.push({
			id: 'replaceCredential',
			label: i18n.baseText('settings.context.skills.sources.replaceCredential.action'),
			icon: 'key-round',
		});
	}
	if (source.canDelete) {
		items.push({
			id: 'deleteSource',
			label: i18n.baseText('settings.context.skills.sources.delete.action'),
			icon: 'trash-2',
			variant: 'destructive',
		});
	}
	return items;
}

function onSourceAction(source: SkillSourceListItem, action: SourceAction) {
	if (action === 'checkNow') emit('checkSource', source);
	// The skills of the source that are not imported, with those taken out of the "N new" count.
	else if (action === 'reviewSkills') emit('importNewSkills', source);
	else if (action === 'changeScope') emit('moveSource', source);
	else if (action === 'deleteSource') emit('deleteSource', source);
	else if (action === 'replaceCredential') emit('replaceCredential', source);
	else window.open(source.webUrl, '_blank', 'noopener,noreferrer');
}

function isNested(skill: SkillListItem): boolean {
	return !!props.sources && !!skill.sourceId;
}

function groupRowProps(sourceId: string) {
	return { class: canFold(sourceId) ? $style.groupRowFoldable : undefined };
}

function onGroupClick(_event: MouseEvent, { group }: { group: string }) {
	toggleSource(group);
}

function onGroupBlur(sourceId: string) {
	if (props.focusedSourceId === sourceId) emit('clearFocusedSource');
}

function onRowClick(_event: MouseEvent, payload: { item: SkillListItem }) {
	emit('open', payload.item);
}

// The endpoint sorts by name and by last update only. Pixel widths are the starting
// sizes; the user can resize each column, as in the users table. The actions column stays fixed.
const headers = computed<Array<TableHeader<SkillListItem>>>(() => [
	{
		title: i18n.baseText('settings.context.skills.columns.skill'),
		key: 'name',
		width: 300,
	},
	{
		title: i18n.baseText('settings.context.skills.columns.scope'),
		key: 'scope',
		width: 220,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.context.skills.columns.agents'),
		key: 'usedByAgents',
		width: 110,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.context.skills.columns.createdBy'),
		key: 'createdBy',
		width: 220,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.context.skills.columns.updatedAt'),
		key: 'updatedAt',
		// Wide enough for the health icon, "N new" and "N updates" in one row.
		width: props.sources ? 240 : 130,
	},
	{
		title: '',
		key: 'actions',
		align: 'end',
		width: 64,
		disableSort: true,
		resize: false,
		value: () => undefined,
	},
]);
</script>

<template>
	<div data-test-id="skills-table">
		<N8nDataTableServer
			v-model:page="tableOptions.page"
			v-model:items-per-page="tableOptions.itemsPerPage"
			:sort-by="tableOptions.sortBy"
			:headers="headers"
			:items="props.skills"
			:items-length="props.itemsLength"
			:page-count="props.pageCount"
			:loading="props.loading"
			:page-sizes="PREFERENCES_PAGE_SIZES"
			:row-props="{ class: $style.row }"
			:group-by="props.sources ? groupOf : undefined"
			:extra-groups="extraGroups"
			:collapsed-groups="props.collapsedSourceIds ?? []"
			:group-row-props="groupRowProps"
			:pin-columns="props.sources ? 1 : 0"
			:pin-end-columns="props.sources ? 2 : 0"
			@update:options="emit('update:options', $event)"
			@click:row="onRowClick"
			@click:group="onGroupClick"
		>
			<!-- A source heads its synced skills. Its scope and its actions sit in their columns. -->
			<template #[`group.name`]="{ group }">
				<div
					:id="`skill-source-${group}`"
					tabindex="-1"
					:class="[$style.group, props.focusedSourceId === group && $style.groupFocused]"
					data-test-id="skill-group-header"
					@blur="onGroupBlur(group)"
				>
					<button
						v-if="canFold(group)"
						type="button"
						:class="$style.groupToggle"
						:aria-expanded="!collapsed.has(group)"
						:aria-label="sourceName(group)"
						:aria-describedby="sourceNote(group) ? `skill-source-count-${group}` : undefined"
						data-test-id="skill-group-toggle"
						@click.stop="toggleSource(group)"
					>
						<N8nIcon
							:icon="collapsed.has(group) ? 'chevron-right' : 'chevron-down'"
							size="small"
							color="text-light"
						/>
					</button>
					<span v-else :class="$style.groupToggleSpace" />
					<N8nIcon icon="git-branch" size="small" color="text-light" />
					<div :class="$style.groupLabel">
						<N8nText
							size="small"
							color="text-dark"
							bold
							:class="$style.groupTitle"
							:title="sourceName(group)"
							data-test-id="skill-group-title"
						>
							{{ sourceName(group) }}
						</N8nText>
						<N8nText
							v-if="!canFold(group)"
							size="xsmall"
							color="text-light"
							:class="$style.groupNote"
							data-test-id="skill-group-empty"
						>
							{{ i18n.baseText('settings.context.skills.sources.noSyncedSkills') }}
						</N8nText>
						<N8nText
							v-else-if="sourceNote(group)"
							:id="`skill-source-count-${group}`"
							size="xsmall"
							color="text-light"
							:class="$style.groupNote"
							data-test-id="skill-group-count"
						>
							{{ sourceNote(group) }}
						</N8nText>
					</div>
				</div>
			</template>

			<template #[`group.scope`]="{ group }">
				<SkillScopeBadge
					v-if="sourcesById.get(group)"
					:skill="scopeOf(sourcesById.get(group)!)"
					:project-icon="sourcesById.get(group)!.projectIcon"
				/>
			</template>

			<!-- Health and updates stay beside the source menu when the table scrolls. -->
			<template #[`group.updatedAt`]="{ group }">
				<div v-if="sourcesById.get(group)" :class="$style.sourceStatus">
					<SkillSourceHealth :source="sourcesById.get(group)!" />
					<N8nSpinner
						v-if="props.checkingSourceIds?.includes(group)"
						size="small"
						data-test-id="skill-group-checking"
					/>
					<button
						v-if="
							sourcesById.get(group)!.canReview && sourcesById.get(group)!.newSkillsAvailable > 0
						"
						type="button"
						:class="$style.updateButton"
						data-test-id="skill-group-review-new"
						data-attr="skill-group-review-new"
						@click.stop="emit('importNewSkills', sourcesById.get(group)!)"
					>
						<N8nBadge variant="outline" data-test-id="skill-group-new">
							<template #leading>
								<N8nStatusDot variant="success" data-test-id="skill-group-new-dot" />
							</template>
							{{
								i18n.baseText('settings.context.skills.sources.new', {
									interpolate: { count: sourcesById.get(group)!.newSkillsAvailable },
								})
							}}
						</N8nBadge>
					</button>
					<button
						v-if="
							!props.checkingSourceIds?.includes(group) && updateCount(sourcesById.get(group)!) > 0
						"
						type="button"
						:class="$style.updateButton"
						data-test-id="skill-group-review-updates"
						data-attr="skill-group-review-updates"
						@click.stop="emit('reviewSource', sourcesById.get(group)!)"
					>
						<N8nBadge variant="outline">
							<template #leading>
								<N8nStatusDot
									:variant="sourcesById.get(group)!.updatesAvailable > 0 ? 'warning' : 'danger'"
									data-test-id="skill-group-update-status"
								/>
							</template>
							<span data-test-id="skill-group-updates">
								{{
									i18n.baseText(
										sourcesById.get(group)!.updatesAvailable > 0
											? 'settings.context.skills.sources.updates'
											: 'settings.context.skills.sources.updatesBlocked',
										{
											interpolate: { count: updateCount(sourcesById.get(group)!) },
											adjustToNumber: updateCount(sourcesById.get(group)!),
										},
									)
								}}
							</span>
						</N8nBadge>
					</button>
				</div>
			</template>

			<template #[`group.actions`]="{ group }">
				<div
					v-if="sourcesById.get(group)"
					:class="$style.actions"
					data-test-id="skill-group-actions"
					@click.stop
				>
					<N8nActionDropdown
						:items="sourceActions(sourcesById.get(group)!)"
						:aria-label="
							i18n.baseText('settings.context.skills.sources.actions', {
								interpolate: { source: sourceName(group) },
							})
						"
						placement="bottom-end"
						@select="(action: SourceAction) => onSourceAction(sourcesById.get(group)!, action)"
					/>
				</div>
			</template>

			<template v-if="props.showEmpty" #cover>
				<slot name="empty" />
			</template>

			<template #[`item.name`]="{ item }">
				<div :class="[$style.skillCell, isNested(item) && $style.nested]">
					<div :class="$style.skillTitle">
						<N8nText size="medium" color="text-dark" data-test-id="skill-name">
							{{ item.name }}
						</N8nText>
						<N8nTooltip
							v-if="props.showAssistantAvailability && item.availableToAssistant"
							:content="i18n.baseText('settings.context.skills.assistant.label')"
						>
							<N8nBadge
								variant="secondary"
								leading-icon="n8n-assistant"
								data-test-id="skill-assistant-badge"
							>
								{{ i18n.baseText('settings.context.skills.assistant.badge') }}
							</N8nBadge>
						</N8nTooltip>
						<N8nTooltip
							v-if="props.showMcpAvailability && item.availableToMCP"
							placement="right"
							:content="i18n.baseText('settings.context.skills.modal.mcp.label')"
						>
							<span
								role="img"
								:aria-label="i18n.baseText('settings.context.skills.modal.mcp.label')"
								data-test-id="skill-available-to-mcp-icon"
							>
								<N8nIcon icon="mcp" size="medium" color="text-light" />
							</span>
						</N8nTooltip>
					</div>
					<N8nText size="small" color="text-light" :class="$style.description">
						{{ item.description }}
					</N8nText>
				</div>
			</template>

			<template #[`item.scope`]="{ item }">
				<SkillScopeBadge :skill="item" />
			</template>

			<template #[`item.usedByAgents`]="{ item }">
				<SkillAgentsCell :skill="item" />
			</template>

			<template #[`item.createdBy`]="{ item }">
				<div v-if="item.createdBy" :class="$style.creator" data-test-id="skill-created-by">
					<N8nUserInfo
						:first-name="item.createdBy.firstName"
						:last-name="item.createdBy.lastName"
						:email="item.createdBy.email"
						:is-current-user="item.createdBy.id === usersStore.currentUserId"
						hide-avatar
					/>
				</div>
				<N8nText v-else size="small" color="text-light" data-test-id="skill-created-by-none">
					—
				</N8nText>
			</template>

			<template #[`item.updatedAt`]="{ item }">
				<N8nText size="small" color="text-light" data-test-id="skill-updated-at">
					<TimeAgo :date="item.updatedAt" />
				</N8nText>
			</template>

			<template #[`item.actions`]="{ item }">
				<div :class="$style.actions" data-test-id="skill-actions" @click.stop>
					<N8nActionDropdown
						:items="actionsFor(item)"
						placement="bottom-end"
						@select="(action: SkillAction) => onAction(item, action)"
					/>
				</div>
			</template>
		</N8nDataTableServer>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.deleteAction:not([data-disabled]) {
	:global(.n8n-text) {
		color: var(--text-color--danger);
	}
}

.skillCell {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}

.creator {
	padding-block: var(--spacing--2xs);
	min-width: 0;
}

.skillTitle {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
}

.description {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.actions {
	display: flex;
	justify-content: flex-end;
}

.row {
	cursor: pointer;
}
.nested {
	padding-left: var(--spacing--lg);
}

.group {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
	padding-block: var(--spacing--5xs);
	padding-inline: var(--spacing--4xs);
	border-radius: var(--radius);

	&:focus-visible {
		@include focus.focus-ring;
		outline-offset: calc(-1 * var(--focus--border-width));
	}
}

.groupFocused {
	@include focus.focus-ring;
	outline-offset: calc(-1 * var(--focus--border-width));
	background-color: var(--background--info);
}

.groupLabel {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}

.groupTitle {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.groupNote {
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}

.groupToggle {
	display: inline-flex;
	padding: 0;
	border: none;
	background: none;
	cursor: pointer;
}

.groupToggleSpace {
	display: inline-block;
	width: var(--spacing--sm);
}

.groupRowFoldable {
	cursor: pointer;
}

.updateButton {
	display: inline-flex;
	padding: 0;
	border: none;
	border-radius: var(--radius--sm);
	background: none;
	cursor: pointer;
}

/* One row of same-size badges, which wraps only when the column is too narrow. */
.sourceStatus {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--4xs) var(--spacing--2xs);
	padding-block: var(--spacing--5xs);
}
</style>

<script setup lang="ts">
import { computed } from 'vue';
import type { SkillVersionSummary } from '@n8n/api-types';
import { N8nSwitch, N8nText, N8nVersionHistory } from '@n8n/design-system';
import type {
	ActionDropdownItem,
	VersionHistoryActionPayload,
	VersionHistoryItem,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { preferenceUserName } from '@/features/settings/context/context.utils';

// A click on the row opens a version, so the menu has no open item.
type VersionAction = 'restore' | 'use';

const props = defineProps<{
	/** Newest first, so the first one is the latest. */
	versions: SkillVersionSummary[];
	/** The version the editor shows. */
	shownVersion?: number;
	canRestore: boolean;
	/**
	 * Agent builder only: the agent the editor was opened from, and which versions its
	 * draft and published agent run. Absent in Settings.
	 */
	agent?: { name: string; draft: number; published: number | null; pinned: boolean };
}>();

const emit = defineEmits<{
	open: [version: number];
	restore: [version: number];
	/** Compare this version with the version the editor shows. */
	compare: [version: number];
	/** Agent builder: pin the agent draft to this version. */
	use: [version: number];
	/** Agent builder: let the agent draft follow the latest version. */
	useLatest: [];
}>();

const i18n = useI18n();

/** The note of a version that an import made. */
function importNote(version: SkillVersionSummary): string | undefined {
	const note = version.versionNote?.system;
	if (note?.type === 'imported') return i18n.baseText('agents.builder.skills.versions.imported');
	if (note?.type === 'import-kept-current') {
		return i18n.baseText('agents.builder.skills.versions.copiedDuringImport', {
			interpolate: { version: note.previousVersion },
		});
	}
	return undefined;
}

function actionsFor(index: number, version: number): Array<ActionDropdownItem<VersionAction>> {
	return [
		...(props.agent && version !== props.agent.draft
			? [
					{
						id: 'use' as const,
						label: i18n.baseText('agents.builder.skills.versions.useIn', {
							interpolate: { agent: props.agent.name },
						}),
						icon: 'node-pin' as const,
					},
				]
			: []),
		// The latest version needs no restore: it is what the editor shows.
		...(props.canRestore && index > 0
			? [
					{
						id: 'restore' as const,
						label: i18n.baseText('agents.builder.skills.versions.restore'),
						icon: 'history' as const,
					},
				]
			: []),
	];
}

/** The id of a row is its version number, so the events of the list name the version. */
const items = computed<VersionHistoryItem[]>(() =>
	props.versions.map((version, index) => {
		const isLatest = index === 0;
		const isPublished = props.agent?.published === version.version;
		// The draft marker stays also on the latest version: a pinned draft can be the latest one.
		const isPinnedDraft = !!props.agent?.pinned && props.agent.draft === version.version;
		const isShown = version.version === props.shownVersion;
		const { date, time } = convertToDisplayDate(version.createdAt);
		const details = [
			isLatest && i18n.baseText('agents.builder.skills.versions.latest'),
			isPublished && i18n.baseText('agents.builder.skills.versions.inPublishedAgent'),
			isPinnedDraft && i18n.baseText('agents.builder.skills.versions.inAgentDraft'),
			importNote(version),
		].filter((detail): detail is string => !!detail);
		return {
			id: String(version.version),
			label: i18n.baseText('agents.builder.skills.versions.number', {
				interpolate: { version: version.version },
			}),
			detail: details.join(' · ') || undefined,
			author:
				preferenceUserName(version.createdBy) ||
				i18n.baseText('agents.builder.skills.versions.unknownUser'),
			createdAt: i18n.baseText('agents.builder.skills.versions.savedAt', {
				interpolate: { date, time },
			}),
			createdAtIso: version.createdAt,
			// The published version wins: it is the one that runs live.
			status: isPublished ? 'published' : isLatest ? 'latest' : 'default',
			// The shown version cannot compare with itself.
			showCompare: !isShown,
			compareTooltip: i18n.baseText('agents.builder.skills.versions.compare', {
				interpolate: { from: version.version, to: props.shownVersion ?? '' },
			}),
			actions: actionsFor(index, version.version),
		};
	}),
);

const selectedId = computed(() =>
	props.shownVersion === undefined ? undefined : String(props.shownVersion),
);

function onAction({ itemId, actionId }: VersionHistoryActionPayload) {
	if (actionId === 'use') emit('use', Number(itemId));
	else if (actionId === 'restore') emit('restore', Number(itemId));
}
</script>

<template>
	<aside :class="$style.panel" data-testid="skill-version-timeline">
		<div :class="$style.header">
			<N8nText tag="h3" size="medium" bold :class="$style.title">
				{{ i18n.baseText('agents.builder.skills.versions.title') }}
			</N8nText>
			<N8nSwitch
				v-if="props.agent"
				:model-value="!props.agent.pinned"
				:label="i18n.baseText('agents.builder.skills.versions.useLatest')"
				data-testid="skill-version-use-latest"
				@update:model-value="$event ? emit('useLatest') : emit('use', props.agent.draft)"
			/>
		</div>
		<N8nVersionHistory
			:class="$style.list"
			:items="items"
			:selected-id="selectedId"
			:label="i18n.baseText('agents.builder.skills.versions.title')"
			@select="emit('open', Number($event))"
			@compare="emit('compare', Number($event))"
			@action="onAction"
		/>
	</aside>
</template>

<style module lang="scss">
/* The list is the scrollport, so the panel takes the height of its parent and does not scroll.
   The panel has no padding: the list has its own inset, as in the design-system story. */
.panel {
	display: flex;
	flex-direction: column;
	height: 100%;
	min-height: 0;
}

.header {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	gap: var(--spacing--sm);
	padding: var(--spacing--xs);
}

.title {
	margin: 0;
}

/* The inset of the rows is the padding of the header, so the rows are in line with the title. */
.list {
	flex: 1;
	min-height: 0;
	--version-history--inset: var(--spacing--xs);
}
</style>

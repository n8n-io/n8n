<script setup lang="ts">
import { computed, useCssModule } from 'vue';
import type { SkillVersionSummary } from '@n8n/api-types';
import {
	N8nActionDropdown,
	N8nIconButton,
	N8nSwitch,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import type { ActionDropdownItem } from '@n8n/design-system';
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
const $style = useCssModule();

const versionsWithNotes = computed(() =>
	props.versions.map((version) => {
		const note = version.versionNote?.system;
		let explanation: { label: string; tooltip: string } | undefined;
		if (note?.type === 'imported') {
			explanation = {
				label: i18n.baseText('agents.builder.skills.versions.imported'),
				tooltip: i18n.baseText('agents.builder.skills.versions.importedTooltip'),
			};
		} else if (note?.type === 'import-kept-current') {
			explanation = {
				label: i18n.baseText('agents.builder.skills.versions.copiedDuringImport', {
					interpolate: { version: note.previousVersion },
				}),
				tooltip: i18n.baseText('agents.builder.skills.versions.copiedDuringImportTooltip'),
			};
		}
		return { version, explanation };
	}),
);

function savedBy(version: SkillVersionSummary): string {
	const { date, time } = convertToDisplayDate(version.createdAt);
	return i18n.baseText('agents.builder.skills.versions.savedBy', {
		interpolate: {
			author:
				preferenceUserName(version.createdBy) ||
				i18n.baseText('agents.builder.skills.versions.unknownUser'),
			date,
			time,
		},
	});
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

/** The menu items of each row, computed once per render and not per template use. */
const actionsByVersion = computed(
	() => new Map(props.versions.map((v, index) => [v.version, actionsFor(index, v.version)])),
);

function onAction(version: number, action: VersionAction) {
	if (action === 'use') emit('use', version);
	else emit('restore', version);
}

function isShown(version: SkillVersionSummary) {
	return version.version === props.shownVersion;
}

/** The dot of a row: the draft and the published agent in the builder, the latest in Settings. */
function dotClass(version: number, index: number) {
	if (!props.agent) return index === 0 && $style.latestDot;
	return [
		version === props.agent.draft && $style.draftDot,
		version === props.agent.published && $style.publishedDot,
	];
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
		<ol :class="$style.list">
			<li
				v-for="({ version, explanation }, index) in versionsWithNotes"
				:key="version.id"
				:class="[$style.row, isShown(version) && $style.shown]"
				:data-testid="`skill-version-row-${version.version}`"
				@click="emit('open', version.version)"
			>
				<span :class="[$style.dot, dotClass(version.version, index)]" aria-hidden="true" />
				<div :class="$style.text">
					<span :class="$style.versionLine">
						<N8nText size="small" color="text-dark" bold>
							{{
								i18n.baseText('agents.builder.skills.versions.number', {
									interpolate: { version: version.version },
								})
							}}
						</N8nText>
						<N8nText v-if="index === 0" size="small" color="text-light">
							{{ i18n.baseText('agents.builder.skills.versions.latest') }}
						</N8nText>
						<N8nText
							v-if="props.agent && version.version === props.agent.published"
							size="small"
							color="text-light"
							data-testid="skill-version-published"
						>
							{{ i18n.baseText('agents.builder.skills.versions.inPublishedAgent') }}
						</N8nText>
					</span>
					<N8nText size="small" color="text-light">{{ savedBy(version) }}</N8nText>
					<N8nTooltip v-if="explanation" as-child>
						<template #content>{{ explanation.tooltip }}</template>
						<N8nText size="small" color="text-light" :class="$style.importNote" tabindex="0">
							{{ explanation.label }}
						</N8nText>
					</N8nTooltip>
				</div>
				<span :class="$style.actions" @click.stop>
					<!-- The shown version cannot compare with itself. The button keeps its place, so the
					     row does not change size when the user opens another version. -->
					<N8nIconButton
						:class="isShown(version) && $style.placeholder"
						:disabled="isShown(version)"
						:aria-hidden="isShown(version) || undefined"
						:tabindex="isShown(version) ? -1 : undefined"
						variant="ghost"
						size="small"
						icon="file-diff"
						:aria-label="
							i18n.baseText('agents.builder.skills.versions.compare', {
								interpolate: { from: version.version, to: props.shownVersion ?? '' },
							})
						"
						:data-testid="`skill-version-compare-${version.version}`"
						@click="emit('compare', version.version)"
					/>
					<!-- A version with no actions keeps an empty slot, so the compare buttons stay in line. -->
					<N8nIconButton
						v-if="!actionsByVersion.get(version.version)?.length"
						:class="$style.placeholder"
						variant="ghost"
						size="small"
						icon="ellipsis"
						disabled
						aria-hidden="true"
						tabindex="-1"
						:data-testid="`skill-version-actions-${version.version}`"
					/>
					<N8nActionDropdown
						v-else
						:items="actionsByVersion.get(version.version) ?? []"
						activator-icon="ellipsis"
						activator-size="small"
						placement="bottom-end"
						:data-testid="`skill-version-actions-${version.version}`"
						@select="(action: VersionAction) => onAction(version.version, action)"
					/>
				</span>
			</li>
		</ol>
	</aside>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';

.panel {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--md) var(--spacing--sm) var(--spacing--md) var(--spacing--md);
}

.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
}

.title {
	margin: 0;
}

.list {
	--skill-version-timeline--gap: var(--spacing--lg);
	display: flex;
	flex-direction: column;
	gap: var(--skill-version-timeline--gap);
	margin: 0;
	padding: 0;
	list-style: none;
}

.row {
	position: relative;
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	padding: var(--spacing--2xs) var(--spacing--xs);
	border-radius: var(--radius);
	cursor: pointer;

	&:hover,
	&.shown {
		background-color: var(--background--hover);
	}

	/* Each half meets the adjacent row halfway across the gap, regardless of row height. */
	&:not(:first-child)::before,
	&:not(:last-child)::after {
		content: '';
		position: absolute;
		left: calc(var(--spacing--xs) + var(--spacing--3xs) / 2 - 0.5px);
		border-left: var(--border);
	}

	&:not(:first-child)::before {
		top: calc(var(--skill-version-timeline--gap) / -2);
		bottom: calc(50% + var(--spacing--3xs) / 2);
	}

	&:not(:last-child)::after {
		top: calc(50% + var(--spacing--3xs) / 2);
		bottom: calc(var(--skill-version-timeline--gap) / -2);
	}
}

.dot {
	width: var(--spacing--3xs);
	height: var(--spacing--3xs);
	flex-shrink: 0;
	border: var(--border);
	border-radius: 50%;
	background-color: var(--color--background--light-3);
}

.draftDot {
	border-color: var(--color--warning);
	background-color: var(--color--warning);
}

.latestDot {
	border-color: var(--color--success);
	background-color: var(--color--success);
}

.publishedDot {
	border-color: var(--color--teal);
	background-color: var(--color--teal);
}

/* The draft and the published agent run the same version: an amber dot with a teal ring. */
.draftDot.publishedDot {
	border-color: var(--color--teal);
	background-color: var(--color--warning);
}

.versionLine {
	display: flex;
	align-items: baseline;
	gap: var(--spacing--4xs);
}

.text {
	display: flex;
	flex-direction: column;
	flex: 1;
	min-width: 0;
}
.actions {
	display: flex;
	align-items: center;
	gap: var(--spacing--5xs);
}

.importNote {
	@include focus.focus-visible-ring;
	align-self: flex-start;
	cursor: help;
	text-decoration: underline dotted;
	text-underline-offset: var(--spacing--5xs);
}

.placeholder {
	visibility: hidden;
}
</style>

<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { useRouter } from 'vue-router';
import { parseAgentSkillWorkflowMentions, type SkillWorkflowMention } from '@n8n/api-types';
import {
	N8nButton,
	N8nIcon,
	N8nListbox,
	N8nListboxItem,
	N8nSidebar,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

import { VIEWS } from '@n8n/frontend-constants/views';
import { WORKFLOWS_IN_SKILLS_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import type { AgentSkill } from '@/features/agents/types';
import { useSkillWorkflowNoteData } from '@/features/agents/composables/useSkillWorkflowNoteData';
import {
	AGENT_BLOCKING_NOTES,
	getSkillWorkflowNotes,
	type SkillWorkflowNote,
} from '@/features/agents/utils/skillWorkflowNotes';
import SkillWorkflowMentionPicker from './SkillWorkflowMentionPicker.vue';
import SkillDiffCount from './skillVersions/SkillDiffCount.vue';
import type {
	FileChange,
	FileStatus,
} from '@/features/agents/components/skillVersions/skillVersionDiff';

const SKILL_FILE = 'SKILL.md';
const REFERENCES_FOLDER = 'references';
/** The folders that a skill package usually has. Each one has a title for its section. */
const FOLDER_TITLES: Record<string, BaseTextKey> = {
	[REFERENCES_FOLDER]: 'agents.builder.skills.references.title',
	scripts: 'agents.builder.skills.files.folder.scripts',
	assets: 'agents.builder.skills.files.folder.assets',
	templates: 'agents.builder.skills.files.folder.templates',
	examples: 'agents.builder.skills.files.folder.examples',
};
const statusLabels: Record<FileStatus, BaseTextKey> = {
	added: 'agents.builder.skills.versions.fileAdded',
	removed: 'agents.builder.skills.versions.fileDeleted',
	modified: 'agents.builder.skills.versions.fileModified',
};
const statusIcons = { added: 'file-plus', removed: 'file-minus', modified: 'file-diff' } as const;

const props = withDefaults(
	defineProps<{
		skill: AgentSkill;
		selectedPath: string;
		addReferenceDisabled?: boolean;
		readOnly?: boolean;
		/** Reference files that block a save, marked so the user can find them. */
		invalidPaths?: string[];
		/** Compare mode: lines added and removed in each file, keyed by path. */
		changeCounts?: Record<string, FileChange>;
		mentionProjectId?: string;
		mentionProjectName?: string;
		availableToMcp?: boolean;
		outsideProjectWorkflowIds?: string[];
		agentContext?: boolean;
		/**
		 * The list sits above the content and not beside it, for a narrow parent. The list is then
		 * a plain block: a resizable sidebar has no use there.
		 */
		stacked?: boolean;
	}>(),
	{
		addReferenceDisabled: false,
		readOnly: false,
		invalidPaths: () => [],
		mentionProjectId: undefined,
		mentionProjectName: undefined,
		availableToMcp: false,
		outsideProjectWorkflowIds: () => [],
		agentContext: false,
		stacked: false,
	},
);

const emit = defineEmits<{
	select: [path: string];
	'add-reference': [];
	'remove-reference': [path: string];
	'add-workflow': [mention: SkillWorkflowMention];
}>();

const i18n = useI18n();
const router = useRouter();
const posthog = usePostHog();
type FileRow = {
	path: string;
	/** The path inside the folder of the section, so a row does not repeat the folder. */
	name: string;
	change?: FileChange;
};
type FileSection = {
	/** The top-level folder. `undefined` for the files beside SKILL.md, which have no section. */
	folder?: string;
	title?: string;
	rows: FileRow[];
};

/** The top-level folder of a file, or `undefined` for a file beside SKILL.md. */
function folderOf(path: string): string | undefined {
	const slash = path.indexOf('/');
	return slash === -1 ? undefined : path.slice(0, slash);
}

/**
 * The files in sections, one for each top-level folder. The files beside SKILL.md come first and
 * have no section. "References" is always there, because the user adds files to it. The other
 * folders follow in alphabetical order, and only when they have files.
 */
const fileSections = computed<FileSection[]>(() => {
	const root: FileRow[] = [];
	const byFolder = new Map<string, FileRow[]>([[REFERENCES_FOLDER, []]]);
	for (const { path } of props.skill.references ?? []) {
		const folder = folderOf(path);
		const change = props.changeCounts?.[path];
		if (folder === undefined) {
			root.push({ path, name: path, change });
			continue;
		}
		const rows = byFolder.get(folder) ?? [];
		rows.push({ path, name: path.slice(folder.length + 1), change });
		byFolder.set(folder, rows);
	}
	const titleOf = (folder: string) =>
		Object.hasOwn(FOLDER_TITLES, folder) ? i18n.baseText(FOLDER_TITLES[folder]) : folder;
	const otherFolders = [...byFolder.keys()]
		.filter((folder) => folder !== REFERENCES_FOLDER)
		.sort((left, right) => left.localeCompare(right));
	return [
		{ rows: root },
		...[REFERENCES_FOLDER, ...otherFolders].map((folder) => ({
			folder,
			title: titleOf(folder),
			rows: byFolder.get(folder) ?? [],
		})),
	];
});
const workflowMentionsEnabled = computed(() =>
	posthog.isVariantEnabled(
		WORKFLOWS_IN_SKILLS_EXPERIMENT.name,
		WORKFLOWS_IN_SKILLS_EXPERIMENT.variant,
	),
);
const addWorkflowOpen = ref(false);
const projectSkillsOnlyId = useId();
const showProjectSkillsOnly = computed(
	() => props.mentionProjectId === undefined && !props.readOnly,
);
const mentionedWorkflows = computed(() => parseAgentSkillWorkflowMentions(props.skill));
const mentionedWorkflowIds = computed(() =>
	mentionedWorkflows.value.map(({ workflowId }) => workflowId),
);
const { noteData } = useSkillWorkflowNoteData(mentionedWorkflowIds, workflowMentionsEnabled);
const NOTE_TEXT_KEYS: Record<SkillWorkflowNote, BaseTextKey> = {
	notFound: 'agents.builder.skills.workflowMentions.note.notFound',
	archived: 'agents.builder.skills.workflowMentions.note.archived',
	agentTrigger: 'agents.builder.skills.workflowMentions.note.agentTrigger',
	mcpTrigger: 'agents.builder.skills.workflowMentions.note.mcpTrigger',
	mcpUnavailable: 'agents.builder.skills.workflowMentions.note.mcpUnavailable',
	unpublished: 'agents.builder.skills.workflowMentions.note.unpublished',
	outsideProject: 'agents.builder.skills.workflowMentions.note.outsideProject',
};
const workflowRows = computed(() =>
	mentionedWorkflows.value.map((workflow) => {
		const data = noteData.value.get(workflow.workflowId);
		const allNotes =
			data === undefined
				? []
				: getSkillWorkflowNotes(data, {
						availableToMCP: props.availableToMcp,
						projectId: props.agentContext ? undefined : props.mentionProjectId,
					});
		const outsideProjectWarnings = props.outsideProjectWorkflowIds.includes(workflow.workflowId)
			? [
					i18n.baseText('agents.builder.validation.issue.tool.workflow.notInProject', {
						interpolate: { id: workflow.name || workflow.workflowId },
					}),
				]
			: [];
		const isWarning = (note: SkillWorkflowNote) =>
			props.agentContext && AGENT_BLOCKING_NOTES.includes(note);
		const toText = (note: SkillWorkflowNote) => i18n.baseText(NOTE_TEXT_KEYS[note]);
		return {
			...workflow,
			warnings: [...outsideProjectWarnings, ...allNotes.filter(isWarning).map(toText)],
			notes: allNotes.filter((note) => !isWarning(note)).map(toText),
		};
	}),
);

function workflowUrl(workflowId: string) {
	return router.resolve({ name: VIEWS.WORKFLOW, params: { workflowId } }).href;
}

function isInvalid(path: string) {
	return props.invalidPaths.includes(path);
}

/** The name a screen reader reads for a reference row. The status icon itself is hidden from it. */
function referenceLabel(path: string) {
	const label = isInvalid(path)
		? i18n.baseText('agents.builder.skills.references.invalidLabel', { interpolate: { path } })
		: path;
	const status = props.changeCounts?.[path]?.status;
	if (!status) return label;
	return `${label}, ${i18n.baseText(statusLabels[status])}`;
}

/** A section header keeps its keys, so a key on its controls does not move or select a file. */
function stopSectionKeys(event: KeyboardEvent) {
	if (event.key !== 'Tab') event.stopPropagation();
}

/** The section of the workflows. A folder section has the name of its folder as its key. */
const WORKFLOWS_SECTION = '/workflows';

/**
 * The sections that the user closed with a click on the title. All sections start open. The
 * workflows key has a slash, so it is not the name of a top-level folder.
 */
const closedSections = ref<string[]>([]);
const sectionsId = useId();
const workflowsId = useId();

function isOpen(section: string) {
	return !closedSections.value.includes(section);
}

function openSection(section: string) {
	closedSections.value = closedSections.value.filter((closed) => closed !== section);
}

function toggleSection(section: string) {
	if (isOpen(section)) closedSections.value = [...closedSections.value, section];
	else openSection(section);
}

function onAddReference() {
	openSection(REFERENCES_FOLDER);
	emit('add-reference');
}

function onAddWorkflow(mention: SkillWorkflowMention) {
	openSection(WORKFLOWS_SECTION);
	emit('add-workflow', mention);
}

// A file that opens from outside the list must show in the list: a new reference, a link in
// the content, or a file that blocks a save.
watch([() => props.selectedPath, () => props.invalidPaths], ([path, invalidPaths]) => {
	for (const shown of [path, ...invalidPaths]) {
		const folder = folderOf(shown);
		if (folder !== undefined) openSection(folder);
	}
});

function onSelect(path: unknown) {
	if (typeof path === 'string' && path) emit('select', path);
}

// Fixed props of the sidebar. The label names the region for a screen reader.
const sidebarProps = computed(() => ({
	label: i18n.baseText('agents.builder.skills.filesNav.label'),
	minWidth: 200,
	maxWidth: 400,
	widthStorageId: 'n8n-skill-files-sidebar-width',
}));

function testIdForPath(path: string) {
	return `agent-skill-reference-nav-item-${path.replace(/[^A-Za-z0-9_-]+/g, '-')}`;
}
</script>

<template>
	<component
		:is="stacked ? 'div' : N8nSidebar"
		v-bind="stacked ? {} : sidebarProps"
		:class="stacked ? $style.stacked : $style.sidebar"
		data-testid="agent-skill-file-nav"
	>
		<N8nListbox
			:model-value="selectedPath"
			:label="i18n.baseText('agents.builder.skills.filesNav.label')"
			@update:model-value="onSelect"
		>
			<N8nListboxItem :value="SKILL_FILE" data-testid="agent-skill-file-nav-item">
				<template #leading>
					<N8nIcon icon="file-text" />
				</template>
				{{ SKILL_FILE }}
				<template v-if="props.changeCounts?.[SKILL_FILE]" #trailing>
					<SkillDiffCount :count="props.changeCounts[SKILL_FILE]" />
				</template>
			</N8nListboxItem>

			<template v-for="section in fileSections" :key="section.folder ?? ''">
				<div
					v-if="section.folder !== undefined"
					:class="$style.sectionHeader"
					@keydown="stopSectionKeys"
				>
					<button
						type="button"
						:class="$style.sectionToggle"
						:aria-expanded="isOpen(section.folder)"
						:aria-controls="`${sectionsId}-${section.folder}`"
						:data-testid="`agent-skill-folder-toggle-${section.folder}`"
						@click="toggleSection(section.folder)"
					>
						<N8nText size="small" color="text-light" bold :class="$style.sectionTitle">
							{{ section.title }}
						</N8nText>
						<span :class="[$style.chevron, isOpen(section.folder) && $style.chevronOpen]">
							<N8nIcon icon="chevron-right" size="xsmall" color="text-light" />
						</span>
					</button>
					<!-- A new file goes to the references folder. -->
					<N8nButton
						v-if="section.folder === REFERENCES_FOLDER && !props.readOnly"
						variant="ghost"
						size="xsmall"
						icon-only
						icon="plus"
						:disabled="props.addReferenceDisabled"
						:aria-label="i18n.baseText('agents.builder.skills.references.add' as BaseTextKey)"
						data-testid="agent-skill-add-reference"
						@click.stop="onAddReference"
					/>
				</div>
				<div
					v-if="section.folder === undefined || isOpen(section.folder)"
					:id="section.folder === undefined ? undefined : `${sectionsId}-${section.folder}`"
					:class="$style.sectionRows"
					:data-testid="
						section.folder === undefined ? undefined : `agent-skill-folder-${section.folder}`
					"
				>
					<N8nText
						v-if="section.folder === REFERENCES_FOLDER && section.rows.length === 0"
						size="small"
						color="text-light"
						:class="$style.sectionNote"
					>
						{{ i18n.baseText('agents.builder.skills.references.empty') }}
					</N8nText>
					<N8nListboxItem
						v-for="file in section.rows"
						:key="file.path"
						:value="file.path"
						:class="$style.reference"
						:aria-label="referenceLabel(file.path)"
						:data-testid="testIdForPath(file.path)"
					>
						<template #leading>
							<N8nIcon
								:icon="isInvalid(file.path) ? 'triangle-alert' : 'file-text'"
								:class="isInvalid(file.path) && $style.invalidIcon"
								:data-testid="
									isInvalid(file.path) ? `${testIdForPath(file.path)}-invalid` : undefined
								"
							/>
						</template>
						<span :title="file.path">{{ file.name }}</span>
						<template v-if="file.change || !props.readOnly" #trailing>
							<span v-if="file.change" :class="$style.count">
								<N8nIcon
									v-if="file.change.status"
									:icon="statusIcons[file.change.status]"
									size="small"
									:class="
										file.change.status === 'added'
											? $style.fileAdded
											: file.change.status === 'removed'
												? $style.fileDeleted
												: undefined
									"
									:data-testid="`${testIdForPath(file.path)}-${file.change.status}`"
								/>
								<SkillDiffCount :count="file.change" :hide-zero="!!file.change.status" />
							</span>
							<!-- The button keeps its click and its keys, so they do not select the file. -->
							<span
								v-if="!props.readOnly"
								:class="$style.rowAction"
								@click.stop
								@keydown.enter.stop
								@keydown.space.stop
							>
								<N8nButton
									variant="ghost"
									size="xsmall"
									icon-only
									icon="trash-2"
									:aria-label="
										i18n.baseText('agents.builder.skills.references.remove' as BaseTextKey)
									"
									:data-testid="`${testIdForPath(file.path)}-remove`"
									@click="emit('remove-reference', file.path)"
								/>
							</span>
						</template>
					</N8nListboxItem>
				</div>
			</template>
		</N8nListbox>

		<!-- Workflows are links and not files, so they are not rows of the list. -->
		<div v-if="workflowMentionsEnabled" :class="$style.section" data-testid="agent-skill-workflows">
			<div :class="$style.sectionHeader">
				<button
					type="button"
					:class="$style.sectionToggle"
					:aria-expanded="isOpen(WORKFLOWS_SECTION)"
					:aria-controls="workflowsId"
					data-testid="agent-skill-workflows-toggle"
					@click="toggleSection(WORKFLOWS_SECTION)"
				>
					<N8nText size="small" color="text-light" bold :class="$style.sectionTitle">
						{{ i18n.baseText('agents.builder.skills.workflowMentions.title') }}
					</N8nText>
					<span :class="[$style.chevron, isOpen(WORKFLOWS_SECTION) && $style.chevronOpen]">
						<N8nIcon icon="chevron-right" size="xsmall" color="text-light" />
					</span>
				</button>
				<N8nTooltip
					v-if="showProjectSkillsOnly"
					as-child
					:content="i18n.baseText('agents.builder.skills.workflowMentions.projectSkillsOnly')"
					placement="top"
				>
					<N8nButton
						variant="ghost"
						size="xsmall"
						icon-only
						icon="plus"
						disabled
						focusable-when-disabled
						:aria-label="i18n.baseText('agents.builder.skills.workflowMentions.add')"
						:aria-describedby="projectSkillsOnlyId"
						data-testid="skill-workflow-mention-disabled"
					/>
				</N8nTooltip>
				<SkillWorkflowMentionPicker
					v-else-if="!props.readOnly"
					v-model:open="addWorkflowOpen"
					mode="button"
					:project-id="props.mentionProjectId"
					:project-name="props.mentionProjectName"
					:mentioned-workflow-ids="mentionedWorkflowIds"
					@select="onAddWorkflow"
				/>
			</div>
			<div v-if="isOpen(WORKFLOWS_SECTION)" :id="workflowsId" :class="$style.sectionRows">
				<N8nText
					v-if="showProjectSkillsOnly"
					:id="projectSkillsOnlyId"
					size="small"
					color="text-light"
					:class="$style.sectionNote"
					data-testid="agent-skill-workflows-project-only"
				>
					{{ i18n.baseText('agents.builder.skills.workflowMentions.projectSkillsOnly') }}
				</N8nText>
				<N8nText
					v-else-if="mentionedWorkflows.length === 0"
					size="small"
					color="text-light"
					:class="$style.sectionNote"
				>
					{{ i18n.baseText('agents.builder.skills.workflowMentions.empty') }}
				</N8nText>
				<div
					v-for="workflow in workflowRows"
					:key="workflow.workflowId"
					:class="$style.workflow"
					data-testid="agent-skill-workflow-item"
				>
					<a
						:href="workflowUrl(workflow.workflowId)"
						target="_blank"
						rel="noopener"
						:class="$style.workflowLink"
						data-testid="agent-skill-workflow-link"
						data-attr="agent-skill-workflow-link"
					>
						<N8nIcon icon="workflow" :class="$style.icon" />
						<span :class="$style.path">{{ workflow.name || workflow.workflowId }}</span>
					</a>
					<N8nTooltip v-if="workflow.notes.length > 0" as-child placement="right">
						<template #content>
							<p v-for="note in workflow.notes" :key="note" :class="$style.note">
								{{ note }}
							</p>
						</template>
						<span
							:class="$style.noteIcon"
							tabindex="0"
							role="img"
							:aria-label="workflow.notes.join(' ')"
							data-testid="agent-skill-workflow-notes"
							data-attr="agent-skill-workflow-notes"
						>
							<N8nIcon icon="info" :size="16" />
						</span>
					</N8nTooltip>
					<N8nTooltip v-if="workflow.warnings.length > 0" as-child placement="right">
						<template #content>
							<p v-for="warning in workflow.warnings" :key="warning" :class="$style.note">
								{{ warning }}
							</p>
						</template>
						<span
							:class="[$style.noteIcon, $style.invalidIcon]"
							tabindex="0"
							role="img"
							:aria-label="workflow.warnings.join(' ')"
							data-testid="agent-skill-workflow-warnings"
							data-attr="agent-skill-workflow-warnings"
						>
							<N8nIcon icon="triangle-alert" :size="16" />
						</span>
					</N8nTooltip>
				</div>
			</div>
		</div>
	</component>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';

.sidebar {
	flex-shrink: 0;
}

/* The list above the content, for a narrow parent. It takes the surface and the inset of the
   sidebar, so the rows look the same. */
.stacked {
	padding: var(--spacing--2xs);
	border-block-end: var(--border);
	background-color: var(--background--subtle);
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--n8n-listbox--gap, var(--spacing--4xs));
	margin-top: var(--n8n-listbox--gap, var(--spacing--4xs));
}

.sectionRows {
	display: flex;
	flex-direction: column;
	gap: var(--n8n-listbox--gap, var(--spacing--4xs));
}

/* The header has the insets of a row, so its button is in line with the buttons of the rows. */
.sectionHeader {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--4xs);
	margin-top: var(--spacing--4xs);
	padding-block: var(--spacing--4xs) 0;
	padding-inline: var(--spacing--xs);
}

/* A pill around the title. The negative margin cancels its padding, so the title stays in line
   with the rows. */
.sectionToggle {
	display: flex;
	flex: none;
	align-items: center;
	gap: var(--spacing--4xs);
	box-sizing: border-box;
	min-width: 0;
	max-width: 100%;
	height: var(--height--xs);
	margin: 0;
	margin-inline-start: calc(var(--spacing--2xs) * -1);
	padding: 0 var(--spacing--2xs);
	border: 0;
	border-radius: var(--radius--full);
	background-color: transparent;
	color: inherit;
	font: inherit;
	text-align: start;
	cursor: pointer;
	appearance: none;

	&:hover {
		background-color: var(--background--hover);
	}

	&:active {
		background-color: var(--background--active);
	}

	&:focus-visible {
		@include focus.focus-ring;
		outline-offset: calc(var(--focus--border-width) * -1);
	}
}

.sectionTitle {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.chevron {
	display: inline-flex;
	flex: none;
}

.chevronOpen {
	transform: rotate(90deg);
}

.sectionNote {
	padding-inline: var(--spacing--xs);
}

.rowAction {
	display: inline-flex;
	align-items: center;
	opacity: 0;
}

.reference:hover .rowAction,
.reference:focus-within .rowAction,
.reference[data-highlighted] .rowAction {
	opacity: 1;
}

@media (hover: none) {
	.rowAction {
		opacity: 1;
	}
}

.count {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

/* A workflow row has the box and the text of a list row, but it is a link and not a file. */
.workflow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--spacing--xl);
	padding: var(--spacing--4xs) var(--spacing--xs);
	border-radius: var(--radius);
	font-size: var(--font-size--sm);
	line-height: var(--line-height--sm);
}

.workflowLink {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
	color: inherit;
	text-decoration: none;

	&:hover .path {
		text-decoration: underline;
	}
}

.icon {
	flex-shrink: 0;
}

.path {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.noteIcon {
	display: inline-flex;
	flex-shrink: 0;
	color: var(--text-color--subtler);

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--border-color);
		border-radius: var(--radius--3xs);
	}
}

.note {
	margin: 0;

	& + & {
		margin-top: var(--spacing--2xs);
	}
}

.invalidIcon {
	color: var(--color--danger);
}

.fileAdded {
	color: var(--diff--color--new);
}

.fileDeleted {
	color: var(--diff--color--deleted);
}
</style>

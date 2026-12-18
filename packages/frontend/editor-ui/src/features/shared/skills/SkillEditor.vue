<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue';
import { useElementSize } from '@vueuse/core';
import {
	AGENT_SKILL_REFERENCE_MAX_COUNT,
	formatSkillWorkflowMention,
	type SkillWorkflowMention,
} from '@n8n/api-types';
import { N8nFormInput, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import AgentSkillFileNav from '@/features/agents/components/AgentSkillFileNav.vue';
import AgentSkillViewer from '@/features/agents/components/AgentSkillViewer.vue';
import SkillVersionDiff from '@/features/agents/components/skillVersions/SkillVersionDiff.vue';
import type {
	DiffSection,
	FileChange,
} from '@/features/agents/components/skillVersions/skillVersionDiff';
import type { AgentSkill } from '@/features/agents/types';
import { normalizeAgentSkillForSave } from '@/features/agents/utils/agentSkill';

/**
 * Shows the files of one skill and edits them. Every place that opens a skill uses this
 * component, so a skill looks the same from the Skills hub, an agent, a picker, an MCP server
 * or the Assistant. The caller owns the skill, the save and the notices above the files.
 */

const SKILL_FILE = 'SKILL.md';

export type SkillEditorMode = 'edit' | 'view';

export type SkillEditorDiff = {
	sections: DiffSection[];
	counts: Record<string, FileChange>;
};

const props = withDefaults(
	defineProps<{
		skill: AgentSkill;
		selectedPath: string;
		/** `view` shows the files only. `edit` adds the name field and the file controls. */
		mode?: SkillEditorMode;
		/** The content cannot change, for example a skill the user may not edit. */
		readOnly?: boolean;
		/** Locks the inputs for a short time, for example while a save runs. */
		disabled?: boolean;
		/** Set to compare two versions. The content pane shows the diff of the selected file. */
		diff?: SkillEditorDiff;
		errors?: Partial<Record<keyof AgentSkill, string>>;
		nameError?: string;
		showValidationWarnings?: boolean;
		/** Reference files that block a save, marked in the file list. */
		invalidPaths?: string[];
		mentionProjectId?: string;
		mentionProjectName?: string;
		availableToMcp?: boolean;
		/** The skill shows for an agent, so notes that block the agent show as warnings. */
		agentContext?: boolean;
		outsideProjectWorkflowIds?: string[];
	}>(),
	{
		mode: 'edit',
		readOnly: false,
		disabled: false,
		diff: undefined,
		errors: () => ({}),
		nameError: undefined,
		showValidationWarnings: false,
		invalidPaths: () => [],
		mentionProjectId: undefined,
		mentionProjectName: undefined,
		availableToMcp: false,
		agentContext: false,
		outsideProjectWorkflowIds: () => [],
	},
);

const emit = defineEmits<{
	'update:skill': [skill: AgentSkill];
	'update:selectedPath': [path: string];
	'update:valid': [valid: boolean];
}>();

const i18n = useI18n();
const viewer = useTemplateRef<InstanceType<typeof AgentSkillViewer>>('viewer');
const nameField = useTemplateRef<HTMLElement>('nameField');

/** Below this width, the file list goes above the content, as in the Assistant panel. */
const STACKED_MAX_WIDTH = 480;
const root = useTemplateRef<HTMLElement>('root');
const { width: rootWidth } = useElementSize(root);
// A width of 0 means the editor has no layout yet.
const stacked = computed(() => rootWidth.value > 0 && rootWidth.value <= STACKED_MAX_WIDTH);

const isView = () => props.mode === 'view' || !!props.diff;
const filesLocked = () => isView() || props.readOnly || props.disabled;

function selectPath(path: string) {
	emit('update:selectedPath', path);
}

function emitSkill(next: AgentSkill) {
	const skill = normalizeAgentSkillForSave(next);
	emit('update:skill', skill);
	// A removed or renamed file cannot stay open.
	if (
		props.selectedPath !== SKILL_FILE &&
		!skill.references?.some((reference) => reference.path === props.selectedPath)
	) {
		selectPath(SKILL_FILE);
	}
}

function onSkillUpdate(updates: Partial<AgentSkill>) {
	if (props.readOnly) return;
	emitSkill({ ...props.skill, ...updates });
}

function nextReferencePath(references: NonNullable<AgentSkill['references']>): string {
	const existingPaths = new Set(references.map((reference) => reference.path));
	let index = 1;
	let path = 'references/reference.md';
	while (existingPaths.has(path)) {
		index += 1;
		path = `references/reference-${index}.md`;
	}
	return path;
}

function onAddReference() {
	const references = props.skill.references ?? [];
	if (filesLocked() || references.length >= AGENT_SKILL_REFERENCE_MAX_COUNT) return;
	const path = nextReferencePath(references);
	emit('update:skill', { ...props.skill, references: [...references, { path, content: '' }] });
	selectPath(path);
}

function onRemoveReference(path: string) {
	if (filesLocked()) return;
	emit('update:skill', {
		...props.skill,
		references: (props.skill.references ?? []).filter((reference) => reference.path !== path),
	});
	if (props.selectedPath === path) selectPath(SKILL_FILE);
}

function appendOnNewLine(text: string, mention: SkillWorkflowMention) {
	const trimmed = text.trimEnd();
	return `${trimmed}${trimmed ? '\n\n' : ''}${formatSkillWorkflowMention(mention)}`;
}

/** A workflow goes into the open Markdown reference, else at the end of SKILL.md. */
async function onAddWorkflow(mention: SkillWorkflowMention) {
	const references = props.skill.references ?? [];
	const openReference = references.find(({ path }) => path === props.selectedPath);
	if (openReference && !openReference.isBinary && /\.(md|markdown)$/i.test(openReference.path)) {
		onSkillUpdate({
			references: references.map((reference) =>
				reference === openReference
					? { ...reference, content: appendOnNewLine(reference.content, mention) }
					: reference,
			),
		});
	} else {
		onSkillUpdate({ instructions: appendOnNewLine(props.skill.instructions, mention) });
		selectPath(SKILL_FILE);
	}
	await nextTick();
	viewer.value?.scrollToWorkflowMention(mention.workflowId);
}

/** The caller waits for the render that shows the editor, then calls this. */
function focusName() {
	nameField.value?.querySelector('input')?.focus();
}

defineExpose({ focusName });
</script>

<template>
	<div ref="root" :class="[$style.editor, stacked && $style.stacked]" data-testid="skill-editor">
		<AgentSkillFileNav
			:stacked="stacked"
			:skill="skill"
			:selected-path="selectedPath"
			:change-counts="diff?.counts"
			:add-reference-disabled="(skill.references ?? []).length >= AGENT_SKILL_REFERENCE_MAX_COUNT"
			:read-only="filesLocked()"
			:invalid-paths="invalidPaths"
			:mention-project-id="mentionProjectId"
			:mention-project-name="mentionProjectName"
			:available-to-mcp="availableToMcp"
			:agent-context="agentContext"
			:outside-project-workflow-ids="outsideProjectWorkflowIds"
			@add-workflow="onAddWorkflow"
			@add-reference="onAddReference"
			@remove-reference="onRemoveReference"
			@select="selectPath"
		/>
		<SkillVersionDiff
			v-if="diff"
			:class="$style.content"
			:sections="diff.sections"
			:selected-path="selectedPath"
		/>
		<AgentSkillViewer
			v-else
			ref="viewer"
			:class="$style.content"
			:skill="skill"
			:selected-path="selectedPath"
			:disabled="disabled"
			:read-only="isView() || readOnly"
			:errors="errors"
			:show-validation-warnings="showValidationWarnings"
			:mention-project-id="mentionProjectId"
			:mention-project-name="mentionProjectName"
			@select:path="selectPath"
			@update:skill="onSkillUpdate"
			@update:valid="emit('update:valid', $event)"
		>
			<template v-if="mode === 'edit'" #fields-start>
				<div ref="nameField">
					<N8nFormInput
						:model-value="skill.name"
						:label="i18n.baseText('agents.builder.skills.name.label')"
						name="skill-name"
						required
						label-size="small"
						:maxlength="128"
						:placeholder="i18n.baseText('agents.builder.skills.name.placeholder')"
						:disabled="disabled || readOnly"
						data-testid="agent-skill-name-input"
						@update:model-value="onSkillUpdate({ name: String($event ?? '') })"
					/>
					<N8nText
						v-if="nameError"
						size="small"
						color="danger"
						data-testid="agent-skill-name-error"
					>
						{{ nameError }}
					</N8nText>
				</div>
			</template>
		</AgentSkillViewer>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;

/* The file list and the content each scroll on their own, as the sidebar asks of its parent. */
.editor {
	display: flex;
	flex: 1;
	align-items: stretch;
	min-width: 0;
	min-height: 0;
}

.content {
	flex: 1;
	min-width: 0;
	min-height: 0;
	overflow: auto;
	padding: var(--spacing--md) var(--spacing--lg);
}

.editor:not(.stacked) .content,
.stacked {
	scrollbar-gutter: stable;
	@include scrollbar-mixins.scroll-bar;
}

/* A narrow editor puts the file list above the content, and the two scroll as one. */
.stacked {
	flex-direction: column;
	overflow: auto;
}

.stacked .content {
	flex: none;
	overflow: visible;
}
</style>

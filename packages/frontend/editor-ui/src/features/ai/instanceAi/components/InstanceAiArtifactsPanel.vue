<script lang="ts" setup>
import ProjectIcon from '@/features/collaboration/projects/components/ProjectIcon.vue';
import type { InstanceAiHandoffContext, TaskItem } from '@n8n/api-types';
import {
	isIconOrEmoji,
	N8nText,
	N8nIcon,
	N8nIconButton,
	N8nSpinner,
	N8nTooltip,
	type IconName,
} from '@n8n/design-system';
import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { injectAssistantSessionFiles } from '@/features/ai/instanceAi/composables/useAssistantSessionFiles';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed, inject, type Ref } from 'vue';
import { useBuildingArtifactIds } from '../composables/useBuildingArtifactIds';
import InstanceAiCloudBrowsersCard from './InstanceAiCloudBrowsersCard.vue';
import { useArtifactThread } from '../artifactThread';
import { useInstanceAiStore } from '../instanceAi.store';
import type { ResourceEntry } from '../useResourceRegistry';
import { useArtifactLinks } from '../artifactLinks';
import {
	agentPreviewContextIcon,
	formatAgentPreviewContextLabel,
	getDismissedContextKeys,
	handoffContextKey,
} from '../instanceAi.handoffContext';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';

const props = withDefaults(
	defineProps<{
		/** Hides the artifacts section, for hosts that already show the artifact. */
		hideArtifacts?: boolean;
	}>(),
	{ hideArtifacts: false },
);

const projectsStore = useProjectsStore();
const store = useInstanceAiStore();

const i18n = useI18n();
const { artifactHref: resolveArtifactHref } = useArtifactLinks();
const thread = useArtifactThread();
const project = computed(() => {
	// The project id arrives with thread hydration. Until then the lookup is
	// pending, not unknown, so the template shows a skeleton instead.
	if (!thread.projectId && thread.hydrationStatus !== 'ready') return undefined;
	const match = projectsStore.myProjects.find((p) => p.id === thread.projectId);
	if (!match)
		return {
			name: i18n.baseText('instanceAi.artifactsPanel.unknownProject'),
			icon: { type: 'icon' as const, value: 'circle-help' as const },
		};
	const isPersonal = match.type === 'personal';
	const icon = isIconOrEmoji(match.icon)
		? match.icon
		: { type: 'icon' as const, value: 'layers' as const };
	return {
		name: isPersonal ? i18n.baseText('instanceAi.artifactsPanel.personalSpace') : match.name,
		icon: isPersonal ? { type: 'icon' as const, value: 'user' as const } : icon,
	};
});
const openPreview = inject<((id: string) => void) | undefined>('openWorkflowPreview', undefined);
const openDataTablePreview = inject<((id: string, projectId: string) => void) | undefined>(
	'openDataTablePreview',
	undefined,
);
const openAgentPreview = inject<((id: string, projectId: string) => void) | undefined>(
	'openAgentPreview',
	undefined,
);
const openSkillPreview = inject<((id: string) => void) | undefined>('openSkillPreview', undefined);
const openAppPreview = inject<((id: string) => void) | undefined>('openAppPreview', undefined);
const openMcpServerPreview = inject<((id: string, projectId?: string) => void) | undefined>(
	'openMcpServerPreview',
	undefined,
);
const pendingComposerContext = inject<Readonly<Ref<InstanceAiHandoffContext | null>> | undefined>(
	'pendingComposerContext',
	undefined,
);
const dismissPendingComposerContext = inject<((key: string) => boolean) | undefined>(
	'dismissPendingComposerContext',
	undefined,
);

interface ContextEntry {
	key: string;
	icon: string;
	name: string;
	subtitle: string;
}

function handleArtifactClick(artifact: ResourceEntry, e: MouseEvent) {
	if (artifact.type === 'agent' && artifact.pending) e.preventDefault();
	if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

	if (artifact.type === 'workflow' && artifact.id) {
		if (!openPreview) return;
		e.preventDefault();
		openPreview(artifact.id);
	} else if (artifact.type === 'data-table' && artifact.id) {
		if (!artifact.projectId || !openDataTablePreview) return;
		e.preventDefault();
		openDataTablePreview(artifact.id, artifact.projectId);
	} else if (artifact.type === 'agent' && artifact.id) {
		if (!artifact.projectId || !openAgentPreview) return;
		e.preventDefault();
		openAgentPreview(artifact.id, artifact.projectId);
	} else if (artifact.type === 'skill' && artifact.id) {
		if (!openSkillPreview) return;
		// Always prevent: this row has no target="_blank", so the browser would
		// navigate the chat tab away even when the skill tab is already active.
		e.preventDefault();
		openSkillPreview(artifact.id);
	} else if (artifact.type === 'app' && artifact.id) {
		if (!openAppPreview) return;
		e.preventDefault();
		openAppPreview(artifact.id);
	} else if (artifact.type === 'mcp-server' && artifact.id) {
		if (!artifact.projectId || !openMcpServerPreview) return;
		e.preventDefault();
		openMcpServerPreview(artifact.id, artifact.projectId);
	}
}

// --- Tasks ---
const tasks = computed(() => thread.currentTasks);
const visibleTasks = computed(() => tasks.value?.tasks ?? []);
const hasTasks = computed(() => visibleTasks.value.length > 0);

const statusIconMap: Record<TaskItem['status'], { icon: IconName; className: string }> = {
	todo: { icon: 'circle', className: 'todoIcon' },
	in_progress: { icon: 'spinner', className: 'inProgressIcon' },
	done: { icon: 'check', className: 'doneIcon' },
	failed: { icon: 'circle-x', className: 'failedIcon' },
	cancelled: { icon: 'ban', className: 'cancelledIcon' },
};

// --- Artifacts ---
const buildingArtifactIds = useBuildingArtifactIds();

const artifacts = computed((): ResourceEntry[] => {
	const result: ResourceEntry[] = [];
	for (const entry of thread.producedArtifacts.values()) {
		if (
			entry.type === 'workflow' ||
			entry.type === 'data-table' ||
			entry.type === 'agent' ||
			entry.type === 'skill' ||
			entry.type === 'app' ||
			entry.type === 'mcp-server'
		) {
			result.push(entry);
		}
	}
	return result;
});

const artifactIconMap: Record<string, IconName> = {
	workflow: 'workflow',
	'data-table': 'table',
	agent: 'robot',
	skill: 'book-open',
	app: 'app-window',
	'mcp-server': 'mcp',
};

function artifactHref(artifact: ResourceEntry) {
	if (artifact.type === 'agent' && artifact.pending) return '#';
	return resolveArtifactHref(artifact.type, artifact.id, artifact.projectId) ?? '#';
}

// --- Files ---
const sessionFiles = injectAssistantSessionFiles();
const showFiles = computed(() => sessionFiles?.enabled.value ?? false);

function fileCreatedAtLabel(createdAt: string) {
	const { date, time } = convertToDisplayDate(createdAt);
	return i18n.baseText('instanceAi.artifactsPanel.fileCreatedAt', {
		interpolate: { date: `${date} ${time}` },
	});
}

// TODO(AST-2288): Move the file type icon mapping into a shared utility.
const fileExtensionIconMap: Record<string, IconName> = {
	json: 'json',
	csv: 'table',
	tsv: 'table',
	xls: 'table',
	xlsx: 'table',
	ods: 'table',
	zip: 'file-archive',
	gz: 'file-archive',
	tgz: 'file-archive',
	tar: 'file-archive',
	rar: 'file-archive',
	'7z': 'file-archive',
	js: 'file-code',
	ts: 'file-code',
	py: 'file-code',
	html: 'file-code',
	css: 'file-code',
	xml: 'file-code',
	yaml: 'file-code',
	yml: 'file-code',
	sh: 'file-code',
	sql: 'file-code',
	txt: 'file-text',
	md: 'markdown',
	mdx: 'markdown',
	pdf: 'file-text',
	doc: 'file-text',
	docx: 'file-text',
	rtf: 'file-text',
};

/** The icon of a file type: from the MIME type group first, then from the extension. */
function fileIcon(file: { fileName: string; mimeType: string }): IconName {
	const mimeGroup = file.mimeType.split('/')[0];
	if (mimeGroup === 'image') return 'image';
	if (mimeGroup === 'video') return 'video';
	if (mimeGroup === 'audio') return 'volume-2';
	const baseName = fileBaseName(file.fileName);
	const dot = baseName.lastIndexOf('.');
	const extension = dot > 0 ? baseName.slice(dot + 1).toLowerCase() : '';
	return fileExtensionIconMap[extension] ?? 'file';
}

/** A sandbox file name is a path in outputs/. The browser saves the base name. */
function fileBaseName(fileName: string) {
	return fileName.slice(fileName.lastIndexOf('/') + 1);
}

function openArtifactLabel(name: string) {
	return i18n.baseText('instanceAi.artifactsPanel.openArtifact', { interpolate: { name } });
}

function contextEntryFor(context: InstanceAiHandoffContext): ContextEntry | undefined {
	const key = handoffContextKey(context);

	// A control signal, not user-added context — no sidebar entry.
	if (context.source === 'setup-panel-execute') return undefined;
	// The workflow attachment already shows the workflow the finding is about.
	if (context.source === 'migration-report') return undefined;
	// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
	// The workflow attachment already shows the workflow the reminder is about.
	if (context.source === 'unpublished-workflows-reminder') return undefined;
	// EOF Experiment cleanup

	if (context.source === 'agent-preview') {
		return {
			key,
			icon: agentPreviewContextIcon(context.agentIcon),
			name: formatAgentPreviewContextLabel(
				context,
				(textKey, options) => i18n.baseText(textKey, options),
				thread.producedArtifacts.get(context.agentId)?.name,
			),
			subtitle: i18n.baseText('instanceAi.artifactsPanel.context.addedToContext'),
		};
	}

	return {
		key,
		icon: 'key-round',
		name: context.credential.displayName,
		subtitle: i18n.baseText('instanceAi.artifactsPanel.context.credentialModal'),
	};
}

const contextEntries = computed<ContextEntry[]>(() => {
	const entries: ContextEntry[] = [];
	const seen = new Set<string>();
	const dismissedKeys = new Set(getDismissedContextKeys(store.getThreadMetadata(thread.id)));

	// Pending handoff (preview "Send to Assistant") lives on the composer until
	// the first send — include it so the sidebar matches the input chip.
	const pending = pendingComposerContext?.value;
	const pendingEntry = pending ? contextEntryFor(pending) : undefined;
	if (pendingEntry) {
		seen.add(pendingEntry.key);
		entries.push(pendingEntry);
	}

	for (const turn of [...thread.artifactTurns].reverse()) {
		if (turn.role !== 'user' || !turn.context) continue;

		const key = handoffContextKey(turn.context);
		if (seen.has(key) || dismissedKeys.has(key)) continue;
		const entry = contextEntryFor(turn.context);
		if (!entry) continue;
		seen.add(key);
		entries.push(entry);
	}

	return entries;
});

async function dismissContext(key: string) {
	const pending = pendingComposerContext?.value;
	if (pending && handoffContextKey(pending) === key) {
		dismissPendingComposerContext?.(key);
		return;
	}
	const dismissedKeys = new Set(getDismissedContextKeys(store.getThreadMetadata(thread.id)));
	dismissedKeys.add(key);
	await store.updateThreadMetadata(thread.id, {
		dismissedContextKeys: [...dismissedKeys],
	});
}
</script>

<template>
	<aside :class="$style.panel" data-test-id="instance-ai-artifacts-sidebar">
		<div :class="$style.group" data-test-id="instance-ai-artifacts-sidebar-group">
			<!-- Project section -->
			<div :class="$style.section">
				<div :class="$style.sectionHeader">
					<N8nText tag="h3" step="sm" :class="$style.sectionTitle">
						{{ i18n.baseText('instanceAi.artifactsPanel.project') }}
					</N8nText>
				</div>

				<div :class="$style.artifactList">
					<div v-if="project" :class="[$style.artifactRow]">
						<span :class="$style.artifactIconWrap">
							<ProjectIcon
								:icon="project.icon"
								size="small"
								border-less
								:class="$style.projectIcon"
							/>
						</span>
						<span :class="$style.artifactName">{{ project.name }}</span>
					</div>
					<div
						v-else
						:class="[$style.artifactRow, $style.artifactRowSkeleton]"
						data-test-id="instance-ai-artifacts-project-loading"
					>
						<span :class="[$style.artifactIconWrap, $style.iconSkeleton]">
							<N8nLoading variant="custom" />
						</span>
						<span :class="$style.nameSkeleton">
							<N8nLoading variant="custom" />
						</span>
					</div>
				</div>
			</div>

			<!-- Context section -->
			<div v-if="contextEntries.length > 0" :class="$style.section">
				<div :class="$style.sectionHeader">
					<N8nText tag="h3" step="sm" :class="$style.sectionTitle">
						{{ i18n.baseText('instanceAi.artifactsPanel.context.title') }}
					</N8nText>
				</div>

				<div :class="$style.contextList">
					<div
						v-for="entry in contextEntries"
						:key="entry.key"
						:class="$style.contextRow"
						data-test-id="instance-ai-context-row"
					>
						<span :class="$style.artifactIconWrap">
							<N8nIcon :icon="entry.icon" size="large" :class="$style.artifactIcon" />
						</span>
						<span :class="$style.contextText">
							<span :class="$style.contextName">{{ entry.name }}</span>
							<span :class="$style.contextSubtitle">{{ entry.subtitle }}</span>
						</span>
						<N8nIconButton
							icon="x"
							variant="ghost"
							size="xsmall"
							:class="$style.contextDismiss"
							:aria-label="i18n.baseText('instanceAi.artifactsPanel.context.dismiss')"
							:title="i18n.baseText('instanceAi.artifactsPanel.context.dismiss')"
							data-test-id="instance-ai-context-dismiss"
							@click="dismissContext(entry.key)"
						/>
					</div>
				</div>
			</div>

			<!-- Artifacts section -->
			<div v-if="!props.hideArtifacts" :class="$style.section">
				<div :class="$style.sectionHeader">
					<N8nText tag="h3" step="sm" :class="$style.sectionTitle">
						{{ i18n.baseText('instanceAi.artifactsPanel.title') }}
					</N8nText>
				</div>

				<div v-if="artifacts.length > 0" :class="$style.artifactList">
					<a
						v-for="artifact in artifacts"
						:key="artifact.id"
						:href="artifactHref(artifact)"
						:class="[$style.artifactRow, artifact.archived && $style.artifactRowArchived]"
						:title="artifact.name"
						:aria-label="openArtifactLabel(artifact.name)"
						@click="handleArtifactClick(artifact, $event)"
					>
						<span :class="$style.artifactIconWrap">
							<N8nSpinner
								v-if="buildingArtifactIds.has(artifact.id)"
								type="dots"
								size="large"
								:class="$style.artifactIcon"
								data-test-id="instance-ai-artifact-building-spinner"
							/>
							<N8nIcon
								v-else
								:icon="artifactIconMap[artifact.type] ?? 'file'"
								size="large"
								:class="$style.artifactIcon"
							/>
						</span>
						<span :class="$style.artifactName">{{ artifact.name }}</span>
						<span v-if="artifact.archived" :class="$style.archivedBadge">
							{{ i18n.baseText('instanceAi.artifactsPanel.archived') }}
						</span>
					</a>
				</div>

				<div
					v-else-if="thread.hydrationStatus !== 'ready'"
					:class="$style.artifactList"
					data-test-id="instance-ai-artifacts-list-loading"
				>
					<div :class="[$style.artifactRow, $style.artifactRowSkeleton]">
						<span :class="[$style.artifactIconWrap, $style.artifactIconSkeleton]">
							<N8nLoading variant="custom" />
						</span>
						<span :class="$style.nameSkeleton">
							<N8nLoading variant="custom" />
						</span>
					</div>
				</div>

				<div v-else :class="$style.emptyState">
					<span>{{ i18n.baseText('instanceAi.artifactsPanel.noArtifacts') }}</span>
				</div>
			</div>

			<!-- Files section -->
			<div
				v-if="sessionFiles && showFiles"
				:class="$style.section"
				data-test-id="session-files-list"
			>
				<div :class="$style.sectionHeader">
					<N8nText tag="h3" step="sm" :class="$style.sectionTitle">
						{{ i18n.baseText('instanceAi.artifactsPanel.files') }}
					</N8nText>
				</div>

				<div
					v-if="sessionFiles.error.value"
					:class="$style.emptyState"
					data-test-id="session-files-error"
				>
					<span>{{ i18n.baseText('agents.chat.sessionFiles.loadFailed') }}</span>
				</div>
				<div
					v-else-if="sessionFiles.loading.value && sessionFiles.files.value.length === 0"
					:class="$style.artifactList"
					data-test-id="session-files-loading"
				>
					<div :class="[$style.artifactRow, $style.artifactRowSkeleton]">
						<span :class="[$style.artifactIconWrap, $style.artifactIconSkeleton]">
							<N8nLoading variant="custom" />
						</span>
						<span :class="$style.nameSkeleton">
							<N8nLoading variant="custom" />
						</span>
					</div>
				</div>
				<div
					v-else-if="sessionFiles.files.value.length === 0"
					:class="$style.emptyState"
					data-test-id="session-files-empty"
				>
					<span>{{ i18n.baseText('agents.chat.sessionFiles.empty') }}</span>
				</div>
				<div v-else :class="$style.artifactList">
					<N8nTooltip
						v-for="file in sessionFiles.files.value"
						:key="file.fileId"
						as-child
						:content="fileCreatedAtLabel(file.createdAt)"
						placement="left"
					>
						<a
							:href="sessionFiles.fileHref(file.fileId)"
							:download="fileBaseName(file.fileName)"
							:class="$style.artifactRow"
							data-test-id="session-file-link"
						>
							<span :class="$style.artifactIconWrap">
								<N8nIcon :icon="fileIcon(file)" size="large" :class="$style.artifactIcon" />
							</span>
							<span :class="$style.artifactName">{{ file.fileName }}</span>
						</a>
					</N8nTooltip>
				</div>
			</div>

			<!-- Tasks section -->
			<div v-if="hasTasks" :class="$style.section">
				<div :class="$style.sectionHeader">
					<N8nText tag="h3" step="sm" :class="$style.sectionTitle">
						{{ i18n.baseText('instanceAi.artifactsPanel.tasks') }}
					</N8nText>
				</div>

				<div :class="$style.taskList">
					<div
						v-for="task in visibleTasks"
						:key="task.id"
						:class="[
							$style.task,
							task.status === 'done' ? $style.doneTask : '',
							task.status === 'failed' ? $style.failedTask : '',
							task.status === 'cancelled' ? $style.cancelledTask : '',
						]"
					>
						<N8nSpinner
							v-if="task.status === 'in_progress'"
							type="dots"
							:class="$style[statusIconMap[task.status].className]"
							size="medium"
						/>
						<N8nIcon
							v-else
							:icon="statusIconMap[task.status].icon"
							:class="$style[statusIconMap[task.status].className]"
							size="medium"
						/>
						<span :class="$style.taskDescription" :title="task.description">{{
							task.description
						}}</span>
					</div>
				</div>
			</div>
		</div>
		<InstanceAiCloudBrowsersCard />
	</aside>
</template>

<style lang="scss" module>
.panel {
	width: 280px;
	flex-shrink: 0;
	display: flex;
	flex-direction: column;
	padding: 0 var(--spacing--sm) var(--spacing--sm);
	overflow-y: auto;
	max-height: 100%;
}

.group {
	border: var(--border);
	border-radius: var(--radius--xl);
	background: var(--color--background--light-3);
	box-shadow: var(--shadow--xs);
	overflow: hidden;
}

.section {
	position: relative;
	display: flex;
	flex-direction: column;
	padding: var(--spacing--2xs);

	&:first-child {
		padding-top: calc(var(--spacing--2xs) + var(--spacing--3xs));
	}

	& + & {
		padding-top: var(--spacing--sm);
	}

	& + &::before {
		content: '';
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		border-top: var(--border-width) var(--border-style) var(--border-color--subtle);
	}
}

.sectionHeader {
	margin-bottom: var(--spacing--2xs);
	padding: 0 var(--spacing--2xs);
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--3xs);
}

.sectionTitle {
	color: var(--text-color--subtler);
}

/* Artifact list */
.artifactList {
	display: flex;
	flex-direction: column;
}

.contextList {
	display: flex;
	flex-direction: column;
}

.contextRow {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	padding: var(--spacing--2xs);
}

.contextText {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-width: 0;
}

.contextName {
	font-size: var(--font-size--sm);
	line-height: var(--line-height--lg);
	color: var(--color--text--shade-1);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.contextSubtitle {
	font-size: var(--font-size--2xs);
	line-height: var(--line-height--sm);
	color: var(--color--text--tint-1);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.contextDismiss {
	flex-shrink: 0;
	margin-top: calc(var(--spacing--5xs) * -1);
}

.artifactRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--2xs);
	border-radius: var(--radius);
	color: var(--color--text);
	text-decoration: none;
	transition: background-color var(--animation--duration--snappy) var(--animation--easing);

	&:is(a) {
		cursor: pointer;
		&:hover,
		&:focus-visible {
			background: var(--background--hover);
			outline: none;
			text-decoration: none;
		}

		&:visited {
			color: var(--color--text);
		}
	}
}

// One icon width for all rows, so the icons and the names line up. The wider project
// icon box centers on the same axis as the other icons.
.artifactIconWrap {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	width: var(--spacing--sm);
}

// Keeps the project row as tall as the artifact rows.
.artifactIconWrap .projectIcon {
	height: var(--spacing--sm);
}

.artifactIcon {
	color: var(--color--text);
}

.artifactName {
	font-size: var(--font-size--sm);
	line-height: var(--line-height--lg);
	color: var(--color--text--shade-1);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	flex: 1;
	min-width: 0;
}

/* Same footprint as the resolved project row: the 16px icon slot and one text line */
.iconSkeleton {
	width: var(--spacing--sm);
	height: var(--spacing--sm);
}

.nameSkeleton {
	flex: 1;
	max-width: 50%;
	height: var(--font-size--sm);
}

/* A loading row is as tall as a loaded one: one text line at its line height, plus the row padding (border-box) */
.artifactRowSkeleton {
	min-height: calc(var(--font-size--sm) * var(--line-height--lg) + 2 * var(--spacing--2xs));
}

.artifactIconSkeleton {
	width: var(--spacing--sm);
	height: var(--spacing--sm);
}

.artifactRowArchived {
	opacity: 0.55;

	.artifactName {
		text-decoration: line-through;
	}
}

.archivedBadge {
	font-size: var(--font-size--3xs);
	color: var(--color--text--tint-1);
	background: var(--color--foreground--tint-1);
	padding: var(--spacing--5xs) var(--spacing--3xs);
	border-radius: var(--radius--sm);
	flex-shrink: 0;
}

/* Empty state */
.emptyState {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm) 0;
	font-size: var(--font-size--2xs);
	color: var(--color--text--tint-1);
}

/* Task list */
.taskList {
	display: flex;
	flex-direction: column;
}

.task {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--3xs) 0;
	padding-left: var(--spacing--2xs);
	font-size: var(--font-size--sm);
	line-height: var(--line-height--lg);
}

.doneTask {
	opacity: 0.6;
	text-decoration: line-through;
}

.failedTask {
	color: var(--color--danger);
}

.cancelledTask {
	opacity: 0.7;
}

.taskDescription {
	color: var(--color--text--shade-1);
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.todoIcon {
	color: var(--color--text--tint-2);
}

.inProgressIcon {
	color: var(--color--primary);
}

.doneIcon {
	color: white;
	background: var(--color--success);
	border-radius: 50%;
	padding: 1px;
}

.failedIcon {
	color: var(--color--danger);
}

.cancelledIcon {
	color: var(--color--text--tint-1);
}
</style>

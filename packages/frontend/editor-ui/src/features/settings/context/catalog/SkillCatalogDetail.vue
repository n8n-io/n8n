<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAsyncState } from '@vueuse/core';
import { isAxiosError } from 'axios';
import type { SkillCatalogEntry } from '@n8n/api-types';
import type MarkdownIt from 'markdown-it';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import {
	N8nButton,
	N8nCodeBlock,
	N8nDropdownMenu,
	N8nExternalLink,
	N8nIcon,
	N8nLoading2,
	N8nMarkdown,
	N8nScrollArea,
	N8nText,
	N8nTree2,
	N8nVisuallyHidden,
} from '@n8n/design-system';

import { ResponseError } from '@n8n/rest-api-client';
import SkillAddedLabel from '@/features/shared/skills/SkillAddedLabel.vue';
import { canReadSkillScope } from '@/features/settings/context/context.utils';
import { getCatalogSkillFile } from '@/features/settings/context/skills.api';
import {
	readSkillFileLink,
	resolveSkillFileLink,
	skillFileLinkPlugin,
} from '@/features/agents/utils/skillFileLinks';
import { fileTree, parseCatalogSkill } from './catalogSkillFiles';

const props = defineProps<{
	entry: SkillCatalogEntry;
	canAdd: boolean;
	installed?: Array<{ id: string; label: string; projectId: string | null }>;
	projectId: string | null;
	disabled?: boolean;
}>();
const emit = defineEmits<{ add: []; openInstalled: [id: string] }>();
const i18n = useI18n();
const rootStore = useRootStore();
const settingsStore = useSettingsStore();

const readableInstalls = computed(
	() => props.installed?.filter(({ projectId }) => canReadSkillScope(projectId)) ?? [],
);
const actionItems = computed(() => [
	...readableInstalls.value.map(({ id, label }) => ({ id, label })),
	...(props.canAdd
		? [
				{
					id: 'add',
					label: i18n.baseText('settings.context.skills.catalog.addTo'),
					divided: true,
					disabled: props.disabled,
				},
			]
		: []),
]);

function selectAction(id: string) {
	if (id === 'add') emit('add');
	else emit('openInstalled', id);
}

function formatDescription(markdown: MarkdownIt) {
	// Descriptions support inline formatting. They must not load embedded content.
	markdown.configure('zero').enable(['backticks', 'emphasis', 'escape', 'entity']);
}
const descriptionPlugins = [formatDescription];

const selectedPath = ref('SKILL.md');
function disableFileEmbeds(markdown: MarkdownIt) {
	// Opening a file must not fetch media referenced by the author.
	markdown.disable(['image', 'youtube_embed']);
}
const filePlugins = [
	disableFileEmbeds,
	skillFileLinkPlugin((href) =>
		resolveSkillFileLink(href, selectedPath.value, props.entry.referenceFiles),
	),
];
const fileUrl = computed(() => {
	const { repository, reviewedRevision, location } = props.entry;
	const path = `${location}/${selectedPath.value}`.split('/').map(encodeURIComponent).join('/');
	return `https://github.com/${repository}/blob/${reviewedRevision}/${path}`;
});
const mainFile = ref<ReturnType<typeof parseCatalogSkill>>();
const tree = computed(() => fileTree(['SKILL.md', ...props.entry.referenceFiles]));
const files = new Map<string, Promise<string>>();
const {
	state: fileText,
	isLoading: readingFile,
	error: fileError,
	executeImmediate: readFile,
} = useAsyncState(
	async (path = 'SKILL.md') => {
		const cached = files.get(path);
		if (cached) return await cached;
		const request = getCatalogSkillFile(
			rootStore.restApiContext,
			{ id: props.entry.id, path },
			props.projectId,
		);
		files.set(path, request);
		try {
			const text = await request;
			if (path === 'SKILL.md') mainFile.value = parseCatalogSkill(text);
			return text;
		} catch (error) {
			files.delete(path);
			throw error;
		}
	},
	'',
	{
		onError(error) {
			// Request errors have an inline retry. Report unexpected rendering or parsing failures.
			if (!(error instanceof ResponseError) && !isAxiosError(error))
				globalThis.reportError?.(error);
		},
	},
);

function selectFile(path: string | undefined) {
	if (!path || path === selectedPath.value) return;
	if (path !== 'SKILL.md' && !props.entry.referenceFiles.includes(path)) return;
	selectedPath.value = path;
	void readFile(path);
}

function openFileLink(link: HTMLAnchorElement, event: MouseEvent) {
	const { handled, path } = readSkillFileLink(link.getAttribute('href'));
	if (!handled) return;
	event.preventDefault();
	selectFile(path);
}

const setupGuidance = computed<BaseTextKey[]>(() => {
	if (props.entry.requirementsKey !== 'settings.context.skills.catalog.requirements.n8n') {
		return [];
	}
	return [
		!settingsStore.isModuleActive('instance-ai')
			? 'settings.context.skills.catalog.requirements.assistant.unavailable'
			: settingsStore.moduleSettings['instance-ai']?.enabled
				? 'settings.context.skills.catalog.requirements.assistant.enabled'
				: 'settings.context.skills.catalog.requirements.assistant.disabled',
		!settingsStore.isModuleActive('mcp')
			? 'settings.context.skills.catalog.requirements.mcp.unavailable'
			: settingsStore.moduleSettings.mcp?.mcpAccessEnabled &&
				  settingsStore.moduleSettings.mcp.skillsEnabled
				? 'settings.context.skills.catalog.requirements.mcp.enabled'
				: 'settings.context.skills.catalog.requirements.mcp.disabled',
	];
});
</script>

<template>
	<section :class="$style.detail" data-test-id="skill-catalog-detail">
		<header :class="$style.header">
			<N8nText tag="h1" step="xl" bold :class="$style.title">{{ entry.name }}</N8nText>
			<N8nDropdownMenu
				v-if="actionItems.length > 1"
				:items="actionItems"
				placement="bottom-end"
				@select="selectAction"
			>
				<template #trigger>
					<N8nButton variant="outline">
						{{ i18n.baseText('settings.context.skills.catalog.viewInstalled') }}
						<N8nIcon icon="chevron-down" size="small" />
					</N8nButton>
				</template>
			</N8nDropdownMenu>
			<N8nButton
				v-else-if="readableInstalls[0]"
				variant="outline"
				:label="i18n.baseText('settings.context.skills.catalog.viewInstalled')"
				:aria-description="
					i18n.baseText('settings.context.skills.catalog.addedTo', {
						interpolate: { scope: readableInstalls[0].label },
					})
				"
				@click="emit('openInstalled', readableInstalls[0].id)"
			/>
			<N8nButton
				v-else-if="canAdd"
				:disabled="disabled"
				:label="i18n.baseText('settings.context.skills.catalog.add')"
				data-test-id="skill-catalog-add"
				@click="emit('add')"
			/>
			<N8nMarkdown
				:class="$style.description"
				:content="mainFile?.description ?? i18n.baseText(entry.descriptionKey)"
				:plugins="descriptionPlugins"
			/>
			<div :class="$style.metadata">
				<N8nText size="small" color="text-light">
					{{
						i18n.baseText('settings.context.skills.catalog.publisherLicense', {
							interpolate: { publisher: entry.publisher, license: entry.license },
						})
					}}
				</N8nText>
				<SkillAddedLabel :scopes="installed" />
			</div>
		</header>
		<section :class="$style.requirements">
			<N8nText tag="h2" step="sm" bold>{{
				i18n.baseText('settings.context.skills.catalog.requirements')
			}}</N8nText>
			<N8nText size="small">{{ i18n.baseText(entry.requirementsKey) }}</N8nText>
			<N8nText v-if="setupGuidance.length" tag="h3" size="small" bold>
				{{ i18n.baseText('settings.context.skills.catalog.whereToUse') }}
			</N8nText>
			<N8nText v-for="hint in setupGuidance" :key="hint" size="small" color="text-light">
				{{ i18n.baseText(hint) }}
			</N8nText>
		</section>
		<section :class="$style.contents">
			<div :class="$style.filesHeader">
				<N8nText tag="h2" step="md" bold>{{
					i18n.baseText('agents.builder.skills.filesNav.label')
				}}</N8nText>
				<N8nText size="small" color="text-light">
					<N8nExternalLink :href="fileUrl" inline size="small">{{
						i18n.baseText('settings.context.skills.sources.openInGitHub')
					}}</N8nExternalLink>
				</N8nText>
			</div>
			<div :class="$style.fileBrowser">
				<N8nTree2
					:class="$style.tree"
					:items="tree"
					:model-value="[selectedPath]"
					:default-expanded="['references']"
					:aria-label="i18n.baseText('agents.builder.skills.filesNav.label')"
					@update:model-value="([path]) => selectFile(path)"
				/>
				<div :class="$style.reader">
					<N8nText tag="h3" size="small" bold :class="$style.path">{{ selectedPath }}</N8nText>
					<N8nScrollArea :key="selectedPath" type="auto">
						<div :class="$style.fileContent">
							<div v-if="readingFile" role="status">
								<N8nVisuallyHidden>{{
									i18n.baseText('settings.context.skills.catalog.loadingFile', {
										interpolate: { file: selectedPath },
									})
								}}</N8nVisuallyHidden>
								<N8nLoading2 variant="h1" :class="$style.skeletonHeading" />
								<N8nLoading2 :rows="3" />
							</div>
							<template v-else-if="fileError">
								<N8nText
									v-if="selectedPath === 'SKILL.md'"
									tag="blockquote"
									:class="$style.excerpt"
									>{{ i18n.baseText(entry.excerptKey) }}</N8nText
								>
								<N8nText role="status" size="small">{{
									i18n.baseText('settings.context.skills.catalog.fileError', {
										interpolate: { file: selectedPath },
									})
								}}</N8nText>
								<N8nButton
									variant="outline"
									:class="$style.retry"
									@click="readFile(selectedPath)"
									>{{
										i18n.baseText('settings.context.skills.catalog.retryFile', {
											interpolate: { file: selectedPath },
										})
									}}</N8nButton
								>
							</template>
							<N8nMarkdown
								v-else-if="selectedPath.toLowerCase().endsWith('.md')"
								:class="$style.markdown"
								:content="
									selectedPath === 'SKILL.md' ? (mainFile?.instructions ?? fileText) : fileText
								"
								:options="{ tasklists: { enabled: false } }"
								:plugins="filePlugins"
								role="region"
								:aria-label="selectedPath"
								@markdown-click="openFileLink"
							/>
							<N8nCodeBlock
								v-else
								:code="fileText"
								:collapsed="false"
								language="plaintext"
								:aria-label="selectedPath"
							/>
						</div>
					</N8nScrollArea>
				</div>
			</div>
		</section>
	</section>
</template>

<style module lang="scss">
.detail {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	min-width: 0;
}
.header {
	width: 100%;
	display: flex;
	flex-wrap: wrap;
	align-items: baseline;
	gap: var(--spacing--2xs) var(--spacing--xs);
	overflow-wrap: anywhere;
}
.title {
	flex: 1 1 8ch;
}
.description {
	flex-basis: 100%;
	min-width: 0;
	--n8n-markdown--font-size--base: var(--font-size--sm);
}
.metadata {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--2xs) var(--spacing--sm);
}
.requirements {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius);
	background: var(--background--surface);
}
.contents {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	min-width: 0;
	container: skill-files / inline-size;
}
.filesHeader {
	display: flex;
	align-items: baseline;
	justify-content: space-between;
	flex-wrap: wrap;
	gap: var(--spacing--2xs) var(--spacing--sm);
}
.fileBrowser {
	display: grid;
	grid-template-columns: minmax(0, 1fr);
	border: var(--border);
	border-radius: var(--radius);
	background: var(--background--surface);
}
.tree {
	max-height: calc(var(--height--5xl) * 2);
	overflow: auto;
	padding: var(--spacing--2xs);
	border-block-end: var(--border);
}
.reader {
	display: grid;
	grid-template-columns: minmax(0, 1fr);
	grid-template-rows: auto minmax(0, 1fr);
	min-width: 0;
	height: min(60dvh, calc(var(--height--5xl) * 5));
}
.fileContent {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm);

	pre code {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
}
.skeletonHeading {
	width: min(50%, 24ch);
	margin-block-end: var(--spacing--xs);
}
.markdown {
	overflow-x: auto;

	table {
		overflow-wrap: anywhere;
	}

	table :is(th, td) {
		padding-inline: var(--spacing--2xs);
	}

	table :is(th, td) :is(code, a) {
		white-space: normal;
	}
}
.path {
	padding: var(--spacing--2xs) var(--spacing--sm);
	border-block-end: var(--border);
	font-family: var(--font-family--monospace);
	overflow-wrap: anywhere;
}
/* Use the space available beside the Settings navigation. */
@container skill-files (min-width: 40rem) {
	.fileBrowser {
		grid-template-columns: minmax(0, 2fr) minmax(0, 5fr);
	}
	.tree {
		contain: size;
		min-height: var(--height--5xl);
		max-height: none;
		border-block-end: 0;
		border-inline-end: var(--border);
	}
}
.excerpt {
	margin: 0;
	padding-inline-start: var(--spacing--sm);
	border-inline-start: var(--border);
}
.retry {
	align-self: start;
}
</style>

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
	N8nHeading,
	N8nIcon,
	N8nMarkdown,
	N8nScrollArea,
	N8nText,
	N8nTree2,
} from '@n8n/design-system';

import { ResponseError } from '@n8n/rest-api-client';
import SkillAddedLabel from '@/features/shared/skills/SkillAddedLabel.vue';
import { canReadSkillScope } from '@/features/settings/context/context.utils';
import { getCatalogSkillFile } from '@/features/settings/context/skills.api';
import { fileTree, getCatalogDescription } from './catalogSkillFiles';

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
const fileUrl = computed(() => {
	const { repository, reviewedRevision, location } = props.entry;
	const path = `${location}/${selectedPath.value}`.split('/').map(encodeURIComponent).join('/');
	return `https://github.com/${repository}/blob/${reviewedRevision}/${path}`;
});
const description = ref<string>();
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
			if (path === 'SKILL.md') description.value = getCatalogDescription(text);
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

function selectFile([path]: string[]) {
	if (!path || path === selectedPath.value) return;
	if (path !== 'SKILL.md' && !props.entry.referenceFiles.includes(path)) return;
	selectedPath.value = path;
	void readFile(path);
}

const requirements = computed<BaseTextKey[]>(() => {
	if (props.entry.requirementsKey !== 'settings.context.skills.catalog.requirements.n8n') {
		return [props.entry.requirementsKey];
	}
	return [
		!settingsStore.isModuleActive('instance-ai')
			? 'settings.context.skills.catalog.requirements.assistant.unavailable'
			: settingsStore.moduleSettings['instance-ai']?.enabled
				? 'settings.context.skills.catalog.requirements.assistant.enabled'
				: 'settings.context.skills.catalog.requirements.assistant.disabled',
		!settingsStore.isModuleActive('mcp')
			? 'settings.context.skills.catalog.requirements.mcp.unavailable'
			: settingsStore.moduleSettings.mcp?.mcpAccessEnabled
				? 'settings.context.skills.catalog.requirements.mcp.enabled'
				: 'settings.context.skills.catalog.requirements.mcp.disabled',
	];
});
</script>

<template>
	<section :class="$style.detail" data-test-id="skill-catalog-detail">
		<header :class="$style.header">
			<N8nHeading tag="h1" size="xlarge" bold :class="$style.title">{{ entry.name }}</N8nHeading>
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
				:content="description ?? i18n.baseText(entry.descriptionKey)"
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
			<N8nHeading tag="h2" size="small" bold>{{
				i18n.baseText('settings.context.skills.catalog.requirements')
			}}</N8nHeading>
			<N8nText
				v-for="requirement in requirements"
				:key="requirement"
				size="small"
				color="text-light"
			>
				{{ i18n.baseText(requirement) }}
			</N8nText>
		</section>
		<section :class="$style.contents">
			<div :class="$style.filesHeader">
				<N8nHeading tag="h2" size="medium" bold>{{
					i18n.baseText('settings.context.skills.connect.review.files')
				}}</N8nHeading>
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
					:aria-label="i18n.baseText('settings.context.skills.connect.review.files')"
					@update:model-value="selectFile"
				/>
				<div :class="$style.reader">
					<N8nText tag="h3" size="small" bold :class="$style.path">{{ selectedPath }}</N8nText>
					<N8nScrollArea :key="selectedPath" type="auto">
						<div :class="$style.fileContent">
							<N8nText
								v-if="selectedPath === 'SKILL.md' && (readingFile || fileError)"
								tag="blockquote"
								:class="$style.excerpt"
								>{{ i18n.baseText(entry.excerptKey) }}</N8nText
							>
							<N8nText v-if="readingFile" role="status" size="small">{{
								i18n.baseText('settings.context.skills.catalog.loadingFile', {
									interpolate: { file: selectedPath },
								})
							}}</N8nText>
							<template v-else-if="fileError">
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

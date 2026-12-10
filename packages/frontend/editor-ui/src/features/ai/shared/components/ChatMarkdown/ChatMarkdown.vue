<script setup lang="ts">
import type { useArtifactLinks } from '@/features/ai/instanceAi/artifactLinks';
import type { GenUiOpenResourceParams } from '@/features/ai/shared/genUi/genUiCatalog';
import { N8nCodeBlock, N8nMarkdown } from '@n8n/design-system';
import ChatResourceLink from './ChatResourceLink.vue';
import { computed, defineAsyncComponent, inject } from 'vue';
import type { PluginSimple } from 'markdown-it';
import { routerKey } from 'vue-router';
import { decorateResourceNames, type ChatResource } from './ChatMarkdown.utils';
import type { AgentTestTarget } from '@/features/agents/utils/agentTestUrl';
import { useChatMarkdownOptions, type ChatMarkdownOptions } from './useChatMarkdownOptions';

const JsonRenderBlock = defineAsyncComponent(
	async () => await import('@/features/ai/shared/genUi/JsonRenderBlock.vue'),
);

const props = withDefaults(
	defineProps<{
		content: string;
		options?: ChatMarkdownOptions;
		singlePre?: boolean;
		plugins?: PluginSimple[];
		streaming?: boolean;
		filterInternalBlocks?: boolean;
		resources?: readonly ChatResource[];
		linkableResources?: readonly ChatResource[];
		agentPreviewTarget?: AgentTestTarget;
		openWorkflowPreview?: (id: string) => boolean;
		openDataTablePreview?: (id: string, projectId: string) => boolean;
		openAgentPreview?: (id: string, projectId: string) => boolean;
		openAgentChatPreview?: (id: string, projectId: string) => boolean;
		openSkillPreview?: (id: string) => boolean;
		openAppPreview?: (id: string) => boolean;
		openMcpServerPreview?: (id: string, projectId?: string) => boolean;
		artifactLinks?: Pick<
			ReturnType<typeof useArtifactLinks>,
			'artifactHref' | 'routerPathHref' | 'toRouterPath'
		>;
	}>(),
	{ options: () => ({}), singlePre: false },
);
const processedContent = computed(() => {
	const content = props.filterInternalBlocks
		? props.content
				.replace(
					/<(planning-blueprint|planned-task-follow-up|background-task-completed|running-tasks)\b[^>]*>[\s\S]*?<\/\1>/g,
					'',
				)
				.trim()
		: props.content;
	return props.streaming ? content : decorateResourceNames(content, props.linkableResources ?? []);
});
const markdown = useChatMarkdownOptions(() => props.options);
const router = inject(routerKey, undefined);

function handleOpenResource(params: GenUiOpenResourceParams): void {
	if (params.resourceType === 'workflow') {
		if (props.openWorkflowPreview?.(params.resourceId)) return;
		void router?.push(`/workflow/${params.resourceId}`);
		return;
	}

	if (params.resourceType === 'agent' && params.projectId) {
		if (props.openAgentPreview?.(params.resourceId, params.projectId)) return;
		void router?.push(`/projects/${params.projectId}/agents/${params.resourceId}`);
		return;
	}

	if (params.resourceType === 'data-table' && params.projectId) {
		if (props.openDataTablePreview?.(params.resourceId, params.projectId)) return;
		void router?.push(`/projects/${params.projectId}/datatables/${params.resourceId}`);
		return;
	}

	if (params.resourceType === 'execution') {
		void router?.push(`/workflow/${params.projectId ?? 'new'}/executions/${params.resourceId}`);
	}
}
</script>

<template>
	<N8nMarkdown
		:content="processedContent"
		class="n8n-markdown"
		:class="{ 'n8n-markdown--single-pre': props.singlePre }"
		:options="markdown.options"
		:plugins="[...markdown.plugins.value, ...(props.plugins ?? [])]"
	>
		<template #link="link">
			<ChatResourceLink
				v-bind="link"
				:resources="props.resources"
				:agent-preview-target="props.agentPreviewTarget"
				:open-workflow-preview="props.openWorkflowPreview"
				:open-data-table-preview="props.openDataTablePreview"
				:open-agent-preview="props.openAgentPreview"
				:open-agent-chat-preview="props.openAgentChatPreview"
				:open-skill-preview="props.openSkillPreview"
				:open-app-preview="props.openAppPreview"
				:open-mcp-server-preview="props.openMcpServerPreview"
				:artifact-links="props.artifactLinks"
			/>
		</template>
		<template #code-block="{ code, language }">
			<JsonRenderBlock
				v-if="language === 'spec'"
				:source="code"
				:streaming="props.streaming"
				:on-open-resource="handleOpenResource"
			/>
			<N8nCodeBlock v-else :code="code" :language="language || 'auto'" />
		</template>
	</N8nMarkdown>
</template>

<style lang="scss">
@use '@n8n/design-system/css/markdown.scss';
</style>

<style scoped>
.n8n-markdown :deep(.n8n-markdown-footnote-block) {
	display: none;
}
</style>

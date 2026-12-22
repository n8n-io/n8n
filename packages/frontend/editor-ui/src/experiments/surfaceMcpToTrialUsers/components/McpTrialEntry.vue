<script setup lang="ts">
import { N8nButton, N8nCard, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useDocumentVisibility, useElementVisibility, whenever } from '@vueuse/core';
import { computed, useId, useTemplateRef } from 'vue';
import { useMcpTrialStore } from '@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store';
import McpTrialLogos from './McpTrialLogos.vue';

const props = defineProps<{ surface: 'canvas' | 'sidebar'; collapsed?: boolean }>();
const trial = useMcpTrialStore();
const i18n = useI18n();
const descriptionId = useId();
const title = computed(() =>
	i18n.baseText(
		trial.hasConnectedClient
			? 'experiments.mcpTrial.entry.prompt.title'
			: 'experiments.mcpTrial.entry.title',
	),
);
const target = useTemplateRef<HTMLElement>('target');
const isVisible = useElementVisibility(target);
const visibility = useDocumentVisibility();

whenever(
	() => isVisible.value && visibility.value === 'visible',
	() => trial.trackView(props.surface),
);
</script>

<template>
	<!-- A native button keeps the label and dashed canvas node in one focus target. -->
	<button
		v-if="surface === 'canvas'"
		ref="target"
		type="button"
		:class="$style.canvas"
		data-test-id="mcp-trial-canvas"
		data-attr="mcp-trial-canvas"
		@click.stop="trial.openEntry('canvas')"
	>
		<span :class="$style.tile">
			<McpTrialLogos surface="canvas" />
		</span>
		<span :class="$style.label">
			{{
				trial.hasConnectedClient ? i18n.baseText('experiments.mcpTrial.entry.prompt.canvas') : title
			}}
		</span>
	</button>
	<div v-else ref="target" :class="$style.sidebar">
		<N8nButton
			v-if="collapsed"
			variant="ghost"
			icon-only
			icon="mcp"
			:aria-label="title"
			:title="title"
			data-test-id="mcp-trial-sidebar-collapsed"
			data-attr="mcp-trial-sidebar-collapsed"
			@click="trial.openEntry('sidebar')"
		/>
		<N8nCard v-else :class="$style.card">
			<div :class="$style.header">
				<N8nText step="sm" color="text-dark" bold>{{ title }}</N8nText>
				<N8nButton
					variant="ghost"
					size="xsmall"
					icon-only
					icon="x"
					:class="$style.dismiss"
					:aria-label="i18n.baseText('experiments.mcpTrial.entry.dismiss')"
					data-test-id="mcp-trial-sidebar-dismiss"
					data-attr="mcp-trial-sidebar-dismiss"
					@click="trial.dismissSidebar()"
				/>
			</div>
			<McpTrialLogos v-if="!trial.hasConnectedClient" surface="sidebar" />
			<N8nText :id="descriptionId" tag="p" step="xs" color="text-base" :class="$style.description">
				{{
					i18n.baseText(
						trial.hasConnectedClient
							? 'experiments.mcpTrial.entry.prompt.description'
							: 'experiments.mcpTrial.entry.description',
					)
				}}
			</N8nText>
			<N8nButton
				variant="solid"
				size="medium"
				:class="$style.action"
				:aria-describedby="descriptionId"
				:label="
					i18n.baseText(
						trial.hasConnectedClient
							? 'experiments.mcpTrial.entry.prompt.sidebar'
							: 'experiments.mcpTrial.entry.connect',
					)
				"
				data-test-id="mcp-trial-sidebar"
				data-attr="mcp-trial-sidebar"
				@click="trial.openEntry('sidebar')"
			/>
		</N8nCard>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

.sidebar {
	display: flex;
	justify-content: center;
	margin: var(--spacing--2xs);
}

.card {
	--n8n--card-body--gap: var(--spacing--sm);
	--card--padding: var(--spacing--xs);

	border-color: var(--border-color--subtle);
	border-radius: var(--radius--sm);
}

.header {
	display: flex;
	align-items: center;
	justify-content: space-between;
}

.dismiss {
	margin-block: calc(-1 * var(--spacing--4xs));
	margin-inline-end: calc(-1 * var(--spacing--3xs));
}

.description {
	margin: 0;
	line-height: var(--line-height--lg);
}

.action {
	width: 100%;
}

.canvas {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--2xs);
	width: 100%;
	padding: 0;
	border: none;
	border-radius: var(--radius--lg);
	background: transparent;
	color: var(--color--text--shade-1);
	font-size: var(--font-size--md);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--xl);
	cursor: pointer;

	@include focus.focus-visible-ring-offset;
}

.tile {
	display: grid;
	place-items: center;
	width: 100%;
	aspect-ratio: 1;
	border: calc(var(--border-width) * 2) dashed var(--color--foreground--shade-2);
	border-radius: var(--radius--lg);
	background: var(--color--foreground--tint-2);
}

.canvas:is(:hover, :focus-visible) .tile {
	border-color: var(--border-color--stronger);
	background: var(--background--subtle);
}

.label {
	width: max-content;
}
</style>

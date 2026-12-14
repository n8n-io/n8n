<script lang="ts" setup>
import { computed } from 'vue';
import { N8nIcon } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

export interface PreviewStage {
	kind: 'trigger' | 'read' | 'digest';
	label: string;
	/** What the user chose for this step. The step stays empty until then. */
	value?: string;
}

const props = defineProps<{ stages: PreviewStage[] }>();

const i18n = useI18n();

const ICONS = { trigger: 'zap', read: 'inbox', digest: 'sparkles' } as const;

// A line joins two steps. It is dashed until both of them have an answer.
const diagram = computed(() =>
	props.stages.map((stage, index) => {
		const next = props.stages[index + 1];
		return {
			...stage,
			hasOutgoing: next !== undefined,
			isPending: next !== undefined && (!stage.value || !next.value),
		};
	}),
);
</script>

<template>
	<aside
		:class="$style.preview"
		:aria-label="i18n.baseText('experiments.forceFirstWorkflow.question.preview')"
		data-test-id="first-workflow-preview"
	>
		<div :class="$style.surface">
			<ol
				:class="$style.canvas"
				:aria-label="i18n.baseText('experiments.forceFirstWorkflow.question.previewSteps')"
			>
				<li
					v-for="stage in diagram"
					:key="stage.kind"
					:class="[
						$style.node,
						stage.value && $style.answered,
						stage.hasOutgoing && $style.hasOutgoing,
						stage.isPending && $style.pending,
					]"
				>
					<span
						:class="[$style.tile, stage.kind === 'trigger' && $style.trigger]"
						aria-hidden="true"
					>
						<N8nIcon :icon="ICONS[stage.kind]" :size="22" />
					</span>
					<span :class="$style.label">{{ stage.label }}</span>
					<span :class="$style.value" :title="stage.value">
						<template v-if="stage.value">{{ stage.value }}</template>
						<span v-else :class="$style.hidden">
							{{ i18n.baseText('experiments.forceFirstWorkflow.question.unanswered') }}
						</span>
					</span>
				</li>
			</ol>
		</div>
	</aside>
</template>

<style lang="scss" module>
.preview {
	display: flex;
	flex-direction: column;
	min-width: 0;
	height: 100%;
	text-align: left;
	color: var(--color--text);
}

.surface {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-width: 0;
	min-height: 9.5rem;
	background-color: var(--background--subtle);
	background-image: radial-gradient(circle, var(--color--foreground) 1px, transparent 1px);
	background-size: var(--spacing--xs) var(--spacing--xs);
	border-radius: var(--radius--3xs);
}

.canvas {
	--node-size: var(--height--2xl);

	display: grid;
	flex: 1;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	align-content: center;
	margin: 0;
	padding: var(--spacing--xs);
	list-style: none;
}

.node {
	position: relative;
	display: flex;
	flex-direction: column;
	align-items: center;
	min-width: 0;
	text-align: center;
}

// The line to the next step, from the edge of this tile to the edge of the next one.
.hasOutgoing::after {
	content: '';
	position: absolute;
	top: calc(var(--node-size) / 2);
	left: calc(50% + var(--node-size) / 2);
	width: calc(100% - var(--node-size));
	border-top: 1px solid var(--border-color--stronger);
}

.pending::after {
	border-top-style: dashed;
	border-top-color: var(--border-color--strong);
}

.tile {
	position: relative;
	z-index: 1;
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--node-size);
	height: var(--node-size);
	color: var(--color--text--tint-1);
	background: var(--background--disabled);
	border: 1px dashed var(--border-color--strong);
	border-radius: var(--radius--xs);
}

// A trigger has a round start, like on the canvas.
.trigger {
	border-start-start-radius: var(--radius--xl);
	border-end-start-radius: var(--radius--xl);
}

.answered .tile {
	color: var(--color--primary);
	background: var(--background--surface);
	border: 1px solid var(--border-color--stronger);
	box-shadow: var(--shadow--sm);
}

.label {
	margin-top: var(--spacing--4xs);
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--sm);
	color: var(--text-color--subtle);
}

.answered .label {
	color: var(--color--text);
}

.value {
	display: -webkit-box;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 2;
	min-block-size: 2lh;
	overflow: hidden;
	overflow-wrap: anywhere;
	padding-inline: var(--spacing--4xs);
	color: var(--text-color--subtle);
	font-size: var(--font-size--3xs);
	line-height: 1.4;
}

.hidden {
	position: absolute;
	width: 1px;
	height: 1px;
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}

@media (prefers-reduced-motion: no-preference) {
	.node > span {
		animation: reveal var(--duration--snappy) var(--easing--ease-out);
	}
}

@keyframes reveal {
	from {
		opacity: 0;
		transform: translateY(var(--spacing--4xs));
	}
}

@media (max-width: 40rem) {
	.canvas {
		--node-size: var(--height--xl);

		min-height: 8rem;
	}
}
</style>

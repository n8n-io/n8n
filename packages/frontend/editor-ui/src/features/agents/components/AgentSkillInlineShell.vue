<script setup lang="ts">
defineOptions({ inheritAttrs: false });
defineProps<{ busy?: boolean }>();
// `AgentSkillModal` renders this shell or `AgentModalMultiStep`, and passes the same slots to both.
// The inline editor has no header, side panel or footer start, so it does not render those slots.
defineSlots<{
	default(): unknown;
	footerActions?(): unknown;
	titlePrefix?(): unknown;
	titleSuffix?(): unknown;
	headerActions?(): unknown;
	sidePanel?(): unknown;
	footerLeft?(): unknown;
	footerBeforeCancel?(): unknown;
}>();
</script>

<template>
	<div :class="$style.editor" :aria-busy="busy" data-testid="agent-skill-inline-editor">
		<div :class="$style.body"><slot /></div>
		<div v-if="$slots.footerActions" :class="$style.footer">
			<slot name="footerActions" />
		</div>
	</div>
</template>

<style module>
.editor {
	display: flex;
	flex-direction: column;
	height: 100%;
	min-height: 0;
}

/* Only scroll the shell when notices leave too little space for the editor. */
.body {
	display: flex;
	flex-direction: column;
	flex: 1;
	min-height: 0;
	overflow: auto;
}

.footer {
	display: flex;
	justify-content: flex-end;
	flex-shrink: 0;
	padding: var(--spacing--md) var(--spacing--lg);
	border-top: var(--border);
}
</style>

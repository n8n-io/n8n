<script setup lang="ts">
import type { PolicyAction, PolicyProject } from '@n8n/api-types';
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

const props = defineProps<{
	typeName: string;
	typeLabel: string;
	/** The access that the instance policy gives the type. */
	access: PolicyAction;
	/** In project name order. `null` or missing while the lists are not known. */
	restrictedBy?: PolicyProject[] | null;
	/** Every team project, so the cell can say "all". */
	projectCount: number;
}>();

const emit = defineEmits<{ open: [] }>();

const i18n = useI18n();

const label = computed(() => {
	const projects = props.restrictedBy;
	// The instance restricts the type in every project, so no project policy changes it.
	if (!projects || props.access === 'deny') return null;
	if (projects.length === 0) {
		// Projects decide such a type, so "none" is news: every project opted in to it. With no team
		// project, no project opted in, and personal projects follow the instance, which restricts it.
		return props.access === 'delegate' && props.projectCount > 0
			? i18n.baseText('typeAvailabilityPolicies.instancePolicy.projects.cell.none')
			: null;
	}
	if (projects.length === 1) {
		return i18n.baseText('typeAvailabilityPolicies.instancePolicy.projects.cell.one', {
			interpolate: { project: projects[0].name },
		});
	}
	const key =
		projects.length === props.projectCount
			? 'typeAvailabilityPolicies.instancePolicy.projects.cell.all'
			: 'typeAvailabilityPolicies.instancePolicy.projects.cell.some';
	return i18n.baseText(key, { interpolate: { count: String(projects.length) } });
});
</script>

<template>
	<!-- The dialog opens on its own, so the click must not also open the row. -->
	<button
		v-if="label"
		type="button"
		:class="$style.trigger"
		aria-haspopup="dialog"
		:aria-label="
			i18n.baseText('typeAvailabilityPolicies.instancePolicy.projects.cell.ariaLabel', {
				interpolate: { name: typeLabel, label },
			})
		"
		:title="label"
		:data-test-id="`instance-policy-projects-${typeName}`"
		@click.stop="emit('open')"
	>
		{{ label }}
	</button>
	<N8nText v-else :data-test-id="`instance-policy-projects-${typeName}`">{{
		i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.noValue')
	}}</N8nText>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;

.trigger {
	/* The cell clips a wider button, and the focus ring with it, so a long name truncates instead. */
	max-width: 100%;
	padding: var(--spacing--5xs);
	overflow: hidden;
	border: none;
	border-radius: var(--radius);
	background: none;
	color: var(--color--text--shade-1);
	font: inherit;
	text-align: start;
	text-decoration: underline dotted;
	text-overflow: ellipsis;
	text-underline-offset: var(--spacing--5xs);
	white-space: nowrap;
	cursor: pointer;

	&:hover {
		color: var(--color--primary);
	}

	&:focus-visible {
		@include focus.focus-ring;
		/* The table cell clips what lies outside the button, so the ring sits inside the padding. */
		outline-offset: calc(-1 * var(--focus--border-width));
	}
}
</style>

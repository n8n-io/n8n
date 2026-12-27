<script lang="ts" setup>
import { computed } from 'vue';
import { N8nIcon, N8nSelect2, N8nTooltip } from '@n8n/design-system';
import type { SelectOptionBase, SelectValue } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type {
	RoleMappingRuleResponse,
	RoleMappingRuleType,
} from '@n8n/rest-api-client/api/roleMappingRule';
import InstanceRoleAssignmentSelect from './InstanceRoleAssignmentSelect.vue';
import ProjectRoleAssignmentSelect from './ProjectRoleAssignmentSelect.vue';
import RuleMappingExpressionInput from './RuleMappingExpressionInput.vue';

const props = withDefaults(
	defineProps<{
		rule: RoleMappingRuleResponse;
		priority: number;
		type?: RoleMappingRuleType;
		projects?: Array<{ id: string; name: string }>;
		disabled?: boolean;
	}>(),
	{
		type: 'instance',
		projects: () => [],
		disabled: false,
	},
);

const emit = defineEmits<{
	update: [id: string, patch: Partial<RoleMappingRuleResponse>];
	delete: [id: string];
	duplicate: [id: string];
}>();

const i18n = useI18n();

// Instance rules assign an instance role; project rules pick a
// project role — both via the grouped role dropdown (Instance/ProjectRoleAssignmentSelect).
const selectedProjectNames = computed(() => {
	if (!props.rule.projectIds?.length) return '';
	return props.projects
		.filter((p) => props.rule.projectIds.includes(p.id))
		.map((p) => p.name)
		.join(', ');
});

const projectItems = computed<SelectOptionBase[]>(() =>
	props.projects.map((project) => ({
		value: project.id,
		label: project.name,
	})),
);

function onProjectIdsChange(value: SelectValue[] | undefined) {
	const projectIds = (value ?? []).filter((entry): entry is string => typeof entry === 'string');
	emit('update', props.rule.id, { projectIds });
}
</script>
<template>
	<div :class="[$style.row, { [$style.disabled]: props.disabled }]" data-test-id="rule-row">
		<div
			:class="$style.cellDrag"
			class="drag-handle"
			:aria-label="i18n.baseText('settings.sso.settings.roleMappingRules.reorderRule')"
		>
			<N8nIcon icon="grip-vertical" size="small" color="text-light" />
		</div>
		<div :class="$style.cellPriority">{{ priority }}.</div>
		<div :class="$style.cellCondition">
			<span :class="$style.label">{{
				i18n.baseText('settings.sso.settings.roleMappingRules.if')
			}}</span>
			<RuleMappingExpressionInput
				:model-value="props.rule.expression"
				:disabled="props.disabled"
				:placeholder="
					i18n.baseText('settings.sso.settings.roleMappingRules.expression.placeholder')
				"
				@update:model-value="emit('update', props.rule.id, { expression: $event })"
			/>
		</div>
		<div :class="$style.cellRole">
			<span :class="$style.label">{{
				i18n.baseText('settings.sso.settings.roleMappingRules.assign')
			}}</span>
			<InstanceRoleAssignmentSelect
				v-if="props.type !== 'project'"
				:model-value="props.rule.role"
				:disabled="props.disabled"
				test-id="rule-role-select"
				@update:model-value="emit('update', props.rule.id, { role: $event })"
			/>
			<ProjectRoleAssignmentSelect
				v-else
				:model-value="props.rule.role"
				:disabled="props.disabled"
				test-id="rule-role-select"
				@update:model-value="emit('update', props.rule.id, { role: $event })"
			/>
		</div>
		<div v-if="props.type === 'project'" :class="$style.cellProject">
			<span :class="$style.label">{{
				i18n.baseText('settings.sso.settings.roleMappingRules.in')
			}}</span>
			<N8nTooltip
				as-child
				:content="selectedProjectNames"
				:disabled="!selectedProjectNames"
				placement="top"
			>
				<div :class="$style.projectSelect">
					<N8nSelect2
						:items="projectItems"
						:model-value="props.rule.projectIds"
						multiple
						:disabled="props.disabled"
						:placeholder="
							i18n.baseText('settings.sso.settings.roleMappingRules.selectProjectPlaceholder')
						"
						data-test-id="rule-project-select"
						@update:model-value="onProjectIdsChange"
					/>
				</div>
			</N8nTooltip>
		</div>
		<div :class="$style.cellAction">
			<N8nIcon
				icon="copy"
				size="small"
				color="text-light"
				:class="[$style.actionIcon, { [$style.disabledIcon]: props.disabled }]"
				:aria-label="i18n.baseText('settings.sso.settings.roleMappingRules.duplicateRule')"
				data-test-id="rule-copy-button"
				@click="!props.disabled && emit('duplicate', props.rule.id)"
			/>
		</div>
		<div :class="$style.cellAction">
			<N8nIcon
				icon="trash-2"
				size="small"
				color="text-light"
				:class="[$style.actionIcon, { [$style.disabledIcon]: props.disabled }]"
				:aria-label="i18n.baseText('settings.sso.settings.roleMappingRules.deleteRule')"
				data-test-id="rule-delete-button"
				@click="!props.disabled && emit('delete', props.rule.id)"
			/>
		</div>
	</div>
</template>
<style lang="scss" module>
.row {
	display: flex;
	align-items: center;
	height: 48px;
	background: var(--color--foreground--tint-2);
	border-bottom: var(--border-width) var(--border-style) var(--color--foreground);

	&:last-child {
		border-bottom: none;
	}
}

.cellDrag {
	display: flex;
	align-items: center;
	justify-content: center;
	width: 32px;
	padding: 0 var(--spacing--2xs) 0 var(--spacing--xs);
	cursor: grab;
	flex-shrink: 0;

	&:active {
		cursor: grabbing;
	}
}

.cellPriority {
	width: 24px;
	font-size: var(--font-size--sm);
	color: var(--color--text);
	flex-shrink: 0;
}

.cellCondition {
	flex: 1;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: 0 var(--spacing--2xs);
	min-width: 0;
}

.cellProject {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: 0 var(--spacing--2xs);
	flex-shrink: 0;
}

.projectSelect {
	// A definite width lets the full-width trigger ellipsize joined project names.
	width: var(--spacing--5xl);
	min-width: 0;
}

.cellRole {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: 0 var(--spacing--2xs);
	flex-shrink: 0;
}

.cellAction {
	display: flex;
	align-items: center;
	justify-content: center;
	width: 24px;
	flex-shrink: 0;
}

.actionIcon {
	cursor: pointer;

	&:hover {
		color: var(--color--text) !important;
	}
}

.disabledIcon {
	cursor: not-allowed;
	opacity: 0.5;

	&:hover {
		color: var(--color--text--tint-2) !important;
	}
}

.disabled {
	opacity: 0.6;
	pointer-events: auto;
}

.label {
	font-size: var(--font-size--sm);
	color: var(--color--text--tint-1);
	white-space: nowrap;
}
</style>

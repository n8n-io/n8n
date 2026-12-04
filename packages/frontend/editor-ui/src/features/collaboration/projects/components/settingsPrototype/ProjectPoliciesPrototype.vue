<script lang="ts" setup>
/**
 * Prototype: project-level policies don't exist yet. Every rule starts on the instance
 * default; a change overrides it for this project only. Kept in local storage, not saved.
 */
import { computed } from 'vue';
import { useLocalStorage } from '@vueuse/core';
import {
	N8nBadge,
	N8nButton,
	N8nIcon,
	N8nIconButton,
	N8nSelect2,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';

const props = defineProps<{ projectId: string }>();

const INHERIT = 'inherit';

type Policy = {
	id: string;
	title: string;
	description: string;
	instanceDefault: string;
	options: Array<{ value: string; label: string }>;
	/** Option values that open a list of the affected items under the row. */
	listValues?: string[];
	list?: { label: string; items: string[] };
};

type PolicySection = { id: string; title: string; policies: Policy[] };

const sections: PolicySection[] = [
	{
		id: 'access',
		title: 'Nodes and credentials',
		policies: [
			{
				id: 'nodes',
				title: 'Nodes',
				description: "Which nodes this project's workflows can use.",
				instanceDefault: 'All nodes',
				options: [
					{ value: 'all', label: 'All nodes' },
					{ value: 'block', label: 'All except blocked nodes' },
					{ value: 'allow', label: 'Only allowed nodes' },
				],
				listValues: ['block', 'allow'],
				list: { label: 'Nodes', items: ['Code', 'Execute Command', 'SSH', 'Read/Write Files'] },
			},
			{
				id: 'credentials',
				title: 'Credential types',
				description: 'Which credential types members can create and use in this project.',
				instanceDefault: 'All types',
				options: [
					{ value: 'all', label: 'All types' },
					{ value: 'block', label: 'All except blocked types' },
					{ value: 'allow', label: 'Only allowed types' },
				],
				listValues: ['block', 'allow'],
				list: { label: 'Credential types', items: ['Postgres', 'AWS', 'Google Service Account'] },
			},
		],
	},
	{
		id: 'executions',
		title: 'Executions',
		policies: [
			{
				id: 'concurrency',
				title: 'Concurrent production executions',
				description: 'How many production executions of this project can run at the same time.',
				instanceDefault: '10',
				options: [
					{ value: '5', label: '5' },
					{ value: '20', label: '20' },
					{ value: '50', label: '50' },
				],
			},
			{
				id: 'timeout',
				title: 'Execution timeout',
				description: 'How long one execution can run before n8n stops it.',
				instanceDefault: '1 hour',
				options: [
					{ value: '5m', label: '5 minutes' },
					{ value: '30m', label: '30 minutes' },
					{ value: '3h', label: '3 hours' },
				],
			},
			{
				id: 'saveData',
				title: 'Save execution data',
				description: 'Which production executions keep their data for debugging.',
				instanceDefault: 'All executions',
				options: [
					{ value: 'all', label: 'All executions' },
					{ value: 'failed', label: 'Failed executions only' },
					{ value: 'none', label: 'None' },
				],
			},
		],
	},
	{
		id: 'data',
		title: 'Data',
		policies: [
			{
				id: 'redaction',
				title: 'Redact execution data',
				description:
					'Hide the input and output data of production executions from everyone except project admins.',
				instanceDefault: 'Off',
				options: [
					{ value: 'on', label: 'On' },
					{ value: 'off', label: 'Off' },
				],
			},
		],
	},
];

const overrides = useLocalStorage<Record<string, string>>(
	`N8N_PROTOTYPE_PROJECT_POLICIES_${props.projectId}`,
	{},
);

const valueOf = (policy: Policy) => overrides.value[policy.id] ?? INHERIT;
const isOverridden = (policy: Policy) => valueOf(policy) !== INHERIT;
const isListOpen = (policy: Policy) => !!policy.listValues?.includes(valueOf(policy));

const itemsFor = (policy: Policy) => [
	{ value: INHERIT, label: `Instance default (${policy.instanceDefault})` },
	...policy.options,
];

function setValue(policy: Policy, value: string | number | undefined) {
	const next = { ...overrides.value };
	if (value === undefined || value === INHERIT) {
		delete next[policy.id];
	} else {
		next[policy.id] = String(value);
	}
	overrides.value = next;
}

const overrideCount = computed(() => Object.keys(overrides.value).length);
</script>

<template>
	<div :class="$style.policies" data-test-id="project-policies-prototype">
		<N8nSettingsSection v-for="section in sections" :key="section.id" :title="section.title">
			<N8nSettingsRowGroup>
				<N8nSettingsRow
					v-for="policy in section.policies"
					:key="policy.id"
					:title="policy.title"
					:description="policy.description"
					:expandable="!!policy.listValues"
					:disclosure="false"
					:model-value="isListOpen(policy)"
					:data-test-id="`project-policy-${policy.id}`"
				>
					<template #action>
						<div :class="$style.control">
							<N8nTooltip
								v-if="isOverridden(policy)"
								content="Use the instance default"
								placement="top"
							>
								<N8nIconButton
									icon="undo-2"
									variant="ghost"
									size="small"
									:aria-label="`Use the instance default for ${policy.title}`"
									@click="setValue(policy, INHERIT)"
								/>
							</N8nTooltip>
							<N8nSelect2
								:class="$style.select"
								:model-value="valueOf(policy)"
								:items="itemsFor(policy)"
								size="medium"
								menu-width="content"
								:aria-label="policy.title"
								@update:model-value="setValue(policy, $event)"
							/>
						</div>
					</template>
					<template v-if="policy.list" #expanded>
						<N8nSettingsRow
							layout="vertical"
							:title="`${valueOf(policy) === 'allow' ? 'Allowed' : 'Blocked'} ${policy.list.label.toLowerCase()}`"
							:show-divider="false"
						>
							<template #action>
								<div :class="$style.chips">
									<N8nBadge v-for="item in policy.list.items" :key="item" variant="outline">
										{{ item }}
									</N8nBadge>
									<N8nButton variant="ghost" size="small">
										<template #icon><N8nIcon icon="plus" size="small" /></template>
										Add
									</N8nButton>
								</div>
							</template>
						</N8nSettingsRow>
					</template>
				</N8nSettingsRow>
			</N8nSettingsRowGroup>
		</N8nSettingsSection>

		<N8nText size="small" color="text-light" tag="p" :class="$style.footnote">
			{{
				overrideCount === 0
					? 'Every rule follows the instance. Instance admins set the defaults in Settings.'
					: `${overrideCount} of the instance's rules changed for this project.`
			}}
		</N8nText>
	</div>
</template>

<style lang="scss" module>
.policies {
	display: flex;
	flex-direction: column;
}

.control {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

/* One width for every rule, so the controls line up in a column. */
.select {
	width: 17rem;
}

.chips {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--3xs);
}

.footnote {
	margin-block-start: var(--spacing--lg);
}
</style>

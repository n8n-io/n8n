<script setup lang="ts">
/**
 * Shows what a service account can use and what it owns. Agent accounts and
 * other service accounts use the same view.
 */
import { computed } from 'vue';
import {
	ANY_RESOURCE_ID,
	type ServiceAccountAccessEntry,
	type ServiceAccountAccessResponse,
	type ServiceAccountOwnedResource,
	type ServiceAccountResourceType,
} from '@n8n/api-types';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nSwitch,
	N8nText,
	type IconName,
} from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

import shared from '../styles/agent-panel.module.scss';

const props = withDefaults(
	defineProps<{
		access: ServiceAccountAccessResponse;
		canManage: boolean;
		/** An action is in progress. Actions stay off until it ends. */
		busy?: boolean;
	}>(),
	{ busy: false },
);

const emit = defineEmits<{
	delete: [resource: ServiceAccountOwnedResource];
	move: [resource: ServiceAccountOwnedResource];
	'toggle-full-access': [fullAccess: boolean];
}>();

const i18n = useI18n();

const RESOURCE_TYPE_ORDER: ServiceAccountResourceType[] = [
	'credential',
	'workflow',
	'dataTable',
	'agent',
	'integration',
	'knowledgeCollection',
];

const RESOURCE_TYPE_TITLE_KEYS: Record<ServiceAccountResourceType, BaseTextKey> = {
	credential: 'agents.access.type.credential',
	workflow: 'agents.access.type.workflow',
	dataTable: 'agents.access.type.dataTable',
	agent: 'agents.access.type.agent',
	integration: 'agents.access.type.integration',
	knowledgeCollection: 'agents.access.type.knowledgeCollection',
};

const RESOURCE_TYPE_ICONS: Record<ServiceAccountResourceType, IconName> = {
	credential: 'key-round',
	workflow: 'git-branch',
	dataTable: 'database',
	agent: 'robot',
	integration: 'plug',
	knowledgeCollection: 'book-open',
};

/** A wildcard grant lets the agent reach every resource of its type at run time. */
function isWildcard(entry: ServiceAccountAccessEntry) {
	return entry.resourceId === ANY_RESOURCE_ID;
}

const canUseGroups = computed(() =>
	RESOURCE_TYPE_ORDER.map((type) => ({
		type,
		title: i18n.baseText(RESOURCE_TYPE_TITLE_KEYS[type]),
		entries: props.access.canUse.filter((entry) => entry.resourceType === type),
	})).filter((group) => group.entries.length > 0),
);

/** Turns a config usage key into a label. An unknown key shows as it is. */
function usageLabel(usageKey: string): string {
	const separator = usageKey.indexOf(':');
	const kind = separator === -1 ? usageKey : usageKey.slice(0, separator);
	const value = separator === -1 ? '' : usageKey.slice(separator + 1);
	switch (kind) {
		case 'tool':
			return value || usageKey;
		case 'workflowTool':
			return i18n.baseText('agents.access.usage.workflowTool');
		case 'model':
			return i18n.baseText('agents.access.usage.model');
		case 'mcp':
			return i18n.baseText('agents.access.usage.mcp', { interpolate: { name: value } });
		case 'integration':
			return i18n.baseText('agents.access.usage.integration', { interpolate: { type: value } });
		case 'guardrail':
			return i18n.baseText('agents.access.usage.guardrail');
		case 'hitl':
			return i18n.baseText('agents.access.usage.humanReview');
		case 'knowledge':
			return i18n.baseText('agents.access.usage.knowledge');
		case 'subAgent':
			return i18n.baseText('agents.access.usage.subAgent');
		default:
			return usageKey;
	}
}

function usedByLabel(usedBy: ServiceAccountAccessEntry['usages'][number]['usedBy']) {
	if (usedBy === 'draft') return i18n.baseText('agents.access.usedBy.draft');
	if (usedBy === 'published') return i18n.baseText('agents.access.usedBy.published');
	return null;
}

function sourceLabel(entry: ServiceAccountAccessEntry) {
	if (entry.source === 'share') return i18n.baseText('agents.access.source.share');
	if (entry.source === 'link') return i18n.baseText('agents.access.source.link');
	return null;
}

function entryName(entry: ServiceAccountAccessEntry) {
	if (entry.resourceId === ANY_RESOURCE_ID) {
		return entry.resourceType === 'workflow'
			? i18n.baseText('agents.access.anyWorkflow')
			: i18n.baseText('agents.access.anyDataTable');
	}
	return entry.name ?? i18n.baseText('agents.access.deletedResource');
}

function ownedTypeLabel(resource: ServiceAccountOwnedResource) {
	return i18n.baseText(
		resource.resourceType === 'credential'
			? 'agents.access.resource.credential'
			: 'agents.access.resource.workflow',
	);
}

const personalProjectHint = computed(() =>
	i18n.baseText(
		props.access.personalProjectFullAccess
			? 'agents.access.personalProject.hintOn'
			: 'agents.access.personalProject.hintOff',
	),
);
</script>

<template>
	<div :class="$style.panel" data-testid="service-account-access-panel">
		<N8nCallout
			v-if="!access.enforced"
			theme="info"
			slim
			data-testid="service-account-access-not-enforced"
		>
			{{ i18n.baseText('agents.access.notEnforced') }}
		</N8nCallout>

		<section :class="$style.section" data-testid="service-account-access-can-use">
			<N8nText tag="h3" size="medium" bold>
				{{ i18n.baseText('agents.access.canUse.title') }}
			</N8nText>
			<N8nText
				v-if="canUseGroups.length === 0"
				size="small"
				color="text-light"
				data-testid="service-account-access-can-use-empty"
			>
				{{ i18n.baseText('agents.access.canUse.empty') }}
			</N8nText>
			<div
				v-for="group in canUseGroups"
				:key="group.type"
				:class="$style.group"
				:data-testid="`service-account-access-group-${group.type}`"
			>
				<div :class="$style.groupHeader">
					<N8nIcon :icon="RESOURCE_TYPE_ICONS[group.type]" size="small" color="text-light" />
					<N8nText tag="h4" size="small" color="text-light" bold>{{ group.title }}</N8nText>
					<N8nBadge variant="subtle" :class="$style.count">{{ group.entries.length }}</N8nBadge>
				</div>
				<ul :class="$style.list">
					<li
						v-for="entry in group.entries"
						:key="`${entry.resourceType}:${entry.resourceId}:${entry.source}`"
						:class="[$style.row, { [$style.wildcardRow]: isWildcard(entry) }]"
						data-testid="service-account-access-entry"
					>
						<N8nText
							size="small"
							:color="entry.name === null ? 'text-light' : 'text-dark'"
							:class="$style.name"
							:title="entryName(entry)"
						>
							{{ entryName(entry) }}
						</N8nText>
						<div :class="$style.meta">
							<N8nBadge v-if="entry.access === 'change'" variant="subtle">
								{{ i18n.baseText('agents.access.canEdit') }}
							</N8nBadge>
							<N8nBadge
								v-if="sourceLabel(entry)"
								variant="outline"
								data-testid="service-account-access-source"
							>
								{{ sourceLabel(entry) }}
							</N8nBadge>
							<span
								v-for="usage in entry.usages"
								:key="usage.usageKey"
								:class="$style.usage"
								data-testid="service-account-access-usage"
							>
								<N8nBadge variant="outline">{{ usageLabel(usage.usageKey) }}</N8nBadge>
								<N8nBadge
									v-if="usedByLabel(usage.usedBy)"
									variant="warning"
									data-testid="service-account-access-used-by"
								>
									{{ usedByLabel(usage.usedBy) }}
								</N8nBadge>
							</span>
						</div>
					</li>
				</ul>
			</div>
		</section>

		<section
			v-if="access.owns.length > 0"
			:class="$style.section"
			data-testid="service-account-access-owns"
		>
			<N8nText tag="h3" size="medium" bold>
				{{ i18n.baseText('agents.access.owns.title') }}
			</N8nText>
			<ul :class="$style.list">
				<li
					v-for="resource in access.owns"
					:key="`${resource.resourceType}:${resource.resourceId}`"
					:class="$style.row"
					data-testid="service-account-access-owned"
				>
					<div :class="$style.ownedName">
						<N8nText size="small" color="text-dark" :class="$style.name" :title="resource.name">
							{{ resource.name }}
						</N8nText>
						<N8nBadge variant="outline">{{ ownedTypeLabel(resource) }}</N8nBadge>
					</div>
					<div v-if="canManage" :class="$style.actions">
						<N8nButton
							variant="ghost"
							size="small"
							:disabled="busy"
							data-testid="service-account-access-move"
							@click="emit('move', resource)"
						>
							{{ i18n.baseText('agents.access.owns.move') }}
						</N8nButton>
						<N8nButton
							variant="ghost"
							size="small"
							:disabled="busy"
							data-testid="service-account-access-delete"
							@click="emit('delete', resource)"
						>
							{{ i18n.baseText('agents.access.owns.delete') }}
						</N8nButton>
					</div>
				</li>
			</ul>
		</section>

		<div :class="shared.settingRow" data-testid="service-account-access-personal-project">
			<div :class="shared.settingLabel">
				<N8nText step="sm" bold :class="shared.dataEntryLabel">
					{{ i18n.baseText('agents.access.personalProject.label') }}
				</N8nText>
				<N8nText size="small" :class="shared.dataEntrySubLabel">
					{{ personalProjectHint }}
				</N8nText>
			</div>
			<N8nSwitch
				v-if="canManage"
				:model-value="access.personalProjectFullAccess"
				:disabled="busy"
				:class="shared.settingControl"
				data-testid="service-account-access-full-access-toggle"
				@update:model-value="emit('toggle-full-access', Boolean($event))"
			/>
		</div>
	</div>
</template>

<style module lang="scss">
.panel {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	width: 100%;
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	min-width: 0;
}

.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	padding: var(--spacing--xs) var(--spacing--sm);
	background: var(--background--subtle);
	border: var(--border);
	border-radius: var(--radius);
}

.groupHeader {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.count {
	margin-left: auto;
}

.list {
	display: flex;
	flex-direction: column;
	margin: 0;
	padding: 0;
	list-style: none;
}

.row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
	padding-block: var(--spacing--2xs);
	border-bottom: var(--border);
	min-width: 0;

	&:last-child {
		border-bottom: none;
	}
}

.wildcardRow {
	margin-inline: calc(-1 * var(--spacing--2xs));
	padding-inline: var(--spacing--2xs);
	border-left: var(--spacing--5xs) solid var(--color--warning);
	background: var(--color--warning--tint-2);
	border-radius: var(--radius--sm);
}

.name {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.ownedName {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.meta {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--3xs);
}

.usage {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.actions {
	display: flex;
	gap: var(--spacing--3xs);
}
</style>

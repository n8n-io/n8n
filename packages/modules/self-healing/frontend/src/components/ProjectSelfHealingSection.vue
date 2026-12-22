<script setup lang="ts">
import type { SelfHealingConfigurationDto } from '@n8n/api-types';
import {
	N8nActionDropdown,
	N8nAvatar,
	N8nButton,
	N8nEmptyState,
	N8nEnterpriseReadinessBadge,
	N8nIconButton,
	N8nPreviewBadge,
	N8nSwitch,
	N8nText,
	N8nTimeAgo,
	type ActionDropdownItem,
} from '@n8n/design-system';
import {
	N8nDataTableServer,
	N8nLoading,
	useMessage,
	type TableHeader,
} from '@n8n/design-system/legacy';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import {
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
	SELF_HEALING_CONFIGURATION_VIEW,
	type SelfHealingLocation,
} from '@n8n/frontend-constants/self-healing';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useSelfHealingStore } from '../self-healing.store';
import ProjectMembersIcon from './ProjectMembersIcon.vue';

const props = withDefaults(defineProps<{ projectId: string; variant?: SelfHealingLocation }>(), {
	variant: 'projectSettings',
});
const isPersonalTab = computed(() => props.variant === 'personalTab');
const store = useSelfHealingStore();
const rootStore = useRootStore();
const i18n = useI18n();
const toast = useToast();
const message = useMessage();
const router = useRouter();
const route = useRoute();
const sectionRef = ref<HTMLElement | null>(null);

const loading = ref(false);
const isUpdating = ref(false);
const failed = ref(false);

const configurations = computed(() => store.configurations[props.projectId] ?? []);

const headers = computed<Array<TableHeader<SelfHealingConfigurationDto>>>(() => [
	{
		title: i18n.baseText('selfHealing.config.scope'),
		key: 'scope',
		width: 240,
		disableSort: true,
	},
	...(isPersonalTab.value
		? []
		: [
				{
					title: i18n.baseText('selfHealing.config.peopleToNotify'),
					key: 'reviewerIds' as const,
					width: 200,
					disableSort: true,
				},
			]),
	{
		title: i18n.baseText('selfHealing.config.lastActivity'),
		key: 'lastActivity',
		width: 200,
		disableSort: true,
	},
	{
		title: i18n.baseText('selfHealing.config.active'),
		key: 'enabled',
		width: 110,
		disableSort: true,
	},
	{ title: '', key: 'actions', align: 'end', width: 46, disableSort: true, value: () => undefined },
]);
const configActions = computed<Array<ActionDropdownItem<string>>>(() => [
	{ label: i18n.baseText('generic.edit'), id: 'edit' },
	{ label: i18n.baseText('generic.delete'), id: 'delete', variant: 'destructive' },
]);
const reviewersById = computed(
	() =>
		new Map(store.options[props.projectId]?.reviewers.map((reviewer) => [reviewer.id, reviewer])),
);
const project = computed(() => store.options[props.projectId]?.project);
const projectMembersLabel = computed(() =>
	i18n.baseText('selfHealing.config.projectMembers', {
		interpolate: { project: project.value?.name ?? '' },
	}),
);

const workflowNamesById = computed(
	() =>
		new Map(
			store.options[props.projectId]?.workflows.map((workflow) => [workflow.id, workflow.name]),
		),
);

// Selected-workflow configurations take precedence, so an all-scope one covers only the rest.
const hasSelectedWorkflowConfiguration = computed(() =>
	configurations.value.some(
		({ scope, workflowIds }) => scope === 'selected' && workflowIds.length > 0,
	),
);

function scopeLabel(configuration: SelfHealingConfigurationDto) {
	if (configuration.scope === 'all') {
		return i18n.baseText(
			hasSelectedWorkflowConfiguration.value
				? 'selfHealing.config.allOther'
				: 'selfHealing.config.all',
		);
	}

	const [onlyWorkflowId] = configuration.workflowIds;
	const onlyWorkflowName =
		configuration.workflowIds.length === 1
			? workflowNamesById.value.get(onlyWorkflowId)
			: undefined;
	if (onlyWorkflowName) return onlyWorkflowName;

	return i18n.baseText('selfHealing.config.selectedCount', {
		adjustToNumber: configuration.workflowIds.length,
		interpolate: { count: configuration.workflowIds.length },
	});
}

async function load() {
	loading.value = true;
	failed.value = false;

	try {
		await store.load(props.projectId);
	} catch (error) {
		failed.value = true;
		toast.showError(error, i18n.baseText('selfHealing.config.loadError'));
	} finally {
		loading.value = false;
		if (route.hash === '#self-healing') {
			await nextTick();
			sectionRef.value?.scrollIntoView({ block: 'start' });
		}
	}
}

watch(() => props.projectId, load, { immediate: true });

function edit(id: number | 'new') {
	void router.push({
		name: isPersonalTab.value
			? PERSONAL_SELF_HEALING_CONFIGURATION_VIEW
			: SELF_HEALING_CONFIGURATION_VIEW,
		params: { projectId: props.projectId, configurationId: String(id) },
	});
}

function reviewerName(id: string) {
	const user = reviewersById.value.get(id);
	return user
		? [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email
		: i18n.baseText('selfHealing.config.unavailableReviewer');
}

async function toggle(configuration: SelfHealingConfigurationDto) {
	isUpdating.value = true;

	try {
		await store.setEnabled(props.projectId, configuration.id, !configuration.enabled);
	} catch (error) {
		toast.showError(error, i18n.baseText('selfHealing.config.saveError'));
	} finally {
		isUpdating.value = false;
	}
}

async function remove(configuration: SelfHealingConfigurationDto) {
	const answer = await message.confirm(
		i18n.baseText('selfHealing.config.removeMessage'),
		i18n.baseText('selfHealing.config.removeTitle'),
		{
			confirmButtonText: i18n.baseText('generic.delete'),
			cancelButtonText: i18n.baseText('generic.cancel'),
			type: 'warning',
		},
	);

	if (answer !== 'confirm') {
		return;
	}

	isUpdating.value = true;

	try {
		await store.remove(props.projectId, configuration.id);
	} catch (error) {
		toast.showError(error, i18n.baseText('selfHealing.config.removeError'));
	} finally {
		isUpdating.value = false;
	}
}

async function onAction(configuration: SelfHealingConfigurationDto, action: string) {
	if (action === 'edit') {
		edit(configuration.id);
	} else if (action === 'delete') {
		await remove(configuration);
	}
}
</script>

<template>
	<component
		:is="isPersonalTab ? 'div' : 'fieldset'"
		id="self-healing"
		ref="sectionRef"
		:class="{ [$style.personalTab]: isPersonalTab }"
		data-test-id="project-self-healing"
	>
		<!-- The personal tab shows the Preview badge on the tab itself. -->
		<h3 v-if="!isPersonalTab" :class="$style.heading">
			<label>{{ i18n.baseText('selfHealing.config.heading') }}</label>
			<N8nPreviewBadge size="xsmall" data-test-id="self-healing-preview-badge" />
			<N8nEnterpriseReadinessBadge
				size="xsmall"
				data-test-id="self-healing-enterprise-readiness-badge"
			/>
		</h3>
		<slot v-if="isPersonalTab && loading" name="loading" />
		<N8nButton v-else-if="failed" type="button" variant="outline" @click="load">{{
			i18n.baseText('selfHealing.config.retry')
		}}</N8nButton>
		<N8nLoading
			v-else-if="loading && !configurations.length"
			:class="$style.loadingLine"
			data-test-id="self-healing-config-loading"
		/>
		<N8nEmptyState
			v-else-if="!configurations.length && isPersonalTab"
			:icon="{ type: 'icon', value: 'life-buoy' }"
			:heading="i18n.baseText('selfHealing.config.emptyHeading')"
			:description="i18n.baseText('selfHealing.config.emptyDescription')"
			:button-text="i18n.baseText('selfHealing.config.create')"
			@click:button="edit('new')"
		/>
		<N8nText
			v-else-if="!configurations.length"
			size="small"
			color="text-light"
			:class="$style.empty"
			>{{ i18n.baseText('selfHealing.config.empty') }}</N8nText
		>
		<div v-else :class="$style.table">
			<N8nDataTableServer
				:loading="loading"
				:items-per-page="configurations.length"
				:headers="headers"
				:items="configurations"
				:items-length="configurations.length"
				:page-sizes="[configurations.length + 1]"
			>
				<template #[`item.scope`]="{ item }">
					<N8nText
						size="medium"
						color="text-dark"
						:class="$style.scope"
						:title="scopeLabel(item)"
						data-test-id="self-healing-configuration-row"
						>{{ scopeLabel(item) }}</N8nText
					>
				</template>
				<template #[`item.reviewerIds`]="{ item }">
					<div :class="$style.people">
						<div
							v-if="item.includeAllProjectMembers"
							:class="$style.person"
							data-test-id="self-healing-project-members"
						>
							<ProjectMembersIcon :icon="project?.icon" size="xsmall" />
							<N8nText
								size="medium"
								color="text-dark"
								:class="$style.personName"
								:title="projectMembersLabel"
								>{{ projectMembersLabel }}</N8nText
							>
						</div>
						<div v-for="id in item.reviewerIds" :key="id" :class="$style.person">
							<N8nAvatar
								:first-name="reviewersById.get(id)?.firstName"
								:last-name="reviewersById.get(id)?.lastName"
								size="xsmall"
							/>
							<N8nText
								size="medium"
								color="text-dark"
								:class="$style.personName"
								:title="reviewerName(id)"
								>{{ reviewerName(id) }}</N8nText
							>
						</div>
					</div>
				</template>
				<template #[`item.lastActivity`]="{ item }">
					<N8nText size="medium" :color="item.lastActivity ? 'text-dark' : 'text-light'">
						<N8nTimeAgo
							v-if="item.lastActivity"
							:date="item.lastActivity"
							:locale="rootStore.defaultLocale"
						/>
						<template v-else>{{ i18n.baseText('selfHealing.config.noActivity') }}</template>
					</N8nText>
				</template>
				<template #[`item.enabled`]="{ item }">
					<N8nSwitch
						:model-value="item.enabled"
						:disabled="isUpdating"
						:aria-label="i18n.baseText('selfHealing.config.enabled')"
						data-test-id="self-healing-config-active"
						@update:model-value="toggle(item)"
					/>
				</template>
				<template #[`item.actions`]="{ item }">
					<span data-test-id="self-healing-config-actions">
						<N8nActionDropdown
							:items="configActions"
							placement="bottom"
							:disabled="isUpdating"
							@select="onAction(item, $event)"
						>
							<template #activator>
								<N8nIconButton
									icon="ellipsis-12"
									icon-size="small"
									variant="ghost"
									size="small"
									:disabled="isUpdating"
									:aria-label="i18n.baseText('selfHealing.config.actions')"
								/>
							</template>
						</N8nActionDropdown>
					</span>
				</template>
			</N8nDataTableServer>
		</div>
		<N8nButton
			v-if="!isPersonalTab"
			variant="outline"
			size="large"
			icon="plus"
			type="button"
			data-test-id="self-healing-create"
			@click="edit('new')"
			>{{ i18n.baseText('selfHealing.config.create') }}</N8nButton
		>
		<!-- Settings that need at least one configuration, for example the design preview. -->
		<slot v-if="!failed && configurations.length" name="configured" />
	</component>
</template>

<style module lang="scss">
.personalTab {
	min-width: 0;
}

.heading {
	display: flex;
	/* The label has a bottom margin, so the badges align with its text. */
	align-items: baseline;
	gap: var(--spacing--2xs);
}

.table {
	margin-bottom: var(--spacing--sm);

	:global(.table-scroll) {
		scrollbar-gutter: auto;
	}
}

.people {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	padding: var(--spacing--2xs) 0;
}

.person {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.scope,
.personName {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.empty {
	display: block;
	margin-bottom: var(--spacing--sm);
}

.loadingLine {
	max-width: 50%;
	margin-bottom: var(--spacing--sm);

	:global(.el-skeleton__p) {
		display: block;
		margin-top: 0;
	}
}
</style>

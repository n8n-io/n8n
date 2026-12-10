<script lang="ts" setup>
import { computed, ref } from 'vue';
import type { ServiceAccountOverviewItem, ServiceAccountOverviewResponse } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import type { TableHeader, TableOptions } from '@n8n/design-system/legacy';
import type { ActionDropdownItem } from '@n8n/design-system';
import { N8nActionDropdown, N8nBadge, N8nIcon, N8nText } from '@n8n/design-system';
import { N8nDataTableServer } from '@n8n/design-system/legacy';
import { useRolesStore } from '@n8n/stores/roles.store';
import { formatTimeAgo } from '@/app/utils/formatters/dateFormatter';

const i18n = useI18n();
const rolesStore = useRolesStore();

const props = defineProps<{
	data: ServiceAccountOverviewResponse;
	loading?: boolean;
}>();

const emit = defineEmits<{
	'update:options': [payload: TableOptions];
	'view-access': [item: ServiceAccountOverviewItem];
}>();

const tableOptions = defineModel<TableOptions>('tableOptions', {
	default: () => ({ page: 0, itemsPerPage: 10, sortBy: [] }),
});

const rows = computed(() => props.data.items);

const headers = ref<Array<TableHeader<ServiceAccountOverviewItem>>>([
	{
		title: i18n.baseText('settings.users.serviceAccounts.table.header.name'),
		key: 'name',
		width: 400,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.users.table.header.accountType'),
		key: 'role',
		width: 200,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.users.serviceAccounts.table.header.created'),
		key: 'createdAt',
		disableSort: true,
		value: (row) => formatTimeAgo(row.createdAt),
	},
	{
		title: i18n.baseText('projects.menu.title'),
		key: 'projects',
		disableSort: true,
		value: () => undefined,
	},
	{
		title: '',
		key: 'actions',
		align: 'end',
		width: 46,
		disableSort: true,
		value: () => undefined,
	},
]);

const roleLabels = computed(
	() => new Map(rolesStore.roles.global.map((role) => [role.slug, role.displayName])),
);

const actions: Array<ActionDropdownItem<'view-access'>> = [
	{ id: 'view-access', label: i18n.baseText('settings.users.serviceAccounts.actions.viewAccess') },
];

/** An agent account without a description tells which agent it serves. */
function descriptionOf(item: ServiceAccountOverviewItem) {
	if (item.description) return item.description;
	if (item.agent) {
		return i18n.baseText('settings.users.serviceAccounts.agentDescription', {
			interpolate: { name: item.agent.name },
		});
	}
	return '';
}

/** The home project of an agent, or the team projects a standalone account is a member of. */
function projectsOf(item: ServiceAccountOverviewItem) {
	const projects = item.agent?.project ? [item.agent.project] : item.projects;
	return projects.length > 0
		? projects.map(({ name }) => name).join(', ')
		: i18n.baseText('settings.users.table.row.personalProject');
}
</script>

<template>
	<div>
		<N8nDataTableServer
			v-model:sort-by="tableOptions.sortBy"
			v-model:page="tableOptions.page"
			v-model:items-per-page="tableOptions.itemsPerPage"
			:headers="headers"
			:items="rows"
			:items-length="data.count"
			:page-sizes="[10, 25, 50]"
			:pin-columns="1"
			@update:options="emit('update:options', $event)"
		>
			<template #[`item.name`]="{ item }">
				<div :class="$style.name" data-test-id="service-account-row">
					<span :class="$style.avatar">
						<N8nIcon :icon="item.kind === 'agent' ? 'robot' : 'key-round'" size="medium" />
					</span>
					<div :class="$style.text">
						<div :class="$style.title">
							<N8nText color="text-dark" bold>{{ item.name }}</N8nText>
							<N8nBadge v-if="item.disabled" variant="subtle">
								{{ i18n.baseText('settings.users.serviceAccounts.disabled') }}
							</N8nBadge>
						</div>
						<N8nText
							v-if="descriptionOf(item)"
							size="small"
							color="text-light"
							:class="$style.description"
							:title="descriptionOf(item)"
						>
							{{ descriptionOf(item) }}
						</N8nText>
					</div>
				</div>
			</template>
			<template #[`item.role`]="{ item }">
				<N8nText color="text-dark">{{ roleLabels.get(item.role) ?? item.role }}</N8nText>
			</template>
			<template #[`item.projects`]="{ item }">
				<N8nText color="text-dark">{{ projectsOf(item) }}</N8nText>
			</template>
			<template #[`item.actions`]="{ item }">
				<N8nActionDropdown
					placement="bottom"
					:items="actions"
					data-test-id="service-account-actions"
					@select="emit('view-access', item)"
				/>
			</template>
		</N8nDataTableServer>
	</div>
</template>

<style lang="scss" module>
.name {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	padding: var(--spacing--xs) 0;
	min-width: 0;
}

.avatar {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	width: var(--spacing--xl);
	height: var(--spacing--xl);
	border: var(--border);
	border-radius: 50%;
	color: var(--color--text);
}

.text {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.description {
	display: block;
	max-width: 340px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
</style>

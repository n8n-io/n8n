<script lang="ts" setup>
import { computed } from 'vue';
import dateformat from 'dateformat';
import type { ServiceAccountResponse } from '@n8n/api-types';
import { N8nActionDropdown, N8nBadge, N8nIcon, N8nLink, N8nText } from '@n8n/design-system';
import { N8nDataTableServer } from '@n8n/design-system/legacy';
import type { TableHeader, TableOptions } from '@n8n/design-system/legacy';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import TimeAgo from '@/app/components/TimeAgo.vue';
import { useServiceAccountMenu } from '@/features/settings/users/composables/useServiceAccountActions';
import { useServiceAccountRoles } from '@/features/settings/users/composables/useServiceAccountRoles';
import { SERVICE_ACCOUNT_ROUTE_PARAM } from '@/features/settings/users/users.constants';
import type { ServiceAccountAction } from '@/features/settings/users/users.types';

const props = defineProps<{
	items: ServiceAccountResponse[];
	count: number;
	loading?: boolean;
}>();

const emit = defineEmits<{
	'update:options': [payload: TableOptions];
	action: [account: ServiceAccountResponse, action: ServiceAccountAction];
}>();

const tableOptions = defineModel<TableOptions>('tableOptions', {
	default: () => ({ page: 0, itemsPerPage: 10, sortBy: [] }),
});

const i18n = useI18n();
const { roleLabel } = useServiceAccountRoles();
const { menuItems } = useServiceAccountMenu();

// The list API pages but does not sort, so no column sorts.
const headers = computed<Array<TableHeader<ServiceAccountResponse>>>(() => [
	{
		title: i18n.baseText('settings.serviceAccounts.table.name'),
		key: 'name',
		width: 320,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.serviceAccounts.table.role'),
		key: 'role',
		width: 140,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.serviceAccounts.table.projects'),
		key: 'projects',
		width: 200,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.serviceAccounts.table.lastUsed'),
		key: 'lastUsedAt',
		width: 140,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.serviceAccounts.table.created'),
		key: 'createdAt',
		width: 120,
		disableSort: true,
	},
	// The column holds the menu, not a field, so its value is empty.
	{ title: '', key: 'actions', align: 'end', width: 56, disableSort: true, value: () => undefined },
]);

/** The names of the team projects of an account, as one line. */
function projectNames(account: ServiceAccountResponse): string {
	return account.projects.map(({ name }) => name).join(', ');
}
</script>

<template>
	<N8nDataTableServer
		v-model:page="tableOptions.page"
		v-model:items-per-page="tableOptions.itemsPerPage"
		:sort-by="tableOptions.sortBy"
		:headers="headers"
		:items="props.items"
		:items-length="props.count"
		:loading="props.loading"
		:row-props="{ class: $style.row }"
		data-test-id="service-accounts-table"
		@update:options="emit('update:options', $event)"
		@click:row="
			(_: Event, { item }: { item: ServiceAccountResponse }) => emit('action', item, 'open')
		"
	>
		<template #[`item.name`]="{ item }">
			<div :class="$style.account">
				<span :class="$style.avatar" aria-hidden="true">
					<N8nIcon icon="key-round" color="text-base" />
				</span>
				<div :class="$style.name">
					<div :class="$style.title">
						<!-- A real link, so that the keyboard and Cmd, Ctrl or middle click open the account too. -->
						<N8nLink
							:to="{
								name: VIEWS.SERVICE_ACCOUNT_SETTINGS,
								params: { [SERVICE_ACCOUNT_ROUTE_PARAM]: item.id },
							}"
							theme="text"
							:underline="false"
							data-test-id="service-account-name"
							@click.stop
							>{{ item.name }}</N8nLink
						>
						<N8nBadge
							v-if="item.disabled"
							variant="outline"
							size="small"
							data-test-id="service-account-disabled"
						>
							{{ i18n.baseText('settings.serviceAccounts.status.disabled') }}
						</N8nBadge>
					</div>
					<N8nText v-if="item.description" step="xs" color="text-light" :class="$style.ellipsis">{{
						item.description
					}}</N8nText>
				</div>
			</div>
		</template>
		<template #[`item.role`]="{ item }">
			<N8nText color="text-dark">{{ roleLabel(item.role) }}</N8nText>
		</template>
		<template #[`item.projects`]="{ item }">
			<N8nText
				v-if="item.projects.length"
				color="text-dark"
				:class="$style.ellipsis"
				:title="projectNames(item)"
				data-test-id="service-account-projects"
				>{{ projectNames(item) }}</N8nText
			>
			<N8nText v-else color="text-light" data-test-id="service-account-projects">{{
				i18n.baseText('settings.serviceAccounts.projects.none')
			}}</N8nText>
		</template>
		<template #[`item.lastUsedAt`]="{ item }">
			<N8nText color="text-dark" data-test-id="service-account-last-used">
				<TimeAgo v-if="item.lastUsedAt" :date="item.lastUsedAt" capitalize />
				<template v-else>{{ i18n.baseText('settings.serviceAccounts.lastUsed.never') }}</template>
			</N8nText>
		</template>
		<template #[`item.createdAt`]="{ item }">
			<N8nText color="text-dark">{{ dateformat(item.createdAt, 'd mmm yyyy') }}</N8nText>
		</template>
		<template #[`item.actions`]="{ item }">
			<N8nActionDropdown
				:items="menuItems(item, { withOpen: true })"
				:aria-label="
					i18n.baseText('settings.serviceAccounts.actions.label', {
						interpolate: { name: item.name },
					})
				"
				placement="bottom-end"
				:data-test-id="`service-account-actions-${item.id}`"
				@click.stop
				@select="(action: ServiceAccountAction) => emit('action', item, action)"
			/>
		</template>
	</N8nDataTableServer>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.row {
	cursor: pointer;
}

.account {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	min-width: 0;
	/* The cells have no vertical padding. Without this, a description touches the row border. */
	padding-block: var(--spacing--xs);
}

.avatar {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	width: var(--spacing--xl);
	height: var(--spacing--xl);
	border: var(--border);
	border-radius: 50%;
}

.name {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}

.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.ellipsis {
	@include utils.utils-ellipsis;
}
</style>

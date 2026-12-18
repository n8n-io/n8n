<script lang="ts" setup>
import { computed } from 'vue';
import dateformat from 'dateformat';
import type { ServiceAccountCredentialResponse } from '@n8n/api-types';
import { N8nBadge, N8nButton, N8nText } from '@n8n/design-system';
import { N8nDataTableServer } from '@n8n/design-system/legacy';
import type { TableHeader } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';

type BadgeVariant = 'success' | 'warning' | 'subtle';

const props = defineProps<{
	credentials: ServiceAccountCredentialResponse[];
}>();

const emit = defineEmits<{
	revoke: [credential: ServiceAccountCredentialResponse];
}>();

const i18n = useI18n();

const STATUS_VARIANT: Record<ServiceAccountCredentialResponse['status'], BadgeVariant> = {
	active: 'success',
	expired: 'warning',
	revoked: 'subtle',
};

const STATUS_LABEL = {
	active: 'settings.serviceAccounts.secrets.status.active',
	expired: 'settings.serviceAccounts.secrets.status.expired',
	revoked: 'settings.serviceAccounts.secrets.status.revoked',
} as const satisfies Record<ServiceAccountCredentialResponse['status'], string>;

// The columns add up to 718px, the width of the settings page column, so that the table does
// not scroll sideways. The table shares out any extra width. A long name shows an ellipsis.
const headers = computed<Array<TableHeader<ServiceAccountCredentialResponse>>>(() => [
	{
		title: i18n.baseText('settings.serviceAccounts.secrets.columns.name'),
		key: 'name',
		width: 190,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.serviceAccounts.secrets.columns.status'),
		key: 'status',
		width: 100,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.serviceAccounts.secrets.columns.created'),
		key: 'createdAt',
		width: 110,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.serviceAccounts.secrets.columns.lastUsed'),
		key: 'lastUsedAt',
		width: 120,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.serviceAccounts.secrets.columns.expires'),
		key: 'expiresAt',
		width: 110,
		disableSort: true,
	},
	// The column holds the actions, not a field, so its value is empty.
	{ title: '', key: 'actions', align: 'end', width: 88, disableSort: true, value: () => undefined },
]);

const formatDate = (iso: string) => dateformat(iso, 'd mmm yyyy');

/** The name of the user who created a secret. Empty when n8n created it or the user was deleted. */
function creatorName({ createdBy }: ServiceAccountCredentialResponse): string {
	if (!createdBy) return '';
	return (
		[createdBy.firstName, createdBy.lastName].filter(Boolean).join(' ') || (createdBy.email ?? '')
	);
}
</script>

<template>
	<!-- An account has a few credentials only, so the table shows all of them on one page. -->
	<N8nDataTableServer
		:headers="headers"
		:items="props.credentials"
		:items-length="props.credentials.length"
		:items-per-page="props.credentials.length || 1"
		:page="0"
		:sort-by="[]"
		data-test-id="client-secrets-table"
	>
		<template #[`item.name`]="{ item }">
			<div :class="$style.name">
				<N8nText color="text-dark" bold :class="$style.ellipsis" :title="item.name">{{
					item.name
				}}</N8nText>
				<N8nText v-if="item.revokedAt" step="xs" color="text-light">
					{{ i18n.baseText('settings.serviceAccounts.secrets.status.revoked') }}
					{{ formatDate(item.revokedAt) }}
				</N8nText>
			</div>
		</template>
		<template #[`item.status`]="{ item }">
			<N8nBadge
				:variant="STATUS_VARIANT[item.status]"
				size="small"
				:data-test-id="`client-secret-status-${item.id}`"
			>
				{{ i18n.baseText(STATUS_LABEL[item.status]) }}
			</N8nBadge>
		</template>
		<template #[`item.createdAt`]="{ item }">
			<div :class="$style.cell">
				<N8nText color="text-dark">{{ formatDate(item.createdAt) }}</N8nText>
				<N8nText
					v-if="creatorName(item)"
					step="xs"
					color="text-light"
					:class="$style.ellipsis"
					:data-test-id="`client-secret-created-by-${item.id}`"
					>{{
						i18n.baseText('settings.serviceAccounts.secrets.createdBy', {
							interpolate: { name: creatorName(item) },
						})
					}}</N8nText
				>
			</div>
		</template>
		<template #[`item.lastUsedAt`]="{ item }">
			<div v-if="item.lastUsedAt" :class="$style.cell">
				<N8nText color="text-dark">{{ formatDate(item.lastUsedAt) }}</N8nText>
				<N8nText
					step="xs"
					color="text-light"
					:data-test-id="`client-secret-last-used-time-${item.id}`"
					>{{ dateformat(item.lastUsedAt, 'HH:MM') }}</N8nText
				>
			</div>
			<N8nText v-else color="text-dark">{{
				i18n.baseText('settings.serviceAccounts.secrets.never')
			}}</N8nText>
		</template>
		<template #[`item.expiresAt`]="{ item }">
			<N8nText :color="item.expiresAt ? 'text-dark' : 'text-light'">
				<template v-if="item.expiresAt">{{ formatDate(item.expiresAt) }}</template>
				<template v-else-if="item.revokedAt">—</template>
				<template v-else>{{ i18n.baseText('settings.serviceAccounts.secrets.never') }}</template>
			</N8nText>
		</template>
		<template #[`item.actions`]="{ item }">
			<N8nButton
				v-if="item.status === 'active'"
				variant="ghost"
				size="small"
				:label="i18n.baseText('settings.serviceAccounts.secrets.revoke')"
				:aria-label="
					i18n.baseText('settings.serviceAccounts.secrets.revoke.label', {
						interpolate: { name: item.name },
					})
				"
				:data-test-id="`revoke-client-secret-${item.id}`"
				@click="emit('revoke', item)"
			/>
		</template>
	</N8nDataTableServer>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.name,
.cell {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
	/* The cells have no vertical padding. Two lines would touch the row border without this. */
	padding-block: var(--spacing--xs);
}

.ellipsis {
	@include utils.utils-ellipsis;
}
</style>

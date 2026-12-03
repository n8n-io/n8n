<script setup lang="ts">
import { N8nActionToggle, N8nIcon, N8nIconButton, N8nText } from '@n8n/design-system';
import { N8nDataTableServer, type TableHeader } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import type { PromotionEnvironmentSummary } from '../promotionsSettings.api';
import { promotionDirectionIcon, promotionEnvironmentBranch } from '../promotionsSettings.utils';

defineProps<{
	environments: PromotionEnvironmentSummary[];
	loading: boolean;
	removingId?: string;
}>();

defineSlots<{ empty?: () => unknown }>();

const emit = defineEmits<{
	edit: [environment: PromotionEnvironmentSummary];
	remove: [environment: PromotionEnvironmentSummary];
}>();

const i18n = useI18n();

const headers = computed<Array<TableHeader<PromotionEnvironmentSummary>>>(() => [
	{ title: i18n.baseText('generic.name'), key: 'name', disableSort: true },
	{
		title: i18n.baseText('settings.promotions.projectEnvironments.direction'),
		key: 'direction',
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.promotions.projectEnvironments.table.repository'),
		key: 'remote',
		disableSort: true,
	},
	{ title: i18n.baseText('generic.project'), key: 'projects', disableSort: true },
	{
		title: '',
		key: 'actions',
		align: 'end',
		width: 64,
		disableSort: true,
		value: () => undefined,
	},
]);

const actions = computed(() => [
	{ label: i18n.baseText('generic.edit'), value: 'edit' as const },
	{
		label: i18n.baseText('settings.promotions.environment.remove'),
		value: 'remove' as const,
		destructive: true,
		divided: true,
	},
]);

function onAction(action: 'edit' | 'remove', environment: PromotionEnvironmentSummary) {
	if (action === 'edit') emit('edit', environment);
	else emit('remove', environment);
}
</script>

<template>
	<N8nDataTableServer
		:headers="headers"
		:items="environments"
		:items-length="environments.length"
		:loading="loading"
		:pagination="false"
		item-value="id"
	>
		<template v-if="$slots.empty" #cover>
			<div :class="$style.empty">
				<slot name="empty" />
			</div>
		</template>
		<template #[`item.direction`]="{ item }">
			<div :class="$style.direction">
				<N8nIcon :icon="promotionDirectionIcon[item.direction]" color="text-dark" size="small" />
				<N8nText>
					{{ i18n.baseText(`settings.promotions.projectEnvironments.direction.${item.direction}`) }}
				</N8nText>
			</div>
		</template>
		<template #[`item.remote`]="{ item }">
			<div :class="$style.repository">
				<N8nText :class="$style.ellipsis" :title="item.remote.remoteUrl">
					{{ item.remote.remoteUrl }}
				</N8nText>
				<N8nText :class="$style.ellipsis" size="small" color="text-light">
					{{ promotionEnvironmentBranch(item) }}
				</N8nText>
			</div>
		</template>
		<template #[`item.projects`]="{ item }">
			<N8nText v-if="item.projects.length > 0">
				{{ item.projects.map((project) => project.name).join(', ') }}
			</N8nText>
			<N8nText v-else color="text-light">
				{{ i18n.baseText('settings.promotions.projectEnvironments.notLinked') }}
			</N8nText>
		</template>
		<template #[`item.actions`]="{ item }">
			<N8nActionToggle
				:actions="actions"
				:disabled="removingId === item.id"
				data-test-id="promotion-project-environment-menu"
				@action="onAction($event, item)"
			>
				<N8nIconButton
					variant="ghost"
					icon="ellipsis"
					size="small"
					:disabled="removingId === item.id"
					:aria-label="
						i18n.baseText('settings.promotions.projectEnvironments.table.menu', {
							interpolate: { name: item.name },
						})
					"
				/>
			</N8nActionToggle>
		</template>
	</N8nDataTableServer>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.direction {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.repository {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.ellipsis {
	@include utils.utils-ellipsis;
}

/* The cover cell has no padding or height. Match the height and inset of a row. */
.empty {
	display: flex;
	align-items: center;
	min-height: var(--spacing--2xl);
	padding: 0 var(--spacing--sm);
}
</style>

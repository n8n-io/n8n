<script setup lang="ts">
import {
	N8nActionDropdown,
	N8nButton,
	N8nIcon,
	N8nIconButton,
	N8nText,
	type ActionDropdownItem,
} from '@n8n/design-system';
import { N8nDataTableServer, type TableHeader } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed, type ComponentPublicInstance } from 'vue';

import type {
	PromotionEnvironmentProject,
	PromotionEnvironmentSummary,
} from '../promotionsSettings.api';
import {
	promotionDirectionIcon,
	promotionEnvironmentBranch,
	promotionRepositoryLabel,
} from '../promotionsSettings.utils';

defineProps<{
	environments: PromotionEnvironmentSummary[];
	loading: boolean;
	/** A removal or a link reloads the whole table, so every row waits for it. */
	busy?: boolean;
}>();

defineSlots<{ empty?: () => unknown }>();

const emit = defineEmits<{
	edit: [environment: PromotionEnvironmentSummary];
	remove: [environment: PromotionEnvironmentSummary];
	link: [environment: PromotionEnvironmentSummary];
	unlink: [environment: PromotionEnvironmentSummary, project: PromotionEnvironmentProject];
}>();

const i18n = useI18n();

// The widths are shares of the table width. They sum to less than the narrowest settings page,
// so the menu column never scrolls out of view.
const headers = computed<Array<TableHeader<PromotionEnvironmentSummary>>>(() => [
	{
		title: i18n.baseText('generic.name'),
		key: 'name',
		width: 144,
		disableSort: true,
		resize: false,
	},
	{
		title: i18n.baseText('settings.promotions.projectEnvironments.direction'),
		key: 'direction',
		width: 96,
		disableSort: true,
		resize: false,
	},
	{
		title: i18n.baseText('settings.promotions.projectEnvironments.table.repository'),
		key: 'remote',
		width: 144,
		disableSort: true,
		resize: false,
	},
	{
		title: i18n.baseText('generic.project'),
		key: 'projects',
		width: 144,
		disableSort: true,
		resize: false,
	},
	{
		title: '',
		key: 'actions',
		align: 'end',
		width: 56,
		disableSort: true,
		resize: false,
		value: () => undefined,
	},
]);

const actions = computed<Array<ActionDropdownItem<'edit' | 'remove'>>>(() => [
	{ label: i18n.baseText('generic.edit'), id: 'edit' },
	{
		label: i18n.baseText('settings.promotions.environment.remove'),
		id: 'remove',
		variant: 'destructive',
		divided: true,
	},
]);

const menus = new Map<string, Element>();

function trackMenu(environmentId: string, element: Element | ComponentPublicInstance | null) {
	if (element instanceof Element) menus.set(environmentId, element);
	else menus.delete(environmentId);
}

/** Returns false when the row is gone. */
function focusMenu(environmentId: string): boolean {
	const button = menus.get(environmentId)?.querySelector('button');
	button?.focus();
	return button !== undefined && button !== null;
}

defineExpose({ focusMenu });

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
		<template #[`item.name`]="{ item }">
			<N8nText :title="item.name">{{ item.name }}</N8nText>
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
					{{ promotionRepositoryLabel(item.remote) }}
				</N8nText>
				<N8nText :class="$style.ellipsis" size="small" color="text-light">
					{{ promotionEnvironmentBranch(item) }}
				</N8nText>
			</div>
		</template>
		<template #[`item.projects`]="{ item }">
			<div v-if="item.projects.length > 0">
				<div v-for="project in item.projects" :key="project.id" :class="$style.project">
					<N8nText :class="$style.wrap">{{ project.name }}</N8nText>
					<N8nButton
						:class="$style.unlink"
						variant="outline"
						size="small"
						:disabled="busy"
						:aria-label="
							i18n.baseText('settings.promotions.projectEnvironments.unlink.button.label', {
								interpolate: { project: project.name, environment: item.name },
							})
						"
						data-test-id="promotion-project-environment-unlink"
						@click="emit('unlink', item, project)"
					>
						{{ i18n.baseText('settings.promotions.projectEnvironments.unlink.button') }}
					</N8nButton>
				</div>
			</div>
			<N8nButton
				v-else-if="item.direction === 'promote'"
				variant="outline"
				size="small"
				:disabled="busy"
				:aria-label="
					i18n.baseText('settings.promotions.projectEnvironments.link.button.label', {
						interpolate: { name: item.name },
					})
				"
				data-test-id="promotion-project-environment-link"
				@click="emit('link', item)"
			>
				{{ i18n.baseText('settings.promotions.projectEnvironments.link.button') }}
			</N8nButton>
			<N8nText v-else color="text-light">
				{{ i18n.baseText('settings.promotions.projectEnvironments.notLinked') }}
			</N8nText>
		</template>
		<template #[`item.actions`]="{ item }">
			<span
				:ref="(element) => trackMenu(item.id, element)"
				data-test-id="promotion-project-environment-menu"
			>
				<N8nActionDropdown
					:items="actions"
					:disabled="busy"
					placement="bottom-end"
					@select="onAction($event, item)"
				>
					<template #activator>
						<N8nIconButton
							variant="ghost"
							icon="ellipsis"
							size="small"
							:disabled="busy"
							:aria-label="
								i18n.baseText('settings.promotions.projectEnvironments.table.menu', {
									interpolate: { name: item.name },
								})
							"
						/>
					</template>
				</N8nActionDropdown>
			</span>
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

/* The cells truncate by default. All linked project names must show. A word breaks only when it
   is wider than the column. */
.wrap {
	display: block;
	min-width: 0;
	padding-block: var(--spacing--2xs);
	white-space: normal;
	overflow-wrap: break-word;
}

/* A long name takes the whole line and the Unlink button moves below it. */
.project {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	column-gap: var(--spacing--2xs);
}

.project > .wrap {
	flex: 1 1 auto;
}

.unlink {
	flex-shrink: 0;
	margin-inline-start: auto;
}

/* The cover cell has no padding or height. Match the height and inset of a row. */
.empty {
	display: flex;
	align-items: center;
	min-height: var(--spacing--2xl);
	padding: 0 var(--spacing--sm);
}
</style>

<script setup lang="ts">
import {
	N8nActionDropdown,
	N8nIcon,
	N8nIconButton,
	N8nInfoTip,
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
import PromotionProjectPicker, { type PromotionProjectPage } from './PromotionProjectPicker.vue';
import {
	promotionDirectionIcon,
	promotionEnvironmentBranch,
	promotionRepositoryLabel,
} from '../promotionsSettings.utils';

defineProps<{
	environments: PromotionEnvironmentSummary[];
	loading: boolean;
	/** A change reloads the whole table, so every row waits for it. */
	busy?: boolean;
	fetchProjects: (
		environment: PromotionEnvironmentSummary,
		search: string,
		skip: number,
	) => Promise<PromotionProjectPage>;
}>();

defineSlots<{ empty?: () => unknown }>();

const emit = defineEmits<{
	edit: [environment: PromotionEnvironmentSummary];
	remove: [environment: PromotionEnvironmentSummary];
	change: [
		environment: PromotionEnvironmentSummary,
		project: PromotionEnvironmentProject | undefined,
	];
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
		width: 128,
		disableSort: true,
		resize: false,
	},
	{
		title: i18n.baseText('settings.promotions.projectEnvironments.table.branch'),
		key: 'branch',
		width: 96,
		disableSort: true,
		resize: false,
		value: () => undefined,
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

type RowAction = 'edit' | 'remove';

const actions = computed<Array<ActionDropdownItem<RowAction>>>(() => [
	{
		label: i18n.baseText('settings.promotions.projectEnvironments.menu.editEnvironment'),
		id: 'edit',
	},
	{
		label: i18n.baseText('settings.promotions.projectEnvironments.menu.removeEnvironment'),
		id: 'remove',
		variant: 'destructive',
		divided: true,
	},
]);

const menus = new Map<string, Element>();
const pickers = new Map<string, Element>();

function track(
	elements: Map<string, Element>,
	environmentId: string,
	element: Element | ComponentPublicInstance | null,
) {
	if (element instanceof Element) elements.set(environmentId, element);
	else elements.delete(environmentId);
}

function focusIn(elements: Map<string, Element>, environmentId: string): boolean {
	const button = elements.get(environmentId)?.querySelector('button');
	button?.focus();
	return !!button;
}

const focusMenuIfPresent = (environmentId: string) => focusIn(menus, environmentId);
const focusPickerIfPresent = (environmentId: string) => focusIn(pickers, environmentId);

defineExpose({ focusMenuIfPresent, focusPickerIfPresent });

function onAction(action: RowAction, environment: PromotionEnvironmentSummary) {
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
		<template #[`header.direction`]>
			<span :class="$style.direction">
				{{ i18n.baseText('settings.promotions.projectEnvironments.direction') }}
				<N8nInfoTip type="tooltip" tooltip-placement="top" data-test-id="promotion-direction-info">
					<span :class="$style.directionHint">
						{{ i18n.baseText('settings.promotions.projectEnvironments.direction.hint.promote') }}
					</span>
					<span :class="$style.directionHint">
						{{ i18n.baseText('settings.promotions.projectEnvironments.direction.hint.apply') }}
					</span>
				</N8nInfoTip>
			</span>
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
			<N8nText :class="$style.ellipsis" :title="item.remote.remoteUrl">
				{{ promotionRepositoryLabel(item.remote) }}
			</N8nText>
		</template>
		<template #[`item.branch`]="{ item }">
			<N8nText :class="$style.ellipsis" :title="promotionEnvironmentBranch(item)">
				{{ promotionEnvironmentBranch(item) }}
			</N8nText>
		</template>
		<template #[`item.projects`]="{ item }">
			<div v-if="item.projects.length > 1">
				<N8nText v-for="project in item.projects" :key="project.id" :class="$style.wrap">
					{{ project.name }}
				</N8nText>
			</div>
			<span v-else :ref="(element) => track(pickers, item.id, element)" :class="$style.picker">
				<PromotionProjectPicker
					:environment-name="item.name"
					:project="item.projects[0]"
					:fetch-page="(search, skip) => fetchProjects(item, search, skip)"
					:disabled="busy"
					@select="emit('change', item, $event)"
				/>
			</span>
		</template>
		<template #[`item.actions`]="{ item }">
			<span
				:ref="(element) => track(menus, item.id, element)"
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

/* One line for each direction in the header tooltip. */
.directionHint {
	display: block;

	& + & {
		margin-top: var(--spacing--2xs);
	}
}

.repository {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.ellipsis {
	display: block;
	min-width: 0;
	@include utils.utils-ellipsis;
}

.wrap {
	display: block;
	min-width: 0;
	padding-block: var(--spacing--2xs);
	white-space: normal;
	overflow-wrap: break-word;
}

/* The picker trigger can shrink below its text, so long project names end in an ellipsis. */
.picker {
	display: flex;
	min-width: 0;
}

/* The cover cell has no padding or height. Match the height and inset of a row. */
.empty {
	display: flex;
	align-items: center;
	min-height: var(--spacing--2xl);
	padding: 0 var(--spacing--sm);
}
</style>

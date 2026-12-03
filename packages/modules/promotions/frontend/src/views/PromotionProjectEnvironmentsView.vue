<script setup lang="ts">
import { promotionDirectionSchema, type PromotionDirection } from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nInput,
	N8nSelect2,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nText,
	type DropdownMenuExposed,
	type SelectValue,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, onMounted, ref, useTemplateRef } from 'vue';
import { useRouter } from 'vue-router';

import PromotionProjectEnvironmentsTable from '../components/PromotionProjectEnvironmentsTable.vue';
import { usePromotionEnvironmentRemoval } from '../composables/usePromotionEnvironmentRemoval';
import {
	PROMOTIONS_PROJECT_ENVIRONMENT_ADD_VIEW,
	PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
	PROMOTIONS_SETTINGS_VIEW,
} from '../promotions.constants';
import {
	fetchPromotionEnvironments,
	type PromotionEnvironmentSummary,
} from '../promotionsSettings.api';

const i18n = useI18n();
const toast = useToast();
const router = useRouter();
const rootStore = useRootStore();
const documentTitle = useDocumentTitle({
	releaseChannel: useSettingsStore().settings.releaseChannel,
});
const { removeEnvironment } = usePromotionEnvironmentRemoval();
const addMenu = useTemplateRef<DropdownMenuExposed>('addMenu');

const environments = ref<PromotionEnvironmentSummary[]>([]);
const isLoading = ref(true);
const loadError = ref(false);
const removingId = ref<string>();
const search = ref('');
const direction = ref<PromotionDirection>();

const directionItems = computed(() =>
	promotionDirectionSchema.options.map((value) => ({
		value,
		label: i18n.baseText(`settings.promotions.projectEnvironments.direction.${value}`),
	})),
);
const addItems = computed(() =>
	directionItems.value.map(({ value, label }) => ({ id: value, label })),
);

const rows = computed(() => {
	const term = search.value.trim().toLowerCase();
	return environments.value.filter(
		(environment) =>
			(!direction.value || environment.direction === direction.value) &&
			[environment.name, ...environment.projects.map((project) => project.name)].some((text) =>
				text.toLowerCase().includes(term),
			),
	);
});

async function load() {
	try {
		environments.value = await fetchPromotionEnvironments(rootStore.publicApiContext, {
			scope: 'projects',
		});
		loadError.value = false;
	} catch (error) {
		loadError.value = true;
		toast.showError(error, i18n.baseText('settings.promotions.environments.error.title'));
	} finally {
		isLoading.value = false;
	}
}

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.promotions.projectEnvironments.title'));
	await load();
});

function onDirection(value: SelectValue | undefined) {
	direction.value = promotionDirectionSchema.safeParse(value).data;
}

function add(value: PromotionDirection) {
	void router.push({ name: PROMOTIONS_PROJECT_ENVIRONMENT_ADD_VIEW, params: { direction: value } });
}

function edit(environment: PromotionEnvironmentSummary) {
	void router.push({
		name: PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
		params: { environmentId: environment.id },
	});
}

async function remove(environment: PromotionEnvironmentSummary) {
	const removed = await removeEnvironment(environment, () => (removingId.value = environment.id));
	if (!removed) {
		removingId.value = undefined;
		return;
	}
	await load();
	removingId.value = undefined;
	toast.showMessage({
		title: i18n.baseText('settings.promotions.environment.toast.removed', {
			interpolate: { name: environment.name },
		}),
		type: 'success',
	});
	await nextTick();
	addMenu.value?.focusTrigger();
}
</script>

<template>
	<N8nSettingsLayout
		:class="$style.layout"
		full-width
		show-back
		:back-label="i18n.baseText('settings.promotions.environment.back')"
		data-test-id="promotion-project-environments-view"
		@back="router.push({ name: PROMOTIONS_SETTINGS_VIEW })"
	>
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.promotions.projectEnvironments.title')"
			:description="i18n.baseText('settings.promotions.projectEnvironments.page.description')"
			:show-docs-link="false"
		/>

		<div :class="$style.toolbar">
			<N8nInput
				v-model="search"
				:class="$style.search"
				:placeholder="i18n.baseText('settings.promotions.projectEnvironments.page.search')"
				:aria-label="i18n.baseText('settings.promotions.projectEnvironments.page.search')"
				clearable
				data-test-id="promotion-project-environments-search"
			>
				<template #prefix>
					<N8nIcon icon="search" />
				</template>
			</N8nInput>
			<N8nSelect2
				:class="$style.filter"
				:model-value="direction"
				:items="directionItems"
				size="medium"
				clearable
				:placeholder="i18n.baseText('settings.promotions.projectEnvironments.filter.all')"
				:aria-label="i18n.baseText('settings.promotions.projectEnvironments.direction')"
				data-test-id="promotion-project-environments-direction-filter"
				@update:model-value="onDirection"
			/>
			<div :class="$style.add">
				<N8nDropdownMenu
					ref="addMenu"
					:items="addItems"
					placement="bottom-end"
					data-test-id="promotion-project-environments-add"
					@select="add"
				>
					<template #trigger>
						<N8nButton icon="plus">
							{{ i18n.baseText('settings.promotions.projectEnvironments.page.add') }}
						</N8nButton>
					</template>
				</N8nDropdownMenu>
			</div>
		</div>

		<N8nText
			v-if="loadError"
			color="text-light"
			data-test-id="promotion-project-environments-load-error"
		>
			{{ i18n.baseText('settings.promotions.environments.error.title') }}
		</N8nText>
		<PromotionProjectEnvironmentsTable
			v-else
			:environments="rows"
			:loading="isLoading"
			:removing-id="removingId"
			@edit="edit"
			@remove="remove"
		>
			<template v-if="!isLoading && rows.length === 0" #empty>
				<N8nText color="text-light" data-test-id="promotion-project-environments-empty">
					{{
						i18n.baseText(
							environments.length === 0
								? 'settings.promotions.projectEnvironments.empty'
								: 'settings.promotions.projectEnvironments.noMatch',
						)
					}}
				</N8nText>
			</template>
		</PromotionProjectEnvironmentsTable>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
@use '../settings-subpage';

.layout.layout {
	@include settings-subpage.full-width;
}

.layout {
	@include settings-subpage.layout;
}

.toolbar {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	width: 100%;
	min-width: 0;
}

/* Same width as the other settings search fields. No width token exists for it. */
.search {
	flex: 1 1 auto;
	min-width: 0;
	max-width: 20rem;
}

/* The select trigger is full width by default. Hug the label instead. */
.filter.filter {
	width: fit-content;
}

.add {
	margin-inline-start: auto;
}
</style>

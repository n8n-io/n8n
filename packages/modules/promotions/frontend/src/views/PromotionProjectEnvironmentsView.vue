<script setup lang="ts">
import { promotionDirectionSchema, type PromotionDirection } from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nActionDropdown,
	N8nBadge,
	N8nButton,
	N8nIcon,
	N8nInput,
	N8nInputLabel,
	N8nLink,
	N8nPopover,
	N8nSelect2,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nText,
	N8nTooltip,
	type SelectValue,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, onMounted, ref, useTemplateRef } from 'vue';
import { useRouter } from 'vue-router';

import PromotionEnvironmentRemoveDialog from '../components/PromotionEnvironmentRemoveDialog.vue';
import PromotionProjectEnvironmentsTable from '../components/PromotionProjectEnvironmentsTable.vue';
import PromotionProjectLinkDialog from '../components/PromotionProjectLinkDialog.vue';
import PromotionProjectUnlinkDialog from '../components/PromotionProjectUnlinkDialog.vue';
import {
	PROMOTIONS_PROJECT_ENVIRONMENT_ADD_VIEW,
	PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
	PROMOTIONS_SETTINGS_VIEW,
} from '../promotions.constants';
import {
	fetchPromotionEnvironments,
	type PromotionEnvironmentProject,
	type PromotionEnvironmentSummary,
} from '../promotionsSettings.api';

const i18n = useI18n();
const toast = useToast();
const router = useRouter();
const rootStore = useRootStore();
const documentTitle = useDocumentTitle({
	releaseChannel: useSettingsStore().settings.releaseChannel,
});
const addButton = useTemplateRef<{ $el?: HTMLElement }>('addButton');
const table = useTemplateRef<InstanceType<typeof PromotionProjectEnvironmentsTable>>('table');

const environments = ref<PromotionEnvironmentSummary[]>([]);
const isLoading = ref(true);
const loadError = ref(false);
const removing = ref(false);
const reloading = ref(false);
const linking = ref<PromotionEnvironmentSummary>();
const unlinking = ref<{
	environment: PromotionEnvironmentSummary;
	project: PromotionEnvironmentProject;
}>();
const removal = ref<PromotionEnvironmentSummary>();
let linkTrigger: Element | null = null;
/** The row that opened the dialog. */
let triggerEnvironmentId: string | undefined;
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

const promoteProjectIds = computed(() =>
	environments.value
		.filter((environment) => environment.direction === 'promote')
		.flatMap((environment) => environment.projects.map((project) => project.id)),
);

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

async function reloadEnvironments() {
	reloading.value = true;
	await load();
	reloading.value = false;
}

async function focusAddButton() {
	await nextTick();
	addButton.value?.$el?.focus();
}

async function focusRowMenu() {
	await nextTick();
	if (!triggerEnvironmentId || !table.value?.focusMenu(triggerEnvironmentId))
		await focusAddButton();
}

function openLinkDialog(environment: PromotionEnvironmentSummary) {
	linkTrigger = document.activeElement;
	triggerEnvironmentId = environment.id;
	linking.value = environment;
}

// The dialog restores focus while the reload still disables the Add project button, so focus it
// again. If another admin adds a project, the button is gone, so focus the row menu.
async function onOutdated() {
	const trigger = linkTrigger;
	await reloadEnvironments();
	await nextTick();
	if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
	else await focusRowMenu();
}

async function onLinked(project: { name: string }) {
	const environment = linking.value;
	linking.value = undefined;
	await reloadEnvironments();
	toast.showMessage({
		title: i18n.baseText('settings.promotions.projectEnvironments.addProject.toast.added'),
		message: environment
			? i18n.baseText(
					environment.direction === 'promote'
						? 'settings.promotions.projectEnvironments.addProject.toast.added.promote'
						: 'settings.promotions.projectEnvironments.addProject.toast.added.apply',
					{ interpolate: { project: project.name, environment: environment.name } },
				)
			: undefined,
		type: 'success',
	});
	await focusRowMenu();
}

function openUnlinkDialog(
	environment: PromotionEnvironmentSummary,
	project: PromotionEnvironmentProject,
) {
	triggerEnvironmentId = environment.id;
	unlinking.value = { environment, project };
}

async function onUnlinked() {
	const current = unlinking.value;
	unlinking.value = undefined;
	await reloadEnvironments();
	toast.showMessage({
		title: i18n.baseText('settings.promotions.projectEnvironments.removeProject.toast.removed'),
		message: current ? usesDefaultMessage(current.environment, current.project.name) : undefined,
		type: 'success',
	});
	await focusRowMenu();
}

function usesDefaultMessage(environment: PromotionEnvironmentSummary, project: string) {
	return i18n.baseText(
		environment.direction === 'promote'
			? 'settings.promotions.projectEnvironments.toast.usesDefault.promote'
			: 'settings.promotions.projectEnvironments.toast.usesDefault.apply',
		{ interpolate: { project } },
	);
}

function openRemoveDialog(environment: PromotionEnvironmentSummary) {
	triggerEnvironmentId = environment.id;
	removal.value = environment;
}

// The menu item that opened the dialog closed with its menu, so focus the menu button instead.
async function onRemoveDialogCloseAutoFocus(event: Event) {
	event.preventDefault();
	if (triggerEnvironmentId) await focusRowMenu();
}

async function onRemoveDialogOutdated() {
	await reloadEnvironments();
	await focusRowMenu();
}

async function onRemoved() {
	const environment = removal.value;
	removal.value = undefined;
	triggerEnvironmentId = undefined;
	if (!environment) return;
	removing.value = true;
	await load();
	removing.value = false;
	toast.showMessage({
		title: i18n.baseText('settings.promotions.environment.toast.removed'),
		message: environment.projects.length
			? usesDefaultMessage(environment, environment.projects.map(({ name }) => name).join(', '))
			: undefined,
		type: 'success',
	});
	await focusAddButton();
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
			<N8nPopover width="calc(var(--spacing--5xl) + var(--spacing--2xl))" align="end">
				<template #trigger>
					<N8nTooltip :content="i18n.baseText('forms.resourceFiltersDropdown.filters')" as-child>
						<N8nButton
							:class="$style.trigger"
							variant="outline"
							icon="funnel"
							:icon-only="!direction"
							:aria-label="i18n.baseText('forms.resourceFiltersDropdown.filters')"
							data-test-id="promotion-project-environments-filters-trigger"
						>
							<template v-if="direction">
								<N8nBadge
									variant="primary"
									data-test-id="promotion-project-environments-filters-count"
								>
									1
								</N8nBadge>
								<span>{{ i18n.baseText('forms.resourceFiltersDropdown.filters') }}</span>
							</template>
						</N8nButton>
					</N8nTooltip>
				</template>
				<template #content>
					<div :class="$style.filters">
						<N8nInputLabel
							:label="i18n.baseText('settings.promotions.projectEnvironments.direction')"
							:bold="false"
							size="small"
							color="text-base"
							class="mb-3xs"
						/>
						<N8nSelect2
							:model-value="direction"
							:items="directionItems"
							size="large"
							clearable
							:placeholder="i18n.baseText('settings.promotions.projectEnvironments.filter.all')"
							:aria-label="i18n.baseText('settings.promotions.projectEnvironments.direction')"
							data-test-id="promotion-project-environments-direction-filter"
							@update:model-value="onDirection"
						/>
						<div v-if="direction" class="mt-s">
							<N8nLink
								data-test-id="promotion-project-environments-filters-reset"
								@click="direction = undefined"
							>
								{{ i18n.baseText('forms.resourceFiltersDropdown.reset') }}
							</N8nLink>
						</div>
					</div>
				</template>
			</N8nPopover>
			<div :class="$style.spacer" />
			<N8nActionDropdown
				:items="addItems"
				placement="bottom-end"
				data-test-id="promotion-project-environments-add"
				@select="add"
			>
				<template #activator>
					<N8nButton ref="addButton" data-test-id="promotion-project-environments-add-button">
						{{ i18n.baseText('settings.promotions.projectEnvironments.page.add') }}
						<N8nIcon icon="chevron-down" size="small" />
					</N8nButton>
				</template>
			</N8nActionDropdown>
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
			ref="table"
			:environments="rows"
			:loading="isLoading"
			:busy="removing || reloading"
			@edit="edit"
			@remove="openRemoveDialog"
			@link="openLinkDialog"
			@unlink="openUnlinkDialog"
		>
			<template v-if="!isLoading && rows.length === 0" #empty>
				<div
					v-if="environments.length === 0"
					:class="$style.empty"
					data-test-id="promotion-project-environments-empty"
				>
					<N8nText tag="h2" step="md" bold>
						{{ i18n.baseText('settings.promotions.projectEnvironments.empty') }}
					</N8nText>
					<N8nText color="text-light">
						{{ i18n.baseText('settings.promotions.projectEnvironments.empty.description') }}
					</N8nText>
					<N8nActionDropdown
						:items="addItems"
						placement="bottom"
						data-test-id="promotion-project-environments-empty-add"
						@select="add"
					>
						<template #activator>
							<N8nButton data-test-id="promotion-project-environments-empty-add-button">
								{{ i18n.baseText('settings.promotions.projectEnvironments.page.add') }}
								<N8nIcon icon="chevron-down" size="small" />
							</N8nButton>
						</template>
					</N8nActionDropdown>
				</div>
				<N8nText v-else color="text-light" data-test-id="promotion-project-environments-no-match">
					{{ i18n.baseText('settings.promotions.projectEnvironments.noMatch') }}
				</N8nText>
			</template>
		</PromotionProjectEnvironmentsTable>
		<PromotionProjectLinkDialog
			v-if="linking"
			open
			:environment-id="linking.id"
			:environment-name="linking.name"
			:linked-project-ids="promoteProjectIds"
			@update:open="linking = undefined"
			@linked="onLinked"
			@outdated="onOutdated"
		/>
		<PromotionProjectUnlinkDialog
			v-if="unlinking"
			open
			:environment="unlinking.environment"
			:project="unlinking.project"
			@update:open="unlinking = undefined"
			@unlinked="onUnlinked"
			@outdated="onRemoveDialogOutdated"
			@close-auto-focus="onRemoveDialogCloseAutoFocus"
		/>
		<PromotionEnvironmentRemoveDialog
			v-if="removal"
			open
			:environment="removal"
			@update:open="removal = undefined"
			@removed="onRemoved"
			@outdated="onRemoveDialogOutdated"
			@close-auto-focus="onRemoveDialogCloseAutoFocus"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
@use '../settings-subpage';

.layout.layout {
	@include settings-subpage.full-width;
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

.spacer {
	flex: 1;
}

// The popover scroll area clips its content, so the padding stays inside it for the focus rings.
.filters {
	padding: var(--spacing--sm);
}

.trigger[data-state='open'] {
	background-color: var(--button--color--background-active);
}

/* flex: 1 fills the table's cover row, so the block centers. */
.empty {
	display: flex;
	flex: 1;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--xs);
	padding: var(--spacing--2xl) var(--spacing--md);
	text-align: center;
}
</style>

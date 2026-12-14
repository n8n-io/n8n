<script setup lang="ts">
import {
	promotionDirectionSchema,
	type PromotionDirection,
	type PromotionMissingProject,
	type PromotionPackageProjectListPublicDto,
} from '@n8n/api-types';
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
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef } from 'vue';
import { useRouter } from 'vue-router';

import PromotionMissingProjectsDialog from '../components/PromotionMissingProjectsDialog.vue';
import PromotionProjectEnvironmentsTable from '../components/PromotionProjectEnvironmentsTable.vue';
import PromotionProjectLinkDialog from '../components/PromotionProjectLinkDialog.vue';
import { usePromotionEnvironmentRemoval } from '../composables/usePromotionEnvironmentRemoval';
import {
	PROMOTIONS_PROJECT_ENVIRONMENT_ADD_VIEW,
	PROMOTIONS_PROJECT_ENVIRONMENT_EDIT_VIEW,
	PROMOTIONS_SETTINGS_VIEW,
} from '../promotions.constants';
import {
	fetchPromotionEnvironments,
	fetchPromotionPackageProjects,
	linkProjectToPromotionEnvironment,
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
const addButton = useTemplateRef<{ $el?: HTMLElement }>('addButton');

const environments = ref<PromotionEnvironmentSummary[]>([]);
const isLoading = ref(true);
const loadError = ref(false);
const removing = ref(false);
const reloading = ref(false);
const linking = ref<PromotionEnvironmentSummary>();
let linkTrigger: Element | null = null;
const applyLinkingId = ref<string>();
const missingDialogOpen = ref(false);
const pendingLink = shallowRef<{
	environment: PromotionEnvironmentSummary;
	project: PromotionMissingProject;
}>();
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

const busy = computed(
	() => removing.value || reloading.value || applyLinkingId.value !== undefined,
);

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

async function openLinkDialog(environment: PromotionEnvironmentSummary) {
	if (environment.direction === 'promote') {
		linkTrigger = document.activeElement;
		linking.value = environment;
		return;
	}
	if (applyLinkingId.value !== undefined) return;
	linkTrigger = document.activeElement;
	applyLinkingId.value = environment.id;
	let projects: PromotionPackageProjectListPublicDto['data'];
	try {
		({ data: projects } = await fetchPromotionPackageProjects(
			rootStore.publicApiContext,
			environment.id,
		));
	} catch (error) {
		await onApplyLinkFailed(error);
		return;
	}
	if (projects.length !== 1) {
		const message = i18n.baseText(
			projects.length
				? 'settings.promotions.projectEnvironments.addProject.error.severalProjects'
				: 'settings.promotions.projectEnvironments.addProject.error.noProject',
		);
		await onApplyLinkFailed(new Error(message));
		return;
	}
	const [{ missing, ...project }] = projects;
	if (!missing) {
		await linkApply(environment, project);
		return;
	}
	pendingLink.value = { environment, project };
	applyLinkingId.value = undefined;
	missingDialogOpen.value = true;
}

async function linkApply(
	environment: PromotionEnvironmentSummary,
	project: PromotionMissingProject,
) {
	try {
		await linkProjectToPromotionEnvironment(rootStore.publicApiContext, environment.id, project.id);
	} catch (error) {
		await reloadEnvironments();
		await onApplyLinkFailed(error);
		return;
	}
	await afterLink(environment, project);
	applyLinkingId.value = undefined;
}

async function onApplyLinkFailed(error: unknown) {
	toast.showError(
		error,
		i18n.baseText('settings.promotions.projectEnvironments.addProject.toast.error'),
	);
	applyLinkingId.value = undefined;
	await focusLinkTrigger();
}

async function focusLinkTrigger() {
	await nextTick();
	if (linkTrigger instanceof HTMLElement && linkTrigger.isConnected) linkTrigger.focus();
	else await focusAddButton();
}

// The dialog emits `changed` right after it closes, so wait a tick before focus goes back.
async function onMissingDialogOpen(open: boolean) {
	missingDialogOpen.value = open;
	if (open) return;
	await nextTick();
	if (applyLinkingId.value !== undefined) return;
	pendingLink.value = undefined;
	await focusLinkTrigger();
}

async function linkPending() {
	const pending = pendingLink.value;
	if (!pending) return;
	pendingLink.value = undefined;
	applyLinkingId.value = pending.environment.id;
	await linkApply(pending.environment, pending.project);
}

// The dialog restores focus while the reload still disables the Link button, so focus it again.
async function onOutdated() {
	await reloadEnvironments();
	await focusLinkTrigger();
}

async function onLinked(project: { name: string }) {
	const environment = linking.value;
	linking.value = undefined;
	await afterLink(environment, project);
}

async function afterLink(
	environment: PromotionEnvironmentSummary | undefined,
	project: { name: string },
) {
	await reloadEnvironments();
	const name =
		environments.value.find(({ id }) => id === environment?.id)?.projects[0]?.name ?? project.name;
	toast.showMessage({
		title: i18n.baseText('settings.promotions.projectEnvironments.link.toast.linked', {
			interpolate: { project: name, environment: environment?.name ?? '' },
		}),
		type: 'success',
	});
	await focusAddButton();
}

async function remove(environment: PromotionEnvironmentSummary) {
	const removed = await removeEnvironment(environment, () => (removing.value = true));
	if (!removed) {
		removing.value = false;
		return;
	}
	await load();
	removing.value = false;
	toast.showMessage({
		title: i18n.baseText('settings.promotions.environment.toast.removed', {
			interpolate: { name: environment.name },
		}),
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
			:environments="rows"
			:loading="isLoading"
			:busy="busy"
			:linking-id="applyLinkingId"
			@edit="edit"
			@remove="remove"
			@link="openLinkDialog"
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
		<PromotionMissingProjectsDialog
			v-if="missingDialogOpen && pendingLink"
			open
			:environment-name="pendingLink.environment.name"
			:projects="[pendingLink.project]"
			preselected
			@update:open="onMissingDialogOpen"
			@changed="linkPending"
		/>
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

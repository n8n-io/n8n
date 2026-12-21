<script setup lang="ts">
import {
	promotionDirectionSchema,
	type PromotionDirection,
	type PromotionMissingProject,
	type PromotionApplyPackageProjectListPublicDto,
} from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nActionDropdown,
	N8nBadge,
	N8nButton,
	N8nEmptyState,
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

import PromotionEnvironmentRemoveDialog from '../components/PromotionEnvironmentRemoveDialog.vue';
import PromotionMissingProjectsDialog from '../components/PromotionMissingProjectsDialog.vue';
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
	fetchPromotionApplyPackageProjects,
	linkProjectToPromotionEnvironment,
	type PromotionEnvironmentSummary,
} from '../promotionsSettings.api';
import {
	promotionDirectionIcon,
	promotionEnvironmentBranch,
	promotionRepositoryLabel,
} from '../promotionsSettings.utils';

const i18n = useI18n();
const toast = useToast();
const router = useRouter();
const rootStore = useRootStore();
const documentTitle = useDocumentTitle({
	releaseChannel: useSettingsStore().settings.releaseChannel,
});
const addButton = useTemplateRef<{ $el?: HTMLElement }>('addButton');
const emptyAddButton = useTemplateRef<{ $el?: HTMLElement }>('emptyAddButton');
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
let dialogTriggerEnvironmentId: string | undefined;
const applyLinkingId = ref<string>();
const missingDialogOpen = ref(false);
const pendingLink = shallowRef<{
	environment: PromotionEnvironmentSummary;
	project: PromotionMissingProject;
}>();
const search = ref('');
const direction = ref<PromotionDirection>();
const projectIds = ref<string[]>([]);

const directionItems = computed(() =>
	promotionDirectionSchema.options.map((value) => ({
		value,
		label: i18n.baseText(`settings.promotions.projectEnvironments.direction.${value}`),
	})),
);
// The same arrows as the Direction column, so each choice shows which way the changes move.
const addItems = computed(() =>
	directionItems.value.map(({ value, label }, index) => ({
		id: value,
		label,
		icon: promotionDirectionIcon[value],
		description: i18n.baseText(
			`settings.promotions.projectEnvironments.direction.${value}.description`,
		),
		divided: index > 0,
	})),
);

/** Only the projects that use an environment, because a filter on any other project shows nothing. */
const projectItems = computed(() => {
	const projects = new Map<string, string>();
	for (const environment of environments.value) {
		for (const { id, name } of environment.projects) projects.set(id, name);
	}
	return [...projects]
		.map(([value, label]) => ({ value, label }))
		.sort((a, b) => a.label.localeCompare(b.label));
});
// A project that no environment uses anymore leaves the list, so it must not keep filtering the table.
const selectedProjectIds = computed(() =>
	projectIds.value.filter((id) => projectItems.value.some(({ value }) => value === id)),
);
const activeFilterCount = computed(
	() => (direction.value ? 1 : 0) + (selectedProjectIds.value.length > 0 ? 1 : 0),
);

const rows = computed(() => {
	const term = search.value.trim().toLowerCase();
	return environments.value.filter(
		(environment) =>
			(!direction.value || environment.direction === direction.value) &&
			(selectedProjectIds.value.length === 0 ||
				environment.projects.some(({ id }) => selectedProjectIds.value.includes(id))) &&
			// Match the texts that the table shows, so a search finds what the user sees.
			[
				environment.name,
				promotionRepositoryLabel(environment.remote),
				promotionEnvironmentBranch(environment),
				...environment.projects.map((project) => project.name),
			].some((text) => text.toLowerCase().includes(term)),
	);
});

const busy = computed(
	() => removing.value || reloading.value || applyLinkingId.value !== undefined,
);
const isEmpty = computed(
	() => !isLoading.value && !loadError.value && environments.value.length === 0,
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

function onProjects(value: SelectValue | SelectValue[] | undefined) {
	projectIds.value = (Array.isArray(value) ? value : []).filter(
		(id): id is string => typeof id === 'string',
	);
}

function resetFilters() {
	direction.value = undefined;
	projectIds.value = [];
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
	(addButton.value ?? emptyAddButton.value)?.$el?.focus();
}

async function focusRowMenu() {
	await nextTick();
	if (!dialogTriggerEnvironmentId || !table.value?.focusMenuIfPresent(dialogTriggerEnvironmentId))
		await focusAddButton();
}

async function openLinkDialog(environment: PromotionEnvironmentSummary) {
	dialogTriggerEnvironmentId = environment.id;
	if (environment.direction === 'promote') {
		linkTrigger = document.activeElement;
		linking.value = environment;
		return;
	}
	if (applyLinkingId.value !== undefined) return;
	linkTrigger = document.activeElement;
	applyLinkingId.value = environment.id;
	let projects: PromotionApplyPackageProjectListPublicDto['data'];
	try {
		({ data: projects } = await fetchPromotionApplyPackageProjects(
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
	applyLinkingId.value = undefined;
	await afterLink(environment, project);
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
	else await focusRowMenu();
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

// The reload still disables the Add project button when the dialog restores focus to it.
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
		title: i18n.baseText('settings.promotions.projectEnvironments.addProject.toast.added'),
		message: environment
			? i18n.baseText(
					environment.direction === 'promote'
						? 'settings.promotions.projectEnvironments.addProject.toast.added.promote'
						: 'settings.promotions.projectEnvironments.addProject.toast.added.apply',
					{ interpolate: { project: name, environment: environment.name } },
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
	dialogTriggerEnvironmentId = environment.id;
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
	dialogTriggerEnvironmentId = environment.id;
	removal.value = environment;
}

async function onRemoveDialogCloseAutoFocus(event: Event) {
	event.preventDefault();
	if (dialogTriggerEnvironmentId) await focusRowMenu();
}

async function onRemoveDialogOutdated() {
	await reloadEnvironments();
	await focusRowMenu();
}

async function onRemoved() {
	const environment = removal.value;
	removal.value = undefined;
	dialogTriggerEnvironmentId = undefined;
	if (!environment) return;
	removing.value = true;
	await load();
	removing.value = false;
	toast.showMessage({
		title: i18n.baseText('settings.promotions.projectEnvironments.toast.removed', {
			interpolate: { name: environment.name },
		}),
		message: i18n.baseText('settings.promotions.projectEnvironments.toast.linkedInstances'),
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

		<div v-if="!isEmpty" :class="$style.toolbar">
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
							:icon-only="activeFilterCount === 0"
							:aria-label="i18n.baseText('forms.resourceFiltersDropdown.filters')"
							data-test-id="promotion-project-environments-filters-trigger"
						>
							<template v-if="activeFilterCount > 0">
								<N8nBadge
									variant="primary"
									data-test-id="promotion-project-environments-filters-count"
								>
									{{ activeFilterCount }}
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
						<template v-if="projectItems.length > 0">
							<N8nInputLabel
								:label="i18n.baseText('settings.promotions.projectEnvironments.filter.projects')"
								:bold="false"
								size="small"
								color="text-base"
								class="mt-s mb-3xs"
							/>
							<N8nSelect2
								:model-value="selectedProjectIds"
								:items="projectItems"
								multiple
								size="large"
								clearable
								:placeholder="
									i18n.baseText('settings.promotions.projectEnvironments.filter.allProjects')
								"
								:aria-label="
									i18n.baseText('settings.promotions.projectEnvironments.filter.projects')
								"
								data-test-id="promotion-project-environments-project-filter"
								@update:model-value="onProjects"
							/>
						</template>
						<div v-if="activeFilterCount > 0" class="mt-s">
							<N8nLink
								data-test-id="promotion-project-environments-filters-reset"
								@click="resetFilters"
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
				icon-size="small"
				width="15rem"
				:extra-popper-class="$style.addMenu"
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
		<N8nEmptyState
			v-else-if="isEmpty"
			:heading="i18n.baseText('settings.promotions.projectEnvironments.empty')"
			:description="i18n.baseText('settings.promotions.projectEnvironments.empty.description')"
			data-test-id="promotion-project-environments-empty"
		>
			<template #additionalContent>
				<N8nActionDropdown
					:items="addItems"
					icon-size="small"
					width="15rem"
					:extra-popper-class="$style.addMenu"
					placement="bottom"
					data-test-id="promotion-project-environments-empty-add"
					@select="add"
				>
					<template #activator>
						<N8nButton
							ref="emptyAddButton"
							size="large"
							data-test-id="promotion-project-environments-empty-add-button"
						>
							{{ i18n.baseText('settings.promotions.projectEnvironments.page.add') }}
							<N8nIcon icon="chevron-down" size="small" />
						</N8nButton>
					</template>
				</N8nActionDropdown>
			</template>
		</N8nEmptyState>
		<PromotionProjectEnvironmentsTable
			v-else
			ref="table"
			:environments="rows"
			:loading="isLoading"
			:busy="busy"
			:linking-id="applyLinkingId"
			@edit="edit"
			@remove="openRemoveDialog"
			@link="openLinkDialog"
			@unlink="openUnlinkDialog"
		>
			<template v-if="!isLoading && rows.length === 0" #empty>
				<N8nText color="text-light" data-test-id="promotion-project-environments-no-match">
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

/* With a helper line under the label, keep the arrow on the label line, not centered on the item. */
.addMenu [role='menuitem'] > :global(.n8n-icon) {
	align-self: flex-start;
	margin-top: var(--spacing--4xs);
}

/* The helper line uses the size of setting row descriptions; the menu default is too small to read. */
.addMenu [role='menuitem'] span > span > span {
	font-size: var(--font-size--2xs);
}
</style>

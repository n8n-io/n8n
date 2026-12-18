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
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { searchProjects } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef } from 'vue';
import { useRouter } from 'vue-router';

import PromotionEnvironmentRemoveDialog from '../components/PromotionEnvironmentRemoveDialog.vue';
import PromotionMissingProjectsDialog from '../components/PromotionMissingProjectsDialog.vue';
import PromotionProjectChangeDialog from '../components/PromotionProjectChangeDialog.vue';
import PromotionProjectEnvironmentsTable from '../components/PromotionProjectEnvironmentsTable.vue';
import type { PromotionProjectPage } from '../components/PromotionProjectPicker.vue';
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
const projectChange = ref<{
	environment: PromotionEnvironmentSummary;
	from?: PromotionEnvironmentProject;
	to?: PromotionEnvironmentProject;
}>();
/** The instance environment of each direction, which a removed project goes back to. */
const instanceEnvironmentNames = ref<Partial<Record<PromotionDirection, string>>>({});
/** The projects in the repository of each Apply environment that has no project yet. */
const applyPackages = ref(new Map<string, PromotionApplyPackageProjectListPublicDto['data']>());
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

/**
 * Why a project can't be picked for an environment: a project has one environment
 * in each direction, so a project that another environment of the same direction uses is taken.
 */
function takenReason(
	environment: PromotionEnvironmentSummary,
	project: PromotionEnvironmentProject,
): string | undefined {
	const other = environments.value.find(
		(candidate) =>
			candidate.id !== environment.id &&
			candidate.direction === environment.direction &&
			candidate.projects.some(({ id }) => id === project.id),
	);
	if (!other) return undefined;
	return i18n.baseText(
		environment.direction === 'promote'
			? 'settings.promotions.projectEnvironments.project.taken.promote'
			: 'settings.promotions.projectEnvironments.project.taken.apply',
		{ interpolate: { project: project.name, environment: other.name } },
	);
}

async function load() {
	try {
		environments.value = await fetchPromotionEnvironments(rootStore.publicApiContext, {
			scope: 'projects',
		});
		loadError.value = false;
		await Promise.all([loadInstanceEnvironments(), loadApplyPackages()]);
	} catch (error) {
		loadError.value = true;
		toast.showError(error, i18n.baseText('settings.promotions.environments.error.title'));
	} finally {
		isLoading.value = false;
	}
}

async function loadInstanceEnvironments() {
	try {
		const summaries = await fetchPromotionEnvironments(rootStore.publicApiContext, {
			scope: 'instance',
		});
		instanceEnvironmentNames.value = Object.fromEntries(
			summaries.map(({ direction: value, name }) => [value, name]),
		);
	} catch {
		// The dialogs then say that the project has no environment.
		instanceEnvironmentNames.value = {};
	}
}

// Prototype: the page reads every repository up front, so the picker can say why it is locked.
type PackageEntry = [string, PromotionApplyPackageProjectListPublicDto['data']];
async function loadApplyPackages() {
	const unassigned = environments.value.filter(
		(environment) => environment.direction === 'apply' && environment.projects.length === 0,
	);
	const entries = await Promise.all(
		unassigned.map(async (environment): Promise<PackageEntry> => {
			try {
				const { data } = await fetchPromotionApplyPackageProjects(
					rootStore.publicApiContext,
					environment.id,
				);
				return [environment.id, data];
			} catch {
				return [environment.id, []];
			}
		}),
	);
	applyPackages.value = new Map(entries);
}

const PAGE_SIZE = 20;

async function fetchTeamProjects(
	environment: PromotionEnvironmentSummary,
	search: string,
	skip: number,
): Promise<PromotionProjectPage> {
	const { count, data } = await searchProjects(rootStore.restApiContext, {
		type: 'team',
		search: search || undefined,
		take: PAGE_SIZE,
		skip,
	});
	return {
		items: data.map((project) => {
			const option = { id: project.id, name: project.name ?? '' };
			return { ...option, disabledReason: takenReason(environment, option) };
		}),
		total: count,
	};
}

function pickerFor(environment: PromotionEnvironmentSummary) {
	if (environment.direction === 'promote') {
		return {
			fetchPage: async (search: string, skip: number) =>
				await fetchTeamProjects(environment, search, skip),
		};
	}
	// An Apply environment takes the one project that its repository holds.
	const packaged = applyPackages.value.get(environment.id) ?? [];
	const options = [
		...environment.projects,
		...packaged.map(({ id, name }) => ({ id, name })),
	].filter((project, index, all) => all.findIndex(({ id }) => id === project.id) === index);
	return {
		fetchPage: async (search: string) => {
			const term = search.toLowerCase();
			const items = options
				.filter(({ name }) => name.toLowerCase().includes(term))
				.map((option) => ({ ...option, disabledReason: takenReason(environment, option) }));
			return { items, total: items.length };
		},
		lockedReason:
			packaged.length === 1
				? undefined
				: i18n.baseText(
						packaged.length
							? 'settings.promotions.projectEnvironments.addProject.error.severalProjects'
							: 'settings.promotions.projectEnvironments.addProject.error.noProject',
					),
	};
}

function onProjectChange(
	environment: PromotionEnvironmentSummary,
	project: PromotionEnvironmentProject | undefined,
) {
	dialogTriggerEnvironmentId = environment.id;
	const from = environment.projects[0];
	const packaged = applyPackages.value.get(environment.id)?.find(({ id }) => id === project?.id);
	// The project does not exist on this instance yet, so the missing projects dialog adds it.
	if (!from && packaged?.missing) {
		const { missing, ...rest } = packaged;
		linkTrigger = document.activeElement;
		pendingLink.value = { environment, project: rest };
		missingDialogOpen.value = true;
		return;
	}
	projectChange.value = { environment, from, to: project };
}

async function onProjectChanged(to: PromotionEnvironmentProject | undefined) {
	const current = projectChange.value;
	projectChange.value = undefined;
	await reloadEnvironments();
	if (current) {
		if (to) showAddedToast(current.environment, to);
		else if (current.from) showRemovedToast(current.environment, current.from);
	}
	await focusRowMenu();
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
	if (!dialogTriggerEnvironmentId || !table.value?.focusMenuIfPresent(dialogTriggerEnvironmentId))
		await focusAddButton();
}

async function linkApply(
	environment: PromotionEnvironmentSummary,
	project: PromotionMissingProject,
) {
	try {
		await linkProjectToPromotionEnvironment(rootStore.publicApiContext, environment.id, project.id);
	} catch (error) {
		await reloadEnvironments();
		await onApplyLinkFailed(error, project);
		return;
	}
	applyLinkingId.value = undefined;
	await afterLink(environment, project);
}

async function onApplyLinkFailed(error: unknown, project: { name: string }) {
	toast.showError(
		error,
		i18n.baseText('settings.promotions.projectEnvironments.addProject.toast.error', {
			interpolate: { project: project.name },
		}),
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

async function afterLink(environment: PromotionEnvironmentSummary, project: { name: string }) {
	await reloadEnvironments();
	showAddedToast(environment, project);
	await focusRowMenu();
}

const TOAST_KEY = 'settings.promotions.projectEnvironments.project.toast';

// The title names the environment row that changed. The description says how, and reminds
// the admin of linked instances: n8n can't change their environments.
function showProjectToast(
	environment: PromotionEnvironmentSummary,
	detailKey: BaseTextKey,
	project: string,
) {
	const interpolate = { project, environment: environment.name };
	toast.showMessage({
		title: i18n.baseText(`${TOAST_KEY}.title`, { interpolate }),
		message: `${i18n.baseText(detailKey, { interpolate })} ${i18n.baseText(`${TOAST_KEY}.reminder`)}`,
		type: 'success',
	});
}

function showAddedToast(environment: PromotionEnvironmentSummary, project: { name: string }) {
	const direction = environment.direction === 'promote' ? 'promote' : 'apply';
	showProjectToast(environment, `${TOAST_KEY}.added.${direction}`, project.name);
}

function showRemovedToast(environment: PromotionEnvironmentSummary, project: { name: string }) {
	showProjectToast(environment, `${TOAST_KEY}.removed`, project.name);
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
			:busy="busy"
			:linking-id="applyLinkingId"
			@edit="edit"
			@remove="openRemoveDialog"
			:picker-for="pickerFor"
			@change="onProjectChange"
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
		<PromotionProjectChangeDialog
			v-if="projectChange"
			open
			:environment="projectChange.environment"
			:from="projectChange.from"
			:to="projectChange.to"
			:instance-environment-name="instanceEnvironmentNames[projectChange.environment.direction]"
			@update:open="projectChange = undefined"
			@done="onProjectChanged"
			@outdated="onRemoveDialogOutdated"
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

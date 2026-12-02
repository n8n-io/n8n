<script setup lang="ts">
import type { ProjectPolicySummary } from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nAlertDialog,
	N8nButton,
	N8nCallout,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import ProjectPoliciesTable from './ProjectPoliciesTable.vue';
import PolicySelectionBar from '../components/PolicySelectionBar.vue';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import { useProjectPolicies } from '../composables/useProjectPolicies';
import AddProjectPolicyDialog from '../policies-landing/AddProjectPolicyDialog.vue';
import { deleteProjectPolicy } from '../type-availability-policies.api';
import {
	INSTANCE_POLICY_VIEW,
	POLICIES_LANDING_VIEW,
	PROJECT_POLICY_VIEW,
} from '../type-availability-policies.constants';

const i18n = useI18n();
const router = useRouter();
const toast = useToast();
const rootStore = useRootStore();
const documentTitle = useDocumentTitle();
const { entryRouteName } = usePolicyAdminAccess();
const { projects, instance, load } = useProjectPolicies();

const loading = ref(true);
const selection = ref<string[]>([]);

const dialogOpen = ref(false);
const dialogProjectId = ref<string>();

const withoutPolicy = computed(() => (projects.value ?? []).filter((p) => !p.hasPolicy));
const canAdd = computed(() => withoutPolicy.value.length > 0);

async function reload() {
	const loaded = await load();
	loading.value = false;
	return loaded;
}

// A reload can remove a project, or another admin can delete its policy, so the selection keeps
// only the projects that still have one to delete.
watch(projects, (list) => {
	if (!list || selection.value.length === 0) return;
	const deletable = new Set(list.filter((p) => p.hasPolicy).map((p) => p.projectId));
	const kept = selection.value.filter((id) => deletable.has(id));
	if (kept.length !== selection.value.length) selection.value = kept;
});

function onBack() {
	void router.push({ name: POLICIES_LANDING_VIEW });
}

/** A project without a policy has no page to edit yet, so the admin starts one in the dialog. */
function onEdit(project: ProjectPolicySummary | null) {
	if (!project) {
		void router.push({ name: INSTANCE_POLICY_VIEW });
	} else if (project.hasPolicy) {
		void router.push({ name: PROJECT_POLICY_VIEW, params: { teamProjectId: project.projectId } });
	} else {
		dialogProjectId.value = project.projectId;
		dialogOpen.value = true;
	}
}

function onAdd() {
	dialogProjectId.value = undefined;
	dialogOpen.value = true;
}

const pendingDelete = ref<{ projects: ProjectPolicySummary[]; bulk: boolean } | null>(null);
const deleting = ref(false);

const selectedProjects = computed(() => {
	const selected = new Set(selection.value);
	return (projects.value ?? []).filter((project) => selected.has(project.projectId));
});

function askToDelete(list: ProjectPolicySummary[], bulk: boolean) {
	if (deleting.value || list.length === 0) return;
	pendingDelete.value = { projects: list, bulk };
}

const confirmTitle = computed(() => {
	const pending = pendingDelete.value;
	if (!pending) return '';
	if (pending.bulk) {
		return i18n.baseText('typeAvailabilityPolicies.projectsOverview.bulk.title', {
			adjustToNumber: pending.projects.length,
			interpolate: { count: pending.projects.length },
		});
	}
	return i18n.baseText('typeAvailabilityPolicies.projectsOverview.delete.title', {
		interpolate: { name: pending.projects[0].name },
	});
});

const confirmMessage = computed(() => {
	const pending = pendingDelete.value;
	if (!pending) return '';
	return pending.bulk
		? i18n.baseText('typeAvailabilityPolicies.projectsOverview.bulk.message')
		: i18n.baseText('typeAvailabilityPolicies.projectsOverview.delete.message', {
				interpolate: { name: pending.projects[0].name },
			});
});

const confirmAction = computed(() =>
	pendingDelete.value?.bulk
		? i18n.baseText('typeAvailabilityPolicies.projectsOverview.bulk.confirmAction')
		: i18n.baseText('typeAvailabilityPolicies.projectsOverview.delete.action'),
);

function isStatus(error: unknown, status: number) {
	return error instanceof ResponseError && error.httpStatusCode === status;
}

async function confirmDelete() {
	const pending = pendingDelete.value;
	if (!pending || deleting.value) return;
	deleting.value = true;

	// The server has no bulk route, so this is one request for each project. The versions are the
	// ones from the list: a change by another admin since then makes the delete fail with 409.
	const results = await Promise.allSettled(
		pending.projects.map(
			async (project) =>
				await deleteProjectPolicy(rootStore.restApiContext, project.projectId, {
					nodeTypesVersion: project.node.version,
					credentialTypesVersion: project.credential.version,
				}),
		),
	);

	const failed = pending.projects.flatMap((project, index) => {
		const result = results[index];
		// A 404 means that the policy is already gone, which is what the admin asked for.
		if (result.status === 'fulfilled' || isStatus(result.reason, 404)) return [];
		return [{ project, reason: result.reason as unknown }];
	});
	const deletedCount = pending.projects.length - failed.length;

	pendingDelete.value = null;
	// Only the deleted rows leave the selection. A failed row stays selected, and so does a selected
	// row that was not part of this delete.
	const failedIds = new Set(failed.map(({ project }) => project.projectId));
	const deletedIds = new Set(
		pending.projects.map(({ projectId }) => projectId).filter((id) => !failedIds.has(id)),
	);
	selection.value = selection.value.filter((id) => !deletedIds.has(id));
	// `deleting` stays set until the list is fresh, so no second delete starts on stale versions.
	const reloaded = await reload();
	deleting.value = false;

	if (deletedCount > 0) {
		toast.showMessage(
			pending.bulk
				? {
						type: 'success',
						title: i18n.baseText('typeAvailabilityPolicies.projectsOverview.bulk.success', {
							adjustToNumber: deletedCount,
							interpolate: { count: deletedCount },
						}),
						message: i18n.baseText('typeAvailabilityPolicies.projectsOverview.bulk.successMessage'),
					}
				: {
						type: 'success',
						title: i18n.baseText('typeAvailabilityPolicies.projectsOverview.delete.success', {
							interpolate: { name: pending.projects[0].name },
						}),
					},
		);
	}

	if (deletedCount > 0 && !reloaded) {
		// The table still shows the old list, so it must not look as if the policy is still there.
		toast.showMessage({
			type: 'warning',
			title: i18n.baseText('typeAvailabilityPolicies.projectsOverview.reloadError'),
			message: i18n.baseText('typeAvailabilityPolicies.projectsOverview.reloadErrorMessage'),
		});
	}

	if (failed.length > 0) {
		const stale = failed.some(({ reason }) => isStatus(reason, 409));
		const firstReason = failed[0].reason;
		toast.showMessage({
			type: 'error',
			title: pending.bulk
				? i18n.baseText('typeAvailabilityPolicies.projectsOverview.bulk.error', {
						adjustToNumber: failed.length,
						interpolate: { count: failed.length },
					})
				: i18n.baseText('typeAvailabilityPolicies.projectsOverview.delete.error'),
			message: stale
				? i18n.baseText('typeAvailabilityPolicies.projectsOverview.delete.stale')
				: pending.bulk
					? i18n.baseText('typeAvailabilityPolicies.projectsOverview.bulk.errorMessage', {
							interpolate: { names: failed.map(({ project }) => project.name).join(', ') },
						})
					: firstReason instanceof Error
						? firstReason.message
						: String(firstReason),
		});
	}
}

function onConfirmOpenChange(open: boolean) {
	// The confirm stays open while the requests run, so the result has a place to settle.
	if (!open && !deleting.value) pendingDelete.value = null;
}

onMounted(() => {
	// The Policies row skips the landing page for some users, and a direct link must skip it too.
	if (entryRouteName.value !== POLICIES_LANDING_VIEW) {
		void router.replace({ name: entryRouteName.value });
		return;
	}
	documentTitle.set(i18n.baseText('typeAvailabilityPolicies.projectsOverview.title'));
	void reload();
});
</script>

<template>
	<N8nSettingsLayout
		show-back
		:back-label="i18n.baseText('typeAvailabilityPolicies.landing.title')"
		:class="$style.layout"
		data-test-id="project-policies-overview-view"
		@back="onBack"
	>
		<div :class="$style.header">
			<N8nSettingsPageHeader
				:class="$style.headerText"
				:title="i18n.baseText('typeAvailabilityPolicies.projectsOverview.title')"
				:description="i18n.baseText('typeAvailabilityPolicies.projectsOverview.description')"
				:show-docs-link="false"
			/>
			<N8nTooltip v-if="projects" :disabled="canAdd">
				<template #content>
					{{
						projects.length === 0
							? i18n.baseText('typeAvailabilityPolicies.landing.projects.noTeamProjects')
							: i18n.baseText('typeAvailabilityPolicies.landing.projects.allHavePolicy')
					}}
				</template>
				<N8nButton
					variant="outline"
					size="large"
					icon="plus"
					:disabled="!canAdd"
					data-test-id="project-policies-add"
					@click="onAdd"
				>
					{{ i18n.baseText('typeAvailabilityPolicies.landing.projects.add') }}
				</N8nButton>
			</N8nTooltip>
		</div>
		<template v-if="projects && instance">
			<ProjectPoliciesTable
				v-model:selection="selection"
				:projects="projects"
				:instance="instance"
				@edit="onEdit"
				@delete="(project) => askToDelete([project], false)"
			/>
			<PolicySelectionBar :count="selection.length" :busy="deleting" @clear="selection = []">
				<template #actions>
					<!-- Not `loading`: it disables the native button, which loses the keyboard focus. -->
					<N8nButton
						variant="outline"
						:disabled="deleting"
						focusable-when-disabled
						data-test-id="project-policies-bulk-delete"
						data-attr="project-policies-bulk-delete"
						:label="i18n.baseText('typeAvailabilityPolicies.projectsOverview.bulk.action')"
						@click="askToDelete(selectedProjects, true)"
					/>
				</template>
			</PolicySelectionBar>
		</template>
		<N8nCallout v-else-if="!loading" theme="danger" data-test-id="project-policies-load-error">
			{{ i18n.baseText('typeAvailabilityPolicies.projectsOverview.loadError') }}
			<template #trailingContent>
				<N8nButton variant="outline" size="small" @click="reload">
					{{ i18n.baseText('generic.retry') }}
				</N8nButton>
			</template>
		</N8nCallout>

		<AddProjectPolicyDialog
			v-model:open="dialogOpen"
			:projects="withoutPolicy"
			:initial-project-id="dialogProjectId"
			@list-changed="reload"
		/>
		<N8nAlertDialog
			:open="pendingDelete !== null"
			:title="confirmTitle"
			:description="confirmMessage"
			:action-label="confirmAction"
			:loading="deleting"
			action-variant="destructive"
			size="medium"
			@action="confirmDelete"
			@cancel="onConfirmOpenChange(false)"
			@update:open="onConfirmOpenChange"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
@use '../settings-subpage';

/* Doubled to win over the layout's own rules: the table needs the full page width. */
.layout.layout {
	--settings-content--max-width: none;
}

.layout {
	@include settings-subpage.layout;
}

.header {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--lg);
}

.headerText {
	flex: 1;
	min-width: 0;
}
</style>

<script setup lang="ts">
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nActionDropdown,
	N8nBadge,
	N8nCallout,
	N8nSegmentControl,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	type ActionDropdownItem,
} from '@n8n/design-system';
import { useMessage } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { until } from '@vueuse/core';
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import TypeAccessDialog from '../instance-policy/access-dialog/TypeAccessDialog.vue';
import { useProjectTypeAccessScope } from './useProjectTypeAccessScope';
import ProjectTypesTab from './ProjectTypesTab.vue';
import { useProjectPolicyStore } from './project-policy.store';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import { useProjectPolicies } from '../composables/useProjectPolicies';
import RestrictReviewDialog from '../policy-access/restrict-review/RestrictReviewDialog.vue';
import { useRestrictReviewStore } from '../policy-access/restrict-review/restrict-review.store';
import { usePolicyAccess } from '../policy-access/usePolicyAccess';
import { useTypeAccessDetails } from '../policy-access/useTypeAccessDetails';
import { deleteProjectPolicy } from '../type-availability-policies.api';
import {
	POLICIES_LANDING_VIEW,
	POLICY_KINDS,
	POLICY_TAB_LABEL_KEY,
} from '../type-availability-policies.constants';

const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const documentTitle = useDocumentTitle();
const toast = useToast();
const message = useMessage();
const rootStore = useRootStore();
const { manageableKinds, entryRouteName, canManageProjectPolicies } = usePolicyAdminAccess();
// The page redirects when this is false, so it renders nothing in the meantime.
const canOpen = computed(() => canManageProjectPolicies.value);
const { projects, load } = useProjectPolicies();
const store = useProjectPolicyStore();
const { load: loadPolicy } = usePolicyAccess(store, POLICY_KINDS);
const restrictReview = useRestrictReviewStore();

const projectId = computed(() => {
	const { teamProjectId } = route.params;
	return typeof teamProjectId === 'string' ? teamProjectId : '';
});

const project = computed(() =>
	projects.value?.find((candidate) => candidate.projectId === projectId.value),
);

// The table and its review can open before the project list loads, so the texts need a name then.
const projectName = computed(
	() => project.value?.name ?? i18n.baseText('typeAvailabilityPolicies.projectPolicy.thisProject'),
);
const useAccessScope = () => useProjectTypeAccessScope(() => projectName.value);

const deleting = ref(false);

/** `null` until both kinds are loaded, which keeps the delete off. */
const loadedPolicy = computed(() => {
	const { node, credential } = store.policies;
	const loaded = POLICY_KINDS.every((kind) => store.loadStates[kind] === 'loaded');
	return loaded && node && credential ? { node, credential } : null;
});

const title = computed(() =>
	project.value
		? i18n.baseText('typeAvailabilityPolicies.projectPolicy.title', {
				interpolate: { name: project.value.name },
			})
		: '',
);

const pageActions = computed<Array<ActionDropdownItem<'delete'>>>(() => {
	const hasPolicy = project.value?.hasPolicy === true;
	return [
		{
			label: i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.action'),
			id: 'delete',
			variant: 'destructive',
			disabled: !hasPolicy || !loadedPolicy.value || store.saving || deleting.value,
			tooltip: hasPolicy
				? undefined
				: i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.noPolicy'),
		},
	];
});

watch(title, (value) => {
	if (value) documentTitle.set(value);
});

// Counts both tabs, because a rule of the tab that is not open still does nothing.
const blockedAllowRuleCount = computed(() =>
	manageableKinds.value.reduce((count, kind) => count + store.blockedAllowRuleIds[kind].length, 0),
);

const tabOptions = computed(() =>
	manageableKinds.value.map((kind) => ({
		value: kind,
		label: i18n.baseText(POLICY_TAB_LABEL_KEY[kind]),
	})),
);

const tab = useTemplateRef<InstanceType<typeof ProjectTypesTab>>('tab');

const { activeTab, details, openDetails, closeDetails, onDialogCloseAutoFocus } =
	useTypeAccessDetails({
		typeAccess: store.typeAccess,
		returnFocus: (name) => tab.value?.returnFocus(name),
		telemetryScope: () => ({ scope: 'project', project_id: projectId.value }),
	});

function openProject() {
	store.open(projectId.value);
	void loadPolicy();
	for (const kind of manageableKinds.value) void store.loadUsage(kind);
}

// The router reuses this view when only the project in the URL changes.
watch(projectId, () => {
	// A review of the last project, open or still loading its counts, applies nothing.
	restrictReview.cancelAll();
	if (entryRouteName.value === POLICIES_LANDING_VIEW) openProject();
});

function openLandingPage() {
	void router.push({ name: POLICIES_LANDING_VIEW });
}

// A link to a project that the list does not have goes back to the list. A watcher stops with the
// page, so a list that arrives after the admin left does not navigate again.
watch(
	() => projects.value !== null && !project.value,
	(unknown) => {
		if (unknown) openLandingPage();
	},
);

/**
 * A request that ends after the page moved to another project does not act on the page. An admin
 * who left the page while the delete ran stays where they went.
 */
function isStillOn(requestProjectId: string) {
	return projectId.value === requestProjectId;
}

/**
 * Asks the admin to confirm the delete of the policy that the page holds. A save can start or end
 * while the question is open. After the admin confirms, the delete waits for the save, and the
 * admin confirms again when the save changed a version. Returns `null` when the admin cancels,
 * leaves the page during the wait, or the policy is not loaded any more.
 */
async function confirmDeleteOf(requestProjectId: string, projectName: string) {
	let read = loadedPolicy.value;
	while (read) {
		const answer = await message.confirm(
			i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.confirm.message', {
				adjustToNumber: read.node.rules.length + read.credential.rules.length,
				interpolate: { name: projectName },
			}),
			i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.confirm.title', {
				interpolate: { name: projectName },
			}),
			{
				confirmButtonText: i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.action'),
				cancelButtonText: i18n.baseText('generic.cancel'),
				type: 'warning',
			},
		);
		if (answer !== 'confirm') return null;

		await until(() => store.saving).toBe(false);
		if (!isStillOn(requestProjectId)) return null;
		const latest = loadedPolicy.value;
		const unchanged =
			latest?.node.version === read.node.version &&
			latest.credential.version === read.credential.version;
		if (unchanged) return read;
		read = latest;
	}
	return null;
}

async function onDeletePolicy() {
	const current = project.value;
	if (!current) return;

	const read = await confirmDeleteOf(current.projectId, current.name);
	if (!read) return;

	deleting.value = true;
	try {
		await deleteProjectPolicy(rootStore.restApiContext, current.projectId, {
			nodeTypesVersion: read.node.version,
			credentialTypesVersion: read.credential.version,
		});
	} catch (error) {
		onDeleteError(error, current.projectId);
		return;
	} finally {
		deleting.value = false;
	}

	toast.showMessage({
		type: 'success',
		title: i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.success.title', {
			interpolate: { name: current.name },
		}),
		message: i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.success.message'),
		keepTitleCase: true,
	});
	if (isStillOn(current.projectId)) openLandingPage();
}

function onDeleteError(error: unknown, deletedProjectId: string) {
	const status = error instanceof ResponseError ? error.httpStatusCode : undefined;

	if (status === 409) {
		toast.showMessage({
			type: 'warning',
			title: i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.changed.title'),
			message: i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.changed.message'),
		});
		if (!isStillOn(deletedProjectId)) return;
		void load();
		void loadPolicy();
		return;
	}

	if (status === 404) {
		toast.showMessage({
			type: 'warning',
			title: i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.notFound.title'),
			message: i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.notFound.message'),
		});
		if (isStillOn(deletedProjectId)) openLandingPage();
		return;
	}

	toast.showError(error, i18n.baseText('typeAvailabilityPolicies.projectPolicy.delete.error'));
}

onBeforeUnmount(() => {
	restrictReview.cancelAll();
});

onMounted(() => {
	// The route opens for either policy scope. A project policy covers both kinds.
	if (!canOpen.value) {
		void router.replace({ name: entryRouteName.value });
		return;
	}
	openProject();
	void load();
});
</script>

<template>
	<N8nSettingsLayout
		v-if="canOpen"
		show-back
		full-width
		:back-label="i18n.baseText('typeAvailabilityPolicies.instancePolicy.back')"
		:class="$style.layout"
		data-test-id="project-policy-view"
		@back="openLandingPage"
	>
		<N8nSettingsPageHeader
			v-if="project"
			:title="title"
			:description="i18n.baseText('typeAvailabilityPolicies.projectPolicy.description')"
		>
			<template #titleTrailing>
				<N8nBadge
					v-if="store.followsInstance"
					variant="subtle"
					data-test-id="project-policy-follows-instance"
				>
					{{ i18n.baseText('typeAvailabilityPolicies.projectPolicy.followsInstance') }}
				</N8nBadge>
				<span :class="$style.pageMenu" data-test-id="project-policy-menu">
					<N8nActionDropdown
						:items="pageActions"
						:aria-label="i18n.baseText('typeAvailabilityPolicies.projectPolicy.menu')"
						placement="bottom-end"
						@select="onDeletePolicy"
					/>
				</span>
			</template>
		</N8nSettingsPageHeader>
		<N8nCallout
			v-if="blockedAllowRuleCount > 0"
			theme="warning"
			data-test-id="project-policy-blocked-allow-callout"
		>
			{{
				i18n.baseText('typeAvailabilityPolicies.projectPolicy.blockedAllow', {
					adjustToNumber: blockedAllowRuleCount,
				})
			}}
		</N8nCallout>
		<template v-if="activeTab">
			<!-- Another kind or another project is another instance, so it starts with its own state. -->
			<ProjectTypesTab
				:key="`${projectId}:${activeTab}`"
				ref="tab"
				:kind="activeTab"
				:project-name="projectName"
				@open="openDetails"
			>
				<template #toolbar-start>
					<N8nSegmentControl
						v-model="activeTab"
						:options="tabOptions"
						size="xlarge"
						data-test-id="project-policy-tabs"
					/>
				</template>
			</ProjectTypesTab>
		</template>
		<!-- The project name comes with the project list, after the page opened the project. -->
		<TypeAccessDialog
			v-if="details && project"
			open
			:kind="details.kind"
			:name="details.name"
			:project-name="project.name"
			:use-scope="useAccessScope"
			@update:open="closeDetails"
			@close-auto-focus="onDialogCloseAutoFocus"
		/>
		<RestrictReviewDialog scope="project" :project-name="projectName" :stacked="!!details" />
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
@use '../settings-subpage';

.layout.layout {
	@include settings-subpage.full-width;
}

.pageMenu {
	margin-left: auto;
}
</style>

<script setup lang="ts">
import { N8nButton, N8nHeading, N8nTabs, N8nText, N8nTooltip } from '@n8n/design-system';
import { useMessage } from '@n8n/design-system/legacy';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { VIEWS } from '@n8n/frontend-constants/views';
import { MODAL_CONFIRM } from '../roles.constants';
import { useRolesStore } from '@n8n/stores/roles.store';
import { useI18n } from '@n8n/i18n';
import { GLOBAL_ADMIN_ROLE_SLUG, GLOBAL_MEMBER_ROLE_SLUG } from '@n8n/permissions';
import { computed } from 'vue';
import { useRouter } from 'vue-router';

import RoleEditorLayout, { type RoleEditorLabels } from '../components/RoleEditorLayout.vue';
import { useRoleDeleteGuard } from '../composables/useRoleDeleteGuard';
import { useRoleDeletion } from '../composables/useRoleDeletion';
import { useHiddenRoleResources, withoutHiddenScopes } from '../composables/useHiddenRoleResources';
import { useRoleEditorForm } from '../composables/useRoleEditorForm';
import InstanceRoleAssignmentsTab from './InstanceRoleAssignmentsTab.vue';
import DeleteInstanceRoleModal from './components/DeleteInstanceRoleModal.vue';
import ScopeGroupSelector from './components/ScopeGroupSelector.vue';
import {
	ALL_INSTANCE_SCOPES,
	getPresetScopes,
	withMandatoryInstanceScopes,
} from './instanceRoleScopes';

const rolesStore = useRolesStore();
const hiddenResources = useHiddenRoleResources();
const router = useRouter();
const { deleteBlockedReason } = useRoleDeleteGuard();
const { showMessage, showError } = useToast();
const i18n = useI18n();
const message = useMessage();
const telemetry = useTelemetry();
const { reassignState, requestDelete, confirmReassignDelete, cancelReassign } = useRoleDeletion();

const props = defineProps<{ roleSlug?: string }>();

const {
	activeTab,
	tabOptions,
	form,
	isLoading,
	initialState,
	isReadOnly,
	isNew,
	showEditButtons,
	showCreateButton,
	hasUnsavedChanges,
	displayNameValidationRules,
	submitted,
	validateOnSubmit,
	resetForm,
} = useRoleEditorForm({
	roleSlug: () => props.roleSlug,
	viewRoute: VIEWS.INSTANCE_ROLE_VIEW,
	filterScopes: (scopes) =>
		scopes.filter((s) => (ALL_INSTANCE_SCOPES as readonly string[]).includes(s)),
	ensureScopes: withMandatoryInstanceScopes,
	fetchError: i18n.baseText('roles.instance.action.fetch.error'),
});

const editorLabels = computed<RoleEditorLabels>(() => ({
	newRoleTitle: i18n.baseText('roles.instance.newRole'),
	roleName: i18n.baseText('projectRoles.roleName'),
	description: i18n.baseText('projectRoles.description'),
	optional: i18n.baseText('projectRoles.optional'),
	systemRoleNotEditable: i18n.baseText('projectRoles.systemRoleNotEditable'),
	discardChanges: i18n.baseText('projectRoles.discardChanges'),
	save: i18n.baseText('projectRoles.save'),
	create: i18n.baseText('projectRoles.create'),
}));

// The Member and Admin system roles are offered as presets, in this order
// (clicking copies the options they grant in full, see `getPresetScopes`).
// Chat is not: none of its scopes is an option the editor exposes.
const PRESET_ROLE_SLUGS: readonly string[] = [GLOBAL_MEMBER_ROLE_SLUG, GLOBAL_ADMIN_ROLE_SLUG];
// A preset leaves out the options of hidden resources, as a new role does.
const presetScopesOf = (roleScopes: readonly string[]) =>
	withoutHiddenScopes(getPresetScopes(roleScopes), hiddenResources.value);
const presetRoles = computed(() =>
	PRESET_ROLE_SLUGS.flatMap((slug) =>
		rolesStore.processedInstanceRoles.filter((r) => r.systemRole && r.slug === slug),
	),
);

// The preset whose options the form matches right now, if any. Derived from the
// scopes, not from the click: the highlight drops on any change and comes back
// once the form is toggled back to exactly the preset's set.
const sameScopeSet = (a: readonly string[], b: readonly string[]) => {
	const setA = new Set(a);
	const setB = new Set(b);
	return setA.size === setB.size && [...setA].every((scope) => setB.has(scope));
};
const activePresetSlug = computed(
	() =>
		presetRoles.value.find((preset) =>
			sameScopeSet(
				presetScopesOf(preset.scopes),
				withoutHiddenScopes(form.value.scopes, hiddenResources.value),
			),
		)?.slug ?? null,
);

const reassignTargetRoles = computed(() =>
	rolesStore.processedInstanceRoles.filter((r) => r.slug !== reassignState.value?.role.slug),
);

// Explain up front (and disable) when the role can't be deleted — e.g. it's the
// current user's own role, or it has assigned users the caller can't reassign.
const deleteBlockedTooltip = computed(() =>
	initialState.value ? deleteBlockedReason(initialState.value, 'global') : undefined,
);
const isDeleteDisabled = computed(() => Boolean(deleteBlockedTooltip.value));

function onBackClick() {
	void router.push({ name: VIEWS.ROLES_SETTINGS, query: { tab: 'instance' } });
}

function setPreset(slug: string) {
	const preset = rolesStore.processedInstanceRoles.find((role) => role.slug === slug);
	if (!preset) return;

	// Copy only the options the preset grants in full. System roles carry scopes
	// the editor does not expose (e.g. chatHub agents) and partial option subsets
	// (Member holds four of the five Tags scopes); both are left out, so the
	// form never shows a half-checked box the user could not set themselves.
	form.value.scopes = presetScopesOf(preset.scopes);
}

async function createInstanceRole() {
	if (!validateOnSubmit('roles.instance.action.create.error')) {
		return;
	}

	try {
		const role = await rolesStore.createRole({
			displayName: form.value.displayName,
			description: form.value.description ?? undefined,
			scopes: form.value.scopes,
			roleType: 'global',
		});

		void rolesStore.fetchRoles();
		telemetry.track('User successfully created new role', {
			role_id: role.slug,
			role_name: role.displayName,
			role_type: 'instance',
			permissions: role.scopes,
		});

		void router.replace({ name: VIEWS.INSTANCE_ROLE_SETTINGS, params: { roleSlug: role.slug } });
		showMessage({
			type: 'success',
			message: i18n.baseText('roles.instance.action.create.success'),
		});

		initialState.value = structuredClone(role);
		return role;
	} catch (error) {
		showError(error, i18n.baseText('roles.instance.action.create.error'));
		return;
	}
}

async function confirmRoleUpdate(slug: string) {
	// Fetch the usage count at save time so the confirmation also covers
	// assignments made since the page was loaded.
	const usedByUsers = await rolesStore
		.fetchRoleBySlug({ slug })
		.then((role) => role.usedByUsers)
		.catch(() => initialState.value?.usedByUsers);

	if (!usedByUsers) return true;

	const confirmed = await message.confirm(
		i18n.baseText('roles.instance.action.update.text', {
			interpolate: { count: usedByUsers },
			adjustToNumber: usedByUsers,
		}),
		i18n.baseText('roles.instance.action.update.title'),
		{
			type: 'warning',
			confirmButtonText: i18n.baseText('projectRoles.action.update'),
			cancelButtonText: i18n.baseText('roles.action.cancel'),
		},
	);

	return confirmed === MODAL_CONFIRM;
}

async function updateInstanceRole(slug: string) {
	const proceed = await confirmRoleUpdate(slug);
	if (!proceed) return;

	try {
		const role = await rolesStore.updateRole(slug, {
			displayName: form.value.displayName,
			description: form.value.description ?? undefined,
			scopes: form.value.scopes,
		});

		void rolesStore.fetchRoles();
		telemetry.track('User updated role', {
			role_id: role.slug,
			role_name: role.displayName,
			role_type: 'instance',
			permissions_from: initialState.value?.scopes,
			permissions_to: role.scopes,
		});

		initialState.value = structuredClone(role);
		showMessage({
			type: 'success',
			message: i18n.baseText('roles.instance.action.update.success'),
		});
		return role;
	} catch (error) {
		showError(error, i18n.baseText('roles.instance.action.update.error'));
		return;
	}
}

async function handleSubmit() {
	if (props.roleSlug) {
		await updateInstanceRole(props.roleSlug);
	} else {
		await createInstanceRole();
	}
}

async function deleteRole() {
	if (!initialState.value) return;

	await requestDelete(initialState.value, {
		roleType: 'global',
		redirectTo: { name: VIEWS.ROLES_SETTINGS, query: { tab: 'instance' } },
	});
}
</script>

<template>
	<RoleEditorLayout
		v-model:display-name="form.displayName"
		v-model:description="form.description"
		:is-new="isNew"
		:is-read-only="isReadOnly"
		:show-edit-buttons="showEditButtons"
		:show-create-button="showCreateButton"
		:has-unsaved-changes="hasUnsavedChanges"
		:back-button-text="i18n.baseText('roles.instance.backToRoles')"
		:labels="editorLabels"
		:display-name-validation-rules="displayNameValidationRules"
		:show-display-name-error="submitted"
		@back="onBackClick"
		@save="handleSubmit"
		@discard="resetForm(initialState)"
		@create="handleSubmit"
	>
		<div v-if="roleSlug" class="mb-l">
			<N8nTabs v-model="activeTab" :options="tabOptions" />
		</div>

		<div v-show="!roleSlug || activeTab === 'permissions'">
			<template v-if="!isReadOnly">
				<N8nText color="text-light" class="mb-2xs" tag="p">
					{{ i18n.baseText('roles.instance.preset') }}
				</N8nText>

				<div class="mb-s" :class="$style.presetsContainer">
					<N8nButton
						v-for="preset in presetRoles"
						:key="preset.slug"
						:variant="preset.slug === activePresetSlug ? 'solid' : 'outline'"
						:aria-pressed="preset.slug === activePresetSlug"
						:data-test-id="`role-preset-${preset.slug}`"
						@click="setPreset(preset.slug)"
					>
						{{ preset.displayName }}
					</N8nButton>
				</div>
			</template>

			<ScopeGroupSelector v-model="form.scopes" :readonly="isReadOnly" :loading="isLoading" />

			<div v-if="roleSlug && !isReadOnly" class="mt-xl">
				<N8nHeading tag="h2" class="mb-2xs" size="large">
					{{ i18n.baseText('roles.instance.dangerZone') }}
				</N8nHeading>
				<N8nText tag="p" class="mb-s">
					{{ i18n.baseText('roles.instance.action.delete.warning') }}
				</N8nText>
				<N8nTooltip
					:disabled="!isDeleteDisabled"
					as-child
					placement="top-start"
					content-class="instanceRoleDeleteTooltip"
					:content="deleteBlockedTooltip"
				>
					<template #content>{{ deleteBlockedTooltip }}</template>
					<N8nButton
						variant="destructive"
						:disabled="isDeleteDisabled"
						focusable-when-disabled
						@click="deleteRole"
					>
						{{ i18n.baseText('roles.instance.action.delete.button') }}
					</N8nButton>
				</N8nTooltip>
			</div>
		</div>

		<div v-if="roleSlug && activeTab === 'assignments'">
			<InstanceRoleAssignmentsTab :role-slug="roleSlug" />
		</div>

		<DeleteInstanceRoleModal
			:model-value="reassignState !== null"
			:role="reassignState?.role ?? null"
			:user-count="reassignState?.userCount ?? 0"
			:available-roles="reassignTargetRoles"
			@confirm="confirmReassignDelete"
			@update:model-value="(open?: boolean) => !open && cancelReassign()"
		/>
	</RoleEditorLayout>
</template>

<style lang="css" module>
.presetsContainer {
	display: flex;
	gap: 8px;
}

/* Widen the delete tooltip so the message wraps to two lines instead of three.
   Teleported to body, so target it globally; the two-class selector outranks
   the design-system default max-width. */
:global(.n8n-tooltip.instanceRoleDeleteTooltip) {
	max-width: 260px;
}
</style>

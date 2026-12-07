<script lang="ts" setup>
import { computed, onMounted, provide, ref } from 'vue';
import { useI18n } from '@n8n/i18n';
import { useMessage } from '@/app/composables/useMessage';
import type { IUpdateInformation } from '@/Interface';
import type { SecretProviderTypeResponse } from '@n8n/api-types';
import type { IParameterLabel } from 'n8n-workflow';
import {
	SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
	MODAL_CONFIRM,
	DELETE_SECRETS_PROVIDER_MODAL_KEY,
} from '@/app/constants';
import SaveButton from '@/app/components/SaveButton.vue';
import SecretsProviderImage from './SecretsProviderImage.ee.vue';
import ParameterInputExpanded from '@/features/ndv/parameters/components/ParameterInputExpanded.vue';
import { useConnectionModal } from '@/features/integrations/secretsProviders.ee/composables/useConnectionModal.ee';
import {
	N8nCallout,
	N8nCombobox2,
	N8nDialog,
	N8nDialogBody,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIcon,
	N8nIconButton,
	N8nInput,
	N8nInputLabel,
	N8nMenuItem,
	N8nNotice,
	N8nSelect2,
	N8nText,
	N8nInfoTip,
	N8nTooltip,
	updatedIconSet,
	type ComboboxItem,
	type ComboboxSeparatorItem,
	type IMenuItem,
	type IconName,
	type IconOrEmoji,
	type SelectValue,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { ParameterSelectV2Key } from '@/app/constants/injectionKeys';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import Banner from '@/app/components/Banner.vue';
import type { ProjectSharingData } from '@/features/collaboration/projects/projects.types';

defineOptions({ inheritAttrs: false });

// Props
const props = withDefaults(
	defineProps<{
		modalName: string;
		data?: {
			activeTab?: string;
			providerKey?: string;
			providerTypes?: SecretProviderTypeResponse[];
			existingProviderNames?: string[];
			projectId?: string;
			onClose?: () => void;
		};
	}>(),
	{
		data: () => ({
			activeTab: 'connection',
		}),
	},
);

// Composables
const i18n = useI18n();
const { confirm } = useMessage();
const projectsStore = useProjectsStore();
const uiStore = useUIStore();
const modalOpen = computed(
	() => uiStore.modalsById[SECRETS_PROVIDER_CONNECTION_MODAL_KEY]?.open === true,
);
const settingsStore = useSettingsStore();

// Constants
const LABEL_SIZE: IParameterLabel = { size: 'medium' };
const internalActiveTab = ref(props.data?.activeTab ?? 'connection');
const contentArea = ref<HTMLElement>();

// Modal state
const providerTypes = computed(() => props.data.providerTypes ?? []);
const providerKey = computed(() => props.data.providerKey ?? '');
const existingProviderNames = computed(() => props.data.existingProviderNames ?? []);
const projectId = computed(() => props.data.projectId);

// Nested provider fields reuse the node parameter form. This opts those selects into Select2.
provide(ParameterSelectV2Key, true);

const modal = useConnectionModal({
	providerTypes,
	providerKey,
	existingProviderNames,
	projectId: projectId.value,
});

const tabNavigationEnabled =
	(settingsStore.moduleSettings['external-secrets']?.forProjects ?? false) &&
	modal.canShareGlobally.value;

const ACTIVE_TAB = computed({
	get: () => (tabNavigationEnabled ? internalActiveTab.value : 'connection'),
	set: (value) => {
		if (tabNavigationEnabled) {
			// Additional frontend validation to ensure that other
			// tabs than 'connection' are only accessible when project-scoped secrets
			// are enabled and the user has global update permission.
			internalActiveTab.value = value;
		}
	},
});

const sidebarItems = computed(() => {
	const menuItems: IMenuItem[] = [
		{
			id: 'connection',
			label: i18n.baseText('settings.secretsProviderConnections.modal.items.connection'),
			position: 'top',
		},
		{
			id: 'sharing',
			label: i18n.baseText('settings.secretsProviderConnections.modal.items.scope'),
			position: 'top',
		},
	];

	return menuItems;
});

/** Select2 and Combobox2 cannot store an empty string, so Global uses this value. */
const GLOBAL_SCOPE_VALUE = 'global';

const scopeOptions = computed<Array<{ value: string; label: string; icon: IconOrEmoji }>>(() => {
	const options: Array<{ value: string; label: string; icon: IconOrEmoji }> = [
		{
			value: '',
			label: i18n.baseText('settings.secretsProviderConnections.modal.scope.global'),
			icon: { type: 'icon', value: 'globe' },
		},
	];

	options.push(
		...projectsStore.teamProjects.map((project: ProjectSharingData) => {
			const icon = (project.icon ?? {
				type: 'icon' as const,
				value: 'layer-group',
			}) as IconOrEmoji;
			return {
				value: project.id,
				label: project.name ?? project.id,
				icon,
			};
		}),
	);

	return options;
});

const scopeSelectValue = computed(() =>
	modal.isSharedGlobally.value ? '' : (modal.projectIds.value[0] ?? ''),
);

const scopeModelValue = computed(() =>
	scopeSelectValue.value === '' ? GLOBAL_SCOPE_VALUE : scopeSelectValue.value,
);

function isIconName(value: string): value is IconName {
	return value in updatedIconSet;
}

/** The closed field draws the leading slot only when the item has an icon. */
function closedFieldIcon(icon: IconOrEmoji): IconName {
	if (icon.type === 'icon' && isIconName(icon.value)) return icon.value;
	// An emoji has no icon name. Any real name keeps the leading slot.
	return 'layers';
}

const scopeItems = computed((): ComboboxItem[] => {
	const [global, ...projects] = scopeOptions.value.map((option) => ({
		value: option.value === '' ? GLOBAL_SCOPE_VALUE : option.value,
		label: option.label,
		icon: closedFieldIcon(option.icon),
	}));
	if (!global || projects.length === 0) return global ? [global] : [];
	const separator: ComboboxSeparatorItem = { type: 'separator' };
	return [global, separator, ...projects];
});

function scopeIcon(value: string | number | undefined) {
	const stored = value === GLOBAL_SCOPE_VALUE ? '' : String(value ?? '');
	return scopeOptions.value.find((option) => option.value === stored)?.icon;
}

function handleScopeSelect(value: string | string[] | undefined) {
	if (value === GLOBAL_SCOPE_VALUE) {
		modal.setScopeState([], true);
		return;
	}
	if (typeof value !== 'string') return;
	modal.setScopeState([value], false);
}

// Handlers
function handleConnectionNameUpdate(value: string) {
	modal.connectionName.value = value;
	modal.connectionNameBlurred.value = false;
}

function handleConnectionNameBlur() {
	modal.connectionNameBlurred.value = true;
}

function handleProviderTypeChange(value: SelectValue | undefined) {
	if (typeof value !== 'string') return;
	modal.selectProviderType(value);
}

function handleSettingChange(update: IUpdateInformation) {
	modal.updateSettings(update.name, update.value);
}

async function handleSave() {
	await modal.saveConnection();
	if (contentArea.value) contentArea.value.scrollTop = 0;
}

function handleDelete() {
	if (!modal.providerKey.value) return;

	const deleteProjectId =
		modal.connectionProjects.value.length > 0 ? modal.connectionProjects.value[0].id : undefined;

	uiStore.openModalWithData({
		name: DELETE_SECRETS_PROVIDER_MODAL_KEY,
		data: {
			providerKey: modal.providerKey.value,
			providerName: modal.connectionName.value,
			secretsCount: modal.providerSecretsCount.value ?? 0,
			projectId: deleteProjectId,
			onConfirm: () => {
				props.data.onClose?.();
				void closeDialog();
			},
		},
	});
}

async function handleBeforeClose() {
	if (modal.hasUnsavedChanges.value) {
		const result = await confirm(
			i18n.baseText('settings.secretsProviderConnections.modal.unsavedChanges.text'),
			{
				title: i18n.baseText('settings.secretsProviderConnections.modal.unsavedChanges.title'),
				confirmButtonText: i18n.baseText('generic.keepEditing'),
				cancelButtonText: i18n.baseText('generic.close'),
			},
		);

		if (result === MODAL_CONFIRM) {
			return false;
		}
	}

	props.data.onClose?.();
	return true;
}

async function closeDialog() {
	if ((await handleBeforeClose()) === false) return;
	uiStore.closeModal(SECRETS_PROVIDER_CONNECTION_MODAL_KEY);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) void closeDialog();
}

onMounted(async () => {
	if (providerTypes.value.length === 0) return;

	if (modal.isEditMode.value) {
		await Promise.all([modal.loadConnection()]);
	}
});
</script>

<template>
	<N8nDialog
		v-if="providerTypes.length"
		:open="modalOpen"
		size="2xlarge"
		:container-class="$style.secretsProviderConnectionModal"
		@update:open="onDialogOpenUpdate"
	>
		<N8nDialogHeader
			:class="$style.dialogHeader"
			:data-test-id="`${SECRETS_PROVIDER_CONNECTION_MODAL_KEY}-modal`"
		>
			<div :class="$style.info">
				<div :class="$style.icon">
					<SecretsProviderImage
						v-if="modal.selectedProviderType.value"
						:provider="modal.selectedProviderType.value"
						:class="$style.headerIcon"
					/><N8nIcon v-else icon="vault" width="24" height="24" />
				</div>
				<div :class="$style.name">
					<N8nDialogTitle
						v-if="modal.providerKey.value"
						:class="$style.providerName"
						:title="modal.providerKey.value"
					>
						{{ modal.providerKey.value }}
					</N8nDialogTitle>
					<N8nDialogTitle v-else>
						{{
							modal.selectedProviderType.value?.displayName ??
							i18n.baseText('settings.secretsProviderConnections.modal.providerType.placeholder')
						}}
					</N8nDialogTitle>
					<N8nText v-if="modal.providerKey.value" size="small" color="text-light">
						{{
							modal.selectedProviderType.value?.displayName ??
							i18n.baseText('settings.secretsProviderConnections.modal.providerType.placeholder')
						}}
					</N8nText>
				</div>
			</div>
			<div v-if="!modal.isReadOnly.value" :class="$style.actions">
				<N8nTooltip as-child placement="left">
					<N8nIconButton
						v-if="modal.isEditMode.value && modal.canDelete.value"
						:title="i18n.baseText('generic.delete')"
						icon="trash-2"
						variant="ghost"
						:disabled="modal.isSaving.value"
						focusable-when-disabled
						data-test-id="secrets-provider-delete-button"
						@click="handleDelete"
					/>
					<template #content>{{ i18n.baseText('generic.delete') }}</template>
				</N8nTooltip>
				<SaveButton
					:saved="!modal.hasUnsavedChanges.value && modal.isEditMode.value"
					:is-saving="modal.isSaving.value"
					:disabled="!modal.canSave.value"
					:saving-label="i18n.baseText('settings.secretsProviderConnections.modal.saving')"
					data-test-id="secrets-provider-connection-save-button"
					@click="handleSave"
				/>
			</div>
		</N8nDialogHeader>
		<N8nDialogBody :class="$style.body">
			<div :class="$style.modalLayout">
				<nav v-if="tabNavigationEnabled" :class="$style.sidebar">
					<N8nMenuItem
						v-for="item in sidebarItems"
						:key="item.id"
						:item="item"
						:active="ACTIVE_TAB === item.id"
						:data-test-id="`sidebar-item-${item.id}`"
						@click="ACTIVE_TAB = item.id"
					/>
				</nav>

				<div ref="contentArea" :class="$style.contentArea">
					<div v-if="modal.connection.isLoading.value">
						<N8nLoading variant="p" :rows="4" />
					</div>
					<div v-else>
						<!-- Connection Tab Content -->
						<div v-if="ACTIVE_TAB === 'connection'" :class="$style.mainContent">
							<div>
								<N8nNotice
									v-if="modal.isReadOnly.value"
									class="mb-l"
									data-test-id="secrets-provider-read-only-notice"
									:content="
										i18n.baseText(
											modal.isSharedGlobally.value && modal.canShareGlobally.value
												? 'settings.secretsProviderConnections.modal.readOnly.notice.admin'
												: 'settings.secretsProviderConnections.modal.readOnly.notice.noPermission',
										)
									"
								/>

								<!-- Connection State Callouts -->
								<N8nCallout
									v-if="modal.connection.connectionState.value === 'connected'"
									theme="success"
									class="mb-l"
									data-test-id="connection-success-callout"
								>
									<div>
										<p>
											{{
												i18n.baseText(
													'settings.secretsProviderConnections.modal.testConnection.success.serviceEnabled',
													{
														interpolate: {
															count: modal.providerSecretsCount.value,
															providerName: modal.connectionName.value,
														},
													},
												)
											}}
										</p>
										<p>
											{{
												i18n.baseText(
													'settings.secretsProviderConnections.modal.testConnection.success.reference',
												)
											}}
										</p>
										<code :class="$style.expressionExample">{{
											modal.expressionExample.value
										}}</code>
									</div>
								</N8nCallout>

								<Banner
									v-else-if="modal.connection.connectionState.value === 'error'"
									class="mb-l"
									data-test-id="connection-error-banner"
									theme="danger"
									:message="
										i18n.baseText('settings.secretsProviderConnections.modal.testConnection.error')
									"
									:details="modal.connection.connectionError.value"
								/>

								<fieldset :disabled="modal.isReadOnly.value">
									<!-- Provider Name Input -->
									<div class="mb-l">
										<N8nInputLabel
											:label="
												i18n.baseText('settings.secretsProviderConnections.modal.connectionName')
											"
										/>
										<N8nInput
											data-test-id="provider-name"
											:model-value="modal.connectionName.value"
											:readonly="modal.isEditMode.value"
											:disabled="modal.isEditMode.value"
											aria-required="true"
											placeholder="myVault"
											@update:model-value="handleConnectionNameUpdate"
											@blur="handleConnectionNameBlur"
										/>
										<N8nText
											v-if="
												modal.connectionNameError.value &&
												modal.connectionNameBlurred.value &&
												!modal.isEditMode.value
											"
											size="small"
											color="danger"
											:class="$style.headerHint"
										>
											{{ modal.connectionNameError.value }}
										</N8nText>
										<N8nText
											v-else-if="!modal.isEditMode.value"
											size="small"
											color="text-light"
											:class="$style.headerHint"
										>
											{{
												i18n.baseText(
													'settings.secretsProviderConnections.modal.connectionName.hint',
												)
											}}
										</N8nText>
									</div>

									<!-- Provider Type Selector -->
									<div class="mb-l">
										<N8nInputLabel
											:label="
												i18n.baseText('settings.secretsProviderConnections.modal.providerType')
											"
										/>
										<N8nSelect2
											data-test-id="provider-type-select"
											:items="modal.providerTypeOptions.value"
											:model-value="modal.selectedProviderType.value?.type"
											:disabled="modal.isEditMode.value"
											size="large"
											@update:model-value="handleProviderTypeChange"
										/>
									</div>

									<!-- Dynamic Fields -->
									<form
										v-for="property in modal.selectedProviderType.value?.properties"
										v-show="modal.shouldDisplayProperty(property)"
										:key="property.name"
										autocomplete="off"
										@submit.prevent
									>
										<N8nNotice v-if="property.type === 'notice'" :content="property.displayName" />
										<ParameterInputExpanded
											v-else
											:ref="(el) => modal.setParameterValidationState(property.name, el)"
											class="mb-l"
											:parameter="property"
											:value="modal.connectionSettings.value[property.name]"
											:label="LABEL_SIZE"
											event-source="secrets-provider-connection"
											@update="handleSettingChange"
										/>
									</form>
								</fieldset>
							</div>
						</div>

						<!-- Scope Tab Content (edit mode only) -->
						<div v-if="ACTIVE_TAB === 'sharing' && modal.isEditMode" :class="$style.mainContent">
							<div>
								<N8nInfoTip :bold="false" class="mb-s">
									{{ i18n.baseText('settings.secretsProviderConnections.modal.scope.info') }}
								</N8nInfoTip>
								<N8nInputLabel
									:label="i18n.baseText('settings.secretsProviderConnections.modal.scope.label')"
								>
									<N8nCombobox2
										:model-value="scopeModelValue"
										:items="scopeItems"
										size="large"
										:disabled="!modal.canUpdate.value || modal.isScopedMode.value"
										data-test-id="secrets-provider-scope-select"
										@update:model-value="handleScopeSelect"
									>
										<template #item-leading="{ item, ui }">
											<N8nText
												v-if="scopeIcon(item.value)?.type === 'emoji'"
												:class="[$style.menuItemEmoji, ui.class]"
											>
												{{ scopeIcon(item.value)?.value }}
											</N8nText>
											<N8nIcon
												v-else-if="scopeIcon(item.value)?.type === 'icon'"
												:class="ui.class"
												:icon="scopeIcon(item.value)!.value"
											/>
										</template>
									</N8nCombobox2>
								</N8nInputLabel>
							</div>
						</div>
					</div>
				</div>
			</div>
		</N8nDialogBody>
	</N8nDialog>
</template>

<style module lang="scss">
.icon {
	width: 1.5rem;
	height: 1.5rem;
	min-width: 1.5rem;
	display: flex;
	align-items: center;
	margin-right: var(--spacing--xs);
}

.name {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.providerName {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.headerHint {
	margin-top: var(--spacing--4xs);
	display: block;
}

.dialogHeader {
	align-items: center;
}

.secretsProviderConnectionModal {
	height: min(600px, calc(100dvh - var(--spacing--lg)));
	max-height: calc(100dvh - var(--spacing--lg));
	--n8n-dialog-close--inset-block-start: calc(
		var(--n8n-dialog-region--padding) + (var(--height--md) - var(--n8n-dialog-close--size)) / 2
	);
}

.body {
	flex: 1 1 auto;
	padding: 0;
	overflow: hidden;
	border-block: var(--border);
}

.modalLayout {
	display: flex;
	flex: 1 1 auto;
	overflow: hidden;
}

.sidebar {
	display: flex;
	flex: 0 0 calc(var(--spacing--4xl) + var(--spacing--3xl));
	flex-direction: column;
	min-height: 0;
	overflow: auto;
	padding: var(--spacing--xs);
	border-inline-end: var(--border);

	ul {
		padding: 0 !important;
	}
}

.info {
	display: flex;
	align-items: center;
	flex-direction: row;
	flex-grow: 1;
	min-width: 0;
}

.actions {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.contentArea {
	flex: 1 1 auto;
	min-width: 0;
	min-height: 0;
	overflow: auto;
	padding: var(--n8n-dialog-region--padding, var(--spacing--md));
}

.mainContent {
	flex: 1;
	/* Previous tab padding. No spacing token for 60px. */
	padding-bottom: 60px;
	padding-inline: var(--spacing--xs);
}

.expressionExample {
	display: block;
	margin-top: var(--spacing--4xs);
}

.menuItemEmoji {
	font-size: var(--font-size--sm);
	line-height: 1;
}
</style>

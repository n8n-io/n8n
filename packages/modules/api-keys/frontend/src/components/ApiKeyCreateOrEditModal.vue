<script lang="ts" setup>
import ApiKeyScopes from './ApiKeyScopes.vue';
import RevokeApiKeyConfirmModal from './RevokeApiKeyConfirmModal.vue';
import { API_KEY_CREATE_OR_EDIT_MODAL_KEY } from '../apiKeys.constants';
import { isApiKeyExpired } from '../apiKeys.utils';
import { computed, onMounted, ref } from 'vue';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useApiKeysStore } from '../apiKeys.store';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import type { BaseTextKey } from '@n8n/i18n';
import { DateTime } from 'luxon';
import type { ApiKey, ApiKeyWithRawValue, CreateApiKeyRequestDto } from '@n8n/api-types';
import type { ApiKeyScope } from '@n8n/permissions';

import { ElDatePicker } from 'element-plus';
import {
	N8nButton,
	N8nCopyInput,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputLabel,
	N8nText,
} from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';

defineOptions({ inheritAttrs: false });
const EXPIRATION_OPTIONS = {
	'7_DAYS': 7,
	'30_DAYS': 30,
	'60_DAYS': 60,
	'90_DAYS': 90,
	CUSTOM: 1,
	NO_EXPIRATION: 0,
};

const API_KEY_DATE_FORMAT = 'ccc, MMM d yyyy';

const i18n = useI18n();
const telemetry = useTelemetry();
const { showError, showMessage } = useToast();

const modalCloser = capabilityRegistry.use(capabilities.modalCloser);
const rootStore = useRootStore();
const apiKeysStore = useApiKeysStore();
const { createApiKey, updateApiKey, deleteApiKey, apiKeysById, availableScopes } = apiKeysStore;
const usersStore = useUsersStore();
const rbacStore = useRBACStore();
const documentTitle = useDocumentTitle({
	releaseChannel: useSettingsStore().settings.releaseChannel,
});

const label = ref('');
const inputRef = ref<InstanceType<typeof N8nInput> | null>(null);
const expirationDaysFromNow = ref(EXPIRATION_OPTIONS['30_DAYS']);
const newApiKey = ref<ApiKeyWithRawValue | null>(null);
const loading = ref(false);
const rawApiKey = ref('');
const customExpirationDate = ref('');
const showExpirationDateSelector = ref(false);
const apiKeyCreationDate = ref('');
const selectedScopes = ref<ApiKeyScope[]>([]);

const showRevokeConfirm = ref(false);
const revoking = ref(false);

const calculateExpirationDate = (daysFromNow: number) => {
	const date = DateTime.now()
		.setZone(rootStore.timezone)
		.startOf('day')
		.plus({ days: daysFromNow });
	return date;
};

const getExpirationOptionLabel = (value: number) => {
	if (EXPIRATION_OPTIONS.CUSTOM === value) {
		return i18n.baseText('settings.api.view.modal.form.expiration.custom');
	}

	if (EXPIRATION_OPTIONS.NO_EXPIRATION === value) {
		return i18n.baseText('settings.api.view.modal.form.expiration.none');
	}

	return i18n.baseText('settings.api.view.modal.form.expiration.days', {
		interpolate: {
			numberOfDays: value,
		},
	});
};

const expirationDate = ref(
	calculateExpirationDate(expirationDaysFromNow.value).toFormat(API_KEY_DATE_FORMAT),
);

// `DynamicModalLoader` passes the modal state as props. The openers put `mode`,
// `activeId` and `rotatedApiKey` in `data`.
const props = defineProps<{
	open?: boolean;
	data?: {
		mode?: 'new' | 'edit';
		activeId?: string | null;
		/** When set, the modal opens straight into the created view to show a freshly rotated key. */
		rotatedApiKey?: ApiKeyWithRawValue | null;
	};
}>();

const mode = computed(() => (props.data?.mode === 'edit' ? 'edit' : 'new'));
const activeId = computed(() => props.data?.activeId ?? '');
const rotatedApiKey = computed(() => props.data?.rotatedApiKey ?? null);
const modalOpen = computed(() => props.open === true);

const allFormFieldsAreSet = computed(() => {
	const isExpirationDateSet =
		expirationDaysFromNow.value === EXPIRATION_OPTIONS.NO_EXPIRATION ||
		(expirationDaysFromNow.value === EXPIRATION_OPTIONS.CUSTOM && customExpirationDate.value) ||
		expirationDate.value;

	return (
		label.value &&
		selectedScopes.value.length > 0 &&
		(mode.value === 'edit' ? true : isExpirationDateSet)
	);
});

const currentApiKey = computed<ApiKey | null>(() =>
	mode.value === 'edit' ? (apiKeysById[activeId.value] ?? null) : null,
);

const isOwnKey = computed(() => {
	const apiKey = currentApiKey.value;
	if (!apiKey?.owner || !usersStore.currentUser) return true;
	return apiKey.owner.id === usersStore.currentUser.id;
});

// Someone else's key is always view-only; own keys become view-only when the
// role doesn't allow editing them.
const isReadOnly = computed(() => {
	if (!currentApiKey.value) return false;
	return !isOwnKey.value || !rbacStore.hasScope('apiKey:update');
});

// Copy for "expires on X" / "expired on X" / "never expires", shared by the
// create-form hint and the read-only edit view so the two can't drift.
const expirationCopy = (expirationDate: string, expired = false) =>
	i18n.baseText(
		expired
			? 'settings.api.view.modal.form.expirationText.expired'
			: 'settings.api.view.modal.form.expirationText',
		{ interpolate: { expirationDate } },
	);
const neverExpiresCopy = () => i18n.baseText('settings.api.view.modal.form.expirationText.never');

// Helper copy under the expiration select. Always present so "Never" explains
// itself (the key stays active until revoked) instead of silently clearing.
const expirationHint = computed(() => {
	if (expirationDaysFromNow.value === EXPIRATION_OPTIONS.NO_EXPIRATION) return neverExpiresCopy();
	return expirationDate.value ? expirationCopy(expirationDate.value) : '';
});

// Expiration can't be changed after creation, so edit/view modes surface it as
// read-only text using the same copy as the create form.
const editExpirationText = computed(() => {
	const apiKey = currentApiKey.value;
	if (!apiKey) return '';
	if (!apiKey.expiresAt) return neverExpiresCopy();
	return expirationCopy(
		DateTime.fromSeconds(apiKey.expiresAt).toFormat(API_KEY_DATE_FORMAT),
		isApiKeyExpired(apiKey),
	);
});

const isCustomDateInThePast = (date: Date) => Date.now() > date.getTime();

onMounted(() => {
	documentTitle.set(i18n.baseText('settings.api'));

	if (rotatedApiKey.value) {
		newApiKey.value = rotatedApiKey.value;
		rawApiKey.value = rotatedApiKey.value.rawApiKey;
		return;
	}

	setTimeout(() => {
		inputRef.value?.focus();
	});

	if (mode.value === 'edit') {
		const apiKey = apiKeysById[activeId.value];
		label.value = apiKey.label ?? '';
		apiKeyCreationDate.value = getApiKeyCreationTime(apiKey);
		selectedScopes.value = apiKey.scopes.filter((scope) => availableScopes.includes(scope));
	} else {
		selectedScopes.value = [...availableScopes];
	}
});

function onInput(value: string): void {
	label.value = value;
}

function onScopeSelectionChanged(scopes: ApiKeyScope[]) {
	selectedScopes.value = scopes;
}

const getApiKeyCreationTime = (apiKey: ApiKey): string => {
	const time = DateTime.fromMillis(Date.parse(apiKey.createdAt)).toFormat(API_KEY_DATE_FORMAT);
	return i18n.baseText('settings.api.creationTime', { interpolate: { time } });
};

async function onEdit() {
	try {
		loading.value = true;
		await updateApiKey(activeId.value, { label: label.value, scopes: selectedScopes.value });
		showMessage({
			type: 'success',
			title: i18n.baseText('settings.api.update.toast'),
		});
		closeDialog();
	} catch (error) {
		showError(error, i18n.baseText('settings.api.edit.error'));
	} finally {
		loading.value = false;
	}
}

async function closeDialog() {
	modalCloser.closeModal(API_KEY_CREATE_OR_EDIT_MODAL_KEY);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) void closeDialog();
}

const onSave = async () => {
	if (!label.value) {
		return;
	}

	let expirationUnixTimestamp = null;

	if (expirationDaysFromNow.value === EXPIRATION_OPTIONS.CUSTOM) {
		expirationUnixTimestamp = parseInt(customExpirationDate.value, 10);
	} else if (expirationDaysFromNow.value !== EXPIRATION_OPTIONS.NO_EXPIRATION) {
		expirationUnixTimestamp = calculateExpirationDate(expirationDaysFromNow.value).toUnixInteger();
	}

	const payload: CreateApiKeyRequestDto = {
		label: label.value,
		expiresAt: expirationUnixTimestamp,
		scopes: selectedScopes.value,
	};

	try {
		loading.value = true;
		newApiKey.value = await createApiKey(payload);
		rawApiKey.value = newApiKey.value.rawApiKey;

		showMessage({
			type: 'success',
			title: i18n.baseText('settings.api.create.toast'),
		});
	} catch (error) {
		showError(error, i18n.baseText('settings.api.create.error'));
	} finally {
		loading.value = false;
	}
};

const API_KEY_VISIBLE_CHARS_PER_SIDE = 30;

// Middle-truncated display value: the key's start and end stay visible so the
// user can eyeball what they copied, while the input never holds the full key.
const apiKeyDisplay = computed(() => {
	const raw = rawApiKey.value;
	const visible = API_KEY_VISIBLE_CHARS_PER_SIDE;
	return raw.length > visible * 2 ? `${raw.slice(0, visible)}...${raw.slice(-visible)}` : raw;
});

function onApiKeyCopied() {
	showMessage({
		title: i18n.baseText('settings.api.view.copy.toast'),
		type: 'success',
	});
}

const modalTitle = computed(() => {
	if (rotatedApiKey.value) {
		return i18n.baseText('settings.api.rotate.success.title');
	}
	if (isReadOnly.value) {
		// Own key that the role can't edit vs. a key owned by someone else.
		return isOwnKey.value || !currentApiKey.value?.owner
			? i18n.baseText('settings.api.view.modal.title.readonly.own')
			: i18n.baseText('settings.api.view.modal.title.readonly', {
					interpolate: { email: currentApiKey.value.owner.email },
				});
	}
	let path = 'edit';
	if (mode.value === 'new') {
		if (newApiKey.value) {
			path = 'created';
		} else {
			path = 'create';
		}
	}
	return i18n.baseText(`settings.api.view.modal.title.${path}` as BaseTextKey);
});

async function onRevokeConfirm() {
	if (!currentApiKey.value) return;
	revoking.value = true;
	try {
		await deleteApiKey(activeId.value);
		showMessage({ type: 'success', title: i18n.baseText('settings.api.revoke.toast') });
		showRevokeConfirm.value = false;
		closeDialog();
	} catch (error) {
		showError(error, i18n.baseText('settings.api.delete.error'));
	} finally {
		revoking.value = false;
		telemetry.track('User clicked delete API key button', { is_own: false });
	}
}

const onSelect = (value: number) => {
	if (value === EXPIRATION_OPTIONS.CUSTOM) {
		showExpirationDateSelector.value = true;
		expirationDate.value = '';
		return;
	}

	if (value !== EXPIRATION_OPTIONS.NO_EXPIRATION) {
		expirationDate.value = calculateExpirationDate(value).toFormat(API_KEY_DATE_FORMAT);
		showExpirationDateSelector.value = false;
		return;
	}

	expirationDate.value = '';
	showExpirationDateSelector.value = false;
};

async function handleEnterKey(event: KeyboardEvent) {
	if (event.key === 'Enter') {
		if (isReadOnly.value) return;
		if (mode.value === 'new') {
			await onSave();
		} else {
			await onEdit();
		}
	}
}
</script>

<template>
	<N8nDialog
		:open="modalOpen"
		size="xlarge"
		:header="modalTitle"
		:close-on-overlay-click="false"
		@update:open="onDialogOpenUpdate"
	>
		<N8nDialogBody>
			<div :data-test-id="`${API_KEY_CREATE_OR_EDIT_MODAL_KEY}-modal`">
				<div @keyup.enter="handleEnterKey">
					<div v-if="newApiKey" :class="$style.createdView">
						<N8nText size="small">{{ i18n.baseText('settings.api.view.copy') }}</N8nText>
						<N8nCopyInput
							:value="rawApiKey"
							:display-value="apiKeyDisplay"
							:label="i18n.baseText('generic.apiKey')"
							size="large"
							:copy-label="i18n.baseText('generic.copy')"
							:copied-label="i18n.baseText('generic.copiedToClipboard')"
							redact
							data-test-id="copy-input"
							@copy="onApiKeyCopied"
						/>
					</div>

					<div v-else :class="$style.form">
						<N8nInputLabel
							:label="i18n.baseText('settings.api.view.modal.form.label')"
							color="text-dark"
						>
							<N8nInput
								ref="inputRef"
								required
								:model-value="label"
								size="large"
								type="text"
								:placeholder="i18n.baseText('settings.api.view.modal.form.label.placeholder')"
								:maxlength="50"
								:disabled="isReadOnly"
								data-test-id="api-key-label"
								@update:model-value="onInput"
							/>
						</N8nInputLabel>
						<div v-if="mode === 'new'" :class="$style.expirationSection">
							<N8nInputLabel
								:label="i18n.baseText('settings.api.view.modal.form.expiration')"
								color="text-dark"
							>
								<N8nSelect
									v-model="expirationDaysFromNow"
									size="large"
									filterable
									readonly
									:teleported="false"
									data-test-id="expiration-select"
									@update:model-value="onSelect"
								>
									<N8nOption
										v-for="key in Object.keys(EXPIRATION_OPTIONS)"
										:key="key"
										:value="EXPIRATION_OPTIONS[key as keyof typeof EXPIRATION_OPTIONS]"
										:label="
											getExpirationOptionLabel(
												EXPIRATION_OPTIONS[key as keyof typeof EXPIRATION_OPTIONS],
											)
										"
									>
									</N8nOption>
								</N8nSelect>
							</N8nInputLabel>
							<ElDatePicker
								v-if="showExpirationDateSelector"
								v-model="customExpirationDate"
								type="date"
								:teleported="false"
								placeholder="yyyy-mm-dd"
								value-format="X"
								:disabled-date="isCustomDateInThePast"
							/>
							<N8nText
								v-if="expirationHint"
								size="small"
								color="text-light"
								data-test-id="api-key-expiration-hint"
							>
								{{ expirationHint }}
							</N8nText>
						</div>
						<N8nInputLabel
							v-else
							:label="i18n.baseText('settings.api.view.modal.form.expiration')"
							color="text-dark"
						>
							<N8nText size="small" color="text-light" data-test-id="api-key-expiration-readonly">
								{{ editExpirationText }}
							</N8nText>
						</N8nInputLabel>
						<ApiKeyScopes
							v-model="selectedScopes"
							:available-scopes="availableScopes"
							:disabled="isReadOnly"
							@update:model-value="onScopeSelectionChanged"
						/>
					</div>
					<RevokeApiKeyConfirmModal
						:api-key="currentApiKey"
						:open="showRevokeConfirm"
						:loading="revoking"
						:revoking-for-other="!isOwnKey"
						@confirm="onRevokeConfirm"
						@cancel="showRevokeConfirm = false"
						@update:open="showRevokeConfirm = $event"
					/>
				</div>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<div :class="$style.footer">
				<template v-if="isReadOnly">
					<div :class="$style.readonlyActions">
						<N8nButton
							variant="destructive"
							:label="i18n.baseText('settings.api.revoke.button')"
							data-test-id="api-key-readonly-revoke"
							@click="showRevokeConfirm = true"
						/>
						<N8nButton
							variant="outline"
							:label="i18n.baseText('settings.api.view.modal.close.button')"
							data-test-id="api-key-readonly-close"
							@click="closeDialog"
						/>
					</div>
					<N8nText size="small" color="text-light">{{ apiKeyCreationDate }}</N8nText>
				</template>
				<template v-else>
					<N8nButton
						v-if="mode === 'new' && !newApiKey"
						:loading="loading"
						:disabled="!allFormFieldsAreSet"
						:label="i18n.baseText('settings.api.view.modal.save.button')"
						@click="onSave"
					/>
					<N8nButton
						v-else-if="mode === 'new'"
						:label="i18n.baseText('settings.api.view.modal.done.button')"
						@click="closeDialog"
					/>
					<N8nButton
						v-if="mode === 'edit'"
						:disabled="!allFormFieldsAreSet"
						:label="i18n.baseText('settings.api.view.modal.save.button')"
						@click="onEdit"
					/>
					<N8nText v-if="mode === 'edit'" size="small" color="text-light">{{
						apiKeyCreationDate
					}}</N8nText>
				</template>
			</div>
		</N8nDialogFooter>
	</N8nDialog>
</template>
<style module lang="scss">
.notice {
	margin: 0;
}

.createdView {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.expirationSection {
	display: flex;
	flex-direction: column;
	align-items: stretch;
	gap: var(--spacing--3xs);
}

.footer {
	display: flex;
	flex-direction: row-reverse;
	justify-content: space-between;
	align-items: center;
	gap: var(--spacing--2xs);
}

.readonlyActions {
	display: flex;
	gap: var(--spacing--2xs);
	align-items: center;
}
</style>

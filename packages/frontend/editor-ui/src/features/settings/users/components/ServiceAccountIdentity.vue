<script lang="ts" setup>
import { computed, ref, watch, type Ref } from 'vue';
import dateformat from 'dateformat';
import type { ServiceAccountResponse } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nCopyInput,
	N8nInput,
	N8nSelect2,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { type UpdateServiceAccountPayload, updateServiceAccount } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useServiceAccountRoles } from '@/features/settings/users/composables/useServiceAccountRoles';
import { hasPermission } from '@/app/utils/rbac/permissions';

const props = defineProps<{
	account: ServiceAccountResponse;
}>();

const emit = defineEmits<{
	/** The account after a change. The page shows the new name and description. */
	updated: [account: ServiceAccountResponse];
}>();

const i18n = useI18n();
const rootStore = useRootStore();
const { showToast, showError } = useToast();
const { roleOptions, roleDescription } = useServiceAccountRoles();

const canUpdate = computed(() =>
	hasPermission(['rbac'], { rbac: { scope: 'serviceAccount:update' } }),
);

const name = ref('');
const description = ref('');
const role = ref('');
/** Shown after the name is cleared. The name is not saved until it is valid. */
const nameError = ref<string | null>(null);

type Field = keyof UpdateServiceAccountPayload;
const FIELDS: Field[] = ['name', 'description', 'role'];
const fieldRefs: Record<Field, Ref<string>> = { name, description, role };

function savedValue(account: ServiceAccountResponse, field: Field): string {
	return field === 'description' ? (account.description ?? '') : account[field];
}

/**
 * The value of each field that the server has, or will have when the queued saves end. A change
 * is compared with this value and not with the account, because the account changes only when a
 * save returns. Thus a change back to the saved value while a save runs is saved too.
 */
const committed: Record<Field, string> = { name: '', description: '', role: '' };
/** The number of queued saves of each field. */
const pending: Record<Field, number> = { name: 0, description: 0, role: 0 };
/** The newest account that a save returned or that the page gave. */
let serverAccount = props.account;

/**
 * A field follows the account only while the user has not changed it and no save of it runs.
 * Thus a save of one field, or a reload after a disable, does not remove what the user types in
 * another field.
 */
watch(
	() => props.account,
	(next, previous) => {
		serverAccount = next;
		for (const field of FIELDS) {
			if (pending[field] > 0) continue;
			const value = fieldRefs[field];
			if (!previous || value.value === committed[field]) value.value = savedValue(next, field);
			committed[field] = savedValue(next, field);
		}
	},
	{ immediate: true },
);

watch(name, () => {
	nameError.value = null;
});

/** The saves run one after the other, so an older answer cannot replace a newer one. */
let saves: Promise<void> = Promise.resolve();

function save(field: Field, value: string): Promise<void> {
	committed[field] = value;
	pending[field]++;
	saves = saves.then(async () => await runSave(field, value));
	return saves;
}

/** Saves one field. On an error, the field shows its saved value again. */
async function runSave(field: Field, value: string) {
	try {
		const updated = await updateServiceAccount(rootStore.restApiContext, props.account.id, {
			[field]: value,
		});
		serverAccount = updated;
		pending[field]--;
		// The field shows the value of the server, unless the user changed it again.
		if (fieldRefs[field].value.trim() === value)
			fieldRefs[field].value = savedValue(updated, field);
		if (pending[field] === 0) committed[field] = savedValue(updated, field);
		emit('updated', updated);
		showToast({
			type: 'success',
			title: i18n.baseText('settings.serviceAccounts.identity.saved'),
			message: updated.name,
		});
	} catch (error) {
		pending[field]--;
		// A newer save of the field is still queued, and it decides the value. Only the last save
		// of the field restores the saved value.
		if (pending[field] === 0) {
			const saved = savedValue(serverAccount, field);
			if (fieldRefs[field].value.trim() === value) fieldRefs[field].value = saved;
			if (committed[field] === value) committed[field] = saved;
		}
		showError(error, i18n.baseText('settings.serviceAccounts.identity.saveError'));
	}
}

/** Saves the trimmed value when it changed. Otherwise the field shows the saved value. */
async function commit(field: Field, value: string) {
	if (value === committed[field]) {
		fieldRefs[field].value = value;
		return;
	}
	await save(field, value);
}

async function onNameBlur() {
	const trimmed = name.value.trim();
	if (!trimmed) {
		nameError.value = i18n.baseText('settings.serviceAccounts.createDialog.name.required');
		return;
	}
	await commit('name', trimmed);
}

async function onDescriptionBlur() {
	await commit('description', description.value.trim());
}

async function onRoleChange(value: string) {
	role.value = value;
	await commit('role', value);
}

const created = computed(() => {
	const date = dateformat(props.account.createdAt, 'd mmm yyyy');
	const creator = props.account.createdBy;
	if (!creator) return date;
	const creatorName =
		[creator.firstName, creator.lastName].filter(Boolean).join(' ') || creator.email || '';
	return creatorName
		? i18n.baseText('settings.serviceAccounts.identity.createdBy', {
				interpolate: { date, name: creatorName },
			})
		: date;
});
</script>

<template>
	<div data-test-id="service-account-identity">
		<N8nSettingsSection>
			<N8nSettingsRowGroup>
				<N8nSettingsRow :title="i18n.baseText('settings.serviceAccounts.identity.name')">
					<template #action>
						<div :class="$style.field">
							<N8nInput
								v-model="name"
								:maxlength="128"
								:disabled="!canUpdate"
								:aria-label="i18n.baseText('settings.serviceAccounts.identity.name')"
								:aria-invalid="nameError !== null"
								:aria-describedby="nameError ? 'service-account-identity-name-error' : undefined"
								data-test-id="service-account-identity-name"
								@blur="onNameBlur"
							/>
							<N8nText
								v-if="nameError"
								id="service-account-identity-name-error"
								step="xs"
								color="danger"
								tag="div"
								data-test-id="service-account-identity-name-error"
							>
								{{ nameError }}
							</N8nText>
						</div>
					</template>
				</N8nSettingsRow>
				<N8nSettingsRow
					:title="i18n.baseText('settings.serviceAccounts.identity.description')"
					layout="vertical"
				>
					<template #action>
						<N8nInput
							v-model="description"
							type="textarea"
							:rows="3"
							:maxlength="512"
							:disabled="!canUpdate"
							:aria-label="i18n.baseText('settings.serviceAccounts.identity.description')"
							data-test-id="service-account-identity-description"
							@blur="onDescriptionBlur"
						/>
					</template>
				</N8nSettingsRow>
				<N8nSettingsRow
					:title="i18n.baseText('settings.serviceAccounts.identity.role')"
					:description="roleDescription(role) ?? undefined"
				>
					<template #action>
						<!-- The menu is as wide as its labels, so long role names fit. -->
						<N8nSelect2
							:model-value="role"
							:items="roleOptions"
							variant="ghost"
							menu-width="content"
							align="end"
							:disabled="!canUpdate"
							:aria-label="i18n.baseText('settings.serviceAccounts.identity.role')"
							data-test-id="service-account-identity-role"
							@update:model-value="(value) => onRoleChange(String(value))"
						/>
					</template>
				</N8nSettingsRow>
			</N8nSettingsRowGroup>

			<!-- One section with two groups: the design system puts a small gap between groups. -->
			<N8nSettingsRowGroup>
				<N8nSettingsRow
					v-if="account.clientId"
					:title="i18n.baseText('settings.serviceAccounts.secrets.clientId')"
				>
					<template #action>
						<N8nCopyInput
							:value="account.clientId"
							:label="i18n.baseText('settings.serviceAccounts.secrets.clientId')"
							:copy-label="i18n.baseText('settings.serviceAccounts.createDialog.copy')"
							:copied-label="i18n.baseText('settings.serviceAccounts.createDialog.copied')"
							data-test-id="service-account-client-id"
						/>
					</template>
				</N8nSettingsRow>
				<N8nSettingsRow :title="i18n.baseText('settings.serviceAccounts.identity.accountId')">
					<template #action>
						<N8nText
							color="text-dark"
							:class="$style.mono"
							data-test-id="service-account-identity-id"
							>{{ account.id }}</N8nText
						>
					</template>
				</N8nSettingsRow>
				<N8nSettingsRow :title="i18n.baseText('settings.serviceAccounts.identity.created')">
					<template #action>
						<N8nText color="text-dark" data-test-id="service-account-identity-created">{{
							created
						}}</N8nText>
					</template>
				</N8nSettingsRow>
			</N8nSettingsRowGroup>
		</N8nSettingsSection>
	</div>
</template>

<style lang="scss" module>
.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	width: 100%;
}

.mono {
	font-family: var(--font-family--monospace);
}
</style>

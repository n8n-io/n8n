<script setup lang="ts">
import { useExternalHooks } from '@/app/composables/useExternalHooks';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useCredentialsStore } from '../credentials.store';
import { useUIStore } from '@/app/stores/ui.store';
import { computed, onMounted, ref, watch } from 'vue';
import { CREDENTIAL_SELECT_MODAL_KEY } from '../credentials.constants';
import { useI18n } from '@n8n/i18n';
import type { NewCredentialsModal } from '@/Interface';

import {
	N8nButton,
	N8nCombobox2,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nSpinner,
	N8nText,
} from '@n8n/design-system';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useInstanceAiCredentialHelp } from '@/features/ai/instanceAi/composables/useInstanceAiCredentialHelp';
import {
	ContactAdminModal,
	getCredentialTypeRestriction,
	useTypeAvailabilityPoliciesStore,
} from '@n8n/frontend-module-type-availability-policies';
import type { ICredentialType } from 'n8n-workflow';
import { filterByPrefix } from '@n8n/utils/search/prefix-search';
import CredentialTypeRestrictedMarker from './CredentialTypeRestrictedMarker.vue';
import { useContactAdminDialog } from '../composables/useContactAdminDialog';
import {
	useCredentialTypeUsability,
	type CredentialTypeRestrictionCopy,
} from '../composables/useCredentialTypeUsability';

defineOptions({ inheritAttrs: false });

const externalHooks = useExternalHooks();
const telemetry = useTelemetry();
const i18n = useI18n();

type ComboboxHandle = {
	focusOnInput?: () => void;
	blur?: () => void;
	anchorRef?: { $el?: unknown };
};

const selected = ref('');
const loading = ref(true);
const selectRef = ref<ComboboxHandle>();

function blurSelect() {
	const select = selectRef.value;
	if (!select) return;
	if (typeof select.blur === 'function') {
		select.blur();
		return;
	}
	const root = select.anchorRef?.$el;
	if (root instanceof HTMLElement) root.querySelector('input')?.blur();
}

const credentialsStore = useCredentialsStore();
const uiStore = useUIStore();
const workflowDocumentStore = injectWorkflowDocumentStore();
const instanceAiCredentialHelp = useInstanceAiCredentialHelp();
const typeAvailabilityPoliciesStore = useTypeAvailabilityPoliciesStore();
const { getCredentialTypeUsability, describeCredentialTypeUsability } =
	useCredentialTypeUsability();

const {
	isOpen: isContactAdminOpen,
	state: contactAdmin,
	request: requestContactAdmin,
} = useContactAdminDialog(blurSelect);
// The select mounts every option while closed, so the row popovers mount on the first open only.
const hasListOpened = ref(false);

const searchQuery = ref('');

const presetUsageScope = computed<NewCredentialsModal['usageScope']>(() => {
	const data = uiStore.modalsById[CREDENTIAL_SELECT_MODAL_KEY]?.data;
	return data?.usageScope === 'instance' ? 'instance' : undefined;
});

// The page loads the policy of its project. Until it loads, the store reports every type as available.
const isListLoading = computed(() => loading.value || typeAvailabilityPoliciesStore.isLoading);

onMounted(async () => {
	try {
		await credentialsStore.fetchCredentialTypes(false);
	} catch (e) {}

	loading.value = false;
});

// The select renders only once the list loads, so it takes the focus then.
watch(isListLoading, (isLoading) => {
	if (isLoading) return;

	setTimeout(() => {
		selectRef.value?.focusOnInput?.();
	}, 0);
});

// Exclude hidden and purpose-built credentials for ChatHub
const allSelectableCredentialTypes = computed(() =>
	credentialsStore.allCredentialTypes.filter(
		(credentialType) => !credentialType.hidden && !credentialType.name.startsWith('chatHub'),
	),
);

type CredentialTypeOption = {
	type: ICredentialType;
	restricted: CredentialTypeRestrictionCopy | null;
};

function toOption(type: ICredentialType): CredentialTypeOption {
	const usability = getCredentialTypeUsability(type.name);
	return {
		type,
		restricted: usability ? describeCredentialTypeUsability(usability, type.displayName) : null,
	};
}

const optionRank = (option: CredentialTypeOption) =>
	!option.restricted ? 0 : option.restricted.blocked ? 1 : 2;

/**
 * Usable types first, then the types a policy blocks, then the types whose nodes it blocks.
 * The sort is stable and the store sorts the types by name, so each group keeps that order.
 */
const credentialTypeOptions = computed(() =>
	allSelectableCredentialTypes.value
		.map(toOption)
		.toSorted((a, b) => optionRank(a) - optionRank(b)),
);

const selectableCredentialTypes = computed(() =>
	filterByPrefix(
		credentialTypeOptions.value,
		searchQuery.value,
		({ type }) => type.displayName,
	).toSorted((a, b) => optionRank(a) - optionRank(b)),
);

function filterCredentials(query: string) {
	const selectedLabel = credentialsStore.getCredentialTypeByName(selected.value)?.displayName;
	// The field writes the chosen label back into the input after close. Ignore it.
	if (selectedLabel && query === selectedLabel) {
		searchQuery.value = '';
		return;
	}
	searchQuery.value = query;
}

function onVisibleChange(visible: boolean) {
	if (visible) hasListOpened.value = true;
	searchQuery.value = '';
}

const credentialTypeItems = computed(() =>
	selectableCredentialTypes.value.map(({ type, restricted }) => ({
		value: type.name,
		label: type.displayName,
		disabled: Boolean(restricted?.blocked),
	})),
);

function restrictedCopy(name: string) {
	return (
		selectableCredentialTypes.value.find((option) => option.type.name === name)?.restricted ?? null
	);
}

function onSelect(type: string | string[] | undefined) {
	// Enter still selects a highlighted row that became restricted after the list opened.
	if (typeof type !== 'string' || getCredentialTypeRestriction(type)) return;
	selected.value = type;
}

const modalOpen = computed(() => uiStore.modalsById[CREDENTIAL_SELECT_MODAL_KEY]?.open === true);

function closeDialog() {
	uiStore.closeModal(CREDENTIAL_SELECT_MODAL_KEY);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) closeDialog();
}

function openCredentialType() {
	closeDialog();
	// Carry the credentials-list credential help into the new-credential dialog so
	// it offers the Instance AI button (not the legacy assistant) like the rest of
	// the list does.
	uiStore.openNewCredential(
		selected.value,
		false,
		false,
		undefined,
		undefined,
		undefined,
		undefined,
		{
			instanceAiCredentialHelp: instanceAiCredentialHelp(),
			usageScope: presetUsageScope.value,
		},
	);

	const telemetryPayload = {
		credential_type: selected.value,
		source: 'primary_menu',
		new_credential: true,
		workflow_id: workflowDocumentStore.value.workflowId,
	};

	telemetry.track('User opened Credential modal', telemetryPayload);
	void externalHooks.run('credentialsSelectModal.openCredentialType', telemetryPayload);
}
</script>

<template>
	<N8nDialog :open="modalOpen" size="medium" @update:open="onDialogOpenUpdate">
		<N8nDialogBody v-if="isListLoading">
			<N8nSpinner />
		</N8nDialogBody>
		<template v-else>
			<N8nDialogHeader>
				<N8nDialogTitle>
					{{ i18n.baseText('credentialSelectModal.addNewCredential') }}
				</N8nDialogTitle>
			</N8nDialogHeader>
			<N8nDialogBody>
				<div>
					<N8nDialogDescription>
						{{ i18n.baseText('credentialSelectModal.selectAnAppOrServiceToConnectTo') }}
					</N8nDialogDescription>
					<N8nCombobox2
						ref="selectRef"
						open-on-click
						ignore-filter
						icon="search"
						:placeholder="i18n.baseText('credentialSelectModal.searchForApp')"
						size="xlarge"
						:model-value="selected || undefined"
						:items="credentialTypeItems"
						data-test-id="new-credential-type-select"
						@update:model-value="onSelect"
						@update:open="onVisibleChange"
						@update:search-term="filterCredentials"
						@keydown.stop
					>
						<!-- A press on a disabled row would move the focus out of the search input, so typing would stop filtering. -->
						<template #item-label="{ item }">
							<div
								data-credential-option
								data-test-id="new-credential-type-select-option"
								:data-name="item.value"
								:data-disabled="item.disabled ? 'true' : 'false'"
								@mousedown="(event: MouseEvent) => item.disabled && event.preventDefault()"
							>
								<div v-if="restrictedCopy(item.value)" :class="$style.restrictedOption">
									<span :class="$style.restrictedName">{{ item.label }}</span>
									<span :class="$style.restrictedScope">
										<N8nText size="small" color="text-light">
											{{ restrictedCopy(item.value)?.scopeLabel }}
										</N8nText>
										<CredentialTypeRestrictedMarker
											v-if="hasListOpened"
											telemetry-source="credential_select_modal"
											:name="item.label"
											:restriction="restrictedCopy(item.value)!.restriction"
											:kind="restrictedCopy(item.value)!.kind"
											:scope-label="restrictedCopy(item.value)?.popoverScopeLabel"
											:description="restrictedCopy(item.value)?.description"
											@contact-admin="
												(audience) => {
													const restricted = restrictedCopy(item.value);
													if (!restricted) return;
													requestContactAdmin(restricted.contactSubject, audience, restricted.kind);
												}
											"
										/>
									</span>
								</div>
								<template v-else>{{ item.label }}</template>
							</div>
						</template>
					</N8nCombobox2>
					<ContactAdminModal
						telemetry-source="credential_select_modal"
						v-model:open="isContactAdminOpen"
						:kind="contactAdmin.kind"
						:type-name="contactAdmin.subject"
						:audience="contactAdmin.audience"
					/>
				</div>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nButton
					:label="i18n.baseText('credentialSelectModal.continue')"
					float="right"
					size="large"
					:disabled="!selected || !!getCredentialTypeRestriction(selected)"
					data-test-id="new-credential-type-button"
					@click="openCredentialType"
				/>
			</N8nDialogFooter>
		</template>
	</N8nDialog>
</template>

<style module lang="scss">
.restrictedOption {
	display: flex;
	align-items: center;
	width: 100%;
	min-width: 0;
}

.restrictedName {
	flex: 1;
	// A zero width keeps a long name from widening the list. The popover title shows the full name.
	width: 0;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	// The global disabled option color is too faint to read next to the scope label.
	color: var(--text-color--disabled);
}

.restrictedScope {
	display: inline-flex;
	align-items: center;
	flex-shrink: 0;
	gap: var(--spacing--4xs);
	padding-left: var(--spacing--sm);
	white-space: nowrap;
}
</style>

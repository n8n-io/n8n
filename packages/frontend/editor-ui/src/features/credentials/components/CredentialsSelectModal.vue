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
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIcon,
	N8nSpinner,
	N8nText,
} from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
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

const selected = ref('');
const loading = ref(true);
const selectRef = ref<HTMLSelectElement>();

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
} = useContactAdminDialog(() => selectRef.value?.blur());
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
		if (selectRef.value) {
			selectRef.value.focus();
		}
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

const credentialTypeOptions = computed(() => allSelectableCredentialTypes.value.map(toOption));

const isSearching = computed(() => searchQuery.value.trim() !== '');

// Without a search the list shows only the usable types, so a long restricted tail does not bury them.
// It keeps the selected type, because the select can lose the label of an option that unmounts.
const defaultCredentialTypes = computed(() =>
	credentialTypeOptions.value.filter(
		({ type, restricted }) => !restricted || type.name === selected.value,
	),
);

const hiddenTypeCount = computed(
	() => credentialTypeOptions.value.length - defaultCredentialTypes.value.length,
);

// Element Plus shows this text only for an empty list, so without a search it means that every type is restricted.
const emptyListText = computed(() =>
	!isSearching.value && hiddenTypeCount.value > 0
		? i18n.baseText('credentialSelectModal.noAvailableTypes')
		: undefined,
);

/**
 * Usable types first, then the types a policy blocks, then the types whose nodes it blocks.
 * The sort is stable, so each group keeps the order of the store (by name) or of the prefix search.
 */
const selectableCredentialTypes = computed(() =>
	(isSearching.value
		? filterByPrefix(credentialTypeOptions.value, searchQuery.value, ({ type }) => type.displayName)
		: defaultCredentialTypes.value
	).toSorted((a, b) => optionRank(a) - optionRank(b)),
);

function filterCredentials(query: string) {
	searchQuery.value = query;
}

function onVisibleChange(visible: boolean) {
	if (visible) {
		hasListOpened.value = true;
	} else {
		searchQuery.value = '';
	}
}

function onSelect(type: string) {
	// Enter still selects a highlighted row that became restricted after the list opened.
	if (getCredentialTypeRestriction(type)) return;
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
					<N8nSelect
						ref="selectRef"
						filterable
						default-first-option
						:placeholder="i18n.baseText('credentialSelectModal.searchForApp')"
						size="xlarge"
						:model-value="selected"
						:filter-method="filterCredentials"
						:popper-class="$style.typePopper"
						:no-data-text="emptyListText"
						data-test-id="new-credential-type-select"
						@update:model-value="onSelect"
						@visible-change="onVisibleChange"
					>
						<template #prefix>
							<N8nIcon icon="search" />
						</template>
						<template v-if="!isSearching && hiddenTypeCount > 0" #footer>
							<N8nText
								size="small"
								color="text-light"
								data-test-id="new-credential-type-hidden-notice"
							>
								{{
									i18n.baseText('credentialSelectModal.hiddenRestrictedTypes', {
										adjustToNumber: hiddenTypeCount,
										interpolate: { count: String(hiddenTypeCount) },
									})
								}}
							</N8nText>
						</template>
						<!-- A press on a disabled row would move the focus out of the search input, so typing would stop filtering. -->
						<N8nOption
							v-for="{ type: credential, restricted } in selectableCredentialTypes"
							:key="credential.name"
							:value="credential.name"
							:label="credential.displayName"
							:disabled="restricted?.blocked"
							filterable
							data-test-id="new-credential-type-select-option"
							@mousedown="(event: MouseEvent) => restricted?.blocked && event.preventDefault()"
						>
							<div v-if="restricted" :class="$style.restrictedOption">
								<span :class="$style.restrictedName">{{ credential.displayName }}</span>
								<span :class="$style.restrictedScope">
									<N8nText size="small" color="text-light">{{ restricted.scopeLabel }}</N8nText>
									<CredentialTypeRestrictedMarker
										telemetry-source="credential_select_modal"
										v-if="hasListOpened"
										:name="credential.displayName"
										:restriction="restricted.restriction"
										:kind="restricted.kind"
										:scope-label="restricted.popoverScopeLabel"
										:description="restricted.description"
										@contact-admin="
											(audience) =>
												requestContactAdmin(restricted.contactSubject, audience, restricted.kind)
										"
									/>
								</span>
							</div>
						</N8nOption>
					</N8nSelect>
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
.typePopper :global(.el-select-dropdown__footer) {
	padding: var(--spacing--4xs) var(--spacing--md);
	border-top: var(--border);
}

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

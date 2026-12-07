<script setup lang="ts">
import type { CredentialTypeAvailability } from '@n8n/api-types';
import type { ICredentialType, INodeProperties } from 'n8n-workflow';
import { computed, ref, useTemplateRef } from 'vue';
import ScopesNotice from './ScopesNotice.vue';
import NodeCredentials from './NodeCredentials.vue';
import CredentialTypeRestrictedMarker from './CredentialTypeRestrictedMarker.vue';
import { useCredentialsStore } from '../credentials.store';
import { isCredentialTypeSupported } from '../credentials.utils';
import { useContactAdminDialog } from '../composables/useContactAdminDialog';
import type { INodeUi, INodeUpdatePropertiesInformation } from '@/Interface';
import { useI18n } from '@n8n/i18n';
import {
	ContactAdminModal,
	getCredentialTypeRestriction,
	RestrictedNodePopover,
	SCOPE_LABEL_KEY,
} from '@n8n/frontend-module-type-availability-policies';

import { N8nCombobox2, N8nText } from '@n8n/design-system';
import { filterByPrefix } from '@n8n/utils/search/prefix-search';
type Props = {
	activeCredentialType: string;
	parameter: INodeProperties;
	node?: INodeUi;
	inputSize?: 'small' | 'large' | 'mini' | 'medium' | 'xlarge';
	displayValue: string;
	isReadOnly: boolean;
	displayTitle: string;
};

const props = defineProps<Props>();

const emit = defineEmits<{
	'update:modelValue': [value: string];
	setFocus: [];
	onBlur: [];
	credentialSelected: [update: INodeUpdatePropertiesInformation];
}>();

const credentialsStore = useCredentialsStore();

const i18n = useI18n();

type ComboboxHandle = {
	focusOnInput?: () => void;
	blur?: () => void;
	anchorRef?: { $el?: unknown };
};

const innerSelectRef = ref<ComboboxHandle>();
const fieldMarkerRef = useTemplateRef<HTMLElement>('fieldMarkerRef');

function blurSelect() {
	const select = innerSelectRef.value;
	if (!select) return;
	if (typeof select.blur === 'function') {
		select.blur();
		return;
	}
	const root = select.anchorRef?.$el;
	if (root instanceof HTMLElement) root.querySelector('input')?.blur();
}

const {
	isOpen: isContactAdminOpen,
	state: contactAdmin,
	request: requestContactAdmin,
} = useContactAdminDialog(blurSelect);
// The select mounts every option while closed, so the row popovers mount on the first open only.
// They stay mounted: the select closes on the release in a popover, before its click arrives.
const hasListOpened = ref(false);

const allCredentialTypes = computed(() => credentialsStore.allCredentialTypes);
const scopes = computed(() => {
	if (!props.activeCredentialType) return [];

	return credentialsStore.getScopesByCredentialType(props.activeCredentialType);
});

const supportedCredentialTypes = computed(() => {
	return allCredentialTypes.value.filter((c: ICredentialType) => isSupported(c.name));
});

type CredentialTypeOption = {
	type: ICredentialType;
	restriction: CredentialTypeAvailability | null;
};

/** Usable types first. The list is already sorted by name, so each group keeps that order. */
const credentialTypeOptions = computed(() => {
	const options: CredentialTypeOption[] = supportedCredentialTypes.value.map((type) => ({
		type,
		restriction: getCredentialTypeRestriction(type.name),
	}));

	return [
		...options.filter((option) => !option.restriction),
		...options.filter((option) => option.restriction),
	];
});

const selectedRestriction = computed(() => {
	const value = props.node?.parameters[props.parameter.name];
	if (typeof value !== 'string' || !value) return null;

	const restriction = getCredentialTypeRestriction(value);
	if (!restriction) return null;

	return {
		name: credentialsStore.getCredentialTypeByName(value)?.displayName ?? value,
		restriction,
	};
});

function scopeLabel(restriction: CredentialTypeAvailability): string {
	return i18n.baseText(
		restriction.scope
			? SCOPE_LABEL_KEY[restriction.scope]
			: 'typeAvailabilityPolicies.restrictedNodes.scope.generic',
	);
}

function restrictionFor(value: string) {
	return (
		credentialTypeOptions.value.find((option) => option.type.name === value)?.restriction ?? null
	);
}

const searchQuery = ref('');

/** Bind the type name. Fall back to the display text when no type matches it. */
const selectedTypeName = computed(() => {
	const match = credentialTypeOptions.value.find(
		({ type }) => type.displayName === props.displayValue,
	);
	return match?.type.name ?? (props.displayValue || undefined);
});

const credentialTypeItems = computed(() => {
	const matched = filterByPrefix(
		credentialTypeOptions.value,
		searchQuery.value,
		({ type }) => type.displayName,
	);
	// Keep usable types ahead of restricted types after the prefix sort.
	const ordered = [
		...matched.filter((option) => !option.restriction),
		...matched.filter((option) => option.restriction),
	];
	return ordered.map(({ type, restriction }) => ({
		value: type.name,
		label: type.displayName,
		disabled: restriction !== null,
	}));
});

function onSearchTerm(query: string) {
	// The field writes the chosen label back into the input. That is not a search.
	if (props.displayValue && query === props.displayValue) {
		searchQuery.value = '';
		return;
	}
	searchQuery.value = query;
}

function onSelect(value: string | string[] | undefined) {
	// Enter still selects a highlighted row that became restricted after the list opened.
	if (typeof value !== 'string' || getCredentialTypeRestriction(value)) return;
	emit('update:modelValue', value);
}

function onOpenChange(open: boolean) {
	if (open) hasListOpened.value = true;
	searchQuery.value = '';
}

function focus() {
	innerSelectRef.value?.focusOnInput?.();
}

function isSupported(name: string): boolean {
	const credentialType = credentialsStore.getCredentialTypeByName(name);
	if (!credentialType) return false;

	return isCredentialTypeSupported(
		credentialType,
		props.parameter.credentialTypes ?? [],
		props.node?.type ?? '',
		(parentName) => credentialsStore.getCredentialTypeByName(parentName) ?? undefined,
	);
}

defineExpose({ focus });
</script>

<template>
	<div>
		<div :class="$style['parameter-value-container']">
			<N8nCombobox2
				ref="innerSelectRef"
				:size="inputSize"
				open-on-click
				ignore-filter
				:model-value="selectedTypeName"
				:items="credentialTypeItems"
				:placeholder="i18n.baseText('parameterInput.select')"
				:title="displayTitle"
				:disabled="isReadOnly"
				data-test-id="credential-select"
				@update:model-value="onSelect"
				@update:open="onOpenChange"
				@update:search-term="onSearchTerm"
				@keydown.stop
				@focusin="emit('setFocus')"
				@focusout="emit('onBlur')"
			>
				<!-- A press on a disabled row would move the focus out of the search input, so typing would stop filtering. -->
				<template #item-label="{ item }">
					<div
						data-credential-option
						data-test-id="credential-select-option"
						:data-credential-name="item.value"
						:data-label="item.label"
						:data-disabled="item.disabled ? 'true' : 'false'"
						@mousedown="(event: MouseEvent) => item.disabled && event.preventDefault()"
					>
						<div v-if="restrictionFor(item.value)" :class="$style.restrictedOption">
							<span :class="$style.restrictedName">{{ item.label }}</span>
							<span :class="$style.restrictedScope">
								<N8nText size="small" color="text-light">
									{{ scopeLabel(restrictionFor(item.value)!) }}
								</N8nText>
								<CredentialTypeRestrictedMarker
									telemetry-source="credential_select"
									v-if="hasListOpened"
									:name="item.label"
									:restriction="restrictionFor(item.value)!"
									@contact-admin="(audience) => requestContactAdmin(item.label, audience)"
								/>
							</span>
						</div>
						<div v-else class="list-option">
							<div class="option-headline">
								{{ item.label }}
							</div>
						</div>
					</div>
				</template>
			</N8nCombobox2>
			<span
				v-if="selectedRestriction"
				ref="fieldMarkerRef"
				:class="$style.fieldMarker"
				data-test-id="credential-select-restricted"
			>
				<RestrictedNodePopover
					telemetry-source="credential_select"
					kind="credential"
					side="right"
					:node-type-name="selectedRestriction.name"
					:restriction="selectedRestriction.restriction"
					:anchor="fieldMarkerRef"
					@contact-admin="
						(audience) => requestContactAdmin(selectedRestriction?.name ?? '', audience)
					"
				/>
			</span>
			<slot name="issues-and-options" />
		</div>

		<ScopesNotice
			v-if="scopes.length > 0"
			:active-credential-type="activeCredentialType"
			:scopes="scopes"
		/>
		<div>
			<NodeCredentials
				v-if="node"
				:node="node"
				:readonly="isReadOnly"
				:override-cred-type="node?.parameters[parameter.name]"
				@credential-selected="(updateInformation) => emit('credentialSelected', updateInformation)"
			/>
		</div>
		<ContactAdminModal
			telemetry-source="credential_select"
			kind="credential"
			:type-name="contactAdmin.subject"
			:audience="contactAdmin.audience"
			v-model:open="isContactAdminOpen"
		/>
	</div>
</template>

<style module lang="scss">
.parameter-value-container {
	display: flex;
	align-items: center;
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
	font-weight: var(--font-weight--medium);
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

.fieldMarker {
	display: inline-flex;
	padding-left: var(--spacing--4xs);
}
</style>

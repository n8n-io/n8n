<script setup lang="ts">
import { useI18n } from '@n8n/i18n';

import {
	N8nBadge,
	N8nCombobox2,
	N8nCombobox2Item,
	N8nIcon,
	N8nText,
	N8nTooltip,
	type ComboboxOptionBase,
	type IconName,
	type SelectSize,
} from '@n8n/design-system';
import { nextTick, ref, computed } from 'vue';
import type { PermissionsRecord } from '@n8n/permissions';
import type { ProjectSharingData } from '@/features/collaboration/projects/projects.types';

export type CredentialOption = {
	id: string;
	name: string;
	typeDisplayName: string | undefined;
	homeProject?: ProjectSharingData;
};

/**
 * A pinned, non-credential option rendered above the credential list — used for
 * the managed "Gateway credits" row. Matches the NodeCredentials look: wallet
 * icon, label, a balance pill, and a checkmark when selected.
 */
export type ManagedCredentialOption = {
	value: string;
	label: string;
	pill?: { text: string; type: 'default' | 'danger' | 'info' };
};

const props = defineProps<{
	credentialOptions: CredentialOption[];
	selectedCredentialId: string | null;
	permissions: PermissionsRecord['credential'];
	placeholder?: string;
	loading?: boolean;
	disabled?: boolean;
	teleported?: boolean;
	size?: SelectSize;
	managedOption?: ManagedCredentialOption | null;
}>();

const emit = defineEmits<{
	credentialSelected: [credentialId: string];
	newCredential: [];
}>();

const i18n = useI18n();

const NEW_CREDENTIAL_ITEM = '__new-credential__';

type ComboboxHandle = {
	focusOnInput?: () => void;
	anchorRef?: { $el?: unknown };
};

const selectRef = ref<ComboboxHandle>();
const menuOpen = ref(false);
const filter = ref('');

function matches(needle: string, haystack: string) {
	return haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase());
}

const filteredOptions = computed(() => {
	if (!filter.value) return props.credentialOptions;
	return props.credentialOptions.filter(
		(option) =>
			matches(filter.value, option.name) ||
			(option.homeProject?.name && matches(filter.value, option.homeProject.name)),
	);
});

const showManagedOption = computed(
	() => props.managedOption && (!filter.value || matches(filter.value, props.managedOption.label)),
);

const isManagedSelected = computed(
	() => !!props.managedOption && props.selectedCredentialId === props.managedOption.value,
);

// Leading icon shown in the collapsed trigger for the current selection —
// wallet for managed credits, a key for a stored credential, none otherwise.
const selectedPrefixIcon = computed<IconName | undefined>(() => {
	if (isManagedSelected.value) return 'wallet';
	if (props.selectedCredentialId) return 'key-round';
	return undefined;
});

function selectedLabel() {
	if (props.managedOption && props.selectedCredentialId === props.managedOption.value) {
		return props.managedOption.label;
	}
	return props.credentialOptions.find((option) => option.id === props.selectedCredentialId)?.name;
}

function onSearchTerm(term: string) {
	const label = selectedLabel();
	filter.value = label && term === label ? '' : term;
}

// Reset the filter when the dropdown closes so a leftover filter cannot keep
// the managed row hidden on reopen. Covers click-outside, not just closeSelect.
function onOpenChange(open: boolean) {
	menuOpen.value = open;
	if (!open) filter.value = '';
}

function onContainerClick(event: MouseEvent) {
	// jsdom clicks the field wrapper, which is not the input. Focus opens the list.
	if (event.target !== event.currentTarget) return;
	if (!(event.currentTarget instanceof HTMLElement)) return;
	const input = event.currentTarget.querySelector('input');
	if (input instanceof HTMLInputElement) input.focus();
}

function blurSelect() {
	const root = selectRef.value?.anchorRef?.$el;
	if (root instanceof HTMLElement) root.querySelector('input')?.blur();
}

const closeSelect = () => {
	menuOpen.value = false;
	filter.value = '';
	blurSelect();
};

const onCredentialSelected = (credentialId: string | string[] | undefined) => {
	if (typeof credentialId !== 'string' || credentialId === NEW_CREDENTIAL_ITEM) return;
	closeSelect();
	emit('credentialSelected', credentialId);
};

const onCreateNewCredential = async () => {
	closeSelect();
	await nextTick();
	emit('newCredential');
};

function optionById(id: string) {
	return props.credentialOptions.find((option) => option.id === id);
}

const menuItems = computed<ComboboxOptionBase[]>(() => {
	const items: ComboboxOptionBase[] = [];
	if (showManagedOption.value && props.managedOption) {
		items.push({
			value: props.managedOption.value,
			label: props.managedOption.label,
			icon: 'wallet',
		});
	}
	for (const option of filteredOptions.value) {
		items.push({
			value: option.id,
			label: option.name,
			icon: 'key-round',
		});
	}
	items.push({
		value: NEW_CREDENTIAL_ITEM,
		label: i18n.baseText('nodeCredentials.createNew'),
		disabled: !props.permissions.create,
	});
	return items;
});
</script>

<template>
	<div :class="$style.selectContainer" @click="onContainerClick">
		<N8nCombobox2
			ref="selectRef"
			:open="menuOpen"
			:size="props.size ?? 'small'"
			open-on-click
			ignore-filter
			:model-value="props.selectedCredentialId || undefined"
			:items="menuItems"
			:placeholder="props.placeholder"
			:loading="props.loading"
			:disabled="props.disabled"
			:teleported="props.teleported ?? false"
			:icon="selectedPrefixIcon"
			:class="{
				[$style.selectWithIcon]: !!selectedPrefixIcon,
				[$style.selectWithBalance]: isManagedSelected && managedOption?.pill,
			}"
			:content-class="$style.selectPopper"
			@update:model-value="onCredentialSelected"
			@update:open="onOpenChange"
			@update:search-term="onSearchTerm"
		>
			<template #item="{ item }">
				<N8nTooltip
					v-if="item.value === NEW_CREDENTIAL_ITEM"
					:disabled="props.permissions.create"
					:content="i18n.baseText('nodeCredentials.createNew.permissionDenied')"
					placement="top"
				>
					<button
						type="button"
						data-test-id="node-credentials-select-item-new"
						:class="$style.newCredential"
						:disabled="!props.permissions.create"
						@mousedown.prevent
						@click="onCreateNewCredential()"
					>
						<N8nIcon size="large" icon="plus" :class="$style.optionIcon" />
						{{ i18n.baseText('nodeCredentials.createNew') }}
					</button>
				</N8nTooltip>
				<div
					v-else
					:data-test-id="`node-credentials-select-item-${item.value}`"
					:class="$style.optionRow"
				>
					<N8nCombobox2Item v-bind="item">
						<template #item-label>
							<div
								v-if="managedOption && item.value === managedOption.value"
								:class="$style.credentialOption"
							>
								<N8nText :class="$style.optionName">{{ managedOption.label }}</N8nText>
								<N8nBadge
									v-if="managedOption.pill"
									size="xxsmall"
									:variant="
										managedOption.pill.type === 'danger' || managedOption.pill.type === 'info'
											? managedOption.pill.type
											: 'success'
									"
								>
									{{ managedOption.pill.text }}
								</N8nBadge>
							</div>
							<div v-else-if="optionById(item.value)" :class="$style.optionText">
								<div :class="$style.optionPrimary">
									<N8nText :class="$style.optionName">{{ optionById(item.value)?.name }}</N8nText>
									<N8nText
										v-if="optionById(item.value)?.typeDisplayName"
										color="text-light"
										:class="$style.optionType"
									>
										{{ optionById(item.value)?.typeDisplayName }}
									</N8nText>
								</div>
								<N8nText
									v-if="optionById(item.value)?.homeProject?.name"
									color="text-light"
									:class="$style.optionOwner"
								>
									{{ optionById(item.value)?.homeProject?.name }}
								</N8nText>
							</div>
						</template>
					</N8nCombobox2Item>
				</div>
			</template>
		</N8nCombobox2>
		<div
			v-if="isManagedSelected && managedOption?.pill && !filter"
			data-test-id="credential-balance-indicator"
			:class="$style.balanceIndicator"
		>
			<!-- Invisible copy of the selected label reserves its rendered width so the
			     badge sits the same gap after it as in the dropdown row. -->
			<span :class="$style.balanceLabelSizer" aria-hidden="true">{{ managedOption.label }}</span>
			<N8nBadge
				size="xxsmall"
				:variant="
					managedOption.pill.type === 'danger' || managedOption.pill.type === 'info'
						? managedOption.pill.type
						: 'success'
				"
			>
				{{ managedOption.pill.text }}
			</N8nBadge>
		</div>
	</div>
</template>

<style lang="scss" module>
.selectContainer {
	--credential-select-side-padding: var(--spacing--2xs);
	--credential-select-icon-size: var(--spacing--sm);
	--credential-select-icon-gap: var(--spacing--3xs);
	--credential-select-label-padding: calc(
		var(--credential-select-side-padding) + var(--credential-select-icon-size) +
			var(--credential-select-icon-gap)
	);

	position: relative;
	flex: 1;
	display: grid;
	grid-template-areas: 'control';
	width: 100%;

	> :first-child,
	.balanceIndicator {
		grid-area: control;
	}
}

.selectWithBalance :global(input) {
	padding-inline-end: 44px;
}

.selectPopper {
	// Trigger width with a floor for narrow triggers.
	min-width: calc(var(--spacing--5xl) + var(--spacing--2xl));

	:global([role='status']) {
		display: none;
	}
}

.optionRow {
	display: contents;
}

.credentialOption {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
	width: 100%;
}

// Stacked text for a stored credential: name + type on the first line, owner
// on the second.
.optionText {
	display: flex;
	flex-direction: column;
	flex: 1;
	min-width: 0;
	white-space: normal;
}

.optionPrimary {
	display: flex;
	align-items: baseline;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.optionIcon {
	display: flex;
	align-items: center;
	flex-shrink: 0;
	color: var(--color--text--tint-1);
}

.optionName {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--medium);
	color: var(--color--text--shade-1);
}

.optionType {
	flex-shrink: 0;
	font-size: var(--font-size--2xs);
}

.optionOwner {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: var(--font-size--2xs);
}

.checkIcon {
	flex-shrink: 0;
	margin-left: auto;
	color: var(--color--text--shade-1);
}

// Non-interactive balance pill rendered over the collapsed select.
.balanceIndicator {
	display: flex;
	align-items: center;
	align-self: center;
	justify-self: start;
	gap: var(--spacing--xs);
	padding-left: var(--credential-select-label-padding);
	max-width: calc(100% - 44px);
	z-index: 1;
	pointer-events: none;
}

// Mirrors the trigger label width so the badge lands right after it.
.balanceLabelSizer {
	flex-shrink: 0;
	font-size: var(--font-size--2xs);
	white-space: nowrap;
	visibility: hidden;
}

// Re-skin the balance/pill spans to a neutral badge, matching NodeCredentials.
.balanceIndicator > span:not(.balanceLabelSizer),
.credentialOption > .optionName + span {
	padding: var(--spacing--5xs) var(--spacing--3xs);
	border-radius: var(--radius);
	// N8nBadge draws a 1px border tinted to its variant; keep it transparent so the
	// re-skinned pill stays fully neutral (box size unchanged).
	border-color: transparent;
	background-color: light-dark(var(--color--neutral-200), var(--color--neutral-700));
	color: light-dark(var(--color--neutral-750), var(--color--neutral-150));
	font-size: var(--font-size--3xs);
	font-weight: var(--font-weight--regular);
	line-height: var(--line-height--sm);
}

.newCredential {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	width: 100%;
	margin-top: var(--spacing--4xs);
	border-top: var(--border);
	padding: var(--spacing--4xs) var(--spacing--2xs);
	font-weight: var(--font-weight--medium);
	font-size: var(--font-size--2xs);
	background-color: transparent;
	color: var(--color--text--shade-1);
	border: 0;
	border-radius: var(--radius);

	&:not([disabled]) {
		cursor: pointer;
		&:hover {
			background-color: light-dark(
				var(--color--background--light-2),
				var(--menu--color--background--hover)
			);
		}
	}

	&[disabled] {
		opacity: 0.5;
		cursor: not-allowed;
	}
}
</style>

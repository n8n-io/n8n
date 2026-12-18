<script setup lang="ts">
import {
	N8nBadge,
	N8nButton,
	N8nCheckbox,
	N8nDropdownMenu,
	N8nIcon,
	N8nText,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, useCssModule, useTemplateRef } from 'vue';

import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	getProviderCredentialTypes,
	type AgentModelProvider,
} from '../../model-providers';
import ModelSelectorTriggerIcon from '../model-selector/ModelSelectorTriggerIcon.vue';
import type { ModelPickerConnection } from './modelPicker.utils';

interface ItemData {
	/** Shows the icon of this credential type. */
	credentialType?: string;
	description?: string;
	balance?: string;
}

type Item = DropdownMenuItemProps<string, ItemData>;

const props = withDefaults(
	defineProps<{
		connections: ModelPickerConnection[];
		/**
		 * `filter` narrows the picker's list to the providers the user clicks.
		 * `choose` picks the one credential that runs a model, from the same rows.
		 */
		mode?: 'filter' | 'choose';
		/** In `choose` mode, the connection in use. */
		selectedId?: string;
		placement?: 'bottom-start' | 'bottom-end';
		disabled?: boolean;
		/** Class for the menu itself. */
		menuClass?: string;
	}>(),
	{
		mode: 'filter',
		selectedId: undefined,
		placement: 'bottom-end',
		disabled: false,
		menuClass: undefined,
	},
);

/** IDs of the credentials in use: one for each provider. */
const enabledIds = defineModel<string[]>({ required: true });
/** In `filter` mode, the providers the list is narrowed to. Empty lists every provider. */
const filter = defineModel<AgentModelProvider[]>('filter', { default: () => [] });

const emit = defineEmits<{
	/** `provider` is set when the user starts from the menu of one provider. */
	createCredential: [provider?: AgentModelProvider];
	/** In `choose` mode, the connection the user picked. */
	choose: [connectionId: string];
}>();

const i18n = useI18n();
const $style = useCssModule();

function isEnabled(connection: ModelPickerConnection): boolean {
	return enabledIds.value.includes(connection.id);
}

/** Makes one credential the one its provider uses. */
function selectCredential(credentials: ModelPickerConnection[], connection: ModelPickerConnection) {
	// One write: the model value only updates after the parent re-renders.
	const ids = credentials.map((credential) => credential.id);
	enabledIds.value = [...enabledIds.value.filter((id) => !ids.includes(id)), connection.id];
}

/** Adds a provider to the filter, or takes it out. */
function toggleProvider(provider: AgentModelProvider) {
	filter.value = filter.value.includes(provider)
		? filter.value.filter((candidate) => candidate !== provider)
		: [...filter.value, provider];
}

/** Gateway credits are grouped with the other credentials of their provider. */
const credentialsByProvider = computed(() => {
	const groups = new Map<AgentModelProvider, ModelPickerConnection[]>();
	for (const connection of props.connections) {
		const provider = connection.providers[0];
		if (!provider) continue;
		groups.set(provider, [...(groups.get(provider) ?? []), connection]);
	}
	return groups;
});

/** The menu items, and the action that each item ID runs. */
const menu = computed(() => {
	const actions = new Map<string, () => void>();
	const createLabel = i18n.baseText('agents.modelSelector.configureCredentials');
	const choosing = props.mode === 'choose';

	const providerItems = [...credentialsByProvider.value].map<Item>(([provider, credentials]) => {
		const displayName = AGENT_MODEL_PROVIDER_DEFINITIONS[provider].displayName;
		const credentialType = getProviderCredentialTypes(provider)[0];

		actions.set(`provider:${provider}`, () => toggleProvider(provider));
		actions.set(`create:${provider}`, () => emit('createCredential', provider));

		// The row names the credential its provider uses. Choosing, it names the one that runs the model.
		const inUse =
			(choosing && credentials.find((connection) => connection.id === props.selectedId)) ||
			credentials.find(isEnabled);

		return {
			id: `provider:${provider}`,
			label: displayName,
			// A click on the label narrows the list to the provider. Choosing, the row only opens its credentials.
			...(choosing
				? {}
				: {
						checkbox: true,
						checked: filter.value.includes(provider),
						selectable: true,
						keepOpen: true,
						class: $style.filterRow,
					}),
			data: { credentialType, description: inUse?.name },
			children: [
				{
					id: `header:${provider}`,
					label: i18n.baseText('agents.modelSelector.connectTo', {
						interpolate: { provider: displayName },
					}),
					header: true,
					disabled: true,
				},
				...credentials.map<Item>((connection) => {
					actions.set(connection.id, () => {
						// Either way it becomes the credential its provider uses, so the two menus agree.
						selectCredential(credentials, connection);
						if (choosing) emit('choose', connection.id);
					});
					return {
						id: connection.id,
						label: connection.name,
						// One credential per provider is in use. The menu marks it with a check.
						// Choosing, the check marks the one credential that runs the model.
						checked: choosing ? connection.id === props.selectedId : isEnabled(connection),
						keepOpen: !choosing,
						data: {
							credentialType,
							// Gateway credits show what is left, as in the shipped model selector.
							balance:
								connection.kind === 'gateway' && connection.balance
									? i18n.baseText('aiGateway.wallet.balanceRemaining', {
											interpolate: { balance: connection.balance },
										})
									: undefined,
						},
					};
				}),
				{
					id: `create:${provider}`,
					label: createLabel,
					icon: { type: 'icon', value: 'plus' },
					divided: true,
					// The credential step takes focus, so the menu must not hand it back to its button.
					suppressCloseAutoFocus: true,
				},
			],
		};
	});

	actions.set('create', () => emit('createCredential'));

	const items: Item[] = [
		...providerItems,
		{
			id: 'create',
			// It leads to the provider list. A provider's own submenu creates a credential for it.
			label: i18n.baseText('agents.modelPicker.addProvider'),
			icon: { type: 'icon', value: 'plus' },
			divided: true,
			suppressCloseAutoFocus: true,
		},
	];
	return { items, actions };
});

const dropdown = useTemplateRef('dropdown');
/** Opens the menu from outside, for an action that sends the user to their credentials. */
defineExpose({ open: () => dropdown.value?.open() });

function onSelect(id: string) {
	menu.value.actions.get(id)?.();
}

/**
 * The menu toggles a provider row only from its label: a click anywhere else on the row
 * opens its credentials. The checkbox and the icon before the label take the click
 * too. See `.filterRow` for the rest of the row.
 */
function onLeadingClick(event: MouseEvent, item: Item) {
	if (!item.children || !item.checkbox) return;
	event.stopPropagation();
	onSelect(item.id);
}
</script>

<template>
	<N8nDropdownMenu
		ref="dropdown"
		:items="menu.items"
		:placement="props.placement"
		:disabled="props.disabled"
		:extra-popper-class="props.menuClass"
		@select="onSelect"
	>
		<template #trigger>
			<slot name="trigger">
				<N8nButton variant="outline" data-testid="agent-model-picker-providers">
					{{
						filter.length > 0
							? i18n.baseText('agents.modelPicker.filter.providersCount', {
									interpolate: { count: String(filter.length) },
								})
							: i18n.baseText('agents.modelPicker.filter.providers')
					}}
					<N8nIcon icon="chevron-down" size="small" />
				</N8nButton>
			</slot>
		</template>

		<template #item-leading="{ item, ui }">
			<span :class="[ui.class, $style.leading]" @click="onLeadingClick($event, item)">
				<!-- The menu item owns the checked state. This box shows it. -->
				<span
					v-if="item.checkbox"
					:class="$style.checkbox"
					data-testid="agent-model-picker-provider-checkbox"
				>
					<N8nCheckbox
						:model-value="item.checked"
						:class="$style.passive"
						tabindex="-1"
						aria-hidden="true"
					/>
				</span>
				<ModelSelectorTriggerIcon
					v-if="item.data?.credentialType"
					:credential-type-name="item.data.credentialType"
				/>
				<N8nIcon
					v-else-if="item.icon?.type === 'icon'"
					:icon="item.icon.value"
					color="text-light"
				/>
			</span>
		</template>

		<template #item-label="{ item, ui }">
			<span :class="[ui.class, $style.label]">
				<N8nText size="medium" color="text-dark">{{ item.label }}</N8nText>
				<N8nText v-if="item.data?.description" size="xsmall" color="text-light">
					{{ item.data.description }}
				</N8nText>
			</span>
		</template>

		<template #item-trailing="{ item, ui }">
			<!-- The same pill as the Gateway credits row of the shipped model selector. -->
			<N8nBadge v-if="item.data?.balance" :class="ui.class" variant="success" size="xxsmall">
				{{ item.data.balance }}
			</N8nBadge>
			<!-- Room for the menu's tick on unticked credentials, so the menu keeps its width when the tick moves. -->
			<N8nIcon
				v-if="item.checked === false && !item.checkbox"
				icon="check"
				size="large"
				:class="[ui.class, $style.tickSpace]"
				aria-hidden="true"
			/>
		</template>
	</N8nDropdownMenu>
</template>

<style module lang="scss">
.leading {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.checkbox {
	display: inline-flex;
}

.tickSpace {
	visibility: hidden;
}

.passive {
	pointer-events: none;
}
.label {
	display: flex;
	flex-direction: column;
}

/*
 * A provider row of the filter. Its label covers the whole row up to the arrow, so a
 * click anywhere there filters, with no dead strips in the padding and the gaps of the
 * row. Only the arrow opens the credentials. The space kept free on the right is the
 * arrow (12px, the size of `--spacing--xs`) with the gap before it and the padding after.
 */
.filterRow {
	position: relative;

	.label::after {
		content: '';
		position: absolute;
		inset: 0 calc(var(--spacing--xs) + var(--spacing--2xs) * 2) 0 0;
	}
}
</style>

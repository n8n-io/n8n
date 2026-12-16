<script setup lang="ts">
/**
 * The menu of the Credential field: the connections that can run the selected model.
 * It picks the one that runs it. A provider row opens the connections of that provider:
 * its credentials and, where they pay for it, the Gateway credits.
 */
import {
	N8nBadge,
	N8nDropdownMenu,
	N8nIcon,
	N8nText,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	getProviderCredentialTypes,
	type AgentModelProvider,
} from '../../model-providers';
import ModelSelectorTriggerIcon from '../model-selector/ModelSelectorTriggerIcon.vue';
import { connectionsByProvider, type ModelPickerConnection } from './modelPicker.utils';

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
		/** The connection in use. */
		selectedId?: string;
		disabled?: boolean;
		/** Class for the menu itself. */
		menuClass?: string;
	}>(),
	{
		selectedId: undefined,
		disabled: false,
		menuClass: undefined,
	},
);

/** IDs of the connection each provider uses. The connection that runs the model becomes the one of its provider. */
const activeIds = defineModel<string[]>({ required: true });

const emit = defineEmits<{
	/** `provider` is set when the user starts from the menu of one provider. */
	createCredential: [provider?: AgentModelProvider];
	/** The connection the user picked. */
	choose: [connectionId: string];
}>();

const i18n = useI18n();

/** The menu items, and the action that each item ID runs. */
const menu = computed(() => {
	const actions = new Map<string, () => void>();
	const createLabel = i18n.baseText('agents.modelSelector.configureCredentials');

	const providerItems = [...connectionsByProvider(props.connections)].map<Item>(
		([provider, connections]) => {
			const displayName = AGENT_MODEL_PROVIDER_DEFINITIONS[provider].displayName;
			const credentialType = getProviderCredentialTypes(provider)[0];
			const ids = connections.map((connection) => connection.id);

			actions.set(`create:${provider}`, () => emit('createCredential', provider));

			return {
				id: `provider:${provider}`,
				label: displayName,
				data: {
					credentialType,
					// The provider in use names its connection, since the row itself has no check.
					description:
						connections.find((connection) => connection.id === props.selectedId)?.name ??
						i18n.baseText('agents.modelPickerPrototype.credentialCount', {
							adjustToNumber: connections.length,
							interpolate: { count: String(connections.length) },
						}),
				},
				children: [
					{
						id: `header:${provider}`,
						label: i18n.baseText('agents.modelSelector.connectTo', {
							interpolate: { provider: displayName },
						}),
						header: true,
						disabled: true,
					},
					...connections.map<Item>((connection) => {
						actions.set(connection.id, () => {
							// It becomes the connection its provider uses, so the picker's provider list agrees.
							activeIds.value = [
								...activeIds.value.filter((id) => !ids.includes(id)),
								connection.id,
							];
							emit('choose', connection.id);
						});
						return {
							id: connection.id,
							label: connection.name,
							checked: connection.id === props.selectedId,
							// The Gateway credits show a wallet, and what is left of them.
							...(connection.kind === 'gateway'
								? {
										icon: { type: 'icon', value: 'wallet' },
										data: {
											balance: connection.balance
												? i18n.baseText('aiGateway.wallet.balanceRemaining', {
														interpolate: { balance: connection.balance },
													})
												: undefined,
										},
									}
								: { data: { credentialType } }),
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
		},
	);

	actions.set('create', () => emit('createCredential'));

	const items: Item[] = [
		...providerItems,
		{
			id: 'create',
			// It leads to the provider list. A provider's own submenu creates a credential for it.
			label: i18n.baseText('agents.modelPickerPrototype.addProvider'),
			icon: { type: 'icon', value: 'plus' },
			divided: true,
			suppressCloseAutoFocus: true,
		},
	];
	return { items, actions };
});

function onSelect(id: string) {
	menu.value.actions.get(id)?.();
}
</script>

<template>
	<N8nDropdownMenu
		:items="menu.items"
		placement="bottom-start"
		:disabled="props.disabled"
		:extra-popper-class="props.menuClass"
		@select="onSelect"
	>
		<template #trigger>
			<slot name="trigger" />
		</template>

		<template #item-leading="{ item, ui }">
			<span :class="[ui.class, $style.leading]">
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
			<N8nBadge v-if="item.data?.balance" :class="ui.class">{{ item.data.balance }}</N8nBadge>
			<!-- Room for the menu's tick on unticked connections, so the menu keeps its width when the tick moves. -->
			<N8nIcon
				v-if="item.checked === false"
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

.tickSpace {
	visibility: hidden;
}

.label {
	display: flex;
	flex-direction: column;
}
</style>

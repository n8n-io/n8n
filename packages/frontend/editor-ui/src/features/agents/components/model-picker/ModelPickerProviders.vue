<script setup lang="ts">
/**
 * The Providers menu of the model picker. Each provider has a checkbox that
 * shows or hides its models, and a sub-menu that selects the credential which
 * pays for its calls, or creates one for that provider. The last row connects
 * another provider.
 */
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
import { computed } from 'vue';

import type { AiGatewayBalancePillValue } from '@/app/utils/formatters/aiGatewayBalanceFormatter';
import ModelSelectorTriggerIcon from '@/features/agents/components/model-selector/ModelSelectorTriggerIcon.vue';
import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	getProviderCredentialTypes,
	type AgentModelProvider,
} from '@/features/agents/model-providers';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';

import type { ModelPickerProvider } from './modelPicker.utils';

interface ItemData {
	/** Shows the icon of this credential type. */
	credentialType?: string;
	description?: string;
	balance?: AiGatewayBalancePillValue;
}

type Item = DropdownMenuItemProps<string, ItemData>;

const props = defineProps<{
	providers: ModelPickerProvider[];
	/** The Gateway credits balance. It shows on each Gateway credits row. */
	gatewayBalance?: AiGatewayBalancePillValue;
	/** The user can create a credential in the agent's project. */
	canCreateCredential?: boolean;
}>();

/** The providers whose models the picker hides. */
const hiddenProviders = defineModel<AgentModelProvider[]>({ required: true });

const emit = defineEmits<{
	selectCredential: [provider: AgentModelProvider, credentialId: string];
	/** `provider` is set when the user starts from the credentials of one provider. */
	createCredential: [provider?: AgentModelProvider];
}>();

const i18n = useI18n();

const PROVIDER_PREFIX = 'provider:';
const SEPARATOR = '::';
const CREATE_ID = 'create';

function toggleProvider(provider: AgentModelProvider) {
	hiddenProviders.value = hiddenProviders.value.includes(provider)
		? hiddenProviders.value.filter((candidate) => candidate !== provider)
		: [...hiddenProviders.value, provider];
}

const visibleCount = computed(
	() => props.providers.filter(({ provider }) => !hiddenProviders.value.includes(provider)).length,
);

const providerItems = computed<Item[]>(() =>
	props.providers.map(({ provider, credentials, selectedId }) => {
		const credentialType = getProviderCredentialTypes(provider)[0];
		return {
			id: `${PROVIDER_PREFIX}${provider}`,
			label: AGENT_MODEL_PROVIDER_DEFINITIONS[provider].displayName,
			checkbox: true,
			checked: !hiddenProviders.value.includes(provider),
			// A click on the label shows or hides the provider. Hover opens its credentials.
			selectable: true,
			keepOpen: true,
			data: {
				credentialType,
				description: credentials.find((credential) => credential.id === selectedId)?.name,
			},
			children: [
				...credentials.map<Item>((credential) => ({
					id: `${provider}${SEPARATOR}${credential.id}`,
					label: credential.name,
					checked: credential.id === selectedId,
					keepOpen: true,
					data: {
						credentialType: credential.id === AI_GATEWAY_MANAGED_TAG ? undefined : credentialType,
						balance: credential.id === AI_GATEWAY_MANAGED_TAG ? props.gatewayBalance : undefined,
					},
				})),
				...(props.canCreateCredential
					? [
							{
								id: `${provider}${SEPARATOR}${CREATE_ID}`,
								label: i18n.baseText('agents.modelSelector.configureCredentials'),
								divided: true,
								// The credential step takes focus, so the menu must not give it back to its button.
								suppressCloseAutoFocus: true,
							},
						]
					: []),
			],
		};
	}),
);

const items = computed<Item[]>(() =>
	props.canCreateCredential
		? [
				...providerItems.value,
				{
					id: CREATE_ID,
					// It leads to the provider list. A provider's own submenu changes its credential.
					label: i18n.baseText('agents.modelPicker.addProvider'),
					icon: { type: 'icon', value: 'plus' },
					divided: true,
					// The credential step takes focus, so the menu must not give it back to its button.
					suppressCloseAutoFocus: true,
				},
			]
		: providerItems.value,
);

function onSelect(id: string) {
	if (id === CREATE_ID) {
		emit('createCredential');
		return;
	}
	if (id.startsWith(PROVIDER_PREFIX)) {
		const provider = props.providers.find(
			(candidate) => `${PROVIDER_PREFIX}${candidate.provider}` === id,
		);
		if (provider) toggleProvider(provider.provider);
		return;
	}
	const [provider, credentialId] = id.split(SEPARATOR);
	const match = props.providers.find((candidate) => candidate.provider === provider);
	if (!match || !credentialId) return;
	if (credentialId === CREATE_ID) emit('createCredential', match.provider);
	else emit('selectCredential', match.provider, credentialId);
}

/** The last row of the menu and of each provider's credentials. */
function isCreateItem(id: string) {
	return id === CREATE_ID || id.endsWith(`${SEPARATOR}${CREATE_ID}`);
}

/** The row opens its credentials, so its checkbox takes the click that shows or hides the provider. */
function onCheckboxClick(event: MouseEvent, item: Item) {
	event.stopPropagation();
	onSelect(item.id);
}
</script>

<template>
	<!-- One width for the menu and its sub-menus, so credential names do not resize them. -->
	<N8nDropdownMenu
		:items="items"
		placement="bottom-end"
		width="18rem"
		:extra-popper-class="$style.menu"
		@select="onSelect"
	>
		<template #trigger>
			<N8nButton variant="outline" data-testid="agent-model-picker-providers">
				{{
					i18n.baseText('agents.modelPicker.providers', {
						interpolate: { count: String(visibleCount) },
					})
				}}
				<N8nIcon icon="chevron-down" size="small" />
			</N8nButton>
		</template>

		<template #item-leading="{ item, ui }">
			<span :class="[ui.class, $style.leading]">
				<!--
					A row with a sub-menu has no checked state for assistive tech, so the label
					says it. This box shows the state and takes the click.
				-->
				<span
					v-if="item.checkbox"
					:class="$style.checkbox"
					data-testid="agent-model-picker-provider-checkbox"
					@click="onCheckboxClick($event, item)"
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
					v-else-if="!item.checkbox"
					:icon="isCreateItem(item.id) ? 'plus' : 'wallet'"
					color="text-light"
					:class="$style.glyph"
				/>
			</span>
		</template>

		<template #item-label="{ item, ui }">
			<span :class="[ui.class, $style.label]">
				<N8nText size="medium" color="text-dark">
					{{ item.label }}
					<span v-if="item.checkbox" :class="$style.srOnly">
						{{
							i18n.baseText(
								item.checked
									? 'agents.modelPicker.provider.shown'
									: 'agents.modelPicker.provider.hidden',
							)
						}}
					</span>
				</N8nText>
				<N8nText v-if="item.data?.description" size="xsmall" color="text-light">
					{{ item.data.description }}
				</N8nText>
			</span>
		</template>

		<template #item-trailing="{ item, ui }">
			<N8nBadge
				v-if="item.data?.balance"
				:class="ui.class"
				size="xxsmall"
				:variant="item.data.balance.type === 'default' ? 'success' : item.data.balance.type"
			>
				{{ item.data.balance.text }}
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
@use '@n8n/design-system/css/mixins/utils';

.srOnly {
	@include utils.utils-sr-only;
}

.leading {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.checkbox {
	display: flex;
}

/* Pads the 14px icon to the 18px width of a credential logo, so the labels line up. */
.glyph {
	box-sizing: content-box;
	padding-inline: var(--spacing--5xs);
}

.tickSpace {
	visibility: hidden;
}

.passive {
	pointer-events: none;
}

.menu.menu {
	width: var(--n8n--dropdown-menu-width);
}

.label {
	display: flex;
	flex-direction: column;
	min-width: 0;

	> * {
		@include utils.utils-ellipsis;
	}
}
</style>

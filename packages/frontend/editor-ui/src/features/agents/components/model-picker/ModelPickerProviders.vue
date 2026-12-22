<script setup lang="ts">
/**
 * The Providers menu of the model picker. Each provider has a checkbox that
 * narrows the list to its models, and a sub-menu that selects the credential which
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
import {
	ContactAdminModal,
	RestrictedMenuItemMarker,
	type ContactAudience,
} from '@n8n/frontend-module-type-availability-policies';
import { useI18n } from '@n8n/i18n';
import { computed, ref, useCssModule, useTemplateRef } from 'vue';

import type { AiGatewayBalancePillValue } from '@/app/utils/formatters/aiGatewayBalanceFormatter';
import ModelSelectorTriggerIcon from '@/features/agents/components/model-selector/ModelSelectorTriggerIcon.vue';
import { isAgentModelProvider, type AgentModelProvider } from '@/features/agents/model-providers';
import { AI_GATEWAY_MANAGED_TAG, type CredentialTypeAvailability } from '@n8n/api-types';

import type {
	ModelPickerIcon,
	ModelPickerProvider,
	ModelPickerProviderId,
} from './modelPicker.utils';

interface ItemData {
	icon?: ModelPickerIcon;
	description?: string;
	balance?: AiGatewayBalancePillValue;
	restriction?: CredentialTypeAvailability;
}

type Item = DropdownMenuItemProps<string, ItemData>;

const props = defineProps<{
	providers: ModelPickerProvider[];
	/** The Gateway credits balance. It shows on each Gateway credits row. */
	gatewayBalance?: AiGatewayBalancePillValue;
	/** The user can create a credential in the agent's project. */
	canCreateCredential?: boolean;
}>();

/** The providers that the list is narrowed to. Empty lists every provider. */
const shownProviders = defineModel<ModelPickerProviderId[]>({ required: true });

const emit = defineEmits<{
	selectCredential: [provider: ModelPickerProviderId, credentialId: string];
	/** `provider` is set when the user starts from the credentials of one provider. */
	createCredential: [provider?: AgentModelProvider];
}>();

const i18n = useI18n();
const $style = useCssModule();

const PROVIDER_PREFIX = 'provider:';
const SEPARATOR = '::';
const CREATE_ID = 'create';
const ALL_ID = 'all';

function toggleProvider(provider: ModelPickerProviderId) {
	shownProviders.value = shownProviders.value.includes(provider)
		? shownProviders.value.filter((candidate) => candidate !== provider)
		: [...shownProviders.value, provider];
}

const usableProviders = computed(() => props.providers.filter(({ restriction }) => !restriction));

/** A restricted provider goes last. Its row explains the restriction and selects nothing. */
const restrictedItems = computed<Item[]>(() =>
	props.providers.flatMap(({ provider, name, icon, restriction }) =>
		restriction
			? [
					{
						id: `${PROVIDER_PREFIX}${provider}`,
						label: name,
						disabled: true,
						data: { icon, restriction },
					},
				]
			: [],
	),
);

const contactAdmin = ref<{ subject: string; audience: ContactAudience } | null>(null);
const menu = useTemplateRef('menu');

/** The marker leaves the menu to its caller, and the menu would stay open over the dialog. */
function requestContactAdmin(subject: string, audience: ContactAudience) {
	menu.value?.close();
	contactAdmin.value = { subject, audience };
}

const providerItems = computed<Item[]>(() =>
	usableProviders.value.map(({ provider, name, icon, credentials, selectedId }) => {
		return {
			id: `${PROVIDER_PREFIX}${provider}`,
			label: name,
			checkbox: true,
			checked: shownProviders.value.includes(provider),
			// A click on the label adds the provider to the filter. Hover opens its credentials.
			selectable: true,
			keepOpen: true,
			class: $style.filterRow,
			data: {
				icon,
				description: credentials.find((credential) => credential.id === selectedId)?.name,
			},
			children: [
				...credentials.map<Item>((credential) => ({
					id: `${provider}${SEPARATOR}${credential.id}`,
					label: credential.name,
					checked: credential.id === selectedId,
					keepOpen: true,
					data: {
						icon: credential.id === AI_GATEWAY_MANAGED_TAG ? undefined : icon,
						balance: credential.id === AI_GATEWAY_MANAGED_TAG ? props.gatewayBalance : undefined,
					},
				})),
				// Only a built-in provider has the form that creates its credential.
				...(props.canCreateCredential && isAgentModelProvider(provider)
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

/** Checked while no provider is checked. Checking it clears the provider filter. */
const filterItems = computed<Item[]>(() =>
	providerItems.value.length > 0
		? [
				{
					id: ALL_ID,
					label: i18n.baseText('agents.modelPicker.filter.allProviders'),
					checkbox: true,
					checked: shownProviders.value.length === 0,
					keepOpen: true,
				},
				{
					id: 'filter-heading',
					label: i18n.baseText('agents.modelPicker.filter.filterProviders'),
					header: true,
					divided: true,
				},
				...providerItems.value,
			]
		: [],
);

const items = computed<Item[]>(() =>
	props.canCreateCredential
		? [
				...filterItems.value,
				...restrictedItems.value,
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
		: [...filterItems.value, ...restrictedItems.value],
);

function onSelect(id: string) {
	if (id === ALL_ID) {
		shownProviders.value = [];
		return;
	}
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
	if (credentialId !== CREATE_ID) emit('selectCredential', match.provider, credentialId);
	else if (isAgentModelProvider(match.provider)) emit('createCredential', match.provider);
}

/** The last row of the menu and of each provider's credentials. */
function isCreateItem(id: string) {
	return id === CREATE_ID || id.endsWith(`${SEPARATOR}${CREATE_ID}`);
}

/**
 * A click elsewhere on a provider row opens its credentials. The checkbox and the icon
 * before the label take the click that filters, like the label. See `.filterRow`.
 */
function onLeadingClick(event: MouseEvent, item: Item) {
	if (!item.checkbox) return;
	event.stopPropagation();
	onSelect(item.id);
}

/** Opens the menu from outside, for an action that sends the user to their credentials. */
defineExpose({ open: () => menu.value?.open() });
</script>

<template>
	<!-- One width for the menu and its sub-menus, so credential names do not resize them. -->
	<N8nDropdownMenu
		ref="menu"
		:items="items"
		placement="bottom-end"
		width="18rem"
		:extra-popper-class="$style.menu"
		@select="onSelect"
	>
		<template #trigger>
			<N8nButton variant="outline" data-testid="agent-model-picker-providers">
				{{
					shownProviders.length > 0
						? i18n.baseText('agents.modelPicker.filter.providersCount', {
								interpolate: { count: String(shownProviders.length) },
							})
						: i18n.baseText('agents.modelPicker.filter.providers')
				}}
				<N8nIcon icon="chevron-down" size="small" />
			</N8nButton>
		</template>

		<template #item-leading="{ item, ui }">
			<span :class="[ui.class, $style.leading]" @click="onLeadingClick($event, item)">
				<!--
					A row with a sub-menu has no checked state for assistive tech, so the label
					says it. This box shows the state.
				-->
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
					v-if="item.data?.icon"
					:credential-type-name="item.data.icon.credentialType ?? null"
					:node-type-name="item.data.icon.nodeType"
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
					<span v-if="item.checkbox && item.children" :class="$style.srOnly">
						{{
							i18n.baseText(
								item.checked
									? 'agents.modelPicker.provider.selected'
									: 'agents.modelPicker.provider.notSelected',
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
			<RestrictedMenuItemMarker
				v-if="item.data?.restriction"
				telemetry-source="agent_model_selector"
				kind="credential"
				:node-type-name="item.label"
				:restriction="item.data.restriction"
				@contact-admin="(audience) => requestContactAdmin(item.label, audience)"
			/>
			<N8nBadge
				v-if="item.data?.balance"
				:class="ui.class"
				size="xxsmall"
				:variant="item.data.balance.type === 'default' ? 'success' : item.data.balance.type"
			>
				{{ item.data.balance.text }}
			</N8nBadge>
			<!-- The box shows the state of All providers. An empty slot would bring the menu's own tick back. -->
			<span v-if="item.id === ALL_ID" aria-hidden="true" />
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
	<ContactAdminModal
		telemetry-source="agent_model_selector"
		kind="credential"
		:type-name="contactAdmin?.subject ?? ''"
		:audience="contactAdmin?.audience ?? 'instance'"
		:open="contactAdmin !== null"
		@update:open="(isOpen) => !isOpen && (contactAdmin = null)"
	/>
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

/*
 * A provider row of the filter. Its label covers the row up to the arrow, so a click
 * anywhere there filters, with no dead strips in the padding and the gaps of the row.
 * Only the arrow opens the credentials. The space kept free on the right is the arrow
 * (12px, the size of `--spacing--xs`) with the gap before it and the padding after.
 */
.filterRow {
	position: relative;

	.label::after {
		content: '';
		position: absolute;
		inset: 0;
		inset-inline-end: calc(var(--spacing--xs) + var(--spacing--2xs) * 2);
	}
}
</style>

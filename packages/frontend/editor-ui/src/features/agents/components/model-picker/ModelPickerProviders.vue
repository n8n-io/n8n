<script setup lang="ts">
/**
 * The connected providers of the picker, in a column beside the model list. It works like
 * the sidebar of the app: at rest it is a rail of icons, and its toggle widens it to show
 * the names. The list shows the models of every provider until one is chosen here. Then
 * it shows only the models of that provider. Widened, each row names the credential that
 * its provider uses. Its chevron, shown when the row is pointed at, opens the credentials
 * of the provider. The way to connect another provider stays at the bottom of the column.
 */
import {
	N8nBadge,
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nIconButton,
	N8nListbox,
	N8nListboxItem,
	N8nText,
	N8nTooltip,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import { computed } from 'vue';

import type { AiGatewayBalancePillValue } from '@/app/utils/formatters/aiGatewayBalanceFormatter';
import ModelSelectorTriggerIcon from '@/features/agents/components/model-selector/ModelSelectorTriggerIcon.vue';
import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	getProviderCredentialTypes,
	isAgentModelProvider,
	type AgentModelProvider,
} from '@/features/agents/model-providers';

import type { ModelPickerProvider } from './modelPicker.utils';

/** The value of the row that shows every provider. A provider row has the provider as its value. */
const ALL = 'all';
const CREATE_ID = 'create';

interface ItemData {
	balance?: AiGatewayBalancePillValue;
}

interface ProviderRow {
	provider: AgentModelProvider;
	label: string;
	/** The provider and its credential, for the tooltip of its icon on the rail. */
	tooltip: string;
	credentialName?: string;
	credentialType?: string;
	menuLabel: string;
	items: Array<DropdownMenuItemProps<string, ItemData>>;
}

const props = defineProps<{
	providers: ModelPickerProvider[];
	/** The Gateway credits balance. It shows on each Gateway credits row. */
	gatewayBalance?: AiGatewayBalancePillValue;
	/** The user can create a credential in the agent's project. */
	canCreateCredential?: boolean;
}>();

/** The provider whose models the list shows. Null is every provider. */
const provider = defineModel<AgentModelProvider | null>('provider', { default: null });

/** Widened, the column shows names. At rest it is a rail of icons. */
const expanded = defineModel<boolean>('expanded', { default: false });

const emit = defineEmits<{
	selectCredential: [provider: AgentModelProvider, credentialId: string];
	/** `provider` is set when the user starts from the credentials of one provider. */
	createCredential: [provider?: AgentModelProvider];
}>();

const i18n = useI18n();

const rows = computed<ProviderRow[]>(() =>
	props.providers.map(({ provider: rowProvider, credentials, selectedId }) => {
		const label = AGENT_MODEL_PROVIDER_DEFINITIONS[rowProvider].displayName;
		const credentialName = credentials.find((credential) => credential.id === selectedId)?.name;
		return {
			provider: rowProvider,
			label,
			tooltip: credentialName
				? i18n.baseText('agents.modelPicker.providerTooltip', {
						interpolate: { provider: label, credential: credentialName },
					})
				: label,
			credentialName,
			credentialType: getProviderCredentialTypes(rowProvider)[0],
			menuLabel: i18n.baseText('agents.modelPicker.providerCredentials', {
				interpolate: { provider: label },
			}),
			items: [
				// A provider uses one credential at a time. The menu marks it with a check.
				...credentials.map((credential) => ({
					id: credential.id,
					label: credential.name,
					checked: credential.id === selectedId,
					keepOpen: true,
					data: {
						balance: credential.id === AI_GATEWAY_MANAGED_TAG ? props.gatewayBalance : undefined,
					},
				})),
				...(props.canCreateCredential
					? [
							{
								id: CREATE_ID,
								label: i18n.baseText('agents.modelSelector.configureCredentials'),
								icon: { type: 'icon' as const, value: 'plus' },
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

function onSelectCredential(rowProvider: AgentModelProvider, id: string) {
	if (id === CREATE_ID) emit('createCredential', rowProvider);
	else emit('selectCredential', rowProvider, id);
}

/** A second click on the chosen provider goes back to every provider. */
function onSelect(value: string | undefined) {
	provider.value = value && isAgentModelProvider(value) ? value : null;
}
</script>

<template>
	<div
		:class="[$style.providers, { [$style.rail]: !expanded }]"
		data-testid="agent-model-picker-providers"
	>
		<div :class="$style.scroll">
			<!-- As tall as the header of the model list, so the rows below start level with the models. -->
			<div :class="$style.band">
				<N8nTooltip
					:content="
						i18n.baseText(expanded ? 'mainSidebar.state.collapse' : 'mainSidebar.state.expand')
					"
					:placement="expanded ? 'top' : 'right'"
					:show-after="500"
				>
					<N8nIconButton
						class="n8n-button--highlight"
						variant="ghost"
						size="small"
						icon="panel-left"
						icon-size="large"
						:aria-label="i18n.baseText('agents.modelPicker.providersLabel')"
						:aria-expanded="expanded"
						data-testid="agent-model-picker-providers-toggle"
						@click="expanded = !expanded"
					/>
				</N8nTooltip>
			</div>

			<N8nListbox
				:model-value="provider ?? ALL"
				:label="i18n.baseText('agents.modelPicker.providersLabel')"
				selection-behavior="toggle"
				@update:model-value="onSelect"
			>
				<N8nListboxItem
					:value="ALL"
					:aria-label="i18n.baseText('agents.modelPicker.allProviders')"
					data-testid="agent-model-picker-provider-all"
				>
					<template #leading>
						<!-- On the rail an icon has no name beside it, so its tooltip gives it. -->
						<N8nTooltip
							:content="i18n.baseText('agents.modelPicker.allProviders')"
							placement="right"
							:disabled="expanded"
							:show-after="300"
						>
							<span :class="$style.icon">
								<N8nIcon icon="layers" color="text-light" />
							</span>
						</N8nTooltip>
					</template>
					<template v-if="expanded">
						<N8nText size="small">{{ i18n.baseText('agents.modelPicker.allProviders') }}</N8nText>
						<N8nText size="xsmall" color="text-xlight">
							{{
								i18n.baseText('agents.modelPicker.allProviders.count', {
									interpolate: { count: String(rows.length) },
								})
							}}
						</N8nText>
					</template>
				</N8nListboxItem>

				<N8nListboxItem
					v-for="row in rows"
					:key="row.provider"
					:value="row.provider"
					:class="$style.row"
					:aria-label="row.label"
					:data-testid="`agent-model-picker-provider-${row.provider}`"
				>
					<template #leading>
						<N8nTooltip
							:content="row.tooltip"
							placement="right"
							:disabled="expanded"
							:show-after="300"
						>
							<span :class="$style.icon">
								<ModelSelectorTriggerIcon :credential-type-name="row.credentialType" />
							</span>
						</N8nTooltip>
					</template>

					<template v-if="expanded">
						<N8nText size="small" :class="$style.name">{{ row.label }}</N8nText>
						<N8nText
							v-if="row.credentialName"
							size="xsmall"
							color="text-xlight"
							:class="$style.name"
						>
							{{ row.credentialName }}
						</N8nText>
					</template>

					<template v-if="expanded" #trailing>
						<N8nDropdownMenu
							:items="row.items"
							placement="right-start"
							width="18rem"
							:extra-popper-class="$style.menu"
							@select="(id: string) => onSelectCredential(row.provider, id)"
						>
							<template #trigger>
								<!-- The credentials open beside the row. A click on the chevron must not choose the row. -->
								<N8nButton
									icon="chevron-right"
									icon-only
									variant="ghost"
									size="xsmall"
									:class="$style.chevron"
									:aria-label="row.menuLabel"
									data-testid="agent-model-picker-provider-credentials"
									@click.stop
									@keydown.enter.stop
									@keydown.space.stop
								/>
							</template>
							<template #item-trailing="{ item, ui }">
								<N8nBadge
									v-if="item.data?.balance"
									:class="ui.class"
									size="xxsmall"
									:variant="
										item.data.balance.type === 'default' ? 'success' : item.data.balance.type
									"
								>
									{{ item.data.balance.text }}
								</N8nBadge>
								<!-- Room for the menu's tick on unticked rows, so the menu keeps its width when the tick moves. -->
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
				</N8nListboxItem>
			</N8nListbox>
		</div>

		<!-- Always in view under the providers. Its place and its plus set it apart from them. -->
		<div v-if="props.canCreateCredential" :class="$style.footer">
			<N8nTooltip
				:content="i18n.baseText('agents.modelPicker.addProvider.tooltip')"
				placement="right"
				:disabled="expanded"
				:show-after="300"
			>
				<button
					type="button"
					:class="$style.connect"
					:aria-label="
						expanded ? undefined : i18n.baseText('agents.modelPicker.addProvider.tooltip')
					"
					data-testid="agent-model-picker-connect-provider"
					@click="emit('createCredential')"
				>
					<span :class="$style.icon">
						<N8nIcon icon="plus" color="text-light" />
					</span>
					<span v-if="expanded" :class="$style.text">
						<N8nText size="small">{{ i18n.baseText('agents.modelPicker.addProvider') }}</N8nText>
						<N8nText size="xsmall" color="text-light">
							{{ i18n.baseText('agents.modelPicker.addProvider.description') }}
						</N8nText>
					</span>
				</button>
			</N8nTooltip>
		</div>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;
@use '@n8n/design-system/css/mixins/utils';

/* One provider row long. The space under the last provider is as long, so a column that fits has no row in it. */
$fade: var(--spacing--xl);

.providers {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-height: 0;
}

.scroll {
	flex: 1;
	min-height: 0;
	padding-bottom: $fade;
	/* The rail's icons reach into the row inset, so the column scrolls only up and down. */
	overflow: hidden auto;

	@include scrollbar-mixins.scroll-bar;
	@include scrollbar-mixins.scroll-mask(bottom, $fade);
}

/* On the rail a line parts the plus from the icons above it. The wide column has none. */
.footer {
	flex: none;
	padding-top: var(--spacing--2xs);
	border-top: var(--border-width) var(--border-style) transparent;
}

/* The chevron takes no room until its row is pointed at, reached with the keyboard, or has its menu open. */
.chevron {
	display: none;
}

.row:hover .chevron,
.row[data-highlighted] .chevron,
.row:focus-within .chevron,
.chevron[aria-expanded='true'] {
	display: inline-flex;
}

/* As tall as the header of the model list. While the column is wide, the toggle stands at its far end. */
.band {
	position: sticky;
	top: 0;
	z-index: 1;
	display: flex;
	align-items: center;
	justify-content: flex-end;
	box-sizing: border-box;
	height: var(--height--md);
	margin-bottom: var(--spacing--2xs);
	padding: 0 var(--spacing--4xs) 0 var(--spacing--xs);
	border-bottom: var(--border-width) var(--border-style) transparent;
	background-color: light-dark(var(--background--surface), var(--background--subtle));
}

/* The provider icons have different widths. One slot keeps the names in line. */
.icon {
	display: flex;
	flex-shrink: 0;
	justify-content: center;
	width: var(--spacing--md);
}

.name {
	@include utils.utils-ellipsis;
}

/* An action after the providers, with the measure and the hover of the rows above. */
.connect {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	width: 100%;
	min-height: var(--spacing--xl);
	padding: var(--spacing--4xs) var(--spacing--xs);
	border: none;
	border-radius: var(--radius);
	background: none;
	color: inherit;
	font: inherit;
	text-align: start;
	cursor: pointer;

	&:hover {
		background-color: var(--background--hover);
	}

	&:focus-visible {
		@include focus.focus-ring;
	}
}

/* The rail: as wide as an icon with the inset of a row on each side. */
.rail {
	--n8n-listbox-item--gap: 0;

	.band {
		justify-content: center;
		padding: 0;
		border-bottom-color: var(--border-color--subtle);
	}

	.footer {
		border-top-color: var(--border-color--subtle);
	}

	.connect {
		justify-content: center;
	}

	.icon {
		box-sizing: content-box;
		margin: calc(var(--spacing--3xs) * -1) calc(var(--spacing--xs) * -1);
		padding: var(--spacing--3xs) var(--spacing--xs);
	}
}

.text {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}

/* One width for every provider's credentials, so names do not resize the menu. */
.menu.menu {
	width: var(--n8n--dropdown-menu-width);
}

.tickSpace {
	visibility: hidden;
}
</style>

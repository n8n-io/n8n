<script setup lang="ts">
/**
 * The connected providers of the picker, in a column beside the model list. It works like
 * the sidebar of the app: at rest it is a rail of icons, always in view, and its toggle
 * widens it to show the names. The list shows the models of every provider until one is
 * chosen here. Then it shows only the models of that provider. Widened, each row names the
 * connection its provider uses, since that connection decides which models the list
 * shows: a credential, or the Gateway credits, which are a credential of every provider
 * they pay for. Its chevron, shown when the row is pointed at, opens the connections of
 * the provider. The way to connect another provider stays at the bottom of the column, in
 * view however many providers are connected. The providers scroll above it.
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
import { computed } from 'vue';

import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	getProviderCredentialTypes,
	isAgentModelProvider,
	type AgentModelProvider,
} from '../../model-providers';
import ModelSelectorTriggerIcon from '../model-selector/ModelSelectorTriggerIcon.vue';
import {
	connectionsByProvider,
	defaultConnection,
	type ModelPickerConnection,
} from './modelPicker.utils';

/** The value of the row that shows every provider. A provider row has the provider as its value. */
const ALL = 'all';

interface ConnectionItemData {
	/** Remaining Gateway credits. */
	balance?: string;
}

/** A provider that has a connection. */
interface ProviderRow {
	provider: AgentModelProvider;
	label: string;
	/** The provider and its connection, for the tooltip of its icon on the rail. */
	tooltip: string;
	/** The connection the provider uses. */
	connectionName?: string;
	/** Shows the icon of this credential type. */
	credentialType?: string;
	/** The connections of the provider: the one it uses, and a way to add a credential. */
	connections: {
		label: string;
		items: Array<DropdownMenuItemProps<string, ConnectionItemData>>;
		select: (id: string) => void;
	};
}

const props = defineProps<{
	connections: ModelPickerConnection[];
}>();

/** IDs of the connection each provider uses. */
const activeIds = defineModel<string[]>({ required: true });

/** The provider whose models the list shows. Null is every provider. */
const provider = defineModel<AgentModelProvider | null>('provider', { default: null });

/** Widened, the column shows names. At rest it is a rail of icons. */
const expanded = defineModel<boolean>('expanded', { default: false });

const emit = defineEmits<{
	/** `provider` is set when the user starts from the credentials of one provider. */
	createCredential: [provider?: AgentModelProvider];
}>();

const i18n = useI18n();

function isActive(connection: ModelPickerConnection): boolean {
	return activeIds.value.includes(connection.id);
}

const providerRows = computed<ProviderRow[]>(() =>
	[...connectionsByProvider(props.connections)].map(([rowProvider, connections]) => {
		const displayName = AGENT_MODEL_PROVIDER_DEFINITIONS[rowProvider].displayName;
		const createId = `create:${rowProvider}`;
		const ids = connections.map((connection) => connection.id);
		const connectionName = (connections.find(isActive) ?? defaultConnection(connections))?.name;
		return {
			provider: rowProvider,
			label: displayName,
			tooltip: connectionName
				? i18n.baseText('agents.modelPickerPrototype.providerTooltip', {
						interpolate: { provider: displayName, connection: connectionName },
					})
				: displayName,
			connectionName,
			credentialType: getProviderCredentialTypes(rowProvider)[0],
			connections: {
				label: i18n.baseText('agents.modelPickerPrototype.providerCredentials', {
					interpolate: { provider: displayName },
				}),
				items: [
					{
						id: `header:${rowProvider}`,
						label: i18n.baseText('agents.modelSelector.connectTo', {
							interpolate: { provider: displayName },
						}),
						header: true,
						disabled: true,
					},
					// A provider uses one connection at a time. The menu marks it with a check.
					...connections.map((connection) => ({
						id: connection.id,
						label: connection.name,
						checked: isActive(connection),
						keepOpen: true,
						data: {
							balance: connection.balance
								? i18n.baseText('aiGateway.wallet.balanceRemaining', {
										interpolate: { balance: connection.balance },
									})
								: undefined,
						},
					})),
					{
						id: createId,
						label: i18n.baseText('agents.modelSelector.configureCredentials'),
						icon: { type: 'icon', value: 'plus' },
						divided: true,
						// The credential step takes focus, so the menu must not hand it back to its button.
						suppressCloseAutoFocus: true,
					},
				],
				select: (id) => {
					if (id === createId) {
						emit('createCredential', rowProvider);
						return;
					}
					// It replaces the other connections of the provider, in one write.
					if (ids.includes(id)) {
						activeIds.value = [...activeIds.value.filter((other) => !ids.includes(other)), id];
					}
				},
			},
		};
	}),
);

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
		<!-- The providers scroll here, under the band of the column, and fade out at the bottom edge when there are more. -->
		<div :class="$style.scroll">
			<!--
				A band as tall as the header of the model list, so the rows below start level
				with the models. It holds the toggle of the column, the one of the app's own
				sidebar, and no title: the names of the providers say what the column is. Like
				that toggle, it does not stay pressed while the column is wide: the column
				itself shows that. It stays in view when the providers scroll, like that header.
			-->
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
						:aria-label="i18n.baseText('agents.modelPickerPrototype.providers')"
						data-testid="agent-model-picker-providers-toggle"
						@click="expanded = !expanded"
					/>
				</N8nTooltip>
			</div>

			<N8nListbox
				:model-value="provider ?? ALL"
				:label="i18n.baseText('agents.modelPickerPrototype.providers')"
				selection-behavior="toggle"
				@update:model-value="onSelect"
			>
				<!-- Every provider: a row like the others, and the one chosen until another is. -->
				<N8nListboxItem
					:value="ALL"
					:aria-label="i18n.baseText('agents.modelPickerPrototype.allProviders')"
					data-testid="agent-model-picker-provider-all"
				>
					<template #leading>
						<!-- On the rail an icon has no name beside it, so its tooltip gives it. -->
						<N8nTooltip
							:content="i18n.baseText('agents.modelPickerPrototype.allProviders')"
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
						<N8nText size="small">{{
							i18n.baseText('agents.modelPickerPrototype.allProviders')
						}}</N8nText>
						<N8nText size="xsmall" color="text-xlight">
							{{
								i18n.baseText('agents.modelPickerPrototype.allProviders.count', {
									interpolate: { count: String(providerRows.length) },
								})
							}}
						</N8nText>
					</template>
				</N8nListboxItem>

				<N8nListboxItem
					v-for="row in providerRows"
					:key="row.provider"
					:value="row.provider"
					:class="$style.row"
					:aria-label="row.label"
					data-testid="agent-model-picker-provider"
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
						<N8nText size="small">{{ row.label }}</N8nText>
						<!-- A step quieter than the other second lines of the picker, so the names lead. -->
						<N8nText v-if="row.connectionName" size="xsmall" color="text-xlight">
							{{ row.connectionName }}
						</N8nText>
					</template>

					<template v-if="expanded" #trailing>
						<N8nDropdownMenu
							:items="row.connections.items"
							placement="right-start"
							@select="row.connections.select"
						>
							<template #trigger>
								<!--
									A chevron, like the provider rows of the product's model selector: the
									connections open beside the row. A click on it must not choose the row.
									It shows only on the row in use, so the column stays quiet at rest.
								-->
								<N8nButton
									icon="chevron-right"
									icon-only
									variant="ghost"
									size="xsmall"
									:class="$style.chevron"
									:aria-label="row.connections.label"
									data-testid="agent-model-picker-provider-credentials"
									@click.stop
									@keydown.enter.stop
									@keydown.space.stop
								/>
							</template>
							<template #item-trailing="{ item, ui }">
								<!-- What is left of the Gateway credits, before the menu's tick, like in the product's model selector. -->
								<N8nBadge v-if="item.data?.balance" :class="ui.class">
									{{ item.data.balance }}
								</N8nBadge>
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
				</N8nListboxItem>
			</N8nListbox>
		</div>

		<!--
			Always in view under the providers. It is an action, not a provider to show: its
			place and its plus set it apart.
		-->
		<div :class="$style.footer">
			<!--
				The create row of the Agent pickers: a plus, what it does, and why, in one row.
				On the rail it is the plus alone, like the one of the app's sidebar, and its
				tooltip says both in one line. It leads to the provider list. A provider's own
				menu creates a credential for it.
			-->
			<N8nTooltip
				:content="i18n.baseText('agents.modelPickerPrototype.addProvider.tooltip')"
				placement="right"
				:disabled="expanded"
				:show-after="300"
			>
				<button
					type="button"
					:class="$style.connect"
					:aria-label="
						expanded ? undefined : i18n.baseText('agents.modelPickerPrototype.addProvider.tooltip')
					"
					data-testid="agent-model-picker-connect-provider"
					@click="emit('createCredential')"
				>
					<span :class="$style.icon">
						<N8nIcon icon="plus" color="text-light" />
					</span>
					<span v-if="expanded" :class="$style.text">
						<N8nText size="small">{{
							i18n.baseText('agents.modelPickerPrototype.addProvider')
						}}</N8nText>
						<N8nText size="xsmall" color="text-light">
							{{ i18n.baseText('agents.modelPickerPrototype.addProvider.description') }}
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

/*
 * The fade at the bottom edge of the providers, the picker's hint that a list goes on. It
 * is one provider row long. The longer fade of the model list would cover a third of this
 * column. The space under the last provider is as long as the fade, so a column that
 * fits never has a row in it.
 */
$fade: var(--spacing--xl);

/* The providers take the height of the column, less the row at its bottom. */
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
	overflow-y: auto;

	@include scrollbar-mixins.scroll-bar;
	@include scrollbar-mixins.scroll-mask(bottom, $fade);
}

/*
 * Under the providers, which fade out above it, with a little space between. On the rail
 * a line, the one of the band, parts the plus from the icons above it. The wide column
 * has no line here, as it has none under its band: the label of the action parts it.
 */
.footer {
	flex: none;
	padding-top: var(--spacing--2xs);
	border-top: var(--border-width) var(--border-style) transparent;
}

/*
 * The chevron is out of sight, and takes no room, until its row is pointed at, reached
 * with the keyboard, or has its menu open. The column is narrow, and at rest the names of
 * the provider and of its connection have the whole row.
 */
.chevron {
	display: none;
}

.row:hover .chevron,
.row[data-highlighted] .chevron,
.row:focus-within .chevron,
.chevron[aria-expanded='true'] {
	display: inline-flex;
}

/*
 * The band of the column, with its toggle. It has the height of the header of the model
 * list, and the same space follows before the first row. While the column is wide the
 * toggle stands at its far end, as in the app's own sidebar, and the band has no line:
 * the line of the model list starts at the column's edge. The rail has the line.
 */
.band {
	position: sticky;
	top: 0;
	z-index: 1;
	display: flex;
	align-items: center;
	justify-content: flex-end;
	box-sizing: border-box;
	height: var(--spacing--xl);
	margin-bottom: var(--spacing--2xs);
	padding: 0 var(--spacing--4xs) 0 var(--spacing--xs);
	border-bottom: var(--border-width) var(--border-style) transparent;
	background-color: light-dark(var(--background--surface), var(--background--subtle));
}

/*
 * The provider icons have different widths. One slot keeps the names in line. The slot is
 * a block, not a part of a line of text: on a line an icon stands on the baseline, with
 * the room for descenders under it, and so sits above the middle of its row.
 */
.icon {
	display: flex;
	flex-shrink: 0;
	justify-content: center;
	width: var(--spacing--md);
}

/*
 * An action after the providers. It is a button with the measure and the hover of the
 * rows above, so its plus and its label are in line with their icons and names.
 */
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
	text-align: left;
	cursor: pointer;

	&:hover {
		background-color: var(--background--hover);
	}

	&:focus-visible {
		@include focus.focus-ring;
	}
}

/*
 * The rail: the column at rest, as wide as an icon with the inset of a row on each side.
 * Nothing stands beside an icon, so a row keeps no space for it. The toggle and the plus
 * stand over and under the icons, in line with them. An icon takes the whole of its row,
 * so its tooltip answers the pointer anywhere on the row.
 */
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

/* A name over a quieter second line, with the space the rows above have between theirs. */
.text {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
}

.tickSpace {
	visibility: hidden;
}
</style>

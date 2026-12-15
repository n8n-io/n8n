<script setup lang="ts">
import { computed, inject, nextTick, onMounted, ref, useId, watch } from 'vue';
import { useResizeObserver } from '@vueuse/core';
import { N8nBadge, N8nButton, N8nIcon, N8nSpinner, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { RestrictedNodePopover } from '@n8n/frontend-module-type-availability-policies';
import ToolCredentialPicker from './ToolCredentialPicker.vue';
import ToolIcon from './ToolIcon.vue';
import {
	hasToolConnection,
	TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY,
	TOOL_CONNECTION_CREDITS_LABEL_KEY,
	type ToolConnectionItem,
} from './types';
import { resolveToolItemIcon } from './toolItemIcon';

const props = defineProps<{
	item: ToolConnectionItem;
	showConnectAction?: boolean;
	connectLabel?: string;
	connectAriaLabel?: string;
	connectedLabel?: string;
	/** The picker draws no leading icons. */
	iconless?: boolean;
}>();

const emit = defineEmits<{
	'open-detail': [item: ToolConnectionItem];
	connect: [item: ToolConnectionItem];
	disconnect: [item: ToolConnectionItem];
	'select-credential': [item: ToolConnectionItem, authType: string, credentialId: string];
	'credential-dropdown-open': [item: ToolConnectionItem];
	'first-credential-connect': [item: ToolConnectionItem];
	'new-credential-connect': [item: ToolConnectionItem];
}>();

const i18n = useI18n();
const installReasonId = useId();
const credentialAdapter = inject(TOOL_CONNECTION_CREDENTIAL_ADAPTER_KEY, null);
const creditsLabelKey = inject(TOOL_CONNECTION_CREDITS_LABEL_KEY, null);

/**
 * Gateway-backed rows share the credits pill copy with the node creator and
 * model selector: "Free credits" until a top-up or a depleted allowance flips
 * it to a blue "n8n credits" pill. Defaults to "Free credits" when no consumer
 * injects the store-backed key.
 */
const creditsPill = computed(() => {
	const key = creditsLabelKey?.value ?? 'generic.freeCredits';
	return {
		text: i18n.baseText(key),
		type: key === 'generic.freeCredits' ? ('default' as const) : ('info' as const),
	};
});

/**
 * The picker needs both credential definitions and an injected adapter.
 * Consumers that manage credentials elsewhere simply get the static marker below.
 */
const shouldShowCredentialPicker = computed(() => {
	if (!credentialAdapter || !props.item.credentials?.length) return false;
	if (props.item.status === 'connecting') return false;
	if (hasToolConnection(props.item.status)) return true;
	// Gateway credits need no stored credential, so the picker offers them to every user.
	if (props.item.credentials?.some(({ aiGateway }) => aiGateway)) return true;

	return Boolean(
		props.item.credentials?.some(
			({ authType }) => credentialAdapter.getCredentialsByType(authType).length > 0,
		),
	);
});

const placeholderIcon = computed(() => {
	switch (props.item.kind) {
		case 'service':
		case 'mcp-server':
			return 'plug';
		case 'workflow':
			return 'workflow';
		case 'agent':
			return 'bot';
		case 'data-store':
			return 'database';
		case 'node':
		default:
			return 'toolbox';
	}
});

const resolvedIcon = computed(() => resolveToolItemIcon(props.item));

const serviceActionLabel = computed(() =>
	i18n.baseText(
		props.item.status === 'connected' ? 'generic.settings' : 'tools.connection.action.setup',
	),
);

const actionLabel = computed(() => {
	if (props.item.communityPreview) return i18n.baseText('communityNodeDetails.install');
	if (props.item.status === 'disconnected') {
		return i18n.baseText('tools.connection.action.reconnect');
	}
	return props.connectLabel ?? i18n.baseText('tools.connection.action.connect');
});

const installBlocked = computed(
	() => Boolean(props.item.communityPreview) && Boolean(props.item.installDisabled),
);

const isDisabled = computed(() => Boolean(props.item.disabled));
const addDisabledReason = computed(() =>
	props.item.kind === 'collection' ? props.item.addDisabledReason : undefined,
);
// Skill rows never had an icon, so they stay icon-less in a picker that does not opt in.
const isIconless = computed(() => props.iconless || props.item.kind === 'skill');
// A collection row has nothing to open in the picker. Its buttons do all the work.
const isRowNavigable = computed(
	() => props.item.kind !== 'service' && props.item.kind !== 'collection',
);

const restriction = computed(() =>
	props.item.kind === 'node' ? props.item.restriction : undefined,
);
const isActivationBlocked = computed(
	() => Boolean(restriction.value) && !hasToolConnection(props.item.status),
);

const rowRef = ref<HTMLElement | null>(null);

/**
 * Skill and collection descriptions can be long, so these rows cut the description to two lines.
 * A collection row also cuts its name to one line. The full text shows in a tooltip, but only
 * when the text is cut. A cut text in a row that is not a button takes focus, so keyboard users
 * can open the tooltip too.
 */
const clampsDescription = computed(
	() => props.item.kind === 'skill' || props.item.kind === 'collection',
);
const clampsTitle = computed(() => props.item.kind === 'collection');
const descriptionRef = ref<InstanceType<typeof N8nText> | null>(null);
const titleRef = ref<InstanceType<typeof N8nText> | null>(null);
const isDescriptionTruncated = ref(false);
const isTitleTruncated = ref(false);

function isCut(element: unknown) {
	return (
		element instanceof HTMLElement &&
		(element.scrollHeight > element.clientHeight + 1 ||
			element.scrollWidth > element.clientWidth + 1)
	);
}

function measureDescription() {
	isDescriptionTruncated.value = isCut(descriptionRef.value?.$el);
}

function measureTitle() {
	isTitleTruncated.value = isCut(titleRef.value?.$el);
}

onMounted(() => {
	if (clampsDescription.value) measureDescription();
	if (clampsTitle.value) measureTitle();
});
useResizeObserver(
	computed(() => (clampsDescription.value ? descriptionRef.value?.$el : null)),
	measureDescription,
);
useResizeObserver(
	computed(() => (clampsTitle.value ? titleRef.value?.$el : null)),
	measureTitle,
);
watch(
	() => [props.item.title, props.item.description],
	async () => {
		if (!clampsDescription.value && !clampsTitle.value) return;
		await nextTick();
		if (clampsDescription.value) measureDescription();
		if (clampsTitle.value) measureTitle();
	},
);

/**
 * For most rows the button only repeated what clicking the row already does.
 * What survives is the pair that goes somewhere the row body cannot: installing
 * a community package, and connecting an MCP server without a detour through
 * its detail view.
 */
const hasDirectAction = computed(
	() =>
		props.showConnectAction ||
		Boolean(props.item.communityPreview) ||
		props.item.kind === 'mcp-server',
);

function handleRowClick() {
	if (props.item.disabled) return;
	if (isActivationBlocked.value) return;
	if (props.item.status === 'connecting') return;
	emit('open-detail', props.item);
}

const mainActionRef = ref<HTMLElement | null>(null);
const addRef = ref<InstanceType<typeof N8nButton> | null>(null);
const removeRef = ref<InstanceType<typeof N8nButton> | null>(null);
/** Set when "Add" or "Remove" had focus, so focus can move once the button is gone. */
let refocusAfterToggle = false;

function hadFocus(event: MouseEvent) {
	return (
		event.currentTarget instanceof HTMLElement &&
		event.currentTarget.contains(document.activeElement)
	);
}

function handleSkillAdd(event: MouseEvent) {
	refocusAfterToggle = hadFocus(event);
	emit('connect', props.item);
}

function handleRemove(event: MouseEvent) {
	refocusAfterToggle = hadFocus(event);
	emit('disconnect', props.item);
}

function elementOf(button: InstanceType<typeof N8nButton> | null) {
	const element: unknown = button?.$el;
	return element instanceof HTMLElement ? element : null;
}

/**
 * The focused "Add" or "Remove" button leaves the page when the item is added or
 * removed. Move focus to the button that replaces it: Remove on a collection, the
 * row's own button on a skill (it opens the skill), or Add after a remove. So
 * keyboard users stay on the same row.
 */
watch(
	() => (props.item.kind === 'skill' || props.item.kind === 'collection') && props.item.attached,
	async (attached) => {
		if (!refocusAfterToggle) {
			return;
		}
		refocusAfterToggle = false;
		await nextTick();
		const target = attached
			? (elementOf(removeRef.value) ?? mainActionRef.value)
			: elementOf(addRef.value);
		target?.focus();
	},
);

function handleConnect() {
	emit('connect', props.item);
	if (props.item.credentials?.length) {
		emit('first-credential-connect', props.item);
	}
}
</script>

<template>
	<div
		ref="rowRef"
		:class="[
			$style.row,
			$style[`row--${item.kind}`],
			{
				[$style.rowIconless]: isIconless,
				[$style.rowDisabled]: isDisabled,
				[$style.rowRestricted]: !!restriction,
				[$style.rowBlocked]: isActivationBlocked,
			},
		]"
		:data-test-id="`tools-connection-row`"
		:data-row-kind="item.kind"
	>
		<div :class="$style.main">
			<component
				:is="isRowNavigable ? 'button' : 'div'"
				ref="mainActionRef"
				:type="isRowNavigable ? 'button' : undefined"
				:class="[$style.mainAction, { [$style.mainActionStatic]: !isRowNavigable }]"
				:disabled="isRowNavigable ? isDisabled || item.status === 'connecting' : undefined"
				:aria-disabled="isActivationBlocked || undefined"
				data-test-id="tools-connection-row-main"
				@click="isRowNavigable && handleRowClick()"
			>
				<template v-if="item.kind === 'workflow'">
					<span :class="$style.workflowIcon" aria-hidden="true">
						<N8nIcon icon="workflow" :size="20" />
					</span>
					<N8nText :class="$style.workflowTitle" tag="span" bold>{{ item.title }}</N8nText>
					<N8nText
						v-if="item.warning"
						:class="$style.workflowWarning"
						tag="span"
						size="small"
						color="warning"
						data-test-id="tools-connection-row-warning"
					>
						{{ item.warning }}
					</N8nText>
				</template>

				<template v-else>
					<ToolIcon v-if="!isIconless" :source="resolvedIcon" :fallback-icon="placeholderIcon" />
					<span :class="$style.text">
						<span :class="$style.titleRow">
							<N8nTooltip
								:disabled="!isTitleTruncated"
								as-child
								placement="top-start"
								:content-class="$style.fullTextTooltip"
							>
								<template #content>{{ item.title }}</template>
								<N8nText
									ref="titleRef"
									:class="[$style.title, clampsTitle && $style.titleClamped]"
									tag="span"
									bold
									:data-cut="isTitleTruncated || undefined"
									:tabindex="isTitleTruncated && !isRowNavigable ? 0 : undefined"
									data-test-id="tools-connection-row-title"
									>{{ item.title }}</N8nText
								>
							</N8nTooltip>
							<N8nTooltip
								v-if="item.verified"
								:content="i18n.baseText('communityNodeInfo.approved')"
								placement="top"
							>
								<N8nIcon
									icon="shield-half"
									:size="14"
									:class="$style.verifiedIcon"
									:aria-label="i18n.baseText('communityNodeInfo.approved')"
									data-test-id="tools-connection-row-verified-badge"
								/>
							</N8nTooltip>
							<N8nBadge
								v-if="item.freeCredits"
								size="xxsmall"
								:variant="creditsPill.type === 'info' ? 'info' : 'success'"
								data-test-id="tools-connection-row-free-credits"
							>
								{{ creditsPill.text }}
							</N8nBadge>
						</span>
						<N8nTooltip
							v-if="item.description"
							:disabled="!isDescriptionTruncated"
							as-child
							placement="top-start"
							:content-class="$style.fullTextTooltip"
						>
							<template #content>{{ item.description }}</template>
							<N8nText
								ref="descriptionRef"
								:class="[$style.description, clampsDescription && $style.descriptionClamped]"
								tag="span"
								size="small"
								color="text-light"
								:data-cut="isDescriptionTruncated || undefined"
								:tabindex="isDescriptionTruncated && !isRowNavigable ? 0 : undefined"
								data-test-id="tools-connection-row-description"
							>
								{{ item.description }}
							</N8nText>
						</N8nTooltip>
						<N8nText
							v-if="installBlocked && !item.installing"
							:id="installReasonId"
							tag="span"
							size="small"
							color="text-light"
							>{{ i18n.baseText('tools.connection.install.contactAdmin') }}</N8nText
						>
					</span>
				</template>
			</component>
			<slot name="footer" />
		</div>

		<div :class="$style.action">
			<N8nText
				v-if="item.kind === 'collection'"
				size="small"
				color="text-light"
				data-test-id="tools-connection-row-summary"
			>
				{{ item.summary }}
			</N8nText>
			<RestrictedNodePopover
				telemetry-source="tools_connection"
				v-if="restriction"
				:node-type-name="item.title"
				:restriction="restriction"
				:anchor="rowRef"
				:side-offset="48"
			/>
			<N8nTooltip v-else-if="isDisabled" :disabled="!item.disabledReason" placement="top">
				<span
					:class="$style.disabledMarker"
					role="img"
					tabindex="0"
					:aria-label="item.disabledReason"
					data-test-id="tools-connection-row-disabled"
				>
					<N8nIcon icon="info" :size="14" color="text-light" />
				</span>
				<template #content>{{ item.disabledReason }}</template>
			</N8nTooltip>
			<N8nTooltip
				v-else-if="(item.kind === 'skill' || item.kind === 'collection') && !item.attached"
				as-child
				:content="addDisabledReason"
				:disabled="!addDisabledReason"
				:show-after="0"
				placement="top"
			>
				<N8nButton
					ref="addRef"
					variant="outline"
					size="small"
					:disabled="!!addDisabledReason"
					focusable-when-disabled
					:aria-label="connectAriaLabel"
					data-test-id="tools-connection-row-attach"
					@click="handleSkillAdd"
				>
					{{ connectLabel ?? i18n.baseText('generic.add') }}
				</N8nButton>
			</N8nTooltip>
			<template v-else-if="item.kind === 'skill' || item.kind === 'collection'">
				<span :class="$style.statusMarker" data-test-id="tools-connection-row-added">
					<N8nIcon icon="check" :size="14" :class="$style.statusIconConnected" aria-hidden="true" />
					{{ connectedLabel ?? i18n.baseText('tools.connection.action.added') }}
				</span>
				<N8nButton
					v-if="item.kind === 'collection'"
					ref="removeRef"
					variant="ghost"
					size="small"
					:aria-label="
						i18n.baseText('tools.connection.action.removeAriaLabel', {
							interpolate: { name: item.title },
						})
					"
					data-test-id="tools-connection-row-remove"
					@click="handleRemove"
				>
					{{ i18n.baseText('tools.connection.settings.remove') }}
				</N8nButton>
			</template>
			<N8nButton
				v-else-if="item.kind === 'service'"
				variant="outline"
				size="small"
				:label="serviceActionLabel"
				data-test-id="tools-connection-row-service-action"
				@click="handleRowClick"
			/>
			<ToolCredentialPicker
				v-else-if="shouldShowCredentialPicker"
				:item="item"
				:credentials="item.credentials ?? []"
				connect-variant="outline"
				@select-credential="
					(toolItem, authType, credentialId) =>
						emit('select-credential', toolItem, authType, credentialId)
				"
				@credential-dropdown-open="emit('credential-dropdown-open', $event)"
				@first-credential-connect="emit('first-credential-connect', $event)"
				@new-credential-connect="emit('new-credential-connect', $event)"
			/>
			<span
				v-else-if="item.status === 'connected'"
				:class="$style.statusMarker"
				data-test-id="tools-connection-row-connected"
			>
				<N8nIcon icon="check" :size="14" :class="$style.statusIconConnected" aria-hidden="true" />
				{{ connectedLabel ?? i18n.baseText('tools.connection.action.connected') }}
			</span>
			<span
				v-else-if="item.status === 'connecting'"
				:class="$style.statusMarker"
				data-test-id="tools-connection-row-connecting"
			>
				<N8nSpinner size="small" />
				{{ i18n.baseText('tools.connection.action.connecting') }}
			</span>
			<template v-else-if="hasDirectAction">
				<N8nTooltip v-if="installBlocked && !item.installing" as-child placement="top">
					<template #content>{{ i18n.baseText('tools.connection.install.contactAdmin') }}</template>
					<N8nButton
						:label="actionLabel"
						variant="outline"
						size="small"
						disabled
						focusable-when-disabled
						:aria-describedby="installReasonId"
						data-test-id="tools-connection-row-install"
					/>
				</N8nTooltip>
				<N8nButton
					v-else
					variant="outline"
					size="small"
					:loading="item.installing"
					:aria-label="connectAriaLabel"
					:data-test-id="
						item.communityPreview ? 'tools-connection-row-install' : 'tools-connection-row-connect'
					"
					@click="handleConnect"
				>
					<N8nIcon
						v-if="!item.communityPreview && item.status === 'disconnected'"
						icon="circle-x"
						:size="14"
						:class="$style.statusIconDisconnected"
						aria-hidden="true"
					/>
					{{ actionLabel }}
				</N8nButton>
			</template>
			<N8nButton
				v-else-if="item.status === 'disconnected'"
				variant="outline"
				size="small"
				data-test-id="tools-connection-row-disconnected"
				@click="handleRowClick"
			>
				<N8nIcon
					icon="circle-x"
					:size="14"
					:class="$style.statusIconDisconnected"
					aria-hidden="true"
				/>
				{{ i18n.baseText('tools.connection.action.reconnect') }}
			</N8nButton>
		</div>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	width: 100%;
	padding: var(--spacing--2xs) var(--spacing--xs) var(--spacing--2xs) var(--spacing--2xs);
	min-height: 58px;
	border-radius: var(--radius--2xs);
	transition: background-color 120ms ease;

	&:hover {
		background: var(--color--background--light-1);
	}
}

.rowIconless {
	// The row has no icon. Start the text on the same edge as the search icon.
	padding-inline-start: var(--spacing--xs);
}

.rowDisabled {
	opacity: 0.6;

	&:hover {
		background: transparent;
	}
}

.rowRestricted {
	.mainAction > * {
		opacity: 0.45;
	}
}

.rowBlocked {
	.mainAction {
		cursor: not-allowed;
	}

	&:hover {
		background: transparent;
	}
}

// Stacks the row button and the optional footer, which cannot sit inside the button.
.main {
	display: flex;
	flex-direction: column;
	flex: 1 1 0;
	min-width: 0;
	align-self: stretch;
}

.mainAction {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	flex: 1 1 0;
	min-width: 0;
	align-self: stretch;
	padding: 0;
	border: 0;
	background: none;
	color: inherit;
	text-align: left;
	cursor: pointer;

	&:disabled {
		cursor: not-allowed;
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--border-color);
		outline-offset: 2px;
	}
}

.mainActionStatic {
	cursor: default;
}

.row--workflow {
	min-height: 48px;
}

.workflowIcon {
	flex-shrink: 0;
	width: 32px;
	height: 32px;
	display: flex;
	align-items: center;
	justify-content: center;
	color: var(--color--primary);
}

.text {
	flex: 1 1 0;
	min-width: 0;
	display: flex;
	flex-direction: column;
	gap: 2px;
}

.workflowTitle {
	flex: 1 1 0;
	min-width: 0;
	font-weight: var(--font-weight--medium);
}

.workflowWarning {
	flex-shrink: 0;
}

.titleRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.title {
	font-weight: var(--font-weight--medium);
	overflow-wrap: anywhere;
}

.titleClamped {
	min-width: 0;
	@include utils.utils-ellipsis;
}

.verifiedIcon {
	flex-shrink: 0;
	vertical-align: middle;
	color: var(--color--success);
}

.description {
	// Wrap onto further lines rather than truncating; the virtual scroller
	// measures each row's real height, so taller rows lay out correctly.
	white-space: normal;
	overflow-wrap: anywhere;
}

.descriptionClamped {
	display: -webkit-box;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 2;
	line-clamp: 2;
	overflow: hidden;
}

.fullTextTooltip {
	max-width: calc(var(--spacing--5xl) * 2);
	white-space: pre-line;
	overflow-wrap: anywhere;
}

.action {
	flex-shrink: 0;
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

// Status only, for consumers that manage credentials elsewhere. Matches the
// credential picker's connected pill minus the chevron and button semantics.
.statusMarker {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
	padding: var(--spacing--4xs) var(--spacing--3xs);
	color: var(--color--text--tint-1);
	font-size: var(--font-size--2xs);
	white-space: nowrap;
}

.statusIconConnected,
.statusIconDisconnected {
	flex-shrink: 0;
}

.disabledMarker {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	color: var(--color--text--tint-2);
}

.statusIconConnected {
	color: var(--color--success);
}

.statusIconDisconnected {
	color: var(--color--danger);
}
</style>

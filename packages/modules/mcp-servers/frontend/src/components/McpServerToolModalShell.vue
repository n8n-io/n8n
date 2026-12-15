<script setup lang="ts">
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIcon,
	N8nIconButton,
	N8nInlineTextEdit,
	N8nSpinner,
	N8nText,
	type DialogSize,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useId } from 'vue';

// Shared modal shell for MCP server tools (workflows, nodes, and agents), mirroring AgentModal.
const props = withDefaults(
	defineProps<{
		open: boolean;
		title: string;
		editableTitle?: boolean;
		titleMaxLength?: number;
		titleError?: string;
		titleHint?: string;
		titleLoading?: boolean;
		ariaDescription?: string;
		canUpdate?: boolean;
		saving?: boolean;
		saveDisabled?: boolean;
		busy?: boolean;
		showBack?: boolean;
		size?: DialogSize;
	}>(),
	{
		editableTitle: false,
		titleMaxLength: 64,
		titleError: '',
		titleHint: '',
		titleLoading: false,
		ariaDescription: undefined,
		canUpdate: false,
		saving: false,
		saveDisabled: false,
		busy: false,
		showBack: false,
		size: 'xlarge',
	},
);

const emit = defineEmits<{
	'update:open': [value: boolean];
	'update:title': [value: string];
	save: [];
	back: [];
}>();

defineSlots<{
	titlePrefix?: () => unknown;
	headerActions?: () => unknown;
	titleFooterAction?: () => unknown;
	/** Tabs under the title, for example "General" and "Advanced". */
	tabs?: () => unknown;
	default?: () => unknown;
	footerLeft?: () => unknown;
	footerActions?: () => unknown;
}>();

const i18n = useI18n();
const titleMessageId = useId();

function onOpenChange(value: boolean) {
	if (!value && props.busy) return;
	emit('update:open', value);
}

function requestClose() {
	if (!props.busy) emit('update:open', false);
}

function requestBack() {
	if (!props.busy) emit('back');
}

function onEscapeKeyDown(event: KeyboardEvent) {
	if (props.busy) event.preventDefault();
}

function focusDialogInsteadOfTitle(event: Event) {
	event.preventDefault();
	if (event.target instanceof HTMLElement) event.target.focus();
}

function onInteractOutside(event: Event) {
	if (props.busy) event.preventDefault();
}
</script>

<template>
	<N8nDialog
		:open="props.open"
		:size="props.size"
		:aria-description="props.ariaDescription"
		:show-close-button="!props.busy"
		:container-class="$style.dialog"
		data-test-id="mcp-tool-dialog"
		@open-auto-focus="focusDialogInsteadOfTitle"
		@escape-key-down="onEscapeKeyDown"
		@interact-outside="onInteractOutside"
		@update:open="onOpenChange"
	>
		<N8nDialogHeader :class="$style.header">
			<div :class="$style.headerContent">
				<N8nIconButton
					v-if="props.showBack"
					icon="arrow-left"
					variant="ghost"
					size="small"
					:disabled="props.busy"
					:class="$style.backButton"
					:aria-label="i18n.baseText('generic.back')"
					data-test-id="mcp-tool-dialog-back"
					@click="requestBack"
				/>

				<div v-if="$slots.titlePrefix" :class="$style.titlePrefix">
					<slot name="titlePrefix" />
				</div>

				<N8nDialogTitle as-child>
					<div :class="$style.titleGroup">
						<N8nInlineTextEdit
							v-if="props.editableTitle && !props.titleLoading"
							:model-value="props.title"
							:max-length="props.titleMaxLength"
							max-width="100%"
							:disabled="props.busy"
							:aria-invalid="props.titleError ? 'true' : undefined"
							:aria-describedby="props.titleError || props.titleHint ? titleMessageId : undefined"
							:class="[$style.editableTitle, $style.mono]"
							data-test-id="mcp-tool-dialog-title-edit"
							@update:model-value="emit('update:title', $event)"
						/>
						<span
							v-else
							:class="[$style.title, $style.mono]"
							data-test-id="mcp-tool-dialog-title-readonly"
						>
							{{ props.title }}
						</span>
						<N8nSpinner
							v-if="props.titleLoading"
							size="small"
							data-test-id="mcp-tool-dialog-generating-name"
						/>
						<N8nIcon
							v-else-if="props.editableTitle"
							icon="pencil"
							size="small"
							:class="$style.editIcon"
							aria-hidden="true"
						/>
					</div>
				</N8nDialogTitle>

				<div v-if="$slots.headerActions" :class="$style.headerActions">
					<slot name="headerActions" />
				</div>
			</div>

			<div
				v-if="props.titleError || props.titleHint || $slots.titleFooterAction"
				:class="$style.titleFooter"
			>
				<N8nText
					v-if="props.titleError"
					:id="titleMessageId"
					tag="p"
					size="small"
					color="danger"
					:class="$style.titleMessage"
					data-test-id="mcp-tool-dialog-name-error"
				>
					{{ props.titleError }}
				</N8nText>
				<N8nText
					v-else-if="props.titleHint"
					:id="titleMessageId"
					tag="p"
					size="small"
					color="text-light"
					:class="$style.titleMessage"
				>
					{{ props.titleHint }}
				</N8nText>
				<div v-if="$slots.titleFooterAction" :class="$style.titleFooterAction">
					<slot name="titleFooterAction" />
				</div>
			</div>

			<div v-if="$slots.tabs" :class="$style.tabs" data-test-id="mcp-tool-dialog-tabs">
				<slot name="tabs" />
			</div>
		</N8nDialogHeader>

		<N8nDialogBody :class="$style.body" data-test-id="mcp-tool-dialog-body">
			<slot />
		</N8nDialogBody>

		<N8nDialogFooter :class="$style.footer">
			<div :class="$style.footerLayout">
				<div :class="$style.footerLeft">
					<slot name="footerLeft" />
				</div>
				<div :class="$style.footerActions">
					<template v-if="props.canUpdate">
						<N8nButton
							variant="outline"
							:disabled="props.busy"
							:label="i18n.baseText('generic.cancel')"
							data-test-id="mcp-tool-dialog-cancel"
							@click="requestClose"
						/>
						<slot name="footerActions">
							<N8nButton
								variant="solid"
								:loading="props.saving"
								:disabled="props.saveDisabled || props.busy"
								:label="i18n.baseText('generic.save')"
								data-test-id="mcp-tool-dialog-save"
								data-attr="mcp-tool-dialog-save"
								@click="emit('save')"
							/>
						</slot>
					</template>
					<N8nButton
						v-else
						variant="outline"
						:label="i18n.baseText('generic.close')"
						data-test-id="mcp-tool-dialog-close"
						@click="requestClose"
					/>
				</div>
			</div>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;
@use '@n8n/design-system/css/mixins/utils';

[role='dialog'].dialog {
	--n8n-dialog-region--padding: 0;
	--n8n-dialog-close--inset-block-start: calc(
		var(--spacing--md) + (var(--n8n-dialog-title--line) - var(--n8n-dialog-close--size)) / 2
	);
	--n8n-dialog-close--inset-inline-end: var(--spacing--lg);
}

.header {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	padding: var(--spacing--md) var(--spacing--lg);
	padding-inline-end: calc(
		var(--spacing--lg) + var(--n8n-dialog-close--size, var(--spacing--lg)) + var(--spacing--xs)
	);
}

.headerContent {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	width: 100%;
	min-width: 0;
}

.backButton {
	flex-shrink: 0;
}

.titlePrefix {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	color: var(--text-color--subtle);
}

.titleGroup {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	min-width: 0;
	flex: 1;

	&:hover .editIcon,
	&:focus-within .editIcon {
		opacity: 1;
	}
}

.title {
	@include utils.utils-ellipsis;
}

.editableTitle {
	min-width: 0;
	max-width: 100%;
	font: inherit;
	color: inherit;
}

.mono {
	font-family: var(--font-family--monospace);
}

.editIcon {
	flex-shrink: 0;
	opacity: 0;
	color: var(--text-color--subtle);
	transition: opacity var(--duration--snappy) var(--easing--ease-out);
}

.headerActions {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-inline-start: auto;
}

.titleFooter {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

.titleMessage {
	min-width: 0;
}

.titleFooterAction {
	margin-inline-start: auto;
	flex-shrink: 0;
}

.tabs {
	margin-top: var(--spacing--xs);
}

.body {
	// With a footer, the dialog sets the body's bottom padding to the focus width. This token adds space.
	--n8n-dialog-body--padding-block-end: var(--spacing--md);
	box-sizing: border-box;
	min-height: 0;
	max-height: min(70dvh, calc(var(--height--5xl) * 6));
	overflow-y: auto;
	scrollbar-gutter: stable;
	padding: var(--spacing--xs) var(--spacing--lg) 0;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);

	@include scrollbar-mixins.scroll-bar;
}

.footer {
	padding: var(--spacing--md) var(--spacing--lg);
	border-top: var(--border);
}

.footerLayout {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
	width: 100%;
}

.footerLeft,
.footerActions {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.footerActions {
	margin-inline-start: auto;
}

@media (hover: none) {
	.editIcon {
		opacity: 1;
	}
}
</style>

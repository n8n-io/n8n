<script lang="ts" setup>
import { computed, ref, useId, useTemplateRef, watch, type Ref } from 'vue';
import {
	base64EncodedSize,
	exceedsAttachmentSizeLimit,
	formatAttachmentSizeLimit,
	formatTotalAttachmentSizeLimit,
	MAX_TOTAL_ATTACHMENT_BASE64_BYTES,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nIconButton,
	N8nChatInput,
	N8nText,
	N8nTooltip,
	N8nVisuallyHidden,
	type ChatInputTokenQueryEnd,
	type N8nChatInputTokenOptions,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSpeechRecognition } from '@vueuse/core';
import { useFileDrop } from '@/features/ai/shared/composables/useFileDrop';
import { isFileAcceptedByAccept } from '@/features/ai/shared/utils/fileAccept';

const props = withDefaults(
	defineProps<{
		/** Blocks workflow canvas shortcuts while the textarea has focus. Defaults to true. */
		blockCanvasShortcuts?: boolean;
		modelValue: string;
		placeholder?: string;
		/** Read animation frames here so chat hosts do not render on each tick. */
		placeholderPreview?: Readonly<Ref<string | undefined>>;
		isStreaming: boolean;
		/** Override the action button separately from the composer busy state. */
		showStopButton?: boolean;
		canSubmit: boolean;
		disabled?: boolean;
		showVoice?: boolean;
		/** Tab in the input emits `tab` instead of moving focus. Set it only when Tab has something to accept. */
		acceptsTab?: boolean;
		showAttach?: boolean;
		/**
		 * Shows the built-in attach button. A host that renders its own attach
		 * button sets this to false. Files can still be dropped or pasted.
		 */
		showAttachButton?: boolean;
		/** Also shows the attach button. Without it, files can still be dropped or pasted. */
		acceptedMimeTypes?: string;
		/**
		 * Base64-encoded size of the files already staged in the composer. Needed
		 * because the combined budget spans the whole message, not just the batch being
		 * added, and this component does not own the attachment list.
		 *
		 * Encoded rather than raw: base64 pads each file up to a multiple of 4, so
		 * encoding a raw total undercounts the real payload and would let through a
		 * batch the backend then rejects.
		 */
		attachedEncodedBytes?: number;
		/**
		 * Largest file in bytes, for a host that uploads files as they are rather
		 * than as base64 in the message. It replaces the per-file and message-wide
		 * base64 limits.
		 */
		maxFileBytes?: number;
		autosize?: boolean | { minRows: number; maxRows: number };
		/** Keeps the composer at this CSS height, including its attachment row. */
		composerHeight?: string;
		maxLength?: number;
		/** Turns on inline tokens, such as @-mentions, in the composer text. */
		tokens?: N8nChatInputTokenOptions;
	}>(),
	{
		blockCanvasShortcuts: true,
		placeholder: undefined,
		showStopButton: undefined,
		showAttachButton: true,
		acceptedMimeTypes: undefined,
		attachedEncodedBytes: 0,
		maxFileBytes: undefined,
		autosize: () => ({ minRows: 2, maxRows: 6 }),
		maxLength: undefined,
		tokens: undefined,
	},
);

const emit = defineEmits<{
	'update:modelValue': [value: string];
	submit: [];
	stop: [];
	tab: [];
	'files-selected': [files: File[]];
	/** Files dropped, pasted or picked whose type `acceptedMimeTypes` does not allow. */
	'files-rejected': [files: File[]];
	/** With `tokens`: the query after `@`, or `undefined` with the reason when it ends without a pick. */
	'token-query': [query: string | undefined, end?: ChatInputTokenQueryEnd];
}>();

const i18n = useI18n();
const voiceReasonId = useId();
const toast = useToast();
const inputRef = useTemplateRef<InstanceType<typeof N8nChatInput>>('inputRef');
const fileInputRef = useTemplateRef<HTMLInputElement>('fileInputRef');
const resolvedPlaceholder = computed(() => props.placeholderPreview?.value ?? props.placeholder);
const canAcceptFiles = computed(() =>
	Boolean(props.showAttach && !props.disabled && !props.isStreaming),
);
const acceptedMimeTypeList = computed(() =>
	(props.acceptedMimeTypes ?? '')
		.split(',')
		.map((type) => type.trim())
		.filter(Boolean),
);
const fileDrop = useFileDrop(canAcceptFiles, handleFiles, acceptedMimeTypeList);

// Voice input
const committedSpokenMessage = ref('');
const speechInput = useSpeechRecognition({
	continuous: true,
	interimResults: true,
	lang: navigator.language,
});

watch(speechInput.result, (spoken) => {
	if (props.showVoice && !props.disabled) {
		const prefix = committedSpokenMessage.value;
		const separator = prefix.length > 0 ? ' ' : '';
		emit('update:modelValue', prefix + separator + spoken.trimStart());
	}
});

watch(
	speechInput.isFinal,
	(final) => {
		if (final && props.showVoice) {
			committedSpokenMessage.value = props.modelValue;
		}
	},
	{ flush: 'post' },
);

watch(
	() => props.disabled,
	(disabled) => {
		if (disabled && speechInput.isListening.value) speechInput.stop();
	},
);

function handleMic() {
	committedSpokenMessage.value = props.modelValue;
	if (speechInput.isListening.value) {
		speechInput.stop();
	} else {
		speechInput.start();
	}
}

function handleAttach() {
	fileInputRef.value?.click();
}

function focusInput(options?: FocusOptions) {
	inputRef.value?.focusInput(options);
}

/** Returns the native textarea while the component is mounted. */
function getInputElement(): HTMLTextAreaElement | undefined {
	return inputRef.value?.getInputElement();
}

/** Returns the element that takes the text: the textarea, or the rich editor with `tokens`. */
function getEditorElement(): HTMLElement | undefined {
	return inputRef.value?.getEditorElement();
}

/** The token commands of the composer, while `tokens` is set. */
function getTokenEditor() {
	return inputRef.value?.getTokenEditor();
}

/** Returns the element around the send and stop button while the component is mounted. */
function getSendStopButtonElement(): HTMLElement | undefined {
	return inputRef.value?.getSendStopButtonElement();
}

/**
 * Keep the files the backend will accept and warn about the rest.
 *
 * Checked here only so the user finds out before uploading megabytes — the backend
 * enforces the same limits authoritatively. Both checks convert to the encoded size
 * first: the limits are denominated in base64 bytes, so comparing `File.size` against
 * them directly would admit files ~4/3 too large.
 */
function withinSizeLimit(files: File[]): File[] {
	if (props.maxFileBytes !== undefined) return withinFileLimit(files, props.maxFileBytes);
	const oversized = files.filter((file) => exceedsAttachmentSizeLimit(file.size));
	if (oversized.length > 0) {
		toast.showError(
			new Error(
				i18n.baseText('chat.attachment.tooLarge.message', {
					interpolate: {
						fileNames: oversized.map((file) => file.name).join(', '),
						limit: formatAttachmentSizeLimit(),
					},
				}),
			),
			i18n.baseText('chat.attachment.tooLarge.title'),
		);
	}

	// Take files in order while they still fit the message-wide budget, so a partial
	// selection still goes through rather than failing the batch wholesale.
	let usedBytes = props.attachedEncodedBytes;
	const accepted: File[] = [];
	let droppedForBudget = false;

	for (const file of files) {
		if (exceedsAttachmentSizeLimit(file.size)) continue;
		const encoded = base64EncodedSize(file.size);
		if (usedBytes + encoded > MAX_TOTAL_ATTACHMENT_BASE64_BYTES) {
			droppedForBudget = true;
			continue;
		}
		usedBytes += encoded;
		accepted.push(file);
	}

	if (droppedForBudget) {
		toast.showError(
			new Error(
				i18n.baseText('chat.attachment.totalTooLarge.message', {
					interpolate: { limit: formatTotalAttachmentSizeLimit() },
				}),
			),
			i18n.baseText('chat.attachment.totalTooLarge.title'),
		);
	}

	return accepted;
}

function withinFileLimit(files: File[], maxBytes: number): File[] {
	const oversized = files.filter((file) => file.size > maxBytes);
	if (oversized.length > 0) {
		toast.showError(
			new Error(
				i18n.baseText('chat.attachment.tooLarge.message', {
					interpolate: {
						fileNames: oversized.map((file) => file.name).join(', '),
						limit: `${(maxBytes / (1024 * 1024)).toFixed(1)} MB`,
					},
				}),
			),
			i18n.baseText('chat.attachment.tooLarge.title'),
		);
	}
	return files.filter((file) => file.size <= maxBytes);
}

function handleFiles(files: File[]) {
	const acceptedByType = files.filter((file) =>
		isFileAcceptedByAccept(file.name, file.type, props.acceptedMimeTypes ?? ''),
	);
	const rejected = files.filter((file) => !acceptedByType.includes(file));
	if (rejected.length > 0) emit('files-rejected', rejected);
	const accepted = withinSizeLimit(acceptedByType);
	if (accepted.length > 0) emit('files-selected', accepted);
}

function handleFileSelect(e: Event) {
	const target = e.target as HTMLInputElement;
	const files = target.files;
	if (!files || files.length === 0) return;
	handleFiles(Array.from(files));
	target.value = '';
	focusInput();
}

function handleKeydown(e: KeyboardEvent) {
	// Only the textarea gets tab-to-autocomplete; other focusable children
	// (attach/mic buttons, leading-slot chips) must keep normal Tab navigation.
	const isTextareaFocused =
		(e.target as HTMLElement)?.tagName === 'TEXTAREA' || e.target === getEditorElement();
	if (props.acceptsTab && e.key === 'Tab' && !e.shiftKey && isTextareaFocused) {
		e.preventDefault();
		emit('tab');
	}
}

function handleSubmit() {
	if (!props.canSubmit) {
		return;
	}

	speechInput.stop();
	emit('submit');
}

defineExpose({
	focus: focusInput,
	getInputElement,
	getEditorElement,
	getTokenEditor,
	getSendStopButtonElement,
	openFilePicker: handleAttach,
});
</script>

<template>
	<div
		:class="$style.inputWrapper"
		@dragenter="fileDrop.handleDragEnter"
		@dragleave="fileDrop.handleDragLeave"
		@dragover="fileDrop.handleDragOver"
		@drop="fileDrop.handleDrop"
		@paste="fileDrop.handlePaste"
		@keydown.capture="handleKeydown"
	>
		<slot name="above" />
		<div
			v-if="fileDrop.isDragging.value"
			:class="$style.dropOverlay"
			data-test-id="chat-input-drop-overlay"
		>
			<N8nText color="text-dark">{{ i18n.baseText('chatInputBase.dropOverlay') }}</N8nText>
		</div>

		<input
			v-if="showAttach"
			ref="fileInputRef"
			type="file"
			:class="$style.fileInput"
			:accept="acceptedMimeTypes"
			multiple
			@change="handleFileSelect"
		/>

		<N8nChatInput
			ref="inputRef"
			:class="{ [$style.fixedHeightInput]: composerHeight }"
			:style="composerHeight ? { '--chat-input-height': composerHeight } : undefined"
			data-test-id="chat-input-composer"
			:block-canvas-shortcuts="blockCanvasShortcuts"
			:model-value="modelValue"
			:placeholder="resolvedPlaceholder"
			:streaming="showStopButton ?? isStreaming"
			:disabled="disabled"
			:submit-disabled="!canSubmit"
			send-button-test-id="instance-ai-send-button"
			stop-button-test-id="instance-ai-stop-button"
			:autosize="composerHeight ? false : autosize"
			:layout="composerHeight || autosize !== false ? 'multiline' : 'single-line'"
			:max-length="maxLength"
			:tokens="tokens"
			@update:model-value="emit('update:modelValue', $event)"
			@token-query="(query, end) => emit('token-query', query, end)"
			@submit="handleSubmit"
			@stop="emit('stop')"
		>
			<template #leading>
				<div v-if="composerHeight" :class="$style.attachmentRow">
					<slot name="header" />
					<slot name="attachments" />
				</div>
				<template v-else>
					<slot name="header" />
					<slot name="attachments" />
				</template>
			</template>
			<template #left-actions>
				<slot name="footer-start" />
			</template>
			<template #right-actions>
				<slot name="right-actions" />
				<N8nTooltip
					v-if="showAttach && showAttachButton && acceptedMimeTypes !== undefined"
					as-child
					:content="i18n.baseText('chatInputBase.button.attach')"
					placement="top"
				>
					<N8nIconButton
						variant="ghost"
						:disabled="disabled || isStreaming"
						focusable-when-disabled
						icon="paperclip"
						icon-size="large"
						:aria-label="i18n.baseText('chatInputBase.button.attach')"
						data-test-id="chat-input-attach-button"
						@click.stop="handleAttach"
					/>
				</N8nTooltip>
				<N8nTooltip v-if="showVoice && speechInput.isSupported" as-child placement="top">
					<template #content>{{
						i18n.baseText(
							isStreaming
								? 'chatInputBase.button.dictate.stopResponse'
								: 'chatInputBase.button.dictate',
						)
					}}</template>
					<N8nIconButton
						variant="ghost"
						:disabled="disabled || isStreaming"
						:focusable-when-disabled="isStreaming"
						:aria-describedby="isStreaming ? voiceReasonId : undefined"
						:icon="speechInput.isListening.value ? 'square' : 'mic'"
						:class="{ [$style.recording]: speechInput.isListening.value }"
						icon-size="large"
						:aria-label="i18n.baseText('chatInputBase.button.dictate')"
						data-test-id="chat-input-voice-button"
						@click.stop="handleMic"
					/>
				</N8nTooltip>
			</template>
		</N8nChatInput>
		<!-- Screen readers do not always open the tooltip, e.g. swipe navigation on touch. -->
		<N8nVisuallyHidden
			v-if="showVoice && speechInput.isSupported && isStreaming"
			:id="voiceReasonId"
			>{{ i18n.baseText('chatInputBase.button.dictate.stopResponse') }}</N8nVisuallyHidden
		>
	</div>
</template>

<style lang="scss" module>
.inputWrapper {
	position: relative;
	width: 100%;
}

/* The input container of `N8nChatInput`, with a textarea or the rich editor of inline tokens. */
.fixedHeightInput > div:first-child {
	height: var(--chat-input-height);

	> textarea {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
	}

	> textarea + div {
		flex-shrink: 0;
	}
}

.attachmentRow {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	flex-shrink: 0;
	min-height: var(--height--xs);
	max-height: var(--height--3xl);
	overflow-y: auto;

	&:empty {
		display: none;
	}
}

.dropOverlay {
	position: absolute;
	inset: 0;
	z-index: 2;
	display: flex;
	align-items: center;
	justify-content: center;
	background-color: color-mix(in srgb, var(--color--background--light-2) 95%, transparent);
	border: var(--border);
	border-color: var(--color--secondary);
	border-radius: var(--radius--lg);
	pointer-events: none;
}

.fileInput {
	display: none;
}

.recording {
	color: var(--color--danger);
}
</style>

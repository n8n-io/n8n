<script setup lang="ts">
import { N8nButton, N8nIcon, N8nSendStopButton } from '@n8n/design-system';
import { getClientBrand, MCP_SETTINGS_VIEW, useMCPStore } from '@n8n/frontend-module-mcp';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useResizeObserver } from '@vueuse/core';
import { useRouter } from 'vue-router';
// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
import { useMcpTrialStore } from '@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store';
// EOF Experiment cleanup

import {
	ensurePersonalProjectId,
	useInstanceAiHandoff,
} from '@/features/ai/instanceAi/composables/useInstanceAiHandoff';

import {
	useBuildManuallyByDefaultStore,
	type EmptyCanvasConnectOption,
} from '../stores/buildManuallyByDefault.store';

const props = defineProps<{
	/** True while the canvas has no nodes. The composer shows only then. */
	isCanvasEmpty: boolean;
}>();

// The canvas Assistant button that the composer minimizes into.
const ASSISTANT_BUTTON_SELECTOR = '[data-test-id="instance-ai-canvas-action-button"]';
// The input grows with the prompt up to this many lines, then scrolls.
const MAX_INPUT_LINES = 8;
// While the user writes, the input shows at least this many lines.
const MIN_ACTIVE_LINES = 3;

const i18n = useI18n();
const router = useRouter();
const toast = useToast();
const store = useBuildManuallyByDefaultStore();
const mcpStore = useMCPStore();
// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
const mcpTrial = useMcpTrialStore();
// EOF Experiment cleanup
const { startThread } = useInstanceAiHandoff();

const claudeIcon = getClientBrand('Claude').icon;

const formRef = useTemplateRef<HTMLFormElement>('form');
const inputRef = useTemplateRef<HTMLTextAreaElement>('input');
const flightRef = useTemplateRef<HTMLDivElement>('flight');
const flightDotRef = useTemplateRef<HTMLDivElement>('flightDot');

const prompt = ref('');
const isSending = ref(false);
const hasText = computed(() => prompt.value.trim().length > 0);
const isFocused = ref(false);
/** The "or connect" row collapses while the user writes a prompt. */
const isConnectRowHidden = computed(() => isFocused.value || hasText.value);
/** True when the input shows more than one line. The composer is a pill until then. */
const isMultiline = ref(false);

/**
 * Sizes the input: one line while it is empty and has no focus, otherwise
 * MIN_ACTIVE_LINES to MAX_INPUT_LINES lines.
 * Returns true when the input switched between one line and more.
 */
function resizeInput(): boolean {
	const input = inputRef.value;
	if (!input) return false;
	if (input.value === '' && !isFocused.value) {
		const wasMultiline = isMultiline.value;
		isMultiline.value = false;
		input.style.height = '';
		return wasMultiline;
	}
	const lineHeight = parseFloat(getComputedStyle(input).lineHeight);
	if (!lineHeight) return false;
	// An empty input measures its placeholder, which can wrap on a narrow composer.
	if (input.value === '') {
		const style = getComputedStyle(input);
		const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) || 0;
		return setInputLines(input, MIN_ACTIVE_LINES, lineHeight, padding);
	}

	// Measure the content at its natural height without animating, then animate from
	// the height shown now. Restoring the current computed height, not the inline target,
	// keeps a running animation going when this runs again during it. The computed
	// height ignores the scale of the bar's enter and leave transition.
	const previousHeight = getComputedStyle(input).height;
	const transition = input.style.transition;
	input.style.transition = 'none';
	input.style.height = '0';
	const style = getComputedStyle(input);
	const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) || 0;
	const lines = Math.round((input.scrollHeight - padding) / lineHeight);
	input.style.height = previousHeight;
	void input.offsetHeight;
	input.style.transition = transition;

	return setInputLines(input, Math.max(lines, MIN_ACTIVE_LINES), lineHeight, padding);
}

function setInputLines(
	input: HTMLTextAreaElement,
	lines: number,
	lineHeight: number,
	padding: number,
): boolean {
	const wasMultiline = isMultiline.value;
	isMultiline.value = true;
	input.style.height = `${Math.min(lines, MAX_INPUT_LINES) * lineHeight + padding}px`;
	return !wasMultiline;
}

async function fitInput() {
	await nextTick();
	// The multiline input is narrower and has paddings, so measure again in that layout.
	// It is never wider than the one-line input, so the measurements cannot switch
	// back and forth.
	if (resizeInput()) {
		await nextTick();
		resizeInput();
	}
}

watch(prompt, fitInput);
// The input opens to MIN_ACTIVE_LINES on focus. It goes back to one line on blur
// only when it is empty.
watch(isFocused, fitInput);

// The composer leaves the DOM when the canvas gets a node and comes back with a new
// input, while the prompt stays. Size the new input to it.
watch(inputRef, (input) => {
	// A focused input that leaves the DOM gets no blur event.
	if (!input) isFocused.value = false;
	else void fitInput();
});

// A narrower canvas narrows the form, so the prompt wraps again.
let formWidth = 0;
useResizeObserver(formRef, ([entry]) => {
	const width = entry.contentRect.width;
	if (width === formWidth) return;
	formWidth = width;
	void fitInput();
});

/** Start and end of the dot that flies from the composer to the Assistant button. */
const flight = ref<{ x: number; fromY: number; toY: number } | null>(null);

function onShown() {
	store.trackComposerShown();
	void store.refreshConnectedMcpClients();
}

onMounted(() => {
	if (props.isCanvasEmpty) onShown();
});

function prefersReducedMotion() {
	return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

async function flyToAssistantButton() {
	const form = formRef.value;
	const target = document.querySelector(ASSISTANT_BUTTON_SELECTOR);
	if (!form || !target || prefersReducedMotion()) return;

	const formRect = form.getBoundingClientRect();
	const targetRect = target.getBoundingClientRect();
	flight.value = {
		x: targetRect.left + targetRect.width / 2,
		fromY: formRect.top + formRect.height / 2,
		toY: targetRect.top + targetRect.height / 2,
	};
	await nextTick();

	const outer = flightRef.value;
	const dot = flightDotRef.value;
	if (!outer || !dot) {
		flight.value = null;
		return;
	}
	// Timings and keyframes come from the design prototype.
	const timing = { duration: 680, delay: 120, fill: 'both' as const };
	const move = outer.animate(
		[
			{ transform: 'translateY(0)' },
			{ transform: `translateY(${flight.value.toY - flight.value.fromY}px)` },
		],
		{ ...timing, easing: 'cubic-bezier(0.45, 0, 0.2, 1)' },
	);
	dot.animate(
		[
			{ opacity: 0, transform: 'scale(0.55)', offset: 0 },
			{ opacity: 1, transform: 'scale(1.08)', offset: 0.14 },
			{ opacity: 1, transform: 'scale(1)', offset: 0.3 },
			{ opacity: 1, transform: 'scale(0.96)', offset: 0.86 },
			{ opacity: 0, transform: 'scale(0.9)', offset: 1 },
		],
		{ ...timing, easing: 'linear' },
	);
	move.onfinish = () => {
		flight.value = null;
	};
}

// Runs before the re-render, so the composer is still in the DOM when it measures.
watch(
	() => props.isCanvasEmpty,
	(isEmpty, wasEmpty) => {
		if (isEmpty === wasEmpty) return;
		if (isEmpty) {
			onShown();
			return;
		}
		void flyToAssistantButton();
		store.minimizeComposer();
	},
);

async function onSubmit() {
	const message = prompt.value.trim();
	if (!message || isSending.value) return;
	isSending.value = true;
	try {
		const projectId = await ensurePersonalProjectId();
		if (!projectId) {
			showStartFailed();
			return;
		}
		const outcome = await startThread(
			projectId,
			message,
			{ kind: 'user_typed' },
			{ source: 'empty_canvas_composer', origin: 'internal' },
		);
		if (outcome !== 'started') return;
		// Track only a started thread, so failed hand-offs do not count as sends.
		store.trackComposerPromptSent(message);
		prompt.value = '';
	} catch {
		showStartFailed();
	} finally {
		isSending.value = false;
	}
}

// startThread shows its own toast when it returns 'failed'. This one covers the
// cases where nothing else tells the user.
function showStartFailed() {
	toast.showError(
		new Error(i18n.baseText('experiments.buildManuallyByDefault.composer.startFailed.message')),
		i18n.baseText('experiments.buildManuallyByDefault.composer.startFailed.title'),
	);
}

function onKeyDown(event: KeyboardEvent) {
	if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
	event.preventDefault();
	void onSubmit();
}

async function onConnectOptionClick(client: EmptyCanvasConnectOption) {
	store.trackConnectOptionClicked(client);
	// While MCP access is off, a client can't connect: the settings page asks to turn it on first.
	const opensConnectDialog = client === 'claude' && mcpStore.mcpAccessEnabled;
	const failure = await router.push({ name: MCP_SETTINGS_VIEW });
	// The connect dialog lives on the MCP settings page and opens on Claude by default.
	// Open it only after the page loaded, so it never shows on a later visit.
	if (!failure && opensConnectDialog) mcpStore.openConnectPopover();
}
</script>

<template>
	<!-- Covers the canvas without catching clicks, so the bar can query the canvas width. -->
	<div :class="$style.root">
		<Transition :name="$style.barTransition">
			<div
				v-if="isCanvasEmpty"
				:class="$style.bar"
				data-test-id="empty-canvas-composer"
				@click.stop
				@mousedown.stop
			>
				<form
					ref="form"
					:class="[$style.form, { [$style.formMultiline]: isMultiline }]"
					@submit.prevent="onSubmit"
				>
					<!-- A native textarea: resizeInput() measures and animates its height for the pill-to-box switch, which N8nInput's autosize does not support. -->
					<textarea
						ref="input"
						v-model="prompt"
						:class="[$style.textarea, 'ignore-key-press-canvas', 'ignore-key-press-node-creator']"
						rows="1"
						:aria-label="i18n.baseText('experiments.buildManuallyByDefault.composer.label')"
						:placeholder="i18n.baseText('experiments.buildManuallyByDefault.composer.placeholder')"
						:disabled="isSending"
						data-test-id="empty-canvas-composer-input"
						data-attr="empty-canvas-composer-input"
						@keydown="onKeyDown"
						@focus="isFocused = true"
						@blur="isFocused = false"
					/>
					<N8nSendStopButton
						:class="$style.send"
						:disabled="!hasText || isSending"
						send-button-test-id="empty-canvas-composer-send"
						data-attr="empty-canvas-composer-send"
						@send="onSubmit"
					/>
				</form>
				<!-- Experiment cleanup (175_surface_mcp_to_trial_users_v2): restore v-if="store.showConnectRow". -->
				<div
					v-if="store.showConnectRow && !mcpTrial.shouldShowEntryPoints"
					:class="[$style.connectRow, { [$style.connectRowHidden]: isConnectRowHidden }]"
					:inert="isConnectRowHidden || undefined"
					data-test-id="empty-canvas-composer-connect-row"
				>
					<span :class="$style.connectLabel">
						{{ i18n.baseText('experiments.buildManuallyByDefault.composer.orConnect') }}
					</span>
					<N8nButton
						variant="outline"
						size="medium"
						data-test-id="empty-canvas-composer-connect-claude"
						data-attr="empty-canvas-composer-connect-claude"
						@click="onConnectOptionClick('claude')"
					>
						<span :class="[$style.option, $style.optionClaude]">
							<component
								:is="claudeIcon"
								v-if="claudeIcon"
								:class="$style.claudeIcon"
								aria-hidden="true"
							/>
							{{ i18n.baseText('experiments.buildManuallyByDefault.composer.claude') }}
						</span>
					</N8nButton>
					<N8nButton
						variant="outline"
						size="medium"
						data-test-id="empty-canvas-composer-connect-other"
						data-attr="empty-canvas-composer-connect-other"
						@click="onConnectOptionClick('other_assistants')"
					>
						<span :class="$style.option">
							<N8nIcon icon="mcp" :size="14" aria-hidden="true" />
							{{ i18n.baseText('experiments.buildManuallyByDefault.composer.otherAssistants') }}
						</span>
					</N8nButton>
				</div>
			</div>
		</Transition>
		<Teleport to="body">
			<div
				v-if="flight"
				ref="flight"
				:class="$style.flight"
				:style="{ left: `${flight.x}px`, top: `${flight.fromY}px` }"
				aria-hidden="true"
			>
				<div ref="flightDot" :class="$style.flightDot">
					<N8nIcon icon="n8n-assistant" :size="16" />
				</div>
			</div>
		</Teleport>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/common/var';
@use '@n8n/design-system/css/mixins/mixins';
@use '@n8n/design-system/css/mixins/focus';

// Timings and curves come from the design prototype. No duration token matches them.
$ease-grow: cubic-bezier(0.2, 0.8, 0.2, 1);
// No size token fits the 400px width from the design, or the 300px minimum width,
// which is the narrowest width where the whole placeholder fits.
$form-width: 400px;
$form-min-width: 300px;
// Space for the canvas zoom controls at the bottom left: up to five buttons, their margin and a gap.
$controls-reserve: 240px;
// Below this canvas width, the "or connect" row (about 332px wide, right-aligned) would
// cover the zoom controls, so it hides. MCP stays in Settings. About 332px + the
// controls reserve + the right margin.
$connect-row-min-canvas: 600px;
// The form's paddings and the gap before the medium send button.
$form-padding-block: var(--spacing--2xs);
$form-padding-right: var(--spacing--2xs);
$form-gap: var(--spacing--4xs);
$send-button-size: var(--height--md);
// Space the input keeps free for the send button in the multiline layout. The form's
// right padding is wider than the 6px scrollbar, so the button stays clear of it.
$send-reserve: calc(#{$form-gap} + #{$send-button-size} + #{$form-padding-right});

.root {
	position: absolute;
	inset: 0;
	// The size container starts its own stacking context, so the layer carries the z-index.
	// No z-index token exists. 10 matches the other NodeView canvas overlays.
	z-index: 10;
	container-type: inline-size;
	pointer-events: none;
}

.bar {
	position: absolute;
	left: 50%;
	bottom: var(--spacing--xl);
	translate: -50%;
	transform-origin: 50% 100%;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--2xs);
	width: max-content;
	pointer-events: auto;

	// A centred bar would cover the zoom controls. Move it to the right, like the execute buttons.
	@container (max-width: #{$form-width + $controls-reserve * 2 - 1}) {
		left: auto;
		right: var(--spacing--sm);
		translate: none;
		transform-origin: 100% 100%;
		// The connect row lines up with the right edge of the composer too.
		align-items: flex-end;
	}
}

.form {
	display: flex;
	align-items: flex-end;
	justify-content: space-between;
	gap: $form-gap;
	width: $form-width;
	max-width: calc(100cqw - var(--spacing--xl) * 2);
	// Wins over max-width, so the composer never gets too small on a narrow canvas.
	min-width: $form-min-width;

	@container (max-width: #{$form-width + $controls-reserve * 2 - 1}) {
		max-width: calc(100cqw - #{$controls-reserve} - var(--spacing--sm));
	}
	padding-block: $form-padding-block;
	padding-inline-start: var(--spacing--sm);
	padding-inline-end: $form-padding-right;
	background: var(--background--surface);
	background-clip: padding-box;
	border: var(--border-width, 1px) var(--border-style, solid) var(--border-color--subtle);
	// Half the height of the one-line form (the send button, the paddings and the
	// border), so it is a full pill. --radius--full would animate badly to the box.
	border-radius: calc(#{$send-button-size} / 2 + #{$form-padding-block} + var(--border-width, 1px));
	box-shadow: var(--shadow--xs);
	// Clips the input's scrollbar to the rounded corners.
	overflow: hidden;
	transition: border-radius 240ms $ease-grow;

	@media (prefers-reduced-motion: reduce) {
		transition: none;
	}

	// The input has no outline of its own, so the form shows the focus ring.
	&:has(.textarea:focus-visible) {
		@include focus.focus-ring-with-border;
	}
}

// The prompt wraps: the pill becomes a rounded box. The paddings stay the same, so
// the text keeps its width.
.formMultiline {
	border-radius: var(--radius--lg);
}

.textarea {
	flex: 1;
	min-width: 0;
	box-sizing: border-box;
	// The input reaches the top and bottom borders in both layouts, and the paddings
	// keep the text in place. So the pill and the box differ only in height, and the
	// switch between them animates without a jump. The extra bottom padding lines the
	// one-line text up with the send button.
	$input-padding-bottom: calc(#{$form-padding-block} + var(--spacing--4xs));
	// One line. resizeInput() sets the height of a longer prompt.
	height: calc(var(--height--xs) + #{$form-padding-block} + #{$input-padding-bottom});
	margin: calc(#{$form-padding-block} * -1) 0;
	padding: $form-padding-block 0 $input-padding-bottom;
	border: 0;
	outline: none;
	resize: none;
	overflow-y: hidden;
	background: transparent;
	color: var(--text-color);
	font-family: var(--font-family);
	font-size: var(--font-size--md);
	font-weight: var(--font-weight--regular);
	line-height: var(--line-height--xl);
	// Only the height animates: resizeInput() measures the margins and paddings.
	transition: height 240ms $ease-grow;

	@media (prefers-reduced-motion: reduce) {
		transition: none;
	}

	&::placeholder {
		color: var(--text-color--subtler);
		opacity: 1;
	}

	// The input also reaches the right border, so the prompt scrolls under the borders
	// and the scrollbar sits on the right border. The padding keeps the text clear of
	// the send button, which sits on top of the input.
	.formMultiline & {
		margin-inline-end: calc(#{$send-reserve} * -1);
		padding-inline-end: $send-reserve;
		overflow-y: auto;
		@include mixins.scroll-bar;

		// Chromium ignores the mixin's 6px ::-webkit-scrollbar while scrollbar-width or
		// scrollbar-color is set, and its classic "thin" scrollbar (about 11px) runs under
		// the send button. Without them, Chromium and Safari use the 6px scrollbar, which
		// fits in the form's right padding.
		@supports selector(::-webkit-scrollbar) {
			scrollbar-width: auto;
			scrollbar-color: auto;
		}
	}
}

// Keeps the send button above the input, which runs under it. The button keeps the
// same place in both layouts.
.send {
	position: relative;
}

.connectRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	overflow: hidden;
	max-height: var(--height--md);
	margin-top: 0;
	opacity: 1;
	visibility: visible;
	transition:
		opacity var(--duration--snappy) ease-out 80ms,
		max-height 240ms $ease-grow,
		margin-top 240ms $ease-grow;

	@container (max-width: #{$connect-row-min-canvas - 1}) {
		display: none;
	}
}

// Collapses the row and cancels the column gap, so the composer grows into the space.
.connectRowHidden {
	max-height: 0;
	margin-top: calc(var(--spacing--2xs) * -1);
	opacity: 0;
	visibility: hidden;
	transition:
		opacity 120ms ease-out,
		max-height 240ms $ease-grow,
		margin-top 240ms $ease-grow,
		visibility 0s linear 240ms;
}

.connectLabel {
	color: var(--text-color--subtler);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--xs);
	white-space: pre;
}

.option {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.optionClaude {
	gap: var(--spacing--2xs);
}

.claudeIcon {
	width: var(--spacing--sm);
	height: var(--spacing--sm);
	flex-shrink: 0;
}

// The composer slides down and fades out when the canvas gets its first node.
.barTransition {
	&:global(-enter-active) {
		transition:
			opacity 240ms ease-out,
			transform 240ms ease-out;
	}

	&:global(-leave-active) {
		transition:
			opacity 240ms ease-in,
			transform 320ms cubic-bezier(0.4, 0, 1, 1);
	}

	&:global(-enter-from),
	&:global(-leave-to) {
		opacity: 0;
		transform: translateY(var(--spacing--xs)) scale(0.96);
	}

	@media (prefers-reduced-motion: reduce) {
		&:global(-enter-active),
		&:global(-leave-active) {
			transition: none;
		}
	}
}

.flight {
	position: fixed;
	z-index: var.$index-popper;
	pointer-events: none;
}

.flightDot {
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--height--lg);
	height: var(--height--lg);
	margin: calc(var(--height--lg) / -2) 0 0 calc(var(--height--lg) / -2);
	border-radius: var(--radius--full);
	background: var(--background--surface);
	background-clip: padding-box;
	border: var(--border-width, 1px) var(--border-style, solid)
		color-mix(in srgb, var(--background--brand) 60%, transparent);
	box-shadow:
		0 0 0 var(--spacing--4xs) color-mix(in srgb, var(--background--brand) 12%, transparent),
		0 var(--spacing--3xs) var(--spacing--lg)
			color-mix(in srgb, var(--background--brand) 25%, transparent);
	color: var(--background--brand);
	opacity: 0;
}
</style>

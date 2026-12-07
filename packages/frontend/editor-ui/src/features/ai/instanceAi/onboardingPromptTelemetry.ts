// Experiment cleanup (162_onboarding_builds_prompt)
import type { Telemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT, type InferTelemetryProps, type TelemetryEventDef } from '@n8n/telemetry';
import { useEventListener } from '@vueuse/core';
import { computed, ref } from 'vue';

import { ONBOARDING_BUILDS_PROMPT_EXPERIMENT } from '@/app/constants/experiments';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

type Accepted = InferTelemetryProps<
	typeof TELEMETRY_EVENT.INSTANCE_AI.ASSISTANT_ACCEPTED_ONBOARDING_PROMPT
>;

export type OnboardingPromptTracking = ReturnType<typeof createOnboardingPromptTracking>;

export interface OnboardingPromptSubmission {
	tracking: OnboardingPromptTracking;
	mode: Accepted['submission_mode'];
}

export function createOnboardingPromptTracking(
	originalText: string,
	action: Accepted['onboarding_action'],
	isSameOwner: () => boolean,
	telemetry: Pick<Telemetry, 'track'>,
) {
	let original = originalText.trim();
	const properties = getExperimentTelemetryPayload(
		ONBOARDING_BUILDS_PROMPT_EXPERIMENT,
		ONBOARDING_BUILDS_PROMPT_EXPERIMENT.variant,
		{ onboarding_action: action },
	);
	let replaced = false;
	const pending = ref(true);
	function report<T extends TelemetryEventDef>(event: T, payload: InferTelemetryProps<T>) {
		try {
			telemetry.track(event, payload);
		} catch {
			// A telemetry failure must let the send and navigation finish.
		}
	}
	return {
		isPending: () => pending.value,
		loaded() {
			report(TELEMETRY_EVENT.INSTANCE_AI.USER_LOADED_ONBOARDING_PROMPT_IN_ASSISTANT, properties);
		},
		userEdited(text: string, selectedAll: boolean) {
			if (text.trim() === original) replaced = false;
			else if (!text.trim() || selectedAll) replaced = true;
		},
		/** Snapshot the submitted draft before the owner can make another edit. */
		onAccepted(text: string, mode: Accepted['submission_mode']) {
			const change = text.trim() === original ? 'unchanged' : replaced ? 'replaced' : 'edited';
			return () => {
				if (!pending.value || !isSameOwner()) return;
				pending.value = false;
				original = '';
				report(TELEMETRY_EVENT.INSTANCE_AI.ASSISTANT_ACCEPTED_ONBOARDING_PROMPT, {
					...properties,
					submission_mode: mode,
					prompt_change: change,
				});
			};
		},
	};
}

function inputText(element: HTMLElement) {
	if (element instanceof HTMLTextAreaElement) return element.value;
	// The token editor stores each line of the draft in its own paragraph.
	return Array.from(element.childNodes, (line) => line.textContent ?? '').join('\n');
}

function hasFullSelection(element: HTMLElement, text: string): boolean {
	if (!text) return false;
	if (element instanceof HTMLTextAreaElement) {
		return element.selectionStart === 0 && element.selectionEnd === text.length;
	}
	const selection = element.ownerDocument.getSelection();
	return (
		!!selection &&
		!selection.isCollapsed &&
		element.contains(selection.anchorNode) &&
		element.contains(selection.focusNode) &&
		selection.toString().replaceAll('\n', '') === text.replaceAll('\n', '')
	);
}

/** Listen only to the onboarding composer. Clearing after a send is a model update, not a user edit. */
export function useOnboardingPromptEdits(
	getInput: () => HTMLElement | undefined,
	getTracking: () => OnboardingPromptTracking | undefined,
) {
	const input = computed(() => (getTracking()?.isPending() ? getInput() : undefined));
	let selectedText: string | undefined;
	function recordEdit() {
		if (!input.value) return;
		const after = inputText(input.value);
		getTracking()?.userEdited(after, selectedText !== undefined && selectedText !== after);
		selectedText = undefined;
	}
	useEventListener(
		input,
		['beforeinput', 'paste', 'cut'],
		() => {
			const element = input.value;
			if (!element) return;
			const before = inputText(element);
			selectedText = hasFullSelection(element, before) ? before : undefined;
			// The rich editor handles paste in a transaction and can skip the native input event.
			if (selectedText !== undefined) {
				queueMicrotask(() => {
					if (input.value === element && selectedText === before && inputText(element) !== before)
						recordEdit();
				});
			}
		},
		{ capture: true },
	);
	useEventListener(input, 'input', recordEdit, { capture: true });
}
// EOF Experiment cleanup

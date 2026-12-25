<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, ref, watch, type Component, type Ref } from 'vue';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import type { ITelemetryTrackProperties } from 'n8n-workflow';
import ChatInputBase from '@/features/ai/shared/components/ChatInputBase.vue';
import AttachmentPreview from './AttachmentPreview.vue';
import {
	N8nAttachment,
	N8nAttachmentGroup,
	type N8nChatInputTokenOptions,
} from '@n8n/design-system';
import { useAttachmentPreviews } from '@/features/ai/shared/composables/useAttachmentPreviews';
import InstanceAiPromptSuggestions from './InstanceAiPromptSuggestions.vue';
import InstanceAiInputMenu from './InstanceAiInputMenu.vue';
import { convertFileToBinaryData } from '@/app/utils/fileUtils';
import {
	base64EncodedSize,
	EXTENDED_PROMPT_MAX_LENGTH,
	MAX_INSTANCE_AI_ATTACHMENTS_PER_MESSAGE,
	type InstanceAiAttachment,
	type InstanceAiResourceAttachment,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { withoutImageMarkers } from '@n8n/utils/chat-tokens';
import AssistantAtMentionPicker from '@/features/ai/assistant-at-mentions/AssistantAtMentionPicker.vue';
import { useAssistantAtMentions } from '@/features/ai/assistant-at-mentions/composables/useAssistantAtMentions';
import { useAssistantMentionAttachments } from '@/features/ai/assistant-at-mentions/composables/useAssistantMentionAttachments';
import { useMentionGatewayActions } from '@/features/ai/instanceAi/composables/useMentionGatewayActions';
import {
	toGatewayActionAttachment,
	type GatewayActionChip,
} from '@/features/ai/instanceAi/gatewayActionsOffer';
import { useAssistantMentionAvailability } from '@/features/ai/assistant-at-mentions/composables/useAssistantMentionAvailability';
import { useAssistantAtMentionsTelemetry } from '@/features/ai/assistant-at-mentions/assistantAtMentions.telemetry';
import type {
	AssistantMentionCounts,
	AssistantMentionPickMetrics,
	AssistantMentionSelection,
	WorkflowArtifactReference,
} from '@/features/ai/assistant-at-mentions/assistantAtMentions.types';
import {
	buildAgentMentionKey,
	buildMentionKey,
} from '@/features/ai/assistant-at-mentions/utils/buildMentionItems';
import { INSTANCE_AI_EMPTY_STATE_SUGGESTIONS_VERSION } from '../emptyStateSuggestions';
import { useInstanceAiPromptSuggestionsTelemetry } from '../instanceAiPromptSuggestions.telemetry';
import { instanceAiResponseNow } from '../instanceAi.responseTiming';
import type { ContextChip } from '../instanceAi.contextChip';
import { useInstanceAiStore } from '../instanceAi.store';
import {
	resolveAuthorship,
	type InstanceAiMessageAuthorship,
	type InstanceAiPrefillType,
	type InstanceAiPrefillPayload,
} from '../prefills';
import { mergeNodeSets } from '../utils/buildNodesAttachment';
import { withoutAttachedResources } from '../assistantAgent/assistantMentionTokens';
import {
	useAssistantAgentMentions,
	type MentionMenuAnchor,
} from '../assistantAgent/useAssistantAgentMentions';
import InstanceAiResourceChip from './InstanceAiResourceChip.vue';

type AmendContext = { agentId: string; role: string } | null;
export type SuggestionPromptPayload =
	| {
			promptKey: BaseTextKey;
			prompt?: never;
	  }
	| {
			prompt: string;
			promptKey?: never;
	  };
export type SuggestionSelectionPayload = SuggestionPromptPayload & {
	suggestionId: string;
	suggestionKind: 'prompt' | 'quick_example';
	position: number;
	telemetryPayload?: ITelemetryTrackProperties;
	/** Required so a new catalog cannot emit suggestions that report as user-typed. */
	prefillType: InstanceAiPrefillType;
	suggestionTitle?: string;
	/**
	 * Catalog this row belongs to. A host-triggered submit (agent templates)
	 * is not the home-screen catalog mounted on this input.
	 */
	suggestionCatalogVersion?: string;
};
type SelectedSuggestionDraft = SuggestionSelectionPayload & {
	originalPrompt: string;
};
// Experiment cleanup: remove with instanceAiPromptSuggestionsV2.
type SuggestionsCyclePayload = {
	visibleSuggestionIds: string[];
	cycleCount: number;
	telemetryPayload?: ITelemetryTrackProperties;
};
type SuggestionPreviewPayload = BaseTextKey | { prompt: string } | null;
type ActivePrefill = InstanceAiPrefillPayload;
const SUGGESTIONS_TRANSITION_DURATION = { enter: 450, leave: 320 };
const DEFAULT_AUTOSIZE_ROWS = 3;
const DEFAULT_MAX_AUTOSIZE_ROWS = 6;
/** The keyCode browsers send while an IME composes text, such as Japanese, Chinese or Korean. */
const IME_COMPOSITION_KEYCODE = 229;

const props = withDefaults(
	defineProps<{
		isStreaming?: boolean;
		isSubmitting?: boolean;
		isAwaitingConfirmation?: boolean;
		currentThreadId?: string;
		amendContext?: AmendContext;
		contextualSuggestion?: string | null;
		suggestions?: readonly unknown[];
		isWorkflowBuilderAvailable?: boolean;
		// Experiment cleanup: remove with instanceAiPromptSuggestionsV2.
		suggestionsComponent?: Component;
		suggestionsComponentProps?: Record<string, unknown>;
		suggestionCatalogVersion?: string;
		suggestionTelemetryPayload?: ITelemetryTrackProperties;
		placeholderKey?: BaseTextKey;
		/** Already-translated base placeholder; wins over `placeholderKey`. Never used as a prefill. */
		placeholder?: string;
		placeholderPreview?: Readonly<Ref<string | undefined>>;
		composerHeight?: string;
		// Experiment cleanup (124_workflow_previews_above_assistant)
		previewPromptKey?: BaseTextKey | null;
		contextChip?: ContextChip | null;
		mentionsEnabled?: boolean;
		mentionProjectId?: string;
		mentionArtifacts?: readonly WorkflowArtifactReference[];
		mentionActiveWorkflowId?: string;
		/**
		 * A pick stays in the text as an inline token, as in the Assistant agent
		 * composer, and the submit attaches what the tokens point to.
		 */
		inlineMentions?: boolean;
		reservedAttachmentCount?: number;
		isOutOfCredits?: boolean;
		/** Restricts the accepted file types, as an `accept` string. */
		acceptedMimeTypes?: string;
	}>(),
	{
		isStreaming: false,
		isSubmitting: false,
		isAwaitingConfirmation: false,
		currentThreadId: '',
		amendContext: null,
		contextualSuggestion: null,
		isWorkflowBuilderAvailable: true,
		previewPromptKey: null,
		contextChip: null,
		mentionsEnabled: false,
		mentionProjectId: undefined,
		mentionArtifacts: () => [],
		mentionActiveWorkflowId: undefined,
		inlineMentions: false,
		reservedAttachmentCount: 0,
		isOutOfCredits: false,
	},
);

const emit = defineEmits<{
	// `restoreDraft` puts the cleared draft back when the send fails. It returns
	// false when the user has already typed something newer, so the caller can
	// tell whether the draft was recovered. It also restores the pre-fill the
	// draft came from, so a retry stays attributed to the surface that wrote it.
	// `mentionedWorkflowIds` lists the workflows the mentions point at, in the
	// order they were picked: the mentions reach the thread only as attachments.
	submit: [
		message: string,
		attachments: InstanceAiAttachment[] | undefined,
		restoreDraft: () => boolean,
		authorship: InstanceAiMessageAuthorship,
		responseStartedAtEpochMs: number,
		mentionCounts: AssistantMentionCounts,
		mentionedWorkflowIds: readonly string[],
	];
	stop: [];
	'dismiss-context-chip': [];
	'workflow-preview': [workflowFile: string | null];
	// Placeholder previews pause for draft content.
	'content-change': [hasContent: boolean];
}>();

const i18n = useI18n();
const toast = useToast();
const promptSuggestionsTelemetry = useInstanceAiPromptSuggestionsTelemetry();
const mentionTelemetry = useAssistantAtMentionsTelemetry({
	threadId: () => props.currentThreadId || undefined,
});
const instanceAiStore = useInstanceAiStore();
const inputText = ref('');
const attachedFiles = ref<File[]>([]);
const removingFiles = ref(new Set<File>());

/** Clear stale removal state only after the draft file list changes. */
watch(
	() => [...attachedFiles.value],
	(files) => {
		for (const file of removingFiles.value) {
			if (!files.includes(file)) removingFiles.value.delete(file);
		}
	},
);

const { previewUrl, inlineImages } = useAttachmentPreviews(() => attachedFiles.value);
const fileIds = new WeakMap<File, number>();
let nextFileId = 0;

function getFileId(file: File): number {
	let id = fileIds.get(file);
	if (id === undefined) {
		id = nextFileId++;
		fileIds.set(file, id);
	}
	return id;
}
const attachedResources = ref<InstanceAiResourceAttachment[]>([]);
const isPreparingSubmission = ref(false);
const chatInputRef = ref<InstanceType<typeof ChatInputBase> | null>(null);
const attachmentGroupRef = ref<InstanceType<typeof N8nAttachmentGroup> | null>(null);
const mentionPickerRef = ref<InstanceType<typeof AssistantAtMentionPicker> | null>(null);
const composerRef = ref<HTMLElement | null>(null);
// Experiment cleanup: remove with instanceAiPromptSuggestionsV2.
const previewPrompt = ref<string | null>(null);
const selectedSuggestionDraft = ref<SelectedSuggestionDraft | null>(null);
/**
 * What pre-filled the composer, so the submit can report who wrote the text.
 * Separate from `selectedSuggestionDraft`, which is scoped to the suggestion
 * experiment; this also covers template examples and hand-off drafts.
 */
const activePrefill = ref<ActivePrefill | null>(null);

// Experiment cleanup (124_workflow_previews_above_assistant)
const typedPreview = ref('');
const TYPEWRITER_SPEED_MS = 9;
let typewriterTimer: ReturnType<typeof setInterval> | null = null;

function stopTypewriter() {
	if (typewriterTimer) {
		clearInterval(typewriterTimer);
		typewriterTimer = null;
	}
}

// Only the workflow preview prompt (the `previewPromptKey` prop) types
// out; the suggestion hover ghost (previewPrompt) stays instant.
watch(
	() => props.previewPromptKey,
	(key) => {
		stopTypewriter();
		if (!key) {
			typedPreview.value = '';
			return;
		}
		const full = i18n.baseText(key);
		typedPreview.value = '';
		let i = 0;
		typewriterTimer = setInterval(() => {
			i += 1;
			typedPreview.value = full.slice(0, i);
			if (i >= full.length) stopTypewriter();
		}, TYPEWRITER_SPEED_MS);
	},
	{ immediate: true },
);

onBeforeUnmount(stopTypewriter);

function focus() {
	chatInputRef.value?.focus();
}

function appendText(text: string) {
	inputText.value += text;
	mentionMode.value.handleTextChange(inputText.value, inputText.value.length);
}

function setText(text: string) {
	mentionMode.value.close();
	inputText.value = text;
}

function setTextIfEmpty(text: string) {
	if (!inputText.value.trim()) inputText.value = text;
}

/**
 * Put n8n-authored text in the composer. Pre-fills must come through here
 * rather than `setText` so the submit can attribute them; `setText` and
 * friends stay for restoring a draft the user wrote.
 */
function setPrefill(prefill: InstanceAiPrefillPayload) {
	inputText.value = prefill.text;
	activePrefill.value = { ...prefill };
}

function clearTextIfMatches(text: string) {
	if (inputText.value === text) inputText.value = '';
}

function isDirty() {
	return inputText.value.trim().length > 0 || hasAttachments.value;
}

defineExpose({
	focus,
	appendText,
	setText,
	setPrefill,
	// Experiment cleanup (162_onboarding_builds_prompt)
	submit: handleSubmit,
	getEditorElement: () => chatInputRef.value?.getEditorElement(),
	// EOF Experiment cleanup
	setTextIfEmpty,
	clearTextIfMatches,
	isDirty,
	insertSuggestion: handleSuggestionInsert,
	submitSuggestion,
	getSendStopButtonElement: () => chatInputRef.value?.getSendStopButtonElement(),
});

const isBusy = computed(
	() => props.isStreaming || props.isSubmitting || isPreparingSubmission.value,
);
const hasNonWhitespaceDraftText = computed(() => inputText.value.trim().length > 0);
const isInputVisuallyEmpty = computed(() => inputText.value.length === 0);
const hasAttachments = computed(
	() => attachedFiles.value.length > 0 || attachedResources.value.length > 0,
);
const excludedMentionContext = computed(() => {
	const keys = new Set<string>();
	const workflowIds = new Set<string>();
	if (props.contextChip?.type === 'workflow-artifact') {
		keys.add(
			buildMentionKey('workflow', props.contextChip.workflowId, props.contextChip.workflowId),
		);
		workflowIds.add(props.contextChip.workflowId);
	} else if (
		props.contextChip?.type === 'agent-artifact' ||
		props.contextChip?.type === 'agent-preview-session'
	) {
		// The hand-off chip already gives the agent as context.
		keys.add(buildAgentMentionKey(props.contextChip.agentId));
	}

	for (const attachment of attachedResources.value) {
		if (attachment.type === 'workflow') {
			keys.add(buildMentionKey('workflow', attachment.id, attachment.id));
			workflowIds.add(attachment.id);
			continue;
		}
		if (attachment.type === 'agent') {
			keys.add(buildAgentMentionKey(attachment.id));
			continue;
		}
		if (attachment.type !== 'nodes') continue;

		for (const set of attachment.sets) {
			if (set.canvasGroupId) {
				keys.add(buildMentionKey('group', attachment.workflowId, set.canvasGroupId));
				continue;
			}
			for (const node of set.nodes) {
				keys.add(buildMentionKey('node', attachment.workflowId, node.id));
			}
		}
	}

	return { keys: [...keys], workflowIds: [...workflowIds] };
});
// Fed to the composer so its size guard can account for what is already staged.
// Summed per file after encoding — base64 pads each file individually, so encoding
// a raw total would undercount and disagree with the backend's per-file measurement.
const attachedEncodedBytes = computed(() =>
	attachedFiles.value.reduce((sum, file) => sum + base64EncodedSize(file.size), 0),
);
const isComposerDirty = computed(() => hasNonWhitespaceDraftText.value || hasAttachments.value);
watch(isComposerDirty, (hasContent) => emit('content-change', hasContent), { immediate: true });
const isGatedBySetup = computed(
	() => props.isAwaitingConfirmation || !props.isWorkflowBuilderAvailable,
);
const shouldShowMentions = computed(() => props.mentionsEnabled && Boolean(props.mentionProjectId));
const isSubmissionInFlight = computed(() => props.isSubmitting || isPreparingSubmission.value);

function handleMentionEmptySearch(query: string): void {
	mentionTelemetry.trackEmptySearch(query, { artifactCount: props.mentionArtifacts.length });
}

// Staged mentions, for the current runtime: a pick stages a resource chip above the text.
// Only the picker of the mode in use loads what it can offer.
const shouldShowStagedMentions = computed(() => shouldShowMentions.value && !props.inlineMentions);
const mentionAvailability = useAssistantMentionAvailability({
	enabled: shouldShowStagedMentions,
	projectId: () => props.mentionProjectId,
	artifacts: () => props.mentionArtifacts,
	offersGatewayActions: true,
});
const canUseStagedMentions = computed(
	() =>
		shouldShowStagedMentions.value &&
		mentionAvailability.isAvailable.value &&
		!isSubmissionInFlight.value &&
		!isGatedBySetup.value,
);
const stagedMentions = useAssistantAtMentions({
	text: inputText,
	enabled: canUseStagedMentions,
	getInputElement: () => chatInputRef.value?.getInputElement(),
	onOpened: mentionTelemetry.trackPickerOpened,
	onClosed: (info) => {
		// Synchronous on purpose: the picker still shows what the user looked at.
		// An empty state left before it settled reports first, in the order seen.
		mentionPickerRef.value?.flushEmptySearch();
		const metrics = mentionPickerRef.value?.getOpenMetrics();
		if (metrics) mentionTelemetry.trackPickerDismissed(info, metrics);
	},
});
watch(canUseStagedMentions, (enabled, wasEnabled) => {
	if (enabled && !wasEnabled) void stagedMentions.handleTextChange(inputText.value);
});

const mentionAttachments = useAssistantMentionAttachments({
	files: attachedFiles,
	resources: attachedResources,
	projectId: () => props.mentionProjectId,
	reservedAttachmentCount: () => props.reservedAttachmentCount,
	onMentionRemoved: mentionTelemetry.trackMentionRemoved,
	onCleared: () => stagedMentions.close(false, 'unavailable'),
});

/**
 * A pick only stages the mention as a draft attachment. The mentioned workflow
 * gets its tab with the message it rides on, once that message is sent, so
 * picking it does not move the thread's tabs or preview around.
 */
async function selectStagedMention(selection: AssistantMentionSelection): Promise<void> {
	const { item } = selection;
	const existingArtifact =
		item.kind === 'agent'
			? undefined
			: props.mentionArtifacts.find((artifact) => artifact.id === item.workflowId);
	const result = mentionAttachments.select(selection);
	if (result.status === 'limit') {
		showAttachmentLimitError();
		return;
	}
	// A duplicate pick stages nothing, but it is still the pick that ends this open.
	mentionTelemetry.trackMentionSelected(selection, existingArtifact);

	if (result.truncated) {
		toast.showError(
			new Error(i18n.baseText('instanceAi.nodeContext.truncated.message')),
			i18n.baseText('instanceAi.nodeContext.truncated.title'),
		);
	}
	await stagedMentions.clearActiveRange();
}

// Inline mentions, for the Assistant agent runtime: a pick stays in the text as a token.
const inlineMentions = useAssistantAgentMentions({
	threadId: () => props.currentThreadId || undefined,
	projectId: () => props.mentionProjectId,
	enabled: () => props.inlineMentions && shouldShowMentions.value,
	offersGatewayActions: true,
	draft: inputText,
	composer: () => ({
		getInputElement: () => chatInputRef.value?.getEditorElement(),
		getTokenEditor: () => chatInputRef.value?.getTokenEditor(),
	}),
	picker: () => mentionPickerRef.value,
	artifacts: () => props.mentionArtifacts,
	reservedAttachmentCount: () =>
		attachedFiles.value.length + attachedResources.value.length + props.reservedAttachmentCount,
	reservedResources: () => attachedResources.value,
	isBlocked: () => isSubmissionInFlight.value || isGatedBySetup.value,
});

/** What a sent message carries for its mentions, besides the staged resources. */
interface MentionSubmission {
	attachments: InstanceAiResourceAttachment[];
	counts: AssistantMentionCounts;
	workflowIds: string[];
}

/** The composer and picker wiring of one mention mode, so the composer does not branch on it. */
interface ComposerMentionMode {
	picker: () => {
		open: boolean;
		query: string;
		disabled: boolean;
		reference: HTMLElement | MentionMenuAnchor | null;
		inputElement: HTMLElement | null;
	};
	tokens: () => N8nChatInputTokenOptions | undefined;
	close: () => void;
	handleTextChange: (text: string, caret?: number) => void;
	handleMenuOpenChange: (open: boolean) => void;
	handleSelect: (selection: AssistantMentionSelection) => void;
	/** Returns false for a refused pick. */
	selectGatewayAction: (action: GatewayActionChip, metrics: AssistantMentionPickMetrics) => boolean;
	saveSelection: () => void;
	handleCaretMove: () => void;
	/** Keys while the picker is open: arrows and Enter move through it, so Enter does not send. */
	handlePickerKeydown: (event: KeyboardEvent) => void;
	submission: (text: string, staged: readonly InstanceAiResourceAttachment[]) => MentionSubmission;
	/** The text was sent: its mentions leave the draft, but the user did not remove them. */
	handleSent: (text: string) => void;
}

const stagedMentionMode: ComposerMentionMode = {
	picker: () => ({
		open: stagedMentions.menuOpen.value,
		query: stagedMentions.query.value,
		disabled: !canUseStagedMentions.value,
		reference: composerRef.value,
		inputElement: chatInputRef.value?.getInputElement() ?? null,
	}),
	tokens: () => undefined,
	close: () => stagedMentions.close(),
	handleTextChange: (text, caret) => {
		void stagedMentions.handleTextChange(text, caret);
	},
	handleMenuOpenChange: stagedMentions.handleMenuOpenChange,
	handleSelect: (selection) => {
		void selectStagedMention(selection);
	},
	selectGatewayAction: selectStagedGatewayAction,
	saveSelection: stagedMentions.saveSelection,
	handleCaretMove: () => {
		void stagedMentions.handleCaretMove();
	},
	handlePickerKeydown: (event) => {
		const handled = mentionPickerRef.value?.handleExternalKeydown(event) ?? false;
		const hasModifier = event.shiftKey || event.ctrlKey || event.metaKey || event.altKey;
		const isComposing = event.isComposing || event.keyCode === IME_COMPOSITION_KEYCODE;
		if (handled || event.key !== 'Enter' || hasModifier || isComposing) return;
		event.preventDefault();
		event.stopPropagation();
	},
	submission: (_text, staged) => {
		const counts = mentionAttachments.snapshotCounts();
		const actionCount = staged.filter(({ type }) => type === 'gateway-action').length;
		return {
			attachments: [],
			counts: { ...counts, gateway_action: actionCount, total: counts.total + actionCount },
			workflowIds: [...mentionAttachments.snapshotMentionedWorkflowIds()],
		};
	},
	handleSent: () => {},
};

// The editor tracks the caret and the typed `@` itself, so the caret events do nothing here.
const inlineMentionMode: ComposerMentionMode = {
	picker: () => ({
		open: inlineMentions.menuOpen.value,
		query: inlineMentions.query.value,
		disabled: !inlineMentions.canUseMentions.value,
		reference: inlineMentions.menuAnchor.value ?? composerRef.value,
		inputElement: chatInputRef.value?.getEditorElement() ?? null,
	}),
	tokens: () => ({ ...inlineMentions.tokenOptions.value, images: inlineImages }),
	close: () => inlineMentions.close(),
	handleTextChange: (text) => {
		inputText.value = text;
	},
	handleMenuOpenChange: inlineMentions.handleMenuOpenChange,
	handleSelect: inlineMentions.handleSelect,
	selectGatewayAction: inlineMentions.handleGatewayActionSelect,
	saveSelection: () => {},
	handleCaretMove: () => {},
	// Only keys from the editor go to the picker, so a focused button keeps its own Enter.
	handlePickerKeydown: inlineMentions.handleKeydown,
	submission: (text, staged) => {
		const mentioned = inlineMentions.attachmentsFor(text);
		const workflowIds = mentioned.flatMap((attachment) => {
			if (attachment.type === 'workflow') return [attachment.id];
			if (attachment.type === 'nodes') return [attachment.workflowId];
			return [];
		});
		return {
			// A mention of a staged resource goes once, with that resource.
			attachments: withoutAttachedResources(mentioned, staged),
			counts: inlineMentions.sentMentionCounts(text),
			workflowIds: [...new Set(workflowIds)],
		};
	},
	handleSent: inlineMentions.handleSent,
};

const mentionMode = computed(() => (props.inlineMentions ? inlineMentionMode : stagedMentionMode));
const mentionPicker = computed(() => mentionMode.value.picker());

const stagedGatewayActionSlugs = computed(() =>
	attachedResources.value.flatMap((a) => (a.type === 'gateway-action' ? [a.slug] : [])),
);
const gatewayActionSlugs = computed(() => [
	...stagedGatewayActionSlugs.value,
	...inlineMentions.gatewayActionSlugs.value,
]);
const mentionGatewayActions = useMentionGatewayActions({
	menuOpen: () => mentionPicker.value.open,
	attachedSlugs: gatewayActionSlugs,
});

function selectStagedGatewayAction(
	action: GatewayActionChip,
	metrics: AssistantMentionPickMetrics,
): boolean {
	if (!stagedGatewayActionSlugs.value.includes(action.slug)) {
		const attachmentCount =
			attachedFiles.value.length + attachedResources.value.length + props.reservedAttachmentCount;
		if (attachmentCount >= MAX_INSTANCE_AI_ATTACHMENTS_PER_MESSAGE) {
			showAttachmentLimitError();
			return false;
		}
		attachedResources.value = [...attachedResources.value, toGatewayActionAttachment(action)];
	}
	mentionTelemetry.trackGatewayActionSelected(metrics);
	void stagedMentions.clearActiveRange();
	return true;
}

function handleGatewayActionMention(
	action: GatewayActionChip,
	metrics: AssistantMentionPickMetrics,
): void {
	if (!mentionMode.value.selectGatewayAction(action, metrics)) return;
	if (!instanceAiStore.menuGatewayActionSlugs.includes(action.slug)) {
		instanceAiStore.setMenuGatewayActionSlugs([
			...instanceAiStore.menuGatewayActionSlugs,
			action.slug,
		]);
	}
}

function showAttachmentLimitError(): void {
	toast.showError(
		new Error(i18n.baseText('instanceAi.mentions.attachmentLimitMessage')),
		i18n.baseText('instanceAi.mentions.attachmentLimitTitle'),
	);
}

const canSubmit = computed(() =>
	canSubmitMessage(
		inputText.value.trim(),
		attachedFiles.value.length + attachedResources.value.length,
	),
);
const canShowSuggestions = computed(
	() =>
		Boolean(props.suggestions?.length) &&
		!isComposerDirty.value &&
		!isBusy.value &&
		!isGatedBySetup.value,
);
const resolvedSuggestionsComponent = computed(
	() => props.suggestionsComponent ?? InstanceAiPromptSuggestions,
);
const resolvedSuggestionCatalogVersion = computed(
	() => props.suggestionCatalogVersion ?? INSTANCE_AI_EMPTY_STATE_SUGGESTIONS_VERSION,
);
// Experiment cleanup: remove with instanceAiPromptSuggestionsV2.
const shouldTrackVisibleSuggestions = computed(() => canShowSuggestions.value);

const placeholder = computed(() => {
	if (!props.isWorkflowBuilderAvailable) {
		return i18n.baseText('instanceAi.input.workflowBuilderUnavailablePlaceholder');
	}
	if (isGatedBySetup.value) {
		return i18n.baseText('instanceAi.input.suspendedPlaceholder');
	}
	// Experiment cleanup (124_workflow_previews_above_assistant). Types the prompt out.
	if (props.previewPromptKey && isInputVisuallyEmpty.value) {
		return typedPreview.value;
	}
	if (previewPrompt.value && isInputVisuallyEmpty.value) {
		return previewPrompt.value;
	}
	if (props.amendContext) {
		return i18n.baseText('instanceAi.input.amendPlaceholder', {
			interpolate: { role: props.amendContext.role },
		});
	}
	if (props.contextualSuggestion) {
		return props.contextualSuggestion;
	}
	return props.placeholder ?? i18n.baseText(props.placeholderKey ?? 'instanceAi.input.placeholder');
});

const canPreviewPlaceholder = computed(
	() =>
		!isGatedBySetup.value &&
		!props.previewPromptKey &&
		!previewPrompt.value &&
		!props.amendContext &&
		!props.contextualSuggestion,
);

watch(
	[shouldTrackVisibleSuggestions, resolvedSuggestionCatalogVersion, () => props.currentThreadId],
	([shouldTrackSuggestions, suggestionCatalogVersion, threadId]) => {
		if (shouldTrackSuggestions) {
			promptSuggestionsTelemetry.trackSuggestionsShown({
				threadId: threadId || undefined,
				suggestionCatalogVersion,
				telemetryPayload: props.suggestionTelemetryPayload,
			});
			return;
		}

		previewPrompt.value = null;
		emit('workflow-preview', null);
	},
	{ immediate: true },
);

watch(inputText, (text) => {
	if (text.length === 0) {
		selectedSuggestionDraft.value = null;
		activePrefill.value = null;
	}
});

function emitSubmittedMessage(
	message: string,
	attachments: InstanceAiAttachment[] | undefined,
	restoreDraft: () => boolean,
	authorship: InstanceAiMessageAuthorship,
	responseStartedAtEpochMs: number,
	mentionCounts: AssistantMentionCounts,
	mentionedWorkflowIds: readonly string[] = [],
) {
	previewPrompt.value = null;
	emit(
		'submit',
		message,
		attachments,
		restoreDraft,
		authorship,
		responseStartedAtEpochMs,
		mentionCounts,
		mentionedWorkflowIds,
	);
}

function resetDraftComposer() {
	inputText.value = '';
	attachedFiles.value = [];
	attachedResources.value = [];
	instanceAiStore.setMenuGatewayActionSlugs([]);
}

/** The single submission gate — `canSubmit` is this predicate over the draft. */
function canSubmitMessage(message: string, attachmentCount = 0) {
	if (props.isOutOfCredits || removingFiles.value.size > 0) return false;
	if (isBusy.value || isGatedBySetup.value) return false;
	return message.length > 0 || attachmentCount > 0;
}

/**
 * Puts a submitted draft back after a refused send. Returns false when the user
 * has already typed something newer, so the caller knows the draft is gone.
 *
 * The pre-fill snapshot is restored with the text -- always after it, since an
 * empty assignment clears the pre-fill -- so retrying stays attributed to the
 * surface that wrote the draft rather than reporting as user-typed.
 */
function restoreSubmittedDraft(
	message: string,
	files: File[],
	resources: InstanceAiResourceAttachment[],
	prefill: ActivePrefill | null,
) {
	const restorePrefill = () => {
		activePrefill.value = prefill ? { ...prefill } : null;
	};
	if (isDirty()) {
		// Dirty only because something was attached after the send: the text slot is
		// still free, so give the draft back and leave the new attachments alone.
		if (inputText.value.trim()) return false;
		const imageCount = files.filter((file) => file.type.startsWith('image/')).length;
		inputText.value = props.inlineMentions ? withoutImageMarkers(message, imageCount) : message;
		restorePrefill();
		return true;
	}
	inputText.value = message;
	restorePrefill();
	attachedFiles.value = [...files];
	attachedResources.value = [...resources];
	return true;
}

/**
 * `prefill` is the snapshot its caller took when it read the message, not live
 * state: `handleSubmit` awaits file conversion in between, and the composer can
 * be edited during that await.
 */
function submitComposerMessage(
	message: string,
	attachments: InstanceAiAttachment[] | undefined,
	prefill: ActivePrefill | null,
	responseStartedAtEpochMs = instanceAiResponseNow(),
	draftSnapshot?: {
		files: File[];
		resources: InstanceAiResourceAttachment[];
		mentionRecordIds: readonly string[];
		mentionCounts: AssistantMentionCounts;
		mentionedWorkflowIds: readonly string[];
	},
) {
	if (!canSubmitMessage(message, attachments?.length ?? 0)) {
		return;
	}

	trackSelectedSuggestionSubmitted(message);

	const submittedFiles = draftSnapshot?.files ?? [...attachedFiles.value];
	const submittedResources = draftSnapshot?.resources ?? [...attachedResources.value];
	const mentionCounts = draftSnapshot?.mentionCounts ?? mentionAttachments.snapshotCounts();
	const mentionedWorkflowIds =
		draftSnapshot?.mentionedWorkflowIds ?? mentionAttachments.snapshotMentionedWorkflowIds();
	const restoreMentions = mentionAttachments.detachSubmission(draftSnapshot?.mentionRecordIds);
	// The reset clears the @-picked actions. A refused send restores their chips, so
	// it restores this list too, or removing a restored chip would offer it again.
	const submittedMenuActionSlugs = [...instanceAiStore.menuGatewayActionSlugs];
	emitSubmittedMessage(
		message,
		attachments,
		() => {
			const restored = restoreSubmittedDraft(message, submittedFiles, submittedResources, prefill);
			restoreMentions();
			if (restored) instanceAiStore.setMenuGatewayActionSlugs(submittedMenuActionSlugs);
			return restored;
		},
		resolveAuthorship(message, prefill),
		responseStartedAtEpochMs,
		mentionCounts,
		mentionedWorkflowIds,
	);
	mentionMode.value.handleSent(message);
	resetDraftComposer();
}

// A suggestion click sends the prompt directly — attribute the submit (unedited) without a
// separate 'selected' event, since there is no insert step.
function submitSuggestion(payload: SuggestionSelectionPayload) {
	const prompt = getSuggestionPrompt(payload);
	selectedSuggestionDraft.value = { ...payload, originalPrompt: prompt };
	// Passed by argument, not staged in `activePrefill`: the composer is already
	// empty on this path, so `resetDraftComposer` leaves `inputText` unchanged and
	// the watcher never clears it -- a later typed message would inherit it.
	submitComposerMessage(prompt, undefined, {
		text: prompt,
		prefillType: payload.prefillType,
		prefillId: payload.suggestionId,
	});
}

async function handleSubmit() {
	const text = inputText.value.trim();
	// Read with the text: the file conversion below awaits, and an edit during it
	// would otherwise pair this message with the next pre-fill's authorship.
	const prefill = activePrefill.value;
	if (!canSubmitMessage(text, attachedFiles.value.length + attachedResources.value.length)) {
		return;
	}
	mentionMode.value.close();
	const responseStartedAtEpochMs = instanceAiResponseNow();

	const submittedFiles = [...attachedFiles.value];
	const submittedResources = [...attachedResources.value];
	const mentionRecordIds = mentionAttachments.snapshotSubmission();
	const mentions = mentionMode.value.submission(text, submittedResources);
	isPreparingSubmission.value = true;
	let fileAttachments: InstanceAiAttachment[];
	try {
		fileAttachments = submittedFiles.length
			? (await Promise.all(submittedFiles.map(convertFileToBinaryData))).map((b) => ({
					type: 'file' as const,
					data: b.data,
					mimeType: b.mimeType,
					fileName: b.fileName ?? 'unnamed',
				}))
			: [];
	} finally {
		isPreparingSubmission.value = false;
	}
	const attachments = [...fileAttachments, ...submittedResources, ...mentions.attachments];

	submitComposerMessage(
		text,
		attachments.length ? attachments : undefined,
		prefill,
		responseStartedAtEpochMs,
		{
			files: submittedFiles,
			resources: submittedResources,
			mentionRecordIds,
			mentionCounts: mentions.counts,
			mentionedWorkflowIds: mentions.workflowIds,
		},
	);
}

function removeResource(index: number) {
	if (attachedResources.value[index]?.type === 'gateway-action') {
		mentionTelemetry.trackMentionRemoved('gateway_action');
	}
	mentionAttachments.removeResource(index);
}

watch(
	() => instanceAiStore.pendingComposerAttachments,
	(pending) => {
		if (pending.length === 0) return;
		const consumed = instanceAiStore.consumePendingAttachments();
		for (const attachment of consumed) {
			if (attachment.type === 'file') continue;
			if (attachment.type === 'element') {
				attachedResources.value = attachedResources.value.filter((a) => a.type !== 'element');
			}
			if (attachment.type === 'nodes') {
				const existing = attachedResources.value.find(
					(a): a is Extract<InstanceAiResourceAttachment, { type: 'nodes' }> =>
						a.type === 'nodes' && a.workflowId === attachment.workflowId,
				);
				if (existing) {
					existing.sets = mergeNodeSets(existing.sets, attachment.sets);
					existing.workflowName = attachment.workflowName ?? existing.workflowName;
					continue;
				}
			}
			attachedResources.value = [...attachedResources.value, attachment];
		}
	},
	{ deep: true, immediate: true },
);

watch(
	() => {
		const element = attachedResources.value.find((a) => a.type === 'element');
		return element?.type === 'element' ? element.appId : null;
	},
	(appId) => instanceAiStore.setComposerElementAppId(appId),
	{ immediate: true },
);

onBeforeUnmount(() => instanceAiStore.setComposerElementAppId(null));

// The offer row leaves out the actions that are already in the composer.
watch(gatewayActionSlugs, (slugs) => instanceAiStore.setComposerGatewayActionSlugs(slugs), {
	immediate: true,
});

onBeforeUnmount(() => {
	instanceAiStore.setComposerGatewayActionSlugs([]);
	instanceAiStore.setMenuGatewayActionSlugs([]);
});

function handleStop() {
	mentionMode.value.close();
	emit('stop');
}

function handleComposerKeydown(event: KeyboardEvent): void {
	if (!mentionPicker.value.open) {
		/** Keep text navigation, modified shortcuts, and composition unchanged. */
		if (
			event.key === 'ArrowUp' &&
			event.target instanceof HTMLElement &&
			event.target === chatInputRef.value?.getEditorElement() &&
			!inputText.value &&
			!event.defaultPrevented &&
			!event.altKey &&
			!event.ctrlKey &&
			!event.metaKey &&
			!event.shiftKey &&
			!event.isComposing &&
			event.keyCode !== IME_COMPOSITION_KEYCODE &&
			!event.repeat &&
			attachedFiles.value.length > 0 &&
			removingFiles.value.size === 0
		) {
			event.preventDefault();
			event.stopPropagation();
			attachmentGroupRef.value?.focus();
			return;
		}
		return;
	}
	mentionMode.value.handlePickerKeydown(event);
}

function handleTabAutocomplete() {
	if (!inputText.value && props.contextualSuggestion) {
		// n8n wrote this follow-up, so accepting it is a pre-fill like any other.
		setPrefill({ text: props.contextualSuggestion, prefillType: 'contextual_followup' });
	}
}

function handleFilesSelected(files: File[]) {
	const previousCount = inlineImages().length;
	attachedFiles.value.push(...files);
	chatInputRef.value?.getTokenEditor()?.insertImages(inlineImages().length - previousCount);
}

function handleFilesRejected(files: File[]) {
	for (const file of files) {
		toast.showMessage({
			type: 'error',
			title: i18n.baseText('agents.chat.attachments.unsupportedType', {
				interpolate: { fileName: file.name },
			}),
		});
	}
}

function handleFileRemove(file: File) {
	const idx = attachedFiles.value.indexOf(file);
	if (idx !== -1) {
		attachedFiles.value.splice(idx, 1);
	}
}

function getTelemetryContext(telemetryPayload?: ITelemetryTrackProperties) {
	return {
		threadId: props.currentThreadId || undefined,
		suggestionCatalogVersion: resolvedSuggestionCatalogVersion.value,
		telemetryPayload: {
			...props.suggestionTelemetryPayload,
			...telemetryPayload,
		},
	};
}

function getSuggestionPrompt(payload: SuggestionPromptPayload) {
	return payload.prompt ?? i18n.baseText(payload.promptKey);
}

function getPreviewPromptText(preview: SuggestionPreviewPayload) {
	if (!preview) {
		return null;
	}

	if (typeof preview === 'string') {
		return i18n.baseText(preview);
	}

	return preview.prompt;
}

// Experiment cleanup: remove with instanceAiPromptSuggestionsV2.
function trackSelectedSuggestionSubmitted(message: string) {
	const selectedSuggestion = selectedSuggestionDraft.value;
	if (!selectedSuggestion) {
		return;
	}

	promptSuggestionsTelemetry.trackSuggestionSubmitted({
		...getTelemetryContext(selectedSuggestion.telemetryPayload),
		suggestionCatalogVersion:
			selectedSuggestion.suggestionCatalogVersion ?? resolvedSuggestionCatalogVersion.value,
		suggestionId: selectedSuggestion.suggestionId,
		suggestionKind: selectedSuggestion.suggestionKind,
		position: selectedSuggestion.position,
		promptModified: message !== selectedSuggestion.originalPrompt,
	});
}

function handleQuickExamplesOpened(payload: { suggestionId: string; position: number }) {
	if (payload.suggestionId !== 'quick-examples') {
		return;
	}

	promptSuggestionsTelemetry.trackQuickExamplesOpened({
		...getTelemetryContext(),
		suggestionId: payload.suggestionId,
		position: payload.position,
	});
}

function trackSuggestionSelected(payload: SuggestionSelectionPayload) {
	promptSuggestionsTelemetry.trackSuggestionSelected({
		...getTelemetryContext(payload.telemetryPayload),
		suggestionId: payload.suggestionId,
		suggestionKind: payload.suggestionKind,
		position: payload.position,
		suggestionTitle: payload.suggestionTitle,
	});
}

// Experiment cleanup: remove with instanceAiPromptSuggestionsV2.
function handleSuggestionsCycled(payload: SuggestionsCyclePayload) {
	promptSuggestionsTelemetry.trackSuggestionsCycled({
		...getTelemetryContext(payload.telemetryPayload),
		visibleSuggestionIds: payload.visibleSuggestionIds,
		cycleCount: payload.cycleCount,
	});
}

// Experiment cleanup: remove with instanceAiPromptSuggestionsV2.
async function handleSuggestionInsert(payload: SuggestionSelectionPayload) {
	trackSuggestionSelected(payload);
	previewPrompt.value = null;
	const prompt = getSuggestionPrompt(payload);
	selectedSuggestionDraft.value = {
		...payload,
		originalPrompt: prompt,
	};
	activePrefill.value = {
		text: prompt,
		prefillType: payload.prefillType,
		prefillId: payload.suggestionId,
	};
	inputText.value = prompt;

	await nextTick();
	chatInputRef.value?.focus();
}

const resizable = computed(() => {
	if (previewPrompt.value) {
		return { minRows: DEFAULT_AUTOSIZE_ROWS, maxRows: DEFAULT_AUTOSIZE_ROWS };
	}
	return { minRows: DEFAULT_AUTOSIZE_ROWS, maxRows: DEFAULT_MAX_AUTOSIZE_ROWS };
});
</script>

<template>
	<div
		ref="composerRef"
		:class="$style.composer"
		data-test-id="instance-ai-composer"
		@keydown.capture="handleComposerKeydown"
		@pointerdown.capture="mentionMode.saveSelection()"
		@click.capture="mentionMode.handleCaretMove()"
		@keyup.capture="mentionMode.handleCaretMove()"
		@select.capture="mentionMode.handleCaretMove()"
	>
		<ChatInputBase
			ref="chatInputRef"
			:model-value="inputText"
			:class="$style.inputWrapper"
			:placeholder="placeholder"
			:placeholder-preview="canPreviewPlaceholder ? props.placeholderPreview : undefined"
			:is-streaming="props.isStreaming"
			:can-submit="canSubmit"
			:disabled="isGatedBySetup || isPreparingSubmission || props.isOutOfCredits"
			:autosize="resizable"
			:composer-height="props.composerHeight"
			:max-length="EXTENDED_PROMPT_MAX_LENGTH"
			show-voice
			:accepts-tab="!inputText && !!props.contextualSuggestion"
			show-attach
			:show-attach-button="false"
			:accepted-mime-types="props.acceptedMimeTypes"
			:attached-encoded-bytes="attachedEncodedBytes"
			:tokens="mentionMode.tokens()"
			@update:model-value="mentionMode.handleTextChange($event)"
			@token-query="inlineMentions.handleTokenQuery"
			@submit="handleSubmit"
			@stop="handleStop"
			@tab="handleTabAutocomplete"
			@files-selected="handleFilesSelected"
			@files-rejected="handleFilesRejected"
		>
			<template #attachments>
				<div v-if="props.contextChip || attachedResources.length > 0" :class="$style.attachments">
					<InstanceAiResourceChip
						v-if="props.contextChip"
						:label="props.contextChip.label"
						:icon="props.contextChip.icon ?? 'robot'"
						:remove-label="i18n.baseText('generic.close')"
						:test-id="props.contextChip.testId ?? 'instance-ai-handoff-context-chip'"
						remove-test-id="instance-ai-handoff-context-chip-dismiss"
						removable
						@remove="emit('dismiss-context-chip')"
					/>
					<AttachmentPreview
						v-for="(attachment, index) in attachedResources"
						:key="`res-${index}`"
						:attachment="attachment"
						:is-removable="true"
						@remove-resource="removeResource(index)"
						@update:attachment="mentionAttachments.updateResource(index, $event)"
					/>
				</div>
				<N8nAttachmentGroup
					v-if="attachedFiles.length > 0"
					ref="attachmentGroupRef"
					:class="$style.attachmentGroup"
				>
					<N8nAttachment
						v-for="file in attachedFiles"
						:key="getFileId(file)"
						:file-name="file.name"
						:mime-type="file.type"
						:size-bytes="file.size"
						:src="previewUrl(file)"
						:is-removable="true"
						@remove-start="removingFiles.add(file)"
						@remove="handleFileRemove(file)"
						@remove-end="removingFiles.delete(file)"
					/>
				</N8nAttachmentGroup>
			</template>
			<template #footer-start>
				<slot name="footer-start" />
				<InstanceAiInputMenu
					:disabled="isBusy || isGatedBySetup"
					:is-streaming="props.isStreaming"
					:project-id="props.mentionProjectId"
					@attach-files="chatInputRef?.openFilePicker()"
				/>
				<!-- Controls that sit to the right of the add menu, such as the approval mode. -->
				<slot name="footer-after-menu" />
			</template>
			<template v-if="shouldShowMentions" #right-actions>
				<AssistantAtMentionPicker
					ref="mentionPickerRef"
					:model-value="mentionPicker.open"
					:query="mentionPicker.query"
					:project-id="props.mentionProjectId"
					:artifacts="props.mentionArtifacts"
					:active-workflow-id="props.mentionActiveWorkflowId"
					:excluded-keys="excludedMentionContext.keys"
					:excluded-workflow-ids="excludedMentionContext.workflowIds"
					:input-element="mentionPicker.inputElement"
					:reference="mentionPicker.reference"
					:disabled="mentionPicker.disabled"
					:gateway-actions="mentionGatewayActions"
					@update:model-value="mentionMode.handleMenuOpenChange"
					@select="mentionMode.handleSelect"
					@select-gateway-action="handleGatewayActionMention"
					@empty-search="handleMentionEmptySearch"
				/>
			</template>
		</ChatInputBase>
		<slot name="footer"></slot>
		<!-- Experiment cleanup (123_surface_mcp_to_claude_trial_users) -->
		<slot name="before-suggestions"></slot>
		<!-- EOF Experiment cleanup -->
		<Transition name="suggestions-fade" :duration="SUGGESTIONS_TRANSITION_DURATION">
			<component
				:is="resolvedSuggestionsComponent"
				v-if="canShowSuggestions && props.suggestions"
				:class="$style.suggestions"
				:suggestions="props.suggestions"
				:disabled="isBusy || isGatedBySetup"
				v-bind="props.suggestionsComponentProps"
				@preview-change="previewPrompt = getPreviewPromptText($event)"
				@quick-examples-opened="handleQuickExamplesOpened"
				@cycle-suggestions="handleSuggestionsCycled"
				@insert-suggestion="handleSuggestionInsert"
				@workflow-preview="emit('workflow-preview', $event)"
			/>
		</Transition>
	</div>
</template>

<style module lang="scss">
.composer {
	display: flex;
	flex-direction: column;
	> * + * {
		margin-top: var(--spacing--xs);
	}
}

.inputWrapper {
	z-index: 1;
}

.suggestions {
	margin-top: var(--spacing--lg);
}

.attachments {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);

	> * {
		max-width: 80%;
	}
}

:global(.suggestions-fade-enter-active) {
	transition:
		opacity 0.15s ease,
		transform 0.15s ease;
}

:global(.suggestions-fade-leave-active) {
	transition:
		opacity 0.18s ease,
		transform 0.18s ease;
}

:global(.suggestions-fade-enter-from) {
	opacity: 0;
	transform: translateY(-4px);
}

:global(.suggestions-fade-leave-to) {
	opacity: 0;
	transform: translateY(4px);
}

.attachmentGroup {
	margin-block-start: calc(var(--spacing--4xs) * -1);
}
</style>

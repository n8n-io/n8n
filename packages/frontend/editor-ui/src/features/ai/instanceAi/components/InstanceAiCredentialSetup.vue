<script lang="ts" setup>
import { useUIStore } from '@/app/stores/ui.store';
import { getAppNameFromCredType } from '@/app/utils/nodeTypesUtils';
import { useWizardNavigation } from '@/features/ai/shared/composables/useWizardNavigation';
import { isOAuthCredentialConnected } from '@/features/credentials/composables/oauthCallback';
import { useCredentialOAuth } from '@/features/credentials/composables/useCredentialOAuth';
import CredentialIcon from '@/features/credentials/components/CredentialIcon.vue';
import { deriveServiceName } from '@/features/credentials/templatedAuth.utils';
import NodeCredentials from '@/features/credentials/components/NodeCredentials.vue';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import { toOverrideCredentials } from '@/features/credentials/credentials.utils';
import { useQuickConnect } from '@/features/credentials/quickConnect/composables/useQuickConnect';
import type { INodeUi, INodeUpdatePropertiesInformation } from '@/Interface';
import {
	GENERIC_AUTH_CREDENTIAL_TYPES,
	TEMPLATED_CUSTOM_AUTH_CREDENTIAL_TYPE,
	type InstanceAiConfirmRequest,
	type InstanceAiCredentialFlow,
	type InstanceAiCredentialRequest,
} from '@n8n/api-types';
import { N8nActionDropdown, N8nButton, N8nCard, N8nIcon, N8nText } from '@n8n/design-system';
import type { ActionDropdownItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { v4 as uuidv4 } from 'uuid';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { useInstanceAiCredentialHelp } from '../composables/useInstanceAiCredentialHelp';
import { useBrowserUseConnection } from '../composables/useBrowserUseConnection';
import { useAssistantRuntime } from '../assistantRuntime';
import { AI_GATEWAY_MANAGED_TAG, INSTANCE_AI_BROWSER_CREDENTIAL_SETUP_ENABLED } from '../constants';
import ConfirmationFooter from './ConfirmationFooter.vue';

type CredentialSetupChoice = 'ai' | 'manual';

const props = defineProps<{
	credentialRequests: InstanceAiCredentialRequest[];
	message: string;
	projectId?: string;
	credentialFlow?: InstanceAiCredentialFlow;
	requireUserSelection?: boolean;
	/** The thread that the telemetry reports. */
	threadId: string;
	/** Joins the telemetry with the "Builder asked for input" event of this card. */
	inputThreadId?: string;
	/**
	 * Raised by the parent when it could not send the answer. The card shows the
	 * form again, with the user's selections, so the user can try again.
	 */
	failedAttempts?: number;
}>();

const emit = defineEmits<{
	/** The user's answer and how it resolves the card. The parent sends it. */
	decide: [body: InstanceAiConfirmRequest, resolution: 'approved' | 'deferred'];
}>();

const i18n = useI18n();
const telemetry = useTelemetry();
const rootStore = useRootStore();
const runtime = useAssistantRuntime();
const credentialsStore = useCredentialsStore();
const uiStore = useUIStore();
const { ensureConnected: ensureBrowserConnected } = useBrowserUseConnection();
const settingsStore = useInstanceAiSettingsStore();

const isBrowserCredentialSetupEnabled = computed(
	() => INSTANCE_AI_BROWSER_CREDENTIAL_SETUP_ENABLED && settingsStore.isBrowserUseAvailable,
);
const { getQuickConnectOptionByCredentialTypes } = useQuickConnect();
const { canOAuthCredentialQuickConnect, isOAuthCredentialType } = useCredentialOAuth();

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

const totalSteps = computed(() => props.credentialRequests.length);
const { currentStepIndex, isPrevDisabled, isNextDisabled, goToNext, goToPrev, goToStep } =
	useWizardNavigation({ totalSteps });

const currentRequest = computed(() => props.credentialRequests[currentStepIndex.value]);
const showArrows = computed(() => totalSteps.value > 1);

const isFinalize = computed(() => props.credentialFlow?.stage === 'finalize');

/** Agents accept fewer credentials than workflows, for example no personal ones. */
const isForAgent = computed(() =>
	props.credentialRequests.some((request) => request.target === 'agent'),
);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const isSubmitted = ref(false);
const isDeferred = ref(false);

watch(
	() => props.failedAttempts,
	() => {
		isSubmitted.value = false;
		isDeferred.value = false;
	},
);

const selections = ref<Record<string, string | null>>({});
/** Credential types the user explicitly skipped via "Later" on their step, distinct from never-visited types. */
const skippedTypes = ref<Set<string>>(new Set());

// ---------------------------------------------------------------------------
// Auto-select from existing credentials
// ---------------------------------------------------------------------------

function initSelections() {
	for (const req of props.credentialRequests) {
		if (selections.value[req.credentialType] !== undefined) continue;

		if (req.existingCredentials?.length === 1 && !req.preferNew) {
			// Auto-select when exactly one credential available — unless the user
			// asked to create a new one, which this card must not answer for them.
			selections.value[req.credentialType] = req.existingCredentials[0].id;
		} else {
			selections.value[req.credentialType] = null;
		}
	}
}
initSelections();

// Clear selection when a credential is deleted from the store
const stopDeleteListener = credentialsStore.$onAction(({ name, after, args }) => {
	if (name !== 'deleteCredential') return;
	after(() => {
		const deletedId = (args[0] as { id: string }).id;
		for (const [credType, selectedId] of Object.entries(selections.value)) {
			if (selectedId === deletedId) {
				selections.value[credType] = null;
			}
		}
	});
});

// Listen for credential creation to auto-select newly created credentials
// when using the button path (no NodeCredentials rendered)
const stopCreateListener = credentialsStore.$onAction(({ name, after, args }) => {
	if (name !== 'createNewCredential') return;
	// A connection flow creates its credential before authorization and selects
	// it through NodeCredentials once it succeeds.
	if (args[3]?.skipStoreUpdate) return;
	after((newCred) => {
		if (!newCred || typeof newCred !== 'object' || !('id' in newCred)) return;
		const req = currentRequest.value;
		if (!req) return;
		const cred = newCred as { id: string; type: string };
		if (cred.type === req.credentialType) {
			selections.value[req.credentialType] = cred.id;
		}
	});
});

onBeforeUnmount(() => {
	stopDeleteListener();
	stopCreateListener();
});

// ---------------------------------------------------------------------------
// Completion
// ---------------------------------------------------------------------------

/** Selected OAuth credential id → whether it can authenticate now. */
const oauthConnections = ref<Record<string, boolean | undefined>>({});

const selectedOAuthIds = computed(() =>
	props.credentialRequests.flatMap(({ credentialType }) => {
		const id = selections.value[credentialType];
		return id && isOAuthCredentialType(credentialType) ? [id] : [];
	}),
);

// Check again when the stored record changes: the OAuth callback saves the
// token and updates `updatedAt`, and the credential modal then fetches again.
watch(
	() =>
		selectedOAuthIds.value
			.map((id) => {
				const stored = credentialsStore.getCredentialById(id);
				return [id, stored?.updatedAt, stored?.connectedByMe, stored?.scopes?.join(',')].join(':');
			})
			.join('|'),
	async (_key, _previous, onCleanup) => {
		let stale = false;
		onCleanup(() => {
			stale = true;
		});
		await Promise.all(
			selectedOAuthIds.value.map(async (id) => {
				const stored = credentialsStore.getCredentialById(id);
				const fetched = await credentialsStore.getCredentialData({ id }).catch(() => undefined);
				if (!stale) oauthConnections.value[id] = isOAuthCredentialConnected(stored, fetched);
			}),
		);
	},
	{ immediate: true },
);

function isStepComplete(credentialType: string): boolean {
	const selected = selections.value[credentialType];
	if (!selected) return false;
	// Credential types load on mount. Until then, the card cannot tell if a sign-in is needed.
	if (!credentialsStore.getCredentialTypeByName(credentialType)) return false;
	return !isOAuthCredentialType(credentialType) || oauthConnections.value[selected] === true;
}

/** A step is handled once it has a selection or the user explicitly skipped it — either way, nothing left to do there. */
function isStepHandled(credentialType: string): boolean {
	return isStepComplete(credentialType) || skippedTypes.value.has(credentialType);
}

const allHandled = computed(() =>
	props.credentialRequests.every((r) => isStepHandled(r.credentialType)),
);

const anySelected = computed(() =>
	props.credentialRequests.some((r) => isStepComplete(r.credentialType)),
);

/** Continue must not drop a selected credential that is still waiting for its sign-in. */
const canContinue = computed(
	() =>
		anySelected.value &&
		props.credentialRequests.every(
			(r) => !selections.value[r.credentialType] || isStepComplete(r.credentialType),
		),
);

/** The submitted-state label: finalize has its own copy; otherwise distinguish a full submit from a mixed skip/select one. */
const submittedLabelKey = computed(() => {
	if (isFinalize.value) return 'instanceAi.credential.finalize.applied';
	return skippedTypes.value.size > 0
		? 'instanceAi.credential.someSkipped'
		: 'instanceAi.credential.allSelected';
});

// ---------------------------------------------------------------------------
// Auto-advance
// ---------------------------------------------------------------------------

const userNavigated = ref(false);

function wrappedGoToNext() {
	userNavigated.value = true;
	goToNext();
}

function wrappedGoToPrev() {
	userNavigated.value = true;
	goToPrev();
}

watch(
	() => currentRequest.value && isStepComplete(currentRequest.value.credentialType),
	(complete, prevComplete) => {
		// Auto-advance only when not manually navigating
		if (!complete || prevComplete || userNavigated.value) {
			userNavigated.value = false;
			return;
		}
		const nextIncomplete = props.credentialRequests.findIndex(
			(r, idx) => idx > currentStepIndex.value && !isStepHandled(r.credentialType),
		);
		if (nextIncomplete >= 0) {
			goToStep(nextIncomplete);
		}
	},
);

/**
 * A generic auth type (bearer, header, query, basic, digest, custom, OAuth) never
 * identifies a service, so its credential must not be attached to whatever URL the
 * workflow points at unless the user says so. The agent can also require explicit
 * confirmation for the card. In both cases, only Continue may submit the card.
 */
const requiresExplicitContinue = computed(
	() =>
		props.requireUserSelection === true ||
		props.credentialRequests.some((request) =>
			GENERIC_AUTH_CREDENTIAL_TYPES.has(request.credentialType),
		),
);

// Auto-continue once every step is handled (selected or skipped) and at
// least one credential was provided. Runs immediately so a single existing
// service-scoped credential auto-selected on init resolves the card without
// user input, as the setup tool describes. The per-step skip path submits
// directly instead of relying on this watcher (see handleLater).
watch(
	() => allHandled.value && anySelected.value,
	async (nowReady, wasReady) => {
		if (nowReady && !wasReady) {
			if (requiresExplicitContinue.value) return;
			await nextTick();
			handleContinue();
		}
	},
	{ immediate: true },
);

onMounted(async () => {
	if (isBrowserCredentialSetupEnabled.value) {
		void settingsStore.fetchBrowserStatus();
	}

	// Ensure the credentials store is populated so NodeCredentials can show
	// existing credentials in the dropdown. The Instance AI page may not have
	// fetched them yet. Scope to the thread's project — an unscoped fetch fills
	// the store with credentials from other projects (e.g. personal) that the
	// picker would then offer.
	try {
		await Promise.all([
			props.projectId
				? credentialsStore.fetchUsableCredentials({
						projectId: props.projectId,
						forAssistant: true,
						...(isForAgent.value ? { forAgent: true } : {}),
					})
				: credentialsStore.fetchAllCredentials(),
			credentialsStore.fetchCredentialTypes(false),
		]);
	} catch (error) {
		console.warn('Failed to preload credentials for Instance AI setup', error);
	}

	const firstIncomplete = props.credentialRequests.findIndex(
		(r) => !isStepHandled(r.credentialType),
	);
	if (firstIncomplete > 0) {
		goToStep(firstIncomplete);
	}
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getDisplayName(request: InstanceAiCredentialRequest): string {
	// An agent-supplied recipe names the credential after the service ("fal.ai
	// API Key") — a friendlier title than the generic type ("Header Auth"). It's
	// already human-authored, so it skips the type-name keyword filtering.
	const name =
		request.setupHint?.suggestedName ??
		getAppNameFromCredType(
			credentialsStore.getCredentialTypeByName(request.credentialType)?.displayName ??
				request.credentialType,
		);
	return i18n.baseText('instanceAi.credential.setupTitle', { interpolate: { name } });
}

const hasExistingCredentials = computed(() => {
	if (!currentRequest.value) return false;
	const credType = currentRequest.value.credentialType;
	// Prefer the backend-supplied list — it is already project-scoped and
	// type-matched, so it does not depend on the shared usable-credentials slice
	// (which may be empty or cleared by a competing scoped fetch). Fall back to
	// the store so the auto-select path still works when the payload omits it.
	if ((currentRequest.value.existingCredentials?.length ?? 0) > 0) return true;
	return (credentialsStore.getUsableCredentialByType(credType)?.length ?? 0) > 0;
});

/**
 * The dropdown source for the current step. The backend sends a project-scoped,
 * exact-type `existingCredentials` list in the suspend payload; mapping it here
 * (enriched with `type`) lets NodeCredentials render it without depending on the
 * shared usable-credentials slice. Full store records are used when available so
 * the row keeps its resolvable/managed badges; otherwise a minimal record is
 * synthesized from the payload's `{ id, name }`.
 *
 * `undefined` when the payload lists nothing, so NodeCredentials falls back to
 * the store slice — the same source `hasExistingCredentials` fell back to. An
 * empty array would render an empty picker instead of the card's setup button.
 */
const dropdownCredentials = computed<ICredentialsResponse[] | undefined>(() => {
	const req = currentRequest.value;
	if (!req?.existingCredentials?.length) return undefined;
	return toOverrideCredentials(
		req.existingCredentials,
		req.credentialType,
		credentialsStore.getCredentialById,
	);
});

function hasEasySetup(credentialType: string): boolean {
	return (
		!!getQuickConnectOptionByCredentialTypes([credentialType]) ||
		canOAuthCredentialQuickConnect(credentialType)
	);
}

const showSetupChoice = computed(() => {
	if (!currentRequest.value) return false;
	if (!isBrowserCredentialSetupEnabled.value) return false;
	if (hasExistingCredentials.value) return false;
	return !hasEasySetup(currentRequest.value.credentialType);
});

const setupChoiceOptions = computed<Array<ActionDropdownItem<CredentialSetupChoice>>>(() => [
	{
		id: 'ai',
		label: i18n.baseText('instanceAi.credential.autoSetup'),
		description: i18n.baseText('instanceAi.credential.autoSetup.description'),
		icon: 'bot',
	},
	{
		id: 'manual',
		label: i18n.baseText('instanceAi.credential.manualSetup'),
		description: i18n.baseText('instanceAi.credential.manualSetup.description'),
		icon: 'square-pen',
	},
]);

const hasTemplatedHint = computed(
	() =>
		currentRequest.value?.credentialType === TEMPLATED_CUSTOM_AUTH_CREDENTIAL_TYPE &&
		!!currentRequest.value?.setupHint,
);

// The type-derived selector label would read "Credential for Templated Custom
// Auth" — name the service from the recipe instead ("fal.ai API Key credentials").
const credentialsFieldLabel = computed(() => {
	if (!hasTemplatedHint.value) return undefined;
	const name = deriveServiceName(currentRequest.value?.setupHint);
	return name
		? i18n.baseText('instanceAi.credential.fieldLabel', { interpolate: { name } })
		: undefined;
});

// Ask-AI opens a NEW help thread in a new tab: this thread's run is suspended
// on the setup card, so appending here would derail it.
const instanceAiCredentialHelpFactory = useInstanceAiCredentialHelp({
	source: 'credential_edit',
	projectId: () => props.projectId,
	serviceName: () => deriveServiceName(currentRequest.value?.setupHint),
});
const instanceAiCredentialHelp = computed(() => instanceAiCredentialHelpFactory());

/** Create flow: the regular credential modal, pre-filled from the recipe when
 *  the request carries a Templated Custom Auth setup hint. */
function openCreateCredential() {
	const req = currentRequest.value;
	if (!req) return;
	uiStore.openNewCredential(
		req.credentialType,
		false,
		false,
		props.projectId,
		req.suggestedName,
		undefined,
		undefined,
		{
			// Agents drop dynamic credentials on save, so do not offer the option.
			...(isForAgent.value ? { fixedCredentialsOnly: true } : {}),
			closeOnSave: true,
			credentialSetupHint: req.setupHint,
			instanceAiCredentialHelp: instanceAiCredentialHelp.value,
		},
	);
}

/** Build a minimal synthetic INodeUi so NodeCredentials can render in standalone mode. */
function syntheticNodeUi(req: InstanceAiCredentialRequest): INodeUi {
	const selectedId = selections.value[req.credentialType];

	return {
		id: req.credentialType,
		name: req.credentialType,
		type: 'n8n-nodes-base.noOp',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: selectedCredentialsForNode(req, selectedId),
	} as INodeUi;
}

/** Credentials passed to NodeCredentials for the current selection. */
function selectedCredentialsForNode(
	req: InstanceAiCredentialRequest,
	selectedId: string | null,
): INodeUi['credentials'] {
	// Recreate the managed slot. n8n credits has no stored credential record.
	if (selectedId === AI_GATEWAY_MANAGED_TAG) {
		return { [req.credentialType]: { id: null, name: '', __aiGatewayManaged: true } };
	}
	const cred = selectedId
		? (req.existingCredentials?.find((c) => c.id === selectedId) ??
			credentialsStore.getCredentialById(selectedId))
		: undefined;
	return cred ? { [req.credentialType]: { id: cred.id, name: cred.name } } : {};
}

// ---------------------------------------------------------------------------
// Event handlers
// ---------------------------------------------------------------------------

function onCredentialSelected(
	credentialType: string,
	updateInfo: INodeUpdatePropertiesInformation,
) {
	const credentialData = updateInfo.properties.credentials?.[credentialType];
	let selection: string | null = null;
	if (credentialData && typeof credentialData !== 'string') {
		// The managed option emits a null id. Store the sentinel tag.
		selection =
			credentialData.__aiGatewayManaged === true
				? AI_GATEWAY_MANAGED_TAG
				: (credentialData.id ?? null);
	}
	if (selection) {
		selections.value[credentialType] = selection;
		skippedTypes.value.delete(credentialType);
	} else {
		selections.value[credentialType] = null;
	}
}

function trackCredentialInput() {
	const provided: Array<{ label: string; options: string[]; option_chosen: string }> = [];
	const skipped: Array<{ label: string; options: string[] }> = [];
	for (const req of props.credentialRequests) {
		const selected = selections.value[req.credentialType];
		if (selected) {
			provided.push({ label: req.credentialType, options: [], option_chosen: selected });
		} else {
			skipped.push({ label: req.credentialType, options: [] });
		}
	}
	telemetry.track('User finished providing input', {
		thread_id: props.threadId,
		input_thread_id: props.inputThreadId ?? '',
		instance_id: rootStore.instanceId,
		type: 'credential-setup',
		provided_inputs: provided,
		skipped_inputs: skipped,
		num_tasks: props.credentialRequests.length,
		runtime,
	});
}

function handleContinue() {
	// Guards against a double submit when a per-step skip in handleLater and
	// the allHandled/anySelected watcher both become ready from the same tick.
	if (isSubmitted.value) return;

	const credentials: Record<string, string> = {};
	for (const [type, id] of Object.entries(selections.value)) {
		if (id) credentials[type] = id;
	}

	trackCredentialInput();

	isSubmitted.value = true;
	emit('decide', { kind: 'credentialSelection', credentials }, 'approved');
}

/** Whole-card deferral: every step is left unresolved and the card resolves as deferred. */
function deferWholeCard() {
	isSubmitted.value = true;
	isDeferred.value = true;
	emit('decide', { kind: 'approval', approved: false }, 'deferred');
}

async function handleLater() {
	// Finalize (workflow-setup) keeps "do it all later" as a single whole-card
	// deferral — unlike the generic stage, there's no per-step wizard to skip
	// through individually.
	if (isFinalize.value) {
		trackCredentialInput();
		if (showSetupChoice.value) {
			trackSetupChoiceClicked('skip');
		}
		deferWholeCard();
		return;
	}

	if (showSetupChoice.value) {
		trackSetupChoiceClicked('skip');
	}

	const req = currentRequest.value;
	if (req) {
		skippedTypes.value.add(req.credentialType);
		selections.value[req.credentialType] = null;
	}

	const nextUnhandled = props.credentialRequests.findIndex((r) => !isStepHandled(r.credentialType));
	if (nextUnhandled >= 0) {
		userNavigated.value = false;
		goToStep(nextUnhandled);
		return;
	}

	// Every step is now handled: submit the mixed selected/skipped result if
	// anything was selected, otherwise defer the whole card as before.
	if (anySelected.value) {
		// Skipping the last open step must not submit a generic auth credential on
		// the user's behalf — park on the step still awaiting confirmation instead.
		if (requiresExplicitContinue.value) {
			const awaitingConfirmation = props.credentialRequests.findIndex((r) =>
				isStepComplete(r.credentialType),
			);
			if (awaitingConfirmation >= 0) {
				userNavigated.value = false;
				goToStep(awaitingConfirmation);
			}
			return;
		}
		handleContinue();
		return;
	}

	trackCredentialInput();
	deferWholeCard();
}

const browserConnectionState = computed(() =>
	settingsStore.browserConnected ? 'connected' : 'disconnected',
);

function trackSetupChoiceClicked(choice: CredentialSetupChoice | 'skip', attemptId?: string) {
	telemetry.track('Instance AI Browser Use User clicked credential setup option', {
		credential_type: currentRequest.value?.credentialType,
		choice,
		browser_connection_state: browserConnectionState.value,
		...(attemptId ? { credential_setup_attempt_id: attemptId } : {}),
	});
}

const shownChoiceTypes = new Set<string>();
watch(
	() =>
		showSetupChoice.value && settingsStore.browserStatusLoaded
			? currentRequest.value?.credentialType
			: undefined,
	(credentialType) => {
		if (!credentialType || shownChoiceTypes.has(credentialType)) return;
		shownChoiceTypes.add(credentialType);
		telemetry.track('Instance AI Browser Use credential setup choice shown', {
			credential_type: credentialType,
			browser_connection_state: browserConnectionState.value,
		});
	},
	{ immediate: true },
);

function onSetupChoiceSelected(choice: CredentialSetupChoice) {
	if (choice === 'ai') {
		void handleSetupAutomatically();
	} else {
		handleSetupManually();
	}
}

function handleSetupManually() {
	trackSetupChoiceClicked('manual');
	openCreateCredential();
}

function submitAutoSetup(credentialType: string, attemptId: string) {
	isSubmitted.value = true;
	emit('decide', { kind: 'credentialAutoSetup', credentialType, attemptId }, 'approved');
}

async function handleSetupAutomatically() {
	const credentialType = currentRequest.value?.credentialType;
	if (!credentialType) return;

	const attemptId = uuidv4();
	trackSetupChoiceClicked('ai', attemptId);

	if (!(await ensureBrowserConnected('credential_setup'))) return;
	submitAutoSetup(credentialType, attemptId);
}
</script>

<template>
	<div>
		<template v-if="!isSubmitted">
			<N8nCard
				v-if="currentRequest"
				data-test-id="instance-ai-credential-card"
				:class="$style.card"
			>
				<div :class="$style.layout">
					<!-- Header -->
					<header :class="$style.header">
						<CredentialIcon :credential-type-name="currentRequest.credentialType" :size="16" />
						<N8nText :class="$style.title" size="medium" color="text-dark" bold>
							{{ getDisplayName(currentRequest) }}
						</N8nText>

						<N8nText
							v-if="isStepComplete(currentRequest.credentialType)"
							data-test-id="instance-ai-credential-step-check"
							:class="$style.completeLabel"
							size="medium"
							color="success"
						>
							<N8nIcon icon="check" size="large" />
							{{ i18n.baseText('generic.complete') }}
						</N8nText>
					</header>

					<!-- Content -->
					<div :class="$style.content">
						<N8nText v-if="currentRequest.reason" size="small" color="text-light">
							{{ currentRequest.reason }}
						</N8nText>

						<div :class="$style.credentialContainer">
							<NodeCredentials
								v-if="hasExistingCredentials"
								:node="syntheticNodeUi(currentRequest)"
								:override-cred-type="currentRequest.credentialType"
								:project-id="projectId"
								:suggested-credential-name="currentRequest.suggestedName"
								standalone
								for-assistant
								:for-agent="isForAgent"
								hide-issues
								:instance-ai-credential-help="instanceAiCredentialHelp"
								:skip-auto-select="
									GENERIC_AUTH_CREDENTIAL_TYPES.has(currentRequest.credentialType) ||
									currentRequest.preferNew === true
								"
								:prefer-new-credential="currentRequest.preferNew === true"
								:credential-setup-hint="currentRequest.setupHint"
								:credentials-field-label="credentialsFieldLabel"
								:credentials="dropdownCredentials"
								@credential-selected="onCredentialSelected(currentRequest.credentialType, $event)"
							/>
							<N8nActionDropdown
								v-else-if="showSetupChoice"
								:items="setupChoiceOptions"
								placement="bottom-start"
								data-test-id="instance-ai-credential-setup-choice"
								@select="onSetupChoiceSelected"
							>
								<template #activator>
									<N8nButton data-test-id="instance-ai-credential-setup-button">
										{{ i18n.baseText('instanceAi.credential.setupCredentialButton') }}
										<N8nIcon icon="chevron-down" size="xsmall" />
									</N8nButton>
								</template>
								<template #menuItem="item">
									<div :class="$style.setupChoiceItem">
										<N8nText size="small" color="text-dark" bold>{{ item.label }}</N8nText>
										<N8nText size="xsmall" color="text-light">{{ item.description }}</N8nText>
									</div>
								</template>
							</N8nActionDropdown>
							<N8nButton
								v-else
								:label="i18n.baseText('instanceAi.credential.setupButton')"
								data-test-id="instance-ai-credential-setup-button"
								@click="openCreateCredential"
							/>
						</div>
					</div>

					<!-- Footer -->
					<ConfirmationFooter layout="row-between">
						<div :class="$style.footerNav">
							<N8nButton
								v-if="showArrows"
								variant="ghost"
								size="medium"
								icon-only
								:disabled="isPrevDisabled"
								data-test-id="instance-ai-credential-prev"
								:aria-label="i18n.baseText('instanceAi.credential.prevStep')"
								@click="wrappedGoToPrev"
							>
								<N8nIcon icon="chevron-left" size="xsmall" />
							</N8nButton>
							<N8nText size="small" color="text-light">
								{{
									i18n.baseText('instanceAi.credential.stepCounter', {
										interpolate: { current: currentStepIndex + 1, total: totalSteps },
									})
								}}
							</N8nText>
							<N8nButton
								v-if="showArrows"
								variant="ghost"
								size="medium"
								icon-only
								:disabled="isNextDisabled"
								data-test-id="instance-ai-credential-next"
								:aria-label="i18n.baseText('instanceAi.credential.nextStep')"
								@click="wrappedGoToNext"
							>
								<N8nIcon icon="chevron-right" size="xsmall" />
							</N8nButton>
						</div>

						<div :class="$style.footerActions">
							<N8nButton
								variant="outline"
								size="medium"
								:class="$style.actionButton"
								:label="
									i18n.baseText(
										isFinalize
											? 'instanceAi.credential.finalize.later'
											: 'instanceAi.credential.deny',
									)
								"
								@click="handleLater"
							/>

							<N8nButton
								size="medium"
								:class="$style.actionButton"
								:label="i18n.baseText('instanceAi.credential.continueButton')"
								:disabled="!canContinue"
								data-test-id="instance-ai-credential-continue-button"
								@click="handleContinue"
							/>
						</div>
					</ConfirmationFooter>
				</div>
			</N8nCard>
		</template>

		<div v-else :class="$style.submitted">
			<template v-if="isDeferred">
				<N8nIcon icon="arrow-right" size="small" :class="$style.skippedIcon" />
				<span>{{ i18n.baseText('instanceAi.credential.finalize.deferred') }}</span>
			</template>
			<template v-else>
				<N8nIcon icon="check" size="small" :class="$style.successIcon" />
				<span>{{ i18n.baseText(submittedLabelKey) }}</span>
			</template>
		</div>
	</div>
</template>

<style lang="scss" module>
.card {
	width: 100%;
	border: 0;
	padding: 0;
	border-radius: var(--radius--lg);
	background-color: var(--color--background--light-3);
	box-shadow: var(--shadow--sm), var(--shadow--outline);
}

.layout {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm) var(--spacing--sm) 0;
}

.title {
	flex: 1;
}

.completeLabel {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	white-space: nowrap;
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding: 0 var(--spacing--sm);
}

.credentialContainer {
	display: flex;
	flex-direction: column;

	:global(.node-credentials) {
		margin-top: 0;
	}
}

.setupChoiceItem {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.footerNav {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--spacing--4xs);
}

.footerActions {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.actionButton {
	--button--font-size: var(--font-size--2xs);
}

.submitted {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	font-size: var(--font-size--2xs);
	color: var(--color--text--tint-1);
}

.successIcon {
	color: var(--color--success);
}

.skippedIcon {
	color: var(--color--text--tint-2);
}
</style>

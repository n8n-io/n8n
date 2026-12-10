<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { N8nButton, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useStorage } from '@n8n/composables/useStorage';
import { useToast } from '@n8n/composables/useToast';
import { useUsersStore } from '@n8n/stores/users.store';
import { LOCAL_STORAGE_ACTIVATION_FLAG } from '@/app/constants';
import type { IWorkflowDb } from '@/Interface';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { nodeViewEventBus } from '@/app/event-bus';
import { canvasEventBus } from '@/features/workflows/canvas/canvas.eventBus';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useCredentialOAuth } from '@/features/credentials/composables/useCredentialOAuth';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import {
	ensurePersonalProjectId,
	provisionLaunchedThread,
} from '@/features/ai/instanceAi/composables/useInstanceAiHandoff';
import { INSTANCE_AI_THREAD_VIEW, INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';
import type { ForceFirstWorkflowStep } from '../constants';
import {
	DESTINATION_OPTIONS,
	FORMAT_OPTIONS,
	PROVIDER_OPTIONS,
	QUESTION_IDS,
	formatTime,
	type QuestionAnswer,
	type QuestionId,
} from '../questions';
import { useForceFirstWorkflowStore } from '../stores/forceFirstWorkflow.store';
import {
	buildDailyInboxDigestWorkflow,
	DEFAULT_DIGEST_OPTIONS,
	type DailyInboxDigestOptions,
	MAILBOX_CREDENTIAL_TYPE,
	MAILBOX_NODE_TYPE,
	SLACK_CREDENTIAL_TYPE,
	SLACK_NODE_TYPE,
	type SlackTarget,
	type DigestNodeNames,
	type DigestStep,
} from '../workflows/dailyInboxDigest';
import FirstWorkflowCanvas from './FirstWorkflowCanvas.vue';
import FirstWorkflowChannelCard from './FirstWorkflowChannelCard.vue';
import FirstWorkflowConnectCard from './FirstWorkflowConnectCard.vue';
import FirstWorkflowMessage from './FirstWorkflowMessage.vue';
import FirstWorkflowPublished from './FirstWorkflowPublished.vue';
import FirstWorkflowSlackKindCard from './FirstWorkflowSlackKindCard.vue';
import FirstWorkflowQuestionCard from './FirstWorkflowQuestionCard.vue';
import FirstWorkflowTopBar from './FirstWorkflowTopBar.vue';

type FlowStage = 'questions' | 'connect' | 'slackKind' | 'slackTarget' | 'test' | 'live';

interface ChatMessage {
	id: number;
	role: 'assistant' | 'user';
	text: string;
}

/** A message of the flow. It sits after the answer of the question it follows, counted from 1. */
interface FlowMessage extends Pick<ChatMessage, 'role' | 'text'> {
	after: number;
}

// The telemetry names the steps by what they ask for, and the provider question is the email step.
const TELEMETRY_STEP_BY_QUESTION: Record<QuestionId, ForceFirstWorkflowStep> = {
	format: 'summary',
	schedule: 'schedule',
	provider: 'email',
	destination: 'email',
};

const i18n = useI18n();
const router = useRouter();
const toast = useToast();
const usersStore = useUsersStore();
const workflowsStore = useWorkflowsStore();
const uiStore = useUIStore();
const pushConnectionStore = usePushConnectionStore();
const credentialsStore = useCredentialsStore();
const credentialOAuth = useCredentialOAuth();
const forceFirstWorkflowStore = useForceFirstWorkflowStore();

const stage = ref<FlowStage>('questions');
const questionIndex = ref(0);
// What the flow said between and after the questions: the connections, the build and the test.
const flowMessages = ref<FlowMessage[]>([]);
const flowAnchor = ref(0);
// Answers stay when the user steps back, so a question opens on what they chose before.
const answers = ref<Partial<Record<QuestionId, QuestionAnswer>>>({});
const trackedSteps = new Set<ForceFirstWorkflowStep>();

const digestOptions = ref<DailyInboxDigestOptions>({
	...DEFAULT_DIGEST_OPTIONS,
	recipientEmail: usersStore.currentUser?.email ?? '',
});

// The canvas shows these, so they follow the answers: "Every day at 6:00 PM", "Weekdays at 8:00 AM".
const nodeNames = computed<DigestNodeNames>(() => {
	const options = digestOptions.value;
	return {
		trigger: i18n.baseText(
			options.weekdaysOnly
				? 'experiments.forceFirstWorkflow.node.trigger.weekdays'
				: 'experiments.forceFirstWorkflow.node.trigger.everyDay',
			{ interpolate: { time: formatTime(options.hour, options.minute) } },
		),
		read: i18n.baseText('experiments.forceFirstWorkflow.node.read'),
		build: i18n.baseText(`experiments.forceFirstWorkflow.node.build.${options.format}`),
		send: i18n.baseText(
			options.destination === 'slack'
				? 'experiments.forceFirstWorkflow.node.send.slack'
				: 'experiments.forceFirstWorkflow.node.send.email',
		),
	};
});

// The canvas grows with the conversation. Each answer adds the step it sets.
const shownSteps = computed(() => {
	const steps: DigestStep[] = [];
	if (answers.value.schedule) steps.push('trigger');
	if (answers.value.provider) steps.push('read');
	if (answers.value.format) steps.push('build');
	if (answers.value.destination) steps.push('send');
	return steps;
});

const buildWorkflow = () =>
	buildDailyInboxDigestWorkflow(
		{ ...digestOptions.value, shownSteps: shownSteps.value },
		nodeNames.value,
	);

const workflowName = buildWorkflow().name ?? '';
const workflowId = ref<string>();
const versionId = ref<string>();
// The saved nodes of the latest update. The canvas shows them in place, because a reload would
// swap it for a loading view.
const latestWorkflow = ref<Pick<IWorkflowDb, 'nodes' | 'connections'>>();
const isCanvasLoaded = ref(false);
const testRequest = ref(0);
const isTesting = ref(false);
const isTestSuccessful = ref(false);
const hasTested = ref(false);

const currentQuestion = computed<QuestionId>(() => QUESTION_IDS[questionIndex.value]);

function say(role: ChatMessage['role'], text: string) {
	flowMessages.value.push({ role, text, after: flowAnchor.value });
}

const questionNumber = (id: QuestionId) => QUESTION_IDS.indexOf(id) + 1;

const canGoBack = computed(() => questionIndex.value > 0);
// The mailbox is connected or skipped. Going forward from the provider question needs it.
const isMailboxResolved = ref(false);

const canGoForward = computed(
	() =>
		questionIndex.value < QUESTION_IDS.length - 1 &&
		answers.value[currentQuestion.value] !== undefined &&
		(currentQuestion.value !== 'provider' || isMailboxResolved.value),
);

function goBack() {
	if (canGoBack.value) questionIndex.value--;
}

function goForward() {
	if (canGoForward.value) questionIndex.value++;
}

onMounted(async () => {
	// This route has no layout that opens the push connection. A test run fails without it.
	pushConnectionStore.pushConnect();
	forceFirstWorkflowStore.trackExposure();
	// The flow has its own success state. Mark the one-time "workflow is active" modal as seen
	// so it does not open on top of it.
	useStorage(LOCAL_STORAGE_ACTIVATION_FLAG).value = 'true';

	creation = createWorkflow();
	await creation;
});

// An answer can arrive before the workflow exists, so updates wait for its creation.
let creation: Promise<void> | undefined;

async function createWorkflow() {
	try {
		const created = await workflowsStore.createNewWorkflow(buildWorkflow());
		workflowId.value = created.id;
		versionId.value = created.versionId;
	} catch (error) {
		toast.showError(error, i18n.baseText('generic.error'));
		await leave();
	}
}

const isConnectStage = computed(() =>
	['connect', 'slackKind', 'slackTarget'].includes(stage.value),
);

// The telemetry step names what the user was doing, so a skip after a good test counts as `publish`.
const telemetryStep = computed<ForceFirstWorkflowStep>(() => {
	if (stage.value === 'questions') return TELEMETRY_STEP_BY_QUESTION[currentQuestion.value];
	if (isConnectStage.value) return 'connect';
	if (stage.value === 'test') return isTestSuccessful.value ? 'publish' : 'test';
	return 'publish';
});

const stepIndex = computed(() => {
	if (stage.value === 'questions') return 0;
	if (isConnectStage.value) return 1;
	if (stage.value === 'test') return isTestSuccessful.value ? 3 : 2;
	return 4;
});

async function leave() {
	await router.replace({ name: INSTANCE_AI_VIEW });
}

async function skip() {
	await forceFirstWorkflowStore.skip(telemetryStep.value);
	await leave();
}

/** Puts the saved nodes into the open document. The canvas then follows without a reload. */
function showLatestWorkflow() {
	if (!isCanvasLoaded.value || !workflowId.value || !latestWorkflow.value) return;

	const workflowDocument = useWorkflowDocumentStore(createWorkflowDocumentId(workflowId.value));
	workflowDocument.setNodes(latestWorkflow.value.nodes);
	workflowDocument.setConnections(latestWorkflow.value.connections);
	// A new node can land outside the view, so the canvas fits all of them again.
	canvasEventBus.emit('fitView:onNodesInit');
}

// The canvas loads the version saved when it opened. Answers saved while it loaded come in here.
function onCanvasLoaded() {
	isCanvasLoaded.value = true;
	showLatestWorkflow();
}

async function applyAnswers() {
	await creation;
	if (!workflowId.value || !versionId.value) return;

	const { nodes, connections } = buildWorkflow();
	try {
		const updated = await workflowsStore.updateWorkflow(workflowId.value, {
			nodes,
			connections,
			versionId: versionId.value,
		});
		versionId.value = updated.versionId;
		latestWorkflow.value = { nodes: updated.nodes, connections: updated.connections };
		showLatestWorkflow();
	} catch (error) {
		toast.showError(error, i18n.baseText('generic.error'));
	}
}

function labelOf(options: ReadonlyArray<{ value: string; labelKey: BaseTextKey }>, value: string) {
	const option = options.find((candidate) => candidate.value === value);
	return option ? i18n.baseText(option.labelKey) : value;
}

/** Sets the digest options from one answer. */
function applyAnswer(answer: QuestionAnswer) {
	switch (answer.id) {
		case 'format':
			digestOptions.value.format = answer.value;
			return;
		case 'schedule':
			digestOptions.value.hour = answer.hour;
			digestOptions.value.minute = answer.minute;
			digestOptions.value.weekdaysOnly = answer.weekdaysOnly;
			return;
		case 'provider':
			digestOptions.value.provider = answer.value;
			return;
		case 'destination':
			digestOptions.value.destination = answer.value;
			return;
	}
}

/** What the user said for one answer, and how the Assistant replies to it. */
function transcriptFor(answer: QuestionAnswer): Array<Pick<ChatMessage, 'role' | 'text'>> {
	switch (answer.id) {
		case 'format': {
			const label = labelOf(FORMAT_OPTIONS, answer.value);
			return [
				{ role: 'user', text: label },
				{
					role: 'assistant',
					text:
						answer.value === 'decide'
							? i18n.baseText('experiments.forceFirstWorkflow.format.replyDecide')
							: i18n.baseText('experiments.forceFirstWorkflow.format.reply', {
									interpolate: { format: label.toLowerCase() },
								}),
				},
			];
		}
		case 'schedule': {
			const time = formatTime(answer.hour, answer.minute);
			const cadenceLabel = i18n.baseText(
				answer.weekdaysOnly
					? 'experiments.forceFirstWorkflow.schedule.weekdays'
					: 'experiments.forceFirstWorkflow.schedule.everyDay',
			);
			return [
				{ role: 'user', text: `${time}, ${cadenceLabel}` },
				{
					role: 'assistant',
					text: i18n.baseText('experiments.forceFirstWorkflow.schedule.reply', {
						interpolate: {
							time,
							cadence: i18n.baseText(
								answer.weekdaysOnly
									? 'experiments.forceFirstWorkflow.schedule.replyWeekdays'
									: 'experiments.forceFirstWorkflow.schedule.replyEveryDay',
							),
						},
					}),
				},
			];
		}
		case 'provider': {
			const label = labelOf(PROVIDER_OPTIONS, answer.value);
			return [
				{ role: 'user', text: label },
				{
					role: 'assistant',
					text: i18n.baseText('experiments.forceFirstWorkflow.provider.reply', {
						interpolate: { provider: label },
					}),
				},
			];
		}
		case 'destination': {
			const label = labelOf(DESTINATION_OPTIONS, answer.value);
			return [
				{ role: 'user', text: label },
				{
					role: 'assistant',
					text: i18n.baseText('experiments.forceFirstWorkflow.destination.reply', {
						interpolate: { destination: label },
					}),
				},
			];
		}
	}
}

// How many answers the conversation shows. It follows the question on screen, so stepping back hides
// the later answers and stepping forward shows them again. While the mailbox connects, the
// destination is still unanswered.
const answeredCount = computed(() => {
	if (stage.value === 'questions') return questionIndex.value;
	if (stage.value === 'connect' && connectTarget.value === 'mailbox') {
		return questionNumber('provider');
	}
	return QUESTION_IDS.length;
});

const conversation = computed<ChatMessage[]>(() => {
	const messages: Array<Pick<ChatMessage, 'role' | 'text'>> = [
		{ role: 'assistant', text: i18n.baseText('experiments.forceFirstWorkflow.chat.intro') },
	];

	QUESTION_IDS.slice(0, answeredCount.value).forEach((id, index) => {
		const answer = answers.value[id];
		if (answer) messages.push(...transcriptFor(answer));
		messages.push(...flowMessages.value.filter((message) => message.after === index + 1));
	});

	return messages.map((message, id) => ({ id, ...message }));
});

// Each update saves the workflow with the version of the one before it, so they run one at a time.
let pendingUpdate: Promise<void> = Promise.resolve();

async function syncCanvas() {
	pendingUpdate = pendingUpdate.then(applyAnswers);
	await pendingUpdate;
}

async function onAnswer(answer: QuestionAnswer) {
	// A step counts once, however often the user changes the answer.
	const telemetryStepOfAnswer = TELEMETRY_STEP_BY_QUESTION[answer.id];
	if (!trackedSteps.has(telemetryStepOfAnswer)) {
		trackedSteps.add(telemetryStepOfAnswer);
		forceFirstWorkflowStore.trackStepCompleted(telemetryStepOfAnswer);
	}

	const previousProvider = digestOptions.value.provider;
	answers.value[answer.id] = answer;
	applyAnswer(answer);

	if (answer.id === 'provider') {
		await onProviderAnswered(previousProvider);
		return;
	}

	if (answer.id === 'destination') {
		await onDestinationAnswered();
		return;
	}

	// The next question shows right away. The canvas catches up as soon as the save is done.
	questionIndex.value++;
	await syncCanvas();
}

const providerLabel = () => labelOf(PROVIDER_OPTIONS, digestOptions.value.provider);

/** The mailbox connects right after the user names it, before the next question. */
async function onProviderAnswered(previousProvider: DigestProvider) {
	const providerNumber = questionNumber('provider');
	const isConnected =
		digestOptions.value.provider === previousProvider &&
		digestOptions.value.mailboxCredential !== undefined;

	if (isConnected) {
		// The user stepped back and chose the same mailbox again.
		questionIndex.value++;
		await syncCanvas();
		return;
	}

	// Another mailbox needs its own credential, and its connection messages are out of date.
	digestOptions.value.mailboxCredential = undefined;
	isMailboxResolved.value = false;
	flowMessages.value = flowMessages.value.filter((message) => message.after !== providerNumber);
	flowAnchor.value = providerNumber;
	connectTarget.value = 'mailbox';
	hasConnectFailed.value = false;
	say(
		'assistant',
		i18n.baseText('experiments.forceFirstWorkflow.connect.prompt', {
			interpolate: { provider: providerLabel() },
		}),
	);
	stage.value = 'connect';
	await syncCanvas();
}

async function onDestinationAnswered() {
	const destinationNumber = questionNumber('destination');

	// The user can come back to this question after a test. What the flow said after it, and the
	// test result, belong to the old answer.
	flowMessages.value = flowMessages.value.filter((message) => message.after < destinationNumber);
	isTestSuccessful.value = false;
	hasTested.value = false;

	flowAnchor.value = destinationNumber;
	await syncCanvas();

	say('assistant', i18n.baseText('experiments.forceFirstWorkflow.chat.built'));
	if (digestOptions.value.destination === 'slack') {
		connectTarget.value = 'slack';
		hasConnectFailed.value = false;

		// Slack is connected already, so only the target is left to choose.
		if (digestOptions.value.slackCredential) {
			askSlackKind();
			return;
		}
		say('assistant', i18n.baseText('experiments.forceFirstWorkflow.connect.promptSlack'));
		stage.value = 'connect';
		return;
	}
	finishConnecting();
}

function startTesting() {
	say('assistant', i18n.baseText('experiments.forceFirstWorkflow.chat.ready'));
	stage.value = 'test';
}

type ConnectTarget = 'mailbox' | 'slack';

const isConnecting = ref(false);
const hasConnectFailed = ref(false);
const connectTarget = ref<ConnectTarget>('mailbox');
const slackKind = ref<SlackTarget['kind']>('channel');
let stopWatchingCredentials: (() => void) | undefined;
// The connect step counts once, however often the user comes back to it.
let hasTrackedConnect = false;

const connectService = computed(() =>
	connectTarget.value === 'slack' ? 'slack' : digestOptions.value.provider,
);
const connectLabel = () =>
	connectTarget.value === 'slack' ? labelOf(DESTINATION_OPTIONS, 'slack') : providerLabel();
const connectCredentialType = () =>
	connectTarget.value === 'slack'
		? SLACK_CREDENTIAL_TYPE
		: MAILBOX_CREDENTIAL_TYPE[digestOptions.value.provider];
const connectNodeType = () =>
	connectTarget.value === 'slack'
		? SLACK_NODE_TYPE
		: MAILBOX_NODE_TYPE[digestOptions.value.provider];

/** What the user pressed to connect, so the chat records it as their answer. */
const connectButtonText = () =>
	i18n.baseText(
		connectTarget.value === 'slack'
			? 'experiments.forceFirstWorkflow.connect.buttonSlack'
			: digestOptions.value.provider === 'gmail'
				? 'experiments.forceFirstWorkflow.connect.buttonGoogle'
				: 'experiments.forceFirstWorkflow.connect.buttonMicrosoft',
	);

const skipText = () => i18n.baseText('experiments.forceFirstWorkflow.connect.skip');

/** Every connection is done or skipped. The test comes next. */
function finishConnecting() {
	const options = digestOptions.value;
	const isConnected =
		options.mailboxCredential !== undefined &&
		(options.destination !== 'slack' || options.slackCredential !== undefined);
	if (!hasTrackedConnect) {
		hasTrackedConnect = true;
		forceFirstWorkflowStore.trackStepCompleted('connect', isConnected);
	}
	startTesting();
}

/** The mailbox is connected or skipped. The destination question comes next. */
function continueAfterMailbox() {
	questionIndex.value = QUESTION_IDS.indexOf('destination');
	stage.value = 'questions';
}

function askSlackKind() {
	say('assistant', i18n.baseText('experiments.forceFirstWorkflow.slackKind.prompt'));
	stage.value = 'slackKind';
}

/** Where the digest goes in Slack is a step of its own, so only the chosen list loads. */
function onSlackKindSelected(kind: SlackTarget['kind']) {
	slackKind.value = kind;
	say(
		'user',
		i18n.baseText(
			kind === 'user'
				? 'experiments.forceFirstWorkflow.slackKind.user'
				: 'experiments.forceFirstWorkflow.slackKind.channel',
		),
	);
	say(
		'assistant',
		i18n.baseText(
			kind === 'user'
				? 'experiments.forceFirstWorkflow.channel.promptUser'
				: 'experiments.forceFirstWorkflow.channel.promptChannel',
		),
	);
	stage.value = 'slackTarget';
}

async function onConnected(credential: Pick<ICredentialsResponse, 'id' | 'name'>) {
	const connected = { id: credential.id, name: credential.name };
	if (connectTarget.value === 'slack') {
		digestOptions.value.slackCredential = connected;
	} else {
		digestOptions.value.mailboxCredential = connected;
		isMailboxResolved.value = true;
	}

	say('user', connectButtonText());
	say(
		'assistant',
		connectTarget.value === 'slack'
			? i18n.baseText('experiments.forceFirstWorkflow.connect.connectedSlack')
			: i18n.baseText('experiments.forceFirstWorkflow.connect.connected', {
					interpolate: { provider: providerLabel() },
				}),
	);
	await syncCanvas();

	if (connectTarget.value === 'slack') askSlackKind();
	else continueAfterMailbox();
}

async function onTargetSelected(target: SlackTarget) {
	digestOptions.value.slackTarget = target;
	say('user', target.kind === 'user' ? target.name : `#${target.name}`);
	say(
		'assistant',
		i18n.baseText(
			target.kind === 'user'
				? 'experiments.forceFirstWorkflow.channel.replyUser'
				: 'experiments.forceFirstWorkflow.channel.reply',
			{ interpolate: { name: target.name } },
		),
	);
	await syncCanvas();
	finishConnecting();
}

function skipSlackTarget() {
	say('user', skipText());
	say('assistant', i18n.baseText('experiments.forceFirstWorkflow.channel.skipped'));
	finishConnecting();
}

/** The sign-in popup has to open from the click, so nothing awaits before the OAuth flow starts. */
async function connectSelected() {
	const credentialType = connectCredentialType();
	hasConnectFailed.value = false;
	stopWatchingCredentials?.();

	// Without a managed OAuth app the user sets one up in the standard credential dialog. The
	// credential they save there is the one the workflow gets.
	if (!credentialOAuth.canOAuthCredentialQuickConnect(credentialType)) {
		const knownIds = new Set(
			credentialsStore.getCredentialsByType(credentialType).map((credential) => credential.id),
		);
		stopWatchingCredentials = watch(
			() => credentialsStore.getCredentialsByType(credentialType),
			async (credentials) => {
				const created = credentials.find((credential) => !knownIds.has(credential.id));
				if (!created) return;

				stopWatchingCredentials?.();
				await onConnected(created);
			},
		);
		uiStore.openNewCredential(credentialType);
		return;
	}

	isConnecting.value = true;
	const credential = await credentialOAuth.createAndAuthorize(credentialType, connectNodeType(), {
		workflowId: workflowId.value,
	});
	isConnecting.value = false;

	if (!credential) {
		hasConnectFailed.value = true;
		return;
	}
	await onConnected(credential);
}

function skipConnect() {
	stopWatchingCredentials?.();
	say('user', skipText());
	say(
		'assistant',
		i18n.baseText('experiments.forceFirstWorkflow.connect.skipped', {
			interpolate: { provider: connectLabel() },
		}),
	);

	if (connectTarget.value === 'slack') {
		finishConnecting();
		return;
	}
	isMailboxResolved.value = true;
	continueAfterMailbox();
}

// The user can go back from every step after the questions, to change an answer. The connections
// stay, so a step that is done does not ask again.
const isBackAvailable = computed(() => isConnectStage.value || stage.value === 'test');

function goBackToQuestions() {
	if (!isBackAvailable.value || isTesting.value) return;

	stopWatchingCredentials?.();
	isConnecting.value = false;
	hasConnectFailed.value = false;

	// The mailbox step goes back to the mailbox question. Every later step goes back to the destination.
	const target: QuestionId =
		stage.value === 'connect' && connectTarget.value === 'mailbox' ? 'provider' : 'destination';
	const targetNumber = questionNumber(target);
	flowMessages.value = flowMessages.value.filter((message) => message.after < targetNumber);
	isTestSuccessful.value = false;
	hasTested.value = false;

	questionIndex.value = QUESTION_IDS.indexOf(target);
	stage.value = 'questions';
}

onBeforeUnmount(() => stopWatchingCredentials?.());

/** Runs the Publish button of the canvas, with its checks and its dialogs. */
function publish() {
	nodeViewEventBus.emit('publishWorkflow');
}

function runTest() {
	say('user', i18n.baseText('experiments.forceFirstWorkflow.test.button'));
	isTesting.value = true;
	testRequest.value++;
}

function onTested(succeeded: boolean, message?: string) {
	// A run reports once. A second report of the same run says and counts nothing again.
	if (!isTesting.value) return;

	isTesting.value = false;
	hasTested.value = true;
	isTestSuccessful.value = succeeded;
	forceFirstWorkflowStore.trackStepCompleted('test', succeeded);

	if (succeeded) {
		say('assistant', i18n.baseText('experiments.forceFirstWorkflow.chat.testSuccess'));
	} else {
		say(
			'assistant',
			message
				? i18n.baseText('experiments.forceFirstWorkflow.chat.testError', {
						interpolate: { message },
					})
				: i18n.baseText('experiments.forceFirstWorkflow.chat.testErrorGeneric'),
		);
	}
}

async function onPublished() {
	if (!workflowId.value || stage.value === 'live') return;

	stage.value = 'live';
	await forceFirstWorkflowStore.complete(workflowId.value);
}

/** Opens the Assistant on a new thread that already asks it to add Slack to this workflow. */
async function addSlackToDigest() {
	const id = workflowId.value;
	const projectId = id ? await ensurePersonalProjectId() : null;
	const threadId =
		id && projectId
			? await provisionLaunchedThread(
					projectId,
					{
						message: i18n.baseText('experiments.forceFirstWorkflow.published.slack.prompt', {
							interpolate: { name: workflowName },
						}),
						attachments: [{ type: 'workflow', id, name: workflowName }],
						authorship: { kind: 'prefill', prefillType: 'cloud_onboarding_build' },
					},
					{ source: 'assistant_page', origin: 'internal', sourceContext: { workflowId: id } },
				)
			: null;

	await router.replace(
		threadId ? { name: INSTANCE_AI_THREAD_VIEW, params: { threadId } } : { name: INSTANCE_AI_VIEW },
	);
}
</script>

<template>
	<FirstWorkflowPublished
		v-if="stage === 'live'"
		:workflow-name="workflowName"
		:schedule="nodeNames.trigger"
		@add-slack="addSlackToDigest"
		@start-new="leave"
	/>
	<div v-else :class="$style.view" data-test-id="first-workflow-view">
		<FirstWorkflowTopBar
			:workflow-name="workflowName"
			:step-index="stepIndex"
			:show-skip="stage !== 'live'"
			@skip="skip"
		/>

		<div :class="$style.body">
			<section :class="$style.chat" data-test-id="first-workflow-chat">
				<!-- Reversed, so the conversation sits at the bottom and stays scrolled to its end. -->
				<div :class="$style.scroll">
					<div :class="$style.conversation">
						<header :class="$style.welcome">
							<N8nText color="text-light" bold>
								{{ i18n.baseText('experiments.forceFirstWorkflow.welcome') }}
							</N8nText>
							<N8nText tag="h1" size="xlarge" bold>
								{{ i18n.baseText('experiments.forceFirstWorkflow.headline') }}
							</N8nText>
						</header>

						<FirstWorkflowMessage
							v-for="message in conversation"
							:key="message.id"
							:role="message.role"
							:text="message.text"
						/>

						<FirstWorkflowQuestionCard
							v-if="stage === 'questions'"
							:key="currentQuestion"
							:question-id="currentQuestion"
							:answer="answers[currentQuestion]"
							:can-go-back="canGoBack"
							:can-go-forward="canGoForward"
							@answer="onAnswer"
							@back="goBack"
							@forward="goForward"
						/>
						<FirstWorkflowConnectCard
							v-else-if="stage === 'connect'"
							:service="connectService"
							:is-connecting="isConnecting"
							:has-failed="hasConnectFailed"
							@connect="connectSelected"
							@skip="skipConnect"
						/>
						<FirstWorkflowSlackKindCard
							v-else-if="stage === 'slackKind'"
							@select="onSlackKindSelected"
							@skip="skipSlackTarget"
						/>
						<FirstWorkflowChannelCard
							v-else-if="stage === 'slackTarget' && digestOptions.slackCredential"
							:kind="slackKind"
							:credential="digestOptions.slackCredential"
							:workflow-id="workflowId"
							@select="onTargetSelected"
							@skip="skipSlackTarget"
						/>
						<div v-else-if="stage === 'test'" :class="$style.actions">
							<N8nButton
								v-if="!hasTested"
								:label="i18n.baseText('experiments.forceFirstWorkflow.test.button')"
								:loading="isTesting"
								data-test-id="first-workflow-test-button"
								data-attr="first-workflow-test-button"
								@click="runTest"
							/>
							<N8nButton
								v-else-if="isTestSuccessful"
								:label="i18n.baseText('experiments.forceFirstWorkflow.publish.button')"
								data-test-id="first-workflow-publish"
								data-attr="first-workflow-publish"
								@click="publish"
							/>
							<N8nButton
								variant="outline"
								:disabled="isTesting"
								:label="i18n.baseText('experiments.forceFirstWorkflow.edit')"
								data-test-id="first-workflow-edit"
								data-attr="first-workflow-edit"
								@click="goBackToQuestions"
							/>
						</div>
						<N8nButton
							v-if="isConnectStage"
							variant="ghost"
							:disabled="isTesting"
							:label="i18n.baseText('experiments.forceFirstWorkflow.back')"
							:class="$style.action"
							data-test-id="first-workflow-back"
							data-attr="first-workflow-back"
							@click="goBackToQuestions"
						/>
					</div>
				</div>
			</section>

			<main :class="$style.canvas">
				<FirstWorkflowCanvas
					v-if="workflowId"
					:workflow-id="workflowId"
					@loaded="onCanvasLoaded"
					:test-request="testRequest"
					@tested="onTested"
					@published="onPublished"
				/>
			</main>
		</div>
	</div>
</template>

<style lang="scss" module>
.view {
	display: flex;
	flex-direction: column;
	width: 100vw;
	height: 100vh;
	background: var(--color--background--light-2);
}

.body {
	display: flex;
	flex: 1;
	min-height: 0;
}

.chat {
	display: flex;
	flex: 0 0 55%;
	flex-direction: column;
	min-width: 0;
	min-height: 0;
	border-right: var(--border);
}

.scroll {
	display: flex;
	flex: 1;
	flex-direction: column-reverse;
	min-height: 0;
	overflow-y: auto;
}

.conversation {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	width: 100%;
	padding: var(--spacing--xl) var(--spacing--md) var(--spacing--lg);
}

.welcome {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin-bottom: var(--spacing--sm);
}

.actions {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--xs);
}

.action {
	align-self: flex-start;
}

.canvas {
	flex: 1;
	min-width: 0;
	height: 100%;
}
</style>

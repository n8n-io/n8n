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
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useCredentialOAuth } from '@/features/credentials/composables/useCredentialOAuth';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';
import type { ForceFirstWorkflowStep } from '../constants';
import {
	FORMAT_OPTIONS,
	PROVIDER_OPTIONS,
	QUESTION_IDS,
	formatTime,
	type QuestionAnswer,
	type QuestionId,
} from '../questions';
import { useSkipPublishModal } from '../composables/useSkipPublishModal';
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
	usesAi,
} from '../workflows/dailyInboxDigest';
import { forgetDraftId, openDraft } from '../workflows/draftWorkflow';
import { isSampleMode, SAMPLE_CREDENTIAL } from '../workflows/sampleMode';
import FirstWorkflowCanvas from './FirstWorkflowCanvas.vue';
import FirstWorkflowChannelCard from './FirstWorkflowChannelCard.vue';
import FirstWorkflowConnectCard from './FirstWorkflowConnectCard.vue';
import FirstWorkflowMessage from './FirstWorkflowMessage.vue';
import FirstWorkflowPublished from './FirstWorkflowPublished.vue';
import FirstWorkflowSlackKindCard from './FirstWorkflowSlackKindCard.vue';
import FirstWorkflowStepDots from './FirstWorkflowStepDots.vue';
import FirstWorkflowQuestions from './FirstWorkflowQuestions.vue';
import FirstWorkflowTopBar from './FirstWorkflowTopBar.vue';

type FlowStage = 'questions' | 'connect' | 'slackKind' | 'slackTarget' | 'test' | 'live';

/**
 * The flow builds the first workflow, and then it can add Slack to it. The Slack phase uses the
 * same steps again: connect, choose, test and publish.
 */
type FlowPhase = 'build' | 'slack';

interface ChatMessage {
	id: number;
	role: 'assistant' | 'user';
	text: string;
}

// The telemetry names the steps by what they ask for, and the provider question is the email step.
const TELEMETRY_STEP_BY_QUESTION: Record<QuestionId, ForceFirstWorkflowStep> = {
	format: 'summary',
	schedule: 'schedule',
	provider: 'email',
};

const i18n = useI18n();
const router = useRouter();
const toast = useToast();
const usersStore = useUsersStore();
const workflowsStore = useWorkflowsStore();
const workflowsListStore = useWorkflowsListStore();
const uiStore = useUIStore();
const pushConnectionStore = usePushConnectionStore();
const credentialsStore = useCredentialsStore();
const credentialOAuth = useCredentialOAuth();
const forceFirstWorkflowStore = useForceFirstWorkflowStore();

const stage = ref<FlowStage>('questions');
const phase = ref<FlowPhase>('build');
const questionIndex = ref(0);
// What the flow said after the questions: the connections, the build, the test and the Slack step.
const flowMessages = ref<Array<Pick<ChatMessage, 'role' | 'text'>>>([]);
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
		// With an AI step, the AI step has the name of the format, and this step lists the emails.
		build: i18n.baseText(
			usesAi(options.format)
				? 'experiments.forceFirstWorkflow.node.collect'
				: 'experiments.forceFirstWorkflow.node.build.bullets',
		),
		ai: i18n.baseText(`experiments.forceFirstWorkflow.node.build.${options.format}`),
		send: i18n.baseText('experiments.forceFirstWorkflow.node.send.email'),
		slack: i18n.baseText('experiments.forceFirstWorkflow.node.send.slack'),
	};
});

// The canvas grows with the conversation. Each answer adds the step it sets. The last answer sets
// the digest and the email that sends it. The Slack step comes when the user adds Slack.
const shownSteps = computed(() => {
	const steps: DigestStep[] = [];
	if (answers.value.schedule) steps.push('trigger');
	if (answers.value.provider) steps.push('read');
	if (answers.value.format) {
		steps.push('build');
		if (usesAi(digestOptions.value.format)) steps.push('ai');
		steps.push('send');
	}
	if (phase.value === 'slack') steps.push('slack');
	return steps;
});

// Local development only: the accounts are sample ones, so the flow runs without a sign-in.
const useSampleNodes = isSampleMode();

const buildWorkflow = () =>
	buildDailyInboxDigestWorkflow(
		{ ...digestOptions.value, shownSteps: shownSteps.value, useSampleNodes },
		nodeNames.value,
	);

const workflowId = ref<string>();
const versionId = ref<string>();
// Publishing in this flow does not ask for a version name.
useSkipPublishModal(workflowId);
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
	flowMessages.value.push({ role, text });
}

const canGoBack = computed(() => questionIndex.value > 0);

function goBack() {
	if (canGoBack.value) questionIndex.value--;
}

onMounted(async () => {
	// This route has no layout that opens the push connection. A test run fails without it.
	pushConnectionStore.pushConnect();
	forceFirstWorkflowStore.trackExposure();
	// The flow has its own success state. Mark the one-time "workflow is active" modal as seen
	// so it does not open on top of it.
	useStorage(LOCAL_STORAGE_ACTIVATION_FLAG).value = 'true';

	creation = openWorkflow();
	await creation;
});

// An answer can arrive before the workflow is open, so updates wait for it.
let creation: Promise<void> | undefined;

/**
 * Opens the draft of the user, so a reload or a new visit does not make another workflow. It makes
 * a new one when the user has none that the flow can use.
 */
async function openWorkflow() {
	const createWorkflow = async () => await workflowsStore.createNewWorkflow(buildWorkflow());

	try {
		const userId = usersStore.currentUserId;
		const draft = userId
			? await openDraft({
					userId,
					fetchWorkflow: async (id) => await workflowsListStore.fetchWorkflow(id),
					resetWorkflow: async (id, currentVersionId) => {
						const { name, nodes, connections } = buildWorkflow();
						return await workflowsStore.updateWorkflow(id, {
							name,
							nodes,
							connections,
							versionId: currentVersionId,
						});
					},
					createWorkflow,
				})
			: await createWorkflow();
		workflowId.value = draft.id;
		versionId.value = draft.versionId;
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

// The dots above the chat follow the stage of the flow.
const stepLabels = computed(() => [
	i18n.baseText('experiments.forceFirstWorkflow.steps.questions'),
	i18n.baseText('experiments.forceFirstWorkflow.steps.connect'),
	i18n.baseText('experiments.forceFirstWorkflow.steps.test'),
	i18n.baseText('experiments.forceFirstWorkflow.steps.publish'),
]);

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
	// The first workflow is live by now. Leaving the Slack step is not a skip of the experiment.
	if (phase.value === 'build') await forceFirstWorkflowStore.skip(telemetryStep.value);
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
	}
}

// While the user answers, the conversation follows the question on screen: stepping back hides the
// answers after it. After the last answer it has all of them and what the flow said next.
const conversation = computed<ChatMessage[]>(() => {
	const isAnswering = stage.value === 'questions';
	const answeredQuestions = QUESTION_IDS.slice(0, isAnswering ? questionIndex.value : undefined);

	const messages: Array<Pick<ChatMessage, 'role' | 'text'>> = [
		...answeredQuestions.flatMap((id) => {
			const answer = answers.value[id];
			return answer ? transcriptFor(answer) : [];
		}),
		...(isAnswering ? [] : flowMessages.value),
	];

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

	// Another mailbox needs its own credential.
	if (digestOptions.value.provider !== previousProvider) {
		digestOptions.value.mailboxCredential = undefined;
	}

	const isLastQuestion = questionIndex.value === QUESTION_IDS.length - 1;
	// The next question shows right away. The canvas catches up as soon as the save is done.
	if (!isLastQuestion) questionIndex.value++;

	await syncCanvas();
	if (isLastQuestion) askToConnectMailbox();
}

const providerLabel = () => labelOf(PROVIDER_OPTIONS, digestOptions.value.provider);

/** The questions are answered. The user connects the mailbox before the test. */
function askToConnectMailbox() {
	// The user can come back to the last question after a test. What the flow said since belongs to
	// the old answers.
	flowMessages.value = [];
	isTestSuccessful.value = false;
	hasTested.value = false;

	say('assistant', i18n.baseText('experiments.forceFirstWorkflow.chat.built'));

	// The mailbox is connected already, so the test comes next.
	if (digestOptions.value.mailboxCredential) {
		finishConnecting();
		return;
	}

	connectTarget.value = 'mailbox';
	hasConnectFailed.value = false;
	say(
		'assistant',
		i18n.baseText('experiments.forceFirstWorkflow.connect.prompt', {
			interpolate: { provider: providerLabel() },
		}),
	);
	stage.value = 'connect';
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
	connectTarget.value === 'slack'
		? i18n.baseText('experiments.forceFirstWorkflow.destination.slack')
		: providerLabel();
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

/** The connections are done or skipped. The test comes next. */
function finishConnecting() {
	if (phase.value === 'build' && !hasTrackedConnect) {
		hasTrackedConnect = true;
		forceFirstWorkflowStore.trackStepCompleted(
			'connect',
			digestOptions.value.mailboxCredential !== undefined,
		);
	}
	startTesting();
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
	const isSlack = connectTarget.value === 'slack';
	if (isSlack) digestOptions.value.slackCredential = connected;
	else digestOptions.value.mailboxCredential = connected;

	say('user', connectButtonText());
	say(
		'assistant',
		isSlack
			? i18n.baseText('experiments.forceFirstWorkflow.connect.connectedSlack')
			: i18n.baseText('experiments.forceFirstWorkflow.connect.connected', {
					interpolate: { provider: providerLabel() },
				}),
	);
	await syncCanvas();

	// A sample Slack account has no channels or people to list.
	if (isSlack && !useSampleNodes) askSlackKind();
	else finishConnecting();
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
	if (useSampleNodes) {
		await onConnected(SAMPLE_CREDENTIAL);
		return;
	}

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
	finishConnecting();
}

/**
 * After the first workflow is live, the user can add Slack to it. The Slack node joins the
 * workflow on the canvas right away, and the usual steps follow: connect, choose where it goes,
 * test and publish the update.
 */
async function startSlackStep() {
	if (!workflowId.value) return;

	phase.value = 'slack';
	isTestSuccessful.value = false;
	hasTested.value = false;
	hasConnectFailed.value = false;
	connectTarget.value = 'slack';

	say('user', i18n.baseText('experiments.forceFirstWorkflow.published.slack.cta'));
	say('assistant', i18n.baseText('experiments.forceFirstWorkflow.slack.start'));

	if (digestOptions.value.slackCredential) {
		// Slack is connected already, so only the place for the digest is left.
		askSlackKind();
	} else {
		say('assistant', i18n.baseText('experiments.forceFirstWorkflow.connect.promptSlack'));
		stage.value = 'connect';
	}

	// Publishing can change the version of the workflow, so the next save starts from the latest.
	const latestVersionId = useWorkflowDocumentStore(
		createWorkflowDocumentId(workflowId.value),
	).versionId;
	if (latestVersionId) versionId.value = latestVersionId;

	await syncCanvas();
}

// The user can go back from every step after the questions, to change an answer. The connections
// stay, so a step that is done does not ask again.
const isBackAvailable = computed(() => isConnectStage.value || stage.value === 'test');

async function goBackFromStep() {
	if (!isBackAvailable.value || isTesting.value) return;

	stopWatchingCredentials?.();
	isConnecting.value = false;
	hasConnectFailed.value = false;
	isTestSuccessful.value = false;
	hasTested.value = false;

	if (phase.value === 'slack') {
		// From the place for the digest or the test, back to choosing where it goes.
		if (stage.value === 'slackTarget' || stage.value === 'test') {
			askSlackKind();
			return;
		}

		// From the Slack connection, back to the page of the live workflow, without the Slack node.
		phase.value = 'build';
		stage.value = 'live';
		await syncCanvas();
		return;
	}

	// Every step of the first workflow goes back to the last question.
	flowMessages.value = [];
	questionIndex.value = QUESTION_IDS.length - 1;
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
		say(
			'assistant',
			i18n.baseText(
				phase.value === 'slack'
					? 'experiments.forceFirstWorkflow.chat.testSuccessUpdate'
					: 'experiments.forceFirstWorkflow.chat.testSuccess',
			),
		);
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
	// A published workflow is the user's, so the flow does not open it as a draft again.
	if (usersStore.currentUserId) forgetDraftId(usersStore.currentUserId);
	// The experiment counts the first publish. The update with Slack is an extra on top of it.
	if (phase.value === 'build') await forceFirstWorkflowStore.complete(workflowId.value);
}
</script>

<template>
	<div :class="$style.view" data-test-id="first-workflow-view">
		<FirstWorkflowTopBar :show-skip="stage !== 'live'" @skip="skip" />

		<main :class="$style.stage">
			<div :class="$style.card">
				<section :class="$style.chat" data-test-id="first-workflow-chat">
					<header :class="$style.chatHeader">
						<FirstWorkflowStepDots :steps="stepLabels" :current="stepIndex" />
					</header>

					<FirstWorkflowPublished
						v-if="stage === 'live'"
						:has-slack="phase === 'slack'"
						@add-slack="startSlackStep"
						@start-new="leave"
					/>

					<!-- Reversed, so the conversation sits at the bottom and stays scrolled to its end. -->
					<div v-else :class="$style.scroll">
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

							<FirstWorkflowQuestions
								v-if="stage === 'questions'"
								:key="currentQuestion"
								:question-id="currentQuestion"
								:answers="answers"
								:can-go-back="canGoBack"
								@answer="onAnswer"
								@back="goBack"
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
									:label="
										i18n.baseText(
											phase === 'slack'
												? 'experiments.forceFirstWorkflow.publish.update'
												: 'experiments.forceFirstWorkflow.publish.button',
										)
									"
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
									@click="goBackFromStep"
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
								@click="goBackFromStep"
							/>
						</div>
					</div>
				</section>

				<div :class="$style.canvas">
					<FirstWorkflowCanvas
						v-if="workflowId"
						:workflow-id="workflowId"
						:test-request="testRequest"
						@loaded="onCanvasLoaded"
						@tested="onTested"
						@published="onPublished"
					/>
				</div>
			</div>
		</main>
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

// The flow sits in a card in the middle of the page, like the prompt builder of the Cloud onboarding.
.stage {
	display: flex;
	flex: 1;
	align-items: center;
	justify-content: center;
	min-height: 0;
	padding: var(--spacing--md);
}

// The card has a height of its own, so the chat scrolls inside it and the newest message stays at
// the bottom. A height that follows the content would let the chat grow without a scroll.
.card {
	display: flex;
	width: min(100%, 1120px);
	height: clamp(30rem, calc(100vh - 7.5rem), 42.5rem);
	overflow: clip;
	background: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--light);

	@media (max-width: 47.999rem) {
		flex-direction: column;
		height: calc(100vh - 7.5rem);
	}
}

.chatHeader {
	padding: var(--spacing--md) var(--spacing--lg) 0;
}

.chat {
	display: flex;
	flex: 1 1 50%;
	flex-direction: column;
	min-width: 0;
	min-height: 0;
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

// The canvas sits inside the card, on its own surface.
.canvas {
	flex: 1 1 50%;
	min-width: 0;
	min-height: 0;
	margin: var(--spacing--3xs);
	overflow: hidden;
	border-radius: var(--radius--3xs);
}
</style>

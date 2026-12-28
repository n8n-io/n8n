<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useElementSize, useMediaQuery, useResizeObserver, useStorage } from '@vueuse/core';
import { useRouter } from 'vue-router';
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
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
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useCredentialOAuth } from '@/features/credentials/composables/useCredentialOAuth';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';
import type { ForceFirstWorkflowStep } from '@/experiments/forceFirstWorkflow/constants';
import {
	QUESTION_IDS,
	formatTime,
	type QuestionAnswer,
	type QuestionId,
} from '@/experiments/forceFirstWorkflow/questions';
import { CANVAS_PAN_INTO_VIEW_DURATION } from '@/app/constants/durations';
import { DEFAULT_NODE_SIZE } from '@/app/utils/nodeViewUtils';
import { useSkipPublishModal } from '@/experiments/forceFirstWorkflow/composables/useSkipPublishModal';
import { useForceFirstWorkflowStore } from '@/experiments/forceFirstWorkflow/stores/forceFirstWorkflow.store';
import {
	buildDailyInboxDigestWorkflow,
	digestSettings,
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
} from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';
import { forgetDraftId, openDraft } from '@/experiments/forceFirstWorkflow/workflows/draftWorkflow';
import FirstWorkflowCanvas from './FirstWorkflowCanvas.vue';
import FirstWorkflowChannelCard from './FirstWorkflowChannelCard.vue';
import FirstWorkflowConnectCard from './FirstWorkflowConnectCard.vue';
import FirstWorkflowPublished from './FirstWorkflowPublished.vue';
import FirstWorkflowSlackKindCard from './FirstWorkflowSlackKindCard.vue';
import FirstWorkflowQuestions from './FirstWorkflowQuestions.vue';
import FirstWorkflowTopBar from './FirstWorkflowTopBar.vue';
import FirstWorkflowLogos from './FirstWorkflowLogos.vue';
import FirstWorkflowIntro from './FirstWorkflowIntro.vue';
import FirstWorkflowWelcome from './FirstWorkflowWelcome.vue';

type FlowStage = 'questions' | 'connect' | 'slackKind' | 'slackTarget' | 'test' | 'live';

/**
 * The flow builds the first workflow, and then it can add Slack to it. The Slack phase uses the
 * same steps again: connect, choose, test and publish.
 */
type FlowPhase = 'build' | 'slack';

/**
 * A step after the questions. Like a question, it stays in the chat with its answer: the connected
 * account, or where the digest goes in Slack.
 */
type FlowStep =
	| { kind: 'connect'; target: ConnectTarget }
	| { kind: 'slackKind' }
	| { kind: 'slackTarget' };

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
const projectsStore = useProjectsStore();
const uiStore = useUIStore();
const pushConnectionStore = usePushConnectionStore();
const credentialsStore = useCredentialsStore();
const credentialOAuth = useCredentialOAuth();
const forceFirstWorkflowStore = useForceFirstWorkflowStore();

const stage = ref<FlowStage>('questions');
const phase = ref<FlowPhase>('build');
const questionIndex = ref(0);
/** The user answered the first question. The intro has done its job then. */
const hasStarted = computed(() => questionIndex.value > 0 || stage.value !== 'questions');
// The steps after the questions: the connections and the Slack steps. The test comes after them.
const flowSteps = ref<FlowStep[]>([]);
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
// The cadence that the user chose, before they pick the time and answer the question.
const chosenCadence = ref<boolean>();

const shownSteps = computed(() => {
	const steps: DigestStep[] = [];
	// The cadence is enough to show the trigger. It has the usual time until the user picks one.
	if (answers.value.schedule || chosenCadence.value !== undefined) steps.push('trigger');
	// The step reads the inbox. A placeholder shows it until the user picks a mailbox.
	if (answers.value.schedule || answers.value.provider) steps.push('read');
	if (answers.value.format) {
		steps.push('build');
		if (usesAi(digestOptions.value.format)) steps.push('ai');
		steps.push('send');
	}
	if (phase.value === 'slack') steps.push('slack');
	return steps;
});

const buildWorkflow = () =>
	buildDailyInboxDigestWorkflow(
		{
			...digestOptions.value,
			shownSteps: shownSteps.value,
			placeholderRead: !answers.value.provider,
		},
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
// The first nodes fade in behind the chat while it slides to the left.
const hasShownNodes = ref(false);
const testRequest = ref(0);
const isTesting = ref(false);
const isTestSuccessful = ref(false);
const hasTested = ref(false);
// What went wrong in the last test. The test step shows it.
const testError = ref<string>();

const currentQuestion = computed<QuestionId>(() => QUESTION_IDS[questionIndex.value]);

function showConnect(target: ConnectTarget) {
	flowSteps.value.push({ kind: 'connect', target });
}

// The flow has its own success state, so the "workflow is active" modal must not open on top of it.
// The flow marks the modal as seen while it is open, and it puts the old value back when it closes.
// Each use makes a new reference, and its writes are synchronous. The flow puts the old value back
// while it closes, and a write that waits for the next tick would not happen, because the component
// is gone by then.
const activationModalFlag = () =>
	useStorage<string | null>(LOCAL_STORAGE_ACTIVATION_FLAG, null, undefined, {
		flush: 'sync',
		writeDefaults: false,
	});
let activationModalFlagBefore: string | null = null;

onMounted(async () => {
	// This route has no layout that opens the push connection. A test run fails without it.
	pushConnectionStore.pushConnect();
	forceFirstWorkflowStore.isFlowOpen = true;
	forceFirstWorkflowStore.trackExposure();
	const flag = activationModalFlag();
	activationModalFlagBefore = flag.value;
	flag.value = 'true';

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
	const createWorkflow = async () => {
		// Without a project, the new workflow goes into the one that the user opened last.
		if (!projectsStore.personalProject) await projectsStore.getPersonalProject();
		return await workflowsStore.createNewWorkflow({
			...buildWorkflow(),
			projectId: projectsStore.personalProject?.id,
		});
	};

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
							settings: digestSettings(),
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

async function leave() {
	await router.replace({ name: INSTANCE_AI_VIEW });
}

async function skip() {
	// The first workflow is live by now. Leaving the Slack step is not a skip of the experiment.
	if (phase.value === 'build') await forceFirstWorkflowStore.skip(telemetryStep.value);
	await leave();
}

// The view glides to the fitted view. The CSS transition of the pane in the styles has the same duration.
const FIT_DURATION_MS = CANVAS_PAN_INTO_VIEW_DURATION;
const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

let shownNodeIds = new Set<string>();

/** Puts the saved nodes into the open document. The canvas then follows without a reload. */
function showLatestWorkflow() {
	if (!isCanvasLoaded.value || !workflowId.value || !latestWorkflow.value) return;

	const { nodes, connections } = latestWorkflow.value;
	const workflowDocument = useWorkflowDocumentStore(createWorkflowDocumentId(workflowId.value));
	workflowDocument.setNodes(nodes);
	workflowDocument.setConnections(connections);

	const nodeIds = new Set(nodes.map((node) => node.id));
	const hasNewNode = [...nodeIds].some((id) => !shownNodeIds.has(id));
	// The first nodes have no earlier view to move from, so the view jumps to them.
	const isFirstFit = shownNodeIds.size === 0;
	shownNodeIds = nodeIds;
	if (nodeIds.size > 0) hasShownNodes.value = true;
	const fitOptions = { duration: isFirstFit || prefersReducedMotion() ? 0 : FIT_DURATION_MS };

	if (hasNewNode) {
		// The canvas can fit its nodes only after it has measured them, and a fit right after the
		// nodes change uses the old sizes. With the connections set on init, the canvas waits until
		// all its nodes have a size, and then it fits them.
		canvasEventBus.emit('setConnections:onNodesInit', connections);
		canvasEventBus.emit('fitView:onNodesInit', fitOptions);
		return;
	}

	// The canvas reports its nodes as measured only when a node is new. Without a new node, all of
	// them have a size already, and the canvas has them after the next frame.
	requestAnimationFrame(() => canvasEventBus.emit('fitView', fitOptions));
}

// The canvas loads the version saved when it opened. Answers saved while it loaded come in here.
function onCanvasLoaded() {
	isCanvasLoaded.value = true;
	showLatestWorkflow();
}

// A save that failed leaves the canvas behind the answers. The test would then run an old version.
const hasUnsavedAnswers = ref(false);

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
		hasUnsavedAnswers.value = false;
		showLatestWorkflow();
	} catch (error) {
		hasUnsavedAnswers.value = true;
		toast.showError(error, i18n.baseText('generic.error'));
	}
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

// Each question stays in the chat with its answer chosen. The chosen option and the new node on the
// canvas confirm the answer, so the Assistant does not reply to it. The user changes an answer in
// place, so the flow needs no Back button for the questions.
const questionBlocks = computed(() => {
	const isAnswering = stage.value === 'questions';
	const shown = QUESTION_IDS.slice(0, isAnswering ? questionIndex.value + 1 : undefined);

	return shown.map((id, index) => {
		const isCurrent = isAnswering && index === questionIndex.value;
		return { id, isCurrent };
	});
});

// The canvas fills the page, and the chat sits on top of it. The canvas fits its nodes to the whole
// page, so the nodes move into the part that the chat does not cover. The page keeps its dotted
// background, and the nodes shrink when that part is too narrow for them.
// The padding of the fit in `Canvas.vue`. The nodes then take at most 1 / (1 + padding) of the width.
const FIT_PADDING = 0.2;
// How much of the free part the nodes fill, so they keep some space at the sides.
const FIT_FILL_SHARE = 0.9;

const canvasArea = useTemplateRef<HTMLElement>('canvasArea');
const chatCard = useTemplateRef<HTMLElement>('chatCard');
const { width: canvasWidth, height: canvasHeight } = useElementSize(canvasArea);
const { width: chatWidth } = useElementSize(chatCard, undefined, { box: 'border-box' });
// The place of the chat in the layout. Its bounding box would also count the slide from the centre.
const chatRight = computed(() => (chatCard.value?.offsetLeft ?? 0) + chatWidth.value);
// On a small screen the chat is a sheet below the canvas, and the canvas ends above it.
const isChatBesideCanvas = useMediaQuery('(min-width: 48rem)');

// The width of the nodes on the canvas at a zoom of 1, from the nodes that the canvas shows.
const graphWidth = computed(() => {
	const positions = (latestWorkflow.value?.nodes ?? []).map((node) => node.position[0]);
	if (positions.length === 0) return 0;
	return Math.max(...positions) - Math.min(...positions) + DEFAULT_NODE_SIZE[0];
});

const canvasShiftStyle = computed(() => {
	if (!isChatBesideCanvas.value || !canvasWidth.value) return undefined;

	const freeWidth = canvasWidth.value - chatRight.value;
	// A wide graph gets a lower zoom from the fit, so it never fills more than this.
	const fittedWidth = Math.min(graphWidth.value, canvasWidth.value / (1 + FIT_PADDING));
	const scale = fittedWidth > 0 ? Math.min(1, (freeWidth * FIT_FILL_SHARE) / fittedWidth) : 1;
	// The pane scales from its top left corner. The nodes stay at the centre of the free part.
	const shiftX = (canvasWidth.value * (1 - scale)) / 2 + chatRight.value / 2;
	const shiftY = (canvasHeight.value * (1 - scale)) / 2;

	return {
		'--canvas--shift-x': `${shiftX}px`,
		'--canvas--shift-y': `${shiftY}px`,
		'--canvas--scale': String(scale),
	};
});

// The chat follows what the flow adds at the bottom. The first fill jumps, so the page does not
// open with an animation.
const scrollArea = useTemplateRef<HTMLElement>('scrollArea');
const conversationBody = useTemplateRef<HTMLElement>('conversationBody');
let lastConversationHeight = 0;
let lastConversationTop: number | undefined;
let glide: Animation | undefined;

/**
 * The chat moves as one piece when a step comes in, with a small spring at the end. The observer runs
 * after layout and before paint. The chat jumps to its new place and starts from where it showed
 * before, so one animation covers both cases: a short chat that sits at the bottom and a chat that
 * scrolls.
 */
function springToNewPlace(
	body: HTMLElement,
	scroller: HTMLElement,
	followBottom: boolean,
	skip: boolean,
) {
	const previousTop = lastConversationTop;
	const top = body.offsetTop;
	lastConversationTop = top;

	const scrollBefore = scroller.scrollTop;
	if (followBottom) scroller.scrollTop = scroller.scrollHeight;
	const scrolledBy = scroller.scrollTop - scrollBefore;

	if (skip || previousTop === undefined || !body.animate) return;
	const movedBy = previousTop - top + scrolledBy;
	if (Math.abs(movedBy) < 1) return;

	// An earlier spring can still run. Start from where the chat shows now, not from its old place.
	const shown = new DOMMatrixReadOnly(getComputedStyle(body).transform).m42;
	glide?.cancel();
	const styles = getComputedStyle(body);
	glide = body.animate([{ transform: `translateY(${movedBy + shown}px)` }, { transform: 'none' }], {
		duration: parseFloat(styles.getPropertyValue('--duration--base')) || 0,
		easing: styles.getPropertyValue('--easing--spring').trim() || 'ease-out',
	});
}

useResizeObserver(conversationBody, ([entry]) => {
	const height = entry?.contentRect.height ?? 0;
	const grew = height > lastConversationHeight + 1;
	const isFirstFill = lastConversationHeight === 0;
	lastConversationHeight = height;
	if (!conversationBody.value || !scrollArea.value) return;

	const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
	// Before the first answer the intro leads. On a short screen the chat keeps it in view.
	springToNewPlace(
		conversationBody.value,
		scrollArea.value,
		grew && hasStarted.value,
		reduceMotion || isFirstFill,
	);
});

// The window or the folding intro can move the body with no new step. It then moves with no spring.
function syncConversationTop() {
	if (conversationBody.value) lastConversationTop = conversationBody.value.offsetTop;
}
useResizeObserver(scrollArea, syncConversationTop);

const conversation = computed<FlowStep[]>(() =>
	stage.value === 'questions' ? [] : flowSteps.value,
);

type ChatItem =
	| { key: string; kind: 'question'; questionId: QuestionId; isCurrent: boolean }
	| { key: string; kind: 'connect'; target: ConnectTarget }
	| { key: string; kind: 'slackKind' }
	| { key: string; kind: 'slackTarget' };

/** Everything in the chat, in order: each question, then the steps after the questions. */
const chatItems = computed<ChatItem[]>(() => [
	...questionBlocks.value.flatMap((block): ChatItem[] => [
		{
			key: `question-${block.id}`,
			kind: 'question',
			questionId: block.id,
			isCurrent: block.isCurrent,
		},
	]),
	...conversation.value.map((step): ChatItem => {
		// One key for each service, so the block stays in place when an earlier answer changes.
		if (step.kind === 'connect') {
			return { key: `connect-${step.target}`, kind: 'connect', target: step.target };
		}
		// Another kind of place loads another list, so the list gets a new key.
		if (step.kind === 'slackTarget') {
			return { key: `slack-target-${slackKind.value}`, kind: 'slackTarget' };
		}
		return { key: 'slack-kind', kind: 'slackKind' };
	}),
]);

// New items come one at a time, like a conversation. The actions of a step show when the chat has
// caught up. On load and on reload the chat shows at once.
const REVEAL_DELAY_MS = { step: 350, actions: 350 } as const;

const revealedCount = ref(0);
const visibleChatItems = computed(() => chatItems.value.slice(0, revealedCount.value));
const isFullyRevealed = computed(() => revealedCount.value >= chatItems.value.length);
const isChatSettled = ref(true);
let settleTimer: ReturnType<typeof setTimeout> | undefined;

let revealedKeys: string[] = [];
let revealTimer: ReturnType<typeof setTimeout> | undefined;

function revealDelay() {
	if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 0;
	return REVEAL_DELAY_MS.step;
}

function revealNext() {
	if (revealTimer) return;
	const next = chatItems.value[revealedCount.value];
	if (!next) return;

	revealTimer = setTimeout(() => {
		revealTimer = undefined;
		revealedCount.value++;
		revealNext();
	}, revealDelay());
}

watch(
	() => chatItems.value.map((item) => item.key),
	(keys, previousKeys) => {
		if (!previousKeys) {
			revealedCount.value = keys.length;
		} else {
			// Items that changed or went away show again from the first change.
			let unchanged = 0;
			while (
				unchanged < revealedCount.value &&
				keys[unchanged] !== undefined &&
				keys[unchanged] === revealedKeys[unchanged]
			) {
				unchanged++;
			}
			revealedCount.value = unchanged;
		}
		revealedKeys = keys;
		revealNext();
	},
	{ immediate: true },
);

// The actions of a step follow the last message after a short pause, like a card after text.
watch(isFullyRevealed, (isRevealed) => {
	clearTimeout(settleTimer);
	if (!isRevealed) {
		isChatSettled.value = false;
		return;
	}
	const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
	settleTimer = setTimeout(
		() => (isChatSettled.value = true),
		reduceMotion ? 0 : REVEAL_DELAY_MS.actions,
	);
});

onBeforeUnmount(() => {
	clearTimeout(revealTimer);
	clearTimeout(settleTimer);
});

/** The answers can change while the first workflow is built, but not while the test runs. */
const areAnswersLocked = computed(
	() => phase.value !== 'build' || stage.value === 'live' || isTesting.value,
);

// Each update saves the workflow with the version of the one before it, so they run one at a time.
let pendingUpdate: Promise<void> = Promise.resolve();

async function syncCanvas() {
	pendingUpdate = pendingUpdate.then(applyAnswers);
	await pendingUpdate;
}

/** The trigger shows on the canvas as soon as the user chooses the cadence. */
async function onCadence(weekdaysOnly: boolean) {
	chosenCadence.value = weekdaysOnly;
	digestOptions.value.weekdaysOnly = weekdaysOnly;
	await syncCanvas();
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

	// An earlier question changed. The questions after it keep their answers. After the questions,
	// the flow asks again from the connection, because the test is no longer valid.
	const isEarlierQuestion =
		stage.value !== 'questions' || QUESTION_IDS.indexOf(answer.id) < questionIndex.value;
	if (isEarlierQuestion) {
		await syncCanvas();
		if (stage.value !== 'questions') {
			stopWatchingCredentials?.();
			isConnecting.value = false;
			askToConnectMailbox();
		}
		return;
	}

	const isLastQuestion = questionIndex.value === QUESTION_IDS.length - 1;
	// The next question shows right away. The canvas catches up as soon as the save is done.
	if (!isLastQuestion) questionIndex.value++;

	await syncCanvas();
	if (isLastQuestion) askToConnectMailbox();
}

/** The questions are answered. The user connects the mailbox before the test. */
function askToConnectMailbox() {
	// The user can come back to the last question after a test. The steps since belong to the old
	// answers.
	flowSteps.value = [];
	isTestSuccessful.value = false;
	hasTested.value = false;
	testError.value = undefined;

	// The mailbox is connected already. Its connection shows as done, and the test comes next.
	if (digestOptions.value.mailboxCredential) {
		showConnect('mailbox');
		finishConnecting();
		return;
	}

	connectTarget.value = 'mailbox';
	hasConnectFailed.value = false;
	showConnect('mailbox');
	stage.value = 'connect';
}

const testStepTitle = computed(() =>
	i18n.baseText(
		phase.value === 'slack'
			? 'experiments.forceFirstWorkflow.test.titleSlack'
			: 'experiments.forceFirstWorkflow.test.title',
	),
);

const publishStepTitle = computed(() =>
	i18n.baseText(
		phase.value === 'slack'
			? 'experiments.forceFirstWorkflow.chat.testSuccessUpdate'
			: 'experiments.forceFirstWorkflow.chat.testSuccess',
	),
);

/** The connection shows as done in place, so the Test step follows it with no message. */
function startTesting() {
	stage.value = 'test';
}

type ConnectTarget = 'mailbox' | 'slack';

const isConnecting = ref(false);
const hasConnectFailed = ref(false);
const connectTarget = ref<ConnectTarget>('mailbox');
// Where the digest goes in Slack. It has no value until the user chooses.
const slackKind = ref<SlackTarget['kind']>();
let stopWatchingCredentials: (() => void) | undefined;
// The connect step counts once, however often the user comes back to it.
let hasTrackedConnect = false;

const isConnected = (target: ConnectTarget) =>
	(target === 'slack'
		? digestOptions.value.slackCredential
		: digestOptions.value.mailboxCredential) !== undefined;
const connectCredentialType = () =>
	connectTarget.value === 'slack'
		? SLACK_CREDENTIAL_TYPE
		: MAILBOX_CREDENTIAL_TYPE[digestOptions.value.provider];
const connectNodeType = () =>
	connectTarget.value === 'slack'
		? SLACK_NODE_TYPE
		: MAILBOX_NODE_TYPE[digestOptions.value.provider];

/** The connections are done. The test comes next. */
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

/** Resets the test, so a changed answer needs a new one. */
function resetTest() {
	isTestSuccessful.value = false;
	hasTested.value = false;
	testError.value = undefined;
}

/** Removes the Slack steps after the given one, and the place that they chose. */
function keepSlackStepsUntil(kind: FlowStep['kind']) {
	const index = flowSteps.value.findIndex((step) => step.kind === kind);
	if (index !== -1) flowSteps.value = flowSteps.value.slice(0, index + 1);
	digestOptions.value.slackTarget = undefined;
}

function askSlackKind() {
	if (!flowSteps.value.some((step) => step.kind === 'slackKind')) {
		flowSteps.value.push({ kind: 'slackKind' });
	}
	keepSlackStepsUntil('slackKind');
	slackKind.value = undefined;
	resetTest();
	stage.value = 'slackKind';
}

/**
 * Where the digest goes in Slack is a step of its own, so only the chosen list loads. The user can
 * change the answer in place, like the answers of the questions.
 */
async function onSlackKindSelected(kind: SlackTarget['kind']) {
	const hadTarget = digestOptions.value.slackTarget !== undefined;
	keepSlackStepsUntil('slackKind');
	slackKind.value = kind;
	resetTest();
	flowSteps.value.push({ kind: 'slackTarget' });
	stage.value = 'slackTarget';
	// The workflow sent to the place chosen before. Without it, the canvas shows the Slack node empty.
	if (hadTarget) await syncCanvas();
}

async function onConnected(credential: Pick<ICredentialsResponse, 'id' | 'name'>) {
	const connected = { id: credential.id, name: credential.name };
	const isSlack = connectTarget.value === 'slack';
	if (isSlack) digestOptions.value.slackCredential = connected;
	else digestOptions.value.mailboxCredential = connected;

	await syncCanvas();

	// The connection shows as done in place. Next is where the digest goes in Slack, or the test.
	if (isSlack) askSlackKind();
	else finishConnecting();
}

async function onTargetSelected(target: SlackTarget) {
	digestOptions.value.slackTarget = target;
	resetTest();
	await syncCanvas();
	finishConnecting();
}

// A sign-in can finish after the user went back or changed an answer. What it made then does not
// belong to the step that the user sees. Every connect gets a number, and going back ends it.
let connectAttempt = 0;
const connectContext = () =>
	`${phase.value}:${connectTarget.value}:${digestOptions.value.provider}:${stage.value}`;

/** The sign-in popup has to open from the click, so nothing awaits before the OAuth flow starts. */
async function connectSelected() {
	const credentialType = connectCredentialType();
	const attempt = ++connectAttempt;
	const context = connectContext();
	const isCurrent = () => attempt === connectAttempt && context === connectContext();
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
				if (isCurrent()) await onConnected(created);
			},
		);
		uiStore.openNewCredential(credentialType);
		return;
	}

	isConnecting.value = true;
	const credential = await credentialOAuth.createAndAuthorize(credentialType, connectNodeType(), {
		workflowId: workflowId.value,
	});
	// A newer connect owns the flag now.
	if (attempt === connectAttempt) isConnecting.value = false;
	if (!isCurrent()) return;

	if (!credential) {
		hasConnectFailed.value = true;
		return;
	}
	await onConnected(credential);
}

/**
 * After the first workflow is live, the user can add Slack to it. The Slack node joins the
 * workflow on the canvas right away, and the usual steps follow: connect, choose where it goes,
 * test and publish the update.
 */
async function startSlackStep() {
	if (!workflowId.value) return;

	phase.value = 'slack';
	resetTest();
	hasConnectFailed.value = false;
	connectTarget.value = 'slack';
	flowSteps.value = [];

	if (digestOptions.value.slackCredential) {
		// Slack is connected already, so only the place for the digest is left.
		showConnect('slack');
		askSlackKind();
	} else {
		showConnect('slack');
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
	connectAttempt += 1;
	isConnecting.value = false;
	hasConnectFailed.value = false;
	resetTest();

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
	flowSteps.value = [];
	questionIndex.value = QUESTION_IDS.length - 1;
	stage.value = 'questions';
}

onBeforeUnmount(() => {
	stopWatchingCredentials?.();
	pushConnectionStore.pushDisconnect();
	forceFirstWorkflowStore.isFlowOpen = false;
	activationModalFlag().value = activationModalFlagBefore;
});

/** Runs the Publish button of the canvas, with its checks and its dialogs. */
function publish() {
	nodeViewEventBus.emit('publishWorkflow');
}

async function runTest() {
	// Each save builds the workflow from all the answers, so a new save makes up for the failed one.
	if (hasUnsavedAnswers.value) {
		await syncCanvas();
		if (hasUnsavedAnswers.value) return;
	}

	isTesting.value = true;
	testRequest.value++;
}

function onTested(succeeded: boolean, message?: string) {
	// A run reports once. A second report of the same run says and counts nothing again.
	if (!isTesting.value) return;

	isTesting.value = false;
	hasTested.value = true;
	isTestSuccessful.value = succeeded;
	// A test in the Slack phase comes after the publish, so it is not a step of the funnel.
	if (phase.value === 'build') forceFirstWorkflowStore.trackStepCompleted('test', succeeded);

	// A passed test needs no message. The Publish step comes next and says it.
	if (succeeded) testError.value = undefined;
	else {
		testError.value = message
			? i18n.baseText('experiments.forceFirstWorkflow.chat.testError', {
					interpolate: { message },
				})
			: i18n.baseText('experiments.forceFirstWorkflow.chat.testErrorGeneric');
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
		<div
			ref="canvasArea"
			:class="[
				$style.canvas,
				{ [$style.canvasShown]: isCanvasLoaded, [$style.nodesShown]: hasShownNodes },
			]"
			:style="canvasShiftStyle"
		>
			<FirstWorkflowCanvas
				v-if="workflowId"
				:workflow-id="workflowId"
				:test-request="testRequest"
				@loaded="onCanvasLoaded"
				@tested="onTested"
				@published="onPublished"
			/>
		</div>

		<div :class="$style.overlay">
			<FirstWorkflowTopBar :class="$style.topBar" :show-skip="stage !== 'live'" @skip="skip" />

			<main :class="$style.stage">
				<section
					ref="chatCard"
					:class="[$style.chat, { [$style.chatCentered]: !hasStarted }, 'ignore-key-press-canvas']"
					data-test-id="first-workflow-chat"
				>
					<!-- When the intro folds away, the name of the workflow stays at the top, over the chat. -->
					<header
						:class="[$style.title, { [$style.titleShown]: hasStarted }]"
						:aria-hidden="!hasStarted"
						data-test-id="first-workflow-title"
					>
						<FirstWorkflowLogos size="small" />
						<N8nText tag="h2" size="medium" bold :class="$style.titleText">
							{{ i18n.baseText('experiments.forceFirstWorkflow.title') }}
						</N8nText>
					</header>

					<FirstWorkflowPublished
						v-if="stage === 'live'"
						:has-slack="phase === 'slack'"
						@add-slack="startSlackStep"
						@start-new="leave"
					/>

					<div
						v-else
						ref="scrollArea"
						:class="[$style.scroll, { [$style.scrollUnderTitle]: hasStarted }]"
					>
						<!-- The intro folds away after the first answer. The chat then has the room. -->
						<div
							:class="[$style.intro, { [$style.introHidden]: hasStarted }]"
							:aria-hidden="hasStarted"
							@transitionend.self="syncConversationTop"
						>
							<div :class="$style.introInner">
								<FirstWorkflowWelcome />
							</div>
						</div>

						<div ref="conversationBody" :class="$style.conversation">
							<!-- The headline and the explanation sit above the first question, and go after the first answer. -->
							<FirstWorkflowIntro v-if="!hasStarted" />

							<template v-for="item in visibleChatItems" :key="item.key">
								<FirstWorkflowQuestions
									v-if="item.kind === 'question'"
									:question-id="item.questionId"
									:answers="answers"
									:active="item.isCurrent"
									:locked="areAnswersLocked"
									@answer="onAnswer"
									@cadence="onCadence"
								/>
								<FirstWorkflowConnectCard
									v-else-if="item.kind === 'connect'"
									:service="item.target === 'slack' ? 'slack' : digestOptions.provider"
									:connected="isConnected(item.target)"
									:is-connecting="isConnecting && connectTarget === item.target"
									:has-failed="hasConnectFailed && connectTarget === item.target"
									@connect="connectSelected"
								/>
								<FirstWorkflowSlackKindCard
									v-else-if="item.kind === 'slackKind'"
									:selected="slackKind"
									:active="stage === 'slackKind'"
									:locked="isTesting"
									@select="onSlackKindSelected"
								/>
								<FirstWorkflowChannelCard
									v-else-if="slackKind && digestOptions.slackCredential"
									:kind="slackKind"
									:credential="digestOptions.slackCredential"
									:workflow-id="workflowId"
									:selected="digestOptions.slackTarget"
									:locked="isTesting"
									@select="onTargetSelected"
								/>
							</template>

							<template v-if="isChatSettled && stage === 'test'">
								<!-- Test and Publish are two steps. After a passed test, the Test button stays as its status. -->
								<section :class="$style.step" data-test-id="first-workflow-test-step">
									<h2 v-if="!testError" :class="$style.stepTitle">{{ testStepTitle }}</h2>
									<N8nButton
										v-if="isTestSuccessful"
										variant="outline"
										size="large"
										disabled
										:class="$style.stepAction"
										:label="i18n.baseText('experiments.forceFirstWorkflow.test.done')"
										data-test-id="first-workflow-tested"
									>
										<template #icon>
											<N8nIcon icon="check" size="small" />
										</template>
									</N8nButton>
									<N8nButton
										v-else-if="!hasTested"
										variant="outline"
										size="large"
										:class="$style.stepAction"
										:label="i18n.baseText('experiments.forceFirstWorkflow.test.button')"
										:loading="isTesting"
										data-test-id="first-workflow-test-button"
										data-attr="first-workflow-test-button"
										@click="runTest"
									/>
									<N8nText
										v-if="testError"
										size="small"
										color="danger"
										data-test-id="first-workflow-test-error"
									>
										{{ testError }}
									</N8nText>
								</section>

								<section
									v-if="isTestSuccessful"
									:class="$style.step"
									data-test-id="first-workflow-publish-step"
								>
									<h2 :class="$style.stepTitle">{{ publishStepTitle }}</h2>
									<N8nButton
										size="large"
										:class="$style.stepAction"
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
								</section>
							</template>

							<N8nButton
								v-if="isChatSettled && isBackAvailable && phase === 'slack'"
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
			</main>
		</div>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/mixins';
@use '@/experiments/forceFirstWorkflow/styles/step';

.view {
	--chat--width: 28rem;
	--chat--height: 36rem;
	// The reveal of the page and the slide of the chat take longer than a step, so they read as soft.
	--reveal--duration: calc(var(--duration--base) * 1.5);
	--slide--duration: calc(var(--duration--base) * 1.75);

	position: relative;
	width: 100%;
	height: 100vh;
	overflow: hidden;
	background: var(--color--background--light-2);
}

// The canvas fills the page. The chat sits on top of it. The script moves the nodes beside the chat
// with the pane variables below, so the dotted background stays under the whole page.
.canvas {
	position: absolute;
	inset: 0;
	opacity: 0;

	@media (prefers-reduced-motion: no-preference) {
		transition: opacity var(--reveal--duration) var(--easing--ease-out);
	}

	// Before the first nodes, the layers that hold them are hidden and a little to the left.
	:global(.vue-flow__nodes),
	:global(.vue-flow__edges) {
		opacity: 0;
		translate: calc(-1 * var(--spacing--lg)) 0;

		@media (prefers-reduced-motion: no-preference) {
			transition:
				opacity var(--slide--duration) var(--easing--ease-out-quint) var(--duration--snappy),
				translate var(--slide--duration) var(--easing--ease-out-quint) var(--duration--snappy);
		}
	}

	:global(.vue-flow__transformationpane) {
		translate: var(--canvas--shift-x, 0) var(--canvas--shift-y, 0);
		scale: var(--canvas--scale, 1);

		// The shift and the shrink move with the glide of the fit.
		@media (prefers-reduced-motion: no-preference) {
			transition:
				translate var(--duration--snappy) var(--easing--ease-out),
				scale var(--duration--snappy) var(--easing--ease-out);
		}
	}

	// The chat is a sheet at the bottom, so the canvas ends where the sheet starts.
	@media (max-width: 47.999rem) {
		inset: 0 0 60%;
	}
}

// The canvas fades in when the workflow is open, so the page does not show an empty frame first.
.canvasShown {
	opacity: 1;
}

// The first nodes come in from the left, where the chat leaves the room for them.
.nodesShown {
	:global(.vue-flow__nodes),
	:global(.vue-flow__edges) {
		opacity: 1;
		translate: 0 0;
	}
}

// The layer does not take clicks, so the canvas behind it stays usable. The bar and the chat do.
.overlay {
	position: relative;
	z-index: 1;
	display: flex;
	flex-direction: column;
	height: 100%;
	pointer-events: none;
}

.topBar {
	pointer-events: auto;
}

.stage {
	container-type: inline-size;
	display: flex;
	flex: 1;
	align-items: center;
	min-height: 0;
	padding: 0 var(--spacing--md) var(--spacing--md);

	// On a small screen the chat is a sheet at the bottom.
	@media (max-width: 47.999rem) {
		align-items: flex-end;
	}
}

// The chat floats at the left. It has one height for every step, so it does not jump when a step
// or the page of the live workflow comes in. It scrolls inside, and the newest step stays at the
// bottom.
.chat {
	--chat--title-height: calc(var(--height--sm) + 2 * var(--spacing--sm));

	position: relative;
	display: flex;
	flex-direction: column;
	width: min(100%, var(--chat--width));
	height: min(var(--chat--height), 100%);
	pointer-events: auto;
	background: var(--background--surface);
	border: var(--border);
	background-clip: padding-box;
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--md);

	@media (max-width: 47.999rem) {
		width: 100%;
		height: 60%;
	}

	@media (prefers-reduced-motion: no-preference) {
		animation: chat-in var(--reveal--duration) var(--easing--ease-out-quint) both;
	}

	@media (min-width: 48rem) and (prefers-reduced-motion: no-preference) {
		transition: translate var(--slide--duration) var(--easing--ease-out-quint);
	}
}

// The chat rises in when the page opens. It uses `transform`, so it does not touch the `translate`
// that slides it to the left.
@keyframes chat-in {
	from {
		opacity: 0;
		transform: translateY(var(--spacing--sm)) scale(0.98);
	}
}

// Before the first answer the canvas is empty, so the chat starts in the centre. It moves to the
// left when the first answer puts nodes on the canvas.
@media (min-width: 48rem) {
	.chatCentered {
		translate: calc(50cqi - 50%) 0;
	}
}

// The scrollbar shows only while the pointer is over the chat. The top fades out under the header.
.scroll {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-height: 0;
	overflow-y: auto;
	overscroll-behavior: contain;
	scrollbar-gutter: stable;
	@include mixins.hoverable-scroll-bar;
	@include mixins.scroll-mask(top, var(--spacing--lg));
}

// Under the heading the chat fades out, and the chat leaves room so its first step can show below it.
.scrollUnderTitle {
	mask-image: linear-gradient(
		to bottom,
		transparent var(--chat--title-height),
		#000 calc(var(--chat--title-height) + var(--spacing--sm))
	);

	.conversation {
		padding-top: var(--chat--title-height);
	}
}

// The side padding matches the header, so the step dots, the text and the panels share one left edge.
// The chat starts at the top, under the welcome. New steps come in below it.
// The latest step sits at the bottom of the chat, next to where the next answer goes.
.conversation {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
	margin-top: auto;
	padding: var(--spacing--lg);
}

// The heading sits over the top of the chat and only fades in, so nothing moves when it shows.
.title {
	position: absolute;
	top: 0;
	right: 0;
	left: 0;
	z-index: 1;
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	height: var(--chat--title-height);
	padding: 0 var(--spacing--lg);
	pointer-events: none;
	opacity: 0;
	transition: opacity var(--duration--base) var(--easing--ease-out);

	@media (prefers-reduced-motion: reduce) {
		transition: none;
	}
}

.titleShown {
	opacity: 1;
}

.titleText {
	margin: 0;
}

// The rows of the grid go from the height of the intro to zero, so it folds with no fixed height.
.intro {
	display: grid;
	flex: none;
	grid-template-rows: 1fr;
	transition:
		grid-template-rows var(--duration--base) var(--easing--ease-out),
		opacity var(--duration--snappy) var(--easing--ease-out);

	@media (prefers-reduced-motion: reduce) {
		transition: none;
	}
}

.introHidden {
	grid-template-rows: 0fr;
	opacity: 0;
	visibility: hidden;
	transition:
		grid-template-rows var(--duration--base) var(--easing--ease-out),
		opacity var(--duration--snappy) var(--easing--ease-out),
		visibility 0s var(--duration--base);
}

.introInner {
	min-height: 0;
	overflow: hidden;
	padding: var(--spacing--lg) var(--spacing--lg) 0;
}

// The first step starts the chat, so it needs no space to separate it.
.conversation > :first-child {
	margin-top: 0;
	padding-top: 0;
}

.action {
	align-self: flex-start;
}

// The same space and title as the question and connect steps.
.step {
	@include step.step;
}

.stepTitle {
	@include step.title;
}

.stepAction {
	@include step.action;
}
</style>

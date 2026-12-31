import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import { defineComponent, h } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import { nodeViewEventBus } from '@/app/event-bus';
import { LOCAL_STORAGE_ACTIVATION_FLAG } from '@/app/constants';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import { useUsersStore } from '@n8n/stores/users.store';

import { useForceFirstWorkflowStore } from '@/experiments/forceFirstWorkflow/stores/forceFirstWorkflow.store';
import { AI_NODE_TYPE } from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';
import {
	readDraftId,
	rememberDraftId,
} from '@/experiments/forceFirstWorkflow/workflows/draftWorkflow';
import FirstWorkflowView from './FirstWorkflowView.vue';

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ replace: vi.fn() }),
}));

// The sign-in of the mailbox and of Slack is a popup, so the tests answer it.
const { createAndAuthorize } = vi.hoisted(() => ({ createAndAuthorize: vi.fn() }));
vi.mock('@/features/credentials/composables/useCredentialOAuth', () => ({
	useCredentialOAuth: () => ({
		canOAuthCredentialQuickConnect: () => true,
		createAndAuthorize,
	}),
}));

/** Stands in for the canvas: its buttons report the result of a test run and of a publish. */
const CanvasStub = defineComponent({
	emits: ['tested', 'loaded', 'published'],
	setup(_, { emit }) {
		return () =>
			h('div', [
				h('button', {
					'data-test-id': 'canvas-test-passed',
					onClick: () => emit('tested', true),
				}),
				h('button', {
					'data-test-id': 'canvas-test-failed',
					onClick: () => emit('tested', false, 'The node failed'),
				}),
				h('button', {
					'data-test-id': 'canvas-published',
					onClick: () => emit('published'),
				}),
			]);
	},
});

const renderComponent = createComponentRenderer(FirstWorkflowView, {
	global: {
		stubs: {
			FirstWorkflowCanvas: CanvasStub,
			FirstWorkflowTopBar: true,
			FirstWorkflowFormatPreview: true,
		},
	},
});

interface RenderViewOptions {
	userId?: string;
	/** The personal project of the user, as the projects store has it. */
	personalProjectId?: string;
	/** What the workflow list has for the id that the flow remembers. */
	storedDraft?: Record<string, unknown>;
}

function renderView({ userId, storedDraft, personalProjectId }: RenderViewOptions = {}) {
	const pinia = createTestingPinia();
	if (personalProjectId) {
		useProjectsStore(pinia).personalProject = { id: personalProjectId } as Project;
	}
	if (userId) useUsersStore(pinia).currentUserId = userId;
	if (storedDraft) {
		vi.mocked(useWorkflowsListStore(pinia).fetchWorkflow).mockResolvedValue(
			storedDraft as unknown as Awaited<
				ReturnType<ReturnType<typeof useWorkflowsListStore>['fetchWorkflow']>
			>,
		);
	}
	const workflowsStore = useWorkflowsStore(pinia);
	vi.mocked(workflowsStore.createNewWorkflow).mockResolvedValue({
		id: 'wf-1',
		versionId: 'v1',
	} as Awaited<ReturnType<typeof workflowsStore.createNewWorkflow>>);
	vi.mocked(workflowsStore.updateWorkflow).mockResolvedValue({
		versionId: 'v2',
		nodes: [],
		connections: {},
	} as unknown as Awaited<ReturnType<typeof workflowsStore.updateWorkflow>>);

	return {
		...renderComponent({ pinia }),
		workflowsStore,
		forceFirstWorkflowStore: useForceFirstWorkflowStore(pinia),
	};
}

type View = ReturnType<typeof renderView>;

/** Picks an option. The card shows the answer for a moment, and then the next step comes. */
async function pick({ getByTestId }: View, option: string, nextStep: string) {
	await fireEvent.click(getByTestId(option));
	await waitFor(() => expect(getByTestId(nextStep)).toBeInTheDocument());
}

/** Answers the format. The schedule question has no cadence at first, and the times show after one. */
async function pickFormat(view: View, option: string) {
	await pick(view, option, 'first-workflow-repeat-every-day');
	await pick(view, 'first-workflow-repeat-every-day', 'first-workflow-time-8-0');
}

/** Answers the three questions, and reaches the mailbox step. */
async function answerTheQuestions(view: View) {
	await pickFormat(view, 'first-workflow-option-priority');
	await pick(view, 'first-workflow-time-8-0', 'first-workflow-option-gmail');
	await pick(view, 'first-workflow-option-gmail', 'first-workflow-connect');
}

/** Connects the account that the card asks for, and arrives at the next step. */
async function connect(view: View, nextStep: string) {
	// The chat shows its items one at a time, so the button can come a moment later.
	await fireEvent.click(await view.findByTestId('first-workflow-connect-button'));
	await waitFor(() => expect(view.getByTestId(nextStep)).toBeInTheDocument());
}

/** Connects the mailbox, and arrives at the test step. */
async function reachTheTest(view: View) {
	await answerTheQuestions(view);
	await connect(view, 'first-workflow-test-button');
}

async function runTestWith(view: View, result: 'canvas-test-passed' | 'canvas-test-failed') {
	await fireEvent.click(view.getByTestId('first-workflow-test-button'));
	await fireEvent.click(view.getByTestId(result));
}

/** Tests and publishes the first workflow, and arrives at the page of the live workflow. */
async function reachTheLivePage(view: View) {
	await reachTheTest(view);
	await runTestWith(view, 'canvas-test-passed');
	await fireEvent.click(await view.findByTestId('canvas-published'));
	await waitFor(() => expect(view.getByTestId('first-workflow-published')).toBeInTheDocument());
}

const lastSavedNodeTypes = ({ workflowsStore }: View) =>
	vi
		.mocked(workflowsStore.updateWorkflow)
		.mock.calls.at(-1)?.[1]
		.nodes?.map((node) => node.type);

describe('FirstWorkflowView', () => {
	beforeEach(() => {
		createAndAuthorize.mockReset().mockResolvedValue({ id: 'cred-1', name: 'Account' });
	});

	describe('the workflow of the flow', () => {
		const readyDraft = {
			id: 'wf-old',
			versionId: 'v-old',
			isArchived: false,
			active: false,
			activeVersionId: null,
		};

		beforeEach(() => localStorage.clear());

		it('creates one workflow and remembers it for the user', async () => {
			const view = renderView({ userId: 'user-1' });

			await waitFor(() => expect(readDraftId('user-1')).toBe('wf-1'));
			expect(view.workflowsStore.createNewWorkflow).toHaveBeenCalledTimes(1);
		});

		it('opens the same workflow on the next visit, with the starting content, and makes no other', async () => {
			rememberDraftId('user-1', 'wf-old');
			const view = renderView({ userId: 'user-1', storedDraft: readyDraft });

			await waitFor(() =>
				expect(view.workflowsStore.updateWorkflow).toHaveBeenCalledWith(
					'wf-old',
					expect.objectContaining({
						nodes: [],
						versionId: 'v-old',
						settings: expect.objectContaining({
							timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
						}),
					}),
				),
			);
			expect(view.workflowsStore.createNewWorkflow).not.toHaveBeenCalled();
		});

		it('makes a new workflow when the remembered one is published', async () => {
			rememberDraftId('user-1', 'wf-old');
			const view = renderView({
				userId: 'user-1',
				storedDraft: { ...readyDraft, activeVersionId: 'v9' },
			});

			await waitFor(() => expect(view.workflowsStore.createNewWorkflow).toHaveBeenCalledTimes(1));
			expect(readDraftId('user-1')).toBe('wf-1');
		});

		it('forgets the workflow once the user has published it', async () => {
			const view = renderView({ userId: 'user-1' });
			await waitFor(() => expect(readDraftId('user-1')).toBe('wf-1'));

			await reachTheLivePage(view);

			expect(readDraftId('user-1')).toBeUndefined();
		});
	});

	describe('the questions', () => {
		it('start with the format, and the mailbox connects after the email, the last one', async () => {
			const view = renderView();

			expect(view.getByText('How should your summary look?')).toBeInTheDocument();
			await pickFormat(view, 'first-workflow-option-priority');
			expect(view.getByText('When should it run?')).toBeInTheDocument();
			await pick(view, 'first-workflow-time-8-0', 'first-workflow-option-gmail');

			// The email is last. There is no question about where the digest goes.
			expect(view.getByText('Which email do you use?')).toBeInTheDocument();
			expect(view.queryByTestId('first-workflow-connect')).not.toBeInTheDocument();

			await pick(view, 'first-workflow-option-gmail', 'first-workflow-connect');
		});

		it('do not start with an introduction', () => {
			const view = renderView();

			expect(view.queryByText(/A few quick questions/)).not.toBeInTheDocument();
		});

		it('add the nodes of each answer to the workflow', async () => {
			const view = renderView();

			// The format adds the list of emails, the AI step that writes the digest, and the email.
			await pick(view, 'first-workflow-option-priority', 'first-workflow-repeat-every-day');
			await waitFor(() =>
				expect(lastSavedNodeTypes(view)).toEqual([
					'n8n-nodes-base.set',
					AI_NODE_TYPE,
					'n8n-nodes-base.gmail',
				]),
			);

			// The cadence adds the trigger, before the user picks a time.
			await pick(view, 'first-workflow-repeat-every-day', 'first-workflow-time-8-0');
			await waitFor(() =>
				expect(lastSavedNodeTypes(view)).toEqual([
					'n8n-nodes-base.scheduleTrigger',
					'n8n-nodes-base.set',
					AI_NODE_TYPE,
					'n8n-nodes-base.gmail',
				]),
			);

			// The time adds a node that needs no account for the step that reads the inbox. The nodes
			// then keep their place when the user picks a mailbox.
			await pick(view, 'first-workflow-time-8-0', 'first-workflow-option-gmail');
			await waitFor(() =>
				expect(lastSavedNodeTypes(view)).toEqual([
					'n8n-nodes-base.scheduleTrigger',
					'n8n-nodes-base.code',
					'n8n-nodes-base.set',
					AI_NODE_TYPE,
					'n8n-nodes-base.gmail',
				]),
			);

			// The email gives the step that reads the inbox the node of the mailbox.
			await pick(view, 'first-workflow-option-gmail', 'first-workflow-connect');
			await waitFor(() =>
				expect(lastSavedNodeTypes(view)).toEqual([
					'n8n-nodes-base.scheduleTrigger',
					'n8n-nodes-base.gmail',
					'n8n-nodes-base.set',
					AI_NODE_TYPE,
					'n8n-nodes-base.gmail',
				]),
			);
		});

		it('add no AI step for the bullet list', async () => {
			const view = renderView();

			await pickFormat(view, 'first-workflow-option-bullets');

			await waitFor(() =>
				expect(lastSavedNodeTypes(view)).toEqual([
					'n8n-nodes-base.scheduleTrigger',
					'n8n-nodes-base.set',
					'n8n-nodes-base.gmail',
				]),
			);
		});

		it('show the trigger with the weekdays as soon as the user chooses them', async () => {
			const view = renderView();
			await pick(view, 'first-workflow-option-priority', 'first-workflow-repeat-weekdays');

			await fireEvent.click(view.getByTestId('first-workflow-repeat-weekdays'));

			await waitFor(() =>
				expect(vi.mocked(view.workflowsStore.updateWorkflow).mock.calls.at(-1)?.[1].nodes).toEqual(
					expect.arrayContaining([
						expect.objectContaining({
							type: 'n8n-nodes-base.scheduleTrigger',
							name: expect.stringContaining('Weekdays'),
						}),
					]),
				),
			);
		});

		it('show the canvas next to the questions', async () => {
			const view = renderView();

			await waitFor(() => expect(view.getByTestId('canvas-test-passed')).toBeInTheDocument());
			expect(view.getByTestId('first-workflow-question')).toBeInTheDocument();
		});

		it('lets the user change an answer of an earlier question in the chat', async () => {
			const view = renderView();
			await pickFormat(view, 'first-workflow-option-bullets');

			await fireEvent.click(view.getByTestId('first-workflow-option-priority'));

			await waitFor(() => expect(lastSavedNodeTypes(view)).toContain(AI_NODE_TYPE));
			expect(view.getByTestId('first-workflow-option-priority')).toHaveAttribute(
				'aria-pressed',
				'true',
			);
			expect(view.getByTestId('first-workflow-option-bullets')).toHaveAttribute(
				'aria-pressed',
				'false',
			);
		});

		it('keep the answers in the chat, with the choice highlighted', async () => {
			const view = renderView();
			await answerTheQuestions(view);

			for (const choice of [
				'first-workflow-option-priority',
				'first-workflow-time-8-0',
				'first-workflow-option-gmail',
			]) {
				expect(view.getByTestId(choice)).toHaveAttribute('aria-pressed', 'true');
			}
		});
	});

	describe('the mailbox step', () => {
		it('offers no way to skip the connection', async () => {
			const view = renderView();
			await answerTheQuestions(view);

			expect(view.queryByTestId('first-workflow-connect-skip')).not.toBeInTheDocument();
			expect(view.queryByText('Skip for now')).not.toBeInTheDocument();
		});

		it('connects the mailbox, and records what the user pressed in the chat as their answer', async () => {
			const view = renderView();
			await answerTheQuestions(view);

			await connect(view, 'first-workflow-test-button');

			expect(createAndAuthorize).toHaveBeenCalledWith(
				'gmailOAuth2',
				'n8n-nodes-base.gmail',
				expect.anything(),
			);
			// The connection shows as done in place. The name of the account does not show.
			expect(view.getByTestId('first-workflow-connect-done')).toHaveTextContent('Gmail connected');
			expect(view.getByTestId('first-workflow-connect-done')).not.toHaveTextContent('Account');
			expect(view.queryByTestId('first-workflow-connect-button')).not.toBeInTheDocument();
		});

		it('does not ask for the mailbox again when the user changes an answer after connecting', async () => {
			const view = renderView();
			await reachTheTest(view);

			await fireEvent.click(view.getByTestId('first-workflow-option-gmail'));
			await waitFor(() =>
				expect(view.getByTestId('first-workflow-test-button')).toBeInTheDocument(),
			);

			expect(view.queryByTestId('first-workflow-connect-button')).not.toBeInTheDocument();
			expect(createAndAuthorize).toHaveBeenCalledTimes(1);
		});

		it('ignores a sign-in that finishes after the user changed the email answer', async () => {
			let finishSignIn: (credential: { id: string; name: string }) => void = () => {};
			createAndAuthorize.mockReset().mockReturnValue(
				new Promise((resolve) => {
					finishSignIn = resolve;
				}),
			);
			const view = renderView();
			await answerTheQuestions(view);

			await fireEvent.click(await view.findByTestId('first-workflow-connect-button'));
			await fireEvent.click(view.getByTestId('first-workflow-option-outlook'));
			// The card holds the answer for a moment before the flow takes it.
			await new Promise((resolve) => setTimeout(resolve, 300));
			finishSignIn({ id: 'cred-1', name: 'Account' });
			await flushPromises();

			expect(view.queryByTestId('first-workflow-connect-done')).not.toBeInTheDocument();
			expect(view.queryByTestId('first-workflow-test-button')).not.toBeInTheDocument();
		});

		it('keeps the question of the email in the chat, with the answer chosen', async () => {
			const view = renderView();
			await answerTheQuestions(view);

			expect(view.getByTestId('first-workflow-option-gmail')).toHaveAttribute(
				'aria-pressed',
				'true',
			);
			expect(view.getByTestId('first-workflow-connect')).toBeInTheDocument();
		});
	});

	describe('the test step', () => {
		it('offers to test, and not yet to publish', async () => {
			const view = renderView();
			await reachTheTest(view);

			expect(view.getByTestId('first-workflow-test-button')).toHaveTextContent('Test workflow');
			expect(view.queryByTestId('first-workflow-edit')).not.toBeInTheDocument();
			expect(view.queryByTestId('first-workflow-publish')).not.toBeInTheDocument();
		});

		it('offers Publish as a step of its own after a passed test, and no second test', async () => {
			const view = renderView();
			await reachTheTest(view);

			await runTestWith(view, 'canvas-test-passed');

			await waitFor(() => expect(view.getByTestId('first-workflow-publish')).toBeInTheDocument());
			expect(view.getByTestId('first-workflow-publish')).toHaveTextContent('Publish');
			expect(view.getByTestId('first-workflow-publish-step')).toContainElement(
				view.getByTestId('first-workflow-publish'),
			);
			expect(view.queryByTestId('first-workflow-test-button')).not.toBeInTheDocument();
			// The Test step stays, with its button as the status.
			expect(view.getByTestId('first-workflow-tested')).toHaveTextContent('Tested');
			expect(view.getByTestId('first-workflow-tested')).toBeDisabled();
		});

		it('offers no action after a failed test, and tests again when the user changes an answer', async () => {
			const view = renderView();
			await reachTheTest(view);

			await runTestWith(view, 'canvas-test-failed');

			await waitFor(() =>
				expect(view.queryByTestId('first-workflow-test-button')).not.toBeInTheDocument(),
			);
			expect(view.queryByTestId('first-workflow-publish')).not.toBeInTheDocument();
			// The error shows in the Test step, not as a chat message.
			expect(view.getByTestId('first-workflow-test-error')).toBeInTheDocument();

			await fireEvent.click(view.getByTestId('first-workflow-option-gmail'));
			await waitFor(() =>
				expect(view.getByTestId('first-workflow-test-button')).toBeInTheDocument(),
			);
		});

		it('runs the publish of the canvas', async () => {
			const emit = vi.spyOn(nodeViewEventBus, 'emit');
			const view = renderView();
			await reachTheTest(view);
			await runTestWith(view, 'canvas-test-passed');

			await fireEvent.click(await view.findByTestId('first-workflow-publish'));

			expect(emit).toHaveBeenCalledWith('publishWorkflow');
		});

		it('asks for a new test when the user changes an answer after a passed test', async () => {
			const view = renderView();
			await reachTheTest(view);
			await runTestWith(view, 'canvas-test-passed');
			await view.findByTestId('first-workflow-publish');

			await fireEvent.click(view.getByTestId('first-workflow-option-gmail'));

			// The mailbox is connected already, so the test comes next.
			await waitFor(() =>
				expect(view.getByTestId('first-workflow-test-button')).toBeInTheDocument(),
			);
			expect(view.queryByTestId('first-workflow-publish')).not.toBeInTheDocument();
		});
	});

	describe('adding Slack after the workflow is live', () => {
		it('completes the experiment at the first publish', async () => {
			const view = renderView();
			await reachTheLivePage(view);

			expect(view.getByText('Your first workflow is live!')).toBeInTheDocument();
			expect(view.forceFirstWorkflowStore.complete).toHaveBeenCalledTimes(1);
		});

		it('adds the Slack node and asks to connect Slack', async () => {
			const view = renderView();
			await reachTheLivePage(view);

			await fireEvent.click(view.getByTestId('first-workflow-add-slack'));

			await waitFor(() =>
				expect(view.getByTestId('first-workflow-connect-button')).toHaveTextContent(
					'Connect with Slack',
				),
			);
			await waitFor(() => expect(lastSavedNodeTypes(view)).toContain('n8n-nodes-base.slack'));
		});

		it('tests the workflow and offers to publish the update after Slack is connected', async () => {
			const view = renderView();
			await reachTheLivePage(view);
			await fireEvent.click(view.getByTestId('first-workflow-add-slack'));
			await view.findByTestId('first-workflow-connect-button');

			await connect(view, 'first-workflow-test-button');

			await waitFor(() =>
				expect(view.getByTestId('first-workflow-test-button')).toBeInTheDocument(),
			);
			await runTestWith(view, 'canvas-test-passed');
			expect((await view.findByTestId('first-workflow-publish')).textContent).toContain(
				'Publish update',
			);
		});

		it('asks nothing about where the digest goes, and says where to find it', async () => {
			const view = renderView();
			await reachTheLivePage(view);
			await fireEvent.click(view.getByTestId('first-workflow-add-slack'));
			await view.findByTestId('first-workflow-connect-button');

			await connect(view, 'first-workflow-test-button');

			expect(view.getByTestId('first-workflow-slack-note')).toHaveTextContent(
				'Slack does not notify you of messages to yourself',
			);
			expect(view.queryByTestId('first-workflow-slack-kind')).not.toBeInTheDocument();
			expect(view.queryByTestId('first-workflow-channel')).not.toBeInTheDocument();
		});

		it('reads Slack and sends the digest to the user in Slack', async () => {
			const view = renderView();
			await reachTheLivePage(view);
			await fireEvent.click(view.getByTestId('first-workflow-add-slack'));

			await waitFor(() =>
				expect(lastSavedNodeTypes(view)).toEqual(
					expect.arrayContaining(['n8n-nodes-base.httpRequest', 'n8n-nodes-base.slack']),
				),
			);
		});

		it('shows that the digest goes to Slack after the update, and does not complete again', async () => {
			const view = renderView();
			await reachTheLivePage(view);
			await fireEvent.click(view.getByTestId('first-workflow-add-slack'));
			await view.findByTestId('first-workflow-connect-button');
			await connect(view, 'first-workflow-test-button');
			await waitFor(() =>
				expect(view.getByTestId('first-workflow-test-button')).toBeInTheDocument(),
			);
			await runTestWith(view, 'canvas-test-passed');

			await fireEvent.click(await view.findByTestId('canvas-published'));

			await waitFor(() =>
				expect(view.getByText('Your digest now includes Slack')).toBeInTheDocument(),
			);
			expect(view.queryByTestId('first-workflow-add-slack')).not.toBeInTheDocument();
			expect(view.forceFirstWorkflowStore.complete).toHaveBeenCalledTimes(1);
		});

		it('goes back to the page of the live workflow, and takes the Slack node out', async () => {
			const view = renderView();
			await reachTheLivePage(view);
			await fireEvent.click(view.getByTestId('first-workflow-add-slack'));
			await view.findByTestId('first-workflow-connect-button');

			await fireEvent.click(await view.findByTestId('first-workflow-back'));

			await waitFor(() => expect(view.getByTestId('first-workflow-published')).toBeInTheDocument());
			expect(view.getByTestId('first-workflow-add-slack')).toBeInTheDocument();
			await waitFor(() => expect(lastSavedNodeTypes(view)).not.toContain('n8n-nodes-base.slack'));
		});

		it('waits for the save of the Slack nodes before it runs the test, and keeps the user on the step, when the user adds Slack again', async () => {
			const view = renderView();
			await reachTheLivePage(view);
			await fireEvent.click(view.getByTestId('first-workflow-add-slack'));
			await view.findByTestId('first-workflow-connect-button');
			await connect(view, 'first-workflow-test-button');
			await fireEvent.click(await view.findByTestId('first-workflow-back'));
			await view.findByTestId('first-workflow-add-slack');
			await flushPromises();

			// The save of the Slack nodes is still running when the user presses Test.
			const updateWorkflow = vi.mocked(view.workflowsStore.updateWorkflow);
			let finishSave = () => {};
			updateWorkflow.mockImplementationOnce(
				async () =>
					await new Promise((resolve) => {
						finishSave = () =>
							resolve({ versionId: 'v3', nodes: [], connections: {} } as unknown as Awaited<
								ReturnType<typeof updateWorkflow>
							>);
					}),
			);
			await fireEvent.click(view.getByTestId('first-workflow-add-slack'));
			await fireEvent.click(await view.findByTestId('first-workflow-test-button'));
			await fireEvent.click(view.getByTestId('canvas-test-passed'));

			expect(view.queryByTestId('first-workflow-publish')).not.toBeInTheDocument();
			// The test starts when the save is done, so the user cannot leave the step before that.
			expect(view.getByTestId('first-workflow-back')).toBeDisabled();
			await fireEvent.click(view.getByTestId('first-workflow-back'));
			expect(view.queryByTestId('first-workflow-published')).not.toBeInTheDocument();

			finishSave();
			await flushPromises();
			await fireEvent.click(view.getByTestId('canvas-test-passed'));

			await waitFor(() => expect(view.getByTestId('first-workflow-publish')).toBeInTheDocument());
		});
	});

	describe('the project of the draft', () => {
		it('makes the draft in the personal project, not in the project that the user opened last', async () => {
			const view = renderView({ personalProjectId: 'personal-1' });

			await waitFor(() =>
				expect(view.workflowsStore.createNewWorkflow).toHaveBeenCalledWith(
					expect.objectContaining({
						projectId: 'personal-1',
						settings: expect.objectContaining({
							timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
						}),
					}),
				),
			);
		});
	});

	describe('the activation modal of the editor', () => {
		beforeEach(() => localStorage.clear());

		it('is marked as seen while the flow is open, and the flag is removed when the flow closes', async () => {
			const view = renderView();

			await waitFor(() => expect(localStorage.getItem(LOCAL_STORAGE_ACTIVATION_FLAG)).toBe('true'));
			view.unmount();

			expect(localStorage.getItem(LOCAL_STORAGE_ACTIVATION_FLAG)).toBeNull();
		});

		it('gets the value of the user back when the flow closes', async () => {
			localStorage.setItem(LOCAL_STORAGE_ACTIVATION_FLAG, 'false');
			const view = renderView();

			await waitFor(() => expect(localStorage.getItem(LOCAL_STORAGE_ACTIVATION_FLAG)).toBe('true'));
			view.unmount();

			expect(localStorage.getItem(LOCAL_STORAGE_ACTIVATION_FLAG)).toBe('false');
		});
	});

	describe('the keys of the canvas', () => {
		it('leave the number keys to the chat', () => {
			const view = renderView();

			expect(view.getByTestId('first-workflow-chat')).toHaveClass('ignore-key-press-canvas');
		});
	});

	describe('when the workflow cannot be saved', () => {
		/** Connects the mailbox while the next save fails, and then presses Test. */
		async function pressTestAfterFailedSave(view: View, saveWorksAgain: boolean) {
			await answerTheQuestions(view);
			const updateWorkflow = vi.mocked(view.workflowsStore.updateWorkflow);
			updateWorkflow.mockRejectedValueOnce(new Error('offline'));
			await connect(view, 'first-workflow-test-button');
			if (!saveWorksAgain) updateWorkflow.mockRejectedValue(new Error('offline'));
			const savesBefore = updateWorkflow.mock.calls.length;

			await fireEvent.click(view.getByTestId('first-workflow-test-button'));

			await waitFor(() => expect(updateWorkflow.mock.calls.length).toBe(savesBefore + 1));
			await flushPromises();
			// The canvas reports a result only when the flow started a test.
			await fireEvent.click(view.getByTestId('canvas-test-passed'));
		}

		it('saves again when the user presses Test, and then runs the test', async () => {
			const view = renderView();

			await pressTestAfterFailedSave(view, true);

			await waitFor(() => expect(view.getByTestId('first-workflow-publish')).toBeInTheDocument());
		});

		it('does not run the test while the save keeps failing', async () => {
			const view = renderView();

			await pressTestAfterFailedSave(view, false);

			expect(view.queryByTestId('first-workflow-publish')).not.toBeInTheDocument();
			expect(view.getByTestId('first-workflow-test-button')).toBeInTheDocument();
		});
	});

	describe('the test step of the funnel', () => {
		it('counts once for the first workflow, and not again for a test after Slack is added', async () => {
			const view = renderView();
			await reachTheLivePage(view);
			await fireEvent.click(view.getByTestId('first-workflow-add-slack'));
			await connect(view, 'first-workflow-test-button');
			await waitFor(() =>
				expect(view.getByTestId('first-workflow-test-button')).toBeInTheDocument(),
			);

			await runTestWith(view, 'canvas-test-passed');

			const testSteps = vi
				.mocked(view.forceFirstWorkflowStore.trackStepCompleted)
				.mock.calls.filter(([step]) => step === 'test');
			expect(testSteps).toHaveLength(1);
		});
	});
});

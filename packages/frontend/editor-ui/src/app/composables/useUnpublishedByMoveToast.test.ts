import { defineComponent, isVNode, type VNode } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { FolderTransferResult, PolicyViolation } from '@n8n/api-types';
import userEvent from '@testing-library/user-event';
import { VIEWS } from '@n8n/frontend-constants/views';
import { createComponentRenderer } from '@/__tests__/render';
import { SUBMIT_FOR_REVIEW_ROUTE_ACTION } from '@/features/workflow-reviews/constants';
import { useUnpublishedByMoveToast } from './useUnpublishedByMoveToast';

const showMessageSpy = vi.hoisted(() => vi.fn());
const routerPushSpy = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: showMessageSpy }),
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({ push: routerPushSpy, resolve: () => ({ href: '/workflow/w1' }) }),
}));

const slackViolation: PolicyViolation = {
	kind: 'node-type-unavailable',
	checkId: 'node-type-availability',
	message: 'Node type "n8n-nodes-base.slack" is blocked by an instance policy',
	subject: 'n8n-nodes-base.slack',
	subjectType: 'nodeType',
	scope: 'instance',
};

const myWorkflow = { id: 'w1', name: 'My workflow' };

const renderComponent = createComponentRenderer(
	defineComponent<{ vnode: VNode }>({
		props: { vnode: { type: Object, required: true } },
		setup: (props) => () => props.vnode,
	}),
);

function shownMessage(): VNode {
	const [{ message }] = showMessageSpy.mock.lastCall as [{ message: unknown }];
	if (!isVNode(message)) throw new Error('Expected the toast message to be a VNode');
	return message;
}

describe('useUnpublishedByMoveToast', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia());
	});

	describe('showForWorkflow', () => {
		it('should not show a toast when the workflow kept its state', () => {
			useUnpublishedByMoveToast().showForWorkflow(undefined, myWorkflow, 'Team A');

			expect(showMessageSpy).not.toHaveBeenCalled();
		});

		it('should name the workflow and the reason when its republish failed', () => {
			useUnpublishedByMoveToast().showForWorkflow(
				{ error: { name: 'WorkflowActivationError', message: 'Invalid credentials' } },
				myWorkflow,
				'Team A',
			);

			expect(showMessageSpy).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'warning', duration: 0, title: 'Workflow unpublished' }),
			);
			const { container } = renderComponent({ props: { vnode: shownMessage() } });
			expect(container).toHaveTextContent(
				"n8n couldn't republish 'My workflow' after the move, so it's now unpublished. Reason: Invalid credentials",
			);
		});

		it('should show a persistent warning naming the workflow, the project and the violations', () => {
			useUnpublishedByMoveToast().showForWorkflow(
				{ unpublishReasons: [slackViolation] },
				myWorkflow,
				'Team A',
			);

			expect(showMessageSpy).toHaveBeenCalledTimes(1);
			expect(showMessageSpy).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'warning', duration: 0, title: 'Workflow unpublished' }),
			);
			const { container } = renderComponent({ props: { vnode: shownMessage() } });

			expect(container).toHaveTextContent(
				"Team A doesn't allow publishing 'My workflow', so the move unpublished it.",
			);
			expect(container.querySelectorAll('[data-test-id="policy-violation"]')).toHaveLength(1);
			expect(container).toHaveTextContent('n8n-nodes-base.slack');
		});

		it('should replace the warning with one success toast that links to a review request', async () => {
			const replacesMoveToast = useUnpublishedByMoveToast().showForWorkflow(
				{ reviewRequired: true },
				{ id: 'w1', name: '<b>{link}</b>' },
				'Team A',
			);

			expect(replacesMoveToast).toBe(true);
			expect(showMessageSpy).toHaveBeenCalledTimes(1);
			const [{ type, title, onClick }] = showMessageSpy.mock.lastCall as [
				{ type: string; title: string; onClick: (event: MouseEvent) => void },
			];
			expect({ type, title }).toEqual({ type: 'success', title: 'Workflow moved to Team A' });
			const { container, getByRole, getByText } = renderComponent({
				props: { vnode: shownMessage() },
			});
			expect(container).toHaveTextContent(
				'<b>{link}</b> is unpublished until you request a review',
			);
			expect(container.querySelector('b')).toBeNull();

			getByRole('link', { name: 'request a review' }).addEventListener('click', onClick);
			await userEvent.click(getByText('request a review'));
			expect(routerPushSpy).toHaveBeenCalledWith({
				name: VIEWS.WORKFLOW,
				params: { workflowId: 'w1' },
				query: { action: SUBMIT_FOR_REVIEW_ROUTE_ACTION },
			});
		});

		it('should render the workflow name as text, not markup', () => {
			useUnpublishedByMoveToast().showForWorkflow(
				{ unpublishReasons: [slackViolation] },
				{ id: 'w1', name: '<b>x</b>' },
				'Team A',
			);

			const { container } = renderComponent({ props: { vnode: shownMessage() } });

			expect(container.querySelector('b')).toBeNull();
			expect(container).toHaveTextContent('<b>x</b>');
		});
	});

	describe('showForFolder', () => {
		const result: FolderTransferResult = {
			unpublishedWorkflows: [
				{ id: 'w1', name: 'First', unpublishReasons: [slackViolation] },
				{ id: 'w2', name: 'Second', unpublishReasons: [slackViolation] },
			],
		};

		it.each([
			['no result', undefined],
			['no unpublished workflows', { unpublishedWorkflows: [] }],
		])('should not show a toast for %s', (_label, folderResult) => {
			useUnpublishedByMoveToast().showForFolder(folderResult, 'Team A');

			expect(showMessageSpy).not.toHaveBeenCalled();
		});

		it('should show a persistent warning listing every unpublished workflow and the project', () => {
			useUnpublishedByMoveToast().showForFolder(result, 'Team A');

			expect(showMessageSpy).toHaveBeenCalledTimes(1);
			expect(showMessageSpy).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'warning', duration: 0, title: 'Workflows unpublished' }),
			);
			const { container } = renderComponent({ props: { vnode: shownMessage() } });

			expect(container).toHaveTextContent(
				"Team A doesn't allow publishing these workflows, so the move unpublished them: 'First', 'Second'.",
			);
		});

		it('should list the policy refusals and the failed republishes apart', () => {
			useUnpublishedByMoveToast().showForFolder(
				{
					unpublishedWorkflows: [
						{ id: 'w1', name: 'First', unpublishReasons: [slackViolation] },
						{ id: 'w2', name: 'Second', error: { name: 'Error', message: 'boom' } },
					],
				},
				'Team A',
			);

			const { container } = renderComponent({ props: { vnode: shownMessage() } });

			expect(container).toHaveTextContent(
				"Team A doesn't allow publishing these workflows, so the move unpublished them: 'First'.",
			);
			expect(container).toHaveTextContent(
				"n8n couldn't republish these workflows after the move, so they're now unpublished:",
			);
			expect(container.querySelector('[data-test-id="republish-failure"]')).toHaveTextContent(
				"'Second': boom",
			);
		});

		it('should count the review unpublishes in one success toast', () => {
			const replacesMoveToast = useUnpublishedByMoveToast().showForFolder(
				{
					unpublishedWorkflows: [
						{ id: 'w1', name: 'First', reviewRequired: true },
						{ id: 'w2', name: 'Second', reviewRequired: true },
					],
				},
				'Team A',
			);

			expect(replacesMoveToast).toBe(true);
			expect(showMessageSpy).toHaveBeenCalledTimes(1);
			expect(showMessageSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'success',
					title: 'Folder moved to Team A',
					message: '2 workflows are unpublished until you request a review',
				}),
			);
		});

		it('should keep the policy warning for the policy unpublishes only', () => {
			useUnpublishedByMoveToast().showForFolder(
				{
					unpublishedWorkflows: [
						{ id: 'w1', name: 'First', unpublishReasons: [slackViolation] },
						{ id: 'w2', name: 'Second', reviewRequired: true },
					],
				},
				'Team A',
			);

			expect(showMessageSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'success',
					message: '1 workflow is unpublished until you request a review',
				}),
			);
			expect(showMessageSpy).toHaveBeenLastCalledWith(
				expect.objectContaining({ type: 'warning', title: 'Workflows unpublished' }),
			);
			const { container } = renderComponent({ props: { vnode: shownMessage() } });
			expect(container).toHaveTextContent(
				"Team A doesn't allow publishing these workflows, so the move unpublished them: 'First'.",
			);
			expect(container).not.toHaveTextContent('Second');
		});

		it('should list each blocked type once, however many workflows use it', () => {
			useUnpublishedByMoveToast().showForFolder(result, 'Team A');

			const { container } = renderComponent({ props: { vnode: shownMessage() } });

			expect(container.querySelectorAll('[data-test-id="policy-violation"]')).toHaveLength(1);
			expect(container).toHaveTextContent('n8n-nodes-base.slack');
		});

		it('should give the reason for each workflow whose republish failed', () => {
			useUnpublishedByMoveToast().showForFolder(
				{
					unpublishedWorkflows: [
						{ id: 'w1', name: 'First', error: { name: 'Error', message: 'boom' } },
						{ id: 'w2', name: 'Second', error: { name: 'Error', message: 'bad credentials' } },
					],
				},
				'Team A',
			);

			const { container } = renderComponent({ props: { vnode: shownMessage() } });

			expect(
				Array.from(container.querySelectorAll('[data-test-id="republish-failure"]')).map(
					(item) => item.textContent,
				),
			).toEqual(["'First': boom", "'Second': bad credentials"]);
			expect(container.querySelectorAll('[data-test-id="policy-violation"]')).toHaveLength(0);
		});

		it('should render workflow names as text, not markup', () => {
			useUnpublishedByMoveToast().showForFolder(
				{
					unpublishedWorkflows: [
						{ id: 'w1', name: '<b>x</b>', unpublishReasons: [slackViolation] },
					],
				},
				'Team A',
			);

			const { container } = renderComponent({ props: { vnode: shownMessage() } });

			expect(container.querySelector('b')).toBeNull();
			expect(container).toHaveTextContent("'<b>x</b>'");
		});
	});
});

import type { SerializedCursor } from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { DateTime } from 'luxon';
import { createRouter, createWebHistory } from 'vue-router';
import type { ExecutionStatus } from 'n8n-workflow';
import { nextTick } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import type {
	ExecutionSummaryWithScopes,
	IExecutionsListResponse,
} from '@/features/execution/executions/executions.types';
import { EnterpriseEditionFeature, MODAL_CONFIRM } from '@/app/constants';
import { STORES } from '@n8n/stores';
import { VIEWS } from '@n8n/frontend-constants/views';
import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import WorkflowExecutionsMenu from './WorkflowExecutionsMenu.vue';

const trackMock = vi.hoisted(() => vi.fn());
const { confirmMock, previewLoadMock, previewDisposeMock } = vi.hoisted(() => ({
	confirmMock: vi.fn(),
	previewLoadMock: vi.fn(),
	previewDisposeMock: vi.fn(),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: confirmMock }),
}));

// The preview loads real stores and a canvas. Keep its lifecycle observable only.
vi.mock('@/features/execution/executions/composables/useExecutionPreviewDocument', async () => {
	const { ref, shallowRef } = await import('vue');
	return {
		useExecutionPreviewDocument: vi.fn(() => ({
			documentStore: shallowRef(null),
			execution: shallowRef(null),
			isLoading: ref(false),
			loadError: ref(null),
			isProductionExecutionPreview: ref(false),
			load: previewLoadMock,
			dispose: previewDisposeMock,
		})),
	};
});

vi.mock('@/app/views/NodeView.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/features/execution/logs/components/LogsPanel.vue', () => ({
	default: { template: '<div />' },
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal()),
	makeRestApiRequest: vi.fn(),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

const intersectionObservers: Array<{
	callback: IntersectionObserverCallback;
	targets: Element[];
}> = [];

class IntersectionObserverMock {
	private readonly entry: (typeof intersectionObservers)[number];

	constructor(callback: IntersectionObserverCallback) {
		this.entry = { callback, targets: [] };
		intersectionObservers.push(this.entry);
	}

	observe(target: Element) {
		this.entry.targets.push(target);
	}

	unobserve() {}

	disconnect() {
		this.entry.targets = [];
	}
}

function scrollIntoView(element: Element) {
	for (const observer of intersectionObservers) {
		if (!observer.targets.includes(element)) continue;
		observer.callback(
			[{ isIntersecting: true, target: element } as unknown as IntersectionObserverEntry],
			{} as IntersectionObserver,
		);
	}
}

const cursor = (value: string) => value as SerializedCursor;

function execution(
	id: string,
	status: ExecutionStatus,
	overrides: Partial<ExecutionSummaryWithScopes> = {},
): ExecutionSummaryWithScopes {
	const startedAt = new Date(Date.UTC(2024, 0, 1, 10, Number(id), 0));
	return {
		id,
		status,
		workflowId: 'wf-1',
		mode: 'manual',
		createdAt: startedAt,
		startedAt,
		stoppedAt: status === 'running' ? undefined : new Date(startedAt.getTime() + 2000),
		finished: status === 'success',
		...overrides,
	} as ExecutionSummaryWithScopes;
}

function page(
	results: ExecutionSummaryWithScopes[],
	nextCursor: SerializedCursor | null = null,
): IExecutionsListResponse {
	return {
		results,
		nextCursor,
		count: results.length,
		estimated: false,
		concurrentExecutionsCount: 0,
	};
}

function requests() {
	return vi
		.mocked(makeRestApiRequest)
		.mock.calls.map(([, , , body]) => body as { filter: { status?: string[] }; cursor?: string });
}

const router = createRouter({
	history: createWebHistory(),
	routes: [
		{ path: '/', name: 'home', component: { template: '<div />' } },
		...[VIEWS.EXECUTION_PREVIEW, VIEWS.EXECUTION_DEBUG, VIEWS.WORKFLOW_HISTORY].map((name) => ({
			path: `/${name}/:workflowId/:executionId?/:versionId?`,
			name,
			component: { template: '<div />' },
		})),
	],
});

const renderComponent = createComponentRenderer(WorkflowExecutionsMenu, {
	global: { plugins: [router] },
	props: {
		workflowId: 'wf-1',
		workflowPermissions: { execute: true, update: true },
		executionPermissions: { delete: true },
	},
});

async function openMenu() {
	await userEvent.click(await screen.findByTestId('workflow-executions-menu-button'));
	return await screen.findByTestId('workflow-executions-menu');
}

describe('WorkflowExecutionsMenu', () => {
	beforeEach(() => {
		createTestingPinia({ stubActions: false });
		vi.mocked(makeRestApiRequest).mockReset();
		trackMock.mockReset();
		intersectionObservers.length = 0;
		vi.stubGlobal('IntersectionObserver', IntersectionObserverMock);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('hides the button when the workflow has no executions', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue(page([]));
		renderComponent();

		await waitFor(() => expect(makeRestApiRequest).toHaveBeenCalled());
		expect(screen.queryByTestId('workflow-executions-menu-button')).not.toBeInTheDocument();
	});

	it('shows the button after a refresh on window focus finds an execution', async () => {
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(page([]))
			.mockResolvedValueOnce(page([execution('1', 'success')]));
		renderComponent();
		await waitFor(() => expect(makeRestApiRequest).toHaveBeenCalledTimes(1));

		window.dispatchEvent(new Event('focus'));

		expect(await screen.findByTestId('workflow-executions-menu-button')).toBeInTheDocument();
	});

	it('refreshes the list when a run of the workflow starts or ends in the editor', async () => {
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(page([]))
			.mockResolvedValueOnce(page([execution('1', 'running')]))
			.mockResolvedValue(page([execution('1', 'success')]));
		renderComponent();
		await waitFor(() => expect(makeRestApiRequest).toHaveBeenCalledTimes(1));
		const executionState = useWorkflowExecutionStateStore(createWorkflowDocumentId('wf-1'));

		executionState.setActiveExecutionId(null);
		await nextTick();
		expect(makeRestApiRequest).toHaveBeenCalledTimes(1);

		executionState.setActiveExecutionId('1');
		expect(await screen.findByTestId('workflow-executions-menu-button')).toBeInTheDocument();

		executionState.setActiveExecutionId(undefined);
		await waitFor(() => expect(makeRestApiRequest).toHaveBeenCalledTimes(3));
	});

	it('renders the status, time and run time of each execution', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue(
			page([execution('2', 'running'), execution('1', 'success')]),
		);
		renderComponent();
		const menu = await openMenu();

		const rows = within(menu).getAllByTestId('workflow-executions-menu-item');
		expect(rows).toHaveLength(2);

		const statuses = within(menu).getAllByTestId('workflow-executions-menu-item-status');
		expect(statuses.map((s) => s.getAttribute('data-test-execution-status'))).toEqual([
			'running',
			'success',
		]);
		expect(within(rows[1]).getByRole('img', { name: 'Succeeded' })).toBeInTheDocument();

		const times = within(menu).getAllByTestId('workflow-executions-menu-item-time');
		expect(times[1]).toHaveTextContent(/Jan 1/);

		const runTimes = within(menu).getAllByTestId('workflow-executions-menu-item-run-time');
		expect(runTimes[0].textContent?.trim()).not.toBe('');
		expect(runTimes[1]).toHaveTextContent('2s');
	});

	it('puts running and waiting executions at the top', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue(
			page([execution('4', 'success'), execution('3', 'running'), execution('1', 'waiting')]),
		);
		renderComponent();
		const menu = await openMenu();

		const statuses = within(menu).getAllByTestId('workflow-executions-menu-item-status');
		expect(statuses.map((s) => s.getAttribute('data-test-execution-status'))).toEqual([
			'running',
			'waiting',
			'success',
		]);
	});

	it('shows the rerun control only for retriable executions', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue(
			page([
				execution('3', 'error'),
				execution('2', 'error', { retrySuccessId: '9' }),
				execution('1', 'success'),
			]),
		);
		renderComponent();
		const menu = await openMenu();

		const rows = within(menu).getAllByTestId('workflow-executions-menu-item');
		expect(
			rows.map((row) => within(row).queryByTestId('workflow-executions-menu-retry') !== null),
		).toEqual([true, false, false]);
	});

	it('lets keyboard users tab to the rerun control and open it with Enter', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue(page([execution('1', 'error')]));
		renderComponent();
		const menu = await openMenu();
		const retry = within(menu).getByTestId('workflow-executions-menu-retry');

		within(menu).getByRole('textbox').focus();
		await userEvent.tab();
		expect(retry).toHaveFocus();
		expect(screen.getByTestId('workflow-executions-menu')).toBeInTheDocument();

		await userEvent.keyboard('{Enter}');
		expect(await screen.findByText('Retry with current version')).toBeInTheDocument();
	});

	it('explains the disabled retry control to keyboard users', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue(page([execution('1', 'error')]));
		renderComponent({ props: { workflowPermissions: { execute: false } } });
		const menu = await openMenu();

		const retry = within(menu).getByRole('button', { name: 'Retry execution' });
		within(menu).getByRole('textbox').focus();
		await userEvent.tab();

		expect(retry).toHaveFocus();
		expect(retry).toHaveAttribute('aria-disabled', 'true');
		expect(retry).toHaveAccessibleDescription("You don't have permission to retry this execution");
		await userEvent.keyboard('{Enter}');
		expect(screen.queryByText('Retry with current version')).not.toBeInTheDocument();
		expect(screen.queryByTestId('execution-preview-dialog')).not.toBeInTheDocument();
	});

	it('loads the next page when the user scrolls to the end of the list', async () => {
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(page([execution('2', 'success')], cursor('second')))
			.mockResolvedValueOnce(page([execution('2', 'success')], cursor('second')))
			.mockResolvedValueOnce(page([execution('1', 'success')]));
		renderComponent();
		const menu = await openMenu();
		await waitFor(() => expect(makeRestApiRequest).toHaveBeenCalledTimes(2));

		const showMore = within(menu).getByTestId('workflow-executions-menu-show-more');
		scrollIntoView(within(showMore).getByText('Show more'));

		await waitFor(() =>
			expect(within(menu).getAllByTestId('workflow-executions-menu-item')).toHaveLength(2),
		);
		expect(requests()[2]).toEqual(expect.objectContaining({ cursor: 'second' }));
		expect(
			within(menu).queryByTestId('workflow-executions-menu-show-more'),
		).not.toBeInTheDocument();
	});

	it('loads the next page when the user selects "Show more"', async () => {
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(page([execution('2', 'success')], cursor('second')))
			.mockResolvedValueOnce(page([execution('2', 'success')], cursor('second')))
			.mockResolvedValueOnce(page([execution('1', 'success')]));
		renderComponent();
		const menu = await openMenu();
		await waitFor(() => expect(makeRestApiRequest).toHaveBeenCalledTimes(2));

		await userEvent.click(within(menu).getByTestId('workflow-executions-menu-show-more'));

		await waitFor(() =>
			expect(within(menu).getAllByTestId('workflow-executions-menu-item')).toHaveLength(2),
		);
		expect(screen.getByTestId('workflow-executions-menu')).toBeInTheDocument();
	});

	it('filters by the matching statuses once the user stops typing', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue(page([execution('1', 'error')]));
		renderComponent();
		const menu = await openMenu();
		const requestsBeforeSearch = requests().length;

		await userEvent.type(within(menu).getByRole('textbox'), 'err');
		expect(
			requests()
				.slice(requestsBeforeSearch)
				.some((r) => r.filter.status),
		).toBe(false);

		await waitFor(() =>
			expect(requests().filter((r) => r.filter.status)).toEqual([
				expect.objectContaining({
					filter: { workflowId: 'wf-1', status: ['error', 'crashed'] },
				}),
			]),
		);
	});

	describe('search by date', () => {
		const now = DateTime.local(2026, 1, 15, 12);
		const day = (year: number, month: number, d: number) => {
			const date = DateTime.local(year, month, d);
			return {
				startedAfter: date.startOf('day').toISO(),
				startedBefore: date.endOf('day').toISO(),
			};
		};
		const month = (year: number, m: number) => {
			const date = DateTime.local(year, m, 1);
			return {
				startedAfter: date.startOf('month').toISO(),
				startedBefore: date.endOf('month').toISO(),
			};
		};

		beforeEach(() => {
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(now.toJSDate());
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it.each([
			['Jan 5, 2024', day(2024, 1, 5)],
			['5 jan 2024', day(2024, 1, 5)],
			['2024-01-05', day(2024, 1, 5)],
			['Jan 5', day(2026, 1, 5)],
			['Dec 2', day(2025, 12, 2)],
			['Feb 29', day(2024, 2, 29)],
			['Dec', month(2025, 12)],
			['dece', month(2025, 12)],
			['Jan', month(2026, 1)],
			['Dec 2024', month(2024, 12)],
			['today', day(2026, 1, 15)],
			['Yesterday', day(2026, 1, 14)],
		])('filters by the date range of "%s"', async (term, range) => {
			vi.mocked(makeRestApiRequest).mockResolvedValue(page([execution('1', 'error')]));
			renderComponent();
			const menu = await openMenu();

			await userEvent.type(within(menu).getByRole('textbox'), term);

			await waitFor(() =>
				expect(requests().at(-1)?.filter).toEqual({ workflowId: 'wf-1', ...range }),
			);
		});

		it.each([
			['error dec', { status: ['error', 'crashed'], ...month(2025, 12) }],
			['dec 2 succ', { status: ['success'], ...day(2025, 12, 2) }],
			['running today', { status: ['running'], ...day(2026, 1, 15) }],
		])('filters by status and date for "%s"', async (term, filter) => {
			vi.mocked(makeRestApiRequest).mockResolvedValue(page([execution('1', 'error')]));
			renderComponent();
			const menu = await openMenu();

			await userEvent.type(within(menu).getByRole('textbox'), term);

			await waitFor(() =>
				expect(requests().at(-1)?.filter).toEqual({ workflowId: 'wf-1', ...filter }),
			);
		});

		it('shows the empty text when a word matches neither a status nor a date', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValue(page([execution('1', 'error')]));
			renderComponent();
			const menu = await openMenu();

			await userEvent.type(within(menu).getByRole('textbox'), 'error zzz');

			expect(await within(menu).findByText('No executions found')).toBeInTheDocument();
			expect(requests().some((r) => r.filter.status)).toBe(false);
		});
	});

	it('shows the empty text when the search matches no status', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue(page([execution('1', 'error')]));
		renderComponent();
		const menu = await openMenu();

		await userEvent.type(within(menu).getByRole('textbox'), 'zzz');

		expect(await within(menu).findByText('No executions found')).toBeInTheDocument();
		expect(requests().some((r) => r.filter.status)).toBe(false);
	});

	it('tracks the open with the loaded execution count', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValue(
			page([execution('2', 'success'), execution('1', 'success')]),
		);
		renderComponent();
		await openMenu();

		expect(trackMock).toHaveBeenCalledTimes(1);
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.WORKFLOW.USER_OPENED_WORKFLOW_EXECUTIONS_MENU,
			{ workflow_id: 'wf-1', execution_count: 2 },
		);
	});
	describe('preview dialog', () => {
		type Request = { method: string; url: string };

		function serve(rows: ExecutionSummaryWithScopes[]) {
			vi.mocked(makeRestApiRequest).mockImplementation(async (_context, method, url) => {
				if (method === 'GET' && url === '/executions') return page(rows);
				if (url.endsWith('/retry')) return { status: 'success' };
				return undefined;
			});
		}

		function calls(): Request[] {
			return vi
				.mocked(makeRestApiRequest)
				.mock.calls.map(([, method, url]) => ({ method, url: url as string }));
		}

		function listRequestCount() {
			return calls().filter((call) => call.method === 'GET' && call.url === '/executions').length;
		}

		async function selectExecution(index = 0) {
			const menu = await openMenu();
			await userEvent.click(within(menu).getAllByTestId('workflow-executions-menu-item')[index]);
			return await screen.findByTestId('execution-preview-dialog');
		}

		beforeEach(() => {
			confirmMock.mockReset();
			previewLoadMock.mockReset();
			previewDisposeMock.mockReset();
		});

		it('opens the preview of the selected execution', async () => {
			serve([execution('2', 'success'), execution('1', 'error')]);
			renderComponent();

			const dialog = await selectExecution(1);

			expect(within(dialog).getByTestId('execution-preview-details-1')).toBeInTheDocument();
			expect(within(dialog).getByTestId('execution-preview-host')).toBeInTheDocument();
			await waitFor(() => expect(previewLoadMock).toHaveBeenCalled());
		});

		it('closes and disposes the preview stores', async () => {
			serve([execution('1', 'success')]);
			renderComponent();
			const dialog = await selectExecution();

			await userEvent.click(within(dialog).getByTestId('dialog-close-button'));

			await waitFor(() =>
				expect(screen.queryByTestId('execution-preview-dialog')).not.toBeInTheDocument(),
			);
			expect(previewDisposeMock).toHaveBeenCalledTimes(1);
		});

		it('shows the running state with a stop action, then stops and refreshes', async () => {
			serve([execution('1', 'running')]);
			renderComponent();
			const dialog = await selectExecution();

			expect(within(dialog).queryByTestId('execution-preview-host')).not.toBeInTheDocument();
			expect(within(dialog).getByText(/Execution is running/)).toBeInTheDocument();
			const listRequestsBefore = listRequestCount();

			await userEvent.click(within(dialog).getByTestId('execution-preview-stop-button'));

			await waitFor(() =>
				expect(calls()).toContainEqual({ method: 'POST', url: '/executions/1/stop' }),
			);
			await waitFor(() => expect(listRequestCount()).toBeGreaterThan(listRequestsBefore));
		});

		it('updates the open preview when a stopped run falls off the first page', async () => {
			serve([execution('1', 'running'), execution('2', 'success')]);
			renderComponent();
			const dialog = await selectExecution();
			vi.mocked(makeRestApiRequest).mockImplementation(async (_context, method, url) => {
				if (method === 'GET' && url === '/executions') {
					return page([execution('2', 'success')], cursor('second'));
				}
				if (method === 'GET' && url === '/executions/1') {
					return { ...execution('1', 'canceled'), data: '[{}]' };
				}
				return undefined;
			});

			await userEvent.click(within(dialog).getByTestId('execution-preview-stop-button'));

			expect(await within(dialog).findByTestId('execution-preview-host')).toBeInTheDocument();
			expect(within(dialog).queryByTestId('execution-preview-stop-button')).not.toBeInTheDocument();
			await userEvent.click(within(dialog).getByTestId('dialog-close-button'));
			const menu = await openMenu();
			expect(within(menu).getByRole('img', { name: /canceled/i })).toBeInTheDocument();
		});

		it('clears a vote on the second page when the user clicks it again', async () => {
			const votes: unknown[] = [];
			vi.mocked(makeRestApiRequest).mockImplementation(async (_context, method, url, body) => {
				if (method === 'PATCH' && url === '/executions/1') {
					votes.push(body);
					return execution('1', 'success', {
						annotation: { vote: votes.length === 1 ? 'up' : null, tags: [] },
					});
				}
				return body && typeof body === 'object' && 'cursor' in body && body.cursor
					? page([execution('1', 'success')])
					: page([execution('2', 'success')], cursor('second'));
			});
			const pinia = createTestingPinia({
				stubActions: false,
				initialState: {
					[STORES.SETTINGS]: {
						settings: {
							enterprise: { [EnterpriseEditionFeature.AdvancedExecutionFilters]: true },
						},
					},
				},
			});
			renderComponent({ pinia });
			const menu = await openMenu();
			await userEvent.click(within(menu).getByText('Show more'));
			const rows = await within(menu).findAllByTestId('workflow-executions-menu-item');
			await userEvent.click(rows[1]);
			const dialog = await screen.findByTestId('execution-preview-dialog');
			const voteButtons = within(dialog).getByTestId('execution-preview-vote-buttons');
			const [thumbsUp] = within(voteButtons).getAllByRole('button');

			await userEvent.click(thumbsUp);
			await userEvent.click(thumbsUp);

			expect(votes).toEqual([{ vote: 'up' }, { vote: null }]);
		});

		it('retries from the header and refreshes the list', async () => {
			serve([execution('1', 'error')]);
			renderComponent();
			const dialog = await selectExecution();
			const listRequestsBefore = listRequestCount();

			await userEvent.click(within(dialog).getByTestId('execution-preview-retry-button'));
			await userEvent.click(await screen.findByText(/Retry with original workflow/));

			await waitFor(() =>
				expect(calls()).toContainEqual({ method: 'POST', url: '/executions/1/retry' }),
			);
			await waitFor(() => expect(listRequestCount()).toBeGreaterThan(listRequestsBefore));
		});

		it('retries from the menu row and refreshes the list', async () => {
			serve([execution('1', 'error')]);
			renderComponent();
			const menu = await openMenu();
			const listRequestsBefore = listRequestCount();

			await userEvent.click(within(menu).getByTestId('workflow-executions-menu-retry'));
			await userEvent.click(await screen.findByText('Retry with current version'));

			await waitFor(() =>
				expect(calls()).toContainEqual({ method: 'POST', url: '/executions/1/retry' }),
			);
			expect(vi.mocked(makeRestApiRequest)).toHaveBeenCalledWith(
				expect.anything(),
				'POST',
				'/executions/1/retry',
				{ loadWorkflow: true },
			);
			await waitFor(() => expect(listRequestCount()).toBeGreaterThan(listRequestsBefore));
		});

		it('deletes the execution, closes the dialog and refreshes the list', async () => {
			confirmMock.mockResolvedValue(MODAL_CONFIRM);
			serve([execution('2', 'success'), execution('1', 'success')]);
			renderComponent();
			const dialog = await selectExecution(1);
			const listRequestsBefore = listRequestCount();
			serve([execution('2', 'success')]);

			await userEvent.click(within(dialog).getByTestId('execution-preview-delete-button'));

			await waitFor(() =>
				expect(screen.queryByTestId('execution-preview-dialog')).not.toBeInTheDocument(),
			);
			expect(calls()).toContainEqual({ method: 'POST', url: '/executions/delete' });
			expect(listRequestCount()).toBeGreaterThan(listRequestsBefore);
			expect(previewDisposeMock).toHaveBeenCalled();
		});

		it('hides the button after the last execution is deleted', async () => {
			confirmMock.mockResolvedValue(MODAL_CONFIRM);
			serve([execution('1', 'success')]);
			renderComponent();
			const dialog = await selectExecution();
			serve([]);

			await userEvent.click(within(dialog).getByTestId('execution-preview-delete-button'));

			await waitFor(() =>
				expect(screen.queryByTestId('workflow-executions-menu-button')).not.toBeInTheDocument(),
			);
		});

		it('hides the button when the search is cleared after the executions are gone', async () => {
			serve([execution('1', 'success')]);
			renderComponent();
			const menu = await openMenu();
			const search = within(menu).getByRole('textbox');
			serve([]);
			await userEvent.type(search, 'error');
			expect(await within(menu).findByText('No executions found')).toBeInTheDocument();
			expect(screen.getByTestId('workflow-executions-menu-button')).toBeInTheDocument();

			await userEvent.clear(search);

			await waitFor(() =>
				expect(screen.queryByTestId('workflow-executions-menu-button')).not.toBeInTheDocument(),
			);
		});

		it('keeps the button when a search matches no execution', async () => {
			serve([execution('1', 'success')]);
			renderComponent();
			const menu = await openMenu();
			serve([]);

			await userEvent.type(within(menu).getByRole('textbox'), 'error');

			expect(await within(menu).findByText('No executions found')).toBeInTheDocument();
			expect(screen.getByTestId('workflow-executions-menu-button')).toBeInTheDocument();
		});
	});
});

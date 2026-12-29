import { vi } from 'vitest';
import { fireEvent, waitFor } from '@testing-library/vue';
import { WAIT_INDEFINITELY, type ExecutionSummary } from 'n8n-workflow';
import type { SelfHealingResultOutcome } from '@n8n/api-types';
import GlobalExecutionsListItem from './GlobalExecutionsListItem.vue';
import { createComponentRenderer } from '@/__tests__/render';
import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mockedStore, hoverTooltipTrigger, getTooltip, queryTooltip } from '@/__tests__/utils';

vi.mock('vue-router', async () => {
	const actual = await vi.importActual('vue-router');

	return {
		...actual,
		useRouter: vi.fn(() => ({
			resolve: vi.fn(() => ({ href: 'mockedRoute' })),
		})),
	};
});

const globalExecutionsListItemQueuedTooltipRenderSpy = vi.fn();

const renderComponent = createComponentRenderer(GlobalExecutionsListItem, {
	global: {
		stubs: {
			N8nButton: true,
			I18nT: true,
			GlobalExecutionsListItemQueuedTooltip: {
				render: globalExecutionsListItemQueuedTooltipRenderSpy,
			},
		},
	},
});

describe('GlobalExecutionsListItem', () => {
	let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;

	beforeEach(() => {
		setActivePinia(createTestingPinia());
		settingsStore = mockedStore(useSettingsStore);
		settingsStore.isEngineV2Enabled = false;
	});

	it('should render the status text for an execution', () => {
		const { getByTestId } = renderComponent({
			props: {
				execution: { status: 'running', id: 123, workflowName: 'Test Workflow' },
			} as unknown as ExecutionSummary,
		});

		expect(getByTestId('execution-status')).toBeInTheDocument();
	});

	it('should emit stop event on stop button click for a running execution', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: {
				execution: { status: 'running', id: 123, stoppedAt: undefined, waitTill: true },
			} as unknown as ExecutionSummary,
		});

		const stopButton = getByTestId('stop-execution-button');

		expect(stopButton).toBeInTheDocument();

		await fireEvent.click(stopButton);
		expect(emitted().stop).toBeTruthy();
	});

	// LIGO-1702
	it('gives the execution actions button an accessible name', () => {
		const { getByRole } = renderComponent({
			global: { stubs: { N8nButton: false } },
			props: {
				execution: {
					id: '123',
					status: 'success',
					workflowName: 'Test Workflow',
					stoppedAt: new Date('2024-01-01T12:00:00Z'),
				} as ExecutionSummary,
				workflowPermissions: {},
				concurrencyCap: 5,
			},
		});

		expect(getByRole('button')).toHaveAccessibleName('More actions for execution 123');
	});

	it('should emit retry events on retry original and retry saved dropdown items click', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: {
				execution: {
					status: 'error',
					id: 123,
					stoppedAt: '01-01-2024',
					finished: false,
					retryOf: undefined,
					retrySuccessfulId: undefined,
					waitTill: false,
				} as unknown as ExecutionSummary,
				workflowPermissions: {
					execute: true,
				},
			},
		});

		await fireEvent.click(getByTestId('execution-actions-menu'));
		await fireEvent.click(getByTestId('execution-retry-saved-dropdown-item'));
		expect(emitted().retrySaved).toBeTruthy();

		await fireEvent.click(getByTestId('execution-retry-original-dropdown-item'));
		expect(emitted().retryOriginal).toBeTruthy();
	});

	it('should emit delete event on delete dropdown item click', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: {
				execution: {
					status: 'error',
					id: 123,
					stoppedAt: undefined,
				} as unknown as ExecutionSummary,
				workflowPermissions: {},
				executionPermissions: {
					delete: true,
				},
			},
		});

		await fireEvent.click(getByTestId('execution-actions-menu'));
		await fireEvent.click(getByTestId('execution-delete-dropdown-item'));
		expect(emitted().delete).toBeTruthy();
	});

	it('disables the delete dropdown item when the user cannot delete executions, even with workflow edit rights', async () => {
		const { getByTestId } = renderComponent({
			props: {
				execution: {
					status: 'error',
					id: 123,
					stoppedAt: undefined,
				} as unknown as ExecutionSummary,
				workflowPermissions: {
					update: true,
					execute: true,
				},
				executionPermissions: {},
			},
		});

		await fireEvent.click(getByTestId('execution-actions-menu'));
		expect(getByTestId('execution-delete-dropdown-item')).toHaveClass('is-disabled');
	});

	it('enables the delete dropdown item when the user can delete executions', async () => {
		const { getByTestId } = renderComponent({
			props: {
				execution: {
					status: 'error',
					id: 123,
					stoppedAt: undefined,
				} as unknown as ExecutionSummary,
				workflowPermissions: {},
				executionPermissions: {
					delete: true,
				},
			},
		});

		await fireEvent.click(getByTestId('execution-actions-menu'));
		expect(getByTestId('execution-delete-dropdown-item')).not.toHaveClass('is-disabled');
	});

	describe('Fix with Assistant', () => {
		const renderWithStatus = (
			status: ExecutionSummary['status'],
			canFixWithAssistant: boolean,
			execution: Partial<ExecutionSummary> = {},
			fixOutcome?: SelfHealingResultOutcome,
		) =>
			renderComponent({
				props: {
					execution: {
						status,
						id: '123',
						stoppedAt: '01-01-2024',
						...execution,
					} as ExecutionSummary,
					workflowPermissions: { execute: true },
					canFixWithAssistant,
					fixOutcome,
				},
			});

		const renderedMenu = () =>
			[...document.querySelectorAll('[role="menuitem"], [role="separator"]')].map((element) =>
				element.getAttribute('role') === 'separator'
					? 'separator'
					: element.getAttribute('data-test-id')?.replace(/^execution-|-dropdown-item$/g, ''),
			);

		it.each(['error', 'crashed'] as const)(
			'is the first menu item of a %s execution and emits the execution',
			async (status) => {
				const { getByTestId, queryByTestId, getAllByRole, emitted } = renderWithStatus(
					status,
					true,
				);

				expect(queryByTestId('execution-self-healing-badge')).not.toBeInTheDocument();
				await fireEvent.click(getByTestId('execution-actions-menu'));
				expect(getAllByRole('menuitem')[0]).toHaveAttribute(
					'data-test-id',
					'execution-fix-with-assistant-dropdown-item',
				);

				await fireEvent.click(getByTestId('execution-fix-with-assistant-dropdown-item'));
				expect(emitted().fixWithAssistant).toEqual([
					[expect.objectContaining({ id: '123', status })],
				]);
			},
		);

		it.each([
			['the execution succeeded', 'success', true],
			['the user cannot use the Assistant', 'error', false],
		] as const)('is hidden when %s', async (_, status, canFixWithAssistant) => {
			const { getByTestId, queryByTestId } = renderWithStatus(status, canFixWithAssistant);

			await fireEvent.click(getByTestId('execution-actions-menu'));

			expect(getByTestId('execution-delete-dropdown-item')).toBeInTheDocument();
			expect(queryByTestId('execution-fix-with-assistant-dropdown-item')).not.toBeInTheDocument();
		});

		it.each([
			[
				'a failed execution',
				{},
				true,
				['fix-with-assistant', 'separator', 'retry-saved', 'retry-original', 'delete'],
			],
			[
				'a failed execution that a retry fixed',
				{ retrySuccessId: '456' },
				true,
				['fix-with-assistant', 'separator', 'delete'],
			],
			[
				'a failed execution without the Assistant',
				{},
				false,
				['retry-saved', 'retry-original', 'delete'],
			],
		] as const)(
			'divides only Fix with Assistant from the rest for %s',
			async (_, execution, canFix, menu) => {
				const { getByTestId } = renderWithStatus('error', canFix, execution);

				await fireEvent.click(getByTestId('execution-actions-menu'));

				expect(renderedMenu()).toEqual(menu);
			},
		);

		it.each([
			['fix_ready', 'Fix ready'],
			['needs_you', 'Needs attention'],
		] as const)(
			'replaces Fix with Assistant with View fix for a %s result',
			async (outcome, label) => {
				const { getByTestId, emitted } = renderWithStatus('error', true, {}, outcome);

				expect(getByTestId('execution-self-healing-badge')).toHaveTextContent(label);
				await fireEvent.click(getByTestId('execution-actions-menu'));
				expect(renderedMenu()).toEqual([
					'view-fix',
					'separator',
					'retry-saved',
					'retry-original',
					'delete',
				]);

				await fireEvent.click(getByTestId('execution-view-fix-dropdown-item'));
				expect(emitted().viewFix).toEqual([[expect.objectContaining({ id: '123' })]]);
			},
		);
	});

	it('should show formatted start date with the local time zone label', () => {
		vitest.stubEnv('TZ', 'Europe/Berlin');
		vitest.useFakeTimers({
			now: new Date('2026-10-27T12:00:00.000Z'),
			toFake: ['Date'],
		});

		const { getByText } = renderComponent({
			props: {
				execution: {
					status: 'error',
					id: 123,
					startedAt: '2026-10-27T10:20:28.000Z',
				} as unknown as ExecutionSummary,
				workflowPermissions: {},
			},
		});

		expect(getByText('Oct 27, 11:20:28 GMT+1')).toBeInTheDocument();
	});

	it('should not render queued tooltip for a not indefinitely waiting execution', async () => {
		renderComponent({
			props: {
				execution: {
					status: 'waiting',
					waitTill: new Date(Date.now() + 10000000).toISOString(),
					id: 123,
					workflowName: 'Test Workflow',
				} as unknown as ExecutionSummary,
				workflowPermissions: {},
				concurrencyCap: 5,
			},
		});

		expect(globalExecutionsListItemQueuedTooltipRenderSpy).not.toHaveBeenCalled();
	});

	it('should render queued tooltip for an indefinitely waiting execution', async () => {
		renderComponent({
			props: {
				execution: {
					status: 'waiting',
					waitTill: WAIT_INDEFINITELY,
					id: 123,
					workflowName: 'Test Workflow',
				} as unknown as ExecutionSummary,
				workflowPermissions: {},
				concurrencyCap: 5,
			},
		});

		expect(globalExecutionsListItemQueuedTooltipRenderSpy).toHaveBeenCalled();
	});

	it('should render queued tooltip for a new execution', async () => {
		renderComponent({
			props: {
				execution: {
					status: 'new',
					id: 123,
					workflowName: 'Test Workflow',
				} as unknown as ExecutionSummary,
				workflowPermissions: {},
				concurrencyCap: 5,
			},
		});

		expect(globalExecutionsListItemQueuedTooltipRenderSpy).toHaveBeenCalled();
	});

	describe('engine', () => {
		const v1Id = '123';
		const v2Id = '019a3b2c-4d5e-7f60-8a1b-2c3d4e5f6a7b';
		const renderWithId = (id: string) =>
			renderComponent({
				props: {
					execution: {
						status: 'success',
						id,
						workflowName: 'Test Workflow',
					} as unknown as ExecutionSummary,
					workflowPermissions: {},
					concurrencyCap: 5,
				},
			});

		describe('with the engine-v2 module active', () => {
			beforeEach(() => {
				settingsStore.isEngineV2Enabled = true;
			});

			it.each([
				[v1Id, 'Engine v1'],
				[v2Id, 'Engine v2'],
			])('shows the engine badge for execution %s', (id, label) => {
				const { getByTestId } = renderWithId(id);

				expect(getByTestId('execution-engine-badge')).toHaveTextContent(new RegExp(`^${label}$`));
			});

			it('shows the engine badge in front of the execution ID', () => {
				const { getByTestId } = renderWithId(v2Id);

				const badge = getByTestId('execution-engine-badge');
				const id = getByTestId('execution-id');

				expect(badge.compareDocumentPosition(id) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
			});

			it.each([
				[v1Id, 'Ran on engine v1'],
				[v2Id, 'Ran on engine v2'],
			])('names the engine in the tooltip of execution %s', async (id, text) => {
				const { getByTestId } = renderWithId(id);

				await hoverTooltipTrigger(getByTestId('execution-id'));

				await waitFor(() => expect(getTooltip()).toHaveTextContent(new RegExp(`^${text}$`)));
			});
		});

		describe('with the engine-v2 module inactive', () => {
			it('shows the execution ID without a badge or a tooltip', async () => {
				const { getByText, queryByTestId } = renderWithId(v2Id);

				await hoverTooltipTrigger(getByText(v2Id));

				expect(queryByTestId('execution-engine-badge')).not.toBeInTheDocument();
				expect(queryByTestId('execution-id')).not.toBeInTheDocument();
				expect(queryTooltip()).not.toBeInTheDocument();
			});
		});
	});

	afterEach(() => {
		vitest.useRealTimers();
		vitest.unstubAllEnvs();
	});

	it('uses `createdAt` to calculate running time if `startedAt` is undefined', async () => {
		const createdAt = new Date('2024-09-27T12:00:00Z');
		const now = new Date('2024-09-27T12:30:00Z');
		vitest.useFakeTimers({ now });
		const { getByTestId } = renderComponent({
			props: {
				execution: {
					status: 'running',
					id: 123,
					workflowName: 'Test Workflow',
					createdAt,
				} as unknown as ExecutionSummary,
				workflowPermissions: {},
				concurrencyCap: 5,
			},
		});

		const executionTimeElement = getByTestId('execution-time');
		expect(executionTimeElement).toBeVisible();
		expect(executionTimeElement.textContent).toBe('-1727438401s');
	});

	it('uses `createdAt` to calculate running time if `startedAt` is undefined and `stoppedAt` is defined', async () => {
		const createdAt = new Date('2024-09-27T12:00:00Z');
		const now = new Date('2024-09-27T12:30:00Z');
		vitest.useFakeTimers({ now });
		const { getByTestId } = renderComponent({
			props: {
				execution: {
					status: 'running',
					id: 123,
					workflowName: 'Test Workflow',
					createdAt,
					stoppedAt: now,
				} as unknown as ExecutionSummary,
				workflowPermissions: {},
				concurrencyCap: 5,
			},
		});

		const executionTimeElement = getByTestId('execution-time');
		expect(executionTimeElement).toBeVisible();
		expect(executionTimeElement.textContent).toBe('30m 0s');
	});

	it('shows who started the execution in the run-by column', () => {
		const { getByTestId } = renderComponent({
			props: {
				execution: {
					status: 'success',
					id: 123,
					runBy: { kind: 'user', firstName: 'Ada', lastName: 'Lovelace' },
				},
			} as unknown as ExecutionSummary,
		});

		expect(getByTestId('execution-run-by')).toHaveTextContent('Ada Lovelace');
	});

	it.each([
		['webhook', 'Webhook'],
		['trigger', 'Trigger'],
	])('names the source of a %s execution that no account started', (mode, label) => {
		const { getByTestId } = renderComponent({
			props: {
				execution: { status: 'success', id: 123, mode },
			} as unknown as ExecutionSummary,
		});

		expect(getByTestId('execution-run-by')).toHaveTextContent(label);
	});

	it('leaves the column empty for a manual execution with no recorded account', () => {
		const { getByTestId } = renderComponent({
			props: {
				execution: { status: 'success', id: 123, mode: 'manual' },
			} as unknown as ExecutionSummary,
		});

		expect(getByTestId('execution-run-by')).toBeEmptyDOMElement();
	});
});

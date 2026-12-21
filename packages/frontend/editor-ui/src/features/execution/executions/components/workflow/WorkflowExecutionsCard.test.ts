import { createComponentRenderer } from '@/__tests__/render';
import WorkflowExecutionsCard from './WorkflowExecutionsCard.vue';
import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import { STORES } from '@n8n/stores';
import { DEFAULT_AGENT_PERSONALISATION } from '@n8n/api-types';
import {
	createExecutionDataId,
	hasExecutionDataStore,
	useExecutionDataStore,
} from '@/app/stores/executionData.store';
import type { IExecutionResponse } from '../../executions.types';
import type { ComponentProps } from 'vue-component-type-helpers';
import type { ExecutionSummary } from 'n8n-workflow';
import { WorkflowIdKey } from '@/app/constants/injectionKeys';
import { computed } from 'vue';
import userEvent from '@testing-library/user-event';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mockedStore } from '@/__tests__/utils';
import { setSelfHealingAvailability } from '@/features/shared/selfHealing/selfHealing.test.utils';
import {
	clearSelfHealingStatusCache,
	useSelfHealingStatus,
} from '@/features/shared/selfHealing/useSelfHealingStatus';

const { getExecutionSelfHealingStatuses } = vi.hoisted(() => ({
	getExecutionSelfHealingStatuses: vi.fn(),
}));

vi.mock('@/features/shared/selfHealing/selfHealing.api', () => ({
	getWorkflowSelfHealingStatuses: vi.fn(),
	getExecutionSelfHealingStatuses,
}));

vi.mock('vue-router', () => ({
	useRoute: () => ({
		params: {},
	}),
	RouterLink: vi.fn(),
	useRouter: vi.fn(),
}));

const initialState = {
	[STORES.SETTINGS]: {
		settings: {
			templates: {
				enabled: true,
				host: 'https://api.n8n.io/api/',
			},
			license: {
				environment: 'development',
			},
			deployment: {
				type: 'default',
			},
			enterprise: {},
		},
	},
};

const renderComponent = createComponentRenderer(WorkflowExecutionsCard, {
	global: {
		stubs: {
			RouterLink: {
				template: '<div><slot /></div>',
			},
		},
		mocks: {
			$route: {
				params: {},
			},
		},
		provide: {
			[WorkflowIdKey]: computed(() => 'test-workflow-id'),
		},
	},
});

describe('WorkflowExecutionsCard', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ initialState }));
		clearSelfHealingStatusCache();
	});

	test.each([
		[
			{
				execution: {
					id: '1',
					mode: 'manual',
					status: 'success',
					retryOf: null,
					retrySuccessId: null,
				},
				workflowPermissions: {
					execute: true,
				},
			},
			false,
			false,
		],
		[
			{
				execution: {
					id: '2',
					mode: 'manual',
					status: 'error',
					retryOf: null,
					retrySuccessId: null,
				},
				workflowPermissions: {
					execute: true,
				},
			},
			true,
			false,
		],
		[
			{
				execution: {
					id: '3',
					mode: 'manual',
					status: 'error',
					retryOf: null,
					retrySuccessId: '3',
				},
				workflowPermissions: {
					execute: true,
				},
			},
			false,
			false,
		],
		[
			{
				execution: {
					id: '4',
					mode: 'manual',
					status: 'success',
					retryOf: '4',
					retrySuccessId: null,
				},
				workflowPermissions: {
					execute: true,
				},
			},
			false,
			false,
		],
		[
			{
				execution: {
					id: '2',
					mode: 'manual',
					status: 'error',
					retryOf: null,
					retrySuccessId: null,
				},
				workflowPermissions: {},
			},
			true,
			true,
		],
	])(
		'with execution %j retry button visibility is %s and if visible is disabled %s',
		(props, shouldRenderRetryBtn, disabled) => {
			const { queryByTestId } = renderComponent({
				props: props as ComponentProps<typeof WorkflowExecutionsCard>,
			});

			const retryButton = queryByTestId('retry-execution-button');

			if (shouldRenderRetryBtn) {
				expect(retryButton).toBeVisible();

				if (disabled) {
					expect(retryButton).toBeDisabled();
				} else {
					expect(retryButton).not.toBeDisabled();
				}
			} else {
				expect(retryButton).toBe(null);
			}
		},
	);

	test('aligns the retry menu and explains both retry options', async () => {
		const { getByTestId, findByRole, getByText, emitted } = renderComponent({
			props: {
				execution: {
					id: '2',
					mode: 'manual',
					status: 'error',
					retryOf: null,
					retrySuccessId: null,
				} as ExecutionSummary,
				workflowPermissions: { execute: true },
			},
		});

		await userEvent.click(getByTestId('retry-execution-button'));

		expect(await findByRole('menu')).toHaveAttribute('data-align', 'end');
		expect(getByText('Retry with current version')).toBeVisible();
		expect(getByText('Includes the latest changes')).toBeVisible();
		expect(getByText('Retry with original version')).toBeVisible();
		expect(getByText('Exactly as it ran')).toBeVisible();

		await userEvent.click(getByText('Retry with current version'));
		expect(emitted('retryExecution')).toEqual([
			[{ execution: expect.objectContaining({ id: '2' }), command: 'current-workflow' }],
		]);
	});

	test('displays correct text for new execution', () => {
		const createdAt = new Date('2024-09-27T12:00:00Z');
		const props: ComponentProps<typeof WorkflowExecutionsCard> = {
			execution: {
				id: '1',
				mode: 'manual',
				status: 'new',
				createdAt: createdAt.toISOString(),
			} as unknown as ExecutionSummary,
			workflowPermissions: {
				execute: true,
			},
		};

		const { getByTestId } = renderComponent({ props });

		const executionTimeElement = getByTestId('execution-time');
		expect(executionTimeElement).toBeVisible();
		expect(executionTimeElement.textContent).toBe('27 Sep - Starting soon');
	});

	afterEach(() => {
		vitest.useRealTimers();
		vitest.unstubAllEnvs();
	});

	test('uses `createdAt` to calculate running time if `startedAt` is undefined', () => {
		const createdAt = new Date('2024-09-27T12:00:00Z');
		const now = new Date('2024-09-27T12:30:00Z');
		vitest.useFakeTimers({ now });
		const props: ComponentProps<typeof WorkflowExecutionsCard> = {
			execution: {
				id: '1',
				mode: 'webhook',
				status: 'running',
				createdAt: createdAt.toISOString(),
			} as unknown as ExecutionSummary,
			workflowPermissions: { execute: true },
		};

		const { getByTestId } = renderComponent({ props });

		const executionTimeElement = getByTestId('execution-time-in-status');
		expect(executionTimeElement).toBeVisible();
		expect(executionTimeElement.textContent).toBe('for -1727438401s');
	});

	describe('Running execution time display (PAY-3162)', () => {
		test('displays "for" time when execution is running without stoppedAt', () => {
			const createdAt = new Date('2024-09-27T12:00:00Z');
			const startedAt = new Date('2024-09-27T12:05:00Z');
			const now = new Date('2024-09-27T12:30:00Z');
			vitest.useFakeTimers({ now });

			const props: ComponentProps<typeof WorkflowExecutionsCard> = {
				execution: {
					id: '1',
					mode: 'manual',
					status: 'running',
					createdAt: createdAt.toISOString(),
					startedAt: startedAt.toISOString(),
					// stoppedAt is undefined - execution is truly running
				} as unknown as ExecutionSummary,
				workflowPermissions: { execute: true },
			};

			const { queryByTestId } = renderComponent({ props });

			// The "for" time indicator should be visible
			const executionTimeInStatus = queryByTestId('execution-time-in-status');
			expect(executionTimeInStatus).toBeVisible();
			expect(executionTimeInStatus?.textContent).toContain('for');
		});

		test('hides "for" time when execution has stoppedAt (even if status is running)', () => {
			const createdAt = new Date('2024-09-27T12:00:00Z');
			const startedAt = new Date('2024-09-27T12:05:00Z');
			const stoppedAt = new Date('2024-09-27T12:10:00Z');
			const now = new Date('2024-09-27T12:30:00Z');
			vitest.useFakeTimers({ now });

			const props: ComponentProps<typeof WorkflowExecutionsCard> = {
				execution: {
					id: '2',
					mode: 'manual',
					status: 'running', // Status is still 'running' (race condition)
					createdAt: createdAt.toISOString(),
					startedAt: startedAt.toISOString(),
					stoppedAt: stoppedAt.toISOString(), // But execution has been stopped
				} as unknown as ExecutionSummary,
				workflowPermissions: { execute: true },
			};

			const { queryByTestId } = renderComponent({ props });

			// The "for" time indicator should NOT be visible
			const executionTimeInStatus = queryByTestId('execution-time-in-status');
			expect(executionTimeInStatus).toBeNull();
		});

		test('hides "for" time when execution status is not running', () => {
			const createdAt = new Date('2024-09-27T12:00:00Z');
			const stoppedAt = new Date('2024-09-27T12:10:00Z');

			const props: ComponentProps<typeof WorkflowExecutionsCard> = {
				execution: {
					id: '3',
					mode: 'manual',
					status: 'success', // Status is 'success'
					createdAt: createdAt.toISOString(),
					stoppedAt: stoppedAt.toISOString(),
				} as unknown as ExecutionSummary,
				workflowPermissions: { execute: true },
			};

			const { queryByTestId } = renderComponent({ props });

			// The "for" time indicator should NOT be visible for completed executions
			const executionTimeInStatus = queryByTestId('execution-time-in-status');
			expect(executionTimeInStatus).toBeNull();
		});

		test('shows running time for execution without startedAt but with running status', () => {
			const createdAt = new Date('2024-09-27T12:00:00Z');
			const now = new Date('2024-09-27T12:05:00Z');
			vitest.useFakeTimers({ now });

			const props: ComponentProps<typeof WorkflowExecutionsCard> = {
				execution: {
					id: '4',
					mode: 'webhook',
					status: 'running',
					createdAt: createdAt.toISOString(),
					// startedAt is undefined - it will fallback to createdAt
					// stoppedAt is undefined - execution is running
				} as unknown as ExecutionSummary,
				workflowPermissions: { execute: true },
			};

			const { queryByTestId } = renderComponent({ props });

			// The "for" time indicator should be visible and use createdAt as fallback
			const executionTimeInStatus = queryByTestId('execution-time-in-status');
			expect(executionTimeInStatus).toBeVisible();
			expect(executionTimeInStatus?.textContent).toContain('for');
		});
	});

	describe('engine badge', () => {
		const renderWithId = (id: string) =>
			renderComponent({
				props: {
					execution: { id, mode: 'manual', status: 'success' } as unknown as ExecutionSummary,
					workflowPermissions: { execute: true },
				},
			});

		test.each([
			['123', 'Engine v1'],
			['019a3b2c-4d5e-7f60-8a1b-2c3d4e5f6a7b', 'Engine v2'],
		])('shows the engine of execution %s with the engine-v2 module active', (id, label) => {
			mockedStore(useSettingsStore).isEngineV2Enabled = true;

			const { getByTestId } = renderWithId(id);

			expect(getByTestId('execution-engine-badge')).toHaveTextContent(new RegExp(`^${label}$`));
		});

		test('shows no engine with the engine-v2 module inactive', () => {
			mockedStore(useSettingsStore).isEngineV2Enabled = false;

			const { queryByTestId } = renderWithId('019a3b2c-4d5e-7f60-8a1b-2c3d4e5f6a7b');

			expect(queryByTestId('execution-engine-badge')).not.toBeInTheDocument();
		});
	});

	test('labels the self-healing badge by the result outcome', async () => {
		setSelfHealingAvailability();
		getExecutionSelfHealingStatuses.mockResolvedValue({
			'1': { resultId: 'res-1', projectId: 'proj-1', workflowId: 'wf-1', outcome: 'fix_ready' },
			'2': { resultId: 'res-2', projectId: 'proj-1', workflowId: 'wf-1', outcome: 'needs_you' },
		});
		await useSelfHealingStatus().fetchExecutionStatuses(['1', '2', '3']);
		const renderCard = (id: string) =>
			renderComponent({
				props: {
					execution: { id, mode: 'trigger', status: 'error' } as ExecutionSummary,
					workflowPermissions: {},
				},
			});

		const fixReady = renderCard('1');
		expect(fixReady.getByTestId('execution-self-healing-badge')).toHaveTextContent('Fix ready');
		fixReady.unmount();
		const needsYou = renderCard('2');
		expect(needsYou.getByTestId('execution-self-healing-badge')).toHaveTextContent(
			'Needs attention',
		);
		needsYou.unmount();
		expect(renderCard('3').queryByTestId('execution-self-healing-badge')).not.toBeInTheDocument();
	});

	test('displays the local time zone label in the execution start timestamp', () => {
		vitest.stubEnv('TZ', 'Europe/Berlin');
		vitest.useFakeTimers({
			now: new Date('2026-10-27T12:00:00.000Z'),
			toFake: ['Date'],
		});

		const { getByTestId } = renderComponent({
			props: {
				execution: {
					id: '1',
					mode: 'manual',
					status: 'error',
					createdAt: new Date('2026-10-27T10:20:28.000Z'),
					startedAt: new Date('2026-10-27T10:20:28.000Z'),
					stoppedAt: new Date('2026-10-27T10:23:12.000Z'),
				} as ExecutionSummary,
				workflowPermissions: { execute: true },
			},
		});

		expect(getByTestId('execution-time').textContent?.trim()).toBe('Oct 27, 11:20:28 GMT+1');
	});

	describe('run by', () => {
		const renderWithRunBy = (runBy?: unknown, mode = 'trigger') =>
			renderComponent({
				props: {
					execution: {
						id: '1',
						mode,
						status: 'success',
						runBy,
					} as unknown as ExecutionSummary,
					workflowPermissions: { execute: true },
				},
			});

		test('shows who started the execution', () => {
			const { getByTestId } = renderWithRunBy({ kind: 'agent', agent: { status: 'deleted' } });

			expect(getByTestId('execution-run-by-avatar')).toHaveAttribute(
				'aria-label',
				'Started by a deleted agent',
			);
		});

		test('adds the requester to the sidebar avatar when execution details load', async () => {
			setActivePinia(createTestingPinia({ initialState, stubActions: false }));
			const agent = {
				status: 'found' as const,
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Support Agent',
				canOpen: true,
				personalisation: DEFAULT_AGENT_PERSONALISATION,
			};
			const { getByTestId, findByText } = renderWithRunBy({ kind: 'agent', agent }, 'integrated');
			const id = createExecutionDataId('1');
			expect(hasExecutionDataStore(id)).toBe(false);
			expect(getByTestId('execution-run-by-avatar')).toHaveAttribute(
				'aria-label',
				'Started by Support Agent',
			);
			useExecutionDataStore(id).setExecution({
				id,
				data: { resultData: { runData: {} } },
				runBy: { kind: 'agent', agent: { ...agent, requestedBy: { name: 'Alex Morgan' } } },
			} as unknown as IExecutionResponse);
			expect(await findByText('AM')).toBeInTheDocument();
			expect(getByTestId('execution-run-by-avatar')).toHaveAttribute(
				'aria-label',
				'Started by Support Agent for Alex Morgan',
			);
		});

		test('explains the source when no account started the execution', () => {
			const { getByTestId } = renderWithRunBy(undefined, 'webhook');

			expect(getByTestId('execution-run-by-avatar')).toHaveAttribute(
				'aria-label',
				'An HTTP request started this execution, for example a webhook call or a form submission.',
			);
		});

		test('shows nothing for a manual execution with no recorded account', () => {
			const { queryByTestId } = renderWithRunBy(undefined, 'manual');

			expect(queryByTestId('execution-run-by-avatar')).not.toBeInTheDocument();
		});
	});
});

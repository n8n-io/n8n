import { useExecutionHelpers } from '../composables/useExecutionHelpers';
import type { ExecutionSummary } from 'n8n-workflow';
import { i18n, i18nInstance, setLanguage } from '@n8n/i18n';
import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { mock } from 'vitest-mock-extended';

const { resolve, track } = vi.hoisted(() => ({
	resolve: vi.fn(),
	track: vi.fn(),
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({
		resolve,
	}),
	RouterLink: vi.fn(),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

describe('useExecutionHelpers()', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		setLanguage('en');
	});

	describe('getUIDetails()', () => {
		it.each([
			['waiting', 'waiting', i18n.baseText('executionsList.waiting')],
			['canceled', 'unknown', i18n.baseText('executionsList.canceled')],
			['running', 'running', i18n.baseText('executionsList.running')],
			['new', 'new', i18n.baseText('executionsList.new')],
			['success', 'success', i18n.baseText('executionsList.succeeded')],
			['error', 'error', i18n.baseText('executionsList.error')],
			['crashed', 'error', i18n.baseText('executionsList.error')],
			[undefined, 'unknown', i18n.baseText('executionsList.statusUnknownLabel')],
		])(
			'should return %s status name %s and label %s based on execution status',
			async (status, expectedName, expectedLabel) => {
				const date = new Date();
				const execution = {
					id: '1',
					startedAt: date,
					stoppedAt: date,
					status,
				};
				const { getUIDetails } = useExecutionHelpers();
				const uiDetails = getUIDetails(execution as ExecutionSummary);

				expect(uiDetails.name).toEqual(expectedName);
				expect(uiDetails.label).toEqual(expectedLabel);
				expect(uiDetails.runningTime).toEqual('0s');
			},
		);

		it('localizes the unknown status fallback label', () => {
			i18nInstance.global.setLocaleMessage('de', {
				...i18nInstance.global.getLocaleMessage('en'),
				'executionsList.statusUnknownLabel': 'Status unbekannt',
			});
			setLanguage('de');
			const { getUIDetails } = useExecutionHelpers();
			const uiDetails = getUIDetails({ id: '1', status: undefined } as unknown as ExecutionSummary);

			expect(uiDetails.label).toBe('Status unbekannt');
		});

		it('use `createdAt` if `startedAt` is null', async () => {
			vi.stubEnv('TZ', 'UTC');
			const date = new Date('2025-01-01T00:00:00.000Z');
			const execution = mock<ExecutionSummary>({
				id: '1',
				startedAt: null,
				createdAt: date,
				stoppedAt: date,
				status: 'error',
			});
			const { getUIDetails } = useExecutionHelpers();
			const uiDetails = getUIDetails(execution);

			expect(uiDetails.startTime).toEqual('Jan 1, 2025, 00:00:00 UTC');
		});
	});

	describe('formatDate()', () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		it('should return formatted date with time zone', async () => {
			const { formatDate } = useExecutionHelpers();
			const fullDate = new Date();
			const { date, time } = convertToDisplayDate(fullDate, { includeTimeZone: true });

			expect(formatDate(fullDate)).toEqual(
				i18n.baseText('executionsList.started', {
					interpolate: { time, date },
				}),
			);
		});

		it('includes the local time zone label for standard time and DST dates', () => {
			vi.stubEnv('TZ', 'Europe/Berlin');
			vi.useFakeTimers({
				now: new Date('2026-10-27T12:00:00.000Z'),
				toFake: ['Date'],
			});

			const { formatDate } = useExecutionHelpers();

			expect(formatDate(new Date('2026-10-27T10:20:28.000Z'))).toEqual('Oct 27, 11:20:28 GMT+1');
			expect(formatDate(new Date('2026-07-15T10:20:28.000Z'))).toEqual('Jul 15, 12:20:28 GMT+2');
		});
	});

	describe('isExecutionRetriable', () => {
		const { isExecutionRetriable } = useExecutionHelpers();

		it.each(['crashed', 'error'])('returns true when execution status is %s', (status) => {
			expect(isExecutionRetriable({ status } as ExecutionSummary)).toEqual(true);
		});

		it.each(['canceled', 'new', 'running', 'success', 'unknown', 'waiting'])(
			'returns false when execution status is %s',
			(status) => {
				expect(isExecutionRetriable({ status } as ExecutionSummary)).toEqual(false);
			},
		);

		it('should return false if retrySuccessId is set', () => {
			expect(
				isExecutionRetriable({ status: 'crashed', retrySuccessId: '123' } as ExecutionSummary),
			).toEqual(false);
		});
	});

	describe('openExecutionInNewTab', () => {
		const executionId = '123';
		const workflowId = 'xyz';
		const href = 'test.com';
		global.window.open = vi.fn();

		it('opens execution in new tab', () => {
			const { openExecutionInNewTab } = useExecutionHelpers();
			resolve.mockReturnValue({ href });
			openExecutionInNewTab(executionId, workflowId);
			expect(window.open).toHaveBeenCalledWith(href, '_blank');
		});
	});

	describe('trackOpeningRelatedExecution', () => {
		it('tracks sub execution click', () => {
			const { trackOpeningRelatedExecution } = useExecutionHelpers();

			trackOpeningRelatedExecution(
				{ subExecution: { executionId: '123', workflowId: 'xyz' } },
				'table',
			);

			expect(track).toHaveBeenCalledWith('User clicked inspect sub-workflow', { view: 'table' });
		});

		it('tracks parent execution click', () => {
			const { trackOpeningRelatedExecution } = useExecutionHelpers();

			trackOpeningRelatedExecution(
				{ parentExecution: { executionId: '123', workflowId: 'xyz' } },
				'json',
			);

			expect(track).toHaveBeenCalledWith('User clicked parent execution button', { view: 'json' });
		});
	});

	describe('resolveRelatedExecutionUrl', () => {
		// Standard deployment (no N8N_PATH): href and fullPath are identical.
		const executionUrl = '/workflow/xyz/executions/123';

		it('resolves sub execution url', () => {
			resolve.mockReturnValue({ href: executionUrl, fullPath: executionUrl });
			const { resolveRelatedExecutionUrl } = useExecutionHelpers();

			expect(
				resolveRelatedExecutionUrl({ subExecution: { executionId: '123', workflowId: 'xyz' } }),
			).toEqual(executionUrl);
		});

		it('resolves parent execution url', () => {
			resolve.mockReturnValue({ href: executionUrl, fullPath: executionUrl });
			const { resolveRelatedExecutionUrl } = useExecutionHelpers();

			expect(
				resolveRelatedExecutionUrl({ parentExecution: { executionId: '123', workflowId: 'xyz' } }),
			).toEqual(executionUrl);
		});

		it('returns empty if no related execution url', () => {
			const { resolveRelatedExecutionUrl } = useExecutionHelpers();

			expect(resolveRelatedExecutionUrl({})).toEqual('');
		});

		// Edge case: under a sub-path (N8N_PATH=/n8n/), the link is a real
		// `<a href target="_blank">`, so it must use router.resolve(...).href
		// (base-included), not .fullPath - else the opened tab drops the prefix and 404s.
		describe('subpath deployment (e.g. N8N_PATH=/n8n/)', () => {
			it('includes the base path in the link (href, not fullPath)', () => {
				resolve.mockReturnValue({
					href: `/n8n${executionUrl}`,
					fullPath: executionUrl,
				});
				const { resolveRelatedExecutionUrl } = useExecutionHelpers();

				const result = resolveRelatedExecutionUrl({
					subExecution: { executionId: '123', workflowId: 'xyz' },
				});
				expect(result).toEqual(`/n8n${executionUrl}`);
				expect(result).not.toEqual(executionUrl);
			});
		});
	});
});

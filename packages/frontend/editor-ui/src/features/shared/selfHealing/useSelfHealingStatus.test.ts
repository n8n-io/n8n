import type { ExecutionSelfHealingStatus, WorkflowSelfHealingStatus } from '@n8n/api-types';
import { createPinia, setActivePinia } from 'pinia';

import * as selfHealingApi from './selfHealing.api';
import { setSelfHealingAvailability } from './selfHealing.test.utils';
import { clearSelfHealingStatusCache, useSelfHealingStatus } from './useSelfHealingStatus';

vi.mock('./selfHealing.api', () => ({
	getWorkflowSelfHealingStatuses: vi.fn(),
	getExecutionSelfHealingStatuses: vi.fn(),
}));

const getWorkflowStatusesMock = vi.mocked(selfHealingApi.getWorkflowSelfHealingStatuses);
const getExecutionStatusesMock = vi.mocked(selfHealingApi.getExecutionSelfHealingStatuses);

const coveredWorkflows = (ids: string[]): Record<string, WorkflowSelfHealingStatus> =>
	Object.fromEntries(
		ids.map((id, index) => [
			id,
			{
				covered: true,
				configurationId: index + 1,
				openFixCount: 1,
				latestOpenFix: { resultId: `res-${id}`, projectId: 'proj-1', workflowId: id },
			},
		]),
	);

const executionFix = (id: string): ExecutionSelfHealingStatus => ({
	resultId: `res-${id}`,
	projectId: 'proj-1',
	workflowId: 'wf-1',
	outcome: 'fix_ready',
});

describe('useSelfHealingStatus', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		clearSelfHealingStatusCache();
		setSelfHealingAvailability();
	});

	describe('feature gating', () => {
		it.each([
			{
				label: 'workflowSuggestionsEnabled is false',
				options: { setting: false, cloudManaged: false, plan: 'Community' },
			},
			{
				label: 'self-hosted Enterprise instance',
				options: { setting: true, cloudManaged: false, plan: 'Enterprise' },
			},
			{
				label: 'Cloud instance with flag disabled',
				options: { setting: true, cloudManaged: true, flag: false, plan: 'Community' },
			},
		])('makes zero network calls when $label', async ({ options }) => {
			setSelfHealingAvailability(options);
			const status = useSelfHealingStatus();

			await status.fetchWorkflowStatuses(['wf-1']);
			await status.fetchExecutionStatuses(['exec-1']);

			expect(getWorkflowStatusesMock).not.toHaveBeenCalled();
			expect(getExecutionStatusesMock).not.toHaveBeenCalled();
			expect(status.getWorkflowStatus('wf-1')).toBeUndefined();
			expect(status.getExecutionStatus('exec-1')).toBeUndefined();
		});
	});

	describe('fetchWorkflowStatuses', () => {
		it('does not send a request for an empty id list', async () => {
			await useSelfHealingStatus().fetchWorkflowStatuses([]);

			expect(getWorkflowStatusesMock).not.toHaveBeenCalled();
		});

		it('deduplicates ids, splits requests into batches of 100, and merges results', async () => {
			const ids = [...Array.from({ length: 250 }, (_, i) => `wf-${i}`), 'wf-0', 'wf-1', ''];
			getWorkflowStatusesMock.mockImplementation(async (_context, workflowIds) =>
				coveredWorkflows(workflowIds),
			);

			const status = useSelfHealingStatus();
			await status.fetchWorkflowStatuses(ids);

			expect(getWorkflowStatusesMock).toHaveBeenCalledTimes(3);
			expect(
				getWorkflowStatusesMock.mock.calls.map(([, workflowIds]) => workflowIds.length),
			).toEqual([100, 100, 50]);
			expect(status.isWorkflowCovered('wf-0')).toBe(true);
			expect(status.getWorkflowConfigurationId('wf-0')).toBe(1);
			expect(status.getOpenFixCount('wf-0')).toBe(1);
			expect(status.getWorkflowStatus('wf-0')?.latestOpenFix).toEqual({
				resultId: 'res-wf-0',
				projectId: 'proj-1',
				workflowId: 'wf-0',
			});
			expect(status.isWorkflowCovered('wf-249')).toBe(true);
			expect(status.getWorkflowConfigurationId('wf-249')).toBe(50);
		});

		it('clears a stale entry when a later response omits the workflow', async () => {
			getWorkflowStatusesMock.mockResolvedValueOnce(coveredWorkflows(['wf-1']));
			const status = useSelfHealingStatus();
			await status.fetchWorkflowStatuses(['wf-1']);
			expect(status.isWorkflowCovered('wf-1')).toBe(true);
			expect(status.getOpenFixCount('wf-1')).toBe(1);

			getWorkflowStatusesMock.mockResolvedValueOnce({});
			await status.fetchWorkflowStatuses(['wf-1']);

			expect(status.getWorkflowStatus('wf-1')).toEqual({
				covered: false,
				configurationId: null,
				openFixCount: 0,
				latestOpenFix: null,
			});
			expect(status.isWorkflowCovered('wf-1')).toBe(false);
			expect(status.getWorkflowConfigurationId('wf-1')).toBeNull();
			expect(status.getOpenFixCount('wf-1')).toBe(0);
		});

		it('ignores an out-of-order older response', async () => {
			const first = Promise.withResolvers<Record<string, WorkflowSelfHealingStatus>>();
			const latestOpenFix = { resultId: 'res-wf-1', projectId: 'proj-1', workflowId: 'wf-1' };
			getWorkflowStatusesMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce({
				'wf-1': { covered: true, configurationId: 7, openFixCount: 2, latestOpenFix },
			});

			const status = useSelfHealingStatus();
			const firstRequest = status.fetchWorkflowStatuses(['wf-1']);
			await status.fetchWorkflowStatuses(['wf-1']);
			expect(status.getWorkflowStatus('wf-1')).toEqual({
				covered: true,
				configurationId: 7,
				openFixCount: 2,
				latestOpenFix,
			});

			first.resolve({});
			await firstRequest;

			expect(status.getWorkflowStatus('wf-1')).toEqual({
				covered: true,
				configurationId: 7,
				openFixCount: 2,
				latestOpenFix,
			});
		});

		it('keeps results from successful batches when another batch fails', async () => {
			const ids = Array.from({ length: 150 }, (_, i) => `wf-${i}`);
			getWorkflowStatusesMock
				.mockRejectedValueOnce(new Error('network error'))
				.mockImplementation(async (_context, workflowIds) => coveredWorkflows(workflowIds));

			const status = useSelfHealingStatus();
			await status.fetchWorkflowStatuses(ids);

			expect(status.isWorkflowCovered('wf-0')).toBe(false);
			expect(status.isWorkflowCovered('wf-149')).toBe(true);
		});

		it('keeps cached entries when a refresh fails', async () => {
			getWorkflowStatusesMock.mockResolvedValueOnce(coveredWorkflows(['wf-1']));
			const status = useSelfHealingStatus();
			await status.fetchWorkflowStatuses(['wf-1']);

			getWorkflowStatusesMock.mockRejectedValueOnce(new Error('timeout'));
			await status.fetchWorkflowStatuses(['wf-1']);

			expect(status.isWorkflowCovered('wf-1')).toBe(true);
			expect(status.getWorkflowConfigurationId('wf-1')).toBe(1);
		});

		it('still applies an older valid response when a newer overlapping request fails', async () => {
			const first = Promise.withResolvers<Record<string, WorkflowSelfHealingStatus>>();
			getWorkflowStatusesMock
				.mockReturnValueOnce(first.promise)
				.mockRejectedValueOnce(new Error('network error'));

			const status = useSelfHealingStatus();
			const firstRequest = status.fetchWorkflowStatuses(['wf-1']);
			await status.fetchWorkflowStatuses(['wf-1']);

			first.resolve(coveredWorkflows(['wf-1']));
			await firstRequest;

			expect(status.isWorkflowCovered('wf-1')).toBe(true);
			expect(status.getWorkflowConfigurationId('wf-1')).toBe(1);
		});
	});

	describe('fetchExecutionStatuses', () => {
		it('does not send a request for an empty id list', async () => {
			await useSelfHealingStatus().fetchExecutionStatuses([]);

			expect(getExecutionStatusesMock).not.toHaveBeenCalled();
		});

		it('splits requests into batches of 100 and merges open fix links', async () => {
			const ids = Array.from({ length: 101 }, (_, i) => `exec-${i}`);
			getExecutionStatusesMock.mockImplementation(async (_context, executionIds) =>
				Object.fromEntries(executionIds.map((id) => [id, executionFix(id)])),
			);

			const status = useSelfHealingStatus();
			await status.fetchExecutionStatuses(ids);

			expect(getExecutionStatusesMock).toHaveBeenCalledTimes(2);
			expect(status.hasExecutionFix('exec-0')).toBe(true);
			expect(status.getExecutionStatus('exec-100')).toEqual(executionFix('exec-100'));
		});

		it('clears a stale execution fix when a later response omits the execution', async () => {
			getExecutionStatusesMock.mockResolvedValueOnce({ 'exec-1': executionFix('exec-1') });
			const status = useSelfHealingStatus();
			await status.fetchExecutionStatuses(['exec-1']);
			expect(status.hasExecutionFix('exec-1')).toBe(true);

			getExecutionStatusesMock.mockResolvedValueOnce({});
			await status.fetchExecutionStatuses(['exec-1']);

			expect(status.hasExecutionFix('exec-1')).toBe(false);
			expect(status.getExecutionStatus('exec-1')).toBeUndefined();
		});

		it('ignores an out-of-order older execution status response', async () => {
			const first = Promise.withResolvers<Record<string, ExecutionSelfHealingStatus>>();
			getExecutionStatusesMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce({
				'exec-1': executionFix('exec-1'),
			});

			const status = useSelfHealingStatus();
			const firstRequest = status.fetchExecutionStatuses(['exec-1']);
			await status.fetchExecutionStatuses(['exec-1']);
			expect(status.getExecutionStatus('exec-1')?.resultId).toBe('res-exec-1');

			first.resolve({});
			await firstRequest;

			expect(status.getExecutionStatus('exec-1')?.resultId).toBe('res-exec-1');
		});
	});
	it('clears cached statuses so a later user cannot read them', async () => {
		getWorkflowStatusesMock.mockResolvedValue(coveredWorkflows(['wf-1']));
		getExecutionStatusesMock.mockResolvedValue({ 'exec-1': executionFix('exec-1') });
		const status = useSelfHealingStatus();
		await status.fetchWorkflowStatuses(['wf-1']);
		await status.fetchExecutionStatuses(['exec-1']);

		clearSelfHealingStatusCache();

		expect(status.getWorkflowStatus('wf-1')).toBeUndefined();
		expect(status.hasExecutionFix('exec-1')).toBe(false);
	});

	it('ignores in-flight responses that started before clearSelfHealingStatusCache', async () => {
		const inFlight = Promise.withResolvers<Record<string, WorkflowSelfHealingStatus>>();
		getWorkflowStatusesMock.mockReturnValueOnce(inFlight.promise);

		const status = useSelfHealingStatus();
		const pending = status.fetchWorkflowStatuses(['wf-1']);
		clearSelfHealingStatusCache();

		inFlight.resolve(coveredWorkflows(['wf-1']));
		await pending;

		expect(status.getWorkflowStatus('wf-1')).toBeUndefined();
	});
});

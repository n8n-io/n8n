import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { ExposureEvent } from '@levered_dev/sdk';
import { LEVERED_API_URL, resetLeveredClient, useLevered } from './useLevered';

const mockTrack = vi.fn();
const mockGetVariant = vi.fn();
const clientConfigs: Array<{ apiUrl: string; onExposure: (event: ExposureEvent) => void }> = [];

const mockSettings = { isCloudDeployment: true };
const mockRoot = { instanceId: 'instance-1' as string | undefined };
const mockUsers = { currentUserId: 'user-1' as string | undefined };

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mockTrack }),
}));
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore: () => mockSettings }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => mockRoot }));
vi.mock('@n8n/stores/users.store', () => ({ useUsersStore: () => mockUsers }));

vi.mock('@levered_dev/sdk', () => ({
	LeveredClient: class {
		constructor(config: { apiUrl: string; onExposure: (event: ExposureEvent) => void }) {
			clientConfigs.push(config);
		}

		getVariant = mockGetVariant;
	},
}));

const fallback = { headline: 'Welcome', cta: 'Start' };

describe('useLevered', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clientConfigs.length = 0;
		resetLeveredClient();
		mockSettings.isCloudDeployment = true;
		mockRoot.instanceId = 'instance-1';
		mockUsers.currentUserId = 'user-1';
	});

	it('builds the anonymous ID from the instance ID and the user ID', () => {
		const { anonymousId, isEnabled } = useLevered();

		expect(anonymousId.value).toBe('instance-1#user-1');
		expect(isEnabled.value).toBe(true);
	});

	it('returns the fallback and makes no request on self-hosted instances', async () => {
		mockSettings.isCloudDeployment = false;

		const result = await useLevered().getVariant({ optimizationId: 'opt-1', fallback });

		expect(result).toEqual({ variant: fallback, source: 'fallback', isHoldout: false });
		expect(mockGetVariant).not.toHaveBeenCalled();
		expect(clientConfigs).toHaveLength(0);
	});

	it('returns the fallback when the user is not signed in', async () => {
		mockUsers.currentUserId = undefined;

		const result = await useLevered().getVariant({ optimizationId: 'opt-1', fallback });

		expect(result.source).toBe('fallback');
		expect(mockGetVariant).not.toHaveBeenCalled();
	});

	it('requests the variant with the anonymous ID and the context', async () => {
		mockGetVariant.mockResolvedValue({
			variant: { headline: 'Hello' },
			optimizationId: 'opt-1',
			isHoldout: false,
			trained: true,
		});

		const result = await useLevered().getVariant({
			optimizationId: 'opt-1',
			fallback,
			context: { plan: 'trial' },
		});

		expect(mockGetVariant).toHaveBeenCalledWith({
			anonymousId: 'instance-1#user-1',
			optimizationId: 'opt-1',
			context: { plan: 'trial' },
		});
		expect(clientConfigs[0].apiUrl).toBe(LEVERED_API_URL);
		// Levered overrides one factor. The other factor keeps the fallback value.
		expect(result).toEqual({
			variant: { headline: 'Hello', cta: 'Start' },
			source: 'levered',
			isHoldout: false,
		});
	});

	it('passes the holdout flag to the caller', async () => {
		mockGetVariant.mockResolvedValue({
			variant: { headline: 'Hello' },
			optimizationId: 'opt-1',
			isHoldout: true,
			trained: false,
		});

		const result = await useLevered().getVariant({ optimizationId: 'opt-1', fallback });

		expect(result.isHoldout).toBe(true);
	});

	it('returns the fallback when the request fails', async () => {
		mockGetVariant.mockResolvedValue(null);

		const result = await useLevered().getVariant({ optimizationId: 'opt-1', fallback });

		expect(result).toEqual({ variant: fallback, source: 'fallback', isHoldout: false });
	});

	it('returns the fallback when the API has no variant to serve', async () => {
		mockGetVariant.mockResolvedValue({
			variant: {},
			optimizationId: 'opt-1',
			isHoldout: false,
			trained: false,
		});

		const result = await useLevered().getVariant({ optimizationId: 'opt-1', fallback });

		expect(result.source).toBe('fallback');
	});

	it('returns the fallback when the client throws', async () => {
		mockGetVariant.mockRejectedValue(new Error('boom'));

		const result = await useLevered().getVariant({ optimizationId: 'opt-1', fallback });

		expect(result.source).toBe('fallback');
	});

	it('tracks the exposure through the central experiment event', async () => {
		mockGetVariant.mockResolvedValue({
			variant: { headline: 'Hello' },
			optimizationId: 'opt-1',
			isHoldout: false,
			trained: true,
		});
		await useLevered().getVariant({ optimizationId: 'opt-1', fallback });

		clientConfigs[0].onExposure({
			anonymousId: 'instance-1#user-1',
			optimizationId: 'opt-1',
			optimizationName: 'First workflow',
			variant: { headline: 'Hello' },
			context: {},
			timestamp: '2026-11-25T10:00:00.000Z',
			isHoldout: false,
			trained: true,
		});

		expect(mockTrack).toHaveBeenCalledWith(TELEMETRY_EVENT.PLATFORM.USER_IS_PART_OF_EXPERIMENT, {
			name: 'First workflow',
			variant: '{"headline":"Hello"}',
			source: 'levered',
			optimization_id: 'opt-1',
			is_holdout: false,
			trained: true,
		});
	});

	it('uses the optimization ID as the name when the API sends no name', async () => {
		mockGetVariant.mockResolvedValue(null);
		await useLevered().getVariant({ optimizationId: 'opt-1', fallback });

		clientConfigs[0].onExposure({
			anonymousId: 'instance-1#user-1',
			optimizationId: 'opt-1',
			variant: {},
			context: {},
			timestamp: '2026-11-25T10:00:00.000Z',
			isHoldout: false,
			trained: false,
		});

		expect(mockTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.PLATFORM.USER_IS_PART_OF_EXPERIMENT,
			expect.objectContaining({ name: 'opt-1' }),
		);
	});

	it('reuses one client across calls', async () => {
		mockGetVariant.mockResolvedValue(null);
		const { getVariant } = useLevered();

		await getVariant({ optimizationId: 'opt-1', fallback });
		await getVariant({ optimizationId: 'opt-2', fallback });

		expect(clientConfigs).toHaveLength(1);
	});
});

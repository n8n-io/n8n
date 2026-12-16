import { mockLogger } from '@n8n/backend-test-utils';
import type { PostHogClient } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { Person, PersonRepository } from '@n8n/db';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ExternalHooks } from '@/external-hooks';

import { AnalyticsUserIdService, type AnalyticsUserIdPerson } from '../analytics-user-id.service';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DASHBOARD_ID = '019b2a6e-1111-7000-8000-000000000001';
const MINTED_ID = '019b2a6e-2222-7000-8000-000000000002';
const DAY_MS = 24 * 60 * 60 * 1000;

describe('AnalyticsUserIdService', () => {
	const personRepository = mock<PersonRepository>();
	const externalHooks = mock<ExternalHooks>();
	const postHog = mock<PostHogClient>();
	const globalConfig = mock<GlobalConfig>({
		deployment: { type: 'default' },
		diagnostics: { enabled: true },
	});
	const person: AnalyticsUserIdPerson = {
		id: 'u1',
		email: 'Ada@Example.com',
		analyticsUserId: null,
		settings: null,
	};

	const build = () =>
		new AnalyticsUserIdService(
			mockLogger(),
			globalConfig,
			externalHooks,
			personRepository,
			postHog,
		);

	const dashboardAnswers = (distinctId: string | null | undefined) => {
		externalHooks.hasHook.mockReturnValue(true);
		externalHooks.run.mockImplementation(async (_name, args) => {
			const context = (args as [{ distinctId?: string | null }])[0];
			if (distinctId !== undefined) context.distinctId = distinctId;
		});
	};

	beforeEach(() => {
		vi.resetAllMocks();
		globalConfig.deployment.type = 'default';
		globalConfig.diagnostics.enabled = true;
		personRepository.setAnalyticsUserIdIfUnset.mockImplementation(async (_id, minted) => minted);
		personRepository.replaceAnalyticsUserId.mockResolvedValue('replaced');
	});

	describe('telemetry off', () => {
		it('mints nothing and asks nothing', async () => {
			globalConfig.diagnostics.enabled = false;
			globalConfig.deployment.type = 'cloud';
			dashboardAnswers(DASHBOARD_ID);

			expect(await build().resolve(person, { isCurrentUserCall: true })).toBeNull();
			expect(personRepository.setAnalyticsUserIdIfUnset).not.toHaveBeenCalled();
			expect(externalHooks.run).not.toHaveBeenCalled();
		});
	});

	describe('self-hosted', () => {
		it('mints a UUIDv7 for a person with no id', async () => {
			const id = await build().resolve(person, { isCurrentUserCall: true });

			expect(id).toMatch(UUID_V7);
			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		it('returns the stored id without a write', async () => {
			const id = await build().resolve(
				{ ...person, analyticsUserId: MINTED_ID },
				{ isCurrentUserCall: true },
			);

			expect(id).toBe(MINTED_ID);
			expect(personRepository.setAnalyticsUserIdIfUnset).not.toHaveBeenCalled();
		});

		it('returns the value that won a race', async () => {
			personRepository.setAnalyticsUserIdIfUnset.mockResolvedValue('winner');

			expect(await build().resolve(person, { isCurrentUserCall: false })).toBe('winner');
		});
	});

	describe('cloud', () => {
		beforeEach(() => {
			globalConfig.deployment.type = 'cloud';
		});

		it('stores the dashboard id of a member', async () => {
			dashboardAnswers(DASHBOARD_ID.toUpperCase());

			const id = await build().resolve(person, { isCurrentUserCall: true });

			expect(id).toBe(DASHBOARD_ID);
			expect(externalHooks.run).toHaveBeenCalledWith('analytics.resolveDistinctId', [
				{ email: 'ada@example.com', distinctId: DASHBOARD_ID.toUpperCase() },
			]);
			expect(personRepository.replaceAnalyticsUserId).toHaveBeenCalledWith('u1', DASHBOARD_ID);
			expect(personRepository.recordAnalyticsUserIdCheck).toHaveBeenCalledWith('u1', {
				checkedAt: expect.any(Number),
				source: 'dashboard',
			});
			expect(postHog.captureForAnalyticsUser).not.toHaveBeenCalled();
		});

		it('replaces a minted id with the dashboard id and reports the replacement', async () => {
			dashboardAnswers(DASHBOARD_ID);

			const id = await build().resolve(
				{ ...person, analyticsUserId: MINTED_ID },
				{ isCurrentUserCall: true },
			);

			expect(id).toBe(DASHBOARD_ID);
			expect(postHog.captureForAnalyticsUser).toHaveBeenCalledWith({
				analyticsUserId: DASHBOARD_ID,
				event: 'analytics_id_replaced',
				properties: { previous_distinct_id: MINTED_ID },
			});
		});

		it('keeps the stored id when another person holds the dashboard id', async () => {
			dashboardAnswers(DASHBOARD_ID);
			personRepository.replaceAnalyticsUserId.mockResolvedValue('taken');

			const id = await build().resolve(
				{ ...person, analyticsUserId: MINTED_ID },
				{ isCurrentUserCall: true },
			);

			expect(id).toBe(MINTED_ID);
			expect(postHog.captureForAnalyticsUser).not.toHaveBeenCalled();
		});

		it('mints after a "not a member" answer', async () => {
			dashboardAnswers(null);

			const id = await build().resolve(person, { isCurrentUserCall: true });

			expect(id).toMatch(UUID_V7);
			expect(personRepository.setAnalyticsUserIdIfUnset).toHaveBeenCalledTimes(1);
			expect(personRepository.recordAnalyticsUserIdCheck).toHaveBeenCalledWith('u1', {
				checkedAt: expect.any(Number),
				source: 'minted',
			});
		});

		it.each([
			['the hook leaves the id undefined', () => dashboardAnswers(undefined)],
			['the hook sets an id that is not a UUID', () => dashboardAnswers('not-a-uuid')],
			['the hook is missing', () => externalHooks.hasHook.mockReturnValue(false)],
			[
				'the hook throws',
				() => {
					externalHooks.hasHook.mockReturnValue(true);
					externalHooks.run.mockRejectedValue(new Error('timeout'));
				},
			],
		])('stores and mints nothing when %s', async (_label, arrange) => {
			arrange();

			expect(await build().resolve(person, { isCurrentUserCall: true })).toBeNull();
			expect(personRepository.setAnalyticsUserIdIfUnset).not.toHaveBeenCalled();
			expect(personRepository.replaceAnalyticsUserId).not.toHaveBeenCalled();
			expect(personRepository.recordAnalyticsUserIdCheck).not.toHaveBeenCalled();
		});

		it('asks nothing and mints nothing outside a current-user call', async () => {
			dashboardAnswers(DASHBOARD_ID);

			expect(await build().resolve(person, { isCurrentUserCall: false })).toBeNull();
			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		it('never asks again for an id that the dashboard decided', async () => {
			dashboardAnswers(MINTED_ID);
			const stored: AnalyticsUserIdPerson = {
				...person,
				analyticsUserId: DASHBOARD_ID,
				settings: { analyticsUserIdCheck: { checkedAt: 0, source: 'dashboard' } },
			};

			expect(await build().resolve(stored, { isCurrentUserCall: true })).toBe(DASHBOARD_ID);
			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		it('asks again for a minted id at most once a day', async () => {
			dashboardAnswers(null);
			const recent: AnalyticsUserIdPerson = {
				...person,
				analyticsUserId: MINTED_ID,
				settings: { analyticsUserIdCheck: { checkedAt: Date.now(), source: 'minted' } },
			};
			const stale: AnalyticsUserIdPerson = {
				...recent,
				settings: {
					analyticsUserIdCheck: { checkedAt: Date.now() - 2 * DAY_MS, source: 'minted' },
				},
			};

			await build().resolve(recent, { isCurrentUserCall: true });
			expect(externalHooks.run).not.toHaveBeenCalled();

			expect(await build().resolve(stale, { isCurrentUserCall: true })).toBe(MINTED_ID);
			expect(externalHooks.run).toHaveBeenCalledTimes(1);
		});
	});

	describe('resolveCurrentUser', () => {
		it('shares one dashboard call between concurrent resolves of one person', async () => {
			globalConfig.deployment.type = 'cloud';
			dashboardAnswers(DASHBOARD_ID);
			personRepository.findById.mockResolvedValue(mock<Person>({ ...person }));
			const service = build();

			const ids = await Promise.all([
				service.resolveCurrentUser('u1'),
				service.resolve(person, { isCurrentUserCall: true }),
			]);

			expect(ids).toEqual([DASHBOARD_ID, DASHBOARD_ID]);
			expect(externalHooks.run).toHaveBeenCalledTimes(1);
		});
	});

	describe('distinctIdForUser', () => {
		it('reads the person once and then serves the id from the cache', async () => {
			personRepository.findById.mockResolvedValue(
				mock<Person>({ ...person, analyticsUserId: MINTED_ID }),
			);
			const service = build();

			expect(await service.distinctIdForUser('u1')).toBe(MINTED_ID);
			expect(await service.distinctIdForUser('u1')).toBe(MINTED_ID);
			expect(personRepository.findById).toHaveBeenCalledTimes(1);
		});

		it('returns null for an account that is not a person', async () => {
			personRepository.findById.mockResolvedValue(null);

			expect(await build().distinctIdForUser('agent-1')).toBeNull();
		});
	});
});

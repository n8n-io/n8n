import { Logger } from '@n8n/backend-common';
import { PostHogClient, type NewProjectIdentityProvider } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { PersonRepository } from '@n8n/db';
import type { Person } from '@n8n/db';
import { Service } from '@n8n/di';
import { v7 as uuidv7 } from 'uuid';

import { ExternalHooks } from '@/external-hooks';

const DASHBOARD_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The same as the flag cache. A replaced id reaches this process within this time. */
const ID_CACHE_TTL_MS = 10 * 60 * 1000;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type DashboardAnswer = string | null | 'no-answer';

export type AnalyticsUserIdPerson = Pick<Person, 'id' | 'email' | 'analyticsUserId' | 'settings'>;

/**
 * Returns the analytics user id of a person: one lowercase UUIDv7 that PostHog
 * and the cloud dashboard share.
 *
 * Telemetry off: the resolver mints nothing and asks nothing.
 * Self-hosted: the stored id, else a minted UUIDv7.
 * Cloud: the dashboard decides the id of an organization member, through the
 * `analytics.resolveDistinctId` external hook. The resolver mints only after the
 * dashboard answers "not a member". With no answer, it stores nothing.
 */
@Service()
export class AnalyticsUserIdService implements NewProjectIdentityProvider {
	private readonly idCache = new Map<string, { id: string; expiresAt: number }>();

	/** Concurrent current-user resolves of one person share one dashboard call. */
	private readonly inFlight = new Map<string, Promise<string | null>>();

	constructor(
		private readonly logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly externalHooks: ExternalHooks,
		private readonly personRepository: PersonRepository,
		private readonly postHog: PostHogClient,
	) {}

	/**
	 * `isCurrentUserCall` is true for login, `GET /rest/login`, owner setup and
	 * invite accept. Only these calls may ask the dashboard.
	 */
	async resolve(
		person: AnalyticsUserIdPerson,
		{ isCurrentUserCall }: { isCurrentUserCall: boolean },
	): Promise<string | null> {
		const stored = person.analyticsUserId ?? null;

		if (!this.globalConfig.diagnostics.enabled) return stored;

		const running = this.inFlight.get(person.id);
		if (running) return await running;

		const pending = this.resolveEnabled(person, stored, isCurrentUserCall);
		this.inFlight.set(person.id, pending);
		try {
			const id = await pending;
			if (id) this.idCache.set(person.id, { id, expiresAt: Date.now() + ID_CACHE_TTL_MS });
			return id;
		} finally {
			this.inFlight.delete(person.id);
		}
	}

	/**
	 * A current-user resolve for callers that hold only a user id. Owner setup
	 * uses it, because its telemetry can run before the response resolves the id.
	 */
	async resolveCurrentUser(userId: string): Promise<string | null> {
		const person = await this.personRepository.findById(userId);
		if (!person) return null;
		return await this.resolve(person, { isCurrentUserCall: true });
	}

	/**
	 * For callers that hold only a user id, such as event tracking. It never asks
	 * the dashboard. The cache keeps the user lookup off the hot path.
	 */
	async distinctIdForUser(userId: string): Promise<string | null> {
		const cached = this.idCache.get(userId);
		if (cached && cached.expiresAt > Date.now()) return cached.id;

		const person = await this.personRepository.findById(userId);
		if (!person) return null;

		return await this.resolve(person, { isCurrentUserCall: false });
	}

	private async resolveEnabled(
		person: AnalyticsUserIdPerson,
		stored: string | null,
		isCurrentUserCall: boolean,
	): Promise<string | null> {
		if (!this.isCloud()) return stored ?? (await this.mint(person.id));

		if (!isCurrentUserCall || (stored && !this.dashboardCheckIsDue(person))) return stored;

		const answer = await this.askDashboard(person.email);

		if (answer === 'no-answer') return stored;

		if (answer === null) {
			const id = stored ?? (await this.mint(person.id));
			await this.recordCheck(person.id, 'minted');
			return id;
		}

		if (answer === stored) {
			await this.recordCheck(person.id, 'dashboard');
			return stored;
		}

		const result = await this.personRepository.replaceAnalyticsUserId(person.id, answer);
		if (result === 'taken') {
			this.logger.warn(
				'Analytics user id from the dashboard belongs to another user. Keeping the stored id.',
				{ userId: person.id },
			);
			return stored;
		}

		await this.recordCheck(person.id, 'dashboard');

		if (stored) {
			this.postHog.captureForAnalyticsUser({
				analyticsUserId: answer,
				event: 'analytics_id_replaced',
				properties: { previous_distinct_id: stored },
			});
		}

		return answer;
	}

	private isCloud() {
		return this.globalConfig.deployment.type === 'cloud';
	}

	/**
	 * An id that the dashboard decided is final. A minted id gets a new check
	 * once a day, because the person can join the organization later.
	 */
	private dashboardCheckIsDue(person: AnalyticsUserIdPerson) {
		const check = person.settings?.analyticsUserIdCheck;
		if (!check) return true;
		if (check.source === 'dashboard') return false;
		return Date.now() - check.checkedAt > DASHBOARD_CHECK_INTERVAL_MS;
	}

	/** Returns the id, `null` for "not a member", or `'no-answer'`. */
	private async askDashboard(email: string): Promise<DashboardAnswer> {
		if (!this.externalHooks.hasHook('analytics.resolveDistinctId')) return 'no-answer';

		const context: { email: string; distinctId?: string | null } = {
			email: email.toLowerCase(),
		};
		try {
			await this.externalHooks.run('analytics.resolveDistinctId', [context]);
		} catch (error) {
			this.logger.debug('The analytics user id hook failed', { error });
			return 'no-answer';
		}

		const { distinctId } = context;
		if (distinctId === undefined) return 'no-answer';
		if (distinctId === null) return null;

		const normalized = String(distinctId).toLowerCase();
		if (!UUID_PATTERN.test(normalized)) {
			this.logger.warn('The dashboard returned an analytics user id that is not a UUID');
			return 'no-answer';
		}
		return normalized;
	}

	private async recordCheck(personId: string, source: 'minted' | 'dashboard') {
		await this.personRepository.recordAnalyticsUserIdCheck(personId, {
			checkedAt: Date.now(),
			source,
		});
	}

	/** The database accepts one write. The re-read returns the winner of a race. */
	private async mint(personId: string): Promise<string | null> {
		return await this.personRepository.setAnalyticsUserIdIfUnset(personId, uuidv7());
	}
}

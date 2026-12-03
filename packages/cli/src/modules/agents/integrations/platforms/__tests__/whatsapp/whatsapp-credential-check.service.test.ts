import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { UrlService } from '@n8n/backend-services';
import type { AgentsConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { NotFoundError } from '@n8n/errors';
import { createHmac } from 'node:crypto';
import { mock } from 'vitest-mock-extended';

import type { AgentCredentialLookupService } from '../../../agent-credential-lookup.service';
import { WhatsAppCredentialCheckService } from '../../whatsapp/whatsapp-credential-check.service';

const PROJECT_ID = 'project-1';
const CREDENTIAL_ID = 'cred-1';
const PHONE_NUMBER_ID = '1234567890';
const BUSINESS_ACCOUNT_ID = '9876543210';
const ACCESS_TOKEN = 'an-access-token';
const APP_SECRET = 'an-app-secret';
const HOUR_MS = 60 * 60 * 1000;

const user = mock<User>({ id: 'user-1' });

const workingCredential = {
	accessToken: ACCESS_TOKEN,
	phoneNumberId: PHONE_NUMBER_ID,
	businessAccountId: BUSINESS_ACCOUNT_ID,
	appSecret: APP_SECRET,
};

interface RequestOptions {
	url: string;
	qs: Record<string, string>;
	headers: Record<string, string>;
}

interface GraphReply {
	statusCode: number;
	body: unknown;
}

type Route =
	| 'phone'
	| 'debugToken'
	| 'phoneNumbers'
	| 'profile'
	| 'businesses'
	| 'systemUsers'
	| 'subscribedApps'
	| 'subscriptions';

const ok = (body: unknown): GraphReply => ({ statusCode: 200, body });

function routeOf(url: string): Route {
	if (url.endsWith('/debug_token')) return 'debugToken';
	if (url.endsWith('/phone_numbers')) return 'phoneNumbers';
	if (url.endsWith('/businesses')) return 'businesses';
	if (url.endsWith('/system_users')) return 'systemUsers';
	if (url.endsWith('/subscribed_apps')) return 'subscribedApps';
	if (url.endsWith('/subscriptions')) return 'subscriptions';
	if (url.endsWith('/whatsapp_business_profile')) return 'profile';
	return 'phone';
}

describe('WhatsAppCredentialCheckService', () => {
	let credentialLookup: ReturnType<typeof mock<AgentCredentialLookupService>>;
	let request: ReturnType<typeof vi.fn>;
	let service: WhatsAppCredentialCheckService;
	let replies: Record<Route, (options: RequestOptions) => Promise<GraphReply>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let agentsConfig: AgentsConfig;

	beforeEach(() => {
		credentialLookup = mock<AgentCredentialLookupService>();
		credentialLookup.decryptForUser.mockResolvedValue(workingCredential);

		replies = {
			phone: async () =>
				ok({ display_phone_number: '+1 555-010-0199', verified_name: 'Acme Corp' }),
			debugToken: async () => ok({ data: { expires_at: 0 } }),
			phoneNumbers: async () => ok({ data: [{ id: 'other-number' }, { id: PHONE_NUMBER_ID }] }),
			businesses: async () => ok({ data: [{ id: 'business-1' }] }),
			systemUsers: async () => ok({ data: [{ id: 'sys-1', role: 'ADMIN' }] }),
			subscribedApps: async () => ok({ data: [] }),
			subscriptions: async () => ok({ data: [] }),
			profile: async () =>
				ok({
					data: [
						{
							about: 'Short status',
							description: 'Longer description',
							profile_picture_url: 'https://cdn.example.com/picture.jpg',
						},
					],
				}),
		};
		request = vi.fn(
			async (options: RequestOptions) => await replies[routeOf(options.url)](options),
		);

		const outboundHttp = mock<OutboundHttp>();
		outboundHttp.requests.mockReturnValue(mock({ request }) as never);
		logger = mock<Logger>();
		agentsConfig = mock<AgentsConfig>({ whatsAppAllowTemporaryToken: false });
		service = new WhatsAppCredentialCheckService(
			credentialLookup,
			outboundHttp,
			logger,
			agentsConfig,
			mock<UrlService>({ getWebhookBaseUrl: () => 'https://n8n.example.com/' }),
		);
	});

	const check = async () => await service.check(user, PROJECT_ID, CREDENTIAL_ID);

	const callsTo = (route: Route) =>
		request.mock.calls
			.map(([options]) => options as RequestOptions)
			.filter((options) => routeOf(options.url) === route);

	it('looks up the credential for the caller with the WhatsApp credential type', async () => {
		await check();

		expect(credentialLookup.decryptForUser).toHaveBeenCalledWith(
			user,
			PROJECT_ID,
			CREDENTIAL_ID,
			'whatsAppBotApi',
		);
	});

	it('throws NotFoundError when the caller cannot use the credential', async () => {
		credentialLookup.decryptForUser.mockResolvedValue(null);

		await expect(check()).rejects.toThrow(NotFoundError);
		expect(request).not.toHaveBeenCalled();
	});

	it('rejects a token from an Employee system user', async () => {
		replies.debugToken = async () =>
			ok({ data: { expires_at: 0, type: 'SYSTEM_USER', user_id: 'sys-1' } });
		replies.systemUsers = async () => ok({ data: [{ id: 'sys-1', role: 'EMPLOYEE' }] });
		replies.phoneNumbers = async () => ({ statusCode: 403, body: { error: { code: 10 } } });

		expect(await check()).toEqual({ status: 'failed', reason: 'employeeSystemUser' });
	});

	it('finds an Employee system user on a later page of the business’s system users', async () => {
		replies.debugToken = async () =>
			ok({ data: { expires_at: 0, type: 'SYSTEM_USER', user_id: 'sys-1' } });
		let calls = 0;
		replies.systemUsers = async () => {
			calls++;
			return calls === 1
				? ok({
						data: [{ id: 'sys-2', role: 'ADMIN' }],
						paging: { cursors: { after: 'cursor-1' }, next: 'https://graph.example.com/next' },
					})
				: ok({ data: [{ id: 'sys-1', role: 'EMPLOYEE' }] });
		};

		expect(await check()).toEqual({ status: 'failed', reason: 'employeeSystemUser' });
		expect(calls).toBe(2);
	});

	describe('when Meta does not give the system user role', () => {
		const systemUserToken = () =>
			ok({ data: { expires_at: 0, type: 'SYSTEM_USER', user_id: 'sys-1' } });

		beforeEach(() => {
			replies.debugToken = async () => systemUserToken();
			replies.systemUsers = async () => ({ statusCode: 403, body: { error: { code: 10 } } });
		});

		it.each([10, 200, 299])('reports insufficient access on permission error %i', async (code) => {
			replies.subscribedApps = async () => ({ statusCode: 403, body: { error: { code } } });
			replies.phone = async () => ({ statusCode: 403, body: { error: { code } } });

			expect(await check()).toEqual({ status: 'failed', reason: 'insufficientAccess' });
		});

		describe('when Meta cannot load the account for the token', () => {
			const notLoadable = (): GraphReply => ({
				statusCode: 400,
				body: { error: { code: 100, error_subcode: 33 } },
			});

			beforeEach(() => {
				replies.subscribedApps = async () => notLoadable();
			});

			it('reports insufficient access when the phone number does not load either', async () => {
				replies.phone = async () => notLoadable();

				expect(await check()).toEqual({ status: 'failed', reason: 'insufficientAccess' });
			});

			it('reports a mismatch when the phone number loads, because the account ID is wrong', async () => {
				replies.phoneNumbers = async () => notLoadable();

				expect(await check()).toEqual({ status: 'failed', reason: 'mismatch' });
			});

			it('reports Meta as unreachable when the phone read hits an outage', async () => {
				replies.phone = async () => ({ statusCode: 500, body: {} });

				expect(await check()).toEqual({ status: 'failed', reason: 'unreachable' });
			});
		});

		it.each([
			['an expired token', { statusCode: 400, body: { error: { code: 190 } } }],
			['an outage', { statusCode: 500, body: {} }],
			['an unrelated error', { statusCode: 400, body: { error: { code: 100 } } }],
		])('does not report insufficient access on %s', async (_name, reply) => {
			replies.subscribedApps = async () => reply;

			expect((await check()).status).toBe('ok');
		});

		it('passes when the probe cannot reach Meta', async () => {
			replies.subscribedApps = async () => {
				throw new Error('socket hang up');
			};

			expect((await check()).status).toBe('ok');
		});

		it('does not probe a token that is not a system user token', async () => {
			replies.debugToken = async () => ok({ data: { expires_at: 0 } });

			await check();

			expect(callsTo('subscribedApps')).toHaveLength(0);
		});

		it('does not probe when Meta gives the role', async () => {
			replies.systemUsers = async () => ok({ data: [{ id: 'sys-1', role: 'ADMIN' }] });

			await check();

			expect(callsTo('subscribedApps')).toHaveLength(0);
		});
	});

	describe('token permissions', () => {
		it.each([['whatsapp_business_management'], ['whatsapp_business_messaging']])(
			'reports missing permissions when the token lacks %s',
			async (missing) => {
				const scopes = ['whatsapp_business_management', 'whatsapp_business_messaging'].filter(
					(scope) => scope !== missing,
				);
				replies.debugToken = async () => ok({ data: { expires_at: 0, scopes } });

				expect(await check()).toEqual({ status: 'failed', reason: 'missingPermissions' });
			},
		);

		it('accepts a token with both WhatsApp permissions', async () => {
			replies.debugToken = async () =>
				ok({
					data: {
						expires_at: 0,
						scopes: [
							'business_management',
							'whatsapp_business_management',
							'whatsapp_business_messaging',
						],
					},
				});

			expect((await check()).status).toBe('ok');
		});

		it.each([
			['does not list them', { expires_at: 0 }],
			['lists none', { expires_at: 0, scopes: [] }],
		])('does not report missing permissions when Meta %s', async (_name, data) => {
			replies.debugToken = async () => ok({ data });

			expect((await check()).status).toBe('ok');
		});

		it('reports an Employee system user before missing permissions', async () => {
			replies.debugToken = async () =>
				ok({
					data: {
						expires_at: 0,
						type: 'SYSTEM_USER',
						user_id: 'sys-1',
						scopes: ['whatsapp_business_messaging'],
					},
				});
			replies.systemUsers = async () => ok({ data: [{ id: 'sys-1', role: 'EMPLOYEE' }] });

			expect(await check()).toEqual({ status: 'failed', reason: 'employeeSystemUser' });
		});
	});

	it('accepts a token from an Admin system user', async () => {
		replies.debugToken = async () =>
			ok({ data: { expires_at: 0, type: 'SYSTEM_USER', user_id: 'sys-1' } });

		expect((await check()).status).toBe('ok');
	});

	it.each([
		['access token', 'accessToken'],
		['phone number ID', 'phoneNumberId'],
		['business account ID', 'businessAccountId'],
		['app secret', 'appSecret'],
	])('reports an incomplete credential with no %s without asking Meta', async (_label, field) => {
		credentialLookup.decryptForUser.mockResolvedValue({ ...workingCredential, [field]: '  ' });

		expect(await check()).toEqual({ status: 'failed', reason: 'incomplete' });
		expect(request).not.toHaveBeenCalled();
	});

	it('sends an appsecret_proof that is the HMAC-SHA256 of the token with the app secret', async () => {
		await check();

		const expectedProof = createHmac('sha256', APP_SECRET).update(ACCESS_TOKEN).digest('hex');
		for (const route of ['phone', 'debugToken', 'phoneNumbers', 'profile'] as const) {
			const [options] = callsTo(route);
			expect(options.qs.appsecret_proof).toBe(expectedProof);
			expect(options.headers.Authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
		}
	});

	it('trims credential fields before it uses them', async () => {
		credentialLookup.decryptForUser.mockResolvedValue({
			accessToken: ` ${ACCESS_TOKEN} `,
			phoneNumberId: ` ${PHONE_NUMBER_ID} `,
			businessAccountId: ` ${BUSINESS_ACCOUNT_ID} `,
			appSecret: ` ${APP_SECRET} `,
		});

		expect(await check()).toMatchObject({ status: 'ok' });
		const [phone] = callsTo('phone');
		expect(phone.url).toMatch(new RegExp(`/${PHONE_NUMBER_ID}$`));
		expect(phone.qs.appsecret_proof).toBe(
			createHmac('sha256', APP_SECRET).update(ACCESS_TOKEN).digest('hex'),
		);
	});

	it('reports a mismatch when Meta refuses the phone number request', async () => {
		replies.phone = async () => ({ statusCode: 400, body: { error: { code: 100 } } });

		expect(await check()).toEqual({ status: 'failed', reason: 'mismatch' });
		expect(callsTo('phoneNumbers')).toHaveLength(0);
	});

	it('reports Meta as unreachable when the phone number request returns a server error', async () => {
		replies.phone = async () => ({ statusCode: 503, body: {} });

		expect(await check()).toEqual({ status: 'failed', reason: 'unreachable' });
	});

	it('reports Meta as unreachable when the request throws', async () => {
		replies.phone = async () => {
			throw new Error('ENOTFOUND');
		};

		expect(await check()).toEqual({ status: 'failed', reason: 'unreachable' });
	});

	it('logs only a sanitized message when the request throws', async () => {
		const proof = createHmac('sha256', APP_SECRET).update(ACCESS_TOKEN).digest('hex');
		replies.phone = async () => {
			throw Object.assign(
				new Error(
					`connect ETIMEDOUT https://graph.facebook.com/v25.0/${PHONE_NUMBER_ID}?appsecret_proof=${proof}`,
				),
				{ config: { headers: { Authorization: `Bearer ${ACCESS_TOKEN}` } } },
			);
		};

		await check();

		const logged = JSON.stringify(logger.debug.mock.calls);
		expect(logged).toContain('connect ETIMEDOUT');
		expect(logged).not.toContain(ACCESS_TOKEN);
		expect(logged).not.toContain(proof);
	});

	it('reports a temporary token when the token expires within 48 hours', async () => {
		const expiresAt = Math.floor((Date.now() + 24 * HOUR_MS) / 1000);
		replies.debugToken = async () => ok({ data: { expires_at: expiresAt } });

		expect(await check()).toEqual({ status: 'failed', reason: 'temporaryToken' });
	});

	it('passes a token that expires within 48 hours when temporary tokens are allowed', async () => {
		agentsConfig.whatsAppAllowTemporaryToken = true;
		const expiresAt = Math.floor((Date.now() + 24 * HOUR_MS) / 1000);
		replies.debugToken = async () => ok({ data: { expires_at: expiresAt } });

		expect(await check()).toMatchObject({ status: 'ok' });
	});

	it('passes a token that expires after 48 hours', async () => {
		const expiresAt = Math.floor((Date.now() + 60 * 24 * HOUR_MS) / 1000);
		replies.debugToken = async () => ok({ data: { expires_at: expiresAt } });

		expect(await check()).toMatchObject({ status: 'ok' });
	});

	it('passes a token that Meta reports never expires', async () => {
		replies.debugToken = async () => ok({ data: { expires_at: 0 } });

		expect(await check()).toMatchObject({ status: 'ok' });
	});

	it('passes when the token expiry request fails', async () => {
		replies.debugToken = async () => {
			throw new Error('ECONNRESET');
		};

		expect(await check()).toMatchObject({ status: 'ok' });
	});

	it('inspects the token itself in the expiry request', async () => {
		await check();

		const [debugToken] = callsTo('debugToken');
		expect(debugToken.qs.input_token).toBe(ACCESS_TOKEN);
	});

	it('reports a mismatch when the phone number is not in the business account', async () => {
		replies.phoneNumbers = async () => ok({ data: [{ id: 'other-number' }] });

		expect(await check()).toEqual({ status: 'failed', reason: 'mismatch' });
	});

	it('finds the phone number on a later page of the business account’s phone numbers and stops', async () => {
		replies.phoneNumbers = async (options) => {
			if (!options.qs.after) {
				return ok({
					data: [{ id: 'other-number-1' }],
					paging: { cursors: { after: 'cursor-1' }, next: 'https://graph.example.com/page-2' },
				});
			}
			if (options.qs.after === 'cursor-1') {
				return ok({
					data: [{ id: PHONE_NUMBER_ID }],
					paging: { cursors: { after: 'cursor-2' }, next: 'https://graph.example.com/page-3' },
				});
			}
			return ok({ data: [{ id: 'other-number-3' }] });
		};

		expect(await check()).toMatchObject({ status: 'ok' });
		expect(callsTo('phoneNumbers').map((call) => call.qs.after)).toEqual([undefined, 'cursor-1']);
	});

	it('follows the after cursor from paging.next when paging.cursors is absent', async () => {
		replies.phoneNumbers = async (options) => {
			if (!options.qs.after) {
				return ok({
					data: [{ id: 'other-number-1' }],
					paging: {
						next: `https://graph.facebook.com/v25.0/${BUSINESS_ACCOUNT_ID}/phone_numbers?fields=id&limit=100&after=cursor-from-url`,
					},
				});
			}
			return ok({ data: [{ id: PHONE_NUMBER_ID }] });
		};

		expect(await check()).toMatchObject({ status: 'ok' });
		expect(callsTo('phoneNumbers').map((call) => call.qs.after)).toEqual([
			undefined,
			'cursor-from-url',
		]);
	});

	it('reports a mismatch when the phone number is absent across all pages', async () => {
		replies.phoneNumbers = async (options) =>
			!options.qs.after
				? ok({
						data: [{ id: 'other-number-1' }],
						paging: { cursors: { after: 'cursor-1' }, next: 'https://graph.example.com/page-2' },
					})
				: ok({ data: [{ id: 'other-number-2' }] });

		expect(await check()).toEqual({ status: 'failed', reason: 'mismatch' });
		expect(callsTo('phoneNumbers')).toHaveLength(2);
	});

	it('stops walking phone number pages at the page limit', async () => {
		let page = 0;
		replies.phoneNumbers = async () => {
			page++;
			return ok({
				data: [{ id: `other-number-${page}` }],
				paging: {
					cursors: { after: `cursor-${page}` },
					next: `https://graph.example.com/page-${page + 1}`,
				},
			});
		};

		expect(await check()).toEqual({ status: 'failed', reason: 'mismatch' });
		expect(callsTo('phoneNumbers')).toHaveLength(20);
	});

	it('stops walking phone number pages when cursors cycle', async () => {
		replies.phoneNumbers = async (options) => {
			const next = options.qs.after === 'cursor-a' ? 'cursor-b' : 'cursor-a';
			return ok({
				data: [{ id: 'other-number' }],
				paging: {
					cursors: { after: next },
					next: `https://graph.example.com/${next}`,
				},
			});
		};

		expect(await check()).toEqual({ status: 'failed', reason: 'mismatch' });
		expect(callsTo('phoneNumbers').map((call) => call.qs.after)).toEqual([
			undefined,
			'cursor-a',
			'cursor-b',
		]);
	});

	it('reports Meta as unreachable when a later phone numbers page returns a server error', async () => {
		replies.phoneNumbers = async (options) =>
			!options.qs.after
				? ok({
						data: [{ id: 'other-number-1' }],
						paging: { cursors: { after: 'cursor-1' }, next: 'https://graph.example.com/page-2' },
					})
				: { statusCode: 503, body: {} };

		expect(await check()).toEqual({ status: 'failed', reason: 'unreachable' });
	});

	it('reports a mismatch when the business account response lists no phone numbers', async () => {
		replies.phoneNumbers = async () => ok({});

		expect(await check()).toEqual({ status: 'failed', reason: 'mismatch' });
	});

	it('reports a mismatch when Meta refuses the business account request', async () => {
		replies.phoneNumbers = async () => ({ statusCode: 403, body: { error: { code: 200 } } });

		expect(await check()).toEqual({ status: 'failed', reason: 'mismatch' });
	});

	it('reports Meta as unreachable when the business account request returns a server error', async () => {
		replies.phoneNumbers = async () => ({ statusCode: 500, body: {} });

		expect(await check()).toEqual({ status: 'failed', reason: 'unreachable' });
	});

	it('returns the business profile when every check passes', async () => {
		expect(await check()).toEqual({
			status: 'ok',
			profile: {
				verifiedName: 'Acme Corp',
				displayPhoneNumber: '+1 555-010-0199',
				description: 'Longer description',
				profilePictureUrl: 'https://cdn.example.com/picture.jpg',
			},
		});
	});

	it('uses the about text when the profile has no description', async () => {
		replies.profile = async () => ok({ data: [{ about: 'Short status' }] });

		expect(await check()).toEqual({
			status: 'ok',
			profile: {
				verifiedName: 'Acme Corp',
				displayPhoneNumber: '+1 555-010-0199',
				description: 'Short status',
				profilePictureUrl: undefined,
			},
		});
	});

	it.each([
		[
			'throws',
			async () => {
				throw new Error('ETIMEDOUT');
			},
		],
		['is refused', async () => ({ statusCode: 400, body: {} })],
	])(
		'still passes with only the phone details when the profile request %s',
		async (_label, reply) => {
			replies.profile = reply;

			expect(await check()).toEqual({
				status: 'ok',
				profile: {
					verifiedName: 'Acme Corp',
					displayPhoneNumber: '+1 555-010-0199',
					description: undefined,
					profilePictureUrl: undefined,
				},
			});
		},
	);

	describe('matchCallbackUrl', () => {
		const AGENT_ID = 'agent-1';
		const ownUrl = `https://n8n.example.com/rest/projects/${PROJECT_ID}/agents/v2/${AGENT_ID}/webhooks/whatsapp`;
		const run = async () =>
			await service.matchCallbackUrl(user, PROJECT_ID, CREDENTIAL_ID, AGENT_ID);
		const withSubscriptions = (data: unknown[]) => {
			replies.debugToken = async () => ok({ data: { expires_at: 0, app_id: 'app-1' } });
			replies.subscriptions = async () => ok({ data });
		};

		it('matches when the credential’s app holds this agent’s callback URL', async () => {
			withSubscriptions([{ object: 'whatsapp_business_account', callback_url: ownUrl }]);

			expect(await run()).toBe('match');
		});

		it('matches when the held callback URL ends with a slash', async () => {
			withSubscriptions([{ object: 'whatsapp_business_account', callback_url: `${ownUrl}/` }]);

			expect(await run()).toBe('match');
		});

		it('does not match when the credential’s app holds another callback URL', async () => {
			withSubscriptions([
				{ object: 'whatsapp_business_account', callback_url: 'https://other.example.com/hook' },
			]);

			expect(await run()).toBe('mismatch');
		});

		it('does not match when the credential’s app holds this agent’s path on another host', async () => {
			withSubscriptions([
				{
					object: 'whatsapp_business_account',
					callback_url: ownUrl.replace('n8n.example.com', 'old-tunnel.example.com'),
				},
			]);

			expect(await run()).toBe('mismatch');
		});

		it('does not match when the credential’s app has no WhatsApp callback URL', async () => {
			withSubscriptions([]);

			expect(await run()).toBe('mismatch');
		});

		it('is unknown when Meta does not answer', async () => {
			replies.debugToken = async () => ok({ data: { expires_at: 0, app_id: 'app-1' } });
			replies.subscriptions = async () => ({ statusCode: 500, body: {} });

			expect(await run()).toBe('unknown');
		});

		it('is unknown when the token does not name its app', async () => {
			replies.debugToken = async () => ok({ data: { expires_at: 0 } });

			expect(await run()).toBe('unknown');
		});
	});
});

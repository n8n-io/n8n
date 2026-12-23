import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type { AuthenticatedRequest, Person } from '@n8n/db';
import { GLOBAL_OWNER_ROLE, InvalidAuthTokenRepository, PersonRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { createHash } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { JsonWebTokenError, TokenExpiredError } from 'jsonwebtoken';
import escapeRegExp from 'lodash/escapeRegExp';
import type { StringValue as TimeUnitValue } from 'ms';

import { AUTH_COOKIE_NAME, RESPONSE_ERROR_MESSAGES } from '@/constants';
import { AuthError, ForbiddenError } from '@n8n/errors';
import type { AuthRequestRejectionReason } from '@/events/maps/relay.event-map';
import type { PushSession } from '@/push/types';
import type { UserLike } from '@/types/user-like.types';
import { getRoutePattern } from '@/utils/route-pattern';
import { License } from '@/license';
import { MfaService } from '@/mfa/mfa.service';
import {
	JwtService,
	UrlService,
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	EventService,
	// EOF Experiment cleanup
} from '@n8n/backend-services';

interface AuthJwtPayload {
	/** User Id */
	id: string;
	/** This hash is derived from email and bcrypt of password */
	hash: string;
	/** This is a client generated unique string to prevent session hijacking */
	browserId?: string;
	/** This indicates if mfa was used during the creation of this token */
	usedMfa?: boolean;
	/** This indicates if the session originated from an embed login (cross-site cookie required) */
	isEmbed?: boolean;
}

interface IssuedJWT extends AuthJwtPayload {
	exp: number;
}

/**
 * A valid signature proves only that this instance signed the token, not that
 * it signed it as a session token. Narrowing to `IssuedJWT` promises the type
 * of every field, and the callers act on those types rather than re-check them:
 * `exp` bounds the session (`jwt.verify` treats a token without one as
 * unbounded), `usedMfa` decides the MFA gate, `isEmbed` relaxes the cookie to
 * `SameSite=None`, and `browserId` binds the session to one browser. So check
 * each one, and require a present optional claim to hold its declared type.
 */
function isIssuedJWT(payload: unknown): payload is IssuedJWT {
	if (!isRecord(payload)) return false;
	const { id, hash, exp, browserId, usedMfa, isEmbed } = payload;
	return (
		typeof id === 'string' &&
		id.length > 0 &&
		typeof hash === 'string' &&
		Number.isFinite(exp) &&
		(browserId === undefined || typeof browserId === 'string') &&
		(usedMfa === undefined || typeof usedMfa === 'boolean') &&
		(isEmbed === undefined || typeof isEmbed === 'boolean')
	);
}

interface PasswordResetToken {
	sub: string;
	hash: string;
}

interface CreateAuthMiddlewareOptions {
	/**
	 * If true, MFA is not enforced
	 */
	allowSkipMFA: boolean;
	/**
	 * If true, authentication becomes optional in preview mode
	 */
	allowSkipPreviewAuth?: boolean;
	/**
	 * If true, the middleware will not throw an error if authentication fails
	 * and will instead call next() regardless of authentication status.
	 * Use this for endpoints that should return different data for authenticated vs unauthenticated users.
	 */
	allowUnauthenticated?: boolean;
}

interface EmailChangeToken {
	sub: string;
	newEmail: string;
	hash: string;
}

/** Thrown inside the auth middleware so its catch can tell an MFA rejection from an invalid session. */
class MfaNotUsedError extends AuthError {
	constructor() {
		super('MFA not used during authentication');
	}
}

function rejectionReasonOf(error: Error): AuthRequestRejectionReason {
	if (error instanceof TokenExpiredError) return 'session_expired';
	if (error instanceof MfaNotUsedError) return 'mfa';
	return 'session_invalid';
}

@Service()
export class AuthService {
	/**
	 * Endpoints exempt from the browser-id check on GET requests. Strings are
	 * matched exactly against `baseUrl + route path`; RegExps cover routes
	 * whose controller prefix carries resolved params (e.g. a `:projectId`
	 * that express substitutes into `req.baseUrl`).
	 */
	private skipBrowserIdCheckEndpoints: Array<string | RegExp>;

	constructor(
		private readonly eventService: EventService,
		private readonly globalConfig: GlobalConfig,
		private readonly logger: Logger,
		private readonly license: License,
		private readonly jwtService: JwtService,
		private readonly urlService: UrlService,
		private readonly personRepository: PersonRepository,
		private readonly invalidAuthTokenRepository: InvalidAuthTokenRepository,
		private readonly mfaService: MfaService,
	) {
		const restEndpoint = globalConfig.endpoints.rest;
		this.skipBrowserIdCheckEndpoints = [
			// we need to exclude push endpoint because we can't send custom header on websocket requests
			// TODO: Implement a custom handshake for push, to avoid having to send any data on querystring or headers
			`/${restEndpoint}/push`,

			// We need to exclude binary-data downloading endpoint because we can't send custom headers on `<embed>` tags
			`/${restEndpoint}/binary-data/`,

			// oAuth callback urls aren't called by the frontend. therefore we can't send custom header on these requests
			`/${restEndpoint}/oauth1-credential/callback`,
			`/${restEndpoint}/oauth2-credential/callback`,

			// The dynamic-credential authorize link is a top-level browser navigation
			// (link click / redirect), so it can't carry the browser-id header. The
			// GET method guard below keeps this GET-only; POST authorize is unaffected.
			`/${restEndpoint}/credentials/:id/authorize`,

			// Skip browser ID check for type files
			'/types/nodes.json',
			'/types/credentials.json',
			'/types/node-versions.json',
			'/types/nodes.:locale.json',
			'/types/credentials.:locale.json',
			'/mcp-oauth/authorize/',

			// Skip browser ID check for chat hub attachments
			`/${restEndpoint}/chat/conversations/:sessionId/messages/:messageId/attachments/:index`,

			// Skip browser ID check for Instance AI SSE endpoint — EventSource can't send custom headers
			`/${restEndpoint}/instance-ai/events/:threadId`,

			// Agent chat attachments render via <img> tags, which can't send the
			// browser-id header. The controller prefix carries a resolved
			// :projectId in req.baseUrl, so this one needs a pattern. It covers
			// both the agent preview chat and n8n Chat routes.
			new RegExp(
				`^/${escapeRegExp(restEndpoint)}/projects/[^/]+/agents/v2/:agentId/(?:n8n-)?chat/attachments/:attachmentId$`,
			),

			// System agent chat attachments (the Assistant agent) render via <img> tags too.
			`/${restEndpoint}/agents/system/:agentId/chat/attachments/:attachmentId`,
		];
	}

	createAuthMiddleware({
		allowSkipMFA,
		allowSkipPreviewAuth,
		allowUnauthenticated,
	}: CreateAuthMiddlewareOptions) {
		return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
			const token = req.cookies[AUTH_COOKIE_NAME];

			if (token) {
				try {
					const isInvalid = await this.invalidAuthTokenRepository.existsByToken(token, {});
					if (isInvalid) throw new AuthError('Unauthorized');

					const [user, { usedMfa }] = await this.resolveJwt(token, req, res);
					const mfaEnforced = await this.mfaService.isMFAEnforced();

					if (mfaEnforced && !usedMfa && !allowSkipMFA) {
						// If MFA is enforced, we need to check if the user has MFA enabled and used it during authentication
						if (user.mfaEnabled) {
							// If the user has MFA enforced, but did not use it during authentication, we need to throw an error
							throw new MfaNotUsedError();
						} else {
							// User doesn't have MFA enabled, but MFA is enforced
							// They need to set up MFA before accessing most endpoints
							if (allowUnauthenticated) {
								// Don't set req.user to avoid giving full access to semi-authenticated users
								// Instead, set a flag in authInfo to indicate MFA enrollment is required
								// This allows endpoints to handle this state appropriately (e.g., return public settings)
								req.authInfo = {
									usedMfa,
									mfaEnrollmentRequired: true,
								};
								return next();
							}

							// In this case we don't want to clear the cookie, to allow for MFA setup
							this.reportRejectedRequest(req, 'mfa', { id: user.id });
							res.status(401).json({ status: 'error', message: 'Unauthorized', mfaRequired: true });
							return;
						}
					}

					req.user = user;
					req.authInfo = {
						usedMfa,
					};
				} catch (error) {
					if (error instanceof JsonWebTokenError || error instanceof AuthError) {
						this.clearCookie(res);
						this.reportRejectedRequest(req, rejectionReasonOf(error), this.subjectOf(token, error));
					} else {
						throw error;
					}
				}
			}

			const isPreviewMode = process.env.N8N_PREVIEW_MODE === 'true';
			const shouldSkipAuth = (allowSkipPreviewAuth && isPreviewMode) || allowUnauthenticated;

			if (Object.hasOwn(req, 'user') && req.user) next();
			else if (shouldSkipAuth) next();
			else res.status(401).json({ status: 'error', message: 'Unauthorized' });
		};
	}

	/**
	 * Records a session cookie that a gate refused. The event is the only place an expired
	 * session gets counted: a session has no server-side moment of expiry of its own.
	 */
	private reportRejectedRequest(
		req: Request,
		reason: AuthRequestRejectionReason,
		user: UserLike | undefined,
	) {
		this.eventService.emit('auth-request-rejected', {
			...(user && { user }),
			method: req.method,
			endpoint: getRoutePattern(req),
			reason,
			statusCode: 401,
		});
	}

	/**
	 * The user id a refused cookie names, read without verifying the signature again. It is
	 * trusted only when the signature was already checked: an expired token, or a token the
	 * service refused after verifying it (revoked, stale hash, unknown user, MFA not used). A
	 * token with a bad signature or format names nobody.
	 */
	private subjectOf(token: string, error: Error): UserLike | undefined {
		if (error instanceof JsonWebTokenError && !(error instanceof TokenExpiredError)) return;

		const payload: unknown = this.jwtService.decodeUnverified(token);
		const id = isRecord(payload) && typeof payload.id === 'string' ? payload.id : undefined;
		return id === undefined ? undefined : { id };
	}

	/**
	 * Gates a route on the auth cookie's signature and expiry, without the revocation
	 * or user lookups, so a request costs no database query.
	 */
	createAssetAuthMiddleware() {
		return (req: Request, res: Response, next: NextFunction) => {
			const token = this.getCookieToken(req);

			if (token) {
				try {
					const payload = this.jwtService.verify<unknown>('session', token, {
						algorithms: ['HS256'],
					});
					if (this.isAuthJwtPayload(payload)) {
						next();
						return;
					}
				} catch {}
			}

			if (process.env.N8N_PREVIEW_MODE === 'true') {
				next();
				return;
			}

			res.sendStatus(404);
		};
	}

	/**
	 * Every JWT this instance signs shares one secret, so a valid signature alone does
	 * not make a token an auth cookie. Only that cookie carries both `id` and `hash`.
	 */
	private isAuthJwtPayload(payload: unknown): payload is AuthJwtPayload {
		return isRecord(payload) && typeof payload.id === 'string' && typeof payload.hash === 'string';
	}

	getCookieToken(req: Request) {
		// This models the behavior of an AuthenticatedRequest type having an optional cookies property of type Record<string, string>
		if (typeof req.cookies === 'object' && req.cookies !== null) {
			const cookies = req.cookies as Record<string, string | undefined>;
			return cookies[AUTH_COOKIE_NAME];
		}
		return undefined;
	}

	getBrowserId(req: Request) {
		// This models the behavior of APIRequest type having an optional browserId property of type string
		if ('browserId' in req && typeof req.browserId === 'string') {
			return req.browserId;
		}
		return undefined;
	}

	getMethod(req: Request) {
		return req.method;
	}

	getEndpoint(req: Request) {
		return req.route ? `${req.baseUrl}${req.route.path}` : req.baseUrl;
	}

	clearCookie(res: Response) {
		res.clearCookie(AUTH_COOKIE_NAME);
		// The form page auth cookies (`n8n-form-auth-*`) are NOT cleared here: their
		// names embed the workflow/execution they were minted for, and this response
		// can neither read them (they're scoped to the form-waiting path) nor clear a
		// cookie without naming it exactly. They are httpOnly, expire within an hour,
		// and a session for a different user overrides them on the form pages.
	}

	/** Describes the session of a request that already passed the auth middleware. */
	getSession(req: AuthenticatedRequest): PushSession | undefined {
		const token = this.getCookieToken(req);
		const payload: unknown = token && this.jwtService.decodeUnverified(token);
		if (!isIssuedJWT(payload)) return undefined;
		return { browserId: payload.browserId, expiresAt: new Date(payload.exp * 1000) };
	}

	/** Whether the session of a request ended after the request passed the auth middleware. */
	async hasSessionEnded(req: AuthenticatedRequest): Promise<boolean> {
		const token = this.getCookieToken(req);
		return token !== undefined && (await this.invalidAuthTokenRepository.existsByToken(token, {}));
	}

	async invalidateToken(req: AuthenticatedRequest) {
		const token = req.cookies[AUTH_COOKIE_NAME];
		if (!token) return;
		try {
			const { id, exp, browserId } = this.jwtService.decodeUnverified(token);
			if (exp) {
				await this.invalidAuthTokenRepository.insertToken(token, new Date(exp * 1000), {});
				this.eventService.emit('user-session-ended', { userId: id, browserId });
			}
		} catch (e) {
			this.logger.warn('failed to invalidate auth token', { error: (e as Error).message });
		}
	}

	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	issueCookie(
		res: Response,
		person: Person,
		usedMfa: boolean,
		browserId?: string,
		isEmbed?: boolean,
		cookieOverrides?: { sameSite?: 'strict' | 'lax' | 'none'; secure?: boolean },
	) {
		this.setAuthCookie(res, person, usedMfa, browserId, isEmbed, cookieOverrides);
		this.eventService.emit('experiment-user-first-login', { userId: person.id, at: Date.now() });
	}
	// EOF Experiment cleanup

	// Experiment cleanup (123_surface_mcp_to_claude_trial_users): rename setAuthCookie to public issueCookie; keep the method body.
	private setAuthCookie(
		res: Response,
		person: Person,
		usedMfa: boolean,
		browserId?: string,
		isEmbed?: boolean,
		cookieOverrides?: { sameSite?: 'strict' | 'lax' | 'none'; secure?: boolean },
	) {
		// TODO: move this check to the login endpoint in AuthController
		// If the instance has exceeded its user quota, prevent non-owners from logging in
		// oxlint-disable-next-line typescript/no-deprecated
		const isWithinUsersLimit = this.license.isWithinUsersLimit();
		if (person.role.slug !== GLOBAL_OWNER_ROLE.slug && !isWithinUsersLimit) {
			throw new ForbiddenError(RESPONSE_ERROR_MESSAGES.USERS_QUOTA_REACHED);
		}

		const token = this.issueJWT(person, usedMfa, browserId, isEmbed);
		const { samesite, secure } = this.globalConfig.auth.cookie;
		res.cookie(AUTH_COOKIE_NAME, token, {
			maxAge: this.jwtExpiration * Time.seconds.toMilliseconds,
			httpOnly: true,
			sameSite: cookieOverrides?.sameSite ?? samesite,
			secure: cookieOverrides?.secure ?? secure,
		});
	}

	issueJWT(person: Person, usedMfa: boolean = false, browserId?: string, isEmbed?: boolean) {
		const payload: AuthJwtPayload = {
			id: person.id,
			hash: this.createJWTHash(person),
			browserId: browserId && this.hash(browserId),
			usedMfa,
			...(isEmbed && { isEmbed }),
		};
		return this.jwtService.sign('session', payload, {
			expiresIn: this.jwtExpiration,
		});
	}

	/**
	 * Validate a cookie auth token: checks revocation, JWT signature/expiry,
	 * user existence, and hash consistency. Skips browser-id and MFA checks
	 * since those are not applicable to webhook cookie validation.
	 *
	 * @returns the authenticated `Person` on success
	 * @throws `AuthError('Unauthorized')` if the token is revoked or invalid
	 */
	async validateCookieToken(token: string): Promise<Person> {
		const isInvalid = await this.invalidAuthTokenRepository.existsByToken(token, {});
		if (isInvalid) throw new AuthError('Unauthorized');
		const { person } = await this.validateToken(token);
		return person;
	}

	async authenticateUserBasedOnToken(
		token: string,
		method: string,
		endpoint: string,
		browserId: string | undefined,
	): Promise<Person> {
		const isInvalid = await this.invalidAuthTokenRepository.existsByToken(token, {});
		if (isInvalid) throw new AuthError('Unauthorized');

		const { person, jwtPayload } = await this.validateToken(token);

		this.validateBrowserId(jwtPayload, browserId, endpoint, method);

		await this.checkMfaGate(person, jwtPayload);

		return person;
	}

	/**
	 * Validates an n8n auth cookie (JWT) without request-bound checks (browserId / endpoint / method).
	 *
	 * Use when the cookie was captured at the controller boundary and must be re-validated
	 * later in the execution lifecycle, after the original HTTP request is no longer available.
	 *
	 * @param cookie - The JWT string extracted from the `n8n-auth` browser cookie.
	 */
	async authenticateUserByCookie(cookie: string): Promise<Person> {
		const isInvalid = await this.invalidAuthTokenRepository.existsByToken(cookie, {});
		if (isInvalid) throw new AuthError('Unauthorized');

		const { person, jwtPayload } = await this.validateToken(cookie);

		await this.checkMfaGate(person, jwtPayload);
		return person;
	}

	private async checkMfaGate(person: Person, jwtPayload: IssuedJWT): Promise<void> {
		if (jwtPayload.usedMfa ?? false) {
			return;
		}

		const mfaEnforced = await this.mfaService.isMFAEnforced();
		if (!mfaEnforced && !person.mfaEnabled) {
			// MFA is not enforced and the user has MFA not enabled
			// we are good
			return;
		}

		// either MFA is enforced or user has MFA enabled
		throw new AuthError('Unauthorized');
	}

	private endpointSkipsBrowserIdCheck(endpoint: string): boolean {
		return this.skipBrowserIdCheckEndpoints.some((entry) =>
			typeof entry === 'string' ? entry === endpoint : entry.test(endpoint),
		);
	}

	private validateBrowserId(
		jwtPayload: IssuedJWT,
		browserId: string | undefined,
		endpoint: string,
		method: string,
	) {
		if (method === 'GET' && this.endpointSkipsBrowserIdCheck(endpoint)) {
			this.logger.debug(`Skipped browserId check on ${endpoint}`);
		} else if (
			jwtPayload.browserId &&
			(!browserId || jwtPayload.browserId !== this.hash(browserId))
		) {
			this.logger.warn(`browserId check failed on ${endpoint}`);
			throw new AuthError('Unauthorized');
		}
	}

	private async validateToken(token: string): Promise<{
		person: Person;
		jwtPayload: IssuedJWT;
	}> {
		const jwtPayload = this.jwtService.verify<unknown>('session', token, {
			algorithms: ['HS256'],
		});

		if (!isIssuedJWT(jwtPayload)) throw new AuthError('Unauthorized');

		// TODO: Use an in-memory ttl-cache to cache the User object for upto a minute
		const person = await this.personRepository.findByIdWithRole(jwtPayload.id);

		if (
			// If not user is found
			!person ||
			// or, If the user has been deactivated (i.e. LDAP users)
			person.disabled ||
			// or, If the email or password has been updated
			jwtPayload.hash !== this.createJWTHash(person)
		) {
			throw new AuthError('Unauthorized');
		}

		return {
			person,
			jwtPayload,
		};
	}

	async resolveJwt(
		token: string,
		req: AuthenticatedRequest,
		res: Response,
	): Promise<[Person, { usedMfa: boolean }]> {
		const { person, jwtPayload } = await this.validateToken(token);

		const browserId = this.getBrowserId(req);
		const endpoint = this.getEndpoint(req);
		const method = this.getMethod(req);
		this.validateBrowserId(jwtPayload, browserId, endpoint, method);

		if (jwtPayload.exp * 1000 - Date.now() < this.jwtRefreshTimeout) {
			this.logger.debug('JWT about to expire. Will be refreshed');
			const embedCookieOverrides = jwtPayload.isEmbed
				? ({ sameSite: 'none' as const, secure: true } as const)
				: undefined;
			// Experiment cleanup (123_surface_mcp_to_claude_trial_users): call issueCookie instead of setAuthCookie; keep the call and its arguments.
			this.setAuthCookie(
				res,
				person,
				jwtPayload.usedMfa ?? false,
				browserId,
				jwtPayload.isEmbed,
				embedCookieOverrides,
			);
		}

		return [person, { usedMfa: jwtPayload.usedMfa ?? false }];
	}

	generateEmailChangeUrl(person: Person, newEmail: string) {
		const payload: EmailChangeToken = {
			sub: person.id,
			newEmail,
			hash: this.createJWTHash(person),
		};
		const token = this.jwtService.sign('emailChange', payload, { expiresIn: '20m' });
		const url = new URL(`${this.urlService.getInstanceBaseUrl()}/confirm-email-change`);
		url.searchParams.append('token', token);
		return url.toString();
	}

	async resolveEmailChangeToken(
		token: string,
	): Promise<{ person: Person; newEmail: string } | undefined> {
		let decoded: EmailChangeToken;
		try {
			decoded = this.jwtService.verify('emailChange', token);
		} catch {
			return;
		}
		const person = await this.personRepository.findByIdWithAuthIdentities(decoded.sub);
		if (!person) return;
		if (decoded.hash !== this.createJWTHash(person)) return; // password/email changed since issue
		return { person, newEmail: decoded.newEmail };
	}

	generatePasswordResetToken(person: Person, expiresIn: TimeUnitValue = '20m') {
		const payload: PasswordResetToken = { sub: person.id, hash: this.createJWTHash(person) };
		return this.jwtService.sign('passwordReset', payload, { expiresIn });
	}

	generatePasswordResetUrl(person: Person) {
		const instanceBaseUrl = this.urlService.getInstanceBaseUrl();
		const url = new URL(`${instanceBaseUrl}/change-password`);

		url.searchParams.append('token', this.generatePasswordResetToken(person));
		url.searchParams.append('mfaEnabled', person.mfaEnabled.toString());

		return url.toString();
	}

	async resolvePasswordResetToken(token: string): Promise<Person | undefined> {
		let decodedToken: PasswordResetToken;
		try {
			decodedToken = this.jwtService.verify('passwordReset', token);
		} catch (e) {
			if (e instanceof TokenExpiredError) {
				this.logger.debug('Reset password token expired');
			} else {
				this.logger.debug('Error verifying token');
			}
			return;
		}

		const person = await this.personRepository.findByIdWithAuthIdentities(decodedToken.sub);

		if (!person) {
			this.logger.debug(
				'Request to resolve password token failed because no user was found for the provided user ID',
				{ userId: decodedToken.sub },
			);
			return;
		}

		if (decodedToken.hash !== this.createJWTHash(person)) {
			this.logger.debug('Password updated since this token was generated');
			return;
		}

		return person;
	}

	createJWTHash({ email, password, mfaEnabled, mfaSecret, sessionGeneration }: Person) {
		const payload = [email, password];
		if (mfaEnabled && mfaSecret) {
			payload.push(mfaSecret);
		}
		// Undefined counts as 0, the column default. Keep the column `int`:
		// Postgres returns `bigint` as a string, which this check would skip.
		if (typeof sessionGeneration === 'number' && sessionGeneration > 0) {
			payload.push(`gen:${sessionGeneration}`);
		}
		return this.hash(payload.join(':')).substring(0, 10);
	}

	private hash(input: string) {
		return createHash('sha256').update(input).digest('base64');
	}

	/** How many **milliseconds** before expiration should a JWT be renewed. */
	get jwtRefreshTimeout() {
		const { jwtRefreshTimeoutHours, jwtSessionDurationHours } = this.globalConfig.userManagement;
		if (jwtRefreshTimeoutHours === 0) {
			return Math.floor(jwtSessionDurationHours * 0.25 * Time.hours.toMilliseconds);
		} else {
			return Math.floor(jwtRefreshTimeoutHours * Time.hours.toMilliseconds);
		}
	}

	/** How many **seconds** is an issued JWT valid for. */
	get jwtExpiration() {
		return this.globalConfig.userManagement.jwtSessionDurationHours * Time.hours.toSeconds;
	}
}

/**
 * SAP Gateway Session Manager
 * Handles session persistence, CSRF tokens, and cookies for SAP Gateway
 */

import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { SAP_GATEWAY_SESSION_TIMEOUT, SAP_GATEWAY_CSRF_TIMEOUT } from '../constants';

/**
 * SAP Gateway Session Data
 *
 * Contains all session-related information for a single SAP Gateway connection.
 * Sessions are kept per execution, host and service path.
 *
 * @interface ISapGatewaySession
 * @property {string} csrfToken - CSRF token for write operations (POST, PATCH, DELETE)
 * @property {string[]} cookies - Array of session cookies in "name=value" format
 * @property {number} lastActivity - Timestamp of last session activity (ms since epoch)
 * @property {number} expiresAt - Session expiration timestamp (ms since epoch)
 * @property {boolean} csrfNotIssued - The service answered a token fetch without a token
 *
 */
export interface ISapGatewaySession {
	csrfToken: string;
	cookies: string[];
	lastActivity: number;
	expiresAt: number;
	csrfNotIssued?: boolean;
}

/**
 * Sessions of one execution, keyed by the execution context object. A new
 * execution (or editor call) starts without a session: the CSRF token is
 * fetched once per execution and renewed once on 403; nothing is kept in
 * workflow static data across executions.
 */
const executionSessions = new WeakMap<object, Record<string, ISapGatewaySession>>();

export class SapGatewaySessionManager {
	/** The session store of this execution */
	private static store(context: object): Record<string, ISapGatewaySession> {
		let sessions = executionSessions.get(context);
		if (!sessions) {
			sessions = {};
			executionSessions.set(context, sessions);
		}
		return sessions;
	}

	private static readonly DEFAULT_SESSION_TIMEOUT = SAP_GATEWAY_SESSION_TIMEOUT;
	private static readonly DEFAULT_CSRF_TIMEOUT = SAP_GATEWAY_CSRF_TIMEOUT;

	/**
	 * Session key within the store of one execution. The store is already
	 * per execution context, and one execution uses one credential, so
	 * host and service path identify the session.
	 */
	private static getSessionKey(host: string, servicePath: string): string {
		const normalizedHost = host.toLowerCase().replace(/\/$/, '');
		// Paths stay case-sensitive: /ZA_SRV and /za_srv are different services
		const normalizedPath = servicePath.replace(/^\/|\/$/g, '');
		return `sap_session_${normalizedHost}_${normalizedPath}`;
	}

	/**
	 * Get the session of this execution
	 *
	 * Retrieves the current session for the given host and service path.
	 * Returns null if no session exists or if the session has expired.
	 * Automatically cleans up expired sessions when detected.
	 *
	 * @static
	 * @param {IExecuteFunctions | ILoadOptionsFunctions} context - n8n execution context
	 * @param {string} host - SAP Gateway host URL
	 * @param {string} servicePath - OData service path
	 * @returns {ISapGatewaySession | null} Session data or null if not found/expired
	 *
	 */
	static getSession(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
	): ISapGatewaySession | null {
		const sessions = this.store(context);
		const sessionKey = this.getSessionKey(host, servicePath);

		const session = sessions[sessionKey];

		// Check if session exists and is not expired
		if (session && Date.now() < session.expiresAt) {
			return session;
		}

		// Session expired or doesn't exist
		if (session) {
			// Clean up expired session
			delete sessions[sessionKey];
		}

		return null;
	}

	/**
	 * Set the session of this execution
	 */
	static setSession(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
		session: Partial<ISapGatewaySession>,
	): void {
		const sessions = this.store(context);
		const sessionKey = this.getSessionKey(host, servicePath);

		// Get existing session or create new one
		const existingSession = sessions[sessionKey];

		const now = Date.now();

		// Merge with existing session
		const csrfToken = session.csrfToken || existingSession?.csrfToken || '';
		const updatedSession: ISapGatewaySession = {
			csrfToken,
			cookies: session.cookies || existingSession?.cookies || [],
			lastActivity: now,
			expiresAt: now + this.DEFAULT_SESSION_TIMEOUT,
			// A token, once issued, ends the "no token" state
			csrfNotIssued:
				!csrfToken && (session.csrfNotIssued ?? existingSession?.csrfNotIssued ?? false),
		};

		sessions[sessionKey] = updatedSession;
	}

	/**
	 * Get CSRF token from session
	 */
	static getCsrfToken(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
	): string | null {
		const session = this.getSession(context, host, servicePath);
		if (!session) {
			return null;
		}

		// Check if CSRF token is still valid (10 minutes from last activity)
		const csrfTimeout = this.DEFAULT_CSRF_TIMEOUT;
		const tokenAge = Date.now() - session.lastActivity;

		if (tokenAge > csrfTimeout) {
			return null;
		}

		return session.csrfToken || null;
	}

	/**
	 * Whether the service answered a token fetch of this session without a
	 * token. Ends with the session, on the same timeout as a cached token, and
	 * when a 403 with x-csrf-token: Required clears the session.
	 */
	static isCsrfNotIssued(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
	): boolean {
		const session = this.getSession(context, host, servicePath);
		if (!session?.csrfNotIssued) return false;
		return Date.now() - session.lastActivity <= this.DEFAULT_CSRF_TIMEOUT;
	}

	/** Remember that the service issued no CSRF token on fetch */
	static markCsrfNotIssued(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
	): void {
		this.setSession(context, host, servicePath, { csrfNotIssued: true });
	}

	/**
	 * Update session with new CSRF token
	 */
	static updateCsrfToken(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
		token: string,
	): void {
		this.setSession(context, host, servicePath, { csrfToken: token });
	}

	/**
	 * Get cookies from session for request header
	 */
	static getCookieHeader(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
	): string | null {
		const session = this.getSession(context, host, servicePath);
		if (!session || session.cookies.length === 0) {
			return null;
		}

		// Join cookies with semicolon
		return session.cookies.join('; ');
	}

	/**
	 * Update session with cookies from response
	 */
	static updateCookies(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
		setCookieHeaders: string | string[],
	): void {
		const cookies = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];

		// Parse cookies and extract name=value pairs
		const parsedCookies = cookies
			.map((cookie) => {
				// Extract the cookie name=value part (before first semicolon)
				const match = cookie.match(/^([^;]+)/);
				return match ? match[1].trim() : null;
			})
			.filter((c) => c !== null) as string[];

		if (parsedCookies.length > 0) {
			// Get existing session to merge cookies
			const existingSession = this.getSession(context, host, servicePath);
			const existingCookies = existingSession?.cookies || [];

			// Merge cookies (new cookies override existing ones with same name)
			const cookieMap = new Map<string, string>();

			// Add existing cookies
			existingCookies.forEach((cookie) => {
				const [name] = cookie.split('=');
				if (name) {
					cookieMap.set(name, cookie);
				}
			});

			// Add/update with new cookies
			parsedCookies.forEach((cookie) => {
				const [name] = cookie.split('=');
				if (name) {
					cookieMap.set(name, cookie);
				}
			});

			// SAP binds the CSRF token to the session. A response that replaces
			// the session cookie (SAP_SESSIONID_<SID>_<client>) leaves the cached
			// token pointing at the old session, so the next write would get a
			// 403; drop the token and let the next write fetch a fresh one. A
			// token fetch stores its cookies before its token, so the fresh
			// token of that fetch is kept.
			const sessionRotated = existingCookies.some((cookie) => {
				const [name] = cookie.split('=');
				return name.startsWith('SAP_SESSIONID') && cookieMap.get(name) !== cookie;
			});

			// Update session with merged cookies
			this.setSession(context, host, servicePath, {
				cookies: Array.from(cookieMap.values()),
			});
			if (sessionRotated) {
				const session = this.getSession(context, host, servicePath);
				if (session) session.csrfToken = '';
			}
		}
	}

	/**
	 * Clear session (logout)
	 */
	static clearSession(
		context: IExecuteFunctions | ILoadOptionsFunctions,
		host: string,
		servicePath: string,
	): void {
		const sessions = this.store(context);
		const sessionKey = this.getSessionKey(host, servicePath);

		delete sessions[sessionKey];
	}
}

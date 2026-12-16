import { createHash } from 'node:crypto';

import type { ParsedRequest } from '../../core/http';
import type { ServiceContext, ServiceDefinition, ServiceReply } from '../../core/service';
import { gmailProvider } from './index';
import * as api from './messages';
import {
	apiError,
	INVALID_CREDENTIAL,
	MISSING_CREDENTIAL,
	notServed,
	oauthError,
	oauthReply,
	unauthorized,
} from './replies';
import { deriveToken, EMAIL, gmailSeedRecords, KIND, type Label, putAll } from './world';

/**
 * Gmail (`www.googleapis.com/gmail/v1`) as the n8n Gmail node calls it, and the OAuth2 refresh of
 * its credential (`oauth2.googleapis.com/token`), as in the reference Gym (`gmail`). Each Gmail
 * route that part 1 of the port does not serve answers 501.
 */
const TOKEN_TTL = 3599;

/** The OAuth client of the tenant, from its ID. */
function clientOf(context: ServiceContext) {
	const hash = createHash('sha256').update(`${context.tenantId}/client`).digest();
	const project = 100_000_000_000 + (hash.readUIntBE(0, 6) % 900_000_000_000);
	const id = deriveToken('', [context.tenantId, 'client-id'], 16).toLowerCase();
	const secret = deriveToken('', [context.tenantId, 'client-secret'], 24).toLowerCase();
	return { id: `${project}-${id}.apps.googleusercontent.com`, secret: `GOCSPX-${secret}` };
}

const tokenKey = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 32);

export const gmail: ServiceDefinition = {
	slug: 'gmail',
	hosts: gmailProvider.services[0].hosts,
	tokenPrefix: 'ya29.a0',
	seedRecords: gmailSeedRecords,

	mintCredential(context, token) {
		const client = clientOf(context);
		const refresh = deriveToken('1//0gm_', [context.tenantId, EMAIL, 'refresh'], 48);
		putAll(context, [[KIND.refresh, refresh, { email: EMAIL }]]);
		return {
			service: 'gmail',
			token,
			email: EMAIL,
			client_id: client.id,
			client_secret: client.secret,
			auth_uri: 'https://accounts.google.com/o/oauth2/v2/auth',
			token_uri: 'https://oauth2.googleapis.com/token',
			scope: 'https://mail.google.com/ openid email profile',
			access_token: token,
			refresh_token: refresh,
			token_type: 'Bearer',
			expires_in: TOKEN_TTL,
		};
	},

	handle: (context, request) => route(context, request),

	replyWithoutTenant: () => unauthorized(INVALID_CREDENTIAL).response,

	stateView: (context) => ({
		service: 'gmail',
		email: EMAIL,
		messages: api.messagesView(context),
		labels: (context.store.list(KIND.label) as Label[]).map(({ id, name }) => ({ id, name })),
	}),
};

function route(context: ServiceContext, request: ParsedRequest): ServiceReply {
	const { method, path } = request;
	if (method === 'POST' && (path === '/token' || path === '/o/oauth2/token')) {
		return token(context, request);
	}
	const match = /^\/gmail\/v1\/users\/([^/]*)((?:\/[^/]*){0,3})$/.exec(path);
	if (!match) return notServed(method, path);
	const denied = authenticate(context, request);
	if (denied) return denied;
	const user = decode(match[1]).toLowerCase();
	if (user !== 'me' && user !== EMAIL) {
		return apiError(403, 'forbidden', `Delegation denied for ${EMAIL}`);
	}
	const [, resource, id, action] = match[2].split('/');
	const key = decode(id ?? '');
	const target = [
		method,
		resource,
		id === undefined ? '' : key === 'send' ? 'send' : '{id}',
		action,
	];
	const handler = ROUTES[target.filter(Boolean).join(' ')];
	return handler ? handler(context, request, key) : notServed(method, path);
}

type Handler = (context: ServiceContext, request: ParsedRequest, id: string) => ServiceReply;

const ROUTES: Record<string, Handler> = {
	'GET profile': api.profile,
	'GET messages': api.listMessages,
	'POST messages send': api.send,
	'GET messages {id}': api.getMessage,
	'POST messages {id} modify': api.modifyMessage,
	'GET labels': api.listLabels,
	'POST labels': api.createLabel,
	'GET threads {id}': api.getThread,
};

function decode(segment: string): string {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}

/** A token that the tenant minted for Gmail, or an access token of a refresh that has not expired. */
function authenticate(context: ServiceContext, request: ParsedRequest): ServiceReply | undefined {
	const header = request.headers.authorization ?? '';
	const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
	const token = bearer || (request.query.get('access_token') ?? '').trim();
	if (!token) return unauthorized(MISSING_CREDENTIAL);
	if (context.ownsToken('gmail', token)) return undefined;
	const access = context.store.get(KIND.access, tokenKey(token));
	return access && Number(access.expires) > context.now()
		? undefined
		: unauthorized(INVALID_CREDENTIAL);
}

/** `POST /token`: the refresh grant of the n8n OAuth2 credential, with the client in the form. */
function token(context: ServiceContext, request: ParsedRequest): ServiceReply {
	const fields = request.fields ?? {};
	const field = (name: string) => (typeof fields[name] === 'string' ? fields[name] : '');
	const client = clientOf(context);
	if (field('client_id') !== client.id || field('client_secret') !== client.secret) {
		return oauthError(401, 'invalid_client', 'Unauthorized');
	}
	if (field('grant_type') !== 'refresh_token') {
		return oauthError(400, 'unsupported_grant_type', 'Invalid grant_type');
	}
	const refresh = field('refresh_token');
	if (!refresh) return oauthError(400, 'invalid_grant', 'Malformed auth code.');
	if (!context.store.get(KIND.refresh, refresh)) {
		return oauthError(400, 'invalid_grant', 'Token has been expired or revoked.');
	}
	const access = deriveToken(
		'ya29.a0',
		[context.tenantId, refresh, String(context.nextSeq())],
		100,
	);
	putAll(context, [[KIND.access, tokenKey(access), { expires: context.now() + TOKEN_TTL * 1000 }]]);
	const scope = 'https://mail.google.com/';
	return oauthReply(200, {
		access_token: access,
		expires_in: TOKEN_TTL,
		scope,
		token_type: 'Bearer',
	});
}

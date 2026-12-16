import type { Logger } from '@n8n/backend-common';
import type { ClaimMapping, ExternalIdentity, Result } from '@n8n/inbound-auth';
import { Expression, ExpressionEngineError, type StandaloneResolver } from 'n8n-workflow';

async function readClaim(
	claims: Readonly<Record<string, unknown>>,
	source: string,
	logger: Logger,
	resolve: StandaloneResolver,
): Promise<unknown> {
	if (!source.startsWith('=')) {
		return Object.hasOwn(claims, source) ? claims[source] : undefined;
	}
	const expression = source.slice(1);
	try {
		const value = await resolve(expression, { $claims: claims });
		const usable = typeof value === 'string' ? value.trim() !== '' : Array.isArray(value);
		if (!usable) logger.debug('Claim mapping expression yielded no usable value', { source });
		return value;
	} catch (error) {
		if (error instanceof ExpressionEngineError) {
			throw error;
		}
		logger.debug('Claim mapping expression failed', { source, error });
		return undefined;
	}
}

function nonEmptyStringExact(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
	return nonEmptyStringExact(value)?.trim();
}

const MAX_SUB_IDENTITY_LENGTH = 255;
const CONTROL_CHARACTER = /\p{Cc}/u;

// Audit shows the value as the token holds it, so an unusable value is dropped, not repaired.
function toSubIdentity(value: unknown): string | undefined {
	const subIdentity = nonEmptyStringExact(value);
	if (subIdentity === undefined) return undefined;
	if (subIdentity.length > MAX_SUB_IDENTITY_LENGTH || CONTROL_CHARACTER.test(subIdentity)) {
		return undefined;
	}
	return subIdentity;
}

function toScopes(value: unknown): string[] {
	const parts =
		typeof value === 'string'
			? value.split(/\s+/).map((scope) => scope.trim())
			: Array.isArray(value) && value.every((v) => typeof v === 'string' && v.trim() !== '')
				? value
				: [];
	return [...new Set(parts.filter((scope) => scope !== ''))];
}

function toVerified(value: unknown): boolean | undefined {
	if (value === true || value === 'true') return true;
	if (value === false || value === 'false') return false;
	return undefined;
}

function toAuthTime(value: unknown): Date | undefined {
	const seconds =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim() !== ''
				? Number(value)
				: NaN;

	if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
	// A large finite value overflows the Date range and yields an Invalid Date.
	const date = new Date(seconds * 1000);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

async function translateClaimsWith(
	resolve: StandaloneResolver,
	claims: Readonly<Record<string, unknown>>,
	mapping: ClaimMapping,
	logger: Logger,
): Promise<Result<ExternalIdentity>> {
	const subject = nonEmptyStringExact(
		Object.hasOwn(claims, mapping.subject) ? claims[mapping.subject] : undefined,
	);
	if (subject === undefined) {
		return {
			ok: false,
			reason: 'unknown-subject',
		};
	}

	// A source that was cached before the mapping had this field has no claim name to read.
	const subIdentity =
		typeof mapping.subIdentity === 'string' && Object.hasOwn(claims, mapping.subIdentity)
			? toSubIdentity(claims[mapping.subIdentity])
			: undefined;

	const read = async (source: string) => await readClaim(claims, source, logger, resolve);
	const email = nonEmptyString(await read(mapping.email))?.toLowerCase();

	const acr = nonEmptyString(claims['acr']);
	const amr = Array.isArray(claims['amr'])
		? claims['amr'].filter((v): v is string => typeof v === 'string')
		: undefined;
	const authTime = toAuthTime(claims['auth_time']);

	const assurance = acr || amr || authTime ? { acr, amr, authTime } : undefined;

	return {
		ok: true,
		value: {
			subject,
			email,
			emailVerified: toVerified(await read(mapping.emailVerified)),
			displayName: nonEmptyString(await read(mapping.displayName)),
			clientId: nonEmptyString(await read(mapping.clientId)),
			subIdentity,
			scopes: toScopes(await read(mapping.scopes)),
			assurance,
			raw: claims,
		},
	};
}

export async function translateClaims(
	claims: Readonly<Record<string, unknown>>,
	mapping: ClaimMapping,
	logger: Logger,
): Promise<Result<ExternalIdentity>> {
	return await Expression.withStandaloneResolver(
		async (resolve) => await translateClaimsWith(resolve, claims, mapping, logger),
	);
}

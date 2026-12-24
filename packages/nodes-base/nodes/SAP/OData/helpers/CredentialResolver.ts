/**
 * CredentialResolver - Maps the node's authentication parameter to the
 * matching credential type.
 *
 * The node offers Basic Auth / API Key (sapODataApi) and OAuth2
 * (sapODataOAuth2Api). Which credential is configured depends on the
 * `authentication` node parameter — every credential fetch must go through
 * this resolver instead of hardcoding 'sapODataApi'.
 */

import { createHash } from 'crypto';
import type { IExecuteFunctions, ILoadOptionsFunctions, IDataObject } from 'n8n-workflow';
import { CREDENTIAL_TYPE, CLOUD_CREDENTIAL_TYPE } from '../constants';
import type { ISapOdataCredentials } from '../types';

export type SapCredentialType = typeof CREDENTIAL_TYPE | typeof CLOUD_CREDENTIAL_TYPE;

export interface ISapCredentialInfo {
	credentialType: SapCredentialType;
	isOAuth2: boolean;
	credentials: ISapOdataCredentials;
}

type SapContext = IExecuteFunctions | ILoadOptionsFunctions;

/**
 * Values of the node's credential selector: the credential type ids, so a
 * saved workflow names the credential it uses. Anything else, or a missing
 * parameter (the credential test, contexts without node parameters), falls
 * back to sapODataApi.
 */
const SAP_AUTH_VALUES = ['sapODataApi', 'sapODataOAuth2Api'];

/** Determine which credential type the node is configured for */
export function resolveSapCredentialType(context: SapContext): SapCredentialType {
	let authentication: unknown;
	try {
		if ('getCurrentNodeParameter' in context) {
			authentication = (context as ILoadOptionsFunctions).getCurrentNodeParameter('authentication');
		} else if ('getNodeParameter' in context) {
			authentication = (context as IExecuteFunctions).getNodeParameter(
				'authentication',
				0,
				'sapODataApi',
			);
		}
	} catch {
		// Parameter not defined on this node
	}

	if (typeof authentication !== 'string' || !SAP_AUTH_VALUES.includes(authentication)) {
		return CREDENTIAL_TYPE;
	}

	return authentication === 'sapODataOAuth2Api' ? CLOUD_CREDENTIAL_TYPE : CREDENTIAL_TYPE;
}

/** Connection options of the node: OData version, SAP language and custom headers */
export interface ISapConnectionOptions {
	version: 'auto' | 'v2' | 'v4';
	sapLanguage: string;
	customHeaders?: string | IDataObject;
}

/**
 * The connection options live on the node (Advanced Options), not on the
 * credential: language and OData version change per workflow, so one
 * credential serves every workflow that uses the system. Contexts without
 * the parameter (the credential test) get the defaults.
 * The options are read for the given item: an expression may differ per item.
 */
export function getSapConnectionOptions(context: SapContext, itemIndex = 0): ISapConnectionOptions {
	let options: IDataObject = {};
	try {
		if ('getCurrentNodeParameter' in context) {
			options = ((context as ILoadOptionsFunctions).getCurrentNodeParameter('advancedOptions') ??
				{}) as IDataObject;
		} else if ('getNodeParameter' in context) {
			options = ((context as IExecuteFunctions).getNodeParameter(
				'advancedOptions',
				itemIndex,
				{},
			) ?? {}) as IDataObject;
		}
	} catch {
		// Parameter not defined on this node
	}
	const version = options.odataVersion;
	const customHeaders = options.customHeaders;
	return {
		version: version === 'v2' || version === 'v4' ? version : 'auto',
		sapLanguage: typeof options.sapLanguage === 'string' ? options.sapLanguage.trim() : '',
		customHeaders:
			typeof customHeaders === 'string' || (customHeaders && typeof customHeaders === 'object')
				? (customHeaders as string | IDataObject)
				: undefined,
	};
}

/**
 * Stored credentials of one execution or editor request, by credential type
 * and item. n8n loads and decrypts a credential on every getCredentials call,
 * so the node reads it once for each context and item. The item is part of
 * the key because a credential field can be an expression that resolves per
 * item. The entry ends with the context.
 */
const storedCredentials = new WeakMap<object, Map<string, Promise<ISapOdataCredentials>>>();

async function loadStoredCredentials(
	context: SapContext,
	credentialType: SapCredentialType,
	itemIndex: number,
): Promise<ISapOdataCredentials> {
	let byKey = storedCredentials.get(context);
	if (!byKey) {
		byKey = new Map();
		storedCredentials.set(context, byKey);
	}
	const key = `${credentialType}|${itemIndex}`;
	let stored = byKey.get(key);
	if (!stored) {
		stored = context.getCredentials(credentialType, itemIndex) as Promise<ISapOdataCredentials>;
		byKey.set(key, stored);
		// A failed read is not kept: the next call reads again
		stored.catch(() => byKey.delete(key));
	}
	return await stored;
}

/**
 * Resolve the credential type, fetch the matching credentials and merge the
 * node's connection options into them. Downstream code reads version,
 * sapLanguage and customHeaders from this object only.
 */
export async function getSapCredentialInfo(
	context: SapContext,
	itemIndex = 0,
): Promise<ISapCredentialInfo> {
	const credentialType = resolveSapCredentialType(context);
	const stored = await loadStoredCredentials(context, credentialType, itemIndex);
	const { version, sapLanguage, customHeaders } = getSapConnectionOptions(context, itemIndex);
	const credentials: ISapOdataCredentials = { ...stored, version, sapLanguage, customHeaders };
	return {
		credentialType,
		isOAuth2: credentialType === CLOUD_CREDENTIAL_TYPE,
		credentials,
	};
}

/**
 * Identity of a connection for caches that outlive one execution: the n8n
 * credential, the host and the logon fields. The logon fields are part of
 * it because an edited credential keeps its id but can address another
 * client or user. For OAuth2 the access token is part of it: an End-user
 * credential keeps one id but resolves to each user's own token. A token
 * refresh costs one extra fetch.
 */
export function connectionIdentity(context: SapContext, info: ISapCredentialInfo): string {
	const { credentialType, credentials, isOAuth2 } = info;
	const accessToken = isOAuth2
		? String(
				(credentials as { oauthTokenData?: { access_token?: unknown } }).oauthTokenData
					?.access_token ?? '',
			)
		: '';
	const credentialId = context.getNode().credentials?.[credentialType]?.id ?? '';
	const host = String(credentials.host ?? '')
		.trim()
		.replace(/\/+$/, '')
		.toLowerCase();
	return createHash('sha256')
		.update(
			[
				credentialType,
				credentialId,
				host,
				credentials.authentication ?? '',
				credentials.username ?? '',
				credentials.apiKey ?? '',
				credentials.clientId ?? '',
				credentials.accessTokenUrl ?? '',
				credentials.sapClient ?? '',
				accessToken,
			].join('|'),
		)
		.digest('hex')
		.substring(0, 16);
}

import { useToast } from '@n8n/composables/useToast';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { ref } from 'vue';
import { createResultError, createResultOk, type Result } from '@n8n/utils/result';
import {
	NodeHelpers,
	type CredentialInformation,
	type GenericValue,
	type ICredentialDataDecryptedObject,
	type ICredentialType,
	type INodeProperties,
} from 'n8n-workflow';

import { useCredentialsStore, type CredentialFetchScope } from '../credentials.store';
import type { ICredentialsResponse } from '../credentials.types';
import { hasAutomaticOAuthApp } from '../credentials.utils';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	getTrustedOAuthOrigins,
	hasOAuthTokenData,
	openOAuthPopup,
	waitForOAuthCallback,
	type OAuth2ErrorCode,
	type OAuthFlowOutcome,
} from './oauthCallback';

const OAUTH_ERROR_REASON_KEYS = {
	invalid_client: 'nodeCredentials.oauth.errorReason.appSetup',
	unauthorized_client: 'nodeCredentials.oauth.errorReason.appSetup',
	invalid_scope: 'nodeCredentials.oauth.errorReason.appSetup',
	invalid_request: 'nodeCredentials.oauth.errorReason.appSetup',
	unsupported_grant_type: 'nodeCredentials.oauth.errorReason.appSetup',
	unsupported_response_type: 'nodeCredentials.oauth.errorReason.appSetup',
	invalid_grant: 'nodeCredentials.oauth.errorReason.tryAgain',
	server_error: 'nodeCredentials.oauth.errorReason.tryAgain',
	temporarily_unavailable: 'nodeCredentials.oauth.errorReason.tryAgain',
	access_denied: 'nodeCredentials.oauth.errorReason.permissionsNotApproved',
} as const satisfies Record<OAuth2ErrorCode, BaseTextKey>;

interface OAuthPopupState {
	window: Window;
	onReopen?: () => void;
}

interface OAuthAuthorizationOptions {
	abortOnPopupClose?: boolean;
	popup?: OAuthPopupState;
}

interface CreateAndAuthorizeOptions {
	description?: string | null;
	onAuthorizationStarted?: (reopen: () => void) => void;
	projectId?: string;
	workflowId?: string;
	credentialFetchScope?: CredentialFetchScope;
	data?: ICredentialDataDecryptedObject;
	name?: string;
}

/**
 * Composable for OAuth credential type detection and authorization.
 * Used by NodeCredentials for the quick connect OAuth flow.
 */
export function useCredentialOAuth() {
	const credentialsStore = useCredentialsStore();
	const projectsStore = useProjectsStore();
	const workflowsStore = useWorkflowsStore();
	const rootStore = useRootStore();

	const toast = useToast();
	const i18n = useI18n();
	const telemetry = useTelemetry();

	const oauthAbortController = ref<AbortController | null>(null);
	const pendingCredentialId = ref<string | null>(null);

	/**
	 * Get parent types for a credential type (e.g., googleSheetsOAuth2Api extends googleOAuth2Api extends oAuth2Api).
	 */
	function getParentTypes(credentialTypeName: string, visited = new Set<string>()): string[] {
		if (visited.has(credentialTypeName)) return [];
		visited.add(credentialTypeName);

		const type = credentialsStore.getCredentialTypeByName(credentialTypeName);
		if (type?.extends === undefined) return [];

		const types: string[] = [];
		for (const typeName of type.extends) {
			types.push(typeName);
			types.push(...getParentTypes(typeName, visited));
		}
		return types;
	}

	/**
	 * Check if a credential type is an OAuth type (extends oAuth2Api or oAuth1Api).
	 */
	function isOAuthCredentialType(credentialTypeName: string): boolean {
		const parentTypes = getParentTypes(credentialTypeName);
		return (
			credentialTypeName === 'oAuth2Api' ||
			credentialTypeName === 'oAuth1Api' ||
			parentTypes.includes('oAuth2Api') ||
			parentTypes.includes('oAuth1Api')
		);
	}

	/**
	 * Check if a credential type is Google OAuth (extends googleOAuth2Api).
	 */
	function isGoogleOAuthType(credentialTypeName: string): boolean {
		const parentTypes = getParentTypes(credentialTypeName);
		return credentialTypeName === 'googleOAuth2Api' || parentTypes.includes('googleOAuth2Api');
	}

	/**
	 * Check if an OAuth credential type has all required fields managed/overwritten.
	 * This indicates the credential can be used with quick connect (just OAuth flow, no manual config).
	 * Reuses logic patterns from CredentialEdit.vue (credentialProperties + requiredPropertiesFilled).
	 */
	function canOAuthCredentialQuickConnect(credentialTypeName: string): boolean {
		if (!isOAuthCredentialType(credentialTypeName)) {
			return false;
		}

		const credentialType = credentialsStore.getCredentialTypeByName(credentialTypeName);
		if (!credentialType) {
			return false;
		}

		if (credentialType.__skipManagedCreation) {
			return false;
		}

		const overwrittenProperties = hasAutomaticOAuthApp(credentialType)
			? ['clientId', 'clientSecret']
			: (credentialType.__overwrittenProperties ?? []);
		const nonOverwrittenConfigurableProperties = getManuallyConfigurableProperties(
			credentialType,
		).filter((prop) => !overwrittenProperties.includes(prop.name));

		if (nonOverwrittenConfigurableProperties.length === 0) {
			return true;
		}

		if (overwrittenProperties.length === 0) {
			return false;
		}

		return nonOverwrittenConfigurableProperties.every(
			(prop) => prop.required !== true || (prop.type !== 'string' && prop.type !== 'number'),
		);
	}

	/**
	 * Returns properties the user must fill in. Walks the extends chain so
	 * inherited fields (e.g. `clientId`/`clientSecret` from `oAuth2Api`) are
	 * considered, and applies `displayOptions` against the effective defaults
	 * — matching the credential edit modal's `credentialProperties` /
	 * `displayCredentialParameter` logic.
	 */
	function getManuallyConfigurableProperties(credentialType: ICredentialType): INodeProperties[] {
		const mergedProperties = getMergedCredentialProperties(credentialType.name);
		const defaults: ICredentialDataDecryptedObject = {};
		for (const prop of mergedProperties) {
			defaults[prop.name] = prop.default as CredentialInformation;
		}

		return mergedProperties.filter((prop) => {
			if (prop.type === 'hidden' || prop.type === 'notice') return false;
			return NodeHelpers.displayParameter(defaults, prop, null, null);
		});
	}

	function getMergedCredentialProperties(
		credentialTypeName: string,
		visited = new Set<string>(),
	): INodeProperties[] {
		if (visited.has(credentialTypeName)) return [];
		visited.add(credentialTypeName);

		const credentialType = credentialsStore.getCredentialTypeByName(credentialTypeName);
		if (!credentialType) return [];
		if (credentialType.extends === undefined) return credentialType.properties;

		const merged: INodeProperties[] = [];
		for (const parentName of credentialType.extends) {
			NodeHelpers.mergeNodeProperties(merged, getMergedCredentialProperties(parentName, visited));
		}
		NodeHelpers.mergeNodeProperties(merged, credentialType.properties);
		return merged;
	}

	function hasManualCredentialInputFields(credentialType: ICredentialType): boolean {
		return getManuallyConfigurableProperties(credentialType).length > 0;
	}

	async function getOAuthAuthorizationUrl(
		credential: ICredentialsResponse,
		signal?: AbortSignal,
	): Promise<Result<string, 'api-error' | 'no-url'>> {
		const parentTypes = getParentTypes(credential.type);

		try {
			if (credential.type === 'oAuth2Api' || parentTypes.includes('oAuth2Api')) {
				return createResultOk(await credentialsStore.oAuth2Authorize(credential));
			}
			if (credential.type === 'oAuth1Api' || parentTypes.includes('oAuth1Api')) {
				return createResultOk(await credentialsStore.oAuth1Authorize(credential));
			}
		} catch (error) {
			if (!signal?.aborted) {
				toast.showError(
					error,
					i18n.baseText('credentialEdit.credentialEdit.showError.generateAuthorizationUrl.title'),
				);
			}
			return createResultError('api-error');
		}

		return createResultError('no-url');
	}

	function isValidHttpUrl(url: string): boolean {
		try {
			const parsed = new URL(url);
			return ['http:', 'https:'].includes(parsed.protocol);
		} catch {
			return false;
		}
	}

	function showOAuthUrlError(): void {
		toast.showError(
			new Error(i18n.baseText('credentialEdit.credentialEdit.showError.invalidOAuthUrl.message')),
			i18n.baseText('credentialEdit.credentialEdit.showError.invalidOAuthUrl.title'),
		);
	}

	function showPopupBlockedError(): void {
		toast.showError(
			new Error(i18n.baseText('credentialEdit.credentialEdit.showError.oauthPopupBlocked.message')),
			i18n.baseText('credentialEdit.credentialEdit.showError.oauthPopupBlocked.title'),
		);
	}

	async function isConnected(credentialId: string): Promise<boolean> {
		try {
			return hasOAuthTokenData(await credentialsStore.getCredentialData({ id: credentialId }));
		} catch {
			return false;
		}
	}

	/**
	 * Authorize OAuth credentials by opening a popup and listening for callback.
	 * Returns true if OAuth was successful, false if cancelled or failed.
	 *
	 * Must be called synchronously from the click handler (or be given a popup
	 * that was opened synchronously from it, see `options.popup`).
	 */
	async function authorize(
		credential: ICredentialsResponse,
		signal?: AbortSignal,
		options: OAuthAuthorizationOptions = {},
	): Promise<boolean> {
		if (signal?.aborted) {
			options.popup?.window.close();
			return false;
		}

		const popupWindow = options.popup?.window ?? openOAuthPopup(signal);
		if (!popupWindow) {
			showPopupBlockedError();
			return false;
		}
		const popup: OAuthPopupState = options.popup ?? { window: popupWindow };

		// Token presence in credential data can only confirm the flow for fixed
		// credentials that had no token before the popup opened: a reconnect's old
		// token would read as an immediate false success, and end-user
		// (resolvable) credentials store tokens per user outside the credential
		// data, so presence never changes there.
		const canVerifyConnected = !credential.isResolvable && !(await isConnected(credential.id));

		let outcome: OAuthFlowOutcome;
		while (true) {
			if (signal?.aborted) {
				popup.window.close();
				return false;
			}

			const urlResult = await getOAuthAuthorizationUrl(credential, signal);
			if (signal?.aborted) {
				popup.window.close();
				return false;
			}

			if (!urlResult.ok) {
				popup.window.close();
				if (urlResult.error === 'no-url') showOAuthUrlError();
				return false;
			}

			if (!isValidHttpUrl(urlResult.result)) {
				popup.window.close();
				showOAuthUrlError();
				return false;
			}

			popup.window.location.href = urlResult.result;
			const retryController = new AbortController();
			popup.onReopen = () => retryController.abort();
			try {
				outcome = await waitForOAuthCallback({
					popup: popup.window,
					trustedOrigins: getTrustedOAuthOrigins(rootStore.urlBaseEditor),
					signal: signal
						? AbortSignal.any([signal, retryController.signal])
						: retryController.signal,
					verifyConnected: canVerifyConnected
						? async () => await isConnected(credential.id)
						: undefined,
					abortOnPopupClose: options.abortOnPopupClose,
				});
			} finally {
				popup.onReopen = undefined;
			}

			// The callback can finish while a timeout, retry, or cancellation starts.
			if (
				(outcome.status === 'timeout' || outcome.status === 'aborted') &&
				canVerifyConnected &&
				(await isConnected(credential.id))
			) {
				outcome = { status: 'success' };
			}

			// Reopening needs fresh server state and a fresh callback timeout.
			if (!retryController.signal.aborted || signal?.aborted || outcome.status !== 'aborted') break;
		}

		// No-op when the opener relationship was severed by the provider's COOP
		// policy; the callback page closes itself in that case.
		popup.window.close();

		if (outcome.status === 'success') {
			toast.showMessage({
				title: i18n.baseText('nodeCredentials.oauth.accountConnected'),
				type: 'success',
			});
		} else if (outcome.status !== 'aborted') {
			const message =
				outcome.status === 'error' && outcome.errorCode
					? i18n.baseText(OAUTH_ERROR_REASON_KEYS[outcome.errorCode], {
							interpolate: { errorCode: outcome.errorCode },
						})
					: undefined;
			toast.showMessage({
				title: i18n.baseText('nodeCredentials.oauth.accountConnectionFailed'),
				...(message ? { message } : {}),
				type: 'error',
			});
		}

		return outcome.status === 'success';
	}

	/**
	 * Authorize a credential that was just created. Keeps it out of the store
	 * until OAuth succeeds and removes it when authorization is not completed.
	 */
	/**
	 * Publishes a credential the user just connected. `upsertCredential` only reaches
	 * the flat map, so the picker — which reads the scope-narrowed slice — would not
	 * offer the credential until the next scoped fetch. Ask the server rather than
	 * inserting locally: only it can say whether the credential is usable here.
	 */
	async function publishConnectedCredential(
		credential: ICredentialsResponse,
		scope?: CredentialFetchScope,
	): Promise<void> {
		credentialsStore.upsertCredential(credential);
		if (scope) await credentialsStore.fetchUsableCredentials(scope);
		else await credentialsStore.refreshUsableCredentials();
	}

	async function authorizeNewCredential(
		credential: ICredentialsResponse,
		options: OAuthAuthorizationOptions = {},
	): Promise<boolean> {
		const controller = new AbortController();
		oauthAbortController.value = controller;
		let success = false;

		try {
			success = await authorize(credential, controller.signal, options);
			if (success) {
				await publishConnectedCredential(credential);
			}
			return success;
		} finally {
			oauthAbortController.value = null;
			if (!success) {
				await credentialsStore.deleteCredential({ id: credential.id }).catch(() => {});
			}
		}
	}

	/**
	 * Create a new OAuth credential and run the full authorization flow.
	 * Returns the credential on success, null on failure (cleans up automatically).
	 */
	async function connectCredential(
		credentialTypeName: string,
		nodeType?: string,
		options: CreateAndAuthorizeOptions = {},
		existingCredential?: ICredentialsResponse,
	): Promise<ICredentialsResponse | null> {
		const credentialType = credentialsStore.getCredentialTypeByName(credentialTypeName);
		if (!credentialType) {
			return null;
		}

		const controller = new AbortController();
		oauthAbortController.value = controller;

		// Opened before the credential-creation round trips so it stays within
		// the click's transient user activation (see authorize).
		const initialPopup = openOAuthPopup(controller.signal);
		if (!initialPopup) {
			showPopupBlockedError();
			oauthAbortController.value = null;
			return null;
		}
		const popup: OAuthPopupState = { window: initialPopup };
		let authorizationFinished = false;

		options.onAuthorizationStarted?.(() => {
			if (authorizationFinished || controller.signal.aborted) return;
			try {
				if (!popup.window.closed) {
					popup.window.focus();
					return;
				}
			} catch {
				// A provider can isolate the popup from its opener.
			}

			const reopenedPopup = openOAuthPopup(controller.signal);
			if (!reopenedPopup) {
				showPopupBlockedError();
				return;
			}
			popup.window = reopenedPopup;
			popup.onReopen?.();
			reopenedPopup.focus();
		});

		const data: ICredentialDataDecryptedObject = { ...options.data };
		if (hasAutomaticOAuthApp(credentialType) && !data.clientId) {
			data.useDynamicClientRegistration ??= true;
		}
		const allowedHttpRequestDomainsProperty = credentialType.properties.find(
			(prop) => prop.name === 'allowedHttpRequestDomains',
		);
		if (!allowedHttpRequestDomainsProperty || allowedHttpRequestDomainsProperty.type !== 'hidden') {
			data.allowedHttpRequestDomains ??= 'none';
		}

		let credential: ICredentialsResponse;
		try {
			const name =
				existingCredential?.name ??
				options.name ??
				(await credentialsStore.getNewCredentialName({
					credentialTypeName,
					fallbackName: credentialType.displayName,
				}));
			credential =
				existingCredential ??
				(await credentialsStore.createNewCredential(
					{
						id: '',
						name,
						...(options.description !== undefined ? { description: options.description } : {}),
						type: credentialTypeName,
						data,
					},
					options.projectId ?? projectsStore.currentProject?.id,
					undefined,
					// The server hides the credential from lists and deletes it if the
					// popup never completes, so a reload mid-flow leaves nothing behind.
					{ skipStoreUpdate: true, pendingAuthorization: true },
				));

			if (!existingCredential)
				telemetry.track('User created credentials', {
					credential_type: credential.type,
					credential_id: credential.id,
					workflow_id: options.workflowId ?? workflowsStore.workflowId,
				});
		} catch (error) {
			popup.window.close();
			oauthAbortController.value = null;
			toast.showError(error, i18n.baseText('nodeCredentials.showMessage.title'));
			return null;
		}

		pendingCredentialId.value = existingCredential ? null : credential.id;

		const success = await authorize(credential, controller.signal, { popup }).finally(() => {
			authorizationFinished = true;
		});

		oauthAbortController.value = null;
		pendingCredentialId.value = null;

		const trackProperties: Record<string, GenericValue> = {
			credential_type: credentialTypeName,
			workflow_id: options.workflowId ?? workflowsStore.workflowId ?? null,
			credential_id: credential.id,
			is_complete: true,
			is_new: !existingCredential,
			is_valid: success,
			uses_external_secrets: false,
		};

		if (nodeType) {
			trackProperties.node_type = nodeType;
		}

		if (!existingCredential) telemetry.track('User saved credentials', trackProperties);

		if (success) {
			await publishConnectedCredential(
				credential,
				options.credentialFetchScope ??
					(options.workflowId ? { workflowId: options.workflowId } : undefined),
			);

			return credential;
		}

		if (!existingCredential) void credentialsStore.deleteCredential({ id: credential.id });
		return null;
	}

	async function createAndAuthorize(
		credentialTypeName: string,
		nodeType?: string,
		options: CreateAndAuthorizeOptions = {},
	) {
		return await connectCredential(credentialTypeName, nodeType, options);
	}

	async function authorizeExistingCredential(
		credential: ICredentialsResponse,
		options: CreateAndAuthorizeOptions = {},
	) {
		return await connectCredential(credential.type, undefined, options, credential);
	}

	/**
	 * Cancel any in-progress OAuth authorization and clean up the pending credential.
	 */
	function cancelAuthorize() {
		if (oauthAbortController.value) {
			oauthAbortController.value.abort();
		}
		const credentialId = pendingCredentialId.value;
		if (!credentialId) return;
		// Cancellation is not always explicit user intent — NodeCredentials also
		// cancels on unmount — so keep the credential if the OAuth callback
		// already landed and only delete when it really never connected.
		void isConnected(credentialId).then((connected) => {
			if (connected) {
				void credentialsStore.fetchAllCredentials();
			} else {
				void credentialsStore.deleteCredential({ id: credentialId });
			}
		});
	}

	return {
		getParentTypes,
		isOAuthCredentialType,
		isGoogleOAuthType,
		canOAuthCredentialQuickConnect,
		hasManualCredentialInputFields,
		authorize,
		authorizeNewCredential,
		createAndAuthorize,
		authorizeExistingCredential,
		cancelAuthorize,
	};
}

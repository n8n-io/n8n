import type { INodeUi } from '@/Interface';
import type {
	CredentialFetchScope,
	CredentialPayload,
	ICredentialMap,
	ICredentialsDecryptedResponse,
	ICredentialsResponse,
	ICredentialsState,
	ICredentialTypeMap,
	IUsedCredential,
} from './credentials.types';
import type { CredentialRestriction } from '@n8n/api-types';
import * as credentialsApi from './credentials.api';
import * as credentialsEeApi from './credentials.ee.api';
import { EnterpriseEditionFeature } from '@/app/constants';
import { STORES } from '@n8n/stores';
import { i18n } from '@n8n/i18n';
import type { ProjectSharingData } from '@/features/collaboration/projects/projects.types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { getAppNameFromCredType } from '@/app/utils/nodeTypesUtils';
import { splitName } from '@/features/collaboration/projects/projects.utils';
import { getTypeFilesLocale } from '@/app/utils/typeFilesLocale';
import { isEmpty } from '@/app/utils/typesUtils';
import type {
	ICredentialsDecrypted,
	ICredentialType,
	INodeCredentialDescription,
	INodeCredentialTestResult,
	INodeTypeDescription,
	NodeParameterValueType,
} from 'n8n-workflow';
import { defineStore } from 'pinia';
import { computed, ref, type DeepReadonly } from 'vue';
import { until } from '@vueuse/core';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useSettingsStore } from '@n8n/stores/settings.store';
import * as aiApi from '@/features/ai/assistant/assistant.api';

const DEFAULT_CREDENTIAL_NAME = 'Unnamed credential';
const DEFAULT_CREDENTIAL_POSTFIX = 'account';
const TYPES_WITH_DEFAULT_NAME = ['httpBasicAuth', 'oAuth2Api', 'httpDigestAuth', 'oAuth1Api'];

export type CredentialsStore = ReturnType<typeof useCredentialsStore>;

export type { CredentialFetchScope };

const scopeKey = (scope: CredentialFetchScope): string =>
	`${'workflowId' in scope ? `workflow:${scope.workflowId}` : `project:${scope.projectId}`}${scope.forAgent ? ':agent' : ''}${scope.forAssistant ? ':assistant' : ''}`;

export const useCredentialsStore = defineStore(STORES.CREDENTIALS, () => {
	const state = ref<ICredentialsState>({ credentialTypes: {}, credentials: {} });

	/**
	 * Credentials the backend says are usable, by scope (workflow or project, and for whom).
	 * Kept apart from `state.credentials`, which any of ~20 unscoped
	 * `fetchAllCredentials` callers can replace while a canvas is open — the last
	 * fetch to resolve would otherwise own the credential picker. One entry per scope, so
	 * views that are open together (the Assistant setup panel beside its canvas) do not
	 * replace each other's list.
	 */
	const usableCredentialsByScope = ref<Record<string, ICredentialMap>>({});
	/** The newest request per scope, so an older response cannot replace a newer one. */
	const usableCredentialsRequestIds = new Map<string, number>();
	/**
	 * Restrictions from the last fetch that asked for them, by credential id. Kept apart from
	 * `state.credentials` for the same reason: other fetches replace it without restrictions.
	 */
	const restrictionsById = ref<Record<string, CredentialRestriction>>({});
	/** The scope of the newest fetch. The unscoped getters below read this scope. */
	const usableCredentialsScope = ref<CredentialFetchScope | null>(null);
	/** Bumped per scoped fetch, so only the newest response replaces the flat map. */
	let usableCredentialsRequestId = 0;
	/**
	 * The usable credentials of the current scope. An unfetched scope reads as empty, never
	 * as a fallback to the flat map or to another scope: falling back is the bug.
	 */
	const usableCredentials = computed<ICredentialMap>(() =>
		usableCredentialsScope.value
			? (usableCredentialsByScope.value[scopeKey(usableCredentialsScope.value)] ?? {})
			: {},
	);
	/** Callers that must not act on "no credentials yet" check this. */
	const hasFetchedUsableCredentials = computed(
		() =>
			usableCredentialsScope.value !== null &&
			usableCredentialsByScope.value[scopeKey(usableCredentialsScope.value)] !== undefined,
	);

	/** The scope that the flat map holds, or `null` for a list that is not of one scope. */
	const flatMapScopeKey = ref<string | null>(null);
	const loadingUsableScopeKey = ref<string | null>(null);
	/**
	 * The credentials of the current scope are loading, and the flat map still holds those of
	 * another page. Do not decide from the flat map that a credential is missing or has a match.
	 */
	const isWaitingForUsableCredentials = computed(
		() =>
			loadingUsableScopeKey.value !== null && loadingUsableScopeKey.value !== flatMapScopeKey.value,
	);
	/**
	 * Resolves when no such load runs. Newer requests extend the wait. The result tells if the
	 * flat map has the credentials of the current scope: a failed load keeps the previous list.
	 */
	const waitForUsableCredentials = async (): Promise<boolean> => {
		await until(isWaitingForUsableCredentials).toBe(false);
		return (
			usableCredentialsScope.value !== null &&
			flatMapScopeKey.value === scopeKey(usableCredentialsScope.value)
		);
	};

	/** Applies `update` to the credential in every scope that lists it. */
	const updateUsableCredentialInEveryScope = (
		id: string,
		update: (credential: ICredentialsResponse) => ICredentialsResponse | undefined,
	) => {
		let next: Record<string, ICredentialMap> | undefined;
		for (const [key, credentials] of Object.entries(usableCredentialsByScope.value)) {
			const credential = credentials[id];
			if (!credential) continue;
			const updated = update(credential);
			const scoped = { ...credentials };
			if (updated) scoped[id] = updated;
			else delete scoped[id];
			next ??= { ...usableCredentialsByScope.value };
			next[key] = scoped;
		}
		if (next) usableCredentialsByScope.value = next;
	};

	type CredentialTestStatus = 'pending' | 'success' | 'error';
	const credentialTestResults = ref(new Map<string, CredentialTestStatus>());

	const pendingOAuthRefresh = ref(false);

	const isCredentialTestedOk = (id: string): boolean => {
		return credentialTestResults.value.get(id) === 'success';
	};

	const isCredentialTestPending = (id: string): boolean => {
		return credentialTestResults.value.get(id) === 'pending';
	};

	const rootStore = useRootStore();

	// ---------------------------------------------------------------------------
	// #region Computed
	// ---------------------------------------------------------------------------

	const credentialTypesById = computed(() => {
		return state.value.credentialTypes;
	});

	const allCredentialTypes = computed(() => {
		return Object.values(state.value.credentialTypes).sort((a, b) =>
			a.displayName.localeCompare(b.displayName),
		);
	});

	const allCredentials = computed(() => {
		return Object.values(state.value.credentials).sort((a, b) => a.name.localeCompare(b.name));
	});

	/** Has no prototype, so a type with a name such as `constructor` is not a known key. */
	const createCredentialsByType = (): { [type: string]: ICredentialsResponse[] } =>
		Object.create(null);

	const allCredentialsByType = computed(() => {
		const byType = createCredentialsByType();
		for (const type of allCredentialTypes.value) byType[type.name] = [];
		for (const credential of allCredentials.value) byType[credential.type]?.push(credential);
		return byType;
	});

	const allUsableCredentialsByType = computed(() => {
		const byType = createCredentialsByType();

		for (const credential of Object.values(usableCredentials.value)) {
			(byType[credential.type] ??= []).push(credential);
		}

		for (const credentials of Object.values(byType)) {
			credentials.sort((a, b) => a.name.localeCompare(b.name));
		}

		return byType;
	});

	const allUsableCredentialsForNode = computed(() => {
		return (node: INodeUi): ICredentialsResponse[] => {
			let credentials: ICredentialsResponse[] = [];
			const nodeType = useNodeTypesStore().getNodeType(node.type, node.typeVersion);
			if (nodeType?.credentials) {
				nodeType.credentials.forEach((cred) => {
					credentials = credentials.concat(allUsableCredentialsByType.value[cred.name] ?? []);
				});
			}
			return credentials.sort((a, b) => {
				const aDate = new Date(a.updatedAt);
				const bDate = new Date(b.updatedAt);
				return aDate.getTime() - bDate.getTime();
			});
		};
	});

	const getCredentialTypeByName = computed(() => {
		return (type: string): ICredentialType | undefined => state.value.credentialTypes[type];
	});

	const getCredentialById = computed(() => {
		return (id: string): ICredentialsResponse => state.value.credentials[id];
	});

	const getCredentialByIdAndType = computed(() => {
		return (id: string, type: string): ICredentialsResponse | undefined => {
			const credential = state.value.credentials[id];
			return !credential || credential.type !== type ? undefined : credential;
		};
	});

	const getCredentialsByType = computed(() => {
		return (credentialType: string): ICredentialsResponse[] => {
			return allCredentialsByType.value[credentialType] || [];
		};
	});

	const getUsableCredentialByType = computed(() => {
		return (credentialType: string): ICredentialsResponse[] => {
			return allUsableCredentialsByType.value[credentialType] || [];
		};
	});
	const getUsableCredentialById = (id: string) => usableCredentials.value[id];

	const isCredentialTypeTestable = computed(() => {
		return (credentialTypeName: string): boolean => {
			const credentialType = getCredentialTypeByName.value(credentialTypeName);
			if (!credentialType) return false;
			if (credentialType.test) return true;

			const nodeTypesStore = useNodeTypesStore();

			// Every registered version has to be checked, not just the newest: `testedBy` is
			// often declared only on an older version, and the backend resolves the test
			// across all versions too. Reading one version hides tests that do exist.
			return (credentialType.supportedNodes ?? []).some((nodeType) =>
				nodeTypesStore
					.getNodeVersions(nodeType)
					.some((version) =>
						nodeTypesStore
							.getNodeType(nodeType, version)
							?.credentials?.some(
								(credential) => credential.name === credentialTypeName && credential.testedBy,
							),
					),
			);
		};
	});

	const getScopesByCredentialType = computed(() => {
		return (credentialTypeName: string) => {
			const credentialType = getCredentialTypeByName.value(credentialTypeName);
			if (!credentialType) {
				return [];
			}

			const scopeProperty = credentialType.properties.find((p) => p.name === 'scope');

			if (
				!scopeProperty ||
				!scopeProperty.default ||
				typeof scopeProperty.default !== 'string' ||
				scopeProperty.default === ''
			) {
				return [];
			}

			let { default: scopeDefault } = scopeProperty;

			// disregard expressions for display
			scopeDefault = scopeDefault.replace(/^=/, '').replace(/\{\{.*\}\}/, '');

			if (/ /.test(scopeDefault)) return scopeDefault.split(' ');

			if (/,/.test(scopeDefault)) return scopeDefault.split(',');

			return [scopeDefault];
		};
	});

	const getCredentialOwnerName = computed(() => {
		return (
			credential:
				| ICredentialsResponse
				| IUsedCredential
				| DeepReadonly<IUsedCredential>
				| undefined,
		): string => {
			const { name, email } = splitName(credential?.homeProject?.name ?? '');

			return name
				? email
					? `${name} (${email})`
					: name
				: (email ?? i18n.baseText('credentialEdit.credentialSharing.info.sharee.fallback'));
		};
	});

	const getCredentialOwnerNameById = computed(() => {
		return (credentialId: string): string => {
			const credential = getCredentialById.value(credentialId);

			return getCredentialOwnerName.value(credential);
		};
	});

	const httpOnlyCredentialTypes = computed(() => {
		return allCredentialTypes.value.filter(
			(credentialType) => credentialType.httpRequestNode && !credentialType.httpRequestNode.hidden,
		);
	});

	// #endregion

	// ---------------------------------------------------------------------------
	// #region Methods
	// ---------------------------------------------------------------------------

	const setCredentialTypes = (credentialTypes: ICredentialType[]) => {
		state.value.credentialTypes = credentialTypes.reduce(
			(accu: ICredentialTypeMap, cred: ICredentialType) => {
				accu[cred.name] = cred;

				return accu;
			},
			{},
		);
	};

	const addCredentials = (credentials: ICredentialsResponse[]) => {
		credentials.forEach((cred: ICredentialsResponse) => {
			if (cred.id) {
				state.value.credentials[cred.id] = { ...state.value.credentials[cred.id], ...cred };
			}
		});
	};

	const setCredentials = (credentials: ICredentialsResponse[]) => {
		state.value.credentials = credentials.reduce(
			(accu: ICredentialMap, cred: ICredentialsResponse) => {
				if (cred.id) {
					accu[cred.id] = cred;
				}
				return accu;
			},
			{},
		);
	};

	const upsertCredential = (credential: ICredentialsResponse) => {
		if (credential.usageScope === 'instance') return;
		if (credential.id) {
			state.value.credentials = {
				...state.value.credentials,
				[credential.id]: {
					...state.value.credentials[credential.id],
					...credential,
				},
			};
		}
	};

	// The request that runs now, if there is one. A call without `forceFetch` joins it, so the
	// editor sends one request when many callers start together.
	let credentialTypesLoad: Promise<void> | undefined;
	// The language of the loaded credential types. A user of a different language can sign in
	// without a page reload, so the editor loads the credential types again for that user.
	let credentialTypesLocale: string | undefined;
	// Requests can end out of order, for example a startup load and a forced refresh.
	// A response is applied only when no newer request has been applied yet.
	let credentialTypesRequestCount = 0;
	let appliedCredentialTypesRequest = 0;

	const fetchCredentialTypes = async (forceFetch: boolean) => {
		if (!forceFetch) {
			if (allCredentialTypes.value.length > 0 && credentialTypesLocale === getTypeFilesLocale()) {
				return;
			}
			if (credentialTypesLoad) {
				await credentialTypesLoad;
				return;
			}
		}

		const request = ++credentialTypesRequestCount;
		const locale = getTypeFilesLocale();
		const load = credentialsApi
			.getCredentialTypes(rootStore.baseUrl, locale)
			.then((credentialTypes) => {
				if (request < appliedCredentialTypesRequest) return;
				appliedCredentialTypesRequest = request;
				setCredentialTypes(credentialTypes);
				credentialTypesLocale = locale;
			})
			.finally(() => {
				if (credentialTypesLoad === load) {
					credentialTypesLoad = undefined;
				}
			});
		credentialTypesLoad = load;
		await load;
	};

	const fetchAllCredentials = async (
		options: {
			projectId?: string;
			includeScopes?: boolean;
			onlySharedWithMe?: boolean;
			includeGlobal?: boolean;
			includeRestrictions?: boolean;
			externalSecretsStore?: string;
		} = {},
	): Promise<ICredentialsResponse[]> => {
		const {
			projectId,
			includeScopes = true,
			onlySharedWithMe = false,
			includeGlobal = true,
			includeRestrictions = false,
			externalSecretsStore,
		} = options;

		const filter = {
			projectId,
		};

		const credentials = await credentialsApi.getAllCredentials(rootStore.restApiContext, {
			filter: isEmpty(filter) ? undefined : filter,
			includeScopes,
			onlySharedWithMe,
			includeGlobal,
			includeRestrictions,
			externalSecretsStore,
		});
		setCredentials(credentials);
		flatMapScopeKey.value = null;
		if (includeRestrictions) {
			restrictionsById.value = Object.fromEntries(
				credentials.flatMap(({ id, restriction }) => (restriction ? [[id, restriction]] : [])),
			);
		}
		return credentials;
	};

	const fetchUsableCredentials = async (
		options: CredentialFetchScope,
		sendAfter?: Promise<unknown>,
	): Promise<ICredentialsResponse[]> => {
		const requestedScope = scopeKey(options);
		// The unscoped getters follow the newest fetch right away. While a scope that was
		// never fetched is in flight they read "not fetched yet", never the previous
		// scope's credentials.
		usableCredentialsScope.value = options;
		const requestId = ++usableCredentialsRequestId;
		usableCredentialsRequestIds.set(requestedScope, requestId);
		loadingUsableScopeKey.value = requestedScope;

		let credentials: ICredentialsResponse[];
		try {
			await sendAfter;
			credentials = await credentialsApi.getUsableCredentials(rootStore.restApiContext, options);
		} catch (error) {
			if (requestId === usableCredentialsRequestId) loadingUsableScopeKey.value = null;
			throw error;
		}
		// Several fetches of one scope can be in flight at once — a mount racing the
		// refresh a quick connect triggers, say — and an older response landing last
		// would reinstate a list we already know is out of date.
		if (usableCredentialsRequestIds.get(requestedScope) === requestId) {
			usableCredentialsByScope.value = {
				...usableCredentialsByScope.value,
				[requestedScope]: credentials.reduce((accu: ICredentialMap, cred) => {
					if (cred.id) {
						accu[cred.id] = cred;
					}
					return accu;
				}, {}),
			};
		}
		// Keep the flat map and the current scope on the same response.
		if (requestId === usableCredentialsRequestId) {
			setCredentials(credentials);
			flatMapScopeKey.value = requestedScope;
			loadingUsableScopeKey.value = null;
		}
		return credentials;
	};

	/**
	 * Re-reads the current scope. Flows that create a
	 * credential outside a scoped fetch (OAuth quick connect) call this instead of
	 * inserting locally: only the server can say whether the new credential is usable
	 * in the scope currently open.
	 */
	const refreshUsableCredentials = async (): Promise<void> => {
		const scope = usableCredentialsScope.value;
		if (!scope) return;
		await fetchUsableCredentials(scope);
	};

	/**
	 * Whether the unscoped getters currently read the given scope. They follow the
	 * newest fetch across workflows/projects, so consumers reading them for a specific
	 * scope must check this before trusting the answer, or use
	 * `getUsableCredentialsForScope`.
	 */
	const hasUsableCredentialsForScope = computed(() => {
		return (scope: CredentialFetchScope): boolean =>
			hasFetchedUsableCredentials.value &&
			usableCredentialsScope.value !== null &&
			scopeKey(usableCredentialsScope.value) === scopeKey(scope);
	});

	/**
	 * The usable credentials of a scope, whichever scope was fetched last. Undefined
	 * until a fetch for the scope has finished.
	 */
	const getUsableCredentialsForScope = computed(() => {
		return (scope: CredentialFetchScope): ICredentialMap | undefined =>
			usableCredentialsByScope.value[scopeKey(scope)];
	});

	const getCredentialData = async ({
		id,
	}: {
		id: string;
	}): Promise<ICredentialsResponse | ICredentialsDecryptedResponse | undefined> => {
		return await credentialsApi.getCredentialData(rootStore.restApiContext, id);
	};

	const getCredentialTypesNodeDescriptions: (
		overrideCredType: NodeParameterValueType,
		nodeType: INodeTypeDescription | null,
	) => INodeCredentialDescription[] = (overrideCredType, nodeType) => {
		if (typeof overrideCredType !== 'string') return [];

		const credType = getCredentialTypeByName.value(overrideCredType);

		if (credType) return [credType];

		return nodeType?.credentials ? nodeType.credentials : [];
	};

	const createNewCredential = async (
		data: CredentialPayload,
		projectId?: string,
		uiContext?: string,
		options?: { skipStoreUpdate?: boolean; pendingAuthorization?: boolean },
	): Promise<ICredentialsResponse> => {
		const settingsStore = useSettingsStore();
		const credential = await credentialsApi.createNewCredential(rootStore.restApiContext, {
			name: data.name,
			...(data.description !== undefined ? { description: data.description } : {}),
			type: data.type,
			data: data.data ?? {},
			projectId,
			uiContext,
			isGlobal: data.isGlobal,
			isResolvable: data.isResolvable,
			usageScope: data.usageScope,
			pendingAuthorization: options?.pendingAuthorization,
		});

		if (data?.homeProject && !credential.homeProject) {
			credential.homeProject = data.homeProject as ProjectSharingData;
		}

		if (!options?.skipStoreUpdate) {
			if (settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Sharing]) {
				upsertCredential(credential);
				if (data.sharedWithProjects) {
					await setCredentialSharedWith({
						credentialId: credential.id,
						sharedWithProjects: data.sharedWithProjects,
					});
				}
			} else {
				upsertCredential(credential);
			}
		}
		return credential;
	};

	const updateCredential = async (params: {
		data: CredentialPayload;
		id: string;
	}): Promise<ICredentialsResponse> => {
		const { id } = params;
		const { description, ...data } = params.data;
		const payload = {
			...data,
			...(description !== undefined ? { description } : {}),
		};
		credentialTestResults.value.delete(id);
		const credential = await credentialsApi.updateCredential(rootStore.restApiContext, id, payload);

		upsertCredential(credential);

		return credential;
	};

	const deleteCredential = async ({ id }: { id: string }): Promise<boolean> => {
		const deleted = await credentialsApi.deleteCredential(rootStore.restApiContext, id);
		if (deleted) {
			const { [id]: deletedCredential, ...rest } = state.value.credentials;
			state.value.credentials = rest;
			updateUsableCredentialInEveryScope(id, () => undefined);
			credentialTestResults.value.delete(id);
		}
		return deleted;
	};

	const disconnectMyConnection = async ({ id }: { id: string }) => {
		await credentialsApi.disconnectMyConnection(rootStore.restApiContext, id);
		setConnectedByMe(id, false);
	};

	const disconnectOauthToken = async ({ id }: { id: string }) => {
		await credentialsApi.disconnectOauthToken(rootStore.restApiContext, id);
	};

	/**
	 * Mirrors the caller's own connection state locally. The account identifier is
	 * only known server-side, so it is cleared unless one is passed in — better no
	 * label than a stale one from the previously connected account.
	 */
	const setConnectedByMe = (
		id: string,
		connectedByMe: boolean,
		connectedAccountIdentifier?: string,
	) => {
		updateUsableCredentialInEveryScope(id, (usable) => ({
			...usable,
			connectedByMe,
			connectedAccountIdentifier,
		}));
		const existing = state.value.credentials[id];
		if (existing) {
			state.value.credentials = {
				...state.value.credentials,
				[id]: { ...existing, connectedByMe, connectedAccountIdentifier },
			};
		}
	};

	const oAuth2Authorize = async (data: ICredentialsResponse): Promise<string> => {
		return await credentialsApi.oAuth2CredentialAuthorize(rootStore.restApiContext, data);
	};

	const oAuth1Authorize = async (data: ICredentialsResponse): Promise<string> => {
		return await credentialsApi.oAuth1CredentialAuthorize(rootStore.restApiContext, data);
	};

	const testCredential = async (
		data: ICredentialsDecrypted,
	): Promise<INodeCredentialTestResult> => {
		if (data.id) {
			credentialTestResults.value.set(data.id, 'pending');
		}
		try {
			const result = await credentialsApi.testCredential(rootStore.restApiContext, {
				credentials: data,
			});
			if (data.id) {
				credentialTestResults.value.set(data.id, result.status === 'OK' ? 'success' : 'error');
			}
			return result;
		} catch (error) {
			// A rejected request must not leave the credential stuck in 'pending' —
			// consumers gate on reaching a definitive result.
			if (data.id) {
				credentialTestResults.value.set(data.id, 'error');
			}
			throw error;
		}
	};

	const getNewCredentialName = async (params: {
		credentialTypeName: string;
		fallbackName?: string;
	}): Promise<string> => {
		const { credentialTypeName, fallbackName } = params;
		try {
			let newName = fallbackName ?? DEFAULT_CREDENTIAL_NAME;
			if (!TYPES_WITH_DEFAULT_NAME.includes(credentialTypeName)) {
				const cred = getCredentialTypeByName.value(credentialTypeName);
				newName = cred ? getAppNameFromCredType(cred.displayName) : '';
				newName =
					newName.length > 0 ? `${newName} ${DEFAULT_CREDENTIAL_POSTFIX}` : DEFAULT_CREDENTIAL_NAME;
			}
			const res = await credentialsApi.getCredentialsNewName(rootStore.restApiContext, newName);
			return res.name;
		} catch (e) {
			return fallbackName ?? DEFAULT_CREDENTIAL_NAME;
		}
	};

	/** Run a caller-chosen name through the server's numbering dedup ("X" → "X 2" on clash). */
	const getDedupedCredentialName = async (name: string): Promise<string> => {
		try {
			const res = await credentialsApi.getCredentialsNewName(rootStore.restApiContext, name);
			return res.name;
		} catch (e) {
			return name;
		}
	};

	const setCredentialSharedWith = async (payload: {
		sharedWithProjects: ProjectSharingData[];
		credentialId: string;
		isGlobal?: boolean;
	}): Promise<ICredentialsResponse> => {
		if (useSettingsStore().isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Sharing]) {
			await credentialsEeApi.setCredentialSharedWith(
				useRootStore().restApiContext,
				payload.credentialId,
				{
					shareWithIds: payload.sharedWithProjects.map((project) => project.id),
				},
			);

			state.value.credentials[payload.credentialId] = {
				...state.value.credentials[payload.credentialId],
				sharedWithProjects: payload.sharedWithProjects,
			};
		}
		return state.value.credentials[payload.credentialId];
	};

	const getCredentialTranslation = async (credentialType: string): Promise<object> => {
		return await makeRestApiRequest(rootStore.restApiContext, 'GET', '/credential-translation', {
			credentialType,
		});
	};

	const claimFreeAiCredits = async (projectId?: string): Promise<ICredentialsResponse> => {
		const credential = await aiApi.claimFreeAiCredits(rootStore.restApiContext, {
			projectId,
		});
		upsertCredential(credential);
		return credential;
	};

	// #endregion

	return {
		state,
		usableCredentials,
		hasFetchedUsableCredentials,
		isWaitingForUsableCredentials,
		waitForUsableCredentials,
		hasUsableCredentialsForScope,
		getUsableCredentialsForScope,
		refreshUsableCredentials,
		credentialTestResults,
		isCredentialTestedOk,
		isCredentialTestPending,
		getCredentialOwnerName,
		getCredentialsByType,
		getCredentialById,
		getCredentialTypeByName,
		getCredentialByIdAndType,
		isCredentialTypeTestable,
		getUsableCredentialByType,
		getUsableCredentialById,
		credentialTypesById,
		httpOnlyCredentialTypes,
		getScopesByCredentialType,
		getCredentialOwnerNameById,
		allUsableCredentialsForNode,
		allCredentials,
		allCredentialTypes,
		allUsableCredentialsByType,
		setCredentialTypes,
		addCredentials,
		setCredentials,
		deleteCredential,
		disconnectMyConnection,
		disconnectOauthToken,
		setConnectedByMe,
		upsertCredential,
		fetchCredentialTypes,
		fetchAllCredentials,
		fetchUsableCredentials,
		restrictionsById,
		createNewCredential,
		updateCredential,
		getCredentialData,
		getCredentialTypesNodeDescriptions,
		oAuth1Authorize,
		oAuth2Authorize,
		getNewCredentialName,
		getDedupedCredentialName,
		testCredential,
		getCredentialTranslation,
		setCredentialSharedWith,
		claimFreeAiCredits,
		pendingOAuthRefresh,
	};
});

/**
 * Helper function for listening to credential changes in the store
 */
export const listenForCredentialChanges = (opts: {
	store: CredentialsStore;
	onCredentialCreated?: (credential: ICredentialsResponse) => void;
	onCredentialUpdated?: (credential: ICredentialsResponse) => void;
	onCredentialDeleted?: (credentialId: string) => void;
}) => {
	const { store, onCredentialCreated, onCredentialDeleted, onCredentialUpdated } = opts;
	const listeningForActions = ['createNewCredential', 'updateCredential', 'deleteCredential'];

	return store.$onAction((result) => {
		const { name, after, args } = result;
		after(async (returnValue) => {
			if (!listeningForActions.includes(name)) {
				return;
			}

			switch (name) {
				case 'createNewCredential':
					// Connection flows publish only after authorization or testing succeeds.
					if (args[3]?.skipStoreUpdate) return;
					const createdCredential = returnValue as unknown as ICredentialsResponse;
					onCredentialCreated?.(createdCredential);
					break;

				case 'updateCredential':
					const updatedCredential = returnValue as unknown as ICredentialsResponse;
					onCredentialUpdated?.(updatedCredential);
					break;

				case 'deleteCredential':
					// Action returns the API delete flag; do not treat failures as deletes.
					if (returnValue !== true) return;
					const credentialId = args[0].id;
					onCredentialDeleted?.(credentialId);
					break;
			}
		});
	});
};

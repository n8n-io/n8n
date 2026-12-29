import type { AgentHitlContext } from '../components/agent-hitl.types';
import type {
	AgentApprovalRoute,
	AgentJsonMcpServerConfig,
	McpRegistryDiscoveryRequest,
	McpRegistryDiscoveryResponse,
	McpRegistryServerResponse,
} from '@n8n/api-types';
import { computed, effectScope, onScopeDispose, ref, watch, type ComputedRef } from 'vue';

import { listenForModalChanges, useUIStore } from '@/app/stores/ui.store';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';
import {
	listenForCredentialChanges,
	useCredentialsStore,
} from '@/features/credentials/credentials.store';
import { iconForMcpRegistryServer } from '@/features/shared/toolsConnection/mcpRegistryIcon';
import type {
	McpServerConnectionItem,
	McpServerTool,
	McpToolSettings,
} from '@/features/shared/toolsConnection/types';

import { defaultAgentMcpToolPermissions } from './useMcpServerAdapter';
import { useAgentMcpDiscovery } from './useAgentMcpDiscovery';
import {
	isAiGatewayMcpEntry,
	toMcpEntryAuth,
	toMcpRegistryCredentialRefs,
} from '../utils/mcpRegistryCredentialRefs';

export const MIN_AGENT_MCP_CONNECTION_TIMEOUT_MS = 1_000;
export const DEFAULT_AGENT_MCP_CONNECTION_TIMEOUT_MS = 60_000;
export const MAX_AGENT_MCP_CONNECTION_TIMEOUT_MS = 120_000;

export type AgentRegistryMcpDraft = Pick<
	AgentJsonMcpServerConfig,
	| 'name'
	| 'description'
	| 'authentication'
	| 'credential'
	| 'metadata'
	| 'toolPermissions'
	| 'connectionTimeoutMs'
	| 'approvalRoute'
>;

export function registryMcpDefaults(nodeTypeName: string, supportsToolApproval = true) {
	return {
		metadata: { nodeTypeName },
		toolPermissions: defaultAgentMcpToolPermissions(supportsToolApproval),
		connectionTimeoutMs: DEFAULT_AGENT_MCP_CONNECTION_TIMEOUT_MS,
	};
}

export interface AgentRegistryMcpModalData {
	kind: 'registryMcpServer';
	mcpServer: AgentRegistryMcpDraft;
	projectId: string;
	existingToolNames?: string[];
	isNew?: boolean;
	supportsToolApproval?: boolean;
	approvalContext?: AgentHitlContext;
	onConfirm: (updatedServer: AgentJsonMcpServerConfig) => void;
	onRemove?: () => void;
}

function toMcpServerTool(tool: {
	name: string;
	title?: string;
	description?: string;
	category?: 'read' | 'write';
}): McpServerTool {
	return {
		id: tool.name,
		name: tool.name,
		...(tool.description || tool.title ? { description: tool.description ?? tool.title } : {}),
		...(tool.category ? { category: tool.category } : {}),
	};
}

export function applyDiscoveredConnection(
	server: AgentRegistryMcpDraft,
	connection: Extract<McpRegistryDiscoveryResponse, { status: 'connected' }>['connection'],
): AgentJsonMcpServerConfig {
	return {
		...server,
		url: connection.url,
		transport: connection.transport,
		authentication: connection.authentication,
		...(connection.credentialId ? { credential: connection.credentialId } : {}),
		metadata: { ...server.metadata, ...connection.metadata },
	};
}

/** Gateway credits discover without a stored credential (see the discovery endpoint). */
function toDiscoveryRequest(
	slug: string,
	draft: AgentRegistryMcpDraft | null,
	credentialId: string | undefined,
): McpRegistryDiscoveryRequest | undefined {
	if (draft && isAiGatewayMcpEntry(draft)) return { slug, aiGateway: true };
	return credentialId ? { slug, credentialId } : undefined;
}

function removeApprovalRequirements(toolPermissions: McpToolSettings): McpToolSettings {
	return {
		categories: {
			read:
				toolPermissions.categories.read === 'require_approval'
					? 'always_allow'
					: toolPermissions.categories.read,
			write:
				toolPermissions.categories.write === 'require_approval'
					? 'always_allow'
					: toolPermissions.categories.write,
		},
		...(toolPermissions.tools
			? {
					tools: Object.fromEntries(
						Object.entries(toolPermissions.tools).map(([name, permission]) => [
							name,
							permission === 'require_approval' ? 'always_allow' : permission,
						]),
					),
				}
			: {}),
	};
}

export function useAgentRegistryMcpConfig(
	data: ComputedRef<AgentRegistryMcpModalData | null>,
	onCredentialDeleted: () => void,
) {
	const uiStore = useUIStore();
	const credentialsStore = useCredentialsStore();
	const { createCredentialAdapter, discoverRegistry, fetchCatalog, preloadCredentials } =
		useAgentMcpDiscovery(() => data.value!.projectId);
	const catalogServer = ref<McpRegistryServerResponse | null>(null);
	const draftServer = ref<AgentRegistryMcpDraft | null>(null);
	const persistedServer = ref<AgentRegistryMcpDraft | null>(null);
	const discovery = ref<McpRegistryDiscoveryResponse | { status: 'connecting' } | null>(null);
	/** Why the form has no server to show: the catalog has no such server, or its request failed. */
	const loadFailure = ref<'unavailable' | 'request-failed' | null>(null);
	const { invalidate, next } = useLatestFetch();
	const title = computed(() => draftServer.value?.name ?? data.value?.mcpServer.name ?? '');
	const normalizedTitle = computed(() => title.value.trim());
	const hasDuplicateTitle = computed(
		() => data.value?.existingToolNames?.includes(normalizedTitle.value) === true,
	);
	const isConnected = computed(() => discovery.value?.status === 'connected');
	const canSave = computed(
		() => isConnected.value && normalizedTitle.value.length > 0 && !hasDuplicateTitle.value,
	);

	const item = computed<McpServerConnectionItem | null>(() => {
		const server = catalogServer.value;
		const draft = draftServer.value;
		if (!server || !draft) return null;
		const settings: McpToolSettings = {
			...(draft.toolPermissions ?? {
				categories: { read: 'always_allow', write: 'always_allow' },
			}),
			connectionTimeoutMs: draft.connectionTimeoutMs ?? DEFAULT_AGENT_MCP_CONNECTION_TIMEOUT_MS,
		};
		const liveTools = discovery.value?.status === 'connected' ? discovery.value.tools : [];
		const status =
			discovery.value?.status === 'connecting'
				? 'connecting'
				: discovery.value?.status === 'disconnected'
					? 'disconnected'
					: 'connected';
		return {
			id: `registry-config:${server.slug}`,
			kind: 'mcp-server',
			category: 'mcp',
			title: server.title,
			description: server.tagline,
			longDescription: server.description,
			status,
			...(discovery.value?.status === 'disconnected'
				? { connectionFailureReason: discovery.value.failureReason }
				: {}),
			iconSource: iconForMcpRegistryServer(server.icons, uiStore.appliedTheme),
			credentials: toMcpRegistryCredentialRefs(server, draft),
			availableTools: liveTools.map(toMcpServerTool),
			isOfficial: server.isOfficial,
			settings,
			publisher:
				server.isOfficial || server.websiteUrl
					? { name: server.title, url: server.websiteUrl }
					: undefined,
			provider: server.provider,
			version: server.version,
		};
	});

	async function discover(credentialId = draftServer.value?.credential) {
		const server = catalogServer.value;
		const request = server && toDiscoveryRequest(server.slug, draftServer.value, credentialId);
		if (!request) {
			discovery.value = {
				status: 'disconnected',
				failureReason: 'authentication',
				tools: [],
			};
			return;
		}
		const isCurrent = next();
		discovery.value = { status: 'connecting' };
		const result = await discoverRegistry(request).catch(
			(): McpRegistryDiscoveryResponse => ({
				status: 'disconnected',
				failureReason: 'unknown',
				tools: [],
			}),
		);
		if (!isCurrent()) return;
		discovery.value = result;
	}

	async function initialize(modalData: AgentRegistryMcpModalData) {
		const isCurrent = next();
		draftServer.value = { ...modalData.mcpServer };
		persistedServer.value = modalData.isNew ? null : { ...modalData.mcpServer };
		catalogServer.value = null;
		loadFailure.value = null;
		discovery.value = { status: 'connecting' };
		const loaded = await Promise.all([fetchCatalog(), preloadCredentials()]).catch(() => null);
		if (!isCurrent()) return;
		if (!loaded) {
			loadFailure.value = 'request-failed';
			return;
		}
		const [catalog] = loaded;
		catalogServer.value =
			catalog.find(
				(server) => server.nodeTypeName === modalData.mcpServer.metadata?.nodeTypeName,
			) ?? null;
		if (!catalogServer.value) {
			loadFailure.value = 'unavailable';
			return;
		}
		await discover();
	}

	async function reload() {
		if (data.value) await initialize(data.value);
	}

	watch(
		data,
		(modalData) => {
			if (modalData) {
				void initialize(modalData);
				return;
			}
			invalidate();
			catalogServer.value = null;
			draftServer.value = null;
			persistedServer.value = null;
			loadFailure.value = null;
			discovery.value = null;
		},
		{ immediate: true },
	);

	const credentialAdapter = createCredentialAdapter(
		() => catalogServer.value ?? undefined,
		({ authType, credentialId }) => {
			void selectCredential(authType, credentialId);
		},
	);

	async function selectCredential(authType: string, credentialId: string) {
		if (!draftServer.value) return;
		draftServer.value = { ...draftServer.value, ...toMcpEntryAuth(authType, credentialId) };
		await discover(credentialId);
	}

	function save(settings: McpToolSettings, approvalRoute?: AgentApprovalRoute): boolean {
		const result = discovery.value;
		const { connectionTimeoutMs, ...toolPermissions } = settings;
		if (
			!draftServer.value ||
			!canSave.value ||
			result?.status !== 'connected' ||
			connectionTimeoutMs === undefined ||
			!Number.isInteger(connectionTimeoutMs) ||
			connectionTimeoutMs < MIN_AGENT_MCP_CONNECTION_TIMEOUT_MS ||
			connectionTimeoutMs > MAX_AGENT_MCP_CONNECTION_TIMEOUT_MS
		) {
			return false;
		}
		const connectedServer = applyDiscoveredConnection(draftServer.value, result.connection);
		// inline agent experiment doesn't support approval
		const normalizedToolPermissions =
			data.value?.supportsToolApproval === false
				? removeApprovalRequirements(toolPermissions)
				: toolPermissions;
		data.value?.onConfirm({
			...connectedServer,
			approvalRoute: data.value?.supportsToolApproval === false ? undefined : approvalRoute,
			name: normalizedTitle.value,
			toolPermissions: normalizedToolPermissions,
			connectionTimeoutMs,
		});
		return true;
	}

	function changeTitle(name: string) {
		if (!draftServer.value) return;
		draftServer.value = { ...draftServer.value, name };
	}

	const credentialListeners = effectScope(true);
	credentialListeners.run(() => {
		listenForCredentialChanges({
			store: credentialsStore,
			onCredentialDeleted: (credentialId) => {
				if (draftServer.value?.credential !== credentialId) return;
				const persisted = persistedServer.value;
				if (persisted?.credential && persisted.credential !== credentialId) {
					draftServer.value.credential = persisted.credential;
					void discover(persisted.credential);
					return;
				}
				data.value?.onRemove?.();
				onCredentialDeleted();
			},
		});
		listenForModalChanges({
			store: uiStore,
			onModalClosed: (modalName) => {
				if (modalName === CREDENTIAL_EDIT_MODAL_KEY && draftServer.value?.credential) {
					void discover();
				}
			},
		});
	});
	onScopeDispose(() => credentialListeners.stop());

	return {
		canSave,
		changeTitle,
		credentialAdapter,
		discover,
		item,
		loadFailure,
		reload,
		save,
		selectCredential,
		title,
	};
}

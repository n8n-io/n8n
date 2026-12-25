import type { McpServerResponse, McpServerUrlTarget } from '@n8n/api-types';
import { useClipboard } from '@n8n/composables/useClipboard';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { MCP_SERVER_SHARE_PATH } from '../mcp-servers.constants';

/** Where the builder clicked the copy action. */
export type McpServerCopySource = 'server_page' | 'server_menu' | 'list_card' | 'connections_tab';

type CopiedServer = Pick<McpServerResponse, 'id' | 'slug' | 'publishedSlug' | 'project'>;

/**
 * The slug that the server URL serves now: the published one. A draft URL change waits for the
 * publish. A server that was never published shows the slug of its draft.
 */
export function liveSlug(server: Pick<McpServerResponse, 'slug' | 'publishedSlug'>): string {
	return server.publishedSlug ?? server.slug;
}

/**
 * The server URL ("Production URL") is `<instance>/mcp-servers/<slug>` and serves the published
 * version. The test URL is `<server URL>/preview` and serves the draft.
 */
export function useMcpServerUrl() {
	const rootStore = useRootStore();
	const i18n = useI18n();
	const toast = useToast();
	const telemetry = useTelemetry();
	const { copy } = useClipboard();

	const editorBase = () => rootStore.urlBaseEditor.replace(/\/+$/, '');

	function serverUrl(slug: string) {
		return `${editorBase()}/mcp-servers/${slug}`;
	}

	function previewUrl(slug: string) {
		return `${serverUrl(slug)}/preview`;
	}

	/** The production URL uses the slug of the published version, the test URL the slug of the draft. */
	function urlFor(
		server: Pick<McpServerResponse, 'slug' | 'publishedSlug'>,
		target: McpServerUrlTarget,
	) {
		return target === 'preview' ? previewUrl(server.slug) : serverUrl(liveSlug(server));
	}

	/** The page that tells a colleague how to add the server to an AI client. */
	function shareUrl(slug: string) {
		return `${editorBase()}${MCP_SERVER_SHARE_PATH}/${slug}`;
	}

	/** Each toast says who can connect, so the builder knows who can use the link. */
	async function copyServerUrl(server: CopiedServer, source: McpServerCopySource) {
		trackCopy(server, 'url', source);
		await copy(urlFor(server, 'published'));
		showCopied(server, 'mcpServers.copyUrl.toast.title');
	}

	async function copyShareLink(server: CopiedServer, source: McpServerCopySource) {
		trackCopy(server, 'share_link', source);
		await copy(shareUrl(liveSlug(server)));
		showCopied(server, 'mcpServers.copyShareLink.toast.title');
	}

	function trackCopy(
		server: CopiedServer,
		link: 'url' | 'share_link',
		source: McpServerCopySource,
	) {
		telemetry.track(TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_COPIED_CUSTOM_MCP_SERVER_URL, {
			server_id: server.id,
			link,
			source,
		});
	}

	function showCopied(
		server: Pick<McpServerResponse, 'project'>,
		title: 'mcpServers.copyUrl.toast.title' | 'mcpServers.copyShareLink.toast.title',
	) {
		toast.showMessage({
			type: 'success',
			title: i18n.baseText(title),
			message:
				server.project.type === 'personal'
					? i18n.baseText('mcpServers.copyUrl.toast.personalProject')
					: i18n.baseText('mcpServers.copyUrl.toast.teamProject', {
							interpolate: { project: server.project.name },
						}),
		});
	}

	return { serverUrl, urlFor, shareUrl, copyServerUrl, copyShareLink };
}

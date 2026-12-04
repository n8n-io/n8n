import type {
	CompleteConnectLinkBody,
	CompleteConnectLinkResultDto,
	ConnectLinkDto,
} from '@n8n/connectors-manifest';

import type { Config } from '../config';
import { generateToken, hashToken } from '../crypto';
import type { Connection, ConnectLink, Store } from '../db/store';
import { badRequest, HttpError, notFound } from '../errors';
import type { RegistryService } from '../registry/registry.service';
import type { ConnectionService } from './connection.service';
import type { N8nService } from './n8n.service';

const LINK_TTL_MS = 15 * 60 * 1000;

function linkStatus(link: ConnectLink): ConnectLinkDto['status'] {
	if (link.usedAt) return 'used';
	return new Date(link.expiresAt).getTime() <= Date.now() ? 'expired' : 'pending';
}

/**
 * Connect links let an agent send the user to a page where they connect a
 * service. Secrets go only through this page, never through the chat.
 */
export class ConnectLinkService {
	// Set after construction, because the n8n and connection services depend on each other.
	n8n?: N8nService;

	constructor(
		private readonly store: Store,
		private readonly config: Config,
		private readonly registry: RegistryService,
		private readonly connections: ConnectionService,
	) {}

	create(userId: string, integrationSlug: string): { url: string; expiresAt: string } {
		const code = generateToken('');
		const expiresAt = new Date(Date.now() + LINK_TTL_MS).toISOString();
		this.store.createConnectLink(hashToken(code), userId, integrationSlug, expiresAt);
		return { url: `${this.config.publicUrl}/connect/${code}`, expiresAt };
	}

	/** Finds a link of the user. Links of other users look like unknown links. */
	private find(userId: string, code: string): ConnectLink {
		const link = this.store.findConnectLink(hashToken(code));
		if (!link || link.userId !== userId) throw notFound('Connect link');
		return link;
	}

	get(userId: string, code: string): ConnectLinkDto {
		const link = this.find(userId, code);
		const integration = this.registry.getIntegration(link.integrationSlug);
		if (!integration) throw notFound('Integration');
		return {
			integrationSlug: link.integrationSlug,
			integrationTitle: integration.manifest.title,
			iconUrl: this.registry.iconUrl(integration),
			expiresAt: link.expiresAt,
			status: linkStatus(link),
			activeConnectionName:
				this.store.findActiveConnection(userId, link.integrationSlug)?.name ?? null,
		};
	}

	/** Checks that a link of the user can still be used. Returns its hash. */
	requirePending(userId: string, code: string, integrationSlug?: string): string {
		const link = this.find(userId, code);
		const status = linkStatus(link);
		if (status !== 'pending')
			throw new HttpError(
				410,
				`This link was already ${status === 'used' ? 'used' : 'expired'}. Ask your agent for a new link`,
			);
		if (integrationSlug && link.integrationSlug !== integrationSlug) {
			throw badRequest('This link is for another integration');
		}
		return hashToken(code);
	}

	/**
	 * Uses a link for a new connection. The service the agent asked for must work at once,
	 * so the connection becomes active.
	 */
	useWithConnection(userId: string, codeHash: string, connection: Connection) {
		this.store.useConnectLink(codeHash);
		this.store.setConnectionActive(userId, connection, true);
	}

	async complete(
		userId: string,
		code: string,
		body: CompleteConnectLinkBody,
	): Promise<CompleteConnectLinkResultDto> {
		const codeHash = this.requirePending(userId, code);
		const link = this.find(userId, code);
		const integration = this.registry.getIntegration(link.integrationSlug);
		if (!integration) throw notFound('Integration');

		let connectionId: string;
		if (body.mode === 'manual') {
			const connection = this.connections.create(userId, {
				name: body.name?.trim() || integration.manifest.title,
				integrationSlug: link.integrationSlug,
				authMethodId: body.authMethodId,
				data: body.data,
			});
			connectionId = connection.id;
		} else {
			if (!this.n8n) throw new Error('The n8n service is not set');
			// Check the type first, so n8n does not export a credential that the link cannot use.
			const credentials = await this.n8n.listCredentials(userId, body.instanceId);
			const credential = credentials.find((c) => c.id === body.credentialId);
			if (!credential || credential.integrationSlug !== link.integrationSlug) {
				throw badRequest(`Choose a ${integration.manifest.title} credential`);
			}
			const result = await this.n8n.importCredentials(
				userId,
				body.instanceId,
				[body.credentialId],
				link.integrationSlug,
			);
			const imported = result.imported[0];
			if (!imported) throw badRequest(result.errors[0]?.message ?? 'The import failed');
			connectionId = imported.connection.id;
		}

		this.useWithConnection(userId, codeHash, this.connections.get(userId, connectionId));
		const test = await this.connections.test(userId, connectionId);
		return { connection: this.connections.toDto(this.connections.get(userId, connectionId)), test };
	}
}

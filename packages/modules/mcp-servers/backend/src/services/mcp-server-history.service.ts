import {
	mcpServerDraftVersionIdSchema,
	type McpServerPublishEventResponse,
	type McpServerVersionResponse,
	type NameMcpServerVersionDto,
} from '@n8n/api-types';
import { accountSummary, UserRepository } from '@n8n/db';
import { Service } from '@n8n/di';

import { McpServerVersionRepository } from '../database/repositories/mcp-server-version.repository';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServersService } from './mcp-servers.service';

@Service()
export class McpServerHistoryService {
	constructor(
		private readonly servers: McpServersService,
		private readonly repository: McpServerVersionRepository,
		private readonly users: UserRepository,
	) {}

	async versions(projectId: string, serverId: string, offset: number) {
		const { draftVersionId, publishedVersionId } = await this.servers.find(projectId, serverId);
		const { items, total } = await this.repository.versionPage(serverId, draftVersionId, offset);
		const authors = await this.authors(items.map((item) => item.createdById));
		return {
			total,
			items: items.map(
				(version): McpServerVersionResponse => ({
					id: version.id,
					// eslint-disable-next-line id-denylist -- The version number, not the row ID.
					number: version.number,
					labelName: version.labelName,
					labelDescription: version.labelDescription,
					isDraft: version.id === draftVersionId,
					isPublished: version.id === publishedVersionId,
					author: version.createdById ? (authors.get(version.createdById) ?? null) : null,
					createdAt: version.createdAt.toISOString(),
				}),
			),
		};
	}

	async publishEvents(projectId: string, serverId: string, offset: number) {
		await this.servers.find(projectId, serverId);
		const { items, total, versions } = await this.repository.publishEventPage(serverId, offset);
		const authors = await this.authors(items.map((item) => item.userId));
		return {
			total,
			items: items.map(
				(item): McpServerPublishEventResponse => ({
					id: item.id,
					versionId: item.versionId,
					event: item.event,
					// eslint-disable-next-line id-denylist -- The version number, not the row ID.
					number: versions.get(item.versionId)?.number ?? null,
					labelName: versions.get(item.versionId)?.labelName ?? null,
					author: item.userId ? (authors.get(item.userId) ?? null) : null,
					createdAt: item.createdAt.toISOString(),
				}),
			),
		};
	}

	async nameVersion(
		projectId: string,
		serverId: string,
		versionId: string,
		dto: NameMcpServerVersionDto,
	) {
		await this.servers.find(projectId, serverId);
		if (!mcpServerDraftVersionIdSchema.safeParse(versionId).success) {
			throw new McpServerNotFoundError();
		}
		const updated = await this.repository.setLabel(serverId, versionId, {
			labelName: dto.versionName,
			labelDescription: dto.description || null,
		});
		if (!updated) throw new McpServerNotFoundError();
	}

	private async authors(ids: Array<string | null>) {
		const users = await this.users.findManyByIds([...new Set(ids.filter((id) => id !== null))]);
		return new Map(
			users.map((user) => {
				const { firstName, lastName, email } = accountSummary(user);
				return [user.id, [firstName, lastName].filter(Boolean).join(' ') || email];
			}),
		);
	}
}

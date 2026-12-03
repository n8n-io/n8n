import type { AgentShareResponse, CreateAgentShareDto } from '@n8n/api-types';
import { UrlService } from '@n8n/backend-services';
import {
	DataTableNameConflictError,
	DataTableNotFoundError,
	DataTableService,
} from '@n8n/backend-module-data-table';
import { Service } from '@n8n/di';
import { randomUUID } from 'node:crypto';

/** The name of the data table that holds the shared blocks of one project. */
export const AGENT_SHARES_TABLE_NAME = 'Agent shares';

/** The path of the public route. The controller and the link use the same path. */
export const AGENT_SHARE_PATH = 'agent-shares';

export interface StoredAgentShare {
	kind: CreateAgentShareDto['kind'];
	content: string;
}

/**
 * Stores shared reply blocks in a data table of the project, one row for each share.
 * A user can see the rows in the project and can delete a row to stop the share.
 */
@Service()
export class AgentShareService {
	constructor(
		private readonly dataTables: DataTableService,
		private readonly urlService: UrlService,
	) {}

	async create(projectId: string, dto: CreateAgentShareDto): Promise<AgentShareResponse> {
		const table = await this.getOrCreateTable(projectId);
		const shareId = randomUUID();
		await this.dataTables.insertRows(table.id, projectId, [
			{ shareId, kind: dto.kind, content: dto.content },
		]);
		const base = this.urlService.getInstanceBaseUrl().replace(/\/$/, '');
		return { url: `${base}/${AGENT_SHARE_PATH}/${table.id}/${shareId}` };
	}

	/** The block of a public link, or undefined when no such share exists. */
	async find(dataTableId: string, shareId: string): Promise<StoredAgentShare | undefined> {
		let projectId: string;
		try {
			projectId = await this.dataTables.getProjectIdForDataTable(dataTableId);
		} catch (error) {
			if (error instanceof DataTableNotFoundError) return undefined;
			throw error;
		}

		// Only the share table is public. A link must not read any other data table.
		const table = await this.findTable(projectId);
		if (table?.id !== dataTableId) return undefined;

		const { data } = await this.dataTables.getManyRowsAndCount(dataTableId, projectId, {
			take: 1,
			filter: {
				type: 'and',
				filters: [{ columnName: 'shareId', condition: 'eq', value: shareId }],
			},
		});
		const row = data[0];
		if (!row) return undefined;
		const { kind, content } = row;
		if ((kind !== 'json' && kind !== 'html') || typeof content !== 'string') return undefined;
		return { kind, content };
	}

	private async findTable(projectId: string) {
		const { data } = await this.dataTables.getManyAndCount({
			filter: { projectId, name: AGENT_SHARES_TABLE_NAME },
			take: 1,
		});
		return data[0];
	}

	private async getOrCreateTable(projectId: string) {
		const existing = await this.findTable(projectId);
		if (existing) return existing;
		try {
			return await this.dataTables.createDataTable(projectId, {
				name: AGENT_SHARES_TABLE_NAME,
				columns: [
					{ name: 'shareId', type: 'string' },
					{ name: 'kind', type: 'string' },
					{ name: 'content', type: 'string' },
				],
			});
		} catch (error) {
			// Two shares at once can both try to create the table. The second one reads it.
			if (!(error instanceof DataTableNameConflictError)) throw error;
			const created = await this.findTable(projectId);
			if (!created) throw error;
			return created;
		}
	}
}

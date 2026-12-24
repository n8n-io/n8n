import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { isRecord } from '@n8n/utils/is-record';
import { jsonParse } from 'n8n-workflow';

import { AgentResourceEntity } from '../entities/agent-resource.entity';

/** The active session of an integration conversation. */
interface ChatSessionGeneration {
	/** Rotation counter for a base thread id; 0 means the original, unsuffixed thread. */
	generation: number;
	lastActivityAt: number;
}

const CHAT_SESSION_GENERATION_KEY = 'chatSessionGeneration';

class AgentResourceTable extends BaseRepository<AgentResourceEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentResourceEntity, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentResourceRepository {
	private readonly table: AgentResourceTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentResourceTable(dataSource, transactionRunner);
	}

	async ensureExists(resourceId: string, ctx: OperationContext): Promise<void> {
		// Concurrent callers can create the same resource. Keep the first row.
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(AgentResourceEntity)
			.values({ id: resourceId, metadata: null })
			.orIgnore()
			.execute();
	}

	/**
	 * The session pointer is stored on the resource row of the base thread id,
	 * because session deletion removes thread rows but never resource rows.
	 */
	async findChatSessionGeneration(
		baseThreadId: string,
		ctx: OperationContext,
	): Promise<ChatSessionGeneration | null> {
		const resource = await this.table
			.managerFor(ctx)
			.findOneBy(AgentResourceEntity, { id: baseThreadId });
		const value = parseMetadata(resource?.metadata)[CHAT_SESSION_GENERATION_KEY];
		return isChatSessionGeneration(value) ? value : null;
	}

	/** Keeps the other metadata keys of the row. */
	async saveChatSessionGeneration(
		baseThreadId: string,
		session: ChatSessionGeneration,
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);
		const resource = await manager.findOneBy(AgentResourceEntity, { id: baseThreadId });
		const metadata = {
			...parseMetadata(resource?.metadata),
			[CHAT_SESSION_GENERATION_KEY]: session,
		};
		await manager.upsert(
			AgentResourceEntity,
			{ id: baseThreadId, metadata: JSON.stringify(metadata) },
			['id'],
		);
	}
}

function parseMetadata(value: string | null | undefined): Record<string, unknown> {
	if (!value) return {};
	const parsed = jsonParse<unknown>(value, { fallbackValue: {} });
	return isRecord(parsed) ? parsed : {};
}

function isChatSessionGeneration(value: unknown): value is ChatSessionGeneration {
	return (
		isRecord(value) &&
		typeof value.generation === 'number' &&
		typeof value.lastActivityAt === 'number'
	);
}

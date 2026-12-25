import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, IsNull, Not } from '@n8n/typeorm';
import { isDraftIntegration } from '@n8n/api-types';

import { readInboundUserMessage } from '../utils/inbound-attachments';
import { AgentMessageEntity } from '../entities/agent-message.entity';
import { AgentMessageQueue } from '../entities/agent-message-queue.entity';
import { Agent } from '../entities/agent.entity';
import type { AgentQueueDispatch, QueuedUserChatMessage } from '../types/agent-queued-message';

@Service()
export class AgentMessageQueueRepository extends BaseRepository<AgentMessageQueue> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentMessageQueue, dataSource.manager, transactionRunner);
	}

	async enqueue(
		threadId: string,
		messageId: string,
		payload: AgentQueueDispatch,
		ctx: OperationContext,
	) {
		const repository = this.managerFor(ctx).getRepository(AgentMessageQueue);
		const last = await repository.findOne({ where: { threadId }, order: { position: 'DESC' } });
		return await repository.save(
			repository.create({
				threadId,
				messageId,
				position: (last?.position ?? -1) + 1,
				payload,
				executionId: null,
				steeringExecutionId: null,
				steeringOrder: null,
			}),
		);
	}

	async listPending(threadId: string, ctx: OperationContext = {}) {
		return await this.managerFor(ctx).find(AgentMessageQueue, {
			where: { threadId, executionId: IsNull() },
			relations: { message: true },
			order: { position: 'ASC', id: 'ASC' },
		});
	}

	/**
	 * Whether the thread has a queued or claimed message, hidden machine turns
	 * included. A hidden follow-up turn waits here between two executions, so
	 * the thread still has work when no execution runs.
	 */
	async hasItems(threadId: string, ctx: OperationContext = {}): Promise<boolean> {
		return await this.managerFor(ctx).existsBy(AgentMessageQueue, { threadId });
	}

	async findItem(threadId: string, id: string, ctx: OperationContext) {
		return await this.managerFor(ctx).findOne(AgentMessageQueue, {
			where: { threadId, id },
			relations: { message: true },
		});
	}

	async movePending(
		threadId: string,
		id: string,
		targetId: string,
		expectedIds: string[],
		kind: QueuedUserChatMessage['kind'],
		ctx: OperationContext,
	): Promise<boolean> {
		const manager = this.managerFor(ctx);
		const pending = await manager.find(AgentMessageQueue, {
			where: { threadId, executionId: IsNull(), steeringExecutionId: IsNull() },
			relations: { message: true },
			order: { position: 'ASC', id: 'ASC' },
		});
		// Clients do not see hidden machine turns, so they keep their positions.
		const items = pending.filter((entry) => entry.message.origin?.hidden !== true);
		if (
			items.length !== expectedIds.length ||
			items.some((item, index) => item.id !== expectedIds[index])
		) {
			return false;
		}
		const from = items.findIndex((item) => item.id === id);
		const to = items.findIndex((item) => item.id === targetId);
		const item = items[from];
		if (!item || to < 0 || from === to) return false;
		const start = Math.min(from, to);
		const end = Math.max(from, to);
		if (items.slice(start, end + 1).some((entry) => entry.payload.kind !== kind)) return false;

		const reordered = [...items];
		reordered.splice(from, 1);
		reordered.splice(to, 0, item);
		for (let index = start; index <= end; index++) {
			await manager.update(AgentMessageQueue, reordered[index].id, {
				position: items[index].position,
			});
		}
		return true;
	}

	async removePending(threadId: string, id: string, ctx: OperationContext) {
		const result = await this.managerFor(ctx).delete(AgentMessageQueue, {
			threadId,
			id,
			executionId: IsNull(),
			steeringExecutionId: IsNull(),
		});
		return result.affected === 1;
	}

	async discardPending(threadId: string, ctx: OperationContext) {
		const manager = this.managerFor(ctx);
		const items = await this.listPending(threadId, ctx);

		if (!items.length) return [];

		const attachmentIds = items.flatMap((item) =>
			readInboundUserMessage(item.message.content).attachments.map((attachment) => attachment.id),
		);

		await manager.delete(AgentMessageQueue, { id: In(items.map((item) => item.id)) });
		await manager.update(
			AgentMessageEntity,
			{ id: In(items.map((item) => item.messageId)) },
			{
				content: { role: 'user', content: [] },
				author: null,
				modelContent: null,
				modelContextAt: null,
			},
		);

		return attachmentIds;
	}

	async discardPendingForSession(threadId: string, ctx: OperationContext): Promise<void> {
		await this.managerFor(ctx).delete(AgentMessageQueue, { threadId, executionId: IsNull() });
	}

	/**
	 * The kind of the message that the next claim of the thread runs, and for
	 * an `integration` message its chat platform (the origin source). Preview
	 * messages also carry the chat mode and whether the thread is a test chat,
	 * so placement can keep simulations on a main. `null` when nothing pending
	 * can run next: no pending message, or the first one is reserved for a
	 * running turn's steering.
	 */
	async findNextPending(
		threadId: string,
		ctx: OperationContext = {},
	): Promise<{
		kind: AgentQueueDispatch['kind'];
		platform?: string;
		mode?: QueuedUserChatMessage['mode'];
		testChat?: boolean;
	} | null> {
		const next = await this.managerFor(ctx).findOne(AgentMessageQueue, {
			where: { threadId, executionId: IsNull() },
			relations: { message: true, thread: true },
			order: { position: 'ASC', id: 'ASC' },
		});
		if (next?.steeringExecutionId !== null) return null;
		const { kind } = next.payload;
		if (kind !== 'integration') {
			const mode = next.payload.kind !== 'integration' ? next.payload.mode : undefined;
			return {
				kind,
				...(mode !== undefined ? { mode } : {}),
				...(next.thread?.testChat ? { testChat: true } : {}),
			};
		}
		return { kind, platform: next.message.origin?.source ?? undefined };
	}

	async findHead(threadId: string, ctx: OperationContext) {
		return await this.managerFor(ctx).findOne(AgentMessageQueue, {
			where: { threadId },
			relations: { message: true },
			order: { position: 'ASC', id: 'ASC' },
		});
	}

	async reserveSteering(threadId: string, id: string, executionId: string, ctx: OperationContext) {
		const last = await this.managerFor(ctx).findOne(AgentMessageQueue, {
			where: { threadId, steeringExecutionId: executionId },
			order: { steeringOrder: 'DESC' },
		});
		const result = await this.managerFor(ctx).update(
			AgentMessageQueue,
			{ threadId, id, executionId: IsNull(), steeringExecutionId: IsNull() },
			{ steeringExecutionId: executionId, steeringOrder: (last?.steeringOrder ?? 0) + 1 },
		);
		return result.affected === 1;
	}

	async findSteering(threadId: string, executionId: string, ctx: OperationContext) {
		return await this.managerFor(ctx).find(AgentMessageQueue, {
			where: { threadId, executionId: IsNull(), steeringExecutionId: executionId },
			relations: { message: true },
			order: { steeringOrder: 'ASC' },
		});
	}

	/**
	 * Cheap, unlocked pre-check for `findSteering`: lets a steering consumer skip its
	 * locking transaction on every input boundary that has nothing queued to merge.
	 */
	async hasSteeringFor(threadId: string, executionId: string, ctx: OperationContext = {}) {
		return await this.managerFor(ctx).existsBy(AgentMessageQueue, {
			threadId,
			executionId: IsNull(),
			steeringExecutionId: executionId,
		});
	}

	async findSteeringExecutionIds(threadId: string, ctx: OperationContext): Promise<string[]> {
		const items = await this.managerFor(ctx).find(AgentMessageQueue, {
			select: ['steeringExecutionId'],
			where: { threadId, steeringExecutionId: Not(IsNull()) },
		});
		return [
			...new Set(
				items.flatMap((item) => (item.steeringExecutionId ? [item.steeringExecutionId] : [])),
			),
		];
	}

	async releaseSteering(threadId: string, executionId: string, ctx: OperationContext) {
		const result = await this.managerFor(ctx).update(
			AgentMessageQueue,
			{ threadId, steeringExecutionId: executionId },
			{ steeringExecutionId: null, steeringOrder: null },
		);
		return (result.affected ?? 0) > 0;
	}

	async consumeSteering(
		threadId: string,
		executionId: string,
		ids: string[],
		ctx: OperationContext,
	) {
		if (ids.length === 0) return;
		await this.managerFor(ctx).delete(AgentMessageQueue, {
			threadId,
			steeringExecutionId: executionId,
			executionId: IsNull(),
			id: In(ids),
		});
	}

	async findActive(threadId: string, ctx: OperationContext) {
		return await this.managerFor(ctx).findOneBy(AgentMessageQueue, {
			threadId,
			executionId: Not(IsNull()),
		});
	}

	async findThreadIds(ctx: OperationContext = {}): Promise<string[]> {
		const rows = await this.managerFor(ctx)
			.createQueryBuilder(AgentMessageQueue, 'queue')
			.select('queue.threadId', 'threadId')
			.distinct(true)
			.getRawMany<{ threadId: string }>();
		return rows.map(({ threadId }) => threadId);
	}

	/**
	 * Threads with a pending message and no turn in progress. The leader sends
	 * a drain job only for these, so a busy thread does not get a job each scan.
	 */
	async findDispatchableThreadIds(ctx: OperationContext = {}): Promise<string[]> {
		const manager = this.managerFor(ctx);
		const active = manager
			.createQueryBuilder(AgentMessageQueue, 'active')
			.select('1')
			.where('active.threadId = queue.threadId')
			.andWhere('active.executionId IS NOT NULL');
		const rows = await manager
			.createQueryBuilder(AgentMessageQueue, 'queue')
			.select('queue.threadId', 'threadId')
			.distinct(true)
			.where('queue.executionId IS NULL')
			.andWhere('queue.steeringExecutionId IS NULL')
			.andWhere(`NOT EXISTS (${active.getQuery()})`)
			.getRawMany<{ threadId: string }>();
		return rows.map(({ threadId }) => threadId);
	}

	async linkExecution(
		id: string,
		previousId: string | null,
		executionId: string,
		ctx: OperationContext,
	) {
		const result = await this.managerFor(ctx).update(
			AgentMessageQueue,
			{ id, executionId: previousId ?? IsNull() },
			{ executionId },
		);
		return result.affected === 1;
	}

	async removeActive(threadId: string, executionId: string, ctx: OperationContext) {
		const result = await this.managerFor(ctx).delete(AgentMessageQueue, { threadId, executionId });
		return result.affected === 1;
	}

	async findDeliveryState(id: string) {
		return await this.findOne({ where: { id }, relations: { execution: true } });
	}

	async findPublishedConnection(
		agentId: string,
		projectId: string,
		source: string,
		credentialId: string | undefined,
		ctx: OperationContext = {},
	) {
		const agent = await this.managerFor(ctx).findOne(Agent, {
			select: ['integrations', 'activeVersionId'],
			where: { id: agentId, projectId },
		});
		if (!agent?.activeVersionId) return undefined;
		// Without a credential, the first published connection of the platform.
		return agent.integrations?.find(
			(connection) =>
				connection.type === source &&
				(credentialId === undefined || connection.credentialId === credentialId) &&
				!isDraftIntegration(connection),
		);
	}
}

import type { TransactionRunner } from '@n8n/db';
import { DataSource } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { McpServerEvent } from '../database/entities/mcp-server-event.entity';
import { McpServerEventRepository } from '../database/repositories/mcp-server-event.repository';
import { McpServerEventPruneTask } from '../services/mcp-server-event-prune.task';

const serverId = '0190a8d6-4a2e-7000-8000-000000000001';
const otherServer = '0190a8d6-4a2e-7000-8000-000000000002';
const eventTypeId = '0190a8d6-4a2e-7000-8000-000000000003';
const otherType = '0190a8d6-4a2e-7000-8000-000000000004';
const event = {
	serverId,
	eventTypeId,
	name: 'order.created',
	data: { order: { value: 42 } },
	workflowId: null,
	executionId: null,
};

describe('MCP server event retention', () => {
	const db = new DataSource({
		type: 'sqlite',
		database: ':memory:',
		entities: [McpServerEvent],
		synchronize: true,
	});
	const events = new McpServerEventRepository(db, mock<TransactionRunner>());
	const task = new McpServerEventPruneTask(events);

	beforeAll(async () => {
		await db.initialize();
	});

	afterEach(async () => {
		await db.manager.clear(McpServerEvent);
	});

	afterAll(async () => {
		await db.destroy();
	});

	it('pages a single event type in cursor order across gaps and renames', async () => {
		const cursor = await events.append(event, {});
		await events.append({ ...event, serverId: otherServer }, {});
		await events.append({ ...event, eventTypeId: otherType }, {});
		const first = await events.append({ ...event, name: 'order.new' }, {});
		const second = await events.append(event, {});
		const last = await events.append(event, {});
		await events.append({ ...event, eventTypeId: otherType }, {});

		expect(await events.hasCursor(serverId, eventTypeId, cursor)).toBe(true);
		expect(await events.hasCursor(serverId, otherType, cursor)).toBe(false);
		expect(await events.hasCursor(serverId, otherType, 0)).toBe(true);
		expect(await events.latest(serverId, eventTypeId)).toBe(last);
		expect(await events.readAfter(serverId, eventTypeId, cursor, 2)).toMatchObject([
			{ id: first, name: 'order.new', data: { order: { value: 42 } } },
			{ id: second },
		]);
	});

	it('hides events after 24 hours even before pruning', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-17T12:00:00Z'));
		const result = await db.manager.insert(McpServerEvent, {
			...event,
			createdAt: new Date('2026-12-16T12:00:00Z'),
		});
		const cursor = Number(result.identifiers[0].id);

		expect(await events.hasCursor(serverId, eventTypeId, cursor)).toBe(false);
		expect(await events.latest(serverId, eventTypeId)).toBe(0);
		expect(await events.readAfter(serverId, eventTypeId, 0, 10)).toEqual([]);
		expect(await events.recent(serverId)).toEqual([]);
	});

	it('shows only the newest 50 entries of the server without payloads', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-17T12:00:00Z'));
		const rows = Array.from({ length: 51 }, (_, index) => ({
			...event,
			workflowId: 'wf',
			executionId: String(index),
			createdAt: new Date('2026-12-16T12:00:00.001Z'),
		}));
		const result = await db.manager.insert(McpServerEvent, rows);
		await events.append({ ...event, serverId: otherServer }, {});

		const log = await events.recent(serverId);

		expect(log).toHaveLength(50);
		expect(log[0]).toEqual({
			eventId: String(result.identifiers[50].id),
			name: 'order.created',
			createdAt: '2026-12-16T12:00:00.001Z',
			workflowId: 'wf',
			executionId: '50',
		});
		expect(log[49].executionId).toBe('1');
	});

	it('respects cancellation and deletes expired rows across batches without reusing IDs', async () => {
		const expired = Array.from({ length: 501 }, () => ({ ...event, createdAt: new Date(0) }));
		const result = await db.manager.insert(McpServerEvent, expired);
		const cursor = Number(result.identifiers[500].id);

		await task.run(AbortSignal.abort());
		expect(await db.manager.count(McpServerEvent)).toBe(501);
		await task.run(new AbortController().signal);
		expect(await db.manager.count(McpServerEvent)).toBe(0);
		expect(await events.append(event, {})).toBeGreaterThan(cursor);
	});

	it('retains the newest 10,000 across types for each server separately', async () => {
		const other = await events.append({ ...event, serverId: otherServer }, {});
		const oldest = await events.append({ ...event, eventTypeId: otherType }, {});
		for (let i = 0; i < 21; i++) {
			await db.manager.insert(
				McpServerEvent,
				Array.from({ length: 500 }, () => ({ ...event, executionId: String(i) })),
			);
		}

		await task.run(new AbortController().signal);

		expect(await db.manager.countBy(McpServerEvent, { serverId })).toBe(10_000);
		expect(await events.hasCursor(serverId, otherType, oldest)).toBe(false);
		expect(await events.latest(otherServer, eventTypeId)).toBe(other);
		expect(await events.readAfter(serverId, eventTypeId, 0, 1)).toMatchObject([
			{ executionId: '1' },
		]);
	});
});

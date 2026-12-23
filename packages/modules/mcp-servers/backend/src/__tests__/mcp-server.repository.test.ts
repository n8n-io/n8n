import type { TransactionRunner } from '@n8n/db';
import type { DataSource } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerDraftChangedError } from '../errors/mcp-server-draft-changed.error';

function repositoryWith(getOne: () => Promise<unknown>) {
	const query = {
		where: vi.fn().mockReturnThis(),
		setLock: vi.fn().mockReturnThis(),
		setOnLocked: vi.fn().mockReturnThis(),
		getOne: vi.fn(getOne),
	};
	const manager = {
		connection: { options: { type: 'postgres' } },
		createQueryBuilder: vi.fn(() => query),
	};
	const dataSource = mock<DataSource>({ manager: manager as never });
	return { repository: new McpServerRepository(dataSource, mock<TransactionRunner>()), query };
}

describe('McpServerRepository.lockInProject', () => {
	it('locks the row with NOWAIT on Postgres', async () => {
		const row = { id: 'server-1' };
		const { repository, query } = repositoryWith(async () => row);

		await expect(repository.lockInProject('project-1', 'server-1')).resolves.toBe(row);
		expect(query.setLock).toHaveBeenCalledWith('pessimistic_write');
		expect(query.setOnLocked).toHaveBeenCalledWith('nowait');
	});

	it('answers 409 at once when another write holds the lock', async () => {
		const { repository } = repositoryWith(async () => {
			throw Object.assign(new Error('could not obtain lock'), { driverError: { code: '55P03' } });
		});

		await expect(repository.lockInProject('project-1', 'server-1')).rejects.toBeInstanceOf(
			McpServerDraftChangedError,
		);
	});

	it('passes other database errors on', async () => {
		const failure = Object.assign(new Error('boom'), { driverError: { code: '57014' } });
		const { repository } = repositoryWith(async () => {
			throw failure;
		});

		await expect(repository.lockInProject('project-1', 'server-1')).rejects.toBe(failure);
	});
});

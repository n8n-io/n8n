import type { TransactionRunner } from '@n8n/db';
import type { DataSource, EntityManager } from '@n8n/typeorm';
import {
	MessageEventBusDestinationTypeNames,
	type MessageEventBusDestinationOptions,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { EventDestinations } from '../../entities';
import { EventDestinationsRepository } from '../event-destination.repository';

function createFixture() {
	const manager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager });
	const transactionRunner = mock<TransactionRunner>({
		run: vi.fn(async (ctx, fn) => await fn(ctx)),
	});
	const repository = new EventDestinationsRepository(dataSource, transactionRunner);

	return { repository, manager, transactionRunner };
}

const makeDestination = (
	id = 'dest-1',
	overrides: Partial<MessageEventBusDestinationOptions> = {},
): MessageEventBusDestinationOptions => ({
	id,
	__type: MessageEventBusDestinationTypeNames.webhook,
	label: 'Audit Webhook',
	...overrides,
});

describe('EventDestinationsRepository', () => {
	describe('upsertDestination', () => {
		it('upserts the destination by id and skips unchanged updates', async () => {
			const { repository, manager } = createFixture();
			const destination = makeDestination('dest-1');

			await repository.upsertDestination('dest-1', destination, {});

			expect(manager.upsert).toHaveBeenCalledWith(
				EventDestinations,
				{ id: 'dest-1', destination },
				{ skipUpdateIfNoValuesChanged: true, conflictPaths: ['id'] },
			);
		});
	});

	describe('deleteById', () => {
		it('deletes only the destination matching the given id', async () => {
			const { repository, manager } = createFixture();

			await repository.deleteById('dest-1', {});

			expect(manager.delete).toHaveBeenCalledWith(EventDestinations, { id: 'dest-1' });
		});
	});

	describe('createIfNew', () => {
		it('inserts the destination and returns true when the id does not exist', async () => {
			const { repository, manager } = createFixture();
			const destination = makeDestination('dest-1');

			await expect(repository.createIfNew('dest-1', destination, {})).resolves.toBe(true);
			expect(manager.insert).toHaveBeenCalledWith(EventDestinations, {
				id: 'dest-1',
				destination,
			});
		});
	});

	describe('replaceAll', () => {
		it('deletes existing rows then inserts the replacement rows inside a transaction', async () => {
			const { repository, manager, transactionRunner } = createFixture();
			const rows = [
				{ id: 'dest-1', destination: makeDestination('dest-1') },
				{ id: 'dest-2', destination: makeDestination('dest-2') },
			];

			await repository.replaceAll(rows, {});

			expect(transactionRunner.run).toHaveBeenCalledOnce();
			expect(manager.delete).toHaveBeenCalledWith(EventDestinations, {});
			expect(manager.insert).toHaveBeenCalledWith(EventDestinations, rows);
			expect(manager.delete.mock.invocationCallOrder[0]).toBeLessThan(
				manager.insert.mock.invocationCallOrder[0],
			);
		});

		it('deletes existing rows without inserting when rows is empty', async () => {
			const { repository, manager, transactionRunner } = createFixture();

			await repository.replaceAll([], {});

			expect(transactionRunner.run).toHaveBeenCalledOnce();
			expect(manager.delete).toHaveBeenCalledWith(EventDestinations, {});
			expect(manager.insert).not.toHaveBeenCalled();
		});
	});
});

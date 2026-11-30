import { testDb } from '@n8n/backend-test-utils';
import { LeaseKind, LeaseKindRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

describe('LeaseKindRepository', () => {
	let repository: LeaseKindRepository;

	beforeAll(async () => {
		await testDb.init();
		repository = Container.get(LeaseKindRepository);
	});

	beforeEach(async () => {
		await testDb.truncate(['LeaseSession', 'LeaseKind']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('keeps one row and its counter when the same kind is inserted twice', async () => {
		await repository.insertIfMissing('test-kind', {});
		await Container.get(DataSource)
			.getRepository(LeaseKind)
			.update({ kind: 'test-kind' }, { fencingTokenCounter: 7 });

		await repository.insertIfMissing('test-kind', {});

		const rows = await Container.get(DataSource).getRepository(LeaseKind).find();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			kind: 'test-kind',
			fencingTokenCounter: 7,
			syncLockRoundId: null,
			syncLockExpiresAt: null,
			lastFullSyncAt: null,
		});
	});

	const setCounter = async (fencingTokenCounter: number) => {
		await Container.get(DataSource)
			.getRepository(LeaseKind)
			.update({ kind: 'test-kind' }, { fencingTokenCounter });
	};

	const readCounter = async () => {
		const row = await Container.get(DataSource)
			.getRepository(LeaseKind)
			.findOneByOrFail({ kind: 'test-kind' });
		return row.fencingTokenCounter;
	};

	describe('lockForClaim', () => {
		it('returns the fencing token counter of the kind', async () => {
			await repository.insertIfMissing('test-kind', {});
			await setCounter(7);

			const counter = await Container.get(TransactionRunner).run(
				{},
				async (ctx) => await repository.lockForClaim('test-kind', ctx),
			);

			expect(counter).toBe(7);
		});

		it('returns undefined when the kind row is missing', async () => {
			const counter = await Container.get(TransactionRunner).run(
				{},
				async (ctx) => await repository.lockForClaim('missing-kind', ctx),
			);

			expect(counter).toBeUndefined();
		});
	});

	describe('reserveTokens', () => {
		it('moves the counter up by the count', async () => {
			await repository.insertIfMissing('test-kind', {});
			await setCounter(7);

			await Container.get(TransactionRunner).run({}, async (ctx) => {
				await repository.lockForClaim('test-kind', ctx);
				await repository.reserveTokens('test-kind', 3, ctx);
			});

			expect(await readCounter()).toBe(10);
		});

		it('lets the caller use the three tokens above the old counter', async () => {
			await repository.insertIfMissing('test-kind', {});
			await setCounter(7);

			const counter = await Container.get(TransactionRunner).run({}, async (ctx) => {
				const locked = await repository.lockForClaim('test-kind', ctx);
				await repository.reserveTokens('test-kind', 3, ctx);
				return locked;
			});

			expect([1, 2, 3].map((index) => counter! + index)).toEqual([8, 9, 10]);
		});

		it('gives two concurrent transactions disjoint token ranges', async () => {
			await repository.insertIfMissing('test-kind', {});
			const runner = Container.get(TransactionRunner);

			const reserve = async () =>
				await runner.run({}, async (ctx) => {
					const counter = await repository.lockForClaim('test-kind', ctx);
					await new Promise((resolve) => setTimeout(resolve, 100));
					await repository.reserveTokens('test-kind', 3, ctx);
					return [1, 2, 3].map((index) => counter! + index);
				});

			const [first, second] = await Promise.all([reserve(), reserve()]);

			expect([...first, ...second].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
			expect(await readCounter()).toBe(6);
		});
	});
});

import { expect } from 'chai';
import { PostgresDriver } from '../../src/driver/postgres/PostgresDriver';
import type { PostgresConnectionOptions } from '../../src/driver/postgres/PostgresConnectionOptions';

class FakeClient {
	queries: string[] = [];
	releaseCalls: Array<unknown> = [];
	failOn?: string;

	async query(sql: string) {
		this.queries.push(sql);
		if (this.failOn && sql.includes(this.failOn)) {
			throw new Error(`query failed: ${sql}`);
		}
		return { rows: [] };
	}

	release(err?: unknown) {
		this.releaseCalls.push(err);
	}
}

function createDriver(options: Partial<PostgresConnectionOptions>, client: FakeClient) {
	// Without a DataSource the constructor returns early, so no pg package is loaded.
	const driver = new PostgresDriver();
	driver.options = { type: 'postgres', ...options } as PostgresConnectionOptions;
	driver.master = { connect: async () => client } as unknown as PostgresDriver['master'];
	return driver;
}

describe('PostgresDriver checkout', () => {
	it('releases the client with the error when SET search_path fails', async () => {
		const client = new FakeClient();
		client.failOn = 'SET search_path';
		const driver = createDriver({}, client);

		await expect(driver.obtainMasterConnection()).to.be.rejectedWith('query failed');
		expect(client.releaseCalls).to.have.lengthOf(1);
		expect(client.releaseCalls[0]).to.be.instanceOf(Error);
	});

	it('releases the client with the error when SET statement_timeout fails', async () => {
		const client = new FakeClient();
		client.failOn = 'SET statement_timeout';
		const driver = createDriver({ statementTimeout: 5000 }, client);

		await expect(driver.obtainMasterConnection()).to.be.rejectedWith('query failed');
		expect(client.releaseCalls).to.have.lengthOf(1);
		expect(client.releaseCalls[0]).to.be.instanceOf(Error);
	});

	it('keeps the client checked out when the session settings succeed', async () => {
		const client = new FakeClient();
		const driver = createDriver({ statementTimeout: 5000 }, client);

		const [connection] = await driver.obtainMasterConnection();

		expect(connection).to.equal(client);
		expect(client.releaseCalls).to.deep.equal([]);
	});

	it('returns a release function that passes no error when called without one', async () => {
		const client = new FakeClient();
		const driver = createDriver({}, client);

		const [, release] = await driver.obtainMasterConnection();
		release();

		expect(client.releaseCalls).to.deep.equal([undefined]);
	});

	it('returns a release function that forwards errors to the client', async () => {
		const client = new FakeClient();
		const driver = createDriver({}, client);

		const [, release] = await driver.obtainMasterConnection();
		const err = new Error('connection lost');
		release(err);

		expect(client.releaseCalls).to.deep.equal([err]);
	});
});

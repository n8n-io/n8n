import type { INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import type { Readable } from 'node:stream';

import { createMockExecuteFunction } from '@test/nodes/Helpers';

import type { Mysql2Pool } from '../../v2/helpers/interfaces';
import {
	insertWithLoadData,
	loadData,
	toLoadDataChunks,
	toLoadDataField,
} from '../../v2/helpers/load-data';

describe('MySQL v2 / LOAD DATA / toLoadDataField', () => {
	it.each([
		['a tab', 'a\tb', String.raw`a\tb`],
		['a line feed', 'a\nb', String.raw`a\nb`],
		['a carriage return', 'a\rb', String.raw`a\rb`],
		['a backslash', 'a\\b', String.raw`a\\b`],
		['a NUL byte', 'a\0b', String.raw`a\0b`],
		['the text \\N', String.raw`\N`, String.raw`\\N`],
		['the text NULL', 'NULL', 'NULL'],
		['an empty string', '', ''],
		['a trailing backslash', 'end\\', String.raw`end\\`],
		['a quote', 'it\'s "x"', 'it\'s "x"'],
		['an emoji', 'a😀b', 'a😀b'],
		['null', null, String.raw`\N`],
		['undefined', undefined, String.raw`\N`],
		['true', true, '1'],
		['false', false, '0'],
		['a number', 1.5, '1.5'],
		['a bigint', 12345678901234567890n, '12345678901234567890'],
		['an object', { a: 'x\ty' }, String.raw`{"a":"x\\ty"}`],
		['an array', [1, 'a'], '[1,"a"]'],
		['an object without JSON text', { toJSON: () => undefined }, '[object Object]'],
		[
			'a Date, in local time as an INSERT sends it',
			new Date(2024, 4, 6, 9, 8, 9, 7),
			'2024-05-06 09:08:09.007',
		],
		['an invalid Date', new Date(Number.NaN), String.raw`\N`],
	])('writes %s', (_name, value, expected) => {
		expect(toLoadDataField(value)).toBe(expected);
	});
});

describe('MySQL v2 / LOAD DATA / toLoadDataChunks', () => {
	const concat = (chunks: Iterable<Buffer>) => Buffer.concat([...chunks]);

	it('joins fields with a tab and ends each row with a line feed', () => {
		expect(
			concat(
				toLoadDataChunks([
					['a', null],
					['b\tc', 2],
				]),
			).toString(),
		).toBe('a\t\\N\nb\\tc\t2\n');
	});

	it('splits the bytes into chunks of at most 64 KiB, also inside a character', () => {
		// The 4-byte emoji starts 2 bytes before the 64 KiB boundary
		const text = 'x'.repeat(65534) + '😀';

		const chunks = [...toLoadDataChunks([[text]])];

		expect(chunks.map((chunk) => chunk.length)).toEqual([65536, 3]);
		expect(Buffer.concat(chunks).equals(Buffer.from(`${text}\n`))).toBe(true);
	});

	it('splits one row larger than a chunk and joins small rows into one chunk', () => {
		const big = 'y'.repeat(2 * 65536);
		const rows = [['a'], [big], ['b']];

		const chunks = [...toLoadDataChunks(rows)];

		expect(chunks.map((chunk) => chunk.length)).toEqual([65536, 65536, 5]);
		expect(Buffer.concat(chunks).toString()).toBe(`a\n${big}\nb\n`);
	});

	it('gives no chunks for no rows', () => {
		expect([...toLoadDataChunks([])]).toEqual([]);
	});

	it('yields the first chunk before it reads the last row', () => {
		let read = 0;
		function* rows() {
			for (let i = 0; i < 100; i++) {
				read++;
				yield ['x'.repeat(1024)];
			}
		}

		const first = toLoadDataChunks(rows()).next();

		expect(first.value).toHaveLength(65536);
		expect(read).toBe(64);
	});
});

type LoadOptions = { sql: string; infileStreamFactory?: (path: string) => Readable };

const node: INode = {
	id: '1',
	name: 'MySQL',
	typeVersion: 2.5,
	type: 'n8n-nodes-base.mySql',
	position: [0, 0],
	parameters: {},
};

const mysqlError = (errno: number | undefined, message: string, extra = {}) =>
	Object.assign(new Error(message), { errno, code: 'ER_TEST', sql: 'LOAD DATA', ...extra });

const warning = (Level: string, Code = 1265, Message = 'Data truncated') => ({
	Level,
	Code,
	Message,
});

const BIT_COLUMNS = 'BIT COLUMNS';
const NO_NOTES = 'SET SESSION sql_notes = 0';
const START = [BIT_COLUMNS, NO_NOTES, 'BEGIN', 'LOAD'];

function createFakePool({
	affectedRows = 2,
	warningStatus = 0,
	warnings = [] as unknown[] | Error,
	bitColumns = [] as unknown[] | Error,
	noNotesError = undefined as Error | undefined,
	loadError = undefined as Error | undefined,
	rollbackError = undefined as Error | undefined,
	getConnectionError = undefined as Error | undefined,
} = {}) {
	const log: string[] = [];
	let loadOptions: LoadOptions | undefined;
	let bitColumnsValues: unknown[] | undefined;
	const connection = {
		beginTransaction: async () => {
			log.push('BEGIN');
		},
		execute: async (sql: string, values: unknown[]) => {
			if (!sql.includes('information_schema.COLUMNS')) throw new Error(`Unexpected ${sql}`);
			log.push(BIT_COLUMNS);
			bitColumnsValues = values;
			if (bitColumns instanceof Error) throw bitColumns;
			return [bitColumns];
		},
		query: async (options: string | LoadOptions) => {
			if (typeof options === 'string') {
				log.push(options);
				if (options === NO_NOTES) {
					if (noNotesError) throw noNotesError;
					return [{}];
				}
				if (warnings instanceof Error) throw warnings;
				return [warnings];
			}
			log.push('LOAD');
			loadOptions = options;
			if (loadError) throw loadError;
			return [{ affectedRows, warningStatus }];
		},
		commit: async () => {
			log.push('COMMIT');
		},
		rollback: async () => {
			log.push('ROLLBACK');
			if (rollbackError) throw rollbackError;
		},
		release: () => log.push('release'),
		destroy: () => log.push('destroy'),
	};
	const pool = {
		getConnection: async () => {
			if (getConnectionError) throw getConnectionError;
			return connection;
		},
	} as unknown as Mysql2Pool;
	return {
		pool,
		log,
		loadOptions: () => loadOptions,
		bitColumnsValues: () => bitColumnsValues,
	};
}

const request = (skipOnConflict = false) => ({
	table: 'orders',
	columns: ['id', 'name'],
	rows: [
		[1, 'a'],
		[2, 'b'],
	],
	skipOnConflict,
});

const context = (continueOnFail = false) => createMockExecuteFunction({}, node, continueOnFail);

const load = async (fake: ReturnType<typeof createFakePool>, skipOnConflict = false) =>
	await loadData.call(context(), fake.pool, request(skipOnConflict));

const loadError = async (fake: ReturnType<typeof createFakePool>, skipOnConflict = false) =>
	await load(fake, skipOnConflict).then(
		() => {
			throw new Error('Expected the load to fail');
		},
		(error: unknown) => error as NodeOperationError,
	);

describe('MySQL v2 / LOAD DATA / loadData', () => {
	it.each([
		[false, ''],
		[true, ' IGNORE'],
	])('sends the statement with Skip on Conflict %s', async (skipOnConflict, ignore) => {
		const fake = createFakePool();

		await load(fake, skipOnConflict);

		expect(fake.loadOptions()?.sql).toBe(
			`LOAD DATA LOCAL INFILE 'n8n-items'${ignore} INTO TABLE \`orders\` CHARACTER SET utf8mb4 FIELDS TERMINATED BY X'09' ENCLOSED BY '' ESCAPED BY X'5C' LINES TERMINATED BY X'0A' (\`id\`, \`name\`)`,
		);
	});

	it('streams the rows whatever file the server asks for', async () => {
		const fake = createFakePool();
		await load(fake);

		const stream = fake.loadOptions()!.infileStreamFactory!('/etc/passwd');

		expect(Buffer.concat(await stream.toArray()).toString()).toBe('1\ta\n2\tb\n');
	});

	it('commits a clean load without asking for warnings', async () => {
		const fake = createFakePool();

		expect(await load(fake)).toEqual({ affectedRows: 2, warnings: [] });
		expect(fake.log).toEqual([...START, 'COMMIT', 'release']);
	});

	it('commits a load that has only notes when the server keeps reporting notes', async () => {
		const fake = createFakePool({
			warningStatus: 1,
			warnings: [warning('Note', 1)],
			noNotesError: mysqlError(1227, 'Access denied'),
		});

		expect(await load(fake)).toEqual({ affectedRows: 2, warnings: [warning('Note', 1)] });
		expect(fake.log).toEqual([...START, 'SHOW WARNINGS', 'COMMIT', 'release']);
	});

	it.each(['Warning', 'Error'])('rolls back a load that has a row of Level %s', async (level) => {
		const fake = createFakePool({ warningStatus: 1, warnings: [warning(level)] });

		const error = await loadError(fake);

		expect(error).toBeInstanceOf(NodeOperationError);
		expect(error.message).toBe('LOAD DATA rejected rows: 2 of 2 inserted, 1 warnings');
		expect(error.description).toContain(`${level} 1265: Data truncated`);
		expect(fake.log).toEqual([...START, 'SHOW WARNINGS', 'ROLLBACK', 'release']);
	});

	it('rolls back a load that inserted fewer rows than it sent', async () => {
		const fake = createFakePool({ affectedRows: 1 });

		expect((await loadError(fake)).message).toBe(
			'LOAD DATA rejected rows: 1 of 2 inserted, 0 warnings',
		);
		expect(fake.log).toEqual([...START, 'ROLLBACK', 'release']);
	});

	it('keeps the valid rows and returns the warnings with Skip on Conflict', async () => {
		const duplicate = warning('Warning', 1062, "Duplicate entry '1' for key 'PRIMARY'");
		const fake = createFakePool({ affectedRows: 1, warningStatus: 1, warnings: [duplicate] });

		expect(await load(fake, true)).toEqual({ affectedRows: 1, warnings: [duplicate] });
		expect(fake.log).toEqual([...START, 'SHOW WARNINGS', 'COMMIT', 'release']);
	});

	it('lists the first 5 warnings in the error, each cut to 200 characters', async () => {
		const warnings = [1, 2, 3, 4, 5, 6].map((n) => warning('Warning', n, `${n}`.repeat(300)));
		const fake = createFakePool({ warningStatus: 6, warnings });

		const { description } = await loadError(fake);

		expect(description).toBe(
			[1, 2, 3, 4, 5].map((n) => `Warning ${n}: ${`${n}`.repeat(200)}`).join('\n') +
				'\nThe load was rolled back. Tables that cannot roll back a load (for example MyISAM) keep the rows that were already loaded. Fix the data, or turn on Skip on Conflict to keep the valid rows.',
		);
	});

	it('lists warnings and errors before notes in the error', async () => {
		const warnings = [warning('Note', 1), warning('Note', 2), warning('Error', 3)];
		const fake = createFakePool({ warningStatus: 3, warnings });

		const { description } = await loadError(fake);

		expect(description?.split('\n').slice(0, 3)).toEqual([
			'Error 3: Data truncated',
			'Note 1: Data truncated',
			'Note 2: Data truncated',
		]);
	});

	it('rolls back when the server lists fewer warnings than it counted', async () => {
		const fake = createFakePool({ warningStatus: 3, warnings: [] });

		const error = await loadError(fake);

		expect(error.message).toBe('LOAD DATA rejected rows: 2 of 2 inserted, 3 warnings');
		expect(error.description).toContain('The server listed 0 of 3 warnings.');
		expect(fake.log).toEqual([...START, 'SHOW WARNINGS', 'ROLLBACK', 'release']);
	});

	it('rolls back when the warnings cannot be read', async () => {
		const fake = createFakePool({ warningStatus: 1, warnings: new Error('lost') });

		expect((await loadError(fake)).message).toBe(
			'LOAD DATA rejected rows: 2 of 2 inserted, 1 warnings',
		);
		expect(fake.log).toEqual([...START, 'SHOW WARNINGS', 'ROLLBACK', 'release']);
	});

	it('commits with the listed warnings when Skip on Conflict skips more rows than the server lists', async () => {
		const warnings = Array.from({ length: 1024 }, () => warning('Warning', 1062));
		const fake = createFakePool({ affectedRows: 0, warningStatus: 2000, warnings });

		expect(await load(fake, true)).toEqual({ affectedRows: 0, warnings });
		expect(fake.log).toContain('COMMIT');
	});

	it('commits with no warnings when Skip on Conflict is on and the warnings cannot be read', async () => {
		const fake = createFakePool({ warningStatus: 1, warnings: new Error('lost') });

		expect(await load(fake, true)).toEqual({ affectedRows: 2, warnings: [] });
		expect(fake.log).toContain('COMMIT');
	});

	it.each([
		[' FLAG', '`FLAG`'],
		['`flag`', '`flag`'],
		['`FLAG`', '`FLAG`'],
	])('loads the BIT column written as %s through a variable and a CAST', async (column, quoted) => {
		const fake = createFakePool({ bitColumns: [{ name: 'flag' }] });

		await loadData.call(context(), fake.pool, {
			...request(),
			columns: ['id', column, 'name'],
			rows: [[1, true, 'a']],
		});

		expect(fake.loadOptions()?.sql).toMatch(
			new RegExp(`\\(\`id\`, @n8n_1, \`name\`\\) SET ${quoted} = CAST\\(@n8n_1 AS UNSIGNED\\)$`),
		);
	});

	it('still loads when the server refuses to turn off notes', async () => {
		const fake = createFakePool({ noNotesError: mysqlError(1227, 'Access denied') });

		expect(await load(fake)).toEqual({ affectedRows: 2, warnings: [] });
		expect(fake.log).toEqual([...START, 'COMMIT', 'release']);
	});

	it.each([
		['orders', [null, 'orders']],
		['`shop`.`orders`', ['shop', 'orders']],
		['shop.orders', ['shop', 'orders']],
		['`my ``db```.`my table`', ['my `db`', 'my table']],
	])('looks up the BIT columns of %s by database and table name', async (table, values) => {
		const fake = createFakePool();

		await loadData.call(context(), fake.pool, { ...request(), table });

		expect(fake.bitColumnsValues()).toEqual(values);
	});

	it('releases the connection and starts no load when the columns cannot be read', async () => {
		const fake = createFakePool({ bitColumns: mysqlError(1146, 'No access') });

		expect((await loadError(fake)).message).toBe('No access');
		expect(fake.log).toEqual([BIT_COLUMNS, 'ROLLBACK', 'release']);
	});

	it('rolls back and releases the connection on a server error', async () => {
		const fake = createFakePool({
			loadError: mysqlError(1146, "Table 'n8n.orders' doesn't exist", { code: 'ER_NO_SUCH_TABLE' }),
		});

		const error = await loadError(fake);

		expect(error.message).toBe("Table 'n8n.orders' doesn't exist");
		expect(error.description).toBe('sql: LOAD DATA, code: ER_NO_SUCH_TABLE');
		expect(fake.log).toEqual([...START, 'ROLLBACK', 'release']);
	});

	it.each([
		['has no server error number', mysqlError(undefined, 'stream failed')],
		['is fatal', mysqlError(2013, 'Lost connection', { fatal: true })],
	])('destroys the connection when the error %s', async (_name, error) => {
		const fake = createFakePool({ loadError: error });

		expect((await loadError(fake)).message).toBe(error.message);
		expect(fake.log).toEqual([...START, 'ROLLBACK', 'destroy']);
	});

	it('destroys the connection and keeps the original error when the rollback fails', async () => {
		const fake = createFakePool({
			loadError: mysqlError(1146, 'No table'),
			rollbackError: new Error('rollback failed'),
		});

		expect((await loadError(fake)).message).toBe('No table');
		expect(fake.log).toEqual([...START, 'ROLLBACK', 'destroy']);
	});

	it.each([3948, 1148, 4166])(
		'names local_infile when the server refuses with errno %s',
		async (errno) => {
			const error = await loadError(createFakePool({ loadError: mysqlError(errno, 'refused') }));

			expect(error.message).toBe(
				'The MySQL server does not allow LOAD DATA LOCAL (local_infile is OFF)',
			);
			expect(error.description).toBe(
				'Set the server variable local_infile to ON, or turn off Load Rows With LOAD DATA.',
			);
		},
	);
});

describe('MySQL v2 / LOAD DATA / insertWithLoadData', () => {
	const connectionError = mysqlError(undefined, 'connect ECONNREFUSED');

	it('throws when the connection fails', async () => {
		const { pool } = createFakePool({ getConnectionError: connectionError });

		await expect(insertWithLoadData.call(context(), pool, request())).rejects.toThrow(
			'Connection refused',
		);
	});

	it('returns one error item paired to all items when the connection fails with continueOnFail', async () => {
		const { pool } = createFakePool({ getConnectionError: connectionError });

		const [item] = await insertWithLoadData.call(context(true), pool, request());

		expect(item.json.message).toBe('Connection refused');
		// The spread copies only enumerable fields, so `message` is on json, not on json.error
		expect(item.json.error).toEqual(
			expect.objectContaining({
				name: 'NodeOperationError',
				description: 'sql: LOAD DATA, code: ER_TEST',
			}),
		);
		expect(item.pairedItem).toEqual([{ item: 0 }, { item: 1 }]);
	});

	it('returns an error item without a connection when there is no column, with continueOnFail', async () => {
		const { pool, log } = createFakePool();

		const [item] = await insertWithLoadData.call(context(true), pool, {
			...request(),
			columns: [],
			rows: [[], []],
		});

		expect(item.json.message).toBe('Load Rows With LOAD DATA needs at least one column value');
		expect(item.pairedItem).toEqual([{ item: 0 }, { item: 1 }]);
		expect(log).toEqual([]);
	});

	it('returns the rejected warnings in the error item with continueOnFail', async () => {
		const { pool } = createFakePool({ warningStatus: 1, warnings: [warning('Warning')] });

		const [item] = await insertWithLoadData.call(context(true), pool, request());

		expect(item.json.message).toBe('LOAD DATA rejected rows: 2 of 2 inserted, 1 warnings');
		expect(item.json.error).toEqual(
			expect.objectContaining({
				description: expect.stringContaining('Warning 1265: Data truncated'),
			}),
		);
	});

	it('names local_infile in the error item with continueOnFail', async () => {
		const { pool } = createFakePool({ loadError: mysqlError(3948, 'refused') });

		const [item] = await insertWithLoadData.call(context(true), pool, request());

		expect(item.json.message).toBe(
			'The MySQL server does not allow LOAD DATA LOCAL (local_infile is OFF)',
		);
	});
});

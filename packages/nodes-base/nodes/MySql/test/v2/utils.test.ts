import mysql2 from 'mysql2/promise';
import { mock } from 'vitest-mock-extended';
import type { IDataObject, IExecuteFunctions, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { createMockExecuteFunction } from '@test/nodes/Helpers';

import type { Mysql2Pool, QueryValues, SortRule, WhereClause } from '../../v2/helpers/interfaces';
import * as utils from '../../v2/helpers/utils';
import {
	prepareQueryAndReplacements,
	prepareSafeQuery,
	wrapData,
	addWhereClauses,
	addSortRules,
	replaceEmptyStringsByNulls,
	escapeSqlIdentifier,
	getUniqueKeyColumns,
	getTableName,
	isDatabaseExpression,
	splitQueryToStatements,
	quoteAfterBackslashError,
} from '../../v2/helpers/utils';

const mySqlMockNode: INode = {
	id: '1',
	name: 'MySQL node',
	typeVersion: 2,
	type: 'n8n-nodes-base.mySql',
	position: [60, 760],
	parameters: {
		operation: 'select',
	},
};

describe('Test MySql V2, prepareQueryAndReplacements', () => {
	it('should transform query and values', () => {
		const preparedQuery = prepareQueryAndReplacements(
			'SELECT * FROM $1:name WHERE id = $2 AND name = $4 AND $3:name = 28',
			2.5,
			['table', 15, 'age', 'Name'],
		);
		expect(preparedQuery).toBeDefined();
		expect(preparedQuery.query).toEqual(
			'SELECT * FROM `table` WHERE id = ? AND name = ? AND `age` = 28',
		);
		expect(preparedQuery.values.length).toEqual(2);
		expect(preparedQuery.values[0]).toEqual(15);
		expect(preparedQuery.values[1]).toEqual('Name');
	});

	it('should not replace dollar amounts inside quoted strings', () => {
		const preparedQuery = prepareQueryAndReplacements(
			"INSERT INTO test_table(content) VALUES('This is for testing $60')",
			2.5,
			[],
		);
		expect(preparedQuery).toBeDefined();
		expect(preparedQuery.query).toEqual(
			"INSERT INTO test_table(content) VALUES('This is for testing $60')",
		);
		expect(preparedQuery.values.length).toEqual(0);
	});

	it('should handle mixed parameters and dollar amounts in quotes', () => {
		const preparedQuery = prepareQueryAndReplacements(
			"INSERT INTO $1:name(content, price) VALUES('Product costs $60', $2)",
			2.5,
			['products', 59.99],
		);
		expect(preparedQuery).toBeDefined();
		expect(preparedQuery.query).toEqual(
			"INSERT INTO `products`(content, price) VALUES('Product costs $60', ?)",
		);
		expect(preparedQuery.values.length).toEqual(1);
		expect(preparedQuery.values[0]).toEqual(59.99);
	});

	it('should handle parameters in double quotes', () => {
		const preparedQuery = prepareQueryAndReplacements(
			'INSERT INTO test_table(content) VALUES("Price is $100 and $200")',
			2.5,
			[],
		);
		expect(preparedQuery).toBeDefined();
		expect(preparedQuery.query).toEqual(
			'INSERT INTO test_table(content) VALUES("Price is $100 and $200")',
		);
		expect(preparedQuery.values.length).toEqual(0);
	});

	it('should process parameters in correct order despite reverse processing', () => {
		const preparedQuery = prepareQueryAndReplacements(
			'SELECT * FROM table WHERE col1 = $1 AND col2 = $2 AND col3 = $3 AND col4 = $4 AND col5 = $5',
			2.5,
			['value1', 'value2', 'value3', 'value4', 'value5'],
		);
		expect(preparedQuery).toBeDefined();
		expect(preparedQuery.query).toEqual(
			'SELECT * FROM table WHERE col1 = ? AND col2 = ? AND col3 = ? AND col4 = ? AND col5 = ?',
		);
		expect(preparedQuery.values.length).toEqual(5);
		expect(preparedQuery.values[0]).toEqual('value1');
		expect(preparedQuery.values[1]).toEqual('value2');
		expect(preparedQuery.values[2]).toEqual('value3');
		expect(preparedQuery.values[3]).toEqual('value4');
		expect(preparedQuery.values[4]).toEqual('value5');
	});

	it('should handle escaped single quotes correctly', () => {
		const preparedQuery = prepareQueryAndReplacements(
			"INSERT INTO test_table(content) VALUES('Don''t replace $1 here')",
			2.5,
			['should_not_appear', 123],
		);
		expect(preparedQuery).toBeDefined();
		expect(preparedQuery.query).toEqual(
			"INSERT INTO test_table(content) VALUES('Don''t replace $1 here')",
		);
	});

	it('should not treat a double quote inside a single-quoted string as closing it', () => {
		const preparedQuery = prepareQueryAndReplacements(
			"INSERT INTO test_table(content) VALUES('Don\"t replace $1 here')",
			2.5,
			['should_not_appear', 123],
		);
		expect(preparedQuery).toBeDefined();
		expect(preparedQuery.query).toEqual(
			"INSERT INTO test_table(content) VALUES('Don\"t replace $1 here')",
		);
	});

	// The two code paths can't be distinguished by spying on the (sibling, ESM-bound)
	// prepareQueryLegacy call under Vitest, so assert the observable behaviour instead:
	// legacy processing does not validate referenced parameters, new processing does.
	it('should use legacy processing for versions < 2.5', () => {
		expect(() =>
			prepareQueryAndReplacements('SELECT * FROM users WHERE id = $4', 2.4, ['value1', 'value2']),
		).not.toThrow();
	});

	it('should use new processing for versions >= 2.5', () => {
		expect(() =>
			prepareQueryAndReplacements('SELECT * FROM users WHERE id = $4', 2.5, ['value1', 'value2']),
		).toThrow('Parameter $4 referenced in query but no replacement value provided at index 4');
	});

	it('should throw error when parameter is referenced but no replacement value provided', () => {
		expect(() => {
			prepareQueryAndReplacements(
				'SELECT * FROM users WHERE id = $4',
				2.5,
				['value1', 'value2'], // Only 2 values but query references $4
			);
		}).toThrow('Parameter $4 referenced in query but no replacement value provided at index 4');
	});

	it('should throw error when multiple parameters are missing replacement values', () => {
		expect(() => {
			prepareQueryAndReplacements(
				'SELECT * FROM users WHERE id = $3 AND name = $5',
				2.5,
				['value1'], // Only 1 value but query references $3 and $5
			);
		}).toThrow('Parameter $3 referenced in query but no replacement value provided at index 3');
	});

	it('should not throw error when all referenced parameters have replacement values', () => {
		expect(() => {
			prepareQueryAndReplacements(
				'SELECT * FROM users WHERE id = $1 AND name = $2',
				2.5,
				['123', 'John'], // Correct number of values
			);
		}).not.toThrow();
	});

	it('should throw a clear error for a null identifier value, both legacy and current versions', () => {
		const valuesWithNull = [null, 1] as unknown as QueryValues;

		expect(() =>
			prepareQueryAndReplacements('SELECT * FROM $1:name WHERE id = $2', 2.5, valuesWithNull),
		).toThrow('Parameter $1 has no value to use as an identifier');

		expect(() =>
			prepareQueryAndReplacements('SELECT * FROM $1:name WHERE id = $2', 2.4, valuesWithNull),
		).toThrow('Parameter $1 has no value to use as an identifier');
	});

	it.each([2.4, 2.5])(
		'keeps the $ characters of an identifier value as they are at typeVersion %s',
		(nodeVersion) => {
			const name = "a$'b$&c$$d";

			const preparedQuery = prepareQueryAndReplacements(
				'SELECT * FROM $1:name WHERE id = $2',
				nodeVersion,
				[name, 1],
			);

			expect(preparedQuery).toEqual({
				query: `SELECT * FROM \`${name}\` WHERE id = ?`,
				values: [1],
			});
		},
	);
});

describe('Test MySql, prepareSafeQuery', () => {
	it('should bind placeholders outside quotes as parameters', () => {
		const preparedQuery = prepareSafeQuery('select * from users where id = $1', ['1 OR 1=1']);
		expect(preparedQuery.query).toEqual('select * from users where id = ?');
		expect(preparedQuery.values).toEqual(['1 OR 1=1']);
	});

	it('should leave placeholders inside quoted strings untouched', () => {
		const preparedQuery = prepareSafeQuery("select * from users where label = '$5' and id = $1", [
			'7',
		]);
		expect(preparedQuery.query).toEqual("select * from users where label = '$5' and id = ?");
		expect(preparedQuery.values).toEqual(['7']);
	});

	it.each([
		{
			label: 'a quote in a -- comment does not mask the placeholder',
			query: "-- don't\nselect * from users where id = $1",
			expected: "-- don't\nselect * from users where id = ?",
			values: ['7'],
		},
		{
			label: 'a quote in a # comment does not mask the placeholder',
			query: "# user's\nselect * from users where id = $1",
			expected: "# user's\nselect * from users where id = ?",
			values: ['7'],
		},
		{
			label: 'a quote in a /* */ comment does not mask the placeholder',
			query: "/* user's id */ select * from users where id = $1",
			expected: "/* user's id */ select * from users where id = ?",
			values: ['7'],
		},
		{
			label: '5--1 is arithmetic, so the quote after it still opens a string',
			query: "select 5--1, '$5' from users where id = $1",
			expected: "select 5--1, '$5' from users where id = ?",
			values: ['7'],
		},
		{
			label: 'a backslash-escaped quote does not close the string, so a # inside it is not a comment',
			query: "select 'don\\'t # it\\'s\nstill string' from users where id = $1",
			expected: "select 'don\\'t # it\\'s\nstill string' from users where id = ?",
			values: ['7'],
		},
		{
			label: 'a backslash-escaped double quote does not close a double-quoted string',
			query: 'select "say \\"hi\\" # x\nmore" from users where id = $1',
			expected: 'select "say \\"hi\\" # x\nmore" from users where id = ?',
			values: ['7'],
		},
		{
			label: 'an escaped backslash before the closing quote ends the string',
			query: "select 'a\\\\' # it's\nfrom users where id = $1",
			expected: "select 'a\\\\' # it's\nfrom users where id = ?",
			values: ['7'],
		},
		{
			label: 'a -- at the end of the input is a comment',
			query: 'select * from users where id = $1 --',
			expected: 'select * from users where id = ? --',
			values: ['7'],
		},
		{
			label: 'a /*! */ executable comment is code, so its placeholder binds',
			query: 'select /*! $1 */ * from users',
			expected: 'select /*! ? */ * from users',
			values: ['7'],
		},
		{
			label: 'a quoted $1 in a comment stays untouched and $2 binds to its own value',
			query: "/* was '$1' */ select * from users where id = $2",
			expected: "/* was '$1' */ select * from users where id = ?",
			values: ['8'],
			replacements: ['7', '8'],
		},
	])('$label', ({ query, expected, values, replacements }) => {
		const preparedQuery = prepareSafeQuery(query, replacements ?? ['7']);
		expect(preparedQuery.query).toEqual(expected);
		expect(preparedQuery.values).toEqual(values);
	});

	it('should return the query unchanged when replacements are undefined', () => {
		const preparedQuery = prepareSafeQuery('select * from users where id = $1');
		expect(preparedQuery.query).toEqual('select * from users where id = $1');
		expect(preparedQuery.values).toEqual([]);
	});

	it('should throw when a referenced parameter has no replacement value', () => {
		expect(() => prepareSafeQuery('select * from users where id = $1', [])).toThrow(
			'Parameter $1 referenced in query but no replacement value provided at index 1',
		);
	});
});

describe('Test MySql V2, wrapData', () => {
	it('should wrap object in json', () => {
		const data = {
			id: 1,
			name: 'Name',
		};
		const wrappedData = wrapData(data);
		expect(wrappedData).toBeDefined();
		expect(wrappedData).toEqual([{ json: data }]);
	});
	it('should wrap each object in array in json', () => {
		const data = [
			{
				id: 1,
				name: 'Name',
			},
			{
				id: 2,
				name: 'Name 2',
			},
		];
		const wrappedData = wrapData(data);
		expect(wrappedData).toBeDefined();
		expect(wrappedData).toEqual([{ json: data[0] }, { json: data[1] }]);
	});
	it('json key from source should be inside json', () => {
		const data = {
			json: {
				id: 1,
				name: 'Name',
			},
		};
		const wrappedData = wrapData(data);
		expect(wrappedData).toBeDefined();
		expect(wrappedData).toEqual([{ json: data }]);
		expect(Object.keys(wrappedData[0].json)).toContain('json');
	});
});

describe('Test MySql V2, addWhereClauses', () => {
	it('add where clauses to query', () => {
		const whereClauses: WhereClause[] = [
			{ column: 'species', condition: 'equal', value: 'dog' },
			{ column: 'name', condition: 'equal', value: 'Hunter' },
		];
		const [query, values] = addWhereClauses(
			mySqlMockNode,
			0,
			'SELECT * FROM `pet`',
			whereClauses,
			[],
		);
		expect(query).toEqual('SELECT * FROM `pet` WHERE `species` = ? AND `name` = ?');
		expect(values.length).toEqual(2);
		expect(values[0]).toEqual('dog');
		expect(values[1]).toEqual('Hunter');
	});
	it('add where clauses to query combined by OR', () => {
		const whereClauses: WhereClause[] = [
			{ column: 'species', condition: 'equal', value: 'dog' },
			{ column: 'name', condition: 'equal', value: 'Hunter' },
		];
		const [query, values] = addWhereClauses(
			mySqlMockNode,
			0,
			'SELECT * FROM `pet`',
			whereClauses,
			[],
			'OR',
		);
		expect(query).toEqual('SELECT * FROM `pet` WHERE `species` = ? OR `name` = ?');
		expect(values.length).toEqual(2);
		expect(values[0]).toEqual('dog');
		expect(values[1]).toEqual('Hunter');
	});
});

describe('Test MySql V2, addSortRules', () => {
	it('should add ORDER by', () => {
		const sortRules: SortRule[] = [
			{ column: 'name', direction: 'ASC' },
			{ column: 'age', direction: 'DESC' },
		];
		const [query, values] = addSortRules('SELECT * FROM `pet`', sortRules, []);

		expect(query).toEqual('SELECT * FROM `pet` ORDER BY `name` ASC, `age` DESC');
		expect(values.length).toEqual(0);
	});
});

describe('Test MySql V2, replaceEmptyStringsByNulls', () => {
	it('should replace empty strings', () => {
		const data = [
			{ json: { id: 1, name: '' } },
			{ json: { id: '', name: '' } },
			{ json: { id: null, data: '' } },
		];
		const replacedData = replaceEmptyStringsByNulls(data, true);
		expect(replacedData).toBeDefined();
		expect(replacedData).toEqual([
			{ json: { id: 1, name: null } },
			{ json: { id: null, name: null } },
			{ json: { id: null, data: null } },
		]);
	});
	it('should not replace empty strings', () => {
		const data = [{ json: { id: 1, name: '' } }];
		const replacedData = replaceEmptyStringsByNulls(data);
		expect(replacedData).toBeDefined();
		expect(replacedData).toEqual([{ json: { id: 1, name: '' } }]);
	});
});

describe('Test MySql V2, escapeSqlIdentifier', () => {
	it('should escape fully qualified identifier', () => {
		const input = 'db_name.tbl_name.col_name';
		const escapedIdentifier = escapeSqlIdentifier(input);
		expect(escapedIdentifier).toEqual('`db_name`.`tbl_name`.`col_name`');
	});

	it('should escape table name only', () => {
		const input = 'tbl_name';
		const escapedIdentifier = escapeSqlIdentifier(input);
		expect(escapedIdentifier).toEqual('`tbl_name`');
	});

	it('should escape fully qualified identifier with backticks', () => {
		const input = '`db_name`.`tbl_name`.`col_name`';
		const escapedIdentifier = escapeSqlIdentifier(input);
		expect(escapedIdentifier).toEqual('`db_name`.`tbl_name`.`col_name`');
	});

	it('should escape identifier with dots', () => {
		const input = '`db_name`.`some.dotted.tbl_name`';
		const escapedIdentifier = escapeSqlIdentifier(input);
		expect(escapedIdentifier).toEqual('`db_name`.`some.dotted.tbl_name`');
	});
});

describe('Test MySql V2, splitQueryToStatements', () => {
	it('should split query into statements', () => {
		const query =
			"insert into models (`created_at`, custom_ship_time, id) values ('2023-09-07 10:26:20', 'some random; data with a semicolon', 1); insert into models (`created_at`, custom_ship_time, id) values ('2023-09-07 10:27:55', 'random data without semicolon\n', 2);";

		const statements = splitQueryToStatements(query);

		expect(statements).toBeDefined();
		expect(statements).toEqual([
			"insert into models (`created_at`, custom_ship_time, id) values ('2023-09-07 10:26:20', 'some random; data with a semicolon', 1)",
			"insert into models (`created_at`, custom_ship_time, id) values ('2023-09-07 10:27:55', 'random data without semicolon', 2)",
		]);
	});
	it('should not split by ; inside string literal', () => {
		const query =
			"SELECT custom_ship_time FROM models WHERE models.custom_ship_time LIKE CONCAT('%', ';', '%') LIMIT 10";

		const statements = splitQueryToStatements(query);

		expect(statements).toBeDefined();
		expect(statements).toEqual([
			"SELECT custom_ship_time FROM models WHERE models.custom_ship_time LIKE CONCAT('%', ';', '%') LIMIT 10",
		]);
	});

	describe('where clause handling', () => {
		const validOperations = [
			'equal',
			'=',
			'!=',
			'LIKE',
			'>',
			'<',
			'>=',
			'<=',
			'IS NULL',
			'IS NOT NULL',
		];
		const invalidOperations = ['=1 or 1--', '=>', ''];

		test.each(validOperations)('isWhereClause returns true for "%s" operation', (operation) => {
			expect(
				utils.isWhereClause({
					column: 'id',
					condition: operation,
					value: '1',
				}),
			).toBe(true);
		});

		test.each(invalidOperations)('isWhereClause returns false for "%s" operation', (operation) => {
			expect(
				utils.isWhereClause({
					column: 'name',
					condition: operation,
					value: 'ok',
				}),
			).toBe(false);
		});

		test('isWhereClause returns false for when column is missing', () => {
			expect(
				utils.isWhereClause({
					condition: 'equal',
					value: 'ok',
				}),
			).toBe(false);
		});

		test('isWhereClause returns false for when condition is missing', () => {
			expect(
				utils.isWhereClause({
					column: 'id',
					value: 'ok',
				}),
			).toBe(false);
		});

		test.each(invalidOperations)(
			'getWhereClauses throws an exception for "%s" operation',
			(operation) => {
				const getNodeParameterMock = vi.fn().mockReturnValue({
					values: [
						{
							column: 'test',
							condition: '=',
							value: '3',
						},
						{
							column: 'id',
							condition: operation,
							value: '1',
						},
					],
				});
				const ctx = mock<IExecuteFunctions>({ getNodeParameter: getNodeParameterMock });
				expect(() => utils.getWhereClauses(ctx, 0)).toThrow();
			},
		);

		test.each(validOperations)(
			'getWhereClauses returns valid clauses for "%s" operation',
			(operation) => {
				const clauses = [
					{
						column: 'name',
						condition: 'LIKE',
						value: 'Wohn Jick',
					},
					{
						column: 'id',
						condition: operation,
						value: '1',
					},
					{
						column: 'condition',
						condition: 'equal',
						value: 'angry',
					},
				];
				const getNodeParameterMock = vi.fn().mockReturnValue({
					values: clauses,
				});
				const ctx = mock<IExecuteFunctions>({ getNodeParameter: getNodeParameterMock });
				expect(utils.getWhereClauses(ctx, 0)).toBe(clauses);
			},
		);
	});
});

describe('Test MySql V2, getUniqueKeyColumns', () => {
	it('should return lower-cased single-column unique keys of a qualified table', async () => {
		const pool = {
			query: vi
				.fn()
				.mockResolvedValueOnce([
					[
						{ Key_name: 'PRIMARY', Non_unique: '0', Seq_in_index: 1, Column_name: 'id', Null: '' },
						{
							Key_name: 'uq_email',
							Non_unique: 0,
							Seq_in_index: 1,
							Column_name: 'Email',
							Null: 'YES',
						},
						{ Key_name: 'uq_pair', Non_unique: 0, Seq_in_index: 1, Column_name: 'a' },
						{ Key_name: 'uq_pair', Non_unique: 0, Seq_in_index: 2, Column_name: 'b' },
						{ Key_name: 'uq_expr', Non_unique: 0, Seq_in_index: 1, Column_name: null },
						{ Key_name: 'uq_mixed', Non_unique: 0, Seq_in_index: 1, Column_name: 'c' },
						{ Key_name: 'uq_mixed', Non_unique: 0, Seq_in_index: 2, Column_name: null },
						{ Key_name: 'idx_name', Non_unique: 1, Seq_in_index: 1, Column_name: 'name' },
					],
					[],
				])
				.mockResolvedValueOnce([
					[
						{ Field: 'id', Type: 'BIGINT unsigned' },
						{ Field: 'Email', Type: 'varchar(64)' },
					],
					[],
				]),
		} as unknown as Mysql2Pool;

		await expect(getUniqueKeyColumns(pool, 'otherdb.orders')).resolves.toEqual([
			{ column: 'id', nullable: false, type: 'bigint unsigned' },
			{ column: 'email', nullable: true, type: 'varchar(64)' },
		]);
		expect(pool.query).toHaveBeenCalledWith('SHOW COLUMNS FROM `otherdb`.`orders`');
		expect(pool.query).toHaveBeenCalledWith('SHOW INDEX FROM `otherdb`.`orders`');
	});
});

describe('Test MySql V2, getTableName', () => {
	const context = (parameters: IDataObject) => createMockExecuteFunction(parameters, mySqlMockNode);
	const locator = (value: unknown) => ({ __rl: true, mode: 'name', value }) as IDataObject;

	const expectNameError = (parameters: IDataObject, part: string) => {
		let error: unknown;
		try {
			getTableName(context(parameters), 2);
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(NodeOperationError);
		expect((error as NodeOperationError).message).toBe(
			`The ${part} value did not resolve to a name`,
		);
		expect((error as NodeOperationError).context.itemIndex).toBe(2);
	};

	it('should return the raw table when the database is empty', () => {
		expect(getTableName(context({ table: locator('other.tbl'), database: locator('') }), 0)).toBe(
			'other.tbl',
		);
		expect(getTableName(context({ table: locator('tbl') }), 0)).toBe('tbl');
		expect(getTableName(context({ table: locator(''), database: locator('') }), 0)).toBe('');
	});

	it('should qualify the table when the database is set', () => {
		expect(getTableName(context({ table: locator('tbl'), database: locator('shop') }), 0)).toBe(
			'`shop`.`tbl`',
		);
	});

	it('should throw when the table has its own database and the database is set', () => {
		const parameters = { table: locator('other.tbl'), database: locator('shop') };
		expect(() => getTableName(context(parameters), 0)).toThrow(
			'The Table value already contains a database name',
		);
		expect(getTableName(context({ ...parameters, table: locator('`my.tbl`') }), 0)).toBe(
			'`shop`.`my.tbl`',
		);
	});

	it.each([
		['my.db', '`my.db`.`tbl`'],
		['my`db', '`my``db`.`tbl`'],
	])('should keep the database "%s" as one identifier', (database, expected) => {
		const name = getTableName(context({ table: locator('tbl'), database: locator(database) }), 0);
		expect(name).toBe(expected);
		expect(escapeSqlIdentifier(name)).toBe(expected);
	});

	it('should throw when a database expression resolves to empty', () => {
		expectNameError({ table: locator('tbl'), database: '={{ $json.db }}' }, 'Database');
	});

	it.each([123, ' '])('should throw when the database is "%s"', (value) => {
		expectNameError({ table: locator('tbl'), database: locator(value) }, 'Database');
	});

	it.each(['', '.'])('should throw when the database is set and the table is "%s"', (value) => {
		expectNameError({ table: locator(value), database: locator('shop') }, 'Table');
	});
});

describe('Test MySql V2, isDatabaseExpression', () => {
	it.each([
		[{ __rl: true, mode: 'name', value: '={{ $json.db }}' }, true],
		[{ mode: 'name', value: '={{ $json.db }}' }, true],
		['={{ $json.db }}', true],
		[{ __rl: true, mode: 'name', value: 'shop' }, false],
		[undefined, false],
	])('should return the right result for %j', (database, expected) => {
		const context = createMockExecuteFunction(
			database === undefined ? {} : { database },
			mySqlMockNode,
		);
		expect(isDatabaseExpression(context)).toBe(expected);
	});
});

describe('Test MySql V2, quoteAfterBackslashError', () => {
	const formatterError = () => {
		const pool = mysql2.createPool({ noBackslashEscapes: true });
		try {
			pool.format("SELECT ?, 'a\\'b'", [1]);
		} catch (error) {
			return error;
		} finally {
			void pool.end();
		}
		return undefined;
	};
	const formatterMessage =
		'argument sql has a quote after an odd number of backslashes at position 13, which the SQL modes read differently: pass the string that holds it as a value instead';

	it.each([
		['another TypeError', new TypeError('Cannot read properties of undefined')],
		['a plain Error with the formatter text', new Error(formatterMessage)],
	])('leaves %s to the caller', (_label, error) => {
		expect(quoteAfterBackslashError(mySqlMockNode, error, 2)).toBeUndefined();
	});

	it('maps the formatter error to a node error for the item', () => {
		const result = quoteAfterBackslashError(mySqlMockNode, formatterError(), 2);

		expect(result).toBeInstanceOf(NodeOperationError);
		expect(result).toMatchObject({
			message: 'Query text has a quote that follows a backslash',
			context: { itemIndex: 2 },
		});
	});
});

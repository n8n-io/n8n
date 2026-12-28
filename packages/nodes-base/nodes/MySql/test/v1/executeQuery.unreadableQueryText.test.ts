import mysql2 from 'mysql2/promise';
import type { Connection } from 'mysql2/promise';
import { constructExecutionMetaData, returnJsonArray } from 'n8n-core';
import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { mock } from 'jest-mock-extended';

import { MySqlV1 } from '../../v1/MySqlV1.node';

const QUOTE = "'";
const BACKSLASH = '\\';
const DEL = '\x7f';

// Formats as a connection with the node's options does
const formatPool = mysql2.createPool({ noBackslashEscapes: true });

afterAll(async () => {
	await formatPool.end();
});

// Runs Execute Query with one input item for each query. The value of $1 is the item index.
const executeQueryFunctions = (queries: string[], continueOnFail: boolean) => {
	const context = mock<IExecuteFunctions>({
		helpers: { constructExecutionMetaData, returnJsonArray },
	});
	context.getCredentials.mockResolvedValue({});
	context.getInputData.mockReturnValue(queries.map(() => ({ json: {} })));
	context.getNode.mockReturnValue(mock<INode>({ name: 'MySQL' }));
	context.continueOnFail.mockReturnValue(continueOnFail);
	context.getNodeParameter.mockImplementation((name: string, index: number) => {
		if (name === 'operation') return 'executeQuery';
		if (name === 'query') return queries[index];
		if (name === 'options') return { queryReplacement: [index] };
		return undefined;
	});
	return context;
};

describe.each([
	[
		'a quote after a backslash',
		`SELECT $1, 'a${BACKSLASH}${QUOTE}b'`,
		'Query text has a quote that follows a backslash',
		2,
	],
	[
		'a line comment marker followed by DEL',
		`SELECT $1 --${DEL} note`,
		'Query text has a comment marker that the value formatter cannot read',
		1,
	],
])(
	'Test MySqlV1, executeQuery with %s in the query text',
	(_label, unreadableQuery, message, queryCalls) => {
		const queries = ['SELECT $1', unreadableQuery];
		const connection = mock<Connection>();
		const executeFunctions = (continueOnFail: boolean) =>
			executeQueryFunctions(queries, continueOnFail);

		beforeEach(() => {
			jest.spyOn(mysql2, 'createConnection').mockResolvedValue(connection);
			connection.query.mockClear();
			connection.query.mockImplementation(async (sql, values) => {
				formatPool.format(sql as unknown as string, values);
				return [[], []] as never;
			});
		});

		it('throws a node error for the item', async () => {
			const run = new MySqlV1(mock()).execute.call(executeFunctions(false));

			await expect(run).rejects.toThrow(NodeOperationError);
			await expect(run).rejects.toMatchObject({ message, context: { itemIndex: 1 } });
			expect(connection.end).toHaveBeenCalled();
		});

		it('returns the error message with continueOnFail', async () => {
			const result = await new MySqlV1(mock()).execute.call(executeFunctions(true));

			expect(result).toEqual([[{ json: { error: message } }]]);
			expect(connection.query).toHaveBeenCalledTimes(queryCalls);
		});
	},
);

describe('Test MySqlV1, executeQuery with query text that the checks accept', () => {
	it.each([
		['two backslashes before a quote', `SELECT $1 AS a, 'a${BACKSLASH}${BACKSLASH}' AS b`],
		['a backslash before another character', `SELECT $1 AS a, 'C:${BACKSLASH}temp' AS b`],
		['a doubled quote', `SELECT $1 AS a, 'it${QUOTE}${QUOTE}s' AS b`],
		['a line comment marker followed by a tab', 'SELECT $1 AS a --\tnote'],
	])('sends text with %s', async (_label, query) => {
		const connection = mock<Connection>();
		jest.spyOn(mysql2, 'createConnection').mockResolvedValue(connection);
		const sent: string[] = [];
		connection.query.mockImplementation(async (sql, values) => {
			sent.push(formatPool.format(sql as unknown as string, values));
			return [[], []] as never;
		});

		await new MySqlV1(mock()).execute.call(executeQueryFunctions([query], false));

		expect(sent).toEqual([query.replace('$1', '0')]);
	});
});

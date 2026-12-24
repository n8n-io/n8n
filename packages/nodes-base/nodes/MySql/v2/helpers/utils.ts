import type { RowDataPacket } from 'mysql2/promise';
import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INode,
	INodeExecutionData,
	IPairedItemData,
	NodeExecutionWithMetadata,
} from 'n8n-workflow';
import { isExpression, NodeOperationError } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import {
	assertCursorColumnNotNull,
	assertCursorColumnType,
	assertUniqueCursorColumn,
} from '@utils/sql-keyset-paging';
import { isInsideQuotes } from '@utils/sql-query-parameters';

import type {
	Mysql2Pool,
	Mysql2PoolConnection,
	MysqlNodeCredentials,
	ParameterMatch,
	QueryMode,
	QueryRunner,
	QueryValues,
	QueryWithValues,
	SortRule,
	WhereClause,
} from './interfaces';
import { BATCH_MODE, DATA_MODE } from './interfaces';
import { operatorOptions } from '../actions/common.descriptions';

// A $N:name placeholder needs text for the identifier; a value resolved from
// a single expression can be null or undefined, which has no identifier form.
function toIdentifierText(value: unknown, paramNumber: string): string {
	if (value === null || value === undefined) {
		throw new UserError(`Parameter $${paramNumber} has no value to use as an identifier`);
	}
	return String(value);
}

// One part of a dotted name: a quoted part, or a run without dots and backticks
const SQL_IDENTIFIER_PART = /(`(?:[^`]|``)*`|[^.`]+)/g;

export function escapeSqlIdentifier(identifier: string): string {
	const parts = identifier.match(SQL_IDENTIFIER_PART) ?? [];

	return parts
		.map((part) => {
			const trimmedPart = part.trim();

			if (trimmedPart.startsWith('`') && trimmedPart.endsWith('`')) {
				return trimmedPart;
			}

			return `\`${trimmedPart}\``;
		})
		.join('.');
}

// The names that escapeSqlIdentifier quotes, without their quotes
export function sqlIdentifierParts(identifier: string): string[] {
	return (identifier.match(SQL_IDENTIFIER_PART) ?? []).map((part) => {
		const name = part.trim();
		return name.startsWith('`') && name.endsWith('`')
			? name.slice(1, -1).replace(/``/g, '`')
			: name;
	});
}

// Quotes a value as one identifier. A dot or a backtick in the value stays part of the name.
export function quoteSqlIdentifier(name: string): string {
	return `\`${name.trim().replace(/`/g, '``')}\``;
}

// The table and database part of a SHOW COLUMNS or SHOW INDEX statement
export function showTableSource(
	ctx: ILoadOptionsFunctions,
	credentials: MysqlNodeCredentials,
): string {
	const table = ctx.getNodeParameter('table', 0, { extractValue: true }) as string;
	const database = ctx.getNodeParameter('database', '', { extractValue: true });

	if (typeof database === 'string' && database) {
		return `${escapeSqlIdentifier(table)} FROM ${quoteSqlIdentifier(database)}`;
	}
	// A FROM clause wins over the database in the table name, so only add it when there is none
	if (sqlIdentifierParts(table).length > 1) return escapeSqlIdentifier(table);
	return `${escapeSqlIdentifier(table)} FROM ${escapeSqlIdentifier(credentials.database)}`;
}

/**
 * Reads the Columns resource mapper of Update and Upsert, from version 2.7.
 * Returns the row values to write and the one column to match on.
 * The column to match on has a value that is not null or blank text,
 * and at least one other column has a value.
 */
export function getMappedColumns(
	ctx: IExecuteFunctions,
	inputItem: IDataObject,
	itemIndex: number,
): { item: IDataObject; columnToMatchOn: string } {
	const node = ctx.getNode();
	const matchingColumns = ctx.getNodeParameter(
		'columns.matchingColumns',
		itemIndex,
		[],
	) as string[];

	if (!matchingColumns.length) {
		throw new NodeOperationError(node, 'Select a column to match on', {
			itemIndex,
			description: 'Choose the column to match on in Columns',
		});
	}
	if (matchingColumns.length > 1) {
		throw new NodeOperationError(node, 'Select only one column to match on', {
			itemIndex,
			description: `Columns has ${matchingColumns.length} columns to match on. MySQL matches on one column.`,
		});
	}

	const columnToMatchOn = matchingColumns[0];
	const mappingMode = ctx.getNodeParameter('columns.mappingMode', itemIndex) as string;
	const item =
		mappingMode === DATA_MODE.AUTO_MAP
			? inputItem
			: ((ctx.getNodeParameter('columns.value', itemIndex, {}) as IDataObject | null) ?? {});
	const fix =
		mappingMode === DATA_MODE.AUTO_MAP ? 'add the field to the input item' : 'map it in Columns';

	const valueToMatchOn = Object.hasOwn(item, columnToMatchOn) ? item[columnToMatchOn] : undefined;
	// A null value would give `WHERE column = NULL`, which matches no row.
	// MySQL casts blank text to 0 for a number column, so it would match the row with 0.
	if (
		valueToMatchOn == null ||
		(typeof valueToMatchOn === 'string' && valueToMatchOn.trim() === '')
	) {
		throw new NodeOperationError(
			node,
			`The column to match on, "${columnToMatchOn}", has no value`,
			{
				itemIndex,
				description: `Give "${columnToMatchOn}" a value: ${fix}`,
			},
		);
	}
	if (Object.keys(item).every((column) => column === columnToMatchOn)) {
		throw new NodeOperationError(node, 'There are no columns to update', {
			itemIndex,
			description: `Give a column other than "${columnToMatchOn}" a value: ${fix}`,
		});
	}

	return { item, columnToMatchOn };
}

// The raw read does not depend on the item, so index 0 is enough.
export function isDatabaseExpression(ctx: IExecuteFunctions): boolean {
	const raw = ctx.getNodeParameter('database', 0, '', { rawExpressions: true });
	// No `__rl` check: extractValueRLC also resolves a locator without it.
	return isExpression(typeof raw === 'object' && raw !== null && 'value' in raw ? raw.value : raw);
}

// Returns the raw table when Database is empty and an escaped `db`.`tbl` when it is set.
// Callers still pass the result through escapeSqlIdentifier.
export function getTableName(ctx: IExecuteFunctions, itemIndex: number): string {
	const table = ctx.getNodeParameter('table', itemIndex, '', { extractValue: true }) as string;
	const database = ctx.getNodeParameter('database', itemIndex, '', { extractValue: true });
	// A literal empty Database keeps the unqualified table name.
	if (!database && !isDatabaseExpression(ctx)) return table;

	const databaseName =
		typeof database === 'string' && database.trim() ? quoteSqlIdentifier(database) : '';
	const tableName = typeof table === 'string' ? escapeSqlIdentifier(table) : '';
	// An empty part would collapse to a one-part name in the next escape pass.
	if (!databaseName || !tableName) {
		throw new NodeOperationError(
			ctx.getNode(),
			`The ${databaseName ? 'Table' : 'Database'} value did not resolve to a name`,
			{ itemIndex, description: 'Make sure the value is a non-empty string' },
		);
	}
	if ((tableName.match(/`(?:[^`]|``)*`/g) ?? []).length > 1) {
		throw new NodeOperationError(
			ctx.getNode(),
			'The Table value already contains a database name',
			{ itemIndex, description: 'Remove the database from Table or clear Database' },
		);
	}
	return `${databaseName}.${tableName}`;
}

function findParameterMatches(rawQuery: string, regex: RegExp): ParameterMatch[] {
	const matches: ParameterMatch[] = [];
	let match: RegExpExecArray | null;

	while ((match = regex.exec(rawQuery)) !== null) {
		matches.push({
			match: match[0],
			index: match.index,
			paramNumber: match[1],
			isName: match[0].includes(':name'),
		});
	}

	return matches;
}

function filterValidMatches(matches: ParameterMatch[], rawQuery: string): ParameterMatch[] {
	return matches.filter(({ index }) => !isInsideQuotes(rawQuery, index));
}

function processParameterReplacements(
	query: string,
	validMatches: ParameterMatch[],
	replacements: QueryValues,
): string {
	let processedQuery = query;

	for (const { match: matchStr, paramNumber, isName } of validMatches.reverse()) {
		const matchIndex = Number(paramNumber) - 1;

		if (matchIndex >= 0 && matchIndex < replacements.length) {
			if (isName) {
				// A function keeps $ in the name as it is, a replacement string would expand it
				const identifier = escapeSqlIdentifier(
					toIdentifierText(replacements[matchIndex], paramNumber),
				);
				processedQuery = processedQuery.replace(matchStr, () => identifier);
			} else {
				processedQuery = processedQuery.replace(matchStr, '?');
			}
		}
	}

	return processedQuery;
}

function extractValuesFromMatches(
	validMatches: ParameterMatch[],
	replacements: QueryValues,
): QueryValues {
	const nonNameMatches = validMatches.filter((match) => !match.isName);
	nonNameMatches.sort((a, b) => Number(a.paramNumber) - Number(b.paramNumber));

	const values: QueryValues = [];
	for (const { paramNumber } of nonNameMatches) {
		const matchIndex = Number(paramNumber) - 1;
		if (matchIndex >= 0 && matchIndex < replacements.length) {
			values.push(replacements[matchIndex]);
		}
	}

	return values;
}

function validateReferencedParameters(
	validMatches: ParameterMatch[],
	replacements: QueryValues,
): void {
	for (const match of validMatches) {
		const paramIndex = Number(match.paramNumber) - 1;
		if (paramIndex >= replacements.length || paramIndex < 0) {
			throw new Error(
				`Parameter $${match.paramNumber} referenced in query but no replacement value provided at index ${paramIndex + 1}`,
			);
		}
	}
}

// Quote-aware parser: only rewrites `$<digit>` placeholders found outside string
// literals, so values inside quotes (e.g. `'$5'`) are left untouched.
export const prepareSafeQuery = (rawQuery: string, replacements?: QueryValues): QueryWithValues => {
	if (replacements === undefined) {
		return { query: rawQuery, values: [] };
	}

	const regex = /\$(\d+)(?::name)?/g;
	const matches = findParameterMatches(rawQuery, regex);
	const validMatches = filterValidMatches(matches, rawQuery);

	validateReferencedParameters(validMatches, replacements);

	const query = processParameterReplacements(rawQuery, validMatches, replacements);
	const values = extractValuesFromMatches(validMatches, replacements);

	return { query, values };
};

export const prepareQueryAndReplacements = (
	rawQuery: string,
	nodeVersion: number,
	replacements?: QueryValues,
) => {
	if (replacements === undefined) {
		return { query: rawQuery, values: [] };
	}

	if (nodeVersion >= 2.5) {
		return prepareSafeQuery(rawQuery, replacements);
	}

	return prepareQueryLegacy(rawQuery, replacements);
};

export const prepareQueryLegacy = (
	rawQuery: string,
	replacements: QueryValues,
): QueryWithValues => {
	let query: string = rawQuery;
	const values: QueryValues = [];

	const regex = /\$(\d+)(?::name)?/g;
	const matches = rawQuery.match(regex) || [];

	for (const match of matches) {
		if (match.includes(':name')) {
			const paramNumber = match.replace('$', '').replace(':name', '');
			const matchIndex = Number(paramNumber) - 1;
			const identifier = escapeSqlIdentifier(
				toIdentifierText(replacements[matchIndex], paramNumber),
			);
			query = query.replace(match, () => identifier);
		} else {
			const matchIndex = Number(match.replace('$', '')) - 1;
			query = query.replace(match, '?');
			values.push(replacements[matchIndex]);
		}
	}

	return { query, values };
};

export function prepareErrorItem(
	item: IDataObject,
	error: NodeOperationError,
	index: number,
): INodeExecutionData {
	return {
		json: { message: error.message, item: { ...item }, itemIndex: index },
		error,
		pairedItem: { item: index },
	};
}

/**
 * Maps the error that the value formatter throws when the SQL modes read a quote in the
 * query text differently. Returns undefined for other errors.
 */
export function quoteAfterBackslashError(node: INode, error: unknown, itemIndex: number) {
	if (
		!(error instanceof TypeError) ||
		!error.message.startsWith('argument sql has a quote after an odd number of backslashes')
	) {
		return undefined;
	}

	return quoteAfterBackslash(node, itemIndex);
}

const quoteAfterBackslash = (node: INode, itemIndex: number) =>
	new NodeOperationError(node, 'Query text has a quote that follows a backslash', {
		description:
			'Write a quote inside quoted text as \'\' (two single quotes), or "" inside double quotes, or pass the text as a query parameter.',
		itemIndex,
	});

// The server can read -- followed by DEL, or by a character that the session character set
// counts as a space, as the start of a comment. The formatter does not.
const LINE_COMMENT_MARKER_NOT_READ = /--[\u007f-\uffff]/;

function assertLineCommentMarkersReadable(node: INode, query: string, itemIndex: number) {
	// Quoted text and comments can hold any text, so check only the rest, under both quote readings
	const hasMarker = [QUOTED_TEXT_OR_COMMENT, QUOTED_TEXT_OR_COMMENT_WITHOUT_ESCAPES].some(
		(pattern) =>
			LINE_COMMENT_MARKER_NOT_READ.test(maskQuotedTextAndComments(query, ' ', ' ', pattern)),
	);
	if (hasMarker) {
		throw new NodeOperationError(
			node,
			'Query text has a comment marker that the value formatter cannot read',
			{ description: 'Put a space after -- in a comment.', itemIndex },
		);
	}
}

// The parts of a SET statement that set the client character set, up to the name.
// NAMES, CHARSET and CHARACTER SET follow SET or a comma of a SET list.
const CLIENT_CHARSET_CLAUSE =
	/(?:\bSET|,)\s*(?:(?:SESSION|LOCAL)\s+)?(?:NAMES|CHARSET|CHARACTER\s+SET)\b(?!\s*:?=)\s*|\bcharacter_set_client\s*:?=\s*/gi;
// utf8 and utf8mb3 have no ASCII bytes inside a character. A user variable restores a saved value,
// as mysqldump does at the end of a dump.
const KEEPS_CLIENT_CHARSET = /^(?:utf8mb4|utf8mb3|utf8|@\w+)$/i;

// A comma inside a function or subquery does not start another SET list item.
function maskNestedCommas(statement: string) {
	let depth = 0;
	return statement.replace(/[(),]/g, (token) => {
		if (token === '(') depth++;
		else if (token === ')') depth = Math.max(0, depth - 1);
		else if (depth > 0) return '#';
		return token;
	});
}

/** True when a SET statement in the query sets a client character set that reads the query in another way. */
function changesClientCharset(query: string, pattern: RegExp) {
	// Same length as the query, so an index in it is also an index in the query. Quoted text is
	// blanked. The server runs the content of an executable comment and reads a backticked name.
	const blank = (text: string) => ' '.repeat(text.length);
	const code = query
		.replace(pattern, (match, quoted?: string) => {
			if (!quoted) return blank(match);
			if (quoted.startsWith('`')) return match.replace(/[`;]/g, ' ').replace(/[(),]/g, '#');
			return `${match[0]}${' '.repeat(match.length - 2)}${match[0]}`;
		})
		.replace(/\/\*\+[\s\S]*?\*\//g, blank)
		.replace(/\/\*M?!\d*|\*\//g, blank);
	// If the server can skip or read extra text, its parentheses need not match this scan.
	const canReadNesting =
		!EXECUTABLE_COMMENT_START.test(query) &&
		!LINE_COMMENT_MARKER_NOT_READ.test(query) &&
		!/\\['"]/.test(query);
	return [...code.matchAll(/[^;]+/g)].some((statement) => {
		if (!/^\s*SET\b/i.test(statement[0])) return false;
		const list = canReadNesting ? maskNestedCommas(statement[0]) : statement[0];
		return [...list.matchAll(CLIENT_CHARSET_CLAUSE)].some((clause) => {
			const clauseStart = statement.index + clause.index;
			// After a comma, a parenthesis after the keyword is not a character set name, as in
			// the call CHARSET(@x). Compare with the query, because this scan blanks a comment.
			if (clause[0].startsWith(',') && query.startsWith(`${clause[0]}(`, clauseStart)) return false;
			const nameStart = clauseStart + clause[0].length;
			const name = /^['"]/.test(code[nameStart] ?? '')
				? (/^(?:'[^']*'|"[^"]*")/.exec(query.slice(nameStart))?.[0] ?? '').slice(1, -1)
				: (/^[\w$@.]*/.exec(code.slice(nameStart))?.[0] ?? '');
			return !KEEPS_CLIENT_CHARSET.test(name);
		});
	});
}

/**
 * Throws for query text that changes the client character set to anything other than utf8mb4.
 * mysql2 writes each query in utf8mb4 and reads a change only from the server response, so the
 * server could read the rest of the query, or of a later query, in another character set.
 * ponytail: a scan of the usual SET forms, not a parser. Text that the author writes to hide a
 * change (dynamic SQL, a skipped executable comment) is not found.
 */
function assertClientCharsetKept(node: INode, query: string, itemIndex: number) {
	if (
		[QUOTED_TEXT_OR_COMMENT, QUOTED_TEXT_OR_COMMENT_WITHOUT_ESCAPES].some((pattern) =>
			changesClientCharset(query, pattern),
		)
	) {
		throw new NodeOperationError(node, 'Query text changes the client character set', {
			description:
				'The node sends each query as utf8mb4. Remove the character set change, or set it to utf8mb4.',
			itemIndex,
		});
	}
}

/**
 * Throws for query text that the value formatter or the client encoding reads in another way
 * than the server does.
 */
export function assertFormatterCanRead(
	node: INode,
	query: string,
	values: unknown[],
	itemIndex: number,
) {
	assertClientCharsetKept(node, query, itemIndex);
	if (values.length) assertLineCommentMarkersReadable(node, query, itemIndex);
}

export function parseMySqlError(
	this: IExecuteFunctions,
	error: any,
	itemIndex = 0,
	queries?: string[],
) {
	const quoteError = quoteAfterBackslashError(this.getNode(), error, itemIndex);
	if (quoteError) return quoteError;

	let message: string = error.message;
	const description = `sql: ${error.sql}, code: ${error.code}`;

	if (
		queries?.length &&
		(message || '').toLowerCase().includes('you have an error in your sql syntax')
	) {
		let queryIndex = itemIndex;
		// Single mode joins the queries with line breaks, so trim them
		const failedStatement = ((message.split("near '")[1] || '').split("' at")[0] || '')
			.split(';')[0]
			.trim();

		if (failedStatement) {
			if (queryIndex === 0 && queries.length > 1) {
				const failedQueryIndex = queries.findIndex((query) => query.includes(failedStatement));
				if (failedQueryIndex !== -1) {
					queryIndex = failedQueryIndex;
				}
			}
			// Independent and transaction modes pass only the item's own query
			const lines = (queries[queryIndex] ?? queries[0]).split('\n');

			const failedLine = lines.findIndex((line) => line.includes(failedStatement));
			if (failedLine !== -1) {
				message = `You have an error in your SQL syntax on line ${
					failedLine + 1
				} near '${failedStatement}'`;
			}
		}
	}

	if (typeof error?.message === 'string' && error.message.includes('ECONNREFUSED')) {
		message = 'Connection refused';
	}

	return new NodeOperationError(this.getNode(), error as Error, {
		message,
		description,
		itemIndex,
	});
}

export function wrapData(data: IDataObject | IDataObject[]): INodeExecutionData[] {
	if (!Array.isArray(data)) {
		return [{ json: data }];
	}
	return data.map((item) => ({
		json: item,
	}));
}

export function prepareOutput(
	response: IDataObject[],
	options: IDataObject,
	statements: string[],
	constructExecutionHelper: (
		inputData: INodeExecutionData[],
		options: {
			itemData: IPairedItemData | IPairedItemData[];
		},
	) => NodeExecutionWithMetadata[],
	itemData: IPairedItemData | IPairedItemData[],
) {
	let returnData: INodeExecutionData[] = [];

	if (options.detailedOutput) {
		response.forEach((entry, index) => {
			const item = {
				sql: statements[index],
				data: entry,
			};

			const executionData = constructExecutionHelper(wrapData(item), {
				itemData,
			});

			returnData = returnData.concat(executionData);
		});
	} else {
		response
			.filter((entry) => Array.isArray(entry))
			.forEach((entry, index) => {
				const executionData = constructExecutionHelper(wrapData(entry), {
					itemData: Array.isArray(itemData) ? itemData[index] : itemData,
				});

				returnData = returnData.concat(executionData);
			});
	}

	if (!returnData.length) {
		if ((options?.nodeVersion as number) < 2.2) {
			returnData.push({ json: { success: true }, pairedItem: itemData });
		} else {
			const isSelectQuery = statements
				.filter((statement) => !statement.startsWith('--'))
				.every((statement) =>
					statement
						.replace(/\/\*.*?\*\//g, '') // remove multiline comments
						.replace(/\n/g, '')
						.toLowerCase()
						.startsWith('select'),
				);

			if (!isSelectQuery) {
				returnData.push({ json: { success: true }, pairedItem: itemData });
			}
		}
	}

	return returnData;
}
const END_OF_STATEMENT = /;(?=(?:[^'\\]|'[^']*?'|\\[\s\S])*?$)/g;
export const splitQueryToStatements = (query: string, filterOutEmpty = true) => {
	const statements = query
		.replace(/\n/g, '')
		.split(END_OF_STATEMENT)
		.map((statement) => statement.trim());
	return filterOutEmpty ? statements.filter((statement) => statement !== '') : statements;
};

function splitStatements(query: string, nodeVersion: number) {
	// A ; in a quoted value does not end a statement.
	// ponytail: the split reads the rest of the text at each ;, as at typeVersion 2.4 and up.
	return nodeVersion <= 2.3
		? query.split(END_OF_STATEMENT).map((statement) => statement.trim())
		: splitQueryToStatements(query, false);
}

// ponytail: a regex scan, not a parser. It reads a backslash as an escape inside quotes and
// keeps executable comments and optimizer hints whole, so a ; inside one of them still counts.
// On a server with NO_BACKSLASH_ESCAPES, text without values that has a backslash before a
// quote can count wrong, which changes only the result shape. Use a SQL tokenizer if that matters.
// A line comment starts at -- followed by a space or a control character, as both the server and the
// formatter read it. The checks reject the other characters that the server can read as a space.
const QUOTED_TEXT_OR_COMMENT =
	/('(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*"|`[^`]*`)|--(?![!-\uffff])[^\n]*|#[^\n]*|\/\*(?!M?!|\+)[\s\S]*?\*\//g;
// The same scan for a server that reads a backslash as a plain character
const QUOTED_TEXT_OR_COMMENT_WITHOUT_ESCAPES =
	/('[^']*'|"[^"]*"|`[^`]*`)|--(?![!-\uffff])[^\n]*|#[^\n]*|\/\*(?!M?!|\+)[\s\S]*?\*\//g;
const EXECUTABLE_COMMENT = /\/\*(?:M?!\d*|\+)([\s\S]*?)\*\//g;
const EXECUTABLE_COMMENT_START = /\/\*(?:M?!|\+)/;
const SKIPPED_EXECUTABLE_COMMENT = /^\/\*(?:M?!\d*|\+)([\s\S]*?)\*\//;

const maskQuotedTextAndComments = (
	query: string,
	quotedText: string,
	comment: string,
	pattern = QUOTED_TEXT_OR_COMMENT,
) => query.replace(pattern, (_match, quoted?: string) => (quoted ? quotedText : comment));

function countStatements(query: string, nodeVersion: number) {
	// A ; in quoted text or in a comment does not count. A comment stays as a word, because
	// the server also gives a result for a comment after the last ;
	const masked = maskQuotedTextAndComments(query, "''", ' c ');
	return splitStatements(masked, nodeVersion).filter((statement) => statement !== '').length;
}

/** Gives the query without quoted text and comments. It is empty when the query has no statement. */
const statementCode = (query: string) => maskQuotedTextAndComments(query, "''", ' ').trim();

/** True when the query has a statement and does not end with ; before its trailing comments. */
function needsSeparatorAfter(query: string) {
	const code = statementCode(query);
	return code !== '' && !code.endsWith(';');
}

/**
 * Gives the content of each executable comment outside quoted text, read up to its first star-slash
 * as by a server that skips the comment.
 */
function executableCommentContents(query: string, pattern: RegExp) {
	const contents: string[] = [];
	let rest = query;
	for (;;) {
		// Masks with text of the same length, so that the index of the next comment stays the same
		const masked = rest.replace(pattern, (text) => ' '.repeat(text.length));
		const start = masked.search(EXECUTABLE_COMMENT_START);
		const comment = start === -1 ? null : SKIPPED_EXECUTABLE_COMMENT.exec(rest.slice(start));
		if (!comment) return contents;
		contents.push(comment[1]);
		rest = rest.slice(start + comment[0].length);
	}
}

/**
 * Throws for query text that ends inside quoted text or a comment.
 * Checks the text both with and without backslash escapes, because the SQL mode decides which applies.
 */
function assertClosedAtEnd(node: INode, query: string, itemIndex: number) {
	assertLineCommentMarkersReadable(node, query, itemIndex);
	// The server runs the content of an executable comment, or skips the comment up to its first */,
	// by its version number or its place. Both readings end the comment at that */ when its content
	// closes each quote and comment before it, so also check each content alone.
	const isOpen = (pattern: RegExp) =>
		/['"`]|\/\*/.test(
			maskQuotedTextAndComments(query, ' ', ' ', pattern).replace(EXECUTABLE_COMMENT, ' $1 '),
		) ||
		// A comment that is complete in a content is a line comment, shown as #, which must end before */
		executableCommentContents(query, pattern).some((content) =>
			/['"`]|\/\*|#$/.test(maskQuotedTextAndComments(content, ' ', '#', pattern)),
		);
	if (isOpen(QUOTED_TEXT_OR_COMMENT)) {
		throw new NodeOperationError(node, 'Query text has a quote or a comment that is not closed', {
			description: 'Close each quote and each /* comment in the query.',
			itemIndex,
		});
	}
	// Only a backslash before a quote makes the two readings differ
	if (isOpen(QUOTED_TEXT_OR_COMMENT_WITHOUT_ESCAPES)) throw quoteAfterBackslash(node, itemIndex);
}

/** mysql2 returns one fields entry for each result set when a query gives more than one. */
function isMultiResult(fields: unknown) {
	return (
		Array.isArray(fields) &&
		fields.length > 0 &&
		fields.every((field) => field === undefined || Array.isArray(field))
	);
}

/** Sends the query of one item to the server as one batch. */
async function queryItem(
	connection: Mysql2PoolConnection,
	template: string,
	formattedQuery: string,
	nodeVersion: number,
): Promise<IDataObject[]> {
	// The server rejects ; before the first statement. A formatted value never starts with ; or a space.
	const query = formattedQuery.replace(/^[\s;]+/, '');
	if (query === '') return [];

	const [result, fields] = await connection.query(query);
	const response = result as unknown as IDataObject;

	return countStatements(template, nodeVersion) > 1 &&
		isMultiResult(fields) &&
		Array.isArray(response)
		? response
		: [response];
}

export function configureQueryRunner(
	this: IExecuteFunctions,
	options: IDataObject,
	pool: Mysql2Pool,
): QueryRunner {
	return async (queries: QueryWithValues[]) => {
		if (queries.length === 0) {
			return [];
		}

		let returnData: INodeExecutionData[] = [];
		const mode = (options.queryBatching as QueryMode) || BATCH_MODE.SINGLE;
		const nodeVersion = options?.nodeVersion as number;

		let connection: Mysql2PoolConnection;
		try {
			connection = await pool.getConnection();
		} catch (e) {
			const error = parseMySqlError.call(this, e);
			if (!this.continueOnFail()) {
				throw error;
			}

			return [{ json: { message: error.message, error: { ...error } } }];
		}

		const format = ({ query, values }: QueryWithValues, itemIndex: number) => {
			assertFormatterCanRead(this.getNode(), query, values, itemIndex);
			return connection.format(query, values);
		};

		if (mode === BATCH_MODE.SINGLE) {
			const formattedQueries: string[] = [];
			// The queries are joined, so each query must close its quotes and comments
			const joinsValues = queries.length > 1 && queries.some(({ values }) => values.length);
			let errorItemIndex = 0;
			try {
				try {
					for (const [index, queryWithValues] of queries.entries()) {
						errorItemIndex = queryWithValues.itemIndex ?? index;
						// Formats first, so that its clearer error for a quote after a backslash comes first
						formattedQueries.push(format(queryWithValues, errorItemIndex));
						if (joinsValues)
							assertClosedAtEnd(this.getNode(), queryWithValues.query, errorItemIndex);
					}
					// A query error after formatting belongs to the whole batch
					errorItemIndex = 0;
				} finally {
					//releasing connection after formatting queries, otherwise pool.query() will fail with timeout
					connection.release();
				}

				let singleQuery = '';
				if (formattedQueries.length > 1) {
					// A line break ends a line comment at the end of a query before the next query.
					// A query that already ends with ; gets no second ;, which would be an empty statement.
					singleQuery = formattedQueries
						.map((query, index) => {
							const text = query.trim();
							if (index === formattedQueries.length - 1) return text;
							return needsSeparatorAfter(queries[index].query) ? `${text}\n;\n` : `${text}\n`;
						})
						.join('');
				} else {
					singleQuery = formattedQueries[0];
				}

				const [result, fields] = await pool.query(singleQuery);
				let response: IDataObject | IDataObject[] = result as unknown as IDataObject;

				if (!response) return [];

				let statements;
				if (nodeVersion <= 2.3) {
					statements = singleQuery
						.replace(/\n/g, '')
						.split(';')
						.filter((statement) => statement !== '');
				} else {
					statements = splitQueryToStatements(singleQuery);
				}

				// Several queries give several results, also when a comment hides a separator from the split
				if (
					!(
						(queries.length > 1 || statements.length > 1) &&
						isMultiResult(fields) &&
						Array.isArray(response)
					)
				) {
					response = [response];
				}

				// The items share one query, so the results are paired to the items by position.
				// An item that is blank or only comments gives no result set, so it takes no place.
				const pairedItem = queries
					.map((q, index) => ({ item: q.itemIndex ?? index }))
					.filter((_, index) => statementCode(queries[index].query) !== '');

				returnData = returnData.concat(
					prepareOutput(
						response,
						options,
						statements,
						this.helpers.constructExecutionMetaData,
						pairedItem,
					),
				);
			} catch (err) {
				const error = parseMySqlError.call(this, err, errorItemIndex, formattedQueries);

				if (!this.continueOnFail()) throw error;
				returnData.push({ json: { message: error.message, error: { ...error } } });
			}
		} else {
			if (mode === BATCH_MODE.INDEPENDENTLY) {
				for (const [index, queryWithValues] of queries.entries()) {
					const itemIndex = queryWithValues.itemIndex ?? index;
					let formattedQuery = '';
					try {
						formattedQuery = format(queryWithValues, itemIndex);

						const statements = splitStatements(formattedQuery, nodeVersion);
						const responses = await queryItem(
							connection,
							queryWithValues.query,
							formattedQuery,
							nodeVersion,
						);

						returnData = returnData.concat(
							prepareOutput(
								responses,
								options,
								statements,
								this.helpers.constructExecutionMetaData,
								{ item: itemIndex },
							),
						);
					} catch (err) {
						const error = parseMySqlError.call(this, err, itemIndex, [formattedQuery]);

						if (!this.continueOnFail()) {
							connection.release();
							throw error;
						}
						returnData.push(prepareErrorItem(queries[index], error, itemIndex));
					}
				}
			}

			if (mode === BATCH_MODE.TRANSACTION) {
				await connection.beginTransaction();

				for (const [index, queryWithValues] of queries.entries()) {
					const itemIndex = queryWithValues.itemIndex ?? index;
					let formattedQuery = '';
					try {
						formattedQuery = format(queryWithValues, itemIndex);

						const statements = splitStatements(formattedQuery, nodeVersion);
						const responses = await queryItem(
							connection,
							queryWithValues.query,
							formattedQuery,
							nodeVersion,
						);

						returnData = returnData.concat(
							prepareOutput(
								responses,
								options,
								statements,
								this.helpers.constructExecutionMetaData,
								{ item: itemIndex },
							),
						);
					} catch (err) {
						if (connection) {
							try {
								await connection.rollback();
							} catch {
								// Report the error of the query, not the error of the rollback
							} finally {
								connection.release();
							}
						}

						const error = parseMySqlError.call(this, err, itemIndex, [formattedQuery]);

						if (!this.continueOnFail()) throw error;
						returnData.push(prepareErrorItem(queries[index], error, itemIndex));

						// Return here because we already rolled back the transaction
						return returnData;
					}
				}

				await connection.commit();
			}

			connection.release();
		}

		return returnData;
	};
}

export function addWhereClauses(
	node: INode,
	itemIndex: number,
	query: string,
	clauses: WhereClause[],
	replacements: QueryValues,
	combineConditions?: string,
): [string, QueryValues] {
	if (clauses.length === 0) return [query, replacements];

	let combineWith = 'AND';

	if (combineConditions === 'OR') {
		combineWith = 'OR';
	}

	let whereQuery = ' WHERE';
	const values: QueryValues = [];

	clauses.forEach((clause, index) => {
		if (clause.condition === 'equal') {
			clause.condition = '=';
		}

		if (['>', '<', '>=', '<='].includes(clause.condition)) {
			const value = Number(clause.value);

			if (Number.isNaN(value)) {
				throw new NodeOperationError(
					node,
					`Operator in entry ${index + 1} of 'Select Rows' works with numbers, but value ${
						clause.value
					} is not a number`,
					{
						itemIndex,
					},
				);
			}

			clause.value = value;
		}

		let valueReplacement = ' ';
		if (clause.condition !== 'IS NULL' && clause.condition !== 'IS NOT NULL') {
			valueReplacement = ' ?';
			values.push(clause.value);
		}

		const operator = index === clauses.length - 1 ? '' : ` ${combineWith}`;

		whereQuery += ` ${escapeSqlIdentifier(clause.column)} ${
			clause.condition
		}${valueReplacement}${operator}`;
	});

	return [`${query}${whereQuery}`, replacements.concat.apply(replacements, values)];
}

export function addSortRules(
	query: string,
	rules: SortRule[],
	replacements: QueryValues,
): [string, QueryValues] {
	if (rules.length === 0) return [query, replacements];

	let orderByQuery = ' ORDER BY';
	const values: string[] = [];

	rules.forEach((rule, index) => {
		const endWith = index === rules.length - 1 ? '' : ',';
		const direction = rule.direction === 'ASC' ? 'ASC' : 'DESC';
		orderByQuery += ` ${escapeSqlIdentifier(rule.column)} ${direction}${endWith}`;
	});

	return [`${query}${orderByQuery}`, replacements.concat.apply(replacements, values)];
}

export async function getUniqueKeyColumns(
	pool: Mysql2Pool,
	table: string,
): Promise<Array<{ column: string; nullable: boolean; type: string }>> {
	const [rows] = await pool.query<RowDataPacket[]>(`SHOW INDEX FROM ${escapeSqlIdentifier(table)}`);
	const [columns] = await pool.query<RowDataPacket[]>(
		`SHOW COLUMNS FROM ${escapeSqlIdentifier(table)}`,
	);
	const typeOf = new Map(
		columns.map((row) => [String(row.Field).toLowerCase(), String(row.Type).toLowerCase()]),
	);
	const columnsByKey = new Map<string, Array<{ column: string; nullable: boolean } | null>>();
	for (const row of rows) {
		if (Number(row.Non_unique) !== 0) continue;
		const key = String(row.Key_name);
		// A functional key part has no Column_name. It still counts as a part of the key
		columnsByKey.set(key, [
			...(columnsByKey.get(key) ?? []),
			row.Column_name == null
				? null
				: { column: String(row.Column_name).toLowerCase(), nullable: row.Null === 'YES' },
		]);
	}
	return [...columnsByKey.values()].flatMap((cols) =>
		cols.length === 1 && cols[0] !== null
			? [{ ...cols[0], type: typeOf.get(cols[0].column) ?? '' }]
			: [],
	);
}

/** LENGTH leaves out values of only spaces, which most collations see as equal to ''. */
async function hasEmptyText(pool: Mysql2Pool, table: string, column: string): Promise<boolean> {
	const [rows] = await pool.query<RowDataPacket[]>(
		`SELECT 1 FROM ${escapeSqlIdentifier(table)} WHERE ${escapeSqlIdentifier(column)} = '' AND LENGTH(${escapeSqlIdentifier(column)}) = 0 LIMIT 1`,
	);
	return rows.length > 0;
}

const TEXT_TYPES = 'char|varchar|tinytext|text|mediumtext|longtext';
const TEXT_TYPE = new RegExp(`^(${TEXT_TYPES})\\b`);
// n8n outputs the other types as objects, or with another time zone or precision
const START_AFTER_TYPE = new RegExp(
	`^(tinyint|smallint|mediumint|int|bigint|decimal|${TEXT_TYPES})\\b`,
);

/**
 * Throws if Start After cannot page by the column without skipped or repeated rows.
 * `uniqueColumns` comes from getUniqueKeyColumns.
 */
export async function checkStartAfterColumn(
	pool: Mysql2Pool,
	node: INode,
	itemIndex: number,
	table: string,
	column: string,
	uniqueColumns: Awaited<ReturnType<typeof getUniqueKeyColumns>>,
	decimalNumbers: boolean,
	lookForEmptyText: boolean,
) {
	const key = uniqueColumns.find((unique) => unique.column === column.toLowerCase());
	assertUniqueCursorColumn(node, itemIndex, key ? [column] : [], column);
	if (!key) return;

	assertCursorColumnNotNull(node, itemIndex, column, key.nullable);
	assertCursorColumnType(node, itemIndex, column, key.type, START_AFTER_TYPE);
	if (key.type.startsWith('decimal') && decimalNumbers) {
		throw new NodeOperationError(
			node,
			`Turn off Output Decimals as Numbers to page by "${column}"`,
			{
				itemIndex,
				description: `"${column}" is a DECIMAL column. As numbers, n8n can round its values in the output, so the next page can repeat or skip rows.`,
			},
		);
	}
	if (lookForEmptyText && TEXT_TYPE.test(key.type) && (await hasEmptyText(pool, table, column))) {
		throw new NodeOperationError(node, `Column "${column}" has empty text in one row`, {
			itemIndex,
			description:
				'An empty Value gets the first page. If a page ends on this row, the next page is the first page again, and the loop can repeat forever. With Sort DESC, the last page always ends on this row. Use another unique column, for example the primary key.',
		});
	}
}

export function replaceEmptyStringsByNulls(
	items: INodeExecutionData[],
	replace?: boolean,
): INodeExecutionData[] {
	if (!replace) return [...items];

	const returnData: INodeExecutionData[] = items.map((item) => {
		const newItem = { ...item };
		const keys = Object.keys(newItem.json);

		for (const key of keys) {
			if (newItem.json[key] === '') {
				newItem.json[key] = null;
			}
		}

		return newItem;
	});

	return returnData;
}

// operations use 'equal' instead of '=' because of the way expressions are handled
// manually add '=' to allow entering it instead of 'equal'
const conditionSet = new Set(operatorOptions.map((option) => option.value)).add('=');

export const isWhereClause = (clause: unknown): clause is WhereClause => {
	if (typeof clause !== 'object' || clause === null) return false;
	if (!('column' in clause)) return false;
	if (
		!('condition' in clause) ||
		typeof clause.condition !== 'string' ||
		!conditionSet.has(clause.condition)
	)
		return false;
	return true;
};

export const getWhereClauses = (ctx: IExecuteFunctions, itemIndex: number): WhereClause[] => {
	const whereClauses = ctx.getNodeParameter('where', itemIndex, []) as IDataObject;
	const whereClausesValues = whereClauses.values as unknown[];
	if (!Array.isArray(whereClausesValues)) {
		return [];
	}
	const someInvalid = whereClausesValues.some((clause) => !isWhereClause(clause));
	if (someInvalid) {
		throw new NodeOperationError(ctx.getNode(), 'Invalid where clause', {
			itemIndex,
		});
	}
	return whereClausesValues as WhereClause[];
};

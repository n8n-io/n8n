import { isRecord } from '@n8n/utils/is-record';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { Readable } from 'node:stream';

import { generatePairedItemData } from '@utils/utilities';

import type { Mysql2Pool, Mysql2PoolConnection } from './interfaces';
import { SQL_IDENTIFIER_PART, escapeSqlIdentifier, parseMySqlError } from './utils';

// mysql2 sends each stream chunk as one packet, and the server checks each packet against max_allowed_packet
const CHUNK_SIZE = 64 * 1024;

const ESCAPES: Record<string, string> = {
	'\\': '\\\\',
	'\t': '\\t',
	'\n': '\\n',
	'\r': '\\r',
	'\0': '\\0',
};

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

// The text that mysql2 sends for a Date in an INSERT: local time
function toDateTimeText(date: Date): string {
	return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export function toLoadDataField(value: unknown): string {
	if (value === null || value === undefined) return '\\N';

	let text: string;
	if (typeof value === 'boolean') {
		text = value ? '1' : '0';
	} else if (value instanceof Date) {
		// mysql2 sends NULL for an invalid Date
		if (Number.isNaN(value.getTime())) return '\\N';
		text = toDateTimeText(value);
	} else if (typeof value === 'object') {
		text = JSON.stringify(value) ?? String(value);
	} else {
		text = String(value);
	}

	return text.replace(/[\\\t\n\r\0]/g, (char) => ESCAPES[char]);
}

// Serializes row by row, so only one chunk of encoded data is held at a time
export function* toLoadDataChunks(rows: Iterable<unknown[]>): Generator<Buffer> {
	// Lines are joined once per chunk, not once per row, to keep the copy cost linear
	let parts: Buffer[] = [];
	let size = 0;
	for (const row of rows) {
		const line = Buffer.from(`${row.map(toLoadDataField).join('\t')}\n`);
		parts.push(line);
		size += line.length;
		if (size < CHUNK_SIZE) continue;
		const data = Buffer.concat(parts, size);
		let offset = 0;
		for (; data.length - offset >= CHUNK_SIZE; offset += CHUNK_SIZE) {
			yield data.subarray(offset, offset + CHUNK_SIZE);
		}
		parts = [data.subarray(offset)];
		size = data.length - offset;
	}
	if (size > 0) yield Buffer.concat(parts, size);
}

export type LoadDataRequest = {
	table: string;
	columns: string[];
	rows: unknown[][];
	skipOnConflict: boolean;
};

type LoadDataWarning = { Level: string; Code: number; Message: string };

// ER_CLIENT_LOCAL_FILES_DISABLED (MySQL 8+), ER_NOT_ALLOWED_COMMAND (MySQL 5.7), ER_LOAD_INFILE_CAPABILITY_DISABLED (MariaDB)
const LOCAL_INFILE_OFF = new Set([3948, 1148, 4166]);

// LOAD DATA reads a BIT field as bytes, so 1 would be stored as 0x31.
// A BIT column therefore gets its field through a variable and a CAST.
// The text '1' then also loads as the number 1, where INSERT stores the byte 0x31.
// information_schema, not SHOW COLUMNS: a user with only INSERT rights can read it.
async function findBitColumns(
	connection: Mysql2PoolConnection,
	{ table, columns }: LoadDataRequest,
): Promise<Set<string>> {
	// The same parts as escapeSqlIdentifier, without the quotes
	const parts = (table.match(SQL_IDENTIFIER_PART) ?? []).map((part) => {
		const name = part.trim();
		return name.startsWith('`') && name.endsWith('`')
			? name.slice(1, -1).replace(/``/g, '`')
			: name;
	});
	// execute sends the database and table names as bound parameters
	const [rows] = await connection.execute<RowDataPacket[]>(
		"SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = COALESCE(?, DATABASE()) AND TABLE_NAME = ? AND DATA_TYPE = 'bit'",
		[parts.length > 1 ? (parts.at(-2) ?? null) : null, parts.at(-1) ?? null],
	);
	const bit = new Set(rows.map(({ name }) => String(name).toLowerCase()));
	// escapeSqlIdentifier trims the name, so the match trims it too
	return new Set(columns.filter((column) => bit.has(column.trim().toLowerCase())));
}

// Hex literals keep the same meaning when the session has NO_BACKSLASH_ESCAPES
function buildLoadDataQuery(
	{ table, columns, skipOnConflict }: LoadDataRequest,
	bitColumns: Set<string>,
): string {
	const targets = columns.map((column, i) =>
		bitColumns.has(column) ? `@n8n_${i}` : escapeSqlIdentifier(column),
	);
	const casts = columns.flatMap((column, i) =>
		bitColumns.has(column) ? [`${escapeSqlIdentifier(column)} = CAST(@n8n_${i} AS UNSIGNED)`] : [],
	);
	return [
		`LOAD DATA LOCAL INFILE 'n8n-items'${skipOnConflict ? ' IGNORE' : ''} INTO TABLE ${escapeSqlIdentifier(table)}`,
		'CHARACTER SET utf8mb4',
		"FIELDS TERMINATED BY X'09' ENCLOSED BY '' ESCAPED BY X'5C'",
		"LINES TERMINATED BY X'0A'",
		`(${targets.join(', ')})`,
		...(casts.length > 0 ? [`SET ${casts.join(', ')}`] : []),
	].join(' ');
}

async function showWarnings(
	connection: Mysql2PoolConnection,
): Promise<LoadDataWarning[] | undefined> {
	try {
		const [rows] = await connection.query<RowDataPacket[]>('SHOW WARNINGS');
		return rows.map(({ Level, Code, Message }) => ({
			Level: String(Level),
			Code: Number(Code),
			Message: String(Message),
		}));
	} catch {
		return undefined;
	}
}

function toLoadDataError(this: IExecuteFunctions, error: unknown): NodeOperationError {
	if (isRecord(error) && typeof error.errno === 'number' && LOCAL_INFILE_OFF.has(error.errno)) {
		return new NodeOperationError(
			this.getNode(),
			'The MySQL server does not allow LOAD DATA LOCAL (local_infile is OFF)',
			{
				description:
					'Set the server variable local_infile to ON, or turn off Load Rows With LOAD DATA.',
			},
		);
	}
	return parseMySqlError.call(this, error);
}

export async function loadData(
	this: IExecuteFunctions,
	pool: Mysql2Pool,
	request: LoadDataRequest,
): Promise<{ affectedRows: number; warnings: LoadDataWarning[] }> {
	const { rows, skipOnConflict } = request;
	if (request.columns.length === 0) {
		throw new NodeOperationError(
			this.getNode(),
			'Load Rows With LOAD DATA needs at least one column value',
		);
	}
	let connection: Mysql2PoolConnection | undefined;
	let destroy = false;

	const rollback = async () => {
		try {
			await connection?.rollback();
		} catch {
			destroy = true;
		}
	};

	try {
		connection = await pool.getConnection();
		const bitColumns = await findBitColumns(connection, request);
		// A strict INSERT accepts Notes (for example DECIMAL rounding). Without them, the server
		// counts only warnings and errors, so the check below holds beyond max_error_count.
		// No reset: the router ends the pool after this one operation.
		try {
			await connection.query('SET SESSION sql_notes = 0');
		} catch {
			// Notes then count, and a load with more Notes than max_error_count fails closed
		}
		await connection.beginTransaction();
		const [result] = await connection.query<ResultSetHeader>({
			sql: buildLoadDataQuery(request, bitColumns),
			// Ignores the path the server asks for. Only this statement can send data.
			infileStreamFactory: () => Readable.from(toLoadDataChunks(rows)),
		});

		const shown = result.warningStatus > 0 ? await showWarnings(connection) : [];
		const warnings = shown ?? [];
		// With LOCAL, the server skips bad rows and reports them only as warnings
		const rejected =
			!skipOnConflict &&
			(result.affectedRows < rows.length ||
				warnings.length < result.warningStatus ||
				warnings.some(({ Level }) => Level === 'Warning' || Level === 'Error'));

		if (rejected) {
			await rollback();
			const listed = [...warnings]
				.sort((a, b) => Number(a.Level === 'Note') - Number(b.Level === 'Note'))
				.slice(0, 5)
				.map(({ Level, Code, Message }) => `${Level} ${Code}: ${Message.slice(0, 200)}`);
			if (warnings.length < result.warningStatus) {
				listed.push(`The server listed ${warnings.length} of ${result.warningStatus} warnings.`);
			}
			throw new NodeOperationError(
				this.getNode(),
				`LOAD DATA rejected rows: ${result.affectedRows} of ${rows.length} inserted, ${result.warningStatus} warnings`,
				{
					description: [
						...listed,
						'The load was rolled back. Tables that cannot roll back a load (for example MyISAM) keep the rows that were already loaded. Fix the data, or turn on Skip on Conflict to keep the valid rows.',
					].join('\n'),
				},
			);
		}

		await connection.commit();
		return { affectedRows: result.affectedRows, warnings };
	} catch (error) {
		if (error instanceof NodeOperationError) throw error;
		await rollback();
		if (!isRecord(error) || typeof error.errno !== 'number' || error.fatal) destroy = true;
		throw toLoadDataError.call(this, error);
	} finally {
		if (destroy) connection?.destroy();
		else connection?.release();
	}
}

export async function insertWithLoadData(
	this: IExecuteFunctions,
	pool: Mysql2Pool,
	request: LoadDataRequest,
): Promise<INodeExecutionData[]> {
	const pairedItem = generatePairedItemData(request.rows.length);
	try {
		const json = await loadData.call(this, pool, request);
		return [{ json, pairedItem }];
	} catch (error) {
		if (!this.continueOnFail()) throw error;
		return [{ json: { message: error.message, error: { ...error } }, pairedItem }];
	}
}

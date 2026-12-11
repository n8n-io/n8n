import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { HttpVendorProfile } from './http-profiles';
import { looksLikeId } from './http-tool-caller';

const MAX_ROWS = 1000;
const MAX_SHEETS_TO_COPY = 10;
// A row offset above this has no grid: the empty rows before the first row would be too many.
const MAX_GRID_OFFSET = 10_000;

// `/v4/spreadsheets/<id>`, `/v4/spreadsheets/<id>/values/...` and `/v4/spreadsheets/<id>:batchUpdate`.
const SPREADSHEET_IN_PATH = /^\/v4\/spreadsheets\/([^/:?]+)/;
const VALUES_IN_PATH = /\/values\/([^/?]+)$/;

// The fields that a copy of a spreadsheet needs: ids, titles and the order of the tabs.
const METADATA_FIELDS =
	'spreadsheetId,properties(title,locale),sheets.properties(sheetId,title,index)';

const safeDecode = (text: string): string => {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
};

/** The sheet title in an A1 range: `Sheet1!A1:C10`, `'My ''tab'''!A:B` or a quoted title alone. */
export function sheetOfRange(range: string): string | undefined {
	const withCells = /^(?:'((?:[^']|'')+)'|([^'!]+))!/.exec(range);
	if (withCells) return (withCells[1]?.replace(/''/g, "'") ?? withCells[2]).trim() || undefined;
	const quoted = /^'((?:[^']|'')+)'$/.exec(range);
	if (quoted) return quoted[1].replace(/''/g, "'");
	// A bare title (`Sheet1`, as in `values/Sheet1:append`) has no `!`. A cell range (`A1:B2`, `A:B`, `1:5`) is no title.
	const isCells = /^\$?[A-Za-z]{1,3}\$?\d*(?::\$?[A-Za-z]{1,3}\$?\d*)?$|^\$?\d+:\$?\d+$/.test(
		range,
	);
	return range.includes('!') || isCells || range.trim() === '' ? undefined : range.trim();
}

const COLUMN_NUMBER = (letters: string): number =>
	[...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);

// The first cell of the range, as a 1-based column and row. A range without a cell starts at A1.
function startOfRange(range: string): { row: number; column: number } {
	const cells = range.includes('!') ? range.slice(range.lastIndexOf('!') + 1) : '';
	const first = /^\$?([A-Za-z]+)?\$?(\d+)?/.exec(cells.split(':')[0]);
	return {
		column: first?.[1] ? COLUMN_NUMBER(first[1].toUpperCase()) : 1,
		row: first?.[2] ? Number(first[2]) : 1,
	};
}

// A values answer starts at the first cell of its range and has no trailing empty cells. The gym
// wants the rows from A1, so this pads the grid.
function toGrid(entry: Record<string, unknown>): Record<string, unknown> {
	const range = entry.range;
	if (typeof range !== 'string' || !Array.isArray(entry.values)) return entry;
	const { row, column } = startOfRange(range);
	const lead: unknown[] = Array.from({ length: column - 1 }, () => '');
	const rows = entry.values
		.slice(0, MAX_ROWS)
		.map((cells) => (Array.isArray(cells) ? [...lead, ...(cells as unknown[])] : [...lead]));
	const sheetTitle = sheetOfRange(range);
	// The cap is on the rows that the answer holds. The empty rows before them keep their offset.
	if (row - 1 > MAX_GRID_OFFSET) return { ...entry, ...(sheetTitle && { sheetTitle }) };
	const empty: unknown[][] = Array.from({ length: row - 1 }, () => []);
	return {
		...entry,
		...(sheetTitle && { sheetTitle }),
		grid: [...empty, ...rows],
	};
}

/** Adds `sheetTitle` and `grid` (the rows from A1) to a values answer, also in a batchGet answer. */
export function enrichSheets(json: unknown): unknown {
	if (!isRecord(json)) return json;
	if (Array.isArray(json.valueRanges)) {
		return {
			...json,
			valueRanges: json.valueRanges.map((entry) => (isRecord(entry) ? toGrid(entry) : entry)),
		};
	}
	return toGrid(json);
}

const metadataRead = (id: string) => ({
	tool: 'read_get_spreadsheets',
	args: { method: 'GET', path: `/v4/spreadsheets/${id}`, query: { fields: METADATA_FIELDS } },
});

const gridRead = (id: string, title: string) => ({
	tool: 'read_get_spreadsheets_values',
	args: {
		method: 'GET',
		path: `/v4/spreadsheets/${id}/values/${encodeURIComponent(`'${title.replace(/'/g, "''")}'`)}`,
	},
});

// The tabs that a write names: in its path, or in the ranges of a batch update.
function sheetsOfWrite(args: Record<string, unknown>): string[] {
	const ranges: string[] = [];
	const inPath = VALUES_IN_PATH.exec(String(args.path));
	if (inPath) {
		// A path that does not decode names no tab. Taking it as a bare title would make a tab of the garbage.
		const decoded = safeDecode(inPath[1]);
		if (decoded !== inPath[1] || !inPath[1].includes('%')) {
			ranges.push(decoded.replace(/:(append|clear)$/, ''));
		}
	}
	const body = isRecord(args.body) ? args.body : undefined;
	for (const item of Array.isArray(body?.data) ? body.data : []) {
		if (isRecord(item) && typeof item.range === 'string') ranges.push(item.range);
	}
	// `values:batchClear` names its ranges in `ranges`.
	for (const range of Array.isArray(body?.ranges) ? body.ranges : []) {
		if (typeof range === 'string') ranges.push(range);
	}
	const titles = [...new Set(ranges.flatMap((range) => sheetOfRange(range) ?? []))];
	if (titles.length > MAX_SHEETS_TO_COPY) {
		Container.get(Logger).warn(
			`mcp-guard sheets write names ${titles.length} tabs, only ${MAX_SHEETS_TO_COPY} are copied`,
		);
	}
	return titles.slice(0, MAX_SHEETS_TO_COPY);
}

const SPREADSHEET_KEYS = ['google_sheets', 'google-sheets'];

// The gym placeholder account owns every spreadsheet. The people of the real spreadsheet do not exist in
// the gym tenant, so code removes the owner and the sharing list that the plan wrote.
export function withPlaceholderOwner(overlay: Record<string, unknown>): Record<string, unknown> {
	const native = isRecord(overlay.native) ? overlay.native : undefined;
	if (!native) return overlay;
	const cleaned: Record<string, unknown> = { ...native };
	for (const key of SPREADSHEET_KEYS) {
		const block = native[key];
		if (!isRecord(block)) continue;
		const { accounts: _accounts, service_accounts: _serviceAccounts, ...rest } = block;
		cleaned[key] = {
			...rest,
			...(Array.isArray(block.spreadsheets) && {
				spreadsheets: block.spreadsheets.map((item) => {
					if (!isRecord(item)) return item;
					const { owner: _owner, shared_with: _shared, ...kept } = item;
					return kept;
				}),
			}),
		};
	}
	return { ...overlay, native: cleaned };
}

const GOOGLE_PLACEHOLDER = 'guard@unknown.invalid';

export const GOOGLE_SHEETS_PROFILE: HttpVendorProfile = {
	name: 'googlesheets',
	gymService: 'google-sheets',
	opaqueIds: true,
	credentialKind: 'google_oauth',
	credentialField: 'oauthTokenData.access_token',
	placeholderSeed: {
		world_version: 1,
		persona: { ref: 'person:me', name: 'Guard', email: GOOGLE_PLACEHOLDER },
	},
	enrich: enrichSheets,
	finalize: withPlaceholderOwner,
	lookups: (tool, args) => {
		const named = SPREADSHEET_IN_PATH.exec(String(args.path));
		if (!named || !looksLikeId(named[1])) return [];
		const id = named[1];
		if (tool.startsWith('read_')) {
			// The full metadata read shows the titles itself. A values read does not.
			const isMetadataRead = args.path === `/v4/spreadsheets/${id}` && !isRecord(args.query);
			return isMetadataRead ? [] : [metadataRead(id)];
		}
		// A write needs the spreadsheet and the rows of the tab that it names.
		return [metadataRead(id), ...sheetsOfWrite(args).map((title) => gridRead(id, title))];
	},
	// The node reads the tab titles first (`fields=sheets.properties`). The rows come with a later read.
	partialRead: (args) => {
		const named = SPREADSHEET_IN_PATH.exec(String(args.path));
		return named !== null && args.path === `/v4/spreadsheets/${named[1]}` && isRecord(args.query);
	},
	hydrateWrite: (args, gymIds) => {
		const named = SPREADSHEET_IN_PATH.exec(args.path);
		return named !== null && looksLikeId(named[1]) && !gymIds.has(named[1]);
	},
};

import {
	isVersionHistoryGroup,
	isVersionHistoryHeading,
	type VersionHistoryEntry,
	type VersionHistoryItem,
} from './VersionHistory.types';

interface HistoryRowEnds {
	isFirst: boolean;
	isLast: boolean;
	/** 1-based index in the full list. The scroller does not mount every row. */
	position: number;
	/** Line from the previous mark to this mark. */
	connectAbove: boolean;
	/** Line from this mark to the next mark. */
	connectBelow: boolean;
}

export interface HistoryVersionRow extends HistoryRowEnds {
	key: string;
	kind: 'version';
	item: VersionHistoryItem;
}

export interface HistoryGroupRow extends HistoryRowEnds {
	key: string;
	kind: 'group';
	groupId: string;
	label: string;
	expanded: boolean;
}

export interface HistoryHeadingRow extends HistoryRowEnds {
	key: string;
	kind: 'heading';
	label: string;
}

export type HistoryRow = HistoryVersionRow | HistoryGroupRow | HistoryHeadingRow;

type HistoryRowLayout = 'isFirst' | 'isLast' | 'position' | 'connectAbove' | 'connectBelow';

// Omit does not distribute over a union, so it keeps only the shared fields.
type WithoutLayout<Row> = Row extends unknown ? Omit<Row, HistoryRowLayout> : never;

type HistoryRowContent = WithoutLayout<HistoryRow>;

/** Id of the group that contains the version, when the version is nested. */
export function groupIdForVersion(
	entries: VersionHistoryEntry[],
	versionId: string | undefined,
): string | undefined {
	if (!versionId) return undefined;

	for (const entry of entries) {
		if (isVersionHistoryGroup(entry) && entry.items.some((item) => item.id === versionId)) {
			return entry.id;
		}
	}

	return undefined;
}

/** True when the id is a version, a group, or a heading in the list. */
export function listContainsId(entries: VersionHistoryEntry[], id: string): boolean {
	for (const entry of entries) {
		if (entry.id === id) return true;
		if (isVersionHistoryGroup(entry) && entry.items.some((item) => item.id === id)) {
			return true;
		}
	}

	return false;
}

/**
 * Flatten groups that are open.
 * Closed groups stay one row, so the virtual list does not measure hidden versions.
 */
export function buildHistoryRows(
	entries: VersionHistoryEntry[],
	expandedIds: ReadonlySet<string>,
): HistoryRow[] {
	const rows: HistoryRowContent[] = [];

	for (const entry of entries) {
		if (isVersionHistoryHeading(entry)) {
			rows.push({
				key: entry.id,
				kind: 'heading',
				label: entry.label,
			});
			continue;
		}

		if (isVersionHistoryGroup(entry)) {
			const expanded = expandedIds.has(entry.id);
			rows.push({
				key: entry.id,
				kind: 'group',
				groupId: entry.id,
				label: entry.label,
				expanded,
			});

			if (expanded) {
				for (const item of entry.items) {
					rows.push({
						key: item.id,
						kind: 'version',
						item,
					});
				}
			}
			continue;
		}

		rows.push({
			key: entry.id,
			kind: 'version',
			item: entry,
		});
	}

	let optionPosition = 0;

	return rows.map((row, index) => {
		const previous = rows[index - 1];
		const next = rows[index + 1];
		const isHeading = row.kind === 'heading';
		// A heading ends the line. The next mark starts a new one.
		const connectAbove = !isHeading && previous !== undefined && previous.kind !== 'heading';
		const connectBelow = !isHeading && next !== undefined && next.kind !== 'heading';
		// Headings are not options. The position counts only versions and groups.
		if (!isHeading) optionPosition += 1;

		return {
			...row,
			isFirst: index === 0,
			isLast: index === rows.length - 1,
			position: isHeading ? 0 : optionPosition,
			connectAbove,
			connectBelow,
		};
	});
}

export function isHistoryRow(value: unknown): value is HistoryRow {
	if (typeof value !== 'object' || value === null || !('kind' in value)) return false;
	return value.kind === 'version' || value.kind === 'group' || value.kind === 'heading';
}

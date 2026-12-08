export const CAPABILITY_ROW_ORDER = ['tools', 'workflows', 'agents', 'connectors'] as const;
export type CapabilityRowKind = (typeof CAPABILITY_ROW_ORDER)[number];

/** Puts rows with items first and keeps the base order within each group. */
export function orderCapabilityRows(
	rows: readonly CapabilityRowKind[],
	counts: Partial<Record<CapabilityRowKind, number>>,
): CapabilityRowKind[] {
	const populated: CapabilityRowKind[] = [];
	const empty: CapabilityRowKind[] = [];
	for (const row of rows) {
		if ((counts[row] ?? 0) > 0) populated.push(row);
		else empty.push(row);
	}
	return [...populated, ...empty];
}

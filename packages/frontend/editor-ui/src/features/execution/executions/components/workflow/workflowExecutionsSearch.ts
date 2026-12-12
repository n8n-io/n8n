import { DateTime, Info } from 'luxon';
import type { ExecutionStatus } from 'n8n-workflow';

import type { WorkflowExecutionsListFilter } from '@/features/execution/executions/composables/useWorkflowExecutionsList';

const MONTH_NAMES = Info.months('long', { locale: 'en' }).map((name) => name.toLowerCase());
const MIN_MONTH_PREFIX_LENGTH = 3;
const LEAP_YEAR_CYCLE = 4;

type SearchDateRange = { start: DateTime; end: DateTime };

export type SearchDateKeywords = { today: string; yesterday: string };

export type StatusSearchOption = { statuses: ExecutionStatus[]; terms: string[] };

export type ExecutionsSearchOptions = {
	statusOptions: StatusSearchOption[];
	dateKeywords: SearchDateKeywords;
	now?: DateTime;
};

function tokenize(query: string): string[] {
	return query.trim().toLowerCase().replace(/,/g, ' ').split(/\s+/).filter(Boolean);
}

function parseMonth(token: string): number | undefined {
	if (token.length < MIN_MONTH_PREFIX_LENGTH) return undefined;
	const index = MONTH_NAMES.findIndex((name) => name.startsWith(token));
	return index >= 0 ? index + 1 : undefined;
}

function parseDay(token: string): number | undefined {
	return /^\d{1,2}$/.test(token) ? Number(token) : undefined;
}

function parseYear(token: string): number | undefined {
	return /^\d{4}$/.test(token) ? Number(token) : undefined;
}

function rangeOf(date: DateTime, unit: 'day' | 'month'): SearchDateRange | undefined {
	if (!date.isValid) return undefined;
	return { start: date.startOf(unit), end: date.endOf(unit) };
}

function latestRangeUpTo(
	now: DateTime,
	month: number,
	unit: 'day' | 'month',
	day = 1,
): SearchDateRange | undefined {
	for (let yearsBack = 0; yearsBack <= LEAP_YEAR_CYCLE; yearsBack++) {
		const date = DateTime.local(now.year - yearsBack, month, day);
		if (date.isValid && date.startOf(unit) <= now) return rangeOf(date, unit);
	}
	return undefined;
}

function parseMonthAndDay(
	monthToken: string,
	dayToken: string,
): { month: number; day: number } | undefined {
	const month = parseMonth(monthToken);
	const day = parseDay(dayToken);
	return month !== undefined && day !== undefined ? { month, day } : undefined;
}

function parseSearchDateRange(
	query: string,
	keywords: SearchDateKeywords,
	now = DateTime.now(),
): SearchDateRange | undefined {
	const text = query.trim().toLowerCase();
	if (!text) return undefined;

	if (text === keywords.today.toLowerCase()) return rangeOf(now, 'day');
	if (text === keywords.yesterday.toLowerCase()) return rangeOf(now.minus({ days: 1 }), 'day');

	const iso = DateTime.fromFormat(text, 'yyyy-MM-dd');
	if (iso.isValid) return rangeOf(iso, 'day');

	const tokens = tokenize(text);

	if (tokens.length === 1) {
		const month = parseMonth(tokens[0]);
		return month === undefined ? undefined : latestRangeUpTo(now, month, 'month');
	}

	if (tokens.length === 2) {
		const month = parseMonth(tokens[0]);
		const year = parseYear(tokens[1]);
		if (month !== undefined && year !== undefined) {
			return rangeOf(DateTime.local(year, month, 1), 'month');
		}

		const monthAndDay =
			parseMonthAndDay(tokens[0], tokens[1]) ?? parseMonthAndDay(tokens[1], tokens[0]);
		return monthAndDay && latestRangeUpTo(now, monthAndDay.month, 'day', monthAndDay.day);
	}

	if (tokens.length === 3) {
		const year = parseYear(tokens[2]);
		const monthAndDay =
			parseMonthAndDay(tokens[0], tokens[1]) ?? parseMonthAndDay(tokens[1], tokens[0]);
		if (year === undefined || !monthAndDay) return undefined;
		return rangeOf(DateTime.local(year, monthAndDay.month, monthAndDay.day), 'day');
	}

	return undefined;
}

function isDateToken(token: string, keywords: SearchDateKeywords): boolean {
	return (
		/^\d/.test(token) ||
		parseMonth(token) !== undefined ||
		token === keywords.today.toLowerCase() ||
		token === keywords.yesterday.toLowerCase()
	);
}

function matchStatuses(token: string, statusOptions: StatusSearchOption[]): ExecutionStatus[] {
	return statusOptions
		.filter(({ terms }) => terms.some((term) => term.toLowerCase().includes(token)))
		.flatMap(({ statuses }) => statuses);
}

export function parseExecutionsSearch(
	query: string,
	{ statusOptions, dateKeywords, now = DateTime.now() }: ExecutionsSearchOptions,
): WorkflowExecutionsListFilter | undefined {
	const statuses = new Set<ExecutionStatus>();
	const dateTokens: string[] = [];

	for (const token of tokenize(query)) {
		if (isDateToken(token, dateKeywords)) {
			dateTokens.push(token);
			continue;
		}

		const matched = matchStatuses(token, statusOptions);
		if (!matched.length) return undefined;
		matched.forEach((status) => statuses.add(status));
	}

	const range = dateTokens.length
		? parseSearchDateRange(dateTokens.join(' '), dateKeywords, now)
		: undefined;
	if (dateTokens.length && !range) return undefined;

	return {
		...(statuses.size ? { status: [...statuses] } : {}),
		...(range
			? {
					startedAfter: range.start.toISO() ?? undefined,
					startedBefore: range.end.toISO() ?? undefined,
				}
			: {}),
	};
}

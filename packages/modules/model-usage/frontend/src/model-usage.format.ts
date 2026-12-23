const countFormat = new Intl.NumberFormat();
const compactFormat = new Intl.NumberFormat(undefined, {
	notation: 'compact',
	maximumFractionDigits: 1,
});
// One call can cost a fraction of a cent, so small amounts keep up to four decimals.
const smallUsdFormat = new Intl.NumberFormat(undefined, {
	style: 'currency',
	currency: 'USD',
	minimumFractionDigits: 2,
	maximumFractionDigits: 4,
});
const usdFormat = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });
// A 24-hour time with a leading zero, such as `04:19`, for a technical audience.
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
	dateStyle: 'medium',
	timeStyle: 'short',
	hourCycle: 'h23',
});

export function formatCount(value: number): string {
	return countFormat.format(value);
}

/** Token counts get large, so the cards show them short, such as `1.2M`. */
export function formatCompact(value: number): string {
	return compactFormat.format(value);
}

/** An estimated cost in US dollars. */
export function formatUsd(value: number): string {
	return (Math.abs(value) < 1 ? smallUsdFormat : usdFormat).format(value);
}

/** A time of a call, in the time zone of the browser. */
export function formatDateTime(isoDate: string): string {
	return dateTimeFormat.format(new Date(isoDate));
}

/** A duration in seconds, such as `1.5 s`. */
export function formatSeconds(milliseconds: number): string {
	return `${countFormat.format(Math.round(milliseconds / 100) / 10)} s`;
}

const utcDayFormat = new Intl.DateTimeFormat(undefined, {
	month: 'short',
	day: 'numeric',
	timeZone: 'UTC',
});

/** A UTC day, `YYYY-MM-DD`, as the server groups the calls. */
export function formatUtcDay(isoDay: string): string {
	return utcDayFormat.format(new Date(`${isoDay}T00:00:00Z`));
}

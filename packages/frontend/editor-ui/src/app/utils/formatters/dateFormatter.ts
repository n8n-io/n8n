import dateformat from 'dateformat';
import { i18n } from '@n8n/i18n';

export const convertToDisplayDateComponents = (
	fullDate: Date | string | number,
): { date: string; time: string } => {
	const mask = `d mmm${
		new Date(fullDate).getFullYear() === new Date().getFullYear() ? '' : ', yyyy'
	}#HH:MM:ss`;
	const formattedDate = dateformat(fullDate, mask);
	const [date, time] = formattedDate.split('#');
	return { date, time };
};

function formatShortTimeZone(date: Date): string {
	try {
		return (
			new Intl.DateTimeFormat(i18n.locale, { timeZoneName: 'short' })
				.formatToParts(date.getTime())
				.find((part) => part.type === 'timeZoneName')?.value ?? ''
		);
	} catch {
		return (
			new Intl.DateTimeFormat('en', { timeZoneName: 'short' })
				.formatToParts(date.getTime())
				.find((part) => part.type === 'timeZoneName')?.value ?? ''
		);
	}
}

export function convertToDisplayDate(
	fullDate: Date | string | number,
	options?: { includeTimeZone?: boolean },
): {
	date: string;
	time: string;
} {
	const parsedDate =
		typeof fullDate === 'number' || fullDate instanceof Date
			? new Date(fullDate)
			: fullDate
				? new Date(fullDate)
				: new Date();
	const mask = `mmm d${
		parsedDate.getFullYear() === new Date().getFullYear() ? '' : ', yyyy'
	}#HH:MM:ss`;
	const formattedDate = dateformat(parsedDate, mask);
	const [date, time] = formattedDate.split('#');
	if (options?.includeTimeZone && !Number.isNaN(parsedDate.getTime())) {
		const timeZone = formatShortTimeZone(parsedDate);
		return { date, time: timeZone ? `${time} ${timeZone}` : time };
	}
	return { date, time };
}

export const toDayMonth = (fullDate: Date | string) => dateformat(fullDate, 'd mmm');

export const toTime = (fullDate: Date | string, includeMillis: boolean = false) =>
	dateformat(fullDate, includeMillis ? 'HH:MM:ss.l' : 'HH:MM:ss');

const startOfDay = (date: Date) =>
	new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

export const formatTimeAgo = (fullDate: Date | string): string => {
	const now = new Date();
	const date = new Date(fullDate);
	// Count calendar days, not 24h windows: yesterday evening is "Yesterday" this
	// morning. Rounding absorbs the 23h/25h days around a DST change.
	const diffInDays = Math.round((startOfDay(now) - startOfDay(date)) / (1000 * 60 * 60 * 24));

	if (diffInDays === 0) {
		return i18n.baseText('userActivity.today');
	} else if (diffInDays === 1) {
		return i18n.baseText('userActivity.yesterday');
	} else if (diffInDays >= 2 && diffInDays <= 6) {
		return dateformat(date, 'dddd');
	} else if (diffInDays >= 7 && diffInDays <= 13) {
		return i18n.baseText('userActivity.lastTime', {
			interpolate: { time: dateformat(date, 'dddd') },
		});
	} else if (diffInDays >= 14 && diffInDays <= 30) {
		return i18n.baseText('userActivity.daysAgo', { interpolate: { count: diffInDays.toString() } });
	} else {
		return dateformat(date, 'mmmm d, yyyy');
	}
};

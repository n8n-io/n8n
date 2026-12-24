import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { useI18n, type I18nClass } from '@n8n/i18n';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

interface RelativeI18n {
	justNow: string;
	secondsAgo: (n: number) => string;
	minutesAgo: (n: number) => string;
	hoursAgo: (n: number) => string;
	yesterday: string;
}

/**
 * Returns a short, recognisable description of when something happened:
 *
 *   - within 5s   → "just now"
 *   - within 1m   → "Ns ago"
 *   - within 1h   → "Nm ago"
 *   - within 24h  → "Nh ago"
 *   - calendar day = previous local day → "Yesterday"
 *   - older       → short locale date, e.g. "Oct 3" / "3 Oct"
 *
 * The shared `app/components/TimeAgo.vue` (timeago.js-based) also exists, but
 * it walks the full seconds→years ladder with no "Yesterday" step and never
 * falls back to an absolute date — wrong shape for a chat-history list where
 * old sessions should drop to a date so the dropdown stays scannable.
 */
export function formatRelativeTimestamp(
	date: Date | string | number,
	i18n: RelativeI18n,
	now: Date = new Date(),
): string {
	const past = date instanceof Date ? date : new Date(date);
	const diff = now.getTime() - past.getTime();

	// Future timestamps are unusual here — clamp to "just now" rather than
	// rendering a confusing "in 3 hours" label.
	if (diff < 5 * SECOND) return i18n.justNow;
	if (diff < MINUTE) return i18n.secondsAgo(Math.floor(diff / SECOND));
	if (diff < HOUR) return i18n.minutesAgo(Math.floor(diff / MINUTE));

	// Hour granularity stays inside the same local calendar day. Once the
	// timestamp falls into a previous day, we switch to "Yesterday" or a date
	// — saying "20h ago" when a user expects "Yesterday" is jarring.
	if (isSameLocalDay(past, now)) return i18n.hoursAgo(Math.floor(diff / HOUR));
	if (isYesterdayLocal(past, now)) return i18n.yesterday;

	// Use the user's locale so dates render the way they expect (Oct 3 vs 3 Oct).
	return past.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function isSameLocalDay(a: Date, b: Date): boolean {
	return (
		a.getFullYear() === b.getFullYear() &&
		a.getMonth() === b.getMonth() &&
		a.getDate() === b.getDate()
	);
}

function isYesterdayLocal(past: Date, now: Date): boolean {
	const yesterday = new Date(now);
	yesterday.setDate(now.getDate() - 1);
	return isSameLocalDay(past, yesterday);
}

interface ChatDividerI18n {
	today: (time: string) => string;
	yesterday: (time: string) => string;
	date: (date: string, time: string) => string;
}

/**
 * Label for a ChatGPT-style timestamp divider above a chat message:
 *
 *   - same local day      → "Today at {time}"
 *   - previous local day  → "Yesterday at {time}"
 *   - older                → "{weekday}, {month} {day} at {time}"
 *
 * Time and date formatting are left to the viewer's locale (12h/24h, date order).
 */
export function formatChatDividerTimestamp(
	date: Date | string | number,
	i18n: ChatDividerI18n,
	now: Date = new Date(),
): string {
	const past = new Date(date);
	const time = past.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

	if (isSameLocalDay(past, now)) return i18n.today(time);
	if (isYesterdayLocal(past, now)) return i18n.yesterday(time);

	const dateLabel = past.toLocaleDateString(undefined, {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
	});
	return i18n.date(dateLabel, time);
}

export function useChatDividerTimestamp() {
	const i18n = useI18n();
	const strings: ChatDividerI18n = {
		today: (time) => i18n.baseText('agents.chat.timestamp.today', { interpolate: { time } }),
		yesterday: (time) =>
			i18n.baseText('agents.chat.timestamp.yesterday', { interpolate: { time } }),
		date: (date, time) =>
			i18n.baseText('agents.chat.timestamp.date', { interpolate: { date, time } }),
	};
	return (date: Date | string | number) => formatChatDividerTimestamp(date, strings);
}

export function useRelativeTimestamp() {
	const i18n = useI18n();
	const strings: RelativeI18n = {
		justNow: i18n.baseText('agents.relativeTime.justNow'),
		secondsAgo: (n) =>
			i18n.baseText('agents.relativeTime.secondsAgo', { interpolate: { count: String(n) } }),
		minutesAgo: (n) =>
			i18n.baseText('agents.relativeTime.minutesAgo', { interpolate: { count: String(n) } }),
		hoursAgo: (n) =>
			i18n.baseText('agents.relativeTime.hoursAgo', { interpolate: { count: String(n) } }),
		yesterday: i18n.baseText('agents.relativeTime.yesterday'),
	};
	return (date: Date | string | number) => formatRelativeTimestamp(date, strings);
}

export function formatWakeTimestamp(iso: string): string {
	const { date, time } = convertToDisplayDate(iso);
	return `${date} ${time.slice(0, 5)}`;
}

export function formatFutureDuration(diffMs: number): string {
	const totalSeconds = Math.max(1, Math.ceil(diffMs / SECOND));
	if (totalSeconds < 60) return `${totalSeconds}s`;

	const totalMinutes = Math.round(totalSeconds / 60);
	if (totalMinutes < 60) return `${totalMinutes}m`;

	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (hours < 12) {
		return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
	}

	const roundedHours = Math.round(totalMinutes / 60);
	if (roundedHours < 24) return `${roundedHours}h`;

	return `${Math.round(roundedHours / 24)}d`;
}

export function formatWakeupStatusLabel(
	iso: string,
	i18n: Pick<I18nClass, 'baseText'>,
	now: Date = new Date(),
	options?: { pending?: boolean; outcome?: 'fired' | 'scheduled' },
): string {
	const wakeAt = new Date(iso);
	if (Number.isNaN(wakeAt.getTime())) return '';
	const diffMs = wakeAt.getTime() - now.getTime();
	if (diffMs > 0 && options?.pending !== false) {
		return i18n.baseText('agentSessions.waiting.wakingUpIn', {
			interpolate: { duration: formatFutureDuration(diffMs) },
		});
	}
	if (options?.pending) {
		return i18n.baseText('agentSessions.waiting.wakingUpSoon');
	}
	if (options?.outcome === 'scheduled') {
		return i18n.baseText('agentSessions.waiting.scheduledFor', {
			interpolate: { time: formatWakeTimestamp(iso) },
		});
	}
	return i18n.baseText('agentSessions.waiting.wokeUpAt', {
		interpolate: { time: formatWakeTimestamp(iso) },
	});
}

import { t } from '@/i18n';

const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
	dateStyle: 'medium',
	timeStyle: 'short',
});

export function formatDateTime(value: string | null | undefined): string {
	if (!value) return t('generic.never');
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? value : dateTimeFormat.format(date);
}

export function formatDuration(ms: number): string {
	return ms < 1000
		? t('format.ms', { value: ms })
		: t('format.seconds', { value: (ms / 1000).toFixed(1) });
}

/** The server can return the MCP URL as a path. Agents need an absolute URL. */
export function absoluteUrl(url: string): string {
	return url.startsWith('/') ? `${window.location.origin}${url}` : url;
}

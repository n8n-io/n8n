import type { ProviderDefinition } from '../../core/provider';

/**
 * Google Calendar: the calendar list, calendars and events of the n8n Google Calendar node, and
 * the token refresh of its Google sign-in. Each tenant starts with the primary calendar of its
 * account.
 */
export const googleCalendarProvider: ProviderDefinition = {
	id: 'google-calendar',
	title: 'Google Calendar',
	version: 1,
	services: [
		{
			slug: 'google-calendar',
			hosts: ['www.googleapis.com', 'oauth2.googleapis.com', 'accounts.google.com'],
			auth: { header: 'authorization', prefix: 'Bearer ' },
		},
	],
	storeNamespaces: ['gcal'],
	n8n: {
		nodeTypes: {
			'n8n-nodes-base.googleCalendar': 'google-calendar',
			'n8n-nodes-base.googleCalendarTool': 'google-calendar',
		},
		credentialTypes: { googleCalendarOAuth2Api: { service: 'google-calendar' } },
	},
	async load() {
		// Loaded on the first use, so a Gym that serves no Calendar call never loads the code.
		const { googleCalendar } = await import('./service.js');
		return { 'google-calendar': googleCalendar };
	},
};

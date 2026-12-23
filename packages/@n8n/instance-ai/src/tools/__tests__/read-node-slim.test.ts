import {
	SLIM_TEXT_MAX_CHARS,
	checkListOnly,
	listSlackMessage,
	slimCalendarEvent,
	slimItemFor,
	slimSlackMessage,
} from '../read-node-slim';

const SLACK = 'n8n-nodes-base.slack';

const rawMessage = {
	type: 'message',
	ts: '1797331122.287599',
	thread_ts: '1797331122.287599',
	user: 'U123',
	client_msg_id: 'abc-123',
	team: 'T1',
	text: 'Can you map the new form fields?',
	blocks: [
		{
			type: 'rich_text',
			block_id: 'x',
			elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'Can you map' }] }],
		},
	],
	reply_count: 4,
	reply_users_count: 2,
	reply_users: ['U123', 'U456'],
	latest_reply: '1797331999.000100',
	edited: { user: 'U123', ts: '1797331200.000000' },
	files: [
		{
			id: 'F1',
			name: 'mapping.csv',
			title: 'Mapping',
			filetype: 'csv',
			url_private: 'https://files.slack.com/secret-link',
			thumb_360: 'https://files.slack.com/thumb',
		},
	],
	reactions: [{ name: 'eyes', users: ['U456'], count: 1 }],
};

describe('slimSlackMessage', () => {
	it('keeps who, when, thread, text and counts, and drops blocks, URLs and ids', () => {
		expect(slimSlackMessage(rawMessage)).toEqual({
			ts: '1797331122.287599',
			thread_ts: '1797331122.287599',
			user: 'U123',
			text: 'Can you map the new form fields?',
			reply_count: 4,
			reply_users_count: 2,
			latest_reply: '1797331999.000100',
			edited_ts: '1797331200.000000',
			files: [{ name: 'mapping.csv', title: 'Mapping', filetype: 'csv' }],
			reactions: [{ name: 'eyes', count: 1 }],
		});
	});

	it('is much smaller than the raw message', () => {
		const slim = JSON.stringify(slimSlackMessage(rawMessage)).length;
		expect(slim).toBeLessThan(JSON.stringify(rawMessage).length / 2);
	});

	it('keeps the maker fields of a bot post and reads its text from blocks and attachments', () => {
		const slim = slimSlackMessage({
			ts: '1.0',
			subtype: 'bot_message',
			bot_id: 'B1',
			app_id: 'A1',
			bot_profile: { name: 'Linear', icons: { image_36: 'https://x' }, id: 'B1' },
			text: '',
			blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Project update: on track' } }],
			attachments: [{ title: 'Growth project', fallback: 'Status changed', color: '#fff' }],
		});

		expect(slim).toEqual({
			ts: '1.0',
			subtype: 'bot_message',
			bot_id: 'B1',
			bot_name: 'Linear',
			app_id: 'A1',
			text: 'Project update: on track',
			attachments: [{ title: 'Growth project', text: 'Status changed' }],
		});
	});

	it('shortens long text and says so', () => {
		const slim = slimSlackMessage({ ts: '1.0', user: 'U1', text: 'a'.repeat(9_000) });
		expect(slim.text).toEqual(
			`${'a'.repeat(SLIM_TEXT_MAX_CHARS)} [shortened: 9000 characters in all]`,
		);
	});

	it('keeps the channel and permalink of a search result', () => {
		const slim = slimSlackMessage({
			ts: '1.0',
			user: 'U1',
			text: 'hi',
			channel: { id: 'C1', name: 'team-growth', is_private: false },
			permalink: 'https://n8n.slack.com/archives/C1/p1',
		});
		expect(slim).toMatchObject({
			channel: { id: 'C1', name: 'team-growth' },
			permalink: 'https://n8n.slack.com/archives/C1/p1',
		});
	});
});

describe('slimItemFor', () => {
	it.each([
		{ resource: 'channel', operation: 'history' },
		{ resource: 'channel', operation: 'replies' },
		{ resource: 'message', operation: 'search' },
	])('slims Slack message reads %j', (parameters) => {
		expect(slimItemFor(SLACK, parameters)).toBe(slimSlackMessage);
	});

	it('keeps other reads whole', () => {
		expect(slimItemFor(SLACK, { resource: 'channel', operation: 'get' })).toBeUndefined();
		expect(slimItemFor(SLACK, { resource: 'user', operation: 'getAll' })).toBeUndefined();
		expect(
			slimItemFor('n8n-nodes-base.gmail', { resource: 'thread', operation: 'getAll' }),
		).toBeUndefined();
	});
});

describe('listOnly', () => {
	it('keeps only what counting needs, without text', () => {
		expect(listSlackMessage(rawMessage)).toEqual({
			ts: '1797331122.287599',
			thread_ts: '1797331122.287599',
			reply_count: 4,
			user: 'U123',
		});
		expect(
			listSlackMessage({ ts: '1.0', bot_id: 'B1', subtype: 'bot_message', text: 'x' }),
		).toEqual({ ts: '1.0', bot_id: 'B1', subtype: 'bot_message' });
	});

	it('is chosen for Slack channel history with listOnly', () => {
		expect(slimItemFor(SLACK, { resource: 'channel', operation: 'history' }, true)).toBe(
			listSlackMessage,
		);
	});

	it('keeps the channel of a search result, to count messages per channel', () => {
		expect(
			listSlackMessage({
				ts: '2.0',
				user: 'U123',
				text: 'my message',
				permalink: 'https://example.slack.com/archives/C1/p2',
				channel: { id: 'C1', name: 'team-growth', is_private: false },
			}),
		).toEqual({ ts: '2.0', user: 'U123', channel: { id: 'C1', name: 'team-growth' } });
		expect(slimItemFor(SLACK, { resource: 'message', operation: 'search' }, true)).toBe(
			listSlackMessage,
		);
	});

	it('applies only to Slack channel history and message search', () => {
		expect(checkListOnly(SLACK, { resource: 'channel', operation: 'history' })).toBeUndefined();
		expect(checkListOnly(SLACK, { resource: 'message', operation: 'search' })).toBeUndefined();
		expect(checkListOnly(SLACK, { resource: 'channel', operation: 'replies' })).toEqual(
			expect.any(String),
		);
		expect(
			checkListOnly('n8n-nodes-base.gmail', { resource: 'thread', operation: 'getAll' }),
		).toEqual(expect.any(String));
	});
});

describe('slimCalendarEvent', () => {
	const rawEvent = {
		kind: 'calendar#event',
		etag: '"123"',
		id: 'evt1_20261210T140000Z',
		status: 'confirmed',
		htmlLink: 'https://www.google.com/calendar/event?eid=abc',
		summary: 'CD session',
		description: 'Agenda: '.concat('x'.repeat(3_000)),
		creator: { email: 'someone@example.com' },
		organizer: { email: 'me@example.com', self: true },
		start: { dateTime: '2026-12-10T15:00:00+01:00', timeZone: 'Europe/Berlin' },
		end: { dateTime: '2026-12-10T16:00:00+01:00', timeZone: 'Europe/Berlin' },
		recurringEventId: 'evt1',
		eventType: 'default',
		attendees: [
			{ email: 'me@example.com', self: true, responseStatus: 'accepted' },
			{ email: 'a@example.com', responseStatus: 'needsAction' },
			{ email: 'b@example.com', responseStatus: 'accepted' },
		],
		conferenceData: { entryPoints: [{ uri: 'https://meet.google.com/abc' }] },
		hangoutLink: 'https://meet.google.com/abc',
		attachments: [
			{
				title: 'Notes by Gemini',
				fileUrl: 'https://docs.google.com/x',
				mimeType: 'application/vnd.google-apps.document',
			},
		],
		reminders: { useDefault: true },
	};

	it('keeps what, when, series, organiser and attendee count, never emails or links', () => {
		const slim = slimCalendarEvent(rawEvent);
		expect(slim).toMatchObject({
			id: 'evt1_20261210T140000Z',
			summary: 'CD session',
			start: '2026-12-10T15:00:00+01:00',
			end: '2026-12-10T16:00:00+01:00',
			recurringEventId: 'evt1',
			eventType: 'default',
			status: 'confirmed',
			organizer: 'you',
			attendees_count: 3,
			your_response: 'accepted',
			attachments: [{ title: 'Notes by Gemini', mimeType: 'application/vnd.google-apps.document' }],
		});
		const serialized = JSON.stringify(slim);
		expect(serialized).not.toContain('@example.com');
		expect(serialized).not.toContain('https://');
		expect(String(slim.description)).toContain('[shortened:');
	});

	it('reads an all-day event and an organiser by name', () => {
		expect(
			slimCalendarEvent({
				id: 'e2',
				summary: 'Offsite',
				start: { date: '2026-12-11' },
				end: { date: '2026-12-12' },
				organizer: { email: 'x@example.com', displayName: 'Growth team' },
			}),
		).toEqual({
			id: 'e2',
			summary: 'Offsite',
			start: '2026-12-11',
			end: '2026-12-12',
			organizer: 'Growth team',
		});
	});

	it('is chosen for calendar event reads only', () => {
		const calendar = 'n8n-nodes-base.googleCalendar';
		expect(slimItemFor(calendar, { resource: 'event', operation: 'getAll' })).toBe(
			slimCalendarEvent,
		);
		expect(slimItemFor(calendar, { resource: 'event', operation: 'get' })).toBe(slimCalendarEvent);
		expect(
			slimItemFor(calendar, { resource: 'calendar', operation: 'availability' }),
		).toBeUndefined();
	});
});

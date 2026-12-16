import { DateTime } from 'luxon';
import moment from 'moment-timezone';
import type { INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import {
	createMessage,
	makeRecipient,
	prepareAllDayRange,
	prepareContactFields,
	prepareFilterString,
	simplifyOutputMessages,
	validateMailbox,
} from '../../../v2/helpers/utils';

describe('Test MicrosoftOutlookV2, makeRecipient', () => {
	it('should create recipient object', () => {
		const replyTo = 'test1@mail.com, test2@mail.com';
		const result = replyTo.split(',').map((recipient: string) => {
			return makeRecipient(recipient.trim());
		});

		expect(result).toEqual([
			{
				emailAddress: {
					address: 'test1@mail.com',
				},
			},
			{
				emailAddress: {
					address: 'test2@mail.com',
				},
			},
		]);
	});
});

describe('Test MicrosoftOutlookV2, prepareContactFields', () => {
	it('should create contact object', () => {
		const fields = {
			assistantName: 'Assistant',
			birthday: '2023-07-31T21:00:00.000Z',
			businessAddress: {
				values: {
					city: 'City',
					countryOrRegion: 'Country',
					postalCode: '777777',
					state: 'State',
					street: 'Street',
				},
			},
			businessHomePage: 'page.com',
			categories: 'cat1,cat2',
			companyName: 'Company',
		};
		const result = {
			assistantName: 'Assistant',
			birthday: '2023-07-31T21:00:00.000Z',
			businessAddress: {
				city: 'City',
				countryOrRegion: 'Country',
				postalCode: '777777',
				state: 'State',
				street: 'Street',
			},
			businessHomePage: 'page.com',
			categories: ['cat1', 'cat2'],
			companyName: 'Company',
		};

		const data = prepareContactFields(fields);

		expect(data).toEqual(result);
	});
});

describe('Test MicrosoftOutlookV2, prepareFilterString', () => {
	it('should create filter string with a single folder to include', () => {
		const filters = {
			filterBy: 'filters',
			filters: {
				custom: 'isRead eq false',
				hasAttachments: true,
				foldersToExclude: ['AAAxBBB...='],
				foldersToInclude: ['DDDxCCC...='],
				readStatus: 'unread',
				receivedAfter: '2023-07-31T21:00:00.000Z',
				receivedBefore: '2023-08-14T21:00:00.000Z',
				sender: 'test@mail.com',
			},
		};
		const result =
			"(parentFolderId eq 'DDDxCCC...=') and parentFolderId ne 'AAAxBBB...=' and (from/emailAddress/address eq 'test@mail.com' or from/emailAddress/name eq 'test@mail.com') and hasAttachments eq true and isRead eq false and receivedDateTime ge 2023-07-31T21:00:00.000Z and receivedDateTime le 2023-08-14T21:00:00.000Z and isRead eq false";

		const data = prepareFilterString(filters);

		expect(data).toEqual(result);
	});

	it('should keep a quote in the sender inside its literal', () => {
		const filters = { filterBy: 'filters', filters: { sender: "o'brien@mail.com" } };

		expect(prepareFilterString(filters)).toEqual(
			"(from/emailAddress/address eq 'o''brien@mail.com' or from/emailAddress/name eq 'o''brien@mail.com')",
		);
	});

	it('should keep a quote in a folder id inside its literal', () => {
		const filters = {
			filterBy: 'filters',
			filters: { foldersToInclude: ["a'b"], foldersToExclude: ["c'd"] },
		};

		expect(prepareFilterString(filters)).toEqual(
			"(parentFolderId eq 'a''b') and parentFolderId ne 'c''d'",
		);
	});

	it.each(['receivedAfter', 'receivedBefore'])('rejects a %s that is not a date', (field) => {
		const filters = {
			filterBy: 'filters',
			filters: { [field]: "2023-07-31T21:00:00.000Z or contains(subject,'x')" },
		};

		expect(() => prepareFilterString(filters)).toThrow(UserError);
	});

	it('sends a received date in the exact form it was given', () => {
		const filters = {
			filterBy: 'filters',
			filters: {
				receivedAfter: '2023-07-31T21:00:00.000Z',
				receivedBefore: '2023-08-14T21:00:00Z',
			},
		};

		expect(prepareFilterString(filters)).toEqual(
			'receivedDateTime ge 2023-07-31T21:00:00.000Z and receivedDateTime le 2023-08-14T21:00:00Z',
		);
	});

	it('accepts a received date given as milliseconds since the epoch', () => {
		const filters = { filterBy: 'filters', filters: { receivedAfter: 1690837200000 } };

		expect(prepareFilterString(filters)).toEqual('receivedDateTime ge 2023-07-31T21:00:00.000Z');
	});

	it.each([
		[true, 'hasAttachments eq true'],
		['true', 'hasAttachments eq true'],
		['True', 'hasAttachments eq true'],
		['false', 'hasAttachments eq false'],
		['False', 'hasAttachments eq false'],
	])('reduces a hasAttachments of %j to %j', (hasAttachments, expected) => {
		const filters = { filterBy: 'filters', filters: { hasAttachments } };

		expect(prepareFilterString(filters)).toEqual(expected);
	});

	it.each([['no'], ['0'], [1], ['true and isRead eq false']])(
		'rejects a hasAttachments of %j',
		(hasAttachments) => {
			const filters = { filterBy: 'filters', filters: { hasAttachments } };

			expect(() => prepareFilterString(filters)).toThrow(UserError);
		},
	);

	it('sends no clause when hasAttachments is not set', () => {
		const filters = { filterBy: 'filters', filters: { hasAttachments: false } };

		expect(prepareFilterString(filters)).toBeUndefined();
	});

	it('should wrap multiple folders to include in parentheses to ensure correct operator precedence', () => {
		const filters = {
			filterBy: 'filters',
			filters: {
				foldersToInclude: ['FolderA...=', 'FolderB...='],
			},
		};
		const result = "(parentFolderId eq 'FolderA...=' or parentFolderId eq 'FolderB...=')";

		const data = prepareFilterString(filters);

		expect(data).toEqual(result);
	});
});

describe('Test MicrosoftOutlookV2, simplifyOutputMessages', () => {
	it('should create recipient object', () => {
		const responseData = {
			'@odata.context':
				"https://graph.microsoft.com/v1.0/$metadata#users('')/messages(id,conversationId,subject,bodyPreview,from,toRecipients,categories,hasAttachments)/$entity",
			'@odata.etag': 'W/"CQAAABYAAABZf4De/LkrSqpPI8eyjUmAAAFSpKec"',
			id: 'AAAxBBBxCCC...=',
			categories: [],
			hasAttachments: false,
			subject: 'My draft',
			bodyPreview:
				'test\r\n________________________________\r\nFrom: Me\r\nSent: Tuesday, August 29, 2023 7:33:28 AM\r\nTo: from@mail.com <from@mail.com>\r\nSubject: My draft\r\n\r\nthis is a draft',
			conversationId: 'AAAQQQMMM..=',
			from: {
				emailAddress: {
					name: 'Me',
					address: 'test@mail.com',
				},
			},
			toRecipients: [
				{
					emailAddress: {
						name: 'Me',
						address: 'test@mail.com',
					},
				},
			],
		};
		const result = [
			{
				id: 'AAAxBBBxCCC...=',
				conversationId: 'AAAQQQMMM..=',
				subject: 'My draft',
				bodyPreview:
					'test\r\n________________________________\r\nFrom: Me\r\nSent: Tuesday, August 29, 2023 7:33:28 AM\r\nTo: from@mail.com <from@mail.com>\r\nSubject: My draft\r\n\r\nthis is a draft',
				from: 'test@mail.com',
				to: ['test@mail.com'],
				categories: [],
				hasAttachments: false,
			},
		];

		const data = simplifyOutputMessages([responseData]);

		expect(data).toEqual(result);
	});
});

describe('Test MicrosoftOutlookV2, createMessage', () => {
	it('should create message object', () => {
		const fields = {
			bodyContent: 'Test message',
			bodyContentType: 'Text',
			bccRecipients: 'test1@mail.com, test2@mail.com',
			categories: ['cat1', 'cat2', 'cat3'],
			ccRecipients: 'test3@mail.com',
			internetMessageHeaders: [
				{
					name: 'customHeader',
					value: 'customValue',
				},
				{
					name: 'customHeader2',
					value: 'customValue2',
				},
			],
			from: 'me@mail.com',
			importance: 'Normal',
			isReadReceiptRequested: true,
			replyTo: 'test4@mail.com',
			subject: 'Test Subject',
			toRecipients: 'to@mail.com',
		};

		const result = {
			body: {
				content: 'Test message',
				contentType: 'Text',
			},
			bccRecipients: [
				{
					emailAddress: {
						address: 'test1@mail.com',
					},
				},
				{
					emailAddress: {
						address: 'test2@mail.com',
					},
				},
			],
			categories: ['cat1', 'cat2', 'cat3'],
			ccRecipients: [
				{
					emailAddress: {
						address: 'test3@mail.com',
					},
				},
			],
			internetMessageHeaders: [
				{
					name: 'customHeader',
					value: 'customValue',
				},
				{
					name: 'customHeader2',
					value: 'customValue2',
				},
			],
			from: {
				emailAddress: {
					address: 'me@mail.com',
				},
			},
			importance: 'Normal',
			isReadReceiptRequested: true,
			replyTo: [
				{
					emailAddress: {
						address: 'test4@mail.com',
					},
				},
			],
			subject: 'Test Subject',
			toRecipients: [
				{
					emailAddress: {
						address: 'to@mail.com',
					},
				},
			],
		};

		const message = createMessage(fields);

		expect(message).toEqual(result);
	});
});

describe('Test MicrosoftOutlookV2, validateMailbox', () => {
	const node: INode = {
		id: 'test-node',
		name: 'Microsoft Outlook',
		type: 'n8n-nodes-base.microsoftOutlook',
		typeVersion: 2,
		position: [0, 0],
		parameters: {},
	};

	it('should accept a user GUID', () => {
		expect(() => validateMailbox('11111111-1111-1111-1111-111111111111', node)).not.toThrow();
	});

	it('should accept a UPN', () => {
		expect(() => validateMailbox('jane@contoso.com', node)).not.toThrow();
	});

	it('should accept a UPN containing "+" (sub-addressing)', () => {
		expect(() => validateMailbox('jane+test@contoso.com', node)).not.toThrow();
	});

	it("should accept a UPN containing an apostrophe (e.g. o'connor)", () => {
		expect(() => validateMailbox("o'connor@contoso.com", node)).not.toThrow();
	});

	it('should accept the widened Entra UPN special characters (! ^ ~ # with @)', () => {
		expect(() => validateMailbox('o!brien@contoso.com', node)).not.toThrow();
		expect(() => validateMailbox('joe^smith@contoso.com', node)).not.toThrow();
		expect(() => validateMailbox('jane~doe@contoso.com', node)).not.toThrow();
		expect(() => validateMailbox('a#b@contoso.com', node)).not.toThrow();
	});

	it('should accept a B2B guest (#EXT#) UPN', () => {
		expect(() =>
			validateMailbox('user_contoso.com#EXT#@tenant.onmicrosoft.com', node),
		).not.toThrow();
	});

	it('should reject a bare host/domain (not a valid mailbox identifier)', () => {
		expect(() => validateMailbox('contoso.onmicrosoft.com', node)).toThrow(
			'The mailbox is not valid',
		);
		expect(() => validateMailbox('contoso', node)).toThrow('The mailbox is not valid');
	});

	it('should throw the static "required" error for empty/whitespace', () => {
		expect(() => validateMailbox('', node)).toThrow(
			'A mailbox is required for the Service Principal',
		);
		// whitespace is trimmed by the caller, so the validator sees '' here too
		expect(() => validateMailbox('', node)).toThrow(NodeOperationError);
	});

	it('should reject dots-only ids', () => {
		expect(() => validateMailbox('.', node)).toThrow('The mailbox is not valid');
		expect(() => validateMailbox('..', node)).toThrow('The mailbox is not valid');
		expect(() => validateMailbox('...', node)).toThrow('The mailbox is not valid');
	});

	it('should reject slashy / traversal ids', () => {
		expect(() => validateMailbox('a/b', node)).toThrow('The mailbox is not valid');
		expect(() => validateMailbox('a\\b', node)).toThrow('The mailbox is not valid');
		expect(() => validateMailbox('../evil', node)).toThrow('The mailbox is not valid');
		expect(() => validateMailbox('%2e%2e', node)).toThrow('The mailbox is not valid');
		expect(() => validateMailbox('https://evil.com', node)).toThrow('The mailbox is not valid');
	});

	it('should reject URL-unsafe characters (?, space, colon, slash)', () => {
		// `#` is now a legal UPN local-part char, so it is no longer part of this proof;
		// these characters are genuinely rejected (not a GUID, not in the UPN set).
		expect(() => validateMailbox('a?b', node)).toThrow('The mailbox is not valid');
		expect(() => validateMailbox('a b@contoso.com', node)).toThrow('The mailbox is not valid');
		expect(() => validateMailbox('a:b', node)).toThrow('The mailbox is not valid');
		expect(() => validateMailbox('a/b', node)).toThrow('The mailbox is not valid');
	});

	it('should reject a drive-style "!"-bearing id (proves the drive shape was not lifted)', () => {
		expect(() => validateMailbox('b!abc', node)).toThrow('The mailbox is not valid');
	});

	it('should reject an encoded-traversal input (validate runs before encode)', () => {
		expect(() => validateMailbox('..%2f..%2fadmin@evil.com', node)).toThrow(
			'The mailbox is not valid',
		);
	});

	it('should throw a static message/description that never echoes the rejected id', () => {
		let caught: NodeOperationError | undefined;
		try {
			validateMailbox('..%2f..%2fadmin@evil.com', node);
		} catch (error) {
			caught = error as NodeOperationError;
		}
		expect(caught).toBeDefined();
		expect(caught?.message).not.toContain('evil');
		expect(caught?.message).not.toContain('..');
		expect(caught?.message).not.toContain('%2');
		expect(caught?.description).not.toContain('evil');
		expect(caught?.description).not.toContain('..');
		expect(caught?.description).not.toContain('%2');
	});
});

describe('Test MicrosoftOutlookV2, prepareAllDayRange', () => {
	const node: INode = {
		id: 'test-node',
		name: 'Microsoft Outlook',
		type: 'n8n-nodes-base.microsoftOutlook',
		typeVersion: 2.2,
		position: [0, 0],
		parameters: {},
	};

	it.each([2, 2.1])('should not use the End before version 2.2 (version %s)', (typeVersion) => {
		expect(
			prepareAllDayRange({ ...node, typeVersion }, 0, '2026-12-20', '2026-12-24', 'UTC'),
		).toEqual({ start: '2026-12-20T00:00:00', end: '2026-12-21T00:00:00' });
	});

	it.each([
		['an empty End', '2026-12-20', ''],
		['an End in the year 10000', '2026-12-01', '9999-12-31T23:30:00Z'],
		['a Start in the year 10000', '9999-12-31T23:30:00Z', '2026-12-01'],
		['a negative year', '-000001-01-01', '2026-12-01'],
		['a next day in the year 10000', '9999-12-31', '9999-12-31'],
		['an End that is null', '2026-12-20', null as unknown as string],
		['an End that is undefined', '2026-12-20', undefined as unknown as string],
	])('should reject %s', (_, start, end) => {
		for (const typeVersion of [2.1, 2.2]) {
			expect(() =>
				prepareAllDayRange({ ...node, typeVersion }, 0, start, end, 'Europe/Berlin'),
			).toThrow('Start or End is not valid for an all-day event');
		}
	});

	it.each([
		'10',
		'10:30',
		'10:30:00Z',
		'1230Z',
		'1230z',
		'120000Z',
		'120000.000Z',
		'1230+0100',
		'120000-05:00',
		'1230[Europe/Berlin]',
	])('should reject the time %s with no date as Start or End', (time) => {
		expect(() => prepareAllDayRange(node, 0, '2026-12-01', time, 'UTC')).toThrow(
			'Start or End is not valid for an all-day event',
		);
		expect(() => prepareAllDayRange(node, 0, time, '2026-12-24', 'UTC')).toThrow(
			'Start or End is not valid for an all-day event',
		);
	});

	it.each([
		['20261224', '2026-12-24'],
		['20261224T103000Z', '2026-12-24'],
		['2026-12-24t10:00', '2026-12-24'],
		['2026-W52-4', '2026-12-24'],
		['2026-358', '2026-12-24'],
		['2026-12-24T10:00:00.000+01:00[Europe/Berlin]', '2026-12-24'],
		['202612', '2026-12-01'],
		[DateTime.fromISO('2026-12-24T10:00:00', { zone: 'UTC' }) as unknown as string, '2026-12-24'],
		[20261224 as unknown as string, '2026-12-24'],
	])('should accept the date %s as Start or End', (value, date) => {
		expect(prepareAllDayRange(node, 0, '2026-11-20', value, 'UTC')).toEqual({
			start: '2026-11-20T00:00:00',
			end: `${date}T00:00:00`,
		});
		expect(prepareAllDayRange(node, 0, value, '2026-12-31', 'UTC')).toEqual({
			start: `${date}T00:00:00`,
			end: '2026-12-31T00:00:00',
		});
	});

	it('should not use a time with no date as End before version 2.2', () => {
		expect(
			prepareAllDayRange({ ...node, typeVersion: 2.1 }, 0, '2026-12-01', '10:30', 'UTC'),
		).toEqual({ start: '2026-12-01T00:00:00', end: '2026-12-02T00:00:00' });
	});

	it('should use today for a time with no date as Start before version 2.2', () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-05T12:00:00Z') });
		try {
			expect(
				prepareAllDayRange({ ...node, typeVersion: 2.1 }, 0, '10:30', '2026-12-24', 'UTC'),
			).toEqual({ start: '2026-12-05T00:00:00', end: '2026-12-06T00:00:00' });
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([2, 2.1])(
		'should reject an invalid End before version 2.2 (version %s)',
		(typeVersion) => {
			expect(() =>
				prepareAllDayRange({ ...node, typeVersion }, 0, '2026-12-20', 'not a date', 'UTC'),
			).toThrow('Start or End is not valid for an all-day event');
		},
	);

	it.each([
		[
			'should convert offset input into the zone',
			'2026-12-19T23:00:00.000Z',
			'2026-12-23T23:00:00.000Z',
			'Europe/Berlin',
			{ start: '2026-12-20T00:00:00', end: '2026-12-24T00:00:00' },
		],
		[
			'should drop the time of a later End',
			'2026-12-20T09:30:00',
			'2026-12-24T14:00:00',
			'Europe/Berlin',
			{ start: '2026-12-20T00:00:00', end: '2026-12-24T00:00:00' },
		],
		[
			'should take the day in a zone to the west of the offset',
			'2026-12-20T00:00:00.000+01:00',
			'2026-12-20T00:00:00.000+01:00',
			'America/New_York',
			{ start: '2026-12-19T00:00:00', end: '2026-12-20T00:00:00' },
		],
		[
			'should accept dates without a time',
			'2026-12-20',
			'2026-12-24',
			'UTC',
			{ start: '2026-12-20T00:00:00', end: '2026-12-24T00:00:00' },
		],
	])('%s', (_, start, end, timeZone, expected) => {
		expect(prepareAllDayRange(node, 0, start, end, timeZone)).toEqual(expected);
	});

	it.each(['UTC', 'Etc/UTC', 'US/Eastern'])('should accept the time zone %s', (timeZone) => {
		expect(
			prepareAllDayRange(node, 0, '2026-12-20T09:30:00', '2026-12-23T10:00:00', timeZone),
		).toEqual({ start: '2026-12-20T00:00:00', end: '2026-12-23T00:00:00' });
	});

	it('should accept every time zone in the Create Timezone list', () => {
		const rejected = moment.tz.names().filter((timeZone) => {
			try {
				prepareAllDayRange(node, 0, '2026-12-20', '2026-12-24', timeZone);
				return false;
			} catch {
				return true;
			}
		});

		expect(rejected).toEqual([]);
	});

	it.each([
		['2026-03-29T00:00:00', { start: '2026-03-29T00:00:00', end: '2026-03-30T00:00:00' }],
		['2026-10-25T00:00:00', { start: '2026-10-25T00:00:00', end: '2026-10-26T00:00:00' }],
	])('should end on the next calendar day on the DST change day %s', (date, expected) => {
		expect(prepareAllDayRange(node, 0, date, date, 'Europe/Berlin')).toEqual(expected);
	});

	it.each([
		['an invalid Start', 'not a date', '2026-12-24'],
		['an invalid End', '2026-12-20', 'not a date'],
	])('should reject %s', (_, start, end) => {
		expect(() => prepareAllDayRange(node, 0, start, end, 'UTC')).toThrow(NodeOperationError);
		expect(() => prepareAllDayRange(node, 0, start, end, 'UTC')).toThrow(
			'Start or End is not valid for an all-day event',
		);
	});

	it.each(['Not/AZone', 'W. Europe Standard Time', 'system', '+03:00', '\u221203:00'])(
		'should reject the time zone %s',
		(timeZone) => {
			expect(() => prepareAllDayRange(node, 0, '2026-12-20', '2026-12-24', timeZone)).toThrow(
				NodeOperationError,
			);
			expect(() => prepareAllDayRange(node, 0, '2026-12-20', '2026-12-24', timeZone)).toThrow(
				'Timezone is not valid for an all-day event',
			);
		},
	);

	// The Santiago and Havana rows depend on the 2026 DST rules in the ICU data that ships with Node.
	it.each([
		[
			'End',
			'2026-09-05T00:00:00',
			'2026-09-06T00:00:00',
			{ start: '2026-09-05T00:00:00', end: '2026-09-06T00:00:00' },
		],
		[
			'Start',
			'2026-09-06T10:00:00',
			'2026-09-06T12:00:00',
			{ start: '2026-09-06T00:00:00', end: '2026-09-07T00:00:00' },
		],
	])(
		'should send midnight when %s is on a day with no local midnight',
		(_, start, end, expected) => {
			// Precondition: local midnight does not exist on this day.
			expect(DateTime.fromISO('2026-09-06', { zone: 'America/Santiago' }).startOf('day').hour).toBe(
				1,
			);
			expect(prepareAllDayRange(node, 0, start, end, 'America/Santiago')).toEqual(expected);
		},
	);

	it('should end on the next day when midnight repeats', () => {
		// Precondition: the two times have different startOf('day') instants.
		const [first, second] = ['2026-11-01T04:30:00Z', '2026-11-01T06:30:00Z'].map((time) =>
			DateTime.fromISO(time, { zone: 'America/Havana' }).startOf('day').toMillis(),
		);
		expect(first).not.toBe(second);
		expect(
			prepareAllDayRange(node, 0, '2026-11-01T04:30:00Z', '2026-11-01T06:30:00Z', 'America/Havana'),
		).toEqual({ start: '2026-11-01T00:00:00', end: '2026-11-02T00:00:00' });
	});
});

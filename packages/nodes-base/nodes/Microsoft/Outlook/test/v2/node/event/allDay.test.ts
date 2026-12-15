import { mockDeep } from 'vitest-mock-extended';
import type { IDataObject, IExecuteFunctions, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { execute as create } from '../../../../v2/actions/event/create.operation';
import { execute as update } from '../../../../v2/actions/event/update.operation';

const node: INode = {
	id: 'test-node',
	name: 'Microsoft Outlook',
	type: 'n8n-nodes-base.microsoftOutlook',
	typeVersion: 2.2,
	position: [0, 0],
	parameters: {},
};

function mockExecute(params: IDataObject, typeVersion = 2.2) {
	const mockExecuteFunctions = mockDeep<IExecuteFunctions>();
	mockExecuteFunctions.getNode.mockReturnValue({ ...node, typeVersion });
	mockExecuteFunctions.getNodeParameter.mockImplementation((name: string) => params[name] as never);
	mockExecuteFunctions.getCredentials.mockResolvedValue({});
	mockExecuteFunctions.helpers.requestWithAuthentication.mockResolvedValue({});
	mockExecuteFunctions.helpers.returnJsonArray.mockReturnValue([]);
	return mockExecuteFunctions;
}

function expectRequest(mockExecuteFunctions: IExecuteFunctions, method: string, body: IDataObject) {
	expect(mockExecuteFunctions.helpers.requestWithAuthentication).toHaveBeenCalledWith(
		'microsoftOutlookOAuth2Api',
		expect.objectContaining({ method, body }),
	);
}

describe('Microsoft Outlook V2 - event:create', () => {
	const createParams = (
		startDateTime: string,
		endDateTime: string,
		timeZone = 'Europe/Berlin',
		isAllDay = true,
	) => ({
		calendarId: 'cal-1',
		subject: 'Holiday',
		startDateTime,
		endDateTime,
		additionalFields: { isAllDay, timeZone },
	});

	it.each([2, 2.1])(
		'should end on the next day and not use End in version %s',
		async (typeVersion) => {
			const mockExecuteFunctions = mockExecute(
				createParams('2026-12-20T09:30:00', '2026-12-23T23:00:00.000Z'),
				typeVersion,
			);

			await create.call(mockExecuteFunctions, 0);

			expectRequest(mockExecuteFunctions, 'POST', {
				subject: 'Holiday',
				start: { dateTime: '2026-12-20T00:00:00', timeZone: 'Europe/Berlin' },
				end: { dateTime: '2026-12-21T00:00:00', timeZone: 'Europe/Berlin' },
				isAllDay: true,
			});
		},
	);

	it.each([
		['an empty Timezone', '', 'UTC'],
		['a Timezone', 'Europe/Berlin', 'Europe/Berlin'],
	])(
		'should send the dates as given for an event that is not all-day with %s',
		async (_, timeZone, sentTimeZone) => {
			const mockExecuteFunctions = mockExecute(
				createParams('2026-12-20T09:30:00', '2026-12-23T23:00:00.000Z', timeZone, false),
			);

			await create.call(mockExecuteFunctions, 0);

			expectRequest(mockExecuteFunctions, 'POST', {
				subject: 'Holiday',
				start: { dateTime: '2026-12-20T09:30:00', timeZone: sentTimeZone },
				end: { dateTime: '2026-12-23T23:00:00.000Z', timeZone: sentTimeZone },
				isAllDay: false,
			});
		},
	);

	it('should keep the End date of a multi-day event', async () => {
		const mockExecuteFunctions = mockExecute(
			createParams('2026-12-20T09:30:00', '2026-12-23T23:00:00.000Z'),
		);

		await create.call(mockExecuteFunctions, 0);

		expectRequest(mockExecuteFunctions, 'POST', {
			subject: 'Holiday',
			start: { dateTime: '2026-12-20T00:00:00', timeZone: 'Europe/Berlin' },
			end: { dateTime: '2026-12-24T00:00:00', timeZone: 'Europe/Berlin' },
			isAllDay: true,
		});
	});

	it.each([
		['on the same day', '2026-12-20T10:00:00', '2026-12-20T10:30:00'],
		['on an earlier day', '2026-12-20T00:00:00', '2026-12-18T00:00:00'],
	])('should end on the next day when End is %s', async (_, start, end) => {
		const mockExecuteFunctions = mockExecute(createParams(start, end));

		await create.call(mockExecuteFunctions, 0);

		expectRequest(mockExecuteFunctions, 'POST', {
			subject: 'Holiday',
			start: { dateTime: '2026-12-20T00:00:00', timeZone: 'Europe/Berlin' },
			end: { dateTime: '2026-12-21T00:00:00', timeZone: 'Europe/Berlin' },
			isAllDay: true,
		});
	});

	it('should use UTC when Timezone is empty', async () => {
		const mockExecuteFunctions = mockExecute(
			createParams('2026-12-20T09:30:00', '2026-12-23T10:00:00', ''),
		);

		await create.call(mockExecuteFunctions, 0);

		expectRequest(mockExecuteFunctions, 'POST', {
			subject: 'Holiday',
			start: { dateTime: '2026-12-20T00:00:00', timeZone: 'UTC' },
			end: { dateTime: '2026-12-23T00:00:00', timeZone: 'UTC' },
			isAllDay: true,
		});
	});
});

describe('Microsoft Outlook V2 - event:update', () => {
	const updateParams = (additionalFields: IDataObject) => ({ eventId: 'evt-1', additionalFields });

	it('should keep the End date of a multi-day all-day event', async () => {
		const mockExecuteFunctions = mockExecute(
			updateParams({
				isAllDay: true,
				timeZone: 'Europe/Berlin',
				start: '2026-12-20T09:30:00',
				end: '2026-12-23T23:00:00.000Z',
			}),
		);

		await update.call(mockExecuteFunctions, 0);

		expectRequest(mockExecuteFunctions, 'PATCH', {
			isAllDay: true,
			start: { dateTime: '2026-12-20T00:00:00', timeZone: 'Europe/Berlin' },
			end: { dateTime: '2026-12-24T00:00:00', timeZone: 'Europe/Berlin' },
		});
	});

	it.each([2, 2.1])(
		'should end on the next day and not use End in version %s',
		async (typeVersion) => {
			const mockExecuteFunctions = mockExecute(
				updateParams({
					isAllDay: true,
					timeZone: 'Europe/Berlin',
					start: '2026-12-20T09:30:00',
					end: '2026-12-23T23:00:00.000Z',
				}),
				typeVersion,
			);

			await update.call(mockExecuteFunctions, 0);

			expectRequest(mockExecuteFunctions, 'PATCH', {
				isAllDay: true,
				start: { dateTime: '2026-12-20T00:00:00', timeZone: 'Europe/Berlin' },
				end: { dateTime: '2026-12-21T00:00:00', timeZone: 'Europe/Berlin' },
			});
		},
	);

	it('should use UTC for an all-day event with no Timezone', async () => {
		const mockExecuteFunctions = mockExecute(
			updateParams({ isAllDay: true, start: '2026-12-20T09:30:00', end: '2026-12-23T10:00:00' }),
		);

		await update.call(mockExecuteFunctions, 0);

		expectRequest(mockExecuteFunctions, 'PATCH', {
			isAllDay: true,
			start: { dateTime: '2026-12-20T00:00:00', timeZone: 'UTC' },
			end: { dateTime: '2026-12-23T00:00:00', timeZone: 'UTC' },
		});
	});

	it.each([
		['only Start', { start: '2026-12-20T00:00:00' }],
		['only End', { end: '2026-12-24T00:00:00' }],
		['Start and an empty End', { start: '2026-12-20T00:00:00', end: '' }],
	])('should throw for an all-day event with %s', async (_, dates) => {
		const mockExecuteFunctions = mockExecute(updateParams({ isAllDay: true, ...dates }));

		const result = update.call(mockExecuteFunctions, 0);

		await expect(result).rejects.toThrow(NodeOperationError);
		await expect(result).rejects.toThrow(
			'Set both Start and End to change the dates of an all-day event',
		);
		expect(mockExecuteFunctions.helpers.requestWithAuthentication).not.toHaveBeenCalled();
	});

	it.each([
		['no dates', {}],
		['empty dates', { start: '', end: '' }],
		['an empty Timezone', { timeZone: '' }],
	])('should send no dates for an all-day event with %s', async (_, fields) => {
		const mockExecuteFunctions = mockExecute(
			updateParams({ isAllDay: true, subject: 'Holiday', ...fields }),
		);

		await update.call(mockExecuteFunctions, 0);

		expectRequest(mockExecuteFunctions, 'PATCH', { isAllDay: true, subject: 'Holiday' });
	});

	// Guards the start/end destructure for events that are not all-day.
	it.each([
		[
			'both dates',
			{ start: '2026-12-20T10:00:00', end: '2026-12-20T11:00:00' },
			{
				start: { dateTime: '2026-12-20T10:00:00', timeZone: 'UTC' },
				end: { dateTime: '2026-12-20T11:00:00', timeZone: 'UTC' },
			},
		],
		['empty dates', { start: '', end: '' }, {}],
		[
			'only Start',
			{ start: '2026-12-20T10:00:00' },
			{ start: { dateTime: '2026-12-20T10:00:00', timeZone: 'UTC' } },
		],
	])(
		'should send the dates as given for an event that is not all-day with %s',
		async (_, dates, sent) => {
			const mockExecuteFunctions = mockExecute(updateParams({ subject: 'Sync', ...dates }));

			await update.call(mockExecuteFunctions, 0);

			expectRequest(mockExecuteFunctions, 'PATCH', { subject: 'Sync', ...sent });
		},
	);
});

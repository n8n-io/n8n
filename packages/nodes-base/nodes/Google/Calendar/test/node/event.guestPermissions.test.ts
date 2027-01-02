import type { IDataObject, IExecuteFunctions, INode } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import * as genericFunctions from '../../GenericFunctions';
import { GoogleCalendar } from '../../GoogleCalendar.node';
import type * as _importType0 from '../../GenericFunctions';

vi.mock('../../GenericFunctions', async () => ({
	...(await vi.importActual<typeof _importType0>('../../GenericFunctions')),
	googleApiRequest: vi.fn(),
}));

describe('Google Calendar > Event > Guest permissions', () => {
	const googleApiRequest = genericFunctions.googleApiRequest as Mock;

	const getRequestBody = async (operation: string, fields: IDataObject) => {
		const parameters: IDataObject = {
			resource: 'event',
			operation,
			calendar: 'myCalendar',
			eventId: 'myEvent',
			start: '2027-01-15T10:00:00Z',
			end: '2027-01-15T11:00:00Z',
			useDefaultReminders: true,
			additionalFields: fields,
			updateFields: fields,
		};
		const executeFunctions = mock<IExecuteFunctions>({
			getInputData: vi.fn().mockReturnValue([{ json: {} }]),
			getNode: vi.fn().mockReturnValue(mock<INode>({ typeVersion: 1.3 })),
			getNodeParameter: vi.fn((name: string) => parameters[name]) as never,
			getTimezone: vi.fn().mockReturnValue('Europe/Berlin'),
			helpers: { constructExecutionMetaData: vi.fn().mockReturnValue([]) },
		});

		await new GoogleCalendar().execute.call(executeFunctions);

		expect(googleApiRequest).toHaveBeenCalledTimes(1);
		return googleApiRequest.mock.calls[0][2] as IDataObject;
	};

	beforeEach(() => {
		googleApiRequest.mockReset();
		googleApiRequest.mockResolvedValue({});
	});

	describe.each(['create', 'update'])('%s', (operation) => {
		it.each([
			{ guestsCanInviteOthers: false, guestsCanModify: false, guestsCanSeeOtherGuests: false },
			{ guestsCanInviteOthers: false, guestsCanModify: true, guestsCanSeeOtherGuests: false },
			{ guestsCanInviteOthers: true, guestsCanModify: false, guestsCanSeeOtherGuests: false },
			{ guestsCanInviteOthers: false, guestsCanModify: false, guestsCanSeeOtherGuests: true },
			{ guestsCanInviteOthers: 'true', guestsCanModify: 'false', guestsCanSeeOtherGuests: 1 },
		])('should send the guest permissions %j', async (permissions) => {
			expect(await getRequestBody(operation, permissions)).toMatchObject(permissions);
		});

		it.each([undefined, null, ''])(
			'should not send a guest permission when its value is %j',
			async (value) => {
				const body = await getRequestBody(operation, {
					guestsCanInviteOthers: value,
					guestsCanModify: value,
					guestsCanSeeOtherGuests: value,
				});

				expect(body).not.toHaveProperty('guestsCanInviteOthers');
				expect(body).not.toHaveProperty('guestsCanModify');
				expect(body).not.toHaveProperty('guestsCanSeeOtherGuests');
			},
		);
	});
});

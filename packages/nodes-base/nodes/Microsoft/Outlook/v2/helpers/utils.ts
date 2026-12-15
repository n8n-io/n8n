import { escapeODataValue, toODataDateTimeLiteral } from '@utils/query-escaping';
import { DateTime, IANAZone } from 'luxon';
import type {
	IDataObject,
	IExecuteFunctions,
	IExecuteSingleFunctions,
	ILoadOptionsFunctions,
	INode,
	IPollFunctions,
	JsonObject,
} from 'n8n-workflow';
import { jsonParse, NodeApiError, NodeOperationError } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import { validateUserTargetId, type UserTargetMessages } from '../../../GenericFunctions';

// A mailbox is always a user, addressed as `/users/{id}`, so it validates via the shared
// `validateUserTargetId` (the widened Entra UPN set — a GUID or a UPN, no bare host/domain
// form). Only the throw-site copy is overridden to "mailbox" wording; the dots-only variant
// gets an explicit mailbox message (previously a dots-only mailbox fell through to the
// generic invalid copy).
const MAILBOX_MESSAGES: UserTargetMessages = {
	required: {
		message: 'A mailbox is required for the Service Principal',
		description:
			'Set the Mailbox (a UPN or user object ID) — app-only Microsoft Graph has no personal mailbox to default to.',
	},
	dotsOnly: {
		message: 'The mailbox is not valid',
		description: 'A mailbox cannot consist only of dots.',
	},
	invalid: {
		message: 'The mailbox is not valid',
		description:
			'Enter a user principal name (UPN) or object ID. Remove any slashes, backslashes, colons, commas, spaces, or encoded characters and try again.',
	},
};

export const messageFields = [
	'bccRecipients',
	'body',
	'bodyPreview',
	'categories',
	'ccRecipients',
	'changeKey',
	'conversationId',
	'createdDateTime',
	'flag',
	'from',
	'hasAttachments',
	'importance',
	'inferenceClassification',
	'internetMessageId',
	'isDeliveryReceiptRequested',
	'isDraft',
	'isRead',
	'isReadReceiptRequested',
	'lastModifiedDateTime',
	'parentFolderId',
	'receivedDateTime',
	'replyTo',
	'sender',
	'sentDateTime',
	'subject',
	'toRecipients',
	'webLink',
].map((field) => ({ name: field, value: field }));

export const eventfields = [
	'allowNewTimeProposals',
	'attendees',
	'body',
	'bodyPreview',
	'categories',
	'changeKey',
	'createdDateTime',
	'end',
	'hasAttachments',
	'hideAttendees',
	'iCalUId',
	'importance',
	'isAllDay',
	'isCancelled',
	'isDraft',
	'isOnlineMeeting',
	'isOrganizer',
	'isReminderOn',
	'lastModifiedDateTime',
	'location',
	'locations',
	'onlineMeeting',
	'onlineMeetingProvider',
	'onlineMeetingUrl',
	'organizer',
	'originalEndTimeZone',
	'originalStartTimeZone',
	'recurrence',
	'reminderMinutesBeforeStart',
	'responseRequested',
	'responseStatus',
	'sensitivity',
	'seriesMasterId',
	'showAs',
	'start',
	'subject',
	'transactionId',
	'type',
	'webLink',
].map((field) => ({ name: field, value: field }));

export const contactFields = [
	'createdDateTime',
	'lastModifiedDateTime',
	'changeKey',
	'categories',
	'parentFolderId',
	'birthday',
	'fileAs',
	'displayName',
	'givenName',
	'initials',
	'middleName',
	'nickName',
	'surname',
	'title',
	'yomiGivenName',
	'yomiSurname',
	'yomiCompanyName',
	'generation',
	'imAddresses',
	'jobTitle',
	'companyName',
	'department',
	'officeLocation',
	'profession',
	'businessHomePage',
	'assistantName',
	'manager',
	'homePhones',
	'mobilePhone',
	'businessPhones',
	'spouseName',
	'personalNotes',
	'children',
	'emailAddresses',
	'homeAddress',
	'businessAddress',
	'otherAddress',
].map((field) => ({ name: field, value: field }));

export function makeRecipient(email: string) {
	return {
		emailAddress: {
			address: email,
		},
	};
}

export function createMessage(fields: IDataObject) {
	const message: IDataObject = {};

	// Create body object
	if (fields.bodyContent || fields.bodyContentType) {
		const bodyObject = {
			content: fields.bodyContent,
			contentType: fields.bodyContentType,
		};

		message.body = bodyObject;
		delete fields.bodyContent;
		delete fields.bodyContentType;
	}

	// Handle custom headers
	if (
		'internetMessageHeaders' in fields &&
		'headers' in (fields.internetMessageHeaders as IDataObject)
	) {
		fields.internetMessageHeaders = (fields.internetMessageHeaders as IDataObject).headers;
	}

	for (const [key, value] of Object.entries(fields)) {
		if (['bccRecipients', 'ccRecipients', 'replyTo', 'sender', 'toRecipients'].includes(key)) {
			if (Array.isArray(value)) {
				message[key] = (value as string[]).map((email) => makeRecipient(email));
			} else if (typeof value === 'string') {
				message[key] = value.split(',').map((recipient: string) => makeRecipient(recipient.trim()));
			} else {
				throw new UserError(`The "${key}" field must be a string or an array of strings`, {
					level: 'warning',
				});
			}
			continue;
		}

		if (['from', 'sender'].includes(key)) {
			if (value) {
				message[key] = makeRecipient(value as string);
			}
			continue;
		}

		message[key] = value;
	}

	return message;
}

export function simplifyOutputMessages(data: IDataObject[]) {
	return data.map((item: IDataObject) => {
		return {
			id: item.id,
			conversationId: item.conversationId,
			subject: item.subject,
			bodyPreview: item.bodyPreview,
			from: ((item.from as IDataObject)?.emailAddress as IDataObject)?.address,
			to: (item.toRecipients as IDataObject[]).map(
				(recipient: IDataObject) => (recipient.emailAddress as IDataObject)?.address,
			),
			categories: item.categories,
			hasAttachments: item.hasAttachments,
		};
	});
}

export function prepareContactFields(fields: IDataObject) {
	const returnData: IDataObject = {};

	const typeStringCollection = [
		'businessPhones',
		'categories',
		'children',
		'homePhones',
		'imAddresses',
	];
	const typeValuesToExtract = ['businessAddress', 'emailAddresses', 'homePhones', 'otherAddress'];

	for (const [key, value] of Object.entries(fields)) {
		if (value === undefined || value === '') {
			continue;
		}

		if (typeStringCollection.includes(key) && !Array.isArray(value)) {
			returnData[key] = (value as string).split(',').map((item) => item.trim());
			continue;
		}

		if (typeValuesToExtract.includes(key)) {
			if ((value as IDataObject).values === undefined) continue;
			returnData[key] = (value as IDataObject).values;
			continue;
		}

		returnData[key] = value;
	}

	return returnData;
}

export function prepareEventFields(fields: IDataObject): IDataObject {
	const result = { ...fields };

	if (result.location) {
		result.location = { displayName: result.location };
	}

	if (result.attendees) {
		const attendeeEntries = ((result.attendees as IDataObject).values as IDataObject[]) ?? [];
		result.attendees = attendeeEntries.map((entry) => ({
			emailAddress: {
				address: entry.email,
				...(entry.name ? { name: entry.name } : {}),
			},
			type: entry.type,
		}));
	}

	return result;
}

export function prepareAllDayRange(
	node: INode,
	itemIndex: number,
	start: string,
	end: string,
	timeZone: string,
): { start: string; end: string } {
	// isValidZone also accepts numeric offsets such as '+03:00'. Graph needs a zone name,
	// and every IANA zone name starts with a letter.
	if (!IANAZone.isValidZone(timeZone) || !/^[A-Za-z]/.test(timeZone)) {
		throw new NodeOperationError(node, 'Timezone is not valid for an all-day event', {
			itemIndex,
			description: 'Use an IANA time zone, for example Europe/Berlin.',
		});
	}

	// Before node version 2.2, the node ignored the End of an all-day event (End = Start + 1 day).
	// An End that is not valid still throws in these versions.
	const fromVersion22 = node.typeVersion >= 2.2;
	// Graph accepts only 4-digit years. luxon writes other years with a sign, for example
	// +010000-01-01, and these do not sort correctly as strings.
	const isDate = (date: string | null): date is string => /^\d{4}-/.test(date ?? '');
	// luxon reads a time with no date (for example 10:30, 1230Z or 1230+0100) as that time today.
	// From version 2.2, a Start or End with no date is not valid. To find these values, parse
	// only the part before the T as a date. From an expression, the value can be a luxon
	// DateTime or a number, not a string.
	const hasDate = (value: string) =>
		DateTime.fromISO(`${String(value).split(/t/i, 1)[0]}T00`).isValid;
	const startDay = DateTime.fromISO(start, { zone: timeZone }).startOf('day');
	const startDate = fromVersion22 && !hasDate(start) ? null : startDay.toISODate();
	let endDate =
		fromVersion22 && !hasDate(end)
			? null
			: DateTime.fromISO(end, { zone: timeZone }).startOf('day').toISODate();

	// Compare the calendar dates, not the instants. Where midnight occurs two times
	// (America/Havana, 2026-11-01), two startOf('day') values of the same date are different.
	if (isDate(startDate) && isDate(endDate) && (!fromVersion22 || endDate <= startDate)) {
		endDate = startDay.plus({ days: 1 }).toISODate();
	}

	if (!isDate(startDate) || !isDate(endDate)) {
		throw new NodeOperationError(node, 'Start or End is not valid for an all-day event', {
			itemIndex,
			description: 'Use ISO 8601 dates, for example 2026-12-20.',
		});
	}

	// Do not use toFormat with HH:mm:ss. Where local midnight does not exist (DST gap, for
	// example America/Santiago, 2026-09-06), startOf('day') gives 01:00.
	return { start: `${startDate}T00:00:00`, end: `${endDate}T00:00:00` };
}

export function prepareFilterString(filters: IDataObject) {
	const selectedFilters = filters.filters as IDataObject;
	const filterString: string[] = [];

	if (selectedFilters.foldersToInclude) {
		const folders = (selectedFilters.foldersToInclude as string[])
			.filter((folder) => folder !== '')
			.map((folder) => `parentFolderId eq '${escapeODataValue(folder)}'`)
			.join(' or ');

		filterString.push(`(${folders})`);
	}

	if (selectedFilters.foldersToExclude) {
		for (const folder of selectedFilters.foldersToExclude as string[]) {
			filterString.push(`parentFolderId ne '${escapeODataValue(folder)}'`);
		}
	}

	if (selectedFilters.sender) {
		const sender = escapeODataValue(selectedFilters.sender);
		const byMailAddress = `from/emailAddress/address eq '${sender}'`;
		const byName = `from/emailAddress/name eq '${sender}'`;
		filterString.push(`(${byMailAddress} or ${byName})`);
	}

	if (selectedFilters.hasAttachments) {
		// A `boolean` parameter is a UI control, not a runtime guarantee: an
		// expression can resolve one to any value. The guard above took every falsy
		// value, so only `true` and a string remain to check.
		const raw = selectedFilters.hasAttachments;
		const hasAttachments = typeof raw === 'string' ? raw.toLowerCase() : raw;

		if (hasAttachments !== true && hasAttachments !== 'true' && hasAttachments !== 'false') {
			throw new UserError("'Has Attachments' must be true or false", {
				description: 'Set it to true or false, or leave the filter unset.',
			});
		}

		filterString.push(`hasAttachments eq ${hasAttachments !== 'false'}`);
	}

	if (selectedFilters.readStatus && selectedFilters.readStatus !== 'both') {
		filterString.push(`isRead eq ${selectedFilters.readStatus === 'read'}`);
	}

	if (selectedFilters.receivedAfter) {
		const receivedAfter = toODataDateTimeLiteral('Received After', selectedFilters.receivedAfter);
		filterString.push(`receivedDateTime ge ${receivedAfter}`);
	}

	if (selectedFilters.receivedBefore) {
		const receivedBefore = toODataDateTimeLiteral(
			'Received Before',
			selectedFilters.receivedBefore,
		);
		filterString.push(`receivedDateTime le ${receivedBefore}`);
	}

	if (selectedFilters.custom) {
		filterString.push(selectedFilters.custom as string);
	}

	return filterString.length ? filterString.join(' and ') : undefined;
}

export function prepareApiError(
	this: IExecuteFunctions | IExecuteSingleFunctions | ILoadOptionsFunctions | IPollFunctions,
	error: IDataObject,
	itemIndex = 0,
) {
	const [httpCode, err, message] = (error.description as string).split(' - ');
	const json = jsonParse(err);
	return new NodeApiError(this.getNode(), json as JsonObject, {
		itemIndex,
		httpCode,
		//In UI we are replacing some of the field names to make them more user friendly, updating error message to reflect that
		message: message
			.replace(/toRecipients/g, 'toRecipients (To)')
			.replace(/bodyContent/g, 'bodyContent (Message)')
			.replace(/bodyContentType/g, 'bodyContentType (Message Type)'),
	});
}

/**
 * Validates a mailbox (a user object ID or UPN) before it is used to compose a Graph URL.
 * Delegates to the shared `validateUserTargetId` with "mailbox" wording (see `MAILBOX_MESSAGES`
 * above), which throws a `NodeOperationError` with a fully static message (never echoing the id)
 * on a bad shape — that shared validator is the single interpolation gate for user-scoped Graph
 * targets and carries the accepted-shape / validate-before-encode logic.
 */
export function validateMailbox(id: string, node: INode): void {
	validateUserTargetId(id, node, MAILBOX_MESSAGES);
}

export const encodeOutlookId = (id: string) => {
	return id.replace(/-/g, '%2F').replace(/=/g, '%3D').replace(/\+/g, '%2B');
};

export const decodeOutlookId = (id: string) => {
	return id.replace(/%2F/g, '-').replace(/%3D/g, '=').replace(/%2B/g, '+');
};

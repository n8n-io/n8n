import { DateTime } from 'luxon';
import moment from 'moment-timezone';
import type { IDataObject, IExecuteFunctions, INodeProperties } from 'n8n-workflow';
import { NodeOperationError, requestPath } from 'n8n-workflow';

import { updateDisplayOptions } from '@utils/utilities';

import {
	allDayEndDescription,
	calendarRLC,
	eventAttendeesField,
	eventLocationField,
} from '../../descriptions';
import { prepareAllDayRange, prepareEventFields } from '../../helpers/utils';
import { microsoftApiRequest } from '../../transport';

const startDateTimeProperty: INodeProperties = {
	displayName: 'Start',
	name: 'startDateTime',
	type: 'dateTime',
	default: DateTime.now().toISO(),
	required: true,
};

const endDateTimeProperty: INodeProperties = {
	displayName: 'End',
	name: 'endDateTime',
	type: 'dateTime',
	required: true,
	default: DateTime.now().plus({ minutes: 30 }).toISO(),
};

// From version 2.2, Start and End have no default. A default is fixed when the server starts,
// so a Start or End that the user does not set changes after each restart.
const fromVersion22 = { show: { '@version': [{ _cnd: { gte: 2.2 } }] } };
const beforeVersion22 = { show: { '@version': [{ _cnd: { lt: 2.2 } }] } };

export const properties: INodeProperties[] = [
	calendarRLC,
	{
		displayName: 'Title',
		name: 'subject',
		type: 'string',
		default: '',
		required: true,
	},
	{ ...startDateTimeProperty, displayOptions: beforeVersion22 },
	{ ...startDateTimeProperty, default: '', displayOptions: fromVersion22 },
	{ ...endDateTimeProperty, displayOptions: beforeVersion22 },
	{
		...endDateTimeProperty,
		default: '',
		description: allDayEndDescription,
		displayOptions: fromVersion22,
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		options: [
			eventAttendeesField,
			{
				// eslint-disable-next-line n8n-nodes-base/node-param-display-name-wrong-for-dynamic-multi-options
				displayName: 'Categories',
				name: 'categories',
				type: 'multiOptions',
				description:
					'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				typeOptions: {
					loadOptionsMethod: 'getCategoriesNames',
				},
				default: [],
			},
			{
				displayName: 'Description',
				name: 'body',
				type: 'string',
				typeOptions: {
					rows: 2,
				},
				default: '',
			},
			{
				displayName: 'Description Preview',
				name: 'bodyPreview',
				type: 'string',
				default: '',
			},
			{
				displayName: 'Hide Attendees',
				name: 'hideAttendees',
				type: 'boolean',
				default: false,
				description:
					'Whether to allow each attendee to only see themselves in the meeting request and meeting tracking list',
			},
			{
				displayName: 'Importance',
				name: 'importance',
				type: 'options',
				options: [
					{
						name: 'Low',
						value: 'low',
					},
					{
						name: 'Normal',
						value: 'normal',
					},
					{
						name: 'High',
						value: 'high',
					},
				],
				default: 'normal',
			},
			{
				displayName: 'Is All Day',
				name: 'isAllDay',
				type: 'boolean',
				default: false,
			},
			{
				displayName: 'Is Cancelled',
				name: 'isCancelled',
				type: 'boolean',
				default: false,
			},
			{
				displayName: 'Is Draft',
				name: 'isDraft',
				type: 'boolean',
				default: false,
			},
			{
				displayName: 'Is Online Meeting',
				name: 'isOnlineMeeting',
				type: 'boolean',
				default: false,
			},
			eventLocationField,
			{
				displayName: 'Sensitivity',
				name: 'sensitivity',
				type: 'options',
				default: 'normal',
				options: [
					{
						name: 'Normal',
						value: 'normal',
					},
					{
						name: 'Personal',
						value: 'personal',
					},
					{
						name: 'Private',
						value: 'private',
					},
					{
						name: 'Confidential',
						value: 'confidential',
					},
				],
			},
			{
				displayName: 'Show As',
				name: 'showAs',
				type: 'options',
				default: 'free',
				options: [
					{
						name: 'Busy',
						value: 'busy',
					},
					{
						name: 'Free',
						value: 'free',
					},
					{
						name: 'Oof',
						value: 'oof',
					},
					{
						name: 'Tentative',
						value: 'tentative',
					},
					{
						name: 'Working Elsewhere',
						value: 'workingElsewhere',
					},
				],
			},
			{
				displayName: 'Timezone',
				name: 'timeZone',
				type: 'options',
				default: 'UTC',
				options: moment.tz.names().map((name) => ({
					name,
					value: name,
				})),
			},
			{
				displayName: 'Type',
				name: 'type',
				type: 'options',
				default: 'singleInstance',
				options: [
					{
						name: 'Single Instance',
						value: 'singleInstance',
					},
					{
						name: 'Occurrence',
						value: 'occurrence',
					},
					{
						name: 'Exception',
						value: 'exception',
					},
					{
						name: 'Series Master',
						value: 'seriesMaster',
					},
				],
			},
		],
	},
];

const displayOptions = {
	show: {
		resource: ['event'],
		operation: ['create'],
	},
};

export const description = updateDisplayOptions(displayOptions, properties);

export async function execute(this: IExecuteFunctions, index: number) {
	let additionalFields = this.getNodeParameter('additionalFields', index);

	additionalFields = Object.keys(additionalFields).reduce((acc: IDataObject, key: string) => {
		if (additionalFields[key] !== '' || additionalFields[key] !== undefined) {
			acc[key] = additionalFields[key];
		}
		return acc;
	}, {});

	const calendarId = this.getNodeParameter('calendarId', index, '', {
		extractValue: true,
	}) as string;

	if (calendarId === '') {
		throw new NodeOperationError(this.getNode(), 'Calendar ID is required');
	}
	const subject = this.getNodeParameter('subject', index) as string;

	const endpoint = requestPath`/calendars/${calendarId}/events`;

	const timeZone = (additionalFields.timeZone as string) || 'UTC';
	delete additionalFields.timeZone;

	if (additionalFields.body) {
		additionalFields.body = {
			content: additionalFields.body,
			contentType: 'html',
		};
	}

	additionalFields = prepareEventFields(additionalFields);

	let startDateTime = this.getNodeParameter('startDateTime', index) as string;
	let endDateTime = this.getNodeParameter('endDateTime', index) as string;

	if (additionalFields.isAllDay) {
		({ start: startDateTime, end: endDateTime } = prepareAllDayRange(
			this.getNode(),
			index,
			startDateTime,
			endDateTime,
			timeZone,
		));
	}

	const body: IDataObject = {
		subject,
		start: {
			dateTime: startDateTime,
			timeZone,
		},
		end: {
			dateTime: endDateTime,
			timeZone,
		},
		...additionalFields,
	};

	const responseData = await microsoftApiRequest.call(this, 'POST', endpoint, index, body);

	const executionData = this.helpers.constructExecutionMetaData(
		this.helpers.returnJsonArray(responseData as IDataObject),
		{ itemData: { item: index } },
	);

	return executionData;
}

import type { IDataObject } from 'n8n-workflow';

import { create, defineResource, getMany, getOne, remove, update } from '../engine';
import { ISSUE, locator, name, number, required, string, text } from '../properties';

const CUSTOMER = locator('Customer', 'customerId', 'getCustomers');

const domains = string('Domains', 'domains', {
	description: 'Comma-separated list of company domains, for example acme.com',
});
const splitDomains = (input: IDataObject): IDataObject =>
	typeof input.domains === 'string'
		? {
				...input,
				domains: input.domains
					.split(',')
					.map((domain) => domain.trim())
					.filter(Boolean),
			}
		: input;

export const customer = defineResource({
	displayName: 'Customer',
	value: 'customer',
	fields: 'id name domains revenue createdAt updatedAt owner { id displayName }',
	id: CUSTOMER,
	defaultOperation: 'getAll',
	operations: {
		create: create({ required: [required(name)], optional: [domains], transform: splitDomains }),
		delete: remove(),
		get: getOne(),
		getAll: getMany(),
		update: update({ optional: [domains, name], transform: splitDomains }),
	},
});

const body = text('Body', 'body', { description: 'The content that describes the need' });
const priority = number('Priority', 'priority');

export const customerNeed = defineResource({
	displayName: 'Customer Need',
	value: 'customerNeed',
	payloadKey: 'need',
	fields: `id body priority createdAt updatedAt
		customer { id name }
		issue { id identifier title }
		project { id name }`,
	id: locator('Customer Need', 'customerNeedId'),
	defaultOperation: 'getAll',
	operations: {
		create: create({ required: [CUSTOMER], optional: [body, ISSUE, priority] }),
		delete: remove(),
		get: getOne(),
		getAll: getMany(),
		update: update({ optional: [body, priority] }),
	},
});

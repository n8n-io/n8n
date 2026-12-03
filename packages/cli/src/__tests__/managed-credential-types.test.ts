import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { Types } from 'n8n-core';
import type { INodeTypeDescription } from 'n8n-workflow';

import {
	applyManagedCredentialToDescription,
	applyManagedCredentialToTypes,
} from '@/managed-credential-types';

const description = (d: Partial<INodeTypeDescription>): INodeTypeDescription =>
	({
		displayName: d.name,
		group: [],
		version: 1,
		defaults: {},
		inputs: [],
		outputs: [],
		properties: [],
		...d,
	}) as INodeTypeDescription;

const sheets = description({
	name: 'n8n-nodes-base.googleSheets',
	credentials: [
		{
			name: 'googleApi',
			required: true,
			displayOptions: { show: { authentication: ['serviceAccount'] } },
		},
		{
			name: 'googleSheetsOAuth2Api',
			required: true,
			displayOptions: { show: { authentication: ['oAuth2'] } },
		},
	],
	properties: [
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			default: 'serviceAccount',
			options: [
				{ name: 'Service Account', value: 'serviceAccount' },
				{ name: 'OAuth2', value: 'oAuth2' },
			],
		},
	],
});

const http = description({
	name: 'n8n-nodes-base.httpRequest',
	credentials: [{ name: 'httpSslAuth', required: true }],
	properties: [
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			default: 'none',
			options: [
				{ name: 'None', value: 'none' },
				{ name: 'Predefined Credential Type', value: 'predefinedCredentialType' },
				{ name: 'Generic Credential Type', value: 'genericCredentialType' },
			],
		},
	],
});

const types = (): Types => ({
	nodes: [description({ name: 'n8n-nodes-base.noOp' }), sheets, http],
	credentials: [
		{ name: 'slackApi', displayName: 'Slack', properties: [] },
		{ name: 'platformManagedApi', displayName: 'Managed by platform', properties: [] },
	],
});

describe('managed credential types', () => {
	beforeEach(() => {
		Container.get(GlobalConfig).credentials.managedType = '';
	});

	afterEach(() => {
		Container.get(GlobalConfig).credentials.managedType = '';
	});

	describe('applyManagedCredentialToTypes', () => {
		it('changes nothing when managed mode is off', () => {
			const t = types();
			const before = structuredClone(t);
			applyManagedCredentialToTypes(t);
			expect(t).toEqual(before);
		});

		describe('when managed mode is on', () => {
			let t: Types;
			beforeEach(() => {
				Container.get(GlobalConfig).credentials.managedType = 'platformManagedApi';
				t = types();
				applyManagedCredentialToTypes(t);
			});

			it('keeps every credential type, because the platform controls who creates credentials', () => {
				expect(t.credentials.map((c) => c.name)).toEqual(['slackApi', 'platformManagedApi']);
			});

			it('lets nodes ask only for the managed type, under the same conditions as before', () => {
				const sheetsOut = t.nodes.find((n) => n.name === sheets.name)!;
				expect(sheetsOut.credentials).toEqual([
					{
						name: 'platformManagedApi',
						required: true,
						displayOptions: { show: { authentication: ['serviceAccount'] } },
					},
					{
						name: 'platformManagedApi',
						required: true,
						displayOptions: { show: { authentication: ['oAuth2'] } },
					},
				]);
			});

			it('lists the managed type once when the node asked for credentials without conditions', () => {
				const slack = description({
					name: 'n8n-nodes-base.slack',
					credentials: [
						{ name: 'slackApi', required: true },
						{ name: 'slackOAuth2Api', required: true },
					],
				});
				const out = applyManagedCredentialToDescription(slack);
				expect(out.credentials).toEqual([{ name: 'platformManagedApi', required: true }]);
			});

			it('keeps conditional required credentials next to an optional one without conditions', () => {
				const node = description({
					name: 'n8n-nodes-base.example',
					credentials: [
						{ name: 'optionalApi', required: false },
						{
							name: 'exampleApi',
							required: true,
							displayOptions: { show: { authentication: ['apiKey'] } },
						},
					],
				});
				const out = applyManagedCredentialToDescription(node);
				expect(out.credentials).toEqual([
					{
						name: 'platformManagedApi',
						required: true,
						displayOptions: { show: { authentication: ['apiKey'] } },
					},
				]);
			});

			it('leaves HTTP Request unchanged, because it picks its credential type in a parameter', () => {
				expect(t.nodes.find((n) => n.name === http.name)).toEqual(http);
			});

			it('fails at startup when the managed type is not loaded', () => {
				Container.get(GlobalConfig).credentials.managedType = 'typoManagedApi';
				expect(() => applyManagedCredentialToTypes(types())).toThrow(
					'no credential type with that name is loaded',
				);
			});

			it('leaves nodes without credentials alone', () => {
				expect(t.nodes.find((n) => n.name === 'n8n-nodes-base.noOp')!.credentials).toBeUndefined();
			});
		});
	});

	describe('applyManagedCredentialToDescription', () => {
		it('changes nothing when managed mode is off', () => {
			expect(applyManagedCredentialToDescription(sheets)).toBe(sheets);
		});

		it('leaves the HTTP Request tool variant unchanged too', () => {
			Container.get(GlobalConfig).credentials.managedType = 'platformManagedApi';
			const tool = { ...http, name: 'n8n-nodes-base.httpRequestTool' };
			expect(applyManagedCredentialToDescription(tool)).toEqual(tool);
		});

		it('keeps HTTP Request credentials when the fetched description has the short node name', () => {
			Container.get(GlobalConfig).credentials.managedType = 'platformManagedApi';
			const shortName = { ...http, name: 'httpRequest' };
			expect(
				applyManagedCredentialToDescription(shortName, 'n8n-nodes-base.httpRequest').credentials,
			).toEqual(http.credentials);
		});
	});
});

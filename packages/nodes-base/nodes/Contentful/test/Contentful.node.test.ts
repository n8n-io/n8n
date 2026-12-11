import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';

import { Contentful } from '../Contentful.node';

function setup(resource: string, idParam: string, ids: string[], envs?: string[]) {
	const request = vi.fn().mockResolvedValue({ fields: {} });
	const items: INodeExecutionData[] = ids.map((id) => ({ json: { id } }));
	// Resolves parameters per item index, as the real engine does when expressions are used
	const perItem: Record<string, Array<string | undefined>> = {
		[idParam]: ids,
		environmentId: envs ?? ids.map(() => 'master'),
	};
	const ctx = {
		getInputData: () => items,
		getNode: () => ({ name: 'Contentful' }),
		getCredentials: vi.fn().mockResolvedValue({
			spaceId: 'space1',
			ContentDeliveryaccessToken: 'tok',
		}),
		continueOnFail: () => false,
		getNodeParameter: (name: string, i: number) => {
			if (name === 'resource') return resource;
			if (name === 'operation') return 'get';
			if (name === 'source') return 'deliveryApi';
			if (name === 'additionalFields') return { rawData: true };
			return perItem[name][i];
		},
		helpers: {
			request,
			constructExecutionMetaData: (d: INodeExecutionData[]) => d,
			returnJsonArray: (d: unknown) => (Array.isArray(d) ? d : [d]).map((json) => ({ json })),
		},
	} as unknown as IExecuteFunctions;
	return { ctx, request };
}

const cases: Array<[string, string, string]> = [
	['entry', 'entryId', 'entries'],
	['asset', 'assetId', 'assets'],
	['contentType', 'contentTypeId', 'content_types'],
];

describe('Contentful get operations resolve parameters per item', () => {
	it.each(cases)("%s.get uses each item's %s", async (resource, param, segment) => {
		const { ctx, request } = setup(resource, param, ['A', 'B']);
		await new Contentful().execute.call(ctx);
		const uris = request.mock.calls.map(([o]) => String(o.uri));
		expect(uris).toHaveLength(2);
		expect(uris[0]).toContain(`/${segment}/A`);
		expect(uris[1]).toContain(`/${segment}/B`);
	});

	it.each(cases)("%s.get uses each item's environmentId", async (resource, param) => {
		const { ctx, request } = setup(resource, param, ['A', 'B'], ['master', 'staging']);
		await new Contentful().execute.call(ctx);
		const uris = request.mock.calls.map(([o]) => String(o.uri));
		expect(uris[0]).toContain('/environments/master/');
		expect(uris[1]).toContain('/environments/staging/');
	});
});

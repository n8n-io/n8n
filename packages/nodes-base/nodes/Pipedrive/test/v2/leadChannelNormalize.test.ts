import type { IDataObject, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { normalizeLeadChannel } from '../../v2/actions/lead/leadChannel';

describe('PipedriveV2 lead => normalizeLeadChannel', () => {
	const node = { name: 'Pipedrive' } as INode;

	it('should convert a channel ID from an expression to a number', () => {
		const body: IDataObject = { title: 'Lead', channel: ' 5 ' };
		normalizeLeadChannel(node, body, 0);
		expect(body).toEqual({ title: 'Lead', channel: 5 });
	});

	it('should keep a numeric channel ID', () => {
		const body: IDataObject = { channel: 2 };
		normalizeLeadChannel(node, body, 0);
		expect(body).toEqual({ channel: 2 });
	});

	it.each(['', '   ', null, undefined])('should leave out an empty channel (%j)', (channel) => {
		const body: IDataObject = { title: 'Lead', channel, channel_id: 'spring' };
		normalizeLeadChannel(node, body, 0);
		expect(body).toEqual({ title: 'Lead', channel_id: 'spring' });
	});

	it('should not add a channel when none is set', () => {
		const body: IDataObject = { title: 'Lead' };
		normalizeLeadChannel(node, body, 0);
		expect(body).toEqual({ title: 'Lead' });
	});

	it.each(['Webinar', '5abc', '2.5', '0', '-3'])('should reject %j as a channel ID', (channel) => {
		const body: IDataObject = { channel };
		expect(() => normalizeLeadChannel(node, body, 3)).toThrow(NodeOperationError);
		expect(() => normalizeLeadChannel(node, body, 3)).toThrow(
			`Source Channel must be a channel ID (a whole number), got "${channel}"`,
		);
	});
});

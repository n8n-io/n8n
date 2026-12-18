import { createResultOk } from '@n8n/utils/result';
import type { NodeEgressFilter } from 'n8n-workflow';

import { egressFilteredGetSocket } from '../egress-filtered-get-socket';

const neverResolvingFilter: NodeEgressFilter = {
	validateUrl: vi.fn(),
	validateRedirectSync: vi.fn(),
	validateConnectionHost: vi.fn().mockReturnValue(createResultOk(undefined)),
	createSecureLookup: () => () => {},
};

describe('egressFilteredGetSocket', () => {
	it('applies the connectionTimeout of the transport', async () => {
		const getSocket = egressFilteredGetSocket(neverResolvingFilter);

		const error = await new Promise<Error | null>((resolve) =>
			getSocket({ host: 'smtp.test', port: 25, connectionTimeout: 50 }, resolve),
		);

		expect(error).toMatchObject({ code: 'ETIMEDOUT' });
	});
});

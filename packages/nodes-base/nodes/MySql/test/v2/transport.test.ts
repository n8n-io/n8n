import type { IExecuteFunctions } from 'n8n-workflow';

import type { MysqlNodeCredentials } from '../../v2/helpers/interfaces';
import { createPool } from '../../v2/transport';

const createPoolMock = jest.fn().mockReturnValue({});

jest.mock('mysql2/promise', () => ({
	__esModule: true,
	default: { createPool: (...args: unknown[]) => createPoolMock(...args) },
}));

const baseCredentials = {
	host: 'localhost',
	port: 3306,
	database: 'db',
	user: 'u',
	password: 'p',
	connectTimeout: 10000,
	sshTunnel: false,
};

const ctx = {} as IExecuteFunctions;

const sentOptions = () => createPoolMock.mock.calls[0][0] as Record<string, unknown>;

describe('MySQL v2 / transport / createPool / allowPublicKeyRetrieval', () => {
	beforeEach(() => {
		createPoolMock.mockClear();
	});

	it('enables it when SSL is off', async () => {
		await createPool.call(ctx, { ...baseCredentials, ssl: false } as MysqlNodeCredentials);

		expect(sentOptions().allowPublicKeyRetrieval).toBe(true);
	});

	it('does not set it when SSL is on', async () => {
		await createPool.call(ctx, {
			...baseCredentials,
			ssl: true,
			caCertificate: '',
			clientCertificate: '',
			clientPrivateKey: '',
		} as MysqlNodeCredentials);

		expect(sentOptions()).not.toHaveProperty('allowPublicKeyRetrieval');
	});
});

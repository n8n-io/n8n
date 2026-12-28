import type * as mysql2 from 'mysql2/promise';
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

const credentials = () => ({ ...baseCredentials, ssl: false }) as MysqlNodeCredentials;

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

	describe('value escaping', () => {
		const QUOTE = "'";
		const BACKSLASH = '\\';
		const REPLACE_FORM = "REPLACE('a\\%''b', '\\%', LEFT('\\%', 1))";

		const sshCtx = {
			helpers: {
				getSSHClient: async () => ({
					forwardOut: (
						_srcHost: string,
						_srcPort: number,
						_dstHost: string,
						_dstPort: number,
						callback: (error: Error | undefined, channel: { on: () => void }) => void,
					) => callback(undefined, { on: () => {} }),
				}),
			},
		} as unknown as IExecuteFunctions;

		const formatWithSentOptions = async (query: string, value: string) => {
			const actual = jest.requireActual<typeof mysql2>('mysql2/promise');
			const pool = actual.createPool(createPoolMock.mock.calls[0][0]);
			try {
				return pool.format(query, [value]);
			} finally {
				await pool.end();
			}
		};

		it.each([
			[
				'a plain connection',
				'a backslash before a quote',
				false,
				`a${BACKSLASH}${QUOTE}b`,
				REPLACE_FORM,
			],
			['a plain connection', 'a line break', false, 'a\nb', "'a\nb'"],
			['an SSH tunnel', 'a backslash before a quote', true, `a${BACKSLASH}${QUOTE}b`, REPLACE_FORM],
			['an SSH tunnel', 'a line break', true, 'a\nb', "'a\nb'"],
		])(
			'through %s, writes %s in a form every SQL mode reads the same way',
			async (_connection, _label, sshTunnel, value, expected) => {
				await createPool.call(sshTunnel ? sshCtx : ctx, {
					...credentials(),
					sshTunnel,
				} as MysqlNodeCredentials);

				expect(await formatWithSentOptions('?', value)).toBe(expected);
			},
		);

		it('writes a value with a backslash as a REPLACE expression', async () => {
			await createPool.call(ctx, credentials());

			expect(await formatWithSentOptions('SHOW TABLES LIKE ?', `a${BACKSLASH}_b`)).toBe(
				"SHOW TABLES LIKE REPLACE('a\\%_b', '\\%', LEFT('\\%', 1))",
			);
		});
	});
});

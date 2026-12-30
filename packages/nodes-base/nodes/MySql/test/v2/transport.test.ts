import type * as mysql2 from 'mysql2/promise';
import type { IExecuteFunctions, INodeProperties } from 'n8n-workflow';

import { optionsCollection } from '../../v2/actions/common.descriptions';
import type { MysqlNodeCredentials } from '../../v2/helpers/interfaces';

const { createPoolMock } = vi.hoisted(() => ({ createPoolMock: vi.fn().mockReturnValue({}) }));

vi.mock('mysql2/promise', () => ({
	default: { createPool: createPoolMock },
}));

import { createPool } from '../../v2/transport';

const timeoutKey = (optionsCollection.options as INodeProperties[]).find(
	(option) => option.displayName === 'Connection Timeout',
)?.name;

const credentials = (connectTimeout?: number): MysqlNodeCredentials =>
	({
		host: 'localhost',
		port: 3306,
		database: 'db',
		user: 'u',
		password: 'p',
		connectTimeout,
	}) as MysqlNodeCredentials;

const ctx = {} as IExecuteFunctions;

const connectTimeoutSentToMysql2 = () =>
	(createPoolMock.mock.calls[0][0] as { connectTimeout?: number }).connectTimeout;

describe('MySQL v2 / transport / createPool', () => {
	beforeEach(() => {
		createPoolMock.mockClear();
	});

	it('takes the option key from the node description', () => {
		expect(timeoutKey).toBe('connectionTimeout');
	});

	it.each([
		['the option, converted from seconds', undefined, 45, 45_000],
		['the credential, which is already milliseconds', 2_500, undefined, 2_500],
		['the option, over the credential', 2_500, 45, 45_000],
		['nothing, leaving the deadline to mysql2', undefined, undefined, undefined],
		['the credential, because zero is not a deadline', 2_500, 0, 2_500],
		['the credential, because a negative is not a deadline', 2_500, -5, 2_500],
		['the credential, because an expression gave no number', 2_500, NaN, 2_500],
		['the credential, because Infinity is coerced to a 1ms deadline', 2_500, Infinity, 2_500],
	])('sends %s', async (_name, credentialMs, optionSeconds, expected) => {
		await createPool.call(ctx, credentials(credentialMs), {
			...(optionSeconds === undefined ? {} : { [timeoutKey!]: optionSeconds }),
		});

		expect(connectTimeoutSentToMysql2()).toBe(expected);
	});

	// Only the LOAD DATA statement of Insert gets a file stream, so other queries cannot read files
	it('gives the pool no file stream for LOAD DATA LOCAL', async () => {
		await createPool.call(ctx, credentials(), { nodeVersion: 2.6 });

		expect(createPoolMock.mock.calls[0][0]).not.toHaveProperty('infileStreamFactory');
	});

	describe('allowPublicKeyRetrieval', () => {
		const sentOptions = () => createPoolMock.mock.calls[0][0] as Record<string, unknown>;

		it('enables it when SSL is off', async () => {
			await createPool.call(ctx, { ...credentials(), ssl: false } as MysqlNodeCredentials);

			expect(sentOptions().allowPublicKeyRetrieval).toBe(true);
		});

		it('does not set it when SSL is on', async () => {
			await createPool.call(ctx, {
				...credentials(),
				ssl: true,
				caCertificate: '',
				clientCertificate: '',
				clientPrivateKey: '',
			} as MysqlNodeCredentials);

			expect(sentOptions()).not.toHaveProperty('allowPublicKeyRetrieval');
		});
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
			const actual = await vi.importActual<{ default: typeof mysql2 }>('mysql2/promise');
			const pool = actual.default.createPool(createPoolMock.mock.calls[0][0]);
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

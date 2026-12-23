import { normalizeMcpToolKeys } from '@/features/shared/toolsConnection/normalizeMcpToolKeys';

describe('normalizeMcpToolKeys', () => {
	it('moves a server-prefixed key onto the raw tool name', () => {
		expect(
			normalizeMcpToolKeys({ srv_create_x: 'always_allow' }, ['create_x', 'list_x'], 'srv'),
		).toEqual({ create_x: 'always_allow' });
	});

	it('keeps the stricter permission when raw and prefixed keys both exist', () => {
		expect(
			normalizeMcpToolKeys(
				{ create_x: 'always_allow', srv_create_x: 'blocked' },
				['create_x'],
				'srv',
			),
		).toEqual({ create_x: 'blocked' });
	});

	it('matches the sanitized prefix of a server name with spaces', () => {
		expect(normalizeMcpToolKeys({ my_server_list_x: 'blocked' }, ['list_x'], 'my server')).toEqual({
			list_x: 'blocked',
		});
	});

	it('keeps keys that match no listed tool and leaves raw keys alone', () => {
		expect(
			normalizeMcpToolKeys({ typo: 'blocked', list_x: 'require_approval' }, ['list_x'], 'srv'),
		).toEqual({ typo: 'blocked', list_x: 'require_approval' });
	});

	it.each(['blocked', 'always_allow'] as const)(
		'keeps %s only on the exactly named tool',
		(permission) => {
			expect(normalizeMcpToolKeys({ srv_list: permission }, ['list', 'srv_list'], 'srv')).toEqual({
				srv_list: permission,
			});
		},
	);

	it('changes nothing without a server name', () => {
		expect(normalizeMcpToolKeys({ srv_x: 'blocked' }, ['x'], undefined)).toEqual({
			srv_x: 'blocked',
		});
	});
});

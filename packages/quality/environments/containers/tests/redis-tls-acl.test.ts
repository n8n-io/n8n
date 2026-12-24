import { describe, expect, test } from 'vitest';

import { parseRedisClientList } from '../services/redis';

describe('parseRedisClientList', () => {
	test('parses IPv4 and IPv6 CLIENT LIST lines into structured records', () => {
		const raw = [
			'id=3 addr=172.20.0.4:48122 laddr=172.20.0.2:6380 fd=11 name=bull age=12 idle=0 flags=N db=0 cmd=ping user=n8n_acl resp=2',
			'',
			'id=4 addr=[::1]:51234 laddr=[::1]:6380 fd=12 name= age=1 idle=0 flags=N db=0 cmd=client|list user=n8n_acl resp=2',
		].join('\n');

		const clients = parseRedisClientList(raw);
		expect(clients).toHaveLength(2);
		expect(clients[0]).toMatchObject({
			id: '3',
			addr: '172.20.0.4:48122',
			laddr: '172.20.0.2:6380',
			localPort: 6380,
			name: 'bull',
			user: 'n8n_acl',
			cmd: 'ping',
			flags: 'N',
		});
		expect(clients[1]).toMatchObject({
			id: '4',
			laddr: '[::1]:6380',
			localPort: 6380,
			user: 'n8n_acl',
			cmd: 'client|list',
		});
	});
});

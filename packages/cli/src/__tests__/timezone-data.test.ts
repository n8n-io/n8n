import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

describe('generated timezone data', () => {
	const filePath = fileURLToPath(new URL('../../dist/timezones.json', import.meta.url));
	const { data } = JSON.parse(readFileSync(filePath, 'utf8')) as {
		data: Record<string, string>;
	};

	it('includes the required timezone identifiers', () => {
		expect(data).toHaveProperty('Etc/UTC');
		expect(data).toHaveProperty('Etc/GMT');
		expect(data).toHaveProperty('Australia/Melbourne');
	});

	it('contains only valid timezone identifiers', () => {
		for (const timezone of Object.keys(data)) {
			expect(
				() => new Intl.DateTimeFormat('en', { timeZone: timezone }),
				`Invalid timezone identifier: ${timezone}`,
			).not.toThrow();
		}
	});
});

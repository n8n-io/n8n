import { rawTimeZones } from '@vvo/tzdb';
import { describe, expect, it } from 'vitest';

import { buildTimezoneData } from '../../scripts/timezone-data.mjs';

describe('buildTimezoneData', () => {
	const data = buildTimezoneData(rawTimeZones);

	it('includes the required timezone identifiers', () => {
		expect(data).toHaveProperty('Etc/UTC');
		expect(data).toHaveProperty('Etc/GMT');
		expect(data).toHaveProperty('Australia/Melbourne');
	});

	it('uses the identifier with spaces as the label', () => {
		expect(data['America/New_York']).toBe('America/New York');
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

import { expect, test } from 'vitest';

import { parseStackEnv } from '../n8n-start-stack';

test('keeps empty values and embedded equals signs but ignores malformed assignments', () => {
	expect(parseStackEnv(['EMPTY=', 'VALUE=a=b', 'MISSING', '=no-key'])).toEqual({
		EMPTY: '',
		VALUE: 'a=b',
	});
});

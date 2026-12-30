import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkNodeIcons } from '../../../scripts/check-node-icons';
import { nodeIconNames } from './node-icon-names';

describe('nodeIconNames', () => {
	it('has exactly one SVG in nodes/ for each name', () => {
		const nodesDir = join(dirname(fileURLToPath(import.meta.url)), 'nodes');

		expect(() => checkNodeIcons(nodesDir, nodeIconNames)).not.toThrow();
	});
});

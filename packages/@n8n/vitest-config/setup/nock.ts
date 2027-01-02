import { createRequire } from 'node:module';
import { join } from 'node:path';

const nock = createRequire(join(process.cwd(), 'noop.js'))('nock');

// A shared worker keeps `nock` loaded, so activate it again for each test file that imports it.
if (!nock.isActive()) nock.activate();

export const { back } = nock;
export default nock;

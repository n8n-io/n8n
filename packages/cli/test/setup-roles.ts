import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(__filename);
// An import of this file makes a second copy of the roles. Load the copy that `@n8n/db` uses.
const constants = path.join(path.dirname(require.resolve('@n8n/db')), 'constants.js');
const { ALL_BUILTIN_ROLES } = require(constants) as typeof import('@n8n/db');

const worker = globalThis as typeof globalThis & { n8nTestRoles?: string };

// `mock({ role: GLOBAL_OWNER_ROLE })` changes the role itself, and a shared worker keeps the role.
worker.n8nTestRoles ??= JSON.stringify(ALL_BUILTIN_ROLES);
const original = JSON.parse(worker.n8nTestRoles) as typeof ALL_BUILTIN_ROLES;

for (const [slug, role] of Object.entries(ALL_BUILTIN_ROLES)) {
	for (const key of Object.keys(role))
		if (!(key in original[slug])) Reflect.deleteProperty(role, key);
	Object.assign(role, original[slug]);
}

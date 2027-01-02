import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(__filename);
// An import of this file makes a second copy of the roles. Load the copy that `@n8n/db` uses.
const constants = path.join(path.dirname(require.resolve('@n8n/db')), 'constants.js');
const { ALL_BUILTIN_ROLES } = require(constants) as typeof import('@n8n/db');

// `mock<User>({ role: GLOBAL_OWNER_ROLE })` writes to the role, and other test files use the same
// object. A frozen role makes that test fail. Use `Object.assign(mock<User>(), { role })`.
for (const role of Object.values(ALL_BUILTIN_ROLES)) {
	role.scopes.forEach(Object.freeze);
	Object.freeze(role.scopes);
	Object.freeze(role);
}

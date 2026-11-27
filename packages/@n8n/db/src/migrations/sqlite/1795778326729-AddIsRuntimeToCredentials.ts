import { AddIsRuntimeToCredentials1795778326729 as BaseMigration } from '../common/1795778326729-AddIsRuntimeToCredentials';

// credentials_entity has incoming cascading foreign keys, so SQLite must not
// enforce them while it recreates the table.
export class AddIsRuntimeToCredentials1795778326729 extends BaseMigration {
	withFKsDisabled = true as const;
}

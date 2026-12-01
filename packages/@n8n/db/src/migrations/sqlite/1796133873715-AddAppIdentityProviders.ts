import { AddAppIdentityProviders1796133873715 as BaseMigration } from '../common/1796133873715-AddAppIdentityProviders';

/**
 * SQLite variant: `down()` drops a column with a foreign key, which recreates the `app` table.
 * `app_version` references it with CASCADE, so foreign keys stay off.
 */
export class AddAppIdentityProviders1796133873715 extends BaseMigration {
	withFKsDisabled = true as const;
}

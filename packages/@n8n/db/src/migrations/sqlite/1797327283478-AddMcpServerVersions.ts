import { AddMcpServerVersions1797327283478 as BaseMigration } from '../common/1797327283478-AddMcpServerVersions';

/**
 * The migration rebuilds `mcp_server` and `mcp_server_tool` on SQLite. Other tables refer to both
 * with `ON DELETE CASCADE` or `SET NULL`, so foreign keys stay off during the rebuild.
 */
export class AddMcpServerVersions1797327283478 extends BaseMigration {
	withFKsDisabled = true as const;
}

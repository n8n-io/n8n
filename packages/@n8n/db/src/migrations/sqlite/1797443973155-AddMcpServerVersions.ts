<<<<<<<< HEAD:packages/@n8n/db/src/migrations/sqlite/1797451109202-AddMcpServerVersions.ts
import { AddMcpServerVersions1797451109202 as BaseMigration } from '../common/1797451109202-AddMcpServerVersions';
========
import { AddMcpServerVersions1797443973155 as BaseMigration } from '../common/1797443973155-AddMcpServerVersions';
>>>>>>>> 2a3da04dccc:packages/@n8n/db/src/migrations/sqlite/1797443973155-AddMcpServerVersions.ts

/**
 * The migration rebuilds `mcp_server` and `mcp_server_tool` on SQLite. Other tables refer to both
 * with `ON DELETE CASCADE` or `SET NULL`, so foreign keys stay off during the rebuild.
 */
<<<<<<<< HEAD:packages/@n8n/db/src/migrations/sqlite/1797451109202-AddMcpServerVersions.ts
export class AddMcpServerVersions1797451109202 extends BaseMigration {
========
export class AddMcpServerVersions1797443973155 extends BaseMigration {
>>>>>>>> 2a3da04dccc:packages/@n8n/db/src/migrations/sqlite/1797443973155-AddMcpServerVersions.ts
	withFKsDisabled = true as const;
}

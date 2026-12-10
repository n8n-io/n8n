import { AddCollectionMcpServerToolKind1796933445863 as BaseMigration } from '../common/1796933445863-AddCollectionMcpServerToolKind';

/** Changing a check recreates `mcp_server_tool` on SQLite. `mcp_server_tool_call.toolId` points at it, so keep those links. */
export class AddCollectionMcpServerToolKind1796933445863 extends BaseMigration {
	withFKsDisabled = true as const;
}

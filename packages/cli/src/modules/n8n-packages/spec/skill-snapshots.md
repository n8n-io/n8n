# Skill snapshots in package format 3

Format 3 adds saved Skill snapshots. Formats 1 and 2 keep their existing contracts.
`snapshotPackageManifestSchema` validates format 3. `packageManifestSchema` accepts
only formats 1 and 2. Production import rejects format 3 with update guidance.
The snapshot parser has no persistence dependencies. Connect the complete import
path before adding format 3 to the production reader or enabling an exporter.

The manifest keeps one entry per Skill. Each `skill.json` contains:

- `id`: the source Skill ID.
- `scope`: `project` or `instance`.
- `snapshots`: the required saved snapshots, each with `versionId`, `skill`, and
  `frontmatter`. The Skill body includes its own supporting files.
- `currentVersionId`: the included source current snapshot. This field is required
  for a follower or a directly selected Skill. A package with only pins can omit it.

A snapshot's `versionId` is its portable identity: export `originVersionId ?? id`.
It is a UUID, normalized to lowercase on read. It is unique within a Skill.
Local version numbers and content hashes are not identities. The parser rejects
invalid content. It does not trim names or change snapshot contents.

Agent `config.skills` references keep the shape `{ type: 'skill', id, versionId? }`.
An absent `versionId` follows current. A present `versionId` pins the portable
snapshot identity within that Skill. Both draft pins and published pins use this
representation. The importer must map it to a destination version ID before save.
Several Agents can reference the same snapshot. A snapshot in another Skill does
not satisfy a reference.

`parseSkillSnapshotPackage` reads all listed Skill and Agent files and checks their
snapshot references. It returns package data for planning, not prepared entities
for persistence. The import path must also run the existing checks for Agent
metadata, bodies, schedules, ownership, permissions, and package layout.

Saved snapshots from a synced source use this same contract. They carry no source
connection, credentials, cursor, or pending sync state. User and system version
notes are not part of the snapshot contract.

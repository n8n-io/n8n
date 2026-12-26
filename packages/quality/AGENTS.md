# Quality engineering instructions

Read root `AGENTS.md` first; use `packages/quality/README.md` as the area index.

- Keep suites in their owning area and reuse exported runner configs/fixtures.
- Keep package names, `pnpm --filter` commands, and benchmark methods comparable
  when moving files; do not mix path moves with behavior changes.
- Compare efficiency benchmarks only on the same machine, workload, and process
  profile; prefer local measurements that avoid rebuilding the n8n Docker image.
- On package moves, update workspace discovery, CI paths, test-impact rules,
  `OWNERS`, docs, and the lockfile.

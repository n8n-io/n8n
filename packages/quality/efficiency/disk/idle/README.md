# Measure idle disk writes

Use these baselines to find disk writes that an idle n8n makes when nothing runs.
On SQLite, each commit is a disk write. A background task that commits every few seconds therefore adds a fixed write load to every instance.
The setup, the test image and the resource limits are the same as for the [idle memory baselines](../../memory/idle/README.md).

Run the baselines from the repository root:

```bash
pnpm --filter @n8n/efficiency test:disk
```

**Verify:** Each profile passes and attaches two disk-write measurements.
The suite waits 30 seconds after startup. Then it reads the write counters in `/sys/fs/cgroup/io.stat` of the n8n main container two times, 60 seconds apart.
It reports write operations per second and KiB written per second.
A profile fails when its write operations per second go above the limit in its spec.
The `idle` profile runs with the default modules. The `idle-no-execution-ledger` profile turns off the `execution-ledger` module, for comparison.

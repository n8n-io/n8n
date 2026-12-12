// The module's public entry for consumers. The shell imports the descriptor from
// `./instance-registry.module` instead. Export here anything else the shell (or a test) needs:
// deep paths into `src/` are not part of the contract.
export { InstanceRegistryModule } from './instance-registry.module';
export { useInstanceRegistryStore } from './instance-registry.store';

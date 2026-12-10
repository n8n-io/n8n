/**
 * The clearance brand. It lives in its own module that no barrel re-exports and
 * that lint lets only the clearance and the minter import. The symbol is the
 * one thing that makes an `AgentAccessClearance` unforgeable.
 */
export const brand = Symbol('agentAccessCleared');

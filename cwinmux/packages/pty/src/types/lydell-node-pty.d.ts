/**
 * @lydell/node-pty is an API-compatible node-pty fork that ships per-platform
 * prebuilt binaries as optionalDependencies (used here only as the Linux
 * dev/e2e fallback — see loadPtyModule in in-process-session-host.ts). It
 * publishes no bundled types under this name, so declare it and cast at the
 * import site to node-pty's types.
 */
declare module "@lydell/node-pty";

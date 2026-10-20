#!/usr/bin/env node
// Entry point for the kfb CLI. Node >= 22.18 runs the TypeScript sources directly (type stripping), so this shim
// only checks the runtime and hands over to src/cli/main.ts.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`kfb needs Node.js 22.18 or later; this is ${process.versions.node}.`);
  process.exit(2);
}
const { main } = await import('../src/cli/main.ts');
process.exitCode = await main(process.argv.slice(2));

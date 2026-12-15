// Preflight for npm scripts. Kept as CommonJS with ES5 syntax on purpose:
// it must still parse and run on the old Node versions it exists to reject.
var major = parseInt(process.versions.node.split('.')[0], 10);
if (major < 22) {
  console.error('Muse needs Node 22 or newer, but this shell is running Node ' + process.versions.node + '. Run "nvm use" in the repo (it reads .nvmrc) or install Node 22.');
  process.exit(1);
}

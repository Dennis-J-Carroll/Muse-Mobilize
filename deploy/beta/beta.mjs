#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createOps } from './ops.mjs';

const HELP = `MM-beta: one private Muse per writer. Run on the server with sudo.

  beta init --domain example.com --team NAME --tunnel ID --host-writer NAME
            [--model gemini-3.7-flash] [--feedback URL] [--privacy URL] [--alert URL]
  beta add NAME --email ADDRESS --aud TAG --image muse-beta:VERSION
  beta set [any init option]           Change a setting, such as --tunnel ID
  beta build VERSION                   Build muse-beta:VERSION from the downloaded code
  beta status                          Show every writer
  beta up                              Mount disks and start every copy
  beta update NAME|--all --image muse-beta:VERSION
  beta init-backups                    Create the backup store, once
  beta backup NAME|--all
  beta snapshots NAME                  List a writer's backups
  beta restore NAME [--snapshot ID]    Replace a writer's files with a backup
  beta import NAME FILE.zip            Restore a large backup file as a new project
  beta recover                         Bring back the writer list on a new server
  beta remove NAME [--without-final-backup]
                                       Close access; keep files and backups
  beta destroy NAME --confirm NAME     Permanently erase a removed writer

See deploy/beta/README.md.`;

const text = { type: 'string' };
let current, interrupted = false;

/** The first Ctrl-C stops the current step. Cleanup, such as restarting a copy, still runs. */
function interrupt() {
  if (interrupted) return;
  interrupted = true;
  console.error('Stopping safely. Please wait.');
  current?.kill('SIGTERM');
}
const run = (program, args, { env } = {}) => new Promise((resolve, reject) => {
  current = execFile(program, args, { env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 },
    (error, stdout) => error ? reject(error) : resolve({ stdout }));
});

async function main() {
  const { positionals: [command, name, file, ...extra], values } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, all: { type: 'boolean' },
    domain: text, team: text, tunnel: text, 'host-writer': text, model: text, feedback: text, privacy: text, alert: text,
    email: text, aud: text, image: text, snapshot: text, confirm: text, 'without-final-backup': { type: 'boolean' },
  } });
  if (values.help || !command) { console.log(HELP); return; }
  if (extra.length || (file && command !== 'import')) throw new Error('Too many words. Run "beta --help".');
  const ops = createOps({
    fetch, log: line => console.log(line), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    run, interrupted: () => interrupted,
  });
  const target = values.all ? '--all' : name;
  const required = (value, label) => { if (!value) throw new Error(`Missing ${label}. Run "beta --help".`); return value; };
  const settings = { domain: values.domain, team: values.team, tunnelId: values.tunnel, hostWriter: values['host-writer'],
    googleModel: values.model, feedbackUrl: values.feedback, privacyUrl: values.privacy, alertUrl: values.alert };
  const commands = {
    init: () => ops.init({ ...settings, googleModel: values.model ?? 'gemini-3.7-flash' }),
    set: () => ops.set(settings),
    build: () => { process.umask(0o022); return ops.build(required(name, 'version'), fileURLToPath(new URL('../..', import.meta.url))); }, // Muse must be able to read its own code.
    'init-backups': () => ops.initBackups(),
    snapshots: () => ops.snapshots(required(name, 'writer name')),
    recover: () => ops.recover(),
    add: () => ops.add({ name: required(name, 'writer name'), email: values.email, aud: values.aud, image: values.image }),
    status: () => ops.status(),
    up: () => ops.up(),
    update: () => ops.update(required(target, 'writer name or --all'), values.image),
    backup: () => ops.backup(required(target, 'writer name or --all')),
    restore: () => ops.restore(required(name, 'writer name'), values.snapshot),
    import: () => ops.importArchive(required(name, 'writer name'), required(file, 'backup file')),
    remove: () => ops.remove(required(name, 'writer name'), { withoutBackup: values['without-final-backup'] }),
    destroy: () => ops.destroy(required(name, 'writer name'), { confirm: values.confirm }),
  };
  if (!Object.hasOwn(commands, command)) throw new Error(`Unknown command "${command}". Run "beta --help".`);
  if (process.getuid() !== 0) throw new Error('Run this with sudo on the MM-beta server.');
  process.umask(0o077);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, interrupt);
  await commands[command]();
}

main().catch(error => { console.error(`beta: ${error.message}`); process.exitCode = 1; });

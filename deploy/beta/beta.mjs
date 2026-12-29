#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { createOps } from './ops.mjs';

const HELP = `MM-beta: one private Muse per writer. Run on the server with sudo.

  beta init --domain example.com --team NAME --tunnel ID --host-writer NAME
            [--model gemini-3.7-flash] [--feedback URL] [--privacy URL] [--alert URL]
  beta add NAME --email ADDRESS --aud TAG --image muse-beta:VERSION
  beta status                          Show every writer
  beta up                              Mount disks and start every copy
  beta update NAME|--all --image muse-beta:VERSION
  beta backup NAME|--all
  beta restore NAME [--snapshot ID]    Replace a writer's files with a backup
  beta import NAME FILE.zip            Restore a large backup file as a new project
  beta remove NAME                     Close access; keep files and backups
  beta destroy NAME --confirm NAME     Permanently erase a removed writer

See deploy/beta/README.md.`;

const text = { type: 'string' };
const exec = promisify(execFile);

async function main() {
  const { positionals: [command, name, file, ...extra], values } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, all: { type: 'boolean' },
    domain: text, team: text, tunnel: text, 'host-writer': text, model: text, feedback: text, privacy: text, alert: text,
    email: text, aud: text, image: text, snapshot: text, confirm: text,
  } });
  if (values.help || !command) { console.log(HELP); return; }
  if (extra.length || (file && command !== 'import')) throw new Error('Too many words. Run "beta --help".');
  const ops = createOps({
    fetch, log: line => console.log(line), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    run: (program, args, { env } = {}) => exec(program, args, { env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 }),
  });
  const target = values.all ? '--all' : name;
  const required = (value, label) => { if (!value) throw new Error(`Missing ${label}. Run "beta --help".`); return value; };
  const commands = {
    init: () => ops.init({ domain: values.domain, team: values.team, tunnelId: values.tunnel, hostWriter: values['host-writer'],
      googleModel: values.model ?? 'gemini-3.7-flash', feedbackUrl: values.feedback, privacyUrl: values.privacy, alertUrl: values.alert }),
    add: () => ops.add({ name: required(name, 'writer name'), email: values.email, aud: values.aud, image: values.image }),
    status: () => ops.status(),
    up: () => ops.up(),
    update: () => ops.update(required(target, 'writer name or --all'), values.image),
    backup: () => ops.backup(required(target, 'writer name or --all')),
    restore: () => ops.restore(required(name, 'writer name'), values.snapshot),
    import: () => ops.importArchive(required(name, 'writer name'), required(file, 'backup file')),
    remove: () => ops.remove(required(name, 'writer name')),
    destroy: () => ops.destroy(required(name, 'writer name'), { confirm: values.confirm }),
  };
  if (!Object.hasOwn(commands, command)) throw new Error(`Unknown command "${command}". Run "beta --help".`);
  if (process.getuid() !== 0) throw new Error('Run this with sudo on the MM-beta server.');
  process.umask(0o077);
  await commands[command]();
}

main().catch(error => { console.error(`beta: ${error.message}`); process.exitCode = 1; });

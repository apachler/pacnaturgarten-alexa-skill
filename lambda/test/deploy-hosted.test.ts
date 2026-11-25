// scripts/deploy-hosted.mjs merges the console's testing instructions, which can hold the
// reviewers' password, into a copy in a temp work dir. That copy must not outlive the run, also
// when the deploy fails: the script is run here against a local hosted checkout with fake `ask`
// and `npm` commands and an upload URL that answers 500.
import { execFile } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..');
const SECRET = 'Passwort: reviewer-secret-4711';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup.splice(0)) c();
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'deploy-hosted-test-'));
  cleanup.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

function git(cwd: string, ...args: string[]) {
  return new Promise<string>((resolve, reject) =>
    execFile('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'init.defaultBranch=master', ...args], { cwd }, (err, out) =>
      err ? reject(err) : resolve(out),
    ),
  );
}

/** A hosted checkout on master, in sync with a local bare origin, as `ask init` leaves it. */
async function hostedCheckout(base: string): Promise<string> {
  const origin = join(base, 'origin.git');
  const hosted = join(base, 'hosted');
  await git(base, 'init', '--bare', '-q', origin);
  await git(base, 'clone', '-q', origin, hosted);
  mkdirSync(join(hosted, '.ask'));
  writeFileSync(join(hosted, '.ask', 'ask-states.json'), JSON.stringify({ profiles: { default: { skillId: 'amzn1.ask.skill.test' } } }));
  cpSync(join(root, 'skill-package'), join(hosted, 'skill-package'), { recursive: true });
  await git(hosted, 'add', '-A');
  await git(hosted, 'commit', '-q', '-m', 'init');
  await git(hosted, 'push', '-q', 'origin', 'HEAD:master');
  return hosted;
}

/** `ask smapi …` and `npm …` stand-ins: the console holds instructions with the secret. */
function fakeBin(base: string, uploadUrl: string): string {
  const bin = join(base, 'bin');
  mkdirSync(bin);
  const repoText = JSON.parse(readFileSync(join(root, 'skill-package', 'skill.json'), 'utf8')).manifest.publishingInformation.testingInstructions;
  const answers = {
    'get-skill-manifest': { manifest: { publishingInformation: { testingInstructions: `${repoText}\n${SECRET}` } } },
    'create-upload-url': { uploadUrl },
  };
  writeFileSync(
    join(bin, 'ask'),
    `#!/usr/bin/env node\nconst a = ${JSON.stringify(answers)};\nconst r = a[process.argv[3]];\nif (!r) { console.error('fake ask: unexpected ' + process.argv.slice(2).join(' ')); process.exit(2); }\nconsole.log(JSON.stringify(r));\n`,
  );
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'ask'), 0o755);
  chmodSync(join(bin, 'npm'), 0o755);
  return bin;
}

function uploadServer(status: number): Promise<{ url: string; puts: () => number }> {
  let puts = 0;
  const server: Server = createServer((req, res) => {
    if (req.method === 'PUT') puts += 1;
    req.resume();
    req.on('end', () => res.writeHead(status).end());
  });
  cleanup.push(() => server.close());
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/upload`, puts: () => puts })),
  );
}

describe('deploy:hosted', () => {
  it('a failed upload exits 1 and leaves no work dir with the merged instructions behind', async () => {
    const base = tempDir();
    const scriptTmp = join(base, 'tmp');
    mkdirSync(scriptTmp);
    const hosted = await hostedCheckout(base);
    const upload = await uploadServer(500);
    const bin = fakeBin(base, upload.url);

    const run = await new Promise<{ code: number | null; out: string }>((resolve) => {
      execFile(
        process.execPath,
        [join(root, 'scripts', 'deploy-hosted.mjs'), hosted, '--yes', '--allow-dirty'],
        { cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: scriptTmp }, timeout: 20_000 },
        (err, stdout, stderr) => resolve({ code: err ? ((err as { code?: number }).code ?? null) : 0, out: stdout + stderr }),
      );
    });

    expect(run.out).toContain('upload of skill-package failed: HTTP 500');
    expect(run.code).toBe(1);
    expect(upload.puts()).toBe(1);
    expect(readdirSync(scriptTmp)).toEqual([]);
    expect(readFileSync(join(hosted, 'skill-package', 'skill.json'), 'utf8')).not.toContain(SECRET);
    expect(run.out).not.toContain(SECRET);
    expect(existsSync(join(hosted, '.ask', 'ask-states.json'))).toBe(true);
  });
});

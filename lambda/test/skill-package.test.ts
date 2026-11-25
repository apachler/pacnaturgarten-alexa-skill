// scripts/skill-package.mjs builds the upload zip for deploy:hosted. The console's testing
// instructions can hold the reviewers' password, so they must reach the zip and never a file in
// the hosted checkout, whose working tree outlives the deploy.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSkillPackageZip } from '../../scripts/skill-package.mjs';

const repoPackage = join(__dirname, '..', '..', 'skill-package');
const repoInstructions: string = JSON.parse(readFileSync(join(repoPackage, 'skill.json'), 'utf8')).manifest.publishingInformation
  .testingInstructions;
const SECRET = 'Passwort: reviewer-secret-4711';

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'skill-package-test-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Every file under `dir` with its bytes and mode, to compare a tree before and after. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[relative(dir, p)] = `${statSync(p).mode.toString(8)} ${readFileSync(p).toString('base64')}`;
    }
  };
  walk(dir);
  return out;
}

/** A hosted checkout's skill-package, as stage:hosted leaves it. */
function hostedCheckout(): string {
  const hosted = tempDir();
  cpSync(repoPackage, join(hosted, 'skill-package'), { recursive: true });
  return hosted;
}

const zippedManifest = (zipFile: string) => JSON.parse(execFileSync('unzip', ['-p', zipFile, 'skill.json'], { encoding: 'utf8' }));

describe('deploy:hosted skill-package zip', () => {
  it('carries the console’s testing instructions in the zip and writes nothing into the hosted checkout', () => {
    expect(repoInstructions.length).toBeGreaterThan(0);
    const hosted = hostedCheckout();
    const before = snapshot(hosted);
    expect(Object.keys(before).length).toBeGreaterThan(1);

    const { zipFile, instructions } = buildSkillPackageZip({
      skillPackageDir: join(hosted, 'skill-package'),
      workDir: tempDir(),
      consoleInstructions: `${repoInstructions}\n${SECRET}`,
    });

    expect(instructions).toBe('console');
    expect(zippedManifest(zipFile).manifest.publishingInformation.testingInstructions).toContain(SECRET);
    expect(snapshot(hosted)).toEqual(before);
    expect(JSON.stringify(snapshot(hosted))).not.toContain(Buffer.from(SECRET).toString('base64'));
  });

  it('imports the repo text when the console’s text does not extend it, and says so', () => {
    const hosted = hostedCheckout();
    const before = snapshot(hosted);
    const { zipFile, instructions } = buildSkillPackageZip({
      skillPackageDir: join(hosted, 'skill-package'),
      workDir: tempDir(),
      consoleInstructions: 'something else entirely',
    });
    expect(instructions).toBe('replaced');
    expect(zippedManifest(zipFile).manifest.publishingInformation.testingInstructions).toBe(repoInstructions);
    expect(snapshot(hosted)).toEqual(before);
  });

  it('zips the whole skill-package', () => {
    const hosted = hostedCheckout();
    const { zipFile, instructions } = buildSkillPackageZip({ skillPackageDir: join(hosted, 'skill-package'), workDir: tempDir() });
    expect(instructions).toBe('repo');
    const listed = execFileSync('unzip', ['-Z1', zipFile], { encoding: 'utf8' }).split('\n').filter((l) => l && !l.endsWith('/'));
    expect(listed.sort()).toEqual(Object.keys(snapshot(join(hosted, 'skill-package'))).sort());
  });
});

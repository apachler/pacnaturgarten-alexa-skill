// Builds the skill-package zip for the SMAPI import, used by scripts/deploy-hosted.mjs.
//
// The reviewers' credentials for account linking are added to the testing instructions in the
// console (Distribution → Privacy & Compliance), never in the repo. The import would replace them
// with the repo's text, so the console's text is kept when it still contains the repo's text (it
// only adds to it). That text holds a password: it is merged only into a copy of skill-package in
// `workDir`, which the caller deletes, and never into the hosted checkout, whose files outlive the
// deploy. Its content is never printed.
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @param {{ skillPackageDir: string, workDir: string, consoleInstructions?: string }} o
 * @returns {{ zipFile: string, instructions: 'repo' | 'console' | 'replaced' }} which testing
 *   instructions the zip carries: the repo's, the console's (they add to the repo's), or the
 *   repo's replacing a console text that differs from them.
 */
export function buildSkillPackageZip({ skillPackageDir, workDir, consoleInstructions = '' }) {
  const copy = join(workDir, 'skill-package');
  cpSync(skillPackageDir, copy, { recursive: true });
  const manifestFile = join(copy, 'skill.json');
  const local = JSON.parse(readFileSync(manifestFile, 'utf8'));
  const repoInstructions = local.manifest?.publishingInformation?.testingInstructions ?? '';

  let instructions = 'repo';
  if (consoleInstructions && consoleInstructions !== repoInstructions) {
    if (consoleInstructions.includes(repoInstructions)) {
      local.manifest.publishingInformation.testingInstructions = consoleInstructions;
      writeFileSync(manifestFile, JSON.stringify(local, null, 2) + '\n', { mode: 0o600 });
      instructions = 'console';
    } else {
      instructions = 'replaced';
    }
  }

  const zipFile = join(workDir, 'skill-package.zip');
  execFileSync('zip', ['-q', '-r', zipFile, '.'], { cwd: copy });
  return { zipFile, instructions };
}

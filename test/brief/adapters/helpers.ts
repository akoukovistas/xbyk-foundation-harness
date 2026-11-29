// Fixtures for the adapter tests. test/fixtures/crawl is a synthetic crawl in the capture format (invented brand, no
// third-party content) with a Markdown content model beside it. The secrets a real project folder holds are planted at
// test time only: some of their names are gitignored, and none of them belongs in the repository even as a decoy.
import { cp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { prepareBrief, type PrepareResult } from '../../../src/brief/adapters/index.ts';
import { REPO_ROOT } from '../../../src/packs/loader.ts';
import { tempDir } from '../helpers.ts';

export const CRAWL_FIXTURE = path.join(REPO_ROOT, 'test', 'fixtures', 'crawl');
export const SECRET_MARKER = 'fixture-secret-never-copied';

/** A writable copy of the crawl fixture with secrets planted where a real project has them. */
export async function crawlProject(t: { after: (fn: () => Promise<void>) => void }): Promise<{ root: string; project: string }> {
  const root = await tempDir(t);
  const project = path.join(root, 'project');
  await cp(CRAWL_FIXTURE, project, { recursive: true });
  const plant = async (relative: string, text: string) => {
    const file = path.join(project, ...relative.split('/'));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text, 'utf8');
  };
  await plant('appsettings.json', JSON.stringify({ ConnectionStrings: { CMSConnectionString: `Password=${SECRET_MARKER}` } }));
  await plant('appsettings.Development.json', JSON.stringify({ CMSHashStringSalt: SECRET_MARKER }));
  await plant('.xbyk/state.json', JSON.stringify({ licenseKey: SECRET_MARKER }));
  await plant('license.txt', SECRET_MARKER);
  await plant('Backup.bacpac', SECRET_MARKER);
  await plant('DeploymentPackage.zip', SECRET_MARKER);
  // Inside the crawl too: a secret-shaped name is skipped wherever it sits.
  await plant('crawl/assets/license.txt', SECRET_MARKER);
  return { root, project };
}

export async function writeText(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, 'utf8');
}

/** kfb prepare --source crawl:<location>. */
export async function prepareCrawl(brief: string, location: string, options: { brand?: string; prefix?: string } = {}): Promise<PrepareResult> {
  return prepareBrief(brief, { source: `crawl:${location}`, ...options });
}

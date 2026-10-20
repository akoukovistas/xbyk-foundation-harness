// Add-AssetPublishItem (POC scripts/modules/workspace.psm1): makes `dotnet publish` copy the content item asset files
// to the lowercase `assets/contentitems` path Xperience reads. Content item assets live under ~/assets/contentitems,
// which the Web SDK does not publish: deltasite on Azure App Service (Linux) served every image as 404.
import { readFile, writeFile } from 'node:fs/promises';

const ITEM = '<None Include="assets/contentitems/**" CopyToPublishDirectory="PreserveNewest" Link="assets/contentitems/%(RecursiveDir)%(Filename)%(Extension)" />';
const NONE_INCLUDE = /<None\b[^>]*?\sInclude\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * Returns true when the project file was changed. The POC loads the csproj into an XmlDocument and saves it, which
 * re-indents the whole file; this inserts the same ItemGroup as text before `</Project>` and leaves the rest of the
 * file as it was. For a project file already in the two-space form `dotnet new` writes, the result is the same.
 */
export async function addAssetPublishItem(csprojPath: string): Promise<boolean> {
  const raw = await readFile(csprojPath, 'utf8');
  const bom = raw.startsWith('﻿') ? '﻿' : '';
  const text = raw.slice(bom.length);
  const withoutComments = text.replace(/<!--[\s\S]*?-->/g, '');
  for (const match of withoutComments.matchAll(NONE_INCLUDE)) {
    if (/^assets[\\/]contentitems/i.test(match[1] ?? match[2] ?? '')) return false;
  }
  const close = text.lastIndexOf('</Project>');
  if (close < 0) throw new Error(`${csprojPath} has no </Project> element to add the asset publish item to.`);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const before = text.slice(0, close).replace(/[ \t\r\n]+$/, '');
  const updated = `${before}${eol}  <ItemGroup>${eol}    ${ITEM}${eol}  </ItemGroup>${eol}</Project>`;
  await writeFile(csprojPath, bom + updated, 'utf8');
  return true;
}

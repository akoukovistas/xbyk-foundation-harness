import assert from 'node:assert/strict';
import { test } from 'node:test';

import { installedTemplateVersion } from '../../src/platform/dotnet-templates.ts';

const LISTING = [
  'Currently installed items:',
  '   Microsoft.DotNet.Web.Spa.ProjectTemplates',
  '      Version: 31.8.4',
  '      Details:',
  '   Kentico.Xperience.Templates',
  '      Version: 30.11.0',
  '      Details:',
  '',
].join('\r\n');

test('reads the version listed under the Kentico package, not another package\'s (POC #10 item 8)', () => {
  // The POC's check accepted 31.8.4 here: the name and the version string each appear somewhere.
  assert.equal(installedTemplateVersion(LISTING), '30.11.0');
});

test('reads the old package::version form, and null when the package is not listed', () => {
  assert.equal(installedTemplateVersion('Kentico.Xperience.Templates::31.8.4 (dotnet new uninstall Kentico.Xperience.Templates)'), '31.8.4');
  assert.equal(installedTemplateVersion('Currently installed items:\n   Microsoft.DotNet.Common.ItemTemplates\n      Version: 31.8.4\n'), null);
});

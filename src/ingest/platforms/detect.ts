// Which platform a source project is, from evidence in its files: package references, assembly versions and the
// folders each platform is known by. The first platform with evidence wins; `unknown` still gets a code-only inventory.
import { existsSync } from 'node:fs';
import path from 'node:path';

import { readText } from '../files.ts';
import type { Platform } from '../inventory.ts';

export interface Detection {
  platform: Platform;
  version: string | null;
  evidence: string[];
}

function compareDotted(left: string, right: string): number {
  const a = left.split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
  const b = right.split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
}

const KENTICO_PACKAGE = /<(?:PackageReference|package)\s+(?:Include|id)="(Kentico\.Xperience\.(?:AspNetCore\.WebApp|Libraries|WebApp)|Kentico\.Libraries|Kentico\.Content\.Web\.Mvc)"\s+[Vv]ersion="([^"]+)"/gi;

/** Detects the platform from the project files already listed (relative paths). */
export async function detectPlatform(root: string, files: readonly string[]): Promise<Detection> {
  const evidence: string[] = [];
  // The highest Kentico version any project references: a solution's projects can lag behind its live site.
  let kentico: string | null = null;
  for (const file of files.filter((f) => /\.csproj$|(^|\/)packages\.config$/i.test(f))) {
    const text = await readText(root, file);
    for (const match of text.matchAll(KENTICO_PACKAGE)) {
      const [, name, version] = match;
      evidence.push(`${file}: ${name} ${version}`);
      if (kentico === null || compareDotted(version, kentico) > 0) kentico = version;
    }
  }
  if (kentico !== null) {
    const major = Number(kentico.split('.')[0]);
    if (major === 13) return { platform: 'kx13', version: kentico, evidence };
    if (major === 12) return { platform: 'kx12', version: kentico, evidence };
    if (major >= 26) return { platform: 'xbyk', version: kentico, evidence };
  }
  if (files.some((f) => /(^|\/)Lib\/CMS\.DocumentEngine\.dll$/i.test(f))) {
    const assemblyInfo = files.find((f) => /GlobalAssemblyInfo\.cs$/i.test(f));
    const version = assemblyInfo ? /AssemblyInformationalVersion\("([^"]+)"\)/.exec(await readText(root, assemblyInfo))?.[1] ?? null : null;
    evidence.push('Lib/CMS.DocumentEngine.dll (Kentico assemblies referenced from Lib/)');
    if (version?.startsWith('13.')) return { platform: 'kx13', version, evidence };
    if (version?.startsWith('12.')) return { platform: 'kx12', version, evidence };
  }
  for (const file of files.filter((f) => /\.csproj$/i.test(f))) {
    const umbraco = /<PackageReference\s+Include="Umbraco\.Cms(?:\.[\w.]+)?"\s+Version="([^"]+)"/i.exec(await readText(root, file));
    if (umbraco) return { platform: 'umbraco', version: umbraco[1], evidence: [`${file}: Umbraco.Cms ${umbraco[1]}`] };
  }
  const wpConfig = files.find((f) => /(^|\/)wp-config(-sample)?\.php$/i.test(f));
  if (wpConfig || existsSync(path.join(root, 'wp-content'))) {
    const versionFile = files.find((f) => /(^|\/)wp-includes\/version\.php$/i.test(f));
    const version = versionFile ? /\$wp_version\s*=\s*'([^']+)'/.exec(await readText(root, versionFile))?.[1] ?? null : null;
    return { platform: 'wordpress', version, evidence: [wpConfig ?? 'wp-content/'] };
  }
  return { platform: 'unknown', version: null, evidence };
}

// Deterministic remedies for a source that will not restore here, applied before any agent is asked. The common
// case: an integration project (a CRM sync, a payment provider) pulls packages from a feed this machine cannot reach,
// and the site touches it only through `using` directives and a DI registration. Such a project is taken out of the
// build: its references are removed and those lines go (a registration becomes a comment saying why). When the site
// uses its types anywhere else, the project stays and its unresolvable packages are removed instead; the build errors
// that follows are the repair session's (repair.ts).
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { stripComments } from '../csharp.ts';

export interface RemedyChange {
  kind: 'project-dropped' | 'package-removed';
  target: string;
  detail: string;
  files: string[];
}

async function filesUnder(dir: string, extension: RegExp): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!/^(bin|obj|node_modules|\.git|\.kfb-local)$/i.test(entry.name)) await walk(path.join(current, entry.name));
      } else if (extension.test(entry.name)) found.push(path.join(current, entry.name));
    }
  };
  if (existsSync(dir)) await walk(dir);
  return found;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Namespaces and public type names a project declares. */
async function declarations(projectDir: string): Promise<{ namespaces: Set<string>; types: Set<string> }> {
  const namespaces = new Set<string>();
  const types = new Set<string>();
  for (const file of await filesUnder(projectDir, /\.cs$/i)) {
    const text = stripComments(await readFile(file, 'utf8'));
    for (const m of text.matchAll(/\bnamespace\s+([\w.]+)/g)) namespaces.add(m[1]);
    for (const m of text.matchAll(/\bpublic\s+(?:(?:static|sealed|abstract|partial)\s+)*(?:class|interface|record|struct|enum)\s+([A-Za-z_]\w*)/g)) types.add(m[1]);
  }
  return { namespaces, types };
}

// A line that only wires the project in: a using directive, or an Autofac / ASP.NET Core registration of its type.
// `using X;` in C#, `@using X` in Razor.
const USING = (namespaces: string[]) => new RegExp(`^\\s*@?using\\s+(?:static\\s+)?(?:${namespaces.map(escape).join('|')})(?:\\.[\\w.]+)?\\s*;?\\s*$`);
const REGISTRATION = (types: string[]) => new RegExp(`^\\s*(?:builder|services|containerBuilder)\\s*\\.\\s*(?:RegisterModule|AddModule)\\s*(?:<\\s*(?:${types.map(escape).join('|')})\\s*>\\s*\\(\\s*\\)|\\(\\s*new\\s+(?:${types.map(escape).join('|')})\\s*\\(\\s*\\)\\s*\\))\\s*;\\s*$`);

export interface DropPlan {
  project: string;
  /** Files outside the project that use it beyond wiring, with the first such line: the project cannot be dropped. */
  blockers: { file: string; line: number; text: string }[];
  edits: { file: string; lines: number[] }[];
}

/** Whether `project` (relative .csproj) can leave the build, and the lines that would go. */
export async function planDrop(dir: string, project: string, closure: readonly string[]): Promise<DropPlan> {
  const projectDir = path.join(dir, path.posix.dirname(project));
  const { namespaces, types } = await declarations(projectDir);
  const plan: DropPlan = { project, blockers: [], edits: [] };
  if (namespaces.size === 0) return plan;
  const usingLine = USING([...namespaces]);
  const registration = types.size > 0 ? REGISTRATION([...types]) : null;
  const typeUse = types.size > 0 ? new RegExp(`\\b(?:${[...types].map(escape).join('|')})\\b`) : null;
  const namespaceUse = new RegExp(`\\b(?:${[...namespaces].map(escape).join('|')})\\.`);
  for (const other of closure.filter((p) => p !== project)) {
    for (const file of await filesUnder(path.join(dir, path.posix.dirname(other)), /\.(cs|cshtml)$/i)) {
      const lines = (await readFile(file, 'utf8')).split(/\r?\n/);
      const stripped = stripComments(lines.join('\n')).split('\n');
      const edit: number[] = [];
      stripped.forEach((line, index) => {
        if (usingLine.test(line)) edit.push(index);
        else if (registration?.test(line)) edit.push(index);
        else if (typeUse?.test(line) || namespaceUse.test(line)) {
          if (plan.blockers.length < 20) plan.blockers.push({ file: path.relative(dir, file).split(path.sep).join('/'), line: index + 1, text: lines[index].trim() });
        }
      });
      if (edit.length > 0) plan.edits.push({ file: path.relative(dir, file).split(path.sep).join('/'), lines: edit });
    }
  }
  return plan;
}

/** Applies a drop plan with no blockers: references, using lines and registrations go. */
export async function applyDrop(dir: string, plan: DropPlan, closure: readonly string[]): Promise<RemedyChange> {
  const name = path.posix.basename(plan.project);
  const touched: string[] = [];
  for (const other of closure.filter((p) => p !== plan.project)) {
    const file = path.join(dir, other);
    const text = await readFile(file, 'utf8');
    const next = text.replace(new RegExp(`[ \\t]*<ProjectReference\\s+Include="[^"]*${escape(name)}"\\s*/>\\r?\\n?`, 'gi'), '');
    if (next !== text) {
      await writeFile(file, next, 'utf8');
      touched.push(other);
    }
  }
  for (const edit of plan.edits) {
    const file = path.join(dir, edit.file);
    const text = await readFile(file, 'utf8');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    for (const index of edit.lines.sort((a, b) => b - a)) {
      if (/^\s*@?using\s/.test(lines[index])) lines.splice(index, 1);
      else lines[index] = `${/^\s*/.exec(lines[index])![0]}// kfb ingest: ${name.replace(/\.csproj$/i, '')} is not part of the local run.`;
    }
    await writeFile(file, lines.join(eol), 'utf8');
    touched.push(edit.file);
  }
  return { kind: 'project-dropped', target: plan.project, detail: `${name} pulls packages this machine cannot restore and the site only wires it in`, files: touched };
}

/** Removes PackageReference entries for packages that cannot be restored; their API is left to the repair session. */
export async function removePackages(dir: string, project: string, packages: readonly string[]): Promise<RemedyChange | null> {
  const file = path.join(dir, project);
  const text = await readFile(file, 'utf8');
  let next = text;
  for (const name of packages) next = next.replace(new RegExp(`[ \\t]*<PackageReference\\s+Include="${escape(name)}"[^>]*?(?:/>|>[\\s\\S]*?</PackageReference>)\\r?\\n?`, 'gi'), '');
  if (next === text) return null;
  await writeFile(file, next, 'utf8');
  return { kind: 'package-removed', target: project, detail: `removed ${packages.join(', ')}: not restorable here`, files: [project] };
}

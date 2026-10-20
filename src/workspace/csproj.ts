// The two project-file edits of step 01 (POC New-FoundationWorkspace.ps1: the Kentico.Xperience.ManagementApi package
// reference; workspace.psm1 Add-AssetPublishItem). The POC loaded the file with `[xml]` and wrote it back with
// XmlDocument.Save, which re-indents the whole document; this module reproduces that output byte for byte for the
// XML a project file holds (elements, attributes, text, comments, CDATA, the declaration), without a dependency:
//
// - insignificant whitespace is dropped and every element starts on its own line, indented by two spaces;
// - once an element has written text, its later children follow without indentation (mixed content);
// - a self-closed element is written `<Name a="b" />`; an empty element with an end tag gets the end tag on its own line;
// - attributes keep their order and are written in double quotes with &, <, > and " escaped; text escapes &, < and >;
// - lines end with the platform's newline; there is no final newline, and a BOM only when a declaration names an encoding.
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';

type XmlNode =
  | { type: 'element'; name: string; attributes: [string, string][]; children: XmlNode[]; selfClosed: boolean }
  | { type: 'text'; value: string }
  | { type: 'cdata'; value: string }
  | { type: 'comment'; value: string }
  | { type: 'declaration'; value: string };

type XmlElement = Extract<XmlNode, { type: 'element' }>;

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, entity: string) => {
    if (entity[0] === '#') return String.fromCodePoint(entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10));
    return ENTITIES[entity.toLowerCase()] ?? `&${entity};`;
  });
}

/** Parses a small XML document into its top-level nodes. Throws on malformed input. */
export function parseXml(source: string): XmlNode[] {
  const text = source.replace(/^﻿/, '');
  const root: XmlNode[] = [];
  const stack: XmlElement[] = [];
  const add = (node: XmlNode) => (stack.length > 0 ? stack[stack.length - 1].children : root).push(node);
  let index = 0;
  while (index < text.length) {
    if (text.startsWith('<?', index)) {
      const end = text.indexOf('?>', index);
      if (end < 0) throw new Error('Unterminated processing instruction.');
      add({ type: 'declaration', value: text.slice(index, end + 2) });
      index = end + 2;
    } else if (text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index);
      if (end < 0) throw new Error('Unterminated comment.');
      add({ type: 'comment', value: text.slice(index + 4, end) });
      index = end + 3;
    } else if (text.startsWith('<![CDATA[', index)) {
      const end = text.indexOf(']]>', index);
      if (end < 0) throw new Error('Unterminated CDATA section.');
      add({ type: 'cdata', value: text.slice(index + 9, end) });
      index = end + 3;
    } else if (text.startsWith('</', index)) {
      const end = text.indexOf('>', index);
      const name = text.slice(index + 2, end).trim();
      const open = stack.pop();
      if (!open || open.name !== name) throw new Error(`Unexpected </${name}>.`);
      index = end + 1;
    } else if (text[index] === '<') {
      const tag = /^<([^\s/>]+)((?:\s+[^\s=]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/.exec(text.slice(index));
      if (!tag) throw new Error(`Malformed tag at offset ${index}.`);
      const attributes: [string, string][] = [];
      for (const match of tag[2].matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attributes.push([match[1], decode(match[3] ?? match[4] ?? '')]);
      const element: XmlElement = { type: 'element', name: tag[1], attributes, children: [], selfClosed: tag[3] === '/' };
      add(element);
      if (!element.selfClosed) stack.push(element);
      index += tag[0].length;
    } else {
      const end = text.indexOf('<', index);
      const raw = end < 0 ? text.slice(index) : text.slice(index, end);
      // PreserveWhitespace is off: whitespace-only text between nodes is not kept.
      if (raw.trim()) add({ type: 'text', value: decode(raw) });
      index = end < 0 ? text.length : end;
    }
  }
  if (stack.length > 0) throw new Error(`Unclosed <${stack[stack.length - 1].name}>.`);
  return root;
}

const escapeText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (value: string) => escapeText(value).replace(/"/g, '&quot;');

/** XmlDocument.Save's text for the nodes (see the header). */
export function serializeXml(nodes: XmlNode[], eol: string = os.EOL): string {
  const hasEncoding = nodes.some((node) => node.type === 'declaration' && /^<\?xml\b[^>]*\bencoding=/.test(node.value));
  let out = '';
  const writeNode = (node: XmlNode, depth: number, indent: boolean) => {
    const pad = '  '.repeat(depth);
    if (node.type === 'text') {
      out += escapeText(node.value);
      return;
    }
    if (indent && out.length > 0) out += eol + pad;
    if (node.type === 'declaration') out += node.value;
    else if (node.type === 'comment') out += `<!--${node.value}-->`;
    else if (node.type === 'cdata') out += `<![CDATA[${node.value}]]>`;
    else {
      out += `<${node.name}${node.attributes.map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`).join('')}`;
      if (node.selfClosed && node.children.length === 0) {
        out += ' />';
        return;
      }
      out += '>';
      let mixed = false;
      for (const child of node.children) {
        if (child.type === 'text' || child.type === 'cdata') {
          if (child.type === 'cdata' && !mixed) out += eol + '  '.repeat(depth + 1);
          mixed = true;
          if (child.type === 'cdata') out += `<![CDATA[${child.value}]]>`;
          else out += escapeText(child.value);
          continue;
        }
        writeNode(child, depth + 1, !mixed);
      }
      if (!mixed) out += eol + pad;
      out += `</${node.name}>`;
    }
  };
  for (const node of nodes) writeNode(node, 0, true);
  return (hasEncoding ? '﻿' : '') + out;
}

function rootElement(nodes: XmlNode[]): XmlElement {
  const root = nodes.find((node): node is XmlElement => node.type === 'element');
  if (!root) throw new Error('The project file has no root element.');
  return root;
}

function descendants(element: XmlElement, name: string): XmlElement[] {
  const found: XmlElement[] = [];
  for (const child of element.children) {
    if (child.type !== 'element') continue;
    if (child.name === name) found.push(child);
    found.push(...descendants(child, name));
  }
  return found;
}

const attribute = (element: XmlElement, name: string) => element.attributes.find(([key]) => key === name)?.[1];

function save(file: string, nodes: XmlNode[]): void {
  writeFileSync(file, serializeXml(nodes), 'utf8');
}

/**
 * Adds `<PackageReference Include="Kentico.Xperience.ManagementApi" />` to the first ItemGroup unless a reference to it
 * exists (compared without regard to case). Returns whether the file was changed.
 */
export function addManagementApiReference(csprojPath: string): boolean {
  const nodes = parseXml(readFileSync(csprojPath, 'utf8'));
  const project = rootElement(nodes);
  const present = descendants(project, 'PackageReference').some((reference) => attribute(reference, 'Include')?.toLowerCase() === 'kentico.xperience.managementapi');
  if (present) return false;
  const itemGroup = project.children.find((child): child is XmlElement => child.type === 'element' && child.name === 'ItemGroup');
  if (!itemGroup) throw new Error(`${csprojPath} has no ItemGroup to add the Management API package to.`);
  itemGroup.children.push({ type: 'element', name: 'PackageReference', attributes: [['Include', 'Kentico.Xperience.ManagementApi']], children: [], selfClosed: true });
  itemGroup.selfClosed = false;
  save(csprojPath, nodes);
  return true;
}

/**
 * Add-AssetPublishItem: makes `dotnet publish` copy the content item asset files to the lowercase assets/contentitems
 * path Xperience reads (deltasite on Azure App Service, Linux, served every image as 404). Returns whether the
 * file was changed.
 */
export function addAssetPublishItem(csprojPath: string): boolean {
  const nodes = parseXml(readFileSync(csprojPath, 'utf8'));
  const project = rootElement(nodes);
  if (descendants(project, 'None').some((item) => /^assets[\\/]contentitems/i.test(attribute(item, 'Include') ?? ''))) return false;
  project.children.push({
    type: 'element',
    name: 'ItemGroup',
    attributes: [],
    selfClosed: true,
    children: [{
      type: 'element',
      name: 'None',
      attributes: [
        ['Include', 'assets/contentitems/**'],
        ['CopyToPublishDirectory', 'PreserveNewest'],
        ['Link', 'assets/contentitems/%(RecursiveDir)%(Filename)%(Extension)'],
      ],
      children: [],
      selfClosed: true,
    }],
  });
  save(csprojPath, nodes);
  return true;
}

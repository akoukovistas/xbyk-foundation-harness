// Test-PromptSymmetry (POC scripts/modules/workspace.psm1): a rendered prompt must name every build_resources folder
// the stage has inputs for. Returns the violations; empty means symmetric.
import { getPropertyValue, psArray, psInt } from '../core/json.ts';

export function testPromptSymmetry(promptText: string, spec: unknown, source = 'prompt'): string[] {
  const violations: string[] = [];

  const contentModelDocs = psArray(getPropertyValue(spec, 'contentModelDocs', []));
  if (contentModelDocs.length > 0 && !/build_resources\/content_model/i.test(promptText)) {
    violations.push(`${source} does not name build_resources/content_model although the spec lists ${contentModelDocs.length} content-model document(s).`);
  }

  const designFiles = psArray(getPropertyValue(spec, 'designFiles', []));
  if (designFiles.length > 0 && !/build_resources\/html_design/i.test(promptText)) {
    violations.push(`${source} does not name build_resources/html_design although the spec lists ${designFiles.length} design file(s).`);
  }

  const pageCount = psInt(getPropertyValue(spec, 'contentSource.pageCount', 0));
  if (pageCount > 0 && !/build_resources\/content_source/i.test(promptText)) {
    violations.push(`${source} does not name build_resources/content_source although the spec declares ${pageCount} source page(s).`);
  }

  return violations;
}

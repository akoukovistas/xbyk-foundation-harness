// Ported from the POC's scripts/tests/workspace.Tests.ps1: Describe 'Test-PromptSymmetry'.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { testPromptSymmetry } from '../../src/template/symmetry.ts';
import { northwindSpec } from '../spec/northwind-spec.ts';

describe('Test-PromptSymmetry', () => {
  const spec = northwindSpec();

  it('passes a prompt that names every input folder the spec declares', () => {
    const prompt = 'Read build_resources/content_model, build_resources/html_design and build_resources/content_source.';
    assert.deepEqual(testPromptSymmetry(prompt, spec), []);
  });

  it('reports a prompt that omits the content model', () => {
    const problems = testPromptSymmetry('Read build_resources/html_design and build_resources/content_source.', spec);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /content_model/);
  });

  it('reports every omission at once', () => {
    assert.equal(testPromptSymmetry('Build the site.', spec).length, 3);
  });

  // Port-specific: -notmatch is case-insensitive.
  it('matches the folder names without regard to case', () => {
    assert.deepEqual(testPromptSymmetry('BUILD_RESOURCES/Content_Model build_resources/HTML_DESIGN Build_Resources/content_source', spec), []);
  });
});

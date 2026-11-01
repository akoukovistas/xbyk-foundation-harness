// Types for the parts of the POC's write-forms-delta.mjs (carried over verbatim) the tests call. Not a POC file:
// written for this repository so the TypeScript side can import the delta writer.
import type { FormsInventory } from '../../../src/forms/detect.ts';

export const FORMS_DOCUMENT: string;
export const FOLLOW_UP_DOCUMENT: string;
export const PLACEHOLDER_EMAIL: string;
export const PLACEHOLDER_USER: string;

export interface FormsDeltaAcceptance {
  text: string;
  gate: string;
  check?: string;
  severity: 'blocker' | 'minor';
}

export interface FormsDeltaResponse {
  schemaVersion: 1;
  kind: 'stage-delta-response';
  stageNumber: '07';
  documents: Record<string, string>;
  stageSpec: {
    enabled: boolean;
    disabledReason?: string;
    forms: {
      items: {
        codeName: string;
        displayName: string;
        placement: 'site-wide' | 'page';
        routeKeys: string[];
        heading?: string;
        submitText?: string;
        captcha: 'none' | 'recaptcha';
        fields: { name: string; label: string; component: string; required: boolean; placeholder?: string; options?: { value: string; text: string }[] }[];
        unsupportedFields?: { name: string; label: string; sourceType: string; reason: string }[];
      }[];
      notifications: 'placeholder' | 'briefed';
      placeholderEmail: string;
      placeholderUser: string;
      followUpDocument: string;
      followUps: string[];
      external: { url: string; host: string; label: string; routeKeys: string[] }[];
    };
    acceptance: FormsDeltaAcceptance[];
    invariantsFromPreviousStages: string[];
    notes: string[];
  };
}

export function buildFormsDelta(input: {
  inventory: Partial<FormsInventory>;
  profile: { brand?: string; prefix?: string };
  previousSpec?: { invariantsFromPreviousStages?: string[] };
  brief?: string;
}): FormsDeltaResponse;

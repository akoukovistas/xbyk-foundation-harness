export interface Channel { readonly codeName: string; readonly origin: string; readonly tag: string; readonly languages: readonly string[]; }
export const channels: readonly Channel[] = [
  { codeName: 'AcmeWeb', origin: 'http://localhost:5099', tag: '@acmeweb', languages: ['en-US', 'cs-CZ', 'de-DE'] },
];

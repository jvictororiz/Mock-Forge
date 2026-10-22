import type * as Monaco from 'monaco-editor';

export async function importMonacoJsonBundle(): Promise<typeof Monaco> {
  // @ts-expect-error Monaco ESM entry is resolved by Vite at build time.
  const monacoModule = await import('monaco-editor/esm/vs/editor/editor.api.js');
  // @ts-expect-error Monaco ESM entry is resolved by Vite at build time.
  await import('monaco-editor/esm/vs/editor/contrib/find/browser/findController.js');
  // @ts-expect-error Monaco ESM entry is resolved by Vite at build time.
  const jsonContribution = await import('monaco-editor/esm/vs/language/json/monaco.contribution.js') as {
    jsonDefaults: {
      setDiagnosticsOptions(options: {
        validate: boolean;
        allowComments: boolean;
        schemas: [];
        enableSchemaRequest: boolean;
        schemaRequest: 'ignore';
        schemaValidation: 'ignore';
      }): void;
      setModeConfiguration(options: {
        documentFormattingEdits: boolean;
        documentRangeFormattingEdits: boolean;
        completionItems: boolean;
        hovers: boolean;
        documentSymbols: boolean;
        tokens: boolean;
        colors: boolean;
        foldingRanges: boolean;
        diagnostics: boolean;
        selectionRanges: boolean;
      }): void;
    };
  };
  jsonContribution.jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: false,
    schemas: [],
    enableSchemaRequest: false,
    schemaRequest: 'ignore',
    schemaValidation: 'ignore',
  });
  jsonContribution.jsonDefaults.setModeConfiguration({
    documentFormattingEdits: false,
    documentRangeFormattingEdits: false,
    completionItems: false,
    hovers: false,
    documentSymbols: false,
    tokens: true,
    colors: false,
    foldingRanges: false,
    diagnostics: true,
    selectionRanges: false,
  });
  return monacoModule as typeof Monaco;
}

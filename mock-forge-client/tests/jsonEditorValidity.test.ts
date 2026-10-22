import { describe, expect, it } from 'vitest';
import { jsonEditorStatusFromMarkers } from '../src/utils/monacoJsonEditor';

describe('jsonEditorStatusFromMarkers', () => {
  it('keeps an empty buffer neutral', () => {
    expect(jsonEditorStatusFromMarkers(0, true)).toBeUndefined();
    expect(jsonEditorStatusFromMarkers(0, false)).toBeUndefined();
  });

  it('reads validity from existing markers', () => {
    expect(jsonEditorStatusFromMarkers(12, false)).toBe('valid');
    expect(jsonEditorStatusFromMarkers(12, true)).toBe('invalid');
  });
});

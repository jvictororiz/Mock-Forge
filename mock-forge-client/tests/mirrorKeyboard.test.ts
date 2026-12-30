import { describe, expect, it } from 'vitest';
import {
  ANDROID_KEYCODE,
  META_CTRL_ON,
  META_SHIFT_ON,
  androidKeycodeForCode,
  mirrorKeyActionForKeyDown,
  mirrorKeycodeForKeyUp,
  type MirrorKeyEventLike,
} from '../shared/mirrorKeyboard';

function key(partial: Partial<MirrorKeyEventLike>): MirrorKeyEventLike {
  return {
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    ...partial,
  };
}

describe('mirrorKeyboard', () => {
  it('sends printable characters as text, including composed accents', () => {
    expect(mirrorKeyActionForKeyDown(key({ key: 'a', code: 'KeyA' })))
      .toEqual({ type: 'text', text: 'a' });
    expect(mirrorKeyActionForKeyDown(key({ key: 'ç', code: 'Semicolon' })))
      .toEqual({ type: 'text', text: 'ç' });
    expect(mirrorKeyActionForKeyDown(key({ key: 'ã', code: 'KeyA' })))
      .toEqual({ type: 'text', text: 'ã' });
    expect(mirrorKeyActionForKeyDown(key({ key: ' ', code: 'Space' })))
      .toEqual({ type: 'text', text: ' ' });
    expect(mirrorKeyActionForKeyDown(key({ key: '@', code: 'Digit2', shiftKey: true })))
      .toEqual({ type: 'text', text: '@' });
  });

  it('ignores dead keys and bare modifiers', () => {
    expect(mirrorKeyActionForKeyDown(key({ key: 'Dead', code: 'BracketLeft' }))).toBeNull();
    expect(mirrorKeyActionForKeyDown(key({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }))).toBeNull();
    expect(mirrorKeyActionForKeyDown(key({ key: 'Control', code: 'ControlLeft', ctrlKey: true }))).toBeNull();
  });

  it('maps editing and navigation keys to Android keycodes', () => {
    expect(mirrorKeyActionForKeyDown(key({ key: 'Backspace', code: 'Backspace' })))
      .toEqual({ type: 'keycode', keycode: ANDROID_KEYCODE.DEL, metaState: 0 });
    expect(mirrorKeyActionForKeyDown(key({ key: 'Enter', code: 'Enter' })))
      .toEqual({ type: 'keycode', keycode: ANDROID_KEYCODE.ENTER, metaState: 0 });
    expect(mirrorKeyActionForKeyDown(key({ key: 'ArrowDown', code: 'ArrowDown' })))
      .toEqual({ type: 'keycode', keycode: ANDROID_KEYCODE.DPAD_DOWN, metaState: 0 });
    expect(mirrorKeyActionForKeyDown(key({ key: 'Escape', code: 'Escape' })))
      .toEqual({ type: 'keycode', keycode: ANDROID_KEYCODE.BACK, metaState: 0 });
    expect(mirrorKeyActionForKeyDown(key({ key: 'Tab', code: 'Tab', shiftKey: true })))
      .toEqual({ type: 'keycode', keycode: ANDROID_KEYCODE.TAB, metaState: META_SHIFT_ON });
  });

  it('keeps Ctrl/Cmd+V as paste and maps other shortcuts to keycodes', () => {
    expect(mirrorKeyActionForKeyDown(key({ key: 'v', code: 'KeyV', ctrlKey: true })))
      .toEqual({ type: 'paste' });
    expect(mirrorKeyActionForKeyDown(key({ key: 'a', code: 'KeyA', ctrlKey: true })))
      .toEqual({ type: 'keycode', keycode: 29, metaState: META_CTRL_ON });
    expect(mirrorKeyActionForKeyDown(key({ key: 'c', code: 'KeyC', metaKey: true })))
      .toEqual({ type: 'keycode', keycode: 31, metaState: 0x00010000 });
  });

  it('releases keycode keys on keyup and ignores text keys', () => {
    expect(mirrorKeycodeForKeyUp(key({ key: 'Backspace', code: 'Backspace' })))
      .toBe(ANDROID_KEYCODE.DEL);
    expect(mirrorKeycodeForKeyUp(key({ key: 'a', code: 'KeyA', ctrlKey: true }))).toBe(29);
    expect(mirrorKeycodeForKeyUp(key({ key: 'a', code: 'KeyA' }))).toBeNull();
  });

  it('maps physical letter and digit codes', () => {
    expect(androidKeycodeForCode('KeyA')).toBe(29);
    expect(androidKeycodeForCode('KeyZ')).toBe(54);
    expect(androidKeycodeForCode('Digit0')).toBe(7);
    expect(androidKeycodeForCode('Digit9')).toBe(16);
    expect(androidKeycodeForCode('F1')).toBeNull();
  });
});

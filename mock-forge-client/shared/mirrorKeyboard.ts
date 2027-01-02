/**
 * Maps desktop keyboard events to what the mirrored Android device
 * understands.
 *
 * Printable characters go through scrcpy's inject-text message, which
 * carries the composed character itself — that is what makes layouts
 * like ABNT2 (ç, ã, dead keys) work regardless of the device's key map.
 * Editing/navigation keys and Ctrl/Cmd shortcuts go through
 * inject-keycode with Android keycodes, like a physical keyboard.
 */

export interface MirrorKeyEventLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  /** AltGr (ABNT2 third-level chars). Windows reports it as Ctrl+Alt. */
  altGraph?: boolean;
}

export type MirrorKeyAction =
  | { type: 'text'; text: string }
  | { type: 'keycode'; keycode: number; metaState: number }
  | { type: 'paste' }
  | null;

// Android KeyEvent meta state bits.
export const META_SHIFT_ON = 0x00000001;
export const META_ALT_ON = 0x00000002;
export const META_CTRL_ON = 0x00001000;
export const META_META_ON = 0x00010000;

// Android keycodes (android.view.KeyEvent).
export const ANDROID_KEYCODE = {
  BACK: 4,
  DPAD_UP: 19,
  DPAD_DOWN: 20,
  DPAD_LEFT: 21,
  DPAD_RIGHT: 22,
  TAB: 61,
  SPACE: 62,
  ENTER: 66,
  DEL: 67, // backspace
  PAGE_UP: 92,
  PAGE_DOWN: 93,
  ESCAPE: 111,
  FORWARD_DEL: 112,
  MOVE_HOME: 122,
  MOVE_END: 123,
  INSERT: 124,
} as const;

const SPECIAL_KEYS: Record<string, number> = {
  Backspace: ANDROID_KEYCODE.DEL,
  Delete: ANDROID_KEYCODE.FORWARD_DEL,
  Enter: ANDROID_KEYCODE.ENTER,
  Tab: ANDROID_KEYCODE.TAB,
  Escape: ANDROID_KEYCODE.BACK,
  ArrowUp: ANDROID_KEYCODE.DPAD_UP,
  ArrowDown: ANDROID_KEYCODE.DPAD_DOWN,
  ArrowLeft: ANDROID_KEYCODE.DPAD_LEFT,
  ArrowRight: ANDROID_KEYCODE.DPAD_RIGHT,
  Home: ANDROID_KEYCODE.MOVE_HOME,
  End: ANDROID_KEYCODE.MOVE_END,
  PageUp: ANDROID_KEYCODE.PAGE_UP,
  PageDown: ANDROID_KEYCODE.PAGE_DOWN,
  Insert: ANDROID_KEYCODE.INSERT,
};

function metaStateFor(event: MirrorKeyEventLike): number {
  let meta = 0;
  if (event.shiftKey) meta |= META_SHIFT_ON;
  if (event.altKey) meta |= META_ALT_ON;
  if (event.ctrlKey) meta |= META_CTRL_ON;
  if (event.metaKey) meta |= META_META_ON;
  return meta;
}

/**
 * Android keycode for a physical key position, used for Ctrl/Cmd
 * shortcuts (Ctrl+A, Ctrl+C, ...) where the letter matters, not the
 * composed character. Returns null for keys without a plain mapping.
 */
const CODE_KEYCODES: Record<string, number> = {
  Comma: 55, // KEYCODE_COMMA
  Period: 56, // KEYCODE_PERIOD
  Grave: 68, // KEYCODE_GRAVE
  Minus: 69, // KEYCODE_MINUS
  Equal: 70, // KEYCODE_EQUALS
  BracketLeft: 71, // KEYCODE_LEFT_BRACKET
  BracketRight: 72, // KEYCODE_RIGHT_BRACKET
  Backslash: 73, // KEYCODE_BACKSLASH
  Semicolon: 74, // KEYCODE_SEMICOLON
  Quote: 75, // KEYCODE_APOSTROPHE
  Slash: 76, // KEYCODE_SLASH
  Space: ANDROID_KEYCODE.SPACE,
  NumpadMultiply: 155,
  NumpadAdd: 157,
  NumpadSubtract: 156,
  NumpadDecimal: 158,
  NumpadDivide: 154,
  NumpadEnter: ANDROID_KEYCODE.ENTER,
};

export function androidKeycodeForCode(code: string): number | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) {
    return 29 + (letter[1].charCodeAt(0) - 'A'.charCodeAt(0)); // KEYCODE_A..Z
  }
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) {
    return 7 + Number(digit[1]); // KEYCODE_0..9
  }
  const numpad = /^Numpad([0-9])$/.exec(code);
  if (numpad) {
    return 144 + Number(numpad[1]); // KEYCODE_NUMPAD_0..9
  }
  const fKey = /^F([1-9]|1[0-2])$/.exec(code);
  if (fKey) {
    return 131 + Number(fKey[1]) - 1; // KEYCODE_F1..F12
  }
  return CODE_KEYCODES[code] ?? null;
}

function isPrintableKey(key: string): boolean {
  // Single code point (emoji from the OS picker are surrogate pairs,
  // so key.length === 2) and not a control character.
  return [...key].length === 1 && key.codePointAt(0)! >= 0x20 && key !== '\u007f';
}

/**
 * What a keydown on the mirror canvas should send to the device.
 * Paste (Ctrl/Cmd+V) stays a clipboard operation handled by the caller.
 */
export function mirrorKeyActionForKeyDown(event: MirrorKeyEventLike): MirrorKeyAction {
  // AltGr composes a printable character (ABNT2: AltGr+2 = ²). Windows
  // reports it as Ctrl+Alt, which must not become a Ctrl+Alt shortcut.
  if (event.altGraph && isPrintableKey(event.key)) {
    return { type: 'text', text: event.key };
  }

  const shortcut = event.ctrlKey || event.metaKey;

  if (shortcut && event.code === 'KeyV' && !event.shiftKey) {
    return { type: 'paste' };
  }

  const special = SPECIAL_KEYS[event.key];
  if (special !== undefined) {
    return { type: 'keycode', keycode: special, metaState: metaStateFor(event) };
  }

  // Ctrl/Cmd/Alt combos and F-keys are keycodes, not text: Alt+A used
  // to inject the letter "a" into the focused field.
  if (shortcut || event.altKey || /^F([1-9]|1[0-2])$/.test(event.code)) {
    const keycode = androidKeycodeForCode(event.code);
    if (keycode !== null) {
      return { type: 'keycode', keycode, metaState: metaStateFor(event) };
    }
    return null;
  }

  // Printable character (including space and composed accents). Dead
  // keys report key === 'Dead' and compose into the next keydown, whose
  // key already carries the composed character.
  if (isPrintableKey(event.key)) {
    return { type: 'text', text: event.key };
  }

  return null;
}

/**
 * Keycode to release on keyup, mirroring the keydown mapping for keys
 * sent as keycodes. Text injection has no keyup counterpart.
 */
export function mirrorKeycodeForKeyUp(event: MirrorKeyEventLike): number | null {
  const special = SPECIAL_KEYS[event.key];
  if (special !== undefined) {
    return special;
  }
  // Modifier state at keyup is unreliable: releasing Ctrl before the
  // letter used to drop the keyup entirely, leaving the key stuck down
  // on the device. Always map the physical key; the caller tracks
  // which keycodes it actually pressed and only releases those.
  return androidKeycodeForCode(event.code);
}

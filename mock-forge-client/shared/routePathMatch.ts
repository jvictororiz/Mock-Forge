const REGEX_PATH_HINTS = [
  /\(\?:/,
  /\(\?[=!:<]/,
  /\[[^[\]]*\]/,
  /\\\d/,
  /\\\w/,
  /\\\s/,
  /\.\*/,
  /\.\+/,
  /\|/,
];

export function escapeRegexLiteral(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

export function unescapeRegexLiteral(value: string): string {
  return value.replace(/\\([\\^$.*+?()[\]{}|])/g, '$1');
}

/** True when the route path is meant to be interpreted as a regex pattern. */
export function isRegexRoutePath(path: string): boolean {
  if (path.startsWith('^') || path.endsWith('$')) return true;
  return REGEX_PATH_HINTS.some((pattern) => pattern.test(path));
}

/**
 * Catastrophic-backtracking guard. Route patterns are user/imported config
 * evaluated in the proxy against every request path on a single-threaded
 * event loop (and in MockServer's Java regex engine): a pattern like
 * `^/(a+)+$` against a 40-char non-matching path hangs the proxy for ALL
 * traffic, not just that route. There is no timeout for RegExp.test, so
 * the only defense is refusing the shapes that backtrack exponentially:
 * a quantified group whose body itself contains a quantifier
 * (`(a+)+`, `(.*)*`, `([a-z]+){2,}`), a quantified group with overlapping
 * alternation branches (`(a|aa)+`), and adjacent unbounded wildcards
 * (`.*.*`). This is a heuristic — it intentionally also rejects some
 * patterns that would terminate — but those shapes have no legitimate
 * use in an API path matcher, and the route then falls back to literal
 * matching instead of freezing the proxy.
 */
export function isSafeRouteRegex(pattern: string): boolean {
  // Adjacent unbounded wildcards: .*.* / .+.+ / .* .+ with only anchors
  // or groups between them.
  if (/\.[*+]\s*\)?\s*\(?\s*(?:\?:)?\s*\.[*+]/.test(pattern)) return false;

  // Find each group body and the quantifier (if any) right after it.
  // Nested groups are seen as their own match too, which is enough for
  // the shapes above; character classes and escapes are skipped over.
  const groupPattern = /\((?:\?[:=!<>a-z-]*[:=!>]?)?((?:\\.|[^()\\]|\[[^\]]*\])*)\)\s*([*+]|\{\d+,\d*\})?/g;
  let match: RegExpExecArray | null;
  while ((match = groupPattern.exec(pattern)) !== null) {
    const body = match[1];
    const quantified = match[2] !== undefined;
    if (!quantified) continue;

    // Quantifier inside a quantified group, ignoring escaped chars and
    // character-class contents (where +/* are literals).
    const bodySansClasses = body.replace(/\\./g, '').replace(/\[[^\]]*\]/g, '');
    if (/[*+]|\{\d+,\d*\}/.test(bodySansClasses)) return false;

    // Alternation inside a quantified group whose branches can match the
    // same prefix (same first literal char, or a branch starting with a
    // wildcard/class/escape that can overlap anything).
    if (bodySansClasses.includes('|')) {
      const branches = body.split('|');
      const firstChars = branches.map((branch) => branch.replace(/^\^/, '').charAt(0));
      const overlaps = firstChars.some((char, index) => (
        char === '.' || char === '[' || char === '\\'
        || firstChars.indexOf(char) !== index
      ));
      if (overlaps) return false;
    }
  }

  return true;
}

// Defense in depth for patterns the heuristic above misses: never run a
// user regex over an unbounded attacker-controlled path. Real API paths
// are far below this; Node's header limit caps the request line anyway.
const MAX_REGEX_PATH_LENGTH = 8192;

/**
 * Compile a route pattern, translating Java-style leading inline flags
 * (`(?i)^/api/...`, which MockServer accepts) to JS flags. Without this
 * the proxy's RegExp constructor throws, the route never intercepts, and
 * the mock silently never fires while MockServer would have matched.
 */
function compileRouteRegex(pattern: string): RegExp {
  const inlineFlags = pattern.match(/^\(\?([ims]+)\)/);
  if (inlineFlags) {
    return new RegExp(pattern.slice(inlineFlags[0].length), inlineFlags[1]);
  }
  return new RegExp(pattern);
}

/** Converts a route path to a MockServer path matcher (regex string). */
export function toMockServerPathPattern(path: string): string {
  if (isRegexRoutePath(path) && isSafeRouteRegex(path)) return path;
  return `^${escapeRegexLiteral(path)}$`;
}

/** Restores a user-facing route path from a MockServer matcher when possible. */
export function fromMockServerPathPattern(path: string): string {
  const anchoredLiteral = path.match(/^\^([\s\S]+)\$$/);
  if (anchoredLiteral) {
    const inner = anchoredLiteral[1];
    if (!REGEX_PATH_HINTS.some((pattern) => pattern.test(inner))) {
      return unescapeRegexLiteral(inner);
    }
  }

  return path;
}

export function matchesRoutePath(routePath: string, requestPath: string): boolean {
  if (isRegexRoutePath(routePath) && isSafeRouteRegex(routePath)) {
    if (requestPath.length > MAX_REGEX_PATH_LENGTH) return false;
    try {
      return compileRouteRegex(routePath).test(requestPath);
    } catch {
      return routePath === requestPath;
    }
  }

  return routePath === requestPath;
}

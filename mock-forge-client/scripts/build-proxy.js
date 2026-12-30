/**
 * Builds the standalone proxy that runs as a separate Node process.
 *
 * The proxy-only scripts (proxy-server, proxyUpstream, proxyClientMonitor)
 * are copied as-is. Everything else the proxy needs is generated from the
 * TypeScript sources in shared/ with esbuild, so the proxy and the app can
 * never drift apart: shared/ is the single source of truth.
 */
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const rootDir = path.join(__dirname, '..');
const electronDir = path.join(rootDir, 'electron');
const sharedDir = path.join(rootDir, 'shared');
const destinationDir = path.join(rootDir, 'dist-electron');

const PROXY_ONLY_SCRIPTS = [
  'proxy-server.cjs',
  'proxyUpstream.cjs',
  'proxyClientMonitor.cjs',
];

// Generated file -> esbuild entry (a shared module, or a re-export shim
// when the proxy-facing module combines several shared modules).
const GENERATED_MODULES = {
  'routePathMatch.cjs': { entry: 'routePathMatch.ts' },
  'proxyRouteMatch.cjs': { entry: 'proxyRouteMatch.ts' },
  'proxyRequestUtils.cjs': { entry: 'proxyRequestUtils.ts' },
  'mockforgeHeaders.cjs': { entry: 'mockforgeHeaders.ts' },
  'constants.cjs': { entry: 'constants.ts' },
  'proxyOverrideUtils.cjs': {
    contents: [
      "export * from './requestOverrideApply';",
      "export { getMockedRequestPathsFromOverride } from './trafficMockPaths';",
    ].join('\n'),
  },
  'proxyBodyUtils.cjs': {
    contents: [
      "export { decodeHttpBody, normalizeCapturedBody, stripContentEncodingHeaders } from './httpBodyEncoding';",
      "export { prettifyJsonIfPossible } from './jsonFormat';",
    ].join('\n'),
  },
};

// Exports the proxy scripts rely on; verified after generation so a rename
// in shared/ fails the build instead of breaking the proxy at runtime.
const EXPECTED_EXPORTS = {
  'routePathMatch.cjs': ['matchesRoutePath', 'toMockServerPathPattern'],
  'proxyRouteMatch.cjs': ['shouldInterceptForMock'],
  'proxyRequestUtils.cjs': ['rewriteProxyRequest', 'shouldForwardRequestBody'],
  'proxyOverrideUtils.cjs': [
    'applyBodyOverride',
    'applyHeadersOverride',
    'findRequestMockRoute',
    'getMockedRequestPathsFromOverride',
    'shouldProxyApplyBodyOverride',
    'shouldProxyApplyRequestOverride',
  ],
  'proxyBodyUtils.cjs': ['normalizeCapturedBody'],
  'mockforgeHeaders.cjs': ['MOCKFORGE_REQUEST_ID_HEADER'],
  'constants.cjs': ['TRAFFIC_BODY_CAPTURE_LIMIT'],
};

fs.mkdirSync(destinationDir, { recursive: true });

for (const file of PROXY_ONLY_SCRIPTS) {
  fs.copyFileSync(path.join(electronDir, file), path.join(destinationDir, file));
}

for (const [file, spec] of Object.entries(GENERATED_MODULES)) {
  esbuild.buildSync({
    ...(spec.entry
      ? { entryPoints: [path.join(sharedDir, spec.entry)] }
      : {
          stdin: {
            contents: spec.contents,
            resolveDir: sharedDir,
            loader: 'ts',
          },
        }),
    outfile: path.join(destinationDir, file),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    banner: { js: "'use strict';" },
    logLevel: 'warning',
  });
}

for (const [file, names] of Object.entries(EXPECTED_EXPORTS)) {
  const generated = require(path.join(destinationDir, file));
  for (const name of names) {
    if (generated[name] === undefined) {
      throw new Error(`[build-proxy] ${file} is missing expected export "${name}"`);
    }
  }
}

console.log(
  `[build-proxy] Copied ${PROXY_ONLY_SCRIPTS.length} proxy scripts and generated ` +
    `${Object.keys(GENERATED_MODULES).length} modules from shared/ into dist-electron`,
);

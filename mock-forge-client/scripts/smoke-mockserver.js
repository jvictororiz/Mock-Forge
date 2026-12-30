/**
 * Smoke test for the bundled MockServer JAR: starts it on a scratch port,
 * registers an expectation through the REST API, verifies the mocked
 * response, then resets and shuts it down. Requires Java 17+ on PATH.
 * Run in CI so a MockServer major upgrade cannot break the REST contract
 * silently.
 */
const { spawn } = require('child_process');
const { existsSync, readdirSync } = require('fs');
const { join } = require('path');

const PORT = 18080;
const BASE = `http://127.0.0.1:${PORT}`;

function findJar() {
  const dir = join(__dirname, '..', 'resources', 'mockserver');
  const jar = existsSync(dir)
    ? readdirSync(dir).find((file) => file.startsWith('mockserver-netty-') && file.endsWith('.jar'))
    : null;
  if (!jar) throw new Error(`MockServer JAR not found in ${dir} — run npm run download-mockserver first`);
  return join(dir, jar);
}

async function waitForServer(child, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`MockServer exited early with code ${child.exitCode}`);
    try {
      const res = await fetch(`${BASE}/mockserver/retrieve?type=active_expectations`, { method: 'PUT' });
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('MockServer did not become ready in time');
}

async function main() {
  const jar = findJar();
  console.log(`[smoke-mockserver] Starting ${jar} on port ${PORT}`);
  const child = spawn('java', ['-jar', jar, '-serverPort', String(PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  try {
    await waitForServer(child);

    const put = await fetch(`${BASE}/mockserver/expectation`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        httpRequest: { method: 'GET', path: '/smoke' },
        httpResponse: {
          statusCode: 200,
          headers: { 'Content-Type': ['application/json'] },
          body: JSON.stringify({ ok: true }),
        },
      }),
    });
    if (!put.ok) throw new Error(`PUT /mockserver/expectation failed: ${put.status} ${await put.text()}`);

    const res = await fetch(`${BASE}/smoke`);
    const body = await res.json().catch(() => null);
    if (res.status !== 200 || body?.ok !== true) {
      throw new Error(`Mocked response mismatch: status=${res.status} body=${JSON.stringify(body)}`);
    }

    const reset = await fetch(`${BASE}/mockserver/reset`, { method: 'PUT' });
    if (!reset.ok) throw new Error(`PUT /mockserver/reset failed: ${reset.status}`);

    console.log('[smoke-mockserver] OK — expectation, mocked response and reset all work');
  } catch (err) {
    if (stderr) console.error(stderr.split('\n').slice(-20).join('\n'));
    throw err;
  } finally {
    child.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(`[smoke-mockserver] FAILED: ${err.message}`);
  process.exit(1);
});

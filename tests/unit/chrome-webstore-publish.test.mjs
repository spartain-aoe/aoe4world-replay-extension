import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { publishPackage } from '../../build/publish-chrome-webstore.mjs';

let tempDir;

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

async function makePackage() {
  tempDir = await mkdtemp(path.join(tmpdir(), 'chrome-webstore-test-'));
  const zipPath = path.join(tempDir, 'extension.zip');
  await writeFile(zipPath, Buffer.from('zip contents'));
  return zipPath;
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

test('uploads a package and publishes only after a successful upload', async () => {
  const zipPath = await makePackage();
  const requests = [];
  await publishPackage({
    accessToken: 'test-token',
    publisherId: 'publisher',
    extensionId: 'extension',
    extensionZip: zipPath,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return jsonResponse(requests.length === 1 ? { uploadState: 'SUCCEEDED' } : {});
    },
  });

  assert.equal(requests.length, 2);
  assert.match(requests[0].url, /\/upload\/v2\/publishers\/publisher\/items\/extension:upload$/);
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-token');
  assert.equal(requests[0].options.headers['Content-Type'], 'application/zip');
  assert.equal(requests[1].url, 'https://chromewebstore.googleapis.com/v2/publishers/publisher/items/extension:publish');
});

test('waits for asynchronous processing before publishing', async () => {
  const zipPath = await makePackage();
  const requests = [];
  const delays = [];
  await publishPackage({
    accessToken: 'test-token',
    publisherId: 'publisher',
    extensionId: 'extension',
    extensionZip: zipPath,
    sleep: async ms => delays.push(ms),
    fetchImpl: async url => {
      requests.push(String(url));
      if (requests.length === 1) return jsonResponse({ uploadState: 'IN_PROGRESS' });
      if (requests.length === 2) return jsonResponse({ lastAsyncUploadState: 'SUCCEEDED' });
      return jsonResponse({});
    },
  });

  assert.deepEqual(delays, [15_000]);
  assert.match(requests[1], /:fetchStatus$/);
  assert.match(requests[2], /:publish$/);
});

test('does not publish when the upload API returns an error', async () => {
  const zipPath = await makePackage();
  const requests = [];
  await assert.rejects(
    publishPackage({
      accessToken: 'test-token',
      publisherId: 'publisher',
      extensionId: 'extension',
      extensionZip: zipPath,
      fetchImpl: async url => {
        requests.push(String(url));
        return jsonResponse({ error: { message: 'publisher access denied' } }, 403);
      },
    }),
    /HTTP 403.*publisher access denied/,
  );
  assert.equal(requests.length, 1);
});

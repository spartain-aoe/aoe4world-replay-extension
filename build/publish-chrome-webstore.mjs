import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GoogleAuth } from 'google-auth-library';

export async function publishPackage({
  accessToken,
  publisherId,
  extensionId,
  extensionZip,
  fetchImpl = fetch,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  const itemUrl = `https://chromewebstore.googleapis.com/v2/publishers/${publisherId}/items/${extensionId}`;
  const uploadUrl = `https://chromewebstore.googleapis.com/upload/v2/publishers/${publisherId}/items/${extensionId}:upload`;
  const authorization = { Authorization: `Bearer ${accessToken}` };

  async function request(url, options = {}) {
    const response = await fetchImpl(url, {
      ...options,
      headers: { ...authorization, ...options.headers },
    });
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`Chrome Web Store request failed (HTTP ${response.status}): ${body}`);
    }
    try {
      return JSON.parse(body);
    } catch {
      throw new Error(`Chrome Web Store returned invalid JSON: ${body}`);
    }
  }

  const packageBytes = await readFile(extensionZip);
  let upload = await request(uploadUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: packageBytes,
  });

  if (upload.uploadState === 'IN_PROGRESS') {
    for (let attempt = 0; attempt < 20; attempt++) {
      await sleep(15_000);
      upload = await request(`${itemUrl}:fetchStatus`);
      const state = upload.lastAsyncUploadState;
      if (state === 'SUCCEEDED') break;
      if (state === 'FAILED' || state === 'NOT_FOUND') {
        throw new Error(`Chrome Web Store package processing failed (${state}): ${JSON.stringify(upload)}`);
      }
    }
    if (upload.lastAsyncUploadState !== 'SUCCEEDED') {
      throw new Error(`Chrome Web Store package processing timed out: ${JSON.stringify(upload)}`);
    }
  } else if (upload.uploadState !== 'SUCCEEDED') {
    throw new Error(`Chrome Web Store upload did not succeed (${upload.uploadState}): ${JSON.stringify(upload)}`);
  }

  const publish = await request(`${itemUrl}:publish`, { method: 'POST' });
  console.log('Chrome Web Store publish submitted:', JSON.stringify(publish));
}

async function main() {
  const serviceAccountJson = process.env.CHROME_SERVICE_ACCOUNT_JSON;
  const publisherId = process.env.CHROME_PUBLISHER_ID;
  const extensionId = process.env.CHROME_EXTENSION_ID;
  const extensionZip = process.env.CHROME_EXTENSION_ZIP;

  if (!serviceAccountJson) throw new Error('Missing CHROME_SERVICE_ACCOUNT_JSON');
  if (!publisherId) throw new Error('Missing CHROME_PUBLISHER_ID');
  if (!extensionId) throw new Error('Missing CHROME_EXTENSION_ID');
  if (!extensionZip) throw new Error('Missing CHROME_EXTENSION_ZIP');

  const auth = new GoogleAuth({
    credentials: JSON.parse(serviceAccountJson),
    scopes: ['https://www.googleapis.com/auth/chromewebstore'],
  });
  const accessToken = await auth.getAccessToken();
  if (!accessToken) throw new Error('Google Auth did not return an access token');

  await publishPackage({ accessToken, publisherId, extensionId, extensionZip });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

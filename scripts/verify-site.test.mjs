import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const verifier = fileURLToPath(new URL('./verify-site.mjs', import.meta.url));
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNOkAAAAASUVORK5CYII=', 'base64');
const hash = createHash('sha256').update(bytes).digest('hex');

test('publication verification allows opted-out images only at their declared paths', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blog-public-policy-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('blog-public-policy-'));
    await fs.rm(root, { recursive:true, force:true });
  });
  const output = path.join(root,'public');
  const published = 'posts/plain/assets/image.png';
  for (const language of ['', 'en', 'zh-cn']) {
    await fs.mkdir(path.join(output,language),{recursive:true});
    await fs.writeFile(path.join(output,language,'index.html'),`<html><img src="/${published}"></html>`);
  }
  await fs.mkdir(path.dirname(path.join(output,published)),{recursive:true});
  await fs.writeFile(path.join(output,published),bytes);
  const manifestFile = path.join(root,'manifest.json');
  const manifest = {schemaVersion:2, preview:false, originalImages:[
    {path:'posts/plain/assets/image.png',sha256:hash,mode:'unwatermarked'},
    {path:'draft/protected.png',sha256:hash,mode:'watermarked'}
  ],images:[{path:published,mode:'unwatermarked',sourceSha256:hash,outputSha256:hash,publicationPaths:[published]}]};
  const check = async () => {
    await fs.writeFile(manifestFile,JSON.stringify(manifest));
    return spawnSync(process.execPath,[verifier,'--public',output,'--manifest',manifestFile],{encoding:'utf8'});
  };
  assert.equal((await check()).status,0,'Explicit unmarked copy may share bytes with a protected source');
  const leaked = path.join(output,'leaked-original.png');
  await fs.writeFile(leaked,bytes);
  let result = await check();
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/Unprocessed source image/);
  await fs.unlink(leaked);
  manifest.images[0].mode='watermarked';
  assert.notEqual((await check()).status,0,'Marked output must differ from the original');
  manifest.images[0].mode='unwatermarked';
  manifest.preview=true;
  result=await check();
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/preview content cannot be published/i);
  manifest.preview=false;
  manifest.originalImages=[];
  manifest.images[0].sourceSha256=createHash('sha256').update('different private JPEG input').digest('hex');
  assert.equal((await check()).status,0,'Re-encoded opt-out images are also allowed');
  await fs.writeFile(leaked,bytes);
  result=await check();
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/undeclared publication path/);
  await fs.unlink(leaked);
  await fs.writeFile(path.join(output,published),'corrupted image');
  result=await check();
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/differs from its processing manifest/);
});

test('the gated notes still check decrypted media and reject plaintext in either language', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blog-native-gate-'));
  t.after(async () => {
    assert.ok(path.basename(root).startsWith('blog-native-gate-'));
    await fs.rm(root, { recursive:true, force:true });
  });
  const output = path.join(root, 'public');
  const content = path.join(root, 'content');
  const source = path.join(content, 'notes', 'MyLevelDesignApproch', 'index.zh-cn.md');
  const target = path.join(output, 'zh-cn/notes/my-level-design-approch/index.html');
  const english = path.join(output, 'notes/my-level-design-approch/index.html');
  const neighbor = path.join(output, 'zh-cn/notes/topology-and-level-design/index.html');
  const challengeHash = 'c500b0c912b376d8';
  const challengeSuffix = 'a'.repeat(61);
  await fs.mkdir(path.dirname(source), { recursive:true });
  for (const filename of [target, english, neighbor]) await fs.mkdir(path.dirname(filename), { recursive:true });
  await fs.writeFile(neighbor, '<html><article>Public adjacent note</article></html>');
  await fs.mkdir(path.join(output, 'en'), { recursive:true });
  for (const language of ['', 'en', 'zh-cn']) await fs.writeFile(path.join(output, language, 'index.html'), '<html>ok</html>');
  const note = [
    '---', 'password: "__fixit_prehashed__"', 'nativePassword:',
    '  xxhash: "' + challengeHash + '"', '  saltLength: 3', '  digestSuffix: "' + challengeSuffix + '"', '---'
  ].join('\n') + '\n{{< image-compare >}}\n![ordinary](img.png)\n';
  await fs.writeFile(source, note);
  await fs.writeFile(path.join(path.dirname(source), 'index.en.md'), note);
  const assets = [
    '/img.png', '/lib/img-comparison-slider/index.js',
    '/lib/img-comparison-slider/styles.css', '/css/image-compare.css'
  ];
  for (const asset of assets) {
    const file = path.join(output, asset.slice(1));
    await fs.mkdir(path.dirname(file), { recursive:true });
    await fs.writeFile(file, 'fixture');
  }
  const head = '<script src="/lib/img-comparison-slider/index.js"></script><link rel="stylesheet" href="/lib/img-comparison-slider/styles.css"><link rel="stylesheet" href="/css/image-compare.css">';
  const body = '<img-comparison-slider><img slot="first" src="/img.png"><img slot="second" src="/img.png"></img-comparison-slider><a class="lightgallery" href="/img.png"><img src="/img.png"></a>';
  const b64 = Buffer.from(body).toString('base64');
  const encrypted = '<fixit-encryptor><input type=password><cipher-text data-password=' + challengeHash + '>' + b64.slice(0,3) + challengeSuffix + b64.slice(3) + '</cipher-text></fixit-encryptor>';
  const initial = head + encrypted;
  const check = async (cn = initial, en = initial) => {
    await Promise.all([fs.writeFile(target, cn), fs.writeFile(english, en)]);
    return spawnSync(process.execPath, [verifier, '--public', output, '--content', content], { encoding:'utf8' });
  };
  const ok = await check();
  assert.equal(ok.status, 0, ok.stderr);
  const wrong = await check(initial.replace(challengeHash, '1234567890abcdef'));
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /zh-cn\/notes\/my-level-design-approch\/index\.html: missing or malformed native password gate/);
  const leaked = await check(initial + body);
  assert.notEqual(leaked.status, 0);
  assert.match(leaked.stderr, /gated body appears in plaintext/);
  const englishWithoutGate = await check(initial, head);
  assert.notEqual(englishWithoutGate.status, 0);
  assert.match(englishWithoutGate.stderr, /notes\/my-level-design-approch\/index\.html: missing or malformed native password gate/);
  const englishWithLeak = await check(initial, initial + '<p>When I need to design a completely new level</p>');
  assert.notEqual(englishWithLeak.status, 0);
  assert.match(englishWithLeak.stderr, /notes\/my-level-design-approch\/index\.html: gated body appears in plaintext/);
  await fs.unlink(path.join(output, 'img.png'));
  const missing = await check();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /missing image/);
});

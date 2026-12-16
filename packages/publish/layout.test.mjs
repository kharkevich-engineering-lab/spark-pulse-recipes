// The published layout, checked without a registry: `node --test packages/publish/`.
// spark-pulse reads these fields straight out of the manifests, so a change here is a change to every control plane.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { buildCollection } from './index.mjs';

const RECIPES = resolve('recipes');
const CREATED = '2026-01-02T03:04:05Z';
const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const c = buildCollection(RECIPES, '9.9.9', CREATED);
const index = JSON.parse(c.index.toString());

test('the index is the layout control planes already read', () => {
  assert.deepEqual(Object.keys(index), ['schemaVersion', 'mediaType', 'artifactType', 'manifests', 'annotations']);
  assert.equal(index.mediaType, 'application/vnd.oci.image.index.v1+json');
  assert.equal(index.artifactType, 'application/vnd.delivery-station.recipe.index.v1+json');
  assert.deepEqual(Object.keys(index.annotations), ['description', 'license', 'name', 'url', 'vendor', 'version']);
  assert.equal(index.annotations.version, '9.9.9');
  assert.equal(index.manifests.length, c.recipes.length);
});

test('every recipe has one descriptor, sorted by path, with string annotations in byte order', () => {
  const paths = index.manifests.map((m) => m.annotations.path);
  assert.deepEqual(paths, [...paths].sort((a, b) => a.localeCompare(b)));
  assert.equal(new Set(paths).size, paths.length);
  for (const m of index.manifests) {
    assert.deepEqual(Object.keys(m), ['mediaType', 'digest', 'size', 'annotations', 'platform']);
    assert.deepEqual(m.platform, { architecture: '', os: '' });
    assert.deepEqual(Object.keys(m.annotations), [...Object.keys(m.annotations)].sort());
    for (const value of Object.values(m.annotations)) assert.equal(typeof value, 'string');
    for (const key of ['name', 'model', 'container', 'recipe_version', 'engines', 'solo_only', 'cluster_only', 'serves', 'path']) {
      assert.ok(key in m.annotations, `${m.annotations.path} lacks ${key}`);
    }
  }
});

test('a descriptor names the bytes that are pushed, and the layer is the recipe file', () => {
  for (const [i, r] of c.recipes.entries()) {
    assert.equal(index.manifests[i].digest, digest(r.manifest));
    assert.equal(index.manifests[i].size, r.manifest.length);
    const m = JSON.parse(r.manifest.toString());
    assert.deepEqual(Object.keys(m), ['schemaVersion', 'mediaType', 'artifactType', 'config', 'layers', 'annotations']);
    assert.equal(m.artifactType, 'application/vnd.delivery-station.plugin.v1+json');
    // the empty config `{}`
    assert.deepEqual(m.config, {
      mediaType: 'application/vnd.delivery-station.plugin.config.v1+json',
      digest: 'sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
      size: 2,
    });
    assert.equal(m.layers.length, 1);
    const layer = m.layers[0];
    const file = readFileSync(join(RECIPES, r.path));
    assert.equal(layer.mediaType, 'application/vnd.delivery-station.recipe.v1+yaml');
    assert.equal(layer.digest, digest(file));
    assert.equal(layer.size, file.length);
    assert.equal(layer.annotations['org.opencontainers.image.created'], CREATED);
    assert.deepEqual(m.annotations, { 'org.opencontainers.image.created': CREATED });
  }
});

test('min_nodes is annotated only where the recipe states it', () => {
  const withMin = index.manifests.filter((m) => 'min_nodes' in m.annotations);
  assert.ok(withMin.length > 0 && withMin.length < index.manifests.length);
  for (const m of withMin) assert.match(m.annotations.min_nodes, /^\d+$/);
});

test('a manifest is serialised without spaces, in the key order `ds porter` wrote', () => {
  // With the same timestamps these bytes, and so the digest, are the ones collection 1.17.0 holds (checked by hand
  // against the registry when this replaced `ds porter push`); the pattern keeps the serialisation from drifting.
  const r = c.recipes[0];
  assert.match(
    r.manifest.toString(),
    /^\{"schemaVersion":2,"mediaType":"application\/vnd\.oci\.image\.manifest\.v1\+json","artifactType":"[^"]+","config":\{"mediaType":"[^"]+","digest":"sha256:[0-9a-f]{64}","size":2\},"layers":\[\{"mediaType":"[^"]+","digest":"sha256:[0-9a-f]{64}","size":\d+,"annotations":\{.*\}\}\],"annotations":\{"org\.opencontainers\.image\.created":"2026-01-02T03:04:05Z"\}\}$/
  );
});

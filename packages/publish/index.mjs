/**
 * Publishes every recipe as one OCI artifact under a single collection index,
 * with per-recipe annotations.
 *
 * The annotations matter: spark-pulse's OCI browser reads recipe metadata
 * straight out of the manifest, without pulling or parsing any YAML, so
 * whatever is not annotated here shows as unknown in its UI. Alongside the
 * name/model/container/solo_only/cluster_only it already carried, each entry
 * now also states `recipe_version`, the `engines` the recipe declares and what
 * it `serves` (chat, embedding, …), which spark-pulse shows as a chip.
 *
 * Recipes are collected recursively, so the 3x/4x/8x cluster subdirectories
 * are published too.
 *
 * The push speaks the registry's HTTP API itself, eight recipes at a time.
 * It used to go through `ds porter push`, which sends the recipes one after
 * another and is stopped by `ds` after five minutes: at 88 recipes a push to
 * ghcr.io took 3.3 to 4.2 minutes and then stopped fitting. What is pushed
 * is the layout `ds porter` made, field for field, so a control plane reads a
 * collection published either way: per recipe a manifest of artifact type
 * `application/vnd.delivery-station.plugin.v1+json` with an empty config and
 * the recipe's YAML as its one layer, and an index of them tagged with the
 * version and `latest`.
 *
 * Usage:
 *   node packages/publish/index.mjs                  # push everything
 *   node packages/publish/index.mjs --version 1.0.0
 *   node packages/publish/index.mjs --dry-run        # print the manifest only
 *
 * The registry's credentials are `--username` (or GITHUB_ACTOR) and the
 * GITHUB_TOKEN variable; without a token the push is anonymous.
 *
 * Exits 0 on success, 1 on error.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { findRecipes, readRecipe, recipePath, summarise } from '../lib/recipes.mjs';

const DEFAULT_REGISTRY = 'ghcr.io';
const DEFAULT_NAMESPACE = 'sparkrecipes';
const DEFAULT_VERSION = '1.0.0';
const RECIPES_DIR = 'recipes';
const RECIPE_MEDIA_TYPE = 'application/vnd.delivery-station.recipe.v1+yaml';
const INDEX_ARTIFACT_TYPE = 'application/vnd.delivery-station.recipe.index.v1+json';
const RECIPE_ARTIFACT_TYPE = 'application/vnd.delivery-station.plugin.v1+json';
const CONFIG_MEDIA_TYPE = 'application/vnd.delivery-station.plugin.config.v1+json';
const MANIFEST_MEDIA_TYPE = 'application/vnd.oci.image.manifest.v1+json';
const INDEX_MEDIA_TYPE = 'application/vnd.oci.image.index.v1+json';
const CREATED = 'org.opencontainers.image.created';
/** Recipes in flight at once. ponytail: a constant; make it a flag if a registry needs fewer. */
const CONCURRENCY = 8;

/**
 * Quote a value for the manifest. Recipe names carry parentheses, equals
 * signs and dots — and could carry a colon — so nothing goes in bare.
 */
function q(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function collectRecipes(recipesDir) {
  const files = findRecipes(recipesDir);
  if (files.length === 0) {
    console.error(`error: no recipe files found in ${recipesDir}/`);
    process.exit(1);
  }
  return files.map((file) => {
    const rel = recipePath(recipesDir, file);
    try {
      return { path: rel, file, summary: summarise(readRecipe(file), rel) };
    } catch (err) {
      console.error(`error: ${rel}: ${err.message}`);
      process.exit(1);
    }
  });
}

function generateManifest(recipesDir, version) {
  const entries = collectRecipes(recipesDir).sort((a, b) => a.path.localeCompare(b.path));

  const lines = [
    `artifact-type: ${INDEX_ARTIFACT_TYPE}`,
    'annotations:',
    '  name: spark-recipes',
    `  version: ${version}`,
    '  description: Spark Pulse recipe collection',
    '  url: https://github.com/kharkevich-engineering-lab/spark-pulse-recipes',
    '  vendor: Kharkevich Engineering Lab',
    '  license: MIT',
    'manifests:',
  ];

  for (const { path, summary } of entries) {
    lines.push(`  - path: ${q(path)}`);
    lines.push(`    mediaType: ${RECIPE_MEDIA_TYPE}`);
    lines.push('    annotations:');
    lines.push(`      name: ${q(summary.name)}`);
    lines.push(`      model: ${q(summary.model)}`);
    lines.push(`      container: ${q(summary.container)}`);
    lines.push(`      recipe_version: ${q(summary.recipe_version)}`);
    lines.push(`      engines: ${q(summary.engines.join(','))}`);
    lines.push(`      solo_only: ${q(summary.solo_only)}`);
    lines.push(`      cluster_only: ${q(summary.cluster_only)}`);
    lines.push(`      serves: ${q(summary.serves)}`);
    // The recipe's file in this repository. The layer is titled for the
    // display name, so without this a control plane could not install a
    // recipe by the file name this repository and its README use.
    lines.push(`      path: ${q(path)}`);
    if (summary.min_nodes !== null && summary.min_nodes !== undefined) {
      lines.push(`      min_nodes: ${q(summary.min_nodes)}`);
    }
  }

  return lines.join('\n') + '\n';
}

const sha256 = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/** Keys in byte order, as the layout this replaces wrote its annotation maps. */
function sorted(map) {
  return Object.fromEntries(Object.keys(map).sort().map((k) => [k, map[k]]));
}

/** A recipe's annotations: every value a string, absent ones left out. */
function annotationsOf(path, summary) {
  const a = {
    name: String(summary.name),
    model: String(summary.model),
    container: String(summary.container),
    recipe_version: String(summary.recipe_version),
    engines: summary.engines.join(','),
    solo_only: String(summary.solo_only),
    cluster_only: String(summary.cluster_only),
    serves: String(summary.serves),
    path,
  };
  if (summary.min_nodes !== null && summary.min_nodes !== undefined) {
    a.min_nodes = String(summary.min_nodes);
  }
  return a;
}

/**
 * What a push sends, built without touching the network: per recipe its
 * layer and manifest, then the index. Pure but for reading the recipe files.
 */
export function buildCollection(recipesDir, version, created) {
  const config = Buffer.from('{}');
  const entries = collectRecipes(recipesDir).sort((a, b) => a.path.localeCompare(b.path));
  const recipes = entries.map(({ path, file, summary }) => {
    const layer = readFileSync(file);
    const annotations = annotationsOf(path, summary);
    const manifest = Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        mediaType: MANIFEST_MEDIA_TYPE,
        artifactType: RECIPE_ARTIFACT_TYPE,
        config: { mediaType: CONFIG_MEDIA_TYPE, digest: sha256(config), size: config.length },
        layers: [
          {
            mediaType: RECIPE_MEDIA_TYPE,
            digest: sha256(layer),
            size: layer.length,
            annotations: sorted({ ...annotations, [CREATED]: created }),
          },
        ],
        annotations: { [CREATED]: created },
      })
    );
    return { path, layer, manifest, digest: sha256(manifest), annotations };
  });
  const index = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: INDEX_MEDIA_TYPE,
      artifactType: INDEX_ARTIFACT_TYPE,
      manifests: recipes.map((r) => ({
        mediaType: MANIFEST_MEDIA_TYPE,
        digest: r.digest,
        size: r.manifest.length,
        annotations: sorted(r.annotations),
        platform: { architecture: '', os: '' },
      })),
      annotations: sorted({
        name: 'spark-recipes',
        version,
        description: 'Spark Pulse recipe collection',
        url: 'https://github.com/kharkevich-engineering-lab/spark-pulse-recipes',
        vendor: 'Kharkevich Engineering Lab',
        license: 'MIT',
      }),
    })
  );
  return { config, recipes, index };
}

/** One repository of a registry, over its HTTP API, with the token it asks for. */
function registryClient(registry, repository, username, password) {
  const base = `https://${registry}/v2/${repository}`;
  let bearer = '';

  async function authorise(challenge) {
    // `Bearer realm="…",service="…",scope="…"`: ask the realm for a token.
    const fields = Object.fromEntries(
      [...challenge.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]])
    );
    if (!fields.realm) throw new Error(`the registry asks for credentials this cannot give: ${challenge}`);
    const url = new URL(fields.realm);
    if (fields.service) url.searchParams.set('service', fields.service);
    url.searchParams.set('scope', `repository:${repository}:pull,push`);
    const headers = password
      ? { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` }
      : {};
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`no token from ${url.origin}: ${res.status} ${await res.text()}`);
    const body = await res.json();
    bearer = body.token ?? body.access_token ?? '';
  }

  async function call(method, url, { headers = {}, body } = {}) {
    for (let attempt = 0; ; attempt += 1) {
      let res;
      try {
        res = await fetch(url, {
          method,
          body,
          headers: { ...headers, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
          signal: AbortSignal.timeout(60_000),
        });
      } catch (err) {
        if (attempt >= 3) throw new Error(`${method} ${url}: ${err.message}`);
        continue;
      }
      if (res.status === 401 && attempt === 0) {
        await authorise(res.headers.get('www-authenticate') ?? '');
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        await new Promise((done) => setTimeout(done, 1000 * (attempt + 1)));
        continue;
      }
      return res;
    }
  }

  async function ensure(res, what, ...ok) {
    if (!ok.includes(res.status)) {
      throw new Error(`${what}: ${res.status} ${(await res.text()).slice(0, 300)}`);
    }
    return res;
  }

  return {
    async blob(bytes) {
      const digest = sha256(bytes);
      if ((await call('HEAD', `${base}/blobs/${digest}`)).status === 200) return;
      const start = await ensure(await call('POST', `${base}/blobs/uploads/`), `upload of ${digest}`, 202);
      const where = new URL(start.headers.get('location'), `https://${registry}`);
      where.searchParams.set('digest', digest);
      await ensure(
        await call('PUT', where, { body: bytes, headers: { 'Content-Type': 'application/octet-stream' } }),
        `blob ${digest}`,
        201
      );
    },
    async manifest(reference, bytes, mediaType) {
      await ensure(
        await call('PUT', `${base}/manifests/${reference}`, {
          body: bytes,
          headers: { 'Content-Type': mediaType },
        }),
        `manifest ${reference}`,
        201
      );
    },
  };
}

async function pushCollection(collection, registry, repository, version, username, password) {
  const client = registryClient(registry, repository, username, password);
  const started = Date.now();
  await client.blob(collection.config);
  const queue = [...collection.recipes];
  async function worker() {
    for (let recipe = queue.shift(); recipe; recipe = queue.shift()) {
      await client.blob(recipe.layer);
      await client.manifest(recipe.digest, recipe.manifest, MANIFEST_MEDIA_TYPE);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  // The index last: a tag never names a recipe the registry does not hold.
  for (const tag of [version, 'latest']) {
    await client.manifest(tag, collection.index, INDEX_MEDIA_TYPE);
  }
  console.log(
    `pushed ${collection.recipes.length} recipes and the index ${sha256(collection.index)} ` +
      `as ${version} and latest in ${((Date.now() - started) / 1000).toFixed(1)} s`
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      'recipes-dir': { type: 'string', default: RECIPES_DIR },
      registry: { type: 'string', default: DEFAULT_REGISTRY },
      namespace: { type: 'string', default: DEFAULT_NAMESPACE },
      repository: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      version: { type: 'string' },
      username: { type: 'string' },
    },
    strict: false,
  });

  const recipesDir = resolve(values['recipes-dir'] ?? RECIPES_DIR);
  const registry = values.registry ?? DEFAULT_REGISTRY;
  const namespace = values.namespace ?? DEFAULT_NAMESPACE;
  const repository = values.repository ?? DEFAULT_NAMESPACE;
  const version = values.version ?? DEFAULT_VERSION;
  const ref = `${registry}/${namespace}/${repository}:${version}`;

  if (values['dry-run']) {
    console.log(`manifest:\n${generateManifest(recipesDir, version)}`);
    const collection = buildCollection(recipesDir, version, '1970-01-01T00:00:00Z');
    console.log(`# dry-run: would push ${collection.recipes.length} recipes and their index to ${ref} and :latest`);
    return;
  }

  const created = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  console.log(`pushing: ${ref}`);
  try {
    await pushCollection(
      buildCollection(recipesDir, version, created),
      registry,
      `${namespace}/${repository}`,
      version,
      values.username ?? process.env.GITHUB_ACTOR ?? '',
      process.env.GITHUB_TOKEN ?? ''
    );
  } catch (err) {
    console.error(`error: failed to push: ${err.message}`);
    process.exit(1);
  }
  console.log('done: collection published');
}

// Run only as a script, so the builder can be imported and checked.
if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  main();
}

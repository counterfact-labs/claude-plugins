import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

export function workflow(filename, env = process.env) {
  const path = new URL('../.github/workflows/' + filename, import.meta.url);
  assert.ok(existsSync(path), `the ${filename} workflow must exist`);
  // BaseLoader preserves GitHub's on key instead of treating it as YAML 1.1 true.
  const parsed = spawnSync('python3', ['-c',
    'import json,sys\ntry:\n import yaml\nexcept ImportError:\n sys.exit("Workflow tests require Python 3 with PyYAML (python3 -m pip install PyYAML).")\njson.dump(yaml.load(sys.stdin, Loader=yaml.BaseLoader), sys.stdout)'], {
    input: readFileSync(path, 'utf8'), env, encoding: 'utf8', timeout: 5000,
  });
  assert.ok(!parsed.error, 'Workflow tests require Python 3 with PyYAML: ' + parsed.error?.message);
  assert.equal(parsed.status, 0, parsed.stderr);
  return JSON.parse(parsed.stdout);
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';

const read = n => JSON.parse(zlib.gunzipSync(Buffer.from(fs.readFileSync(new URL(`../src/control/demo03/${n}.b64`, import.meta.url), 'utf8'), 'base64')).toString());
const ds = ['original', 'baseline', 'optimized'].map(read);
const totals = [];

for (const d of ds) {
  assert.equal(d.format, 'sumo3d.replay');
  assert.equal(typeof d.network, 'string');
  assert.ok(Array.isArray(d.bodies));
  assert.equal(d.frames.length, 990);
  let sum = 0;
  d.frames.forEach((f, i) => {
    assert.ok(Array.isArray(f) && f.length === 2);
    assert.equal(f[0], i);
    assert.ok(Array.isArray(f[1]));
    sum += f[1].length;
    for (const p of f[1]) {
      assert.ok(Array.isArray(p) && p.length === 5);
      assert.ok(Number.isInteger(p[0]) && p[0] >= 0 && p[0] < d.bodies.length);
      assert.ok(p.slice(1).every(Number.isFinite));
    }
  });
  totals.push(sum);
  assert.ok(Array.isArray(d.signals));
  let last = -1;
  for (const s of d.signals) {
    assert.ok(Array.isArray(s) && s.length === 3);
    assert.ok(Number.isInteger(s[0]) && s[0] > last);
    last = s[0];
    assert.equal(s[1], 'J');
    assert.equal(typeof s[2], 'string');
    assert.equal(s[2].length, 19);
    for (const i of [0, 5, 9, 15]) assert.equal(s[2][i], 'g');
  }
}
assert.deepEqual(totals, [91600, 93275, 93168]);
for (const i of [1, 2]) {
  assert.equal(ds[i].network, ds[0].network);
  assert.deepEqual(ds[i].bodies, ds[0].bodies);
}

const states = d => {
  const out = Array(990).fill(null);
  let j = -1;
  for (let t = 0; t < 990; t++) {
    while (j + 1 < d.signals.length && d.signals[j + 1][0] <= t) j++;
    if (j >= 0) out[t] = d.signals[j][2];
  }
  return out;
};
const bs = states(ds[1]);
const os = states(ds[2]);
assert.equal(bs.findIndex((v, i) => v !== os[i]), 855);
assert.equal(bs[860][1], 'y');
assert.equal(os[860][10], 'G');

console.log('demo03 回归测试通过');

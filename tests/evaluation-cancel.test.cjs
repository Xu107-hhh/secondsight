const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('cancelled evaluation finishing late cannot disconnect the next run abort controller', async () => {
  const source = fs.readFileSync(require.resolve('../web/eval-v2.js'), 'utf8');
  const actual = source.slice(source.indexOf('  async function post('), source.indexOf('  async function image('));
  const requests = [];
  const context = {AbortController, DOMException, setTimeout, clearTimeout, ascii: JSON.stringify,
    fetch: (_url, options) => new Promise(resolve => requests.push({signal: options.signal, resolve}))};
  vm.createContext(context);
  vm.runInContext(`let token = 0, controller = null; ${actual}
    globalThis.post = post; globalThis.stop = () => {token++; controller?.abort(); controller = null;};`, context);
  const first = context.post('/test', {}, 0);
  context.stop();
  const second = context.post('/test', {}, 1);
  requests[0].resolve({ok: true, json: async () => ({})});
  await assert.rejects(first, {name: 'AbortError'});
  context.stop();
  try { assert.equal(requests[1].signal.aborted, true); }
  finally {
    requests[1].resolve({ok: true, json: async () => ({})});
    await assert.rejects(second, {name: 'AbortError'});
  }
});

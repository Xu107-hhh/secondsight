const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSpeechLeveler } = require('../web/speech.js');

const tone = (amplitude, length = 24000) => Float32Array.from({ length }, (_, i) => amplitude * Math.sin(2 * Math.PI * 300 * i / 24000));
const rms = samples => Math.sqrt(samples.reduce((energy, value) => energy + value * value, 0) / samples.length);
function process(samples, sizes = [samples.length]) {
  assert.equal(typeof createSpeechLeveler, 'function');
  const leveler = createSpeechLeveler(24000), chunks = [];
  let offset = 0, index = 0;
  while (offset < samples.length) {
    const size = sizes[index++ % sizes.length];
    chunks.push(leveler.push(samples.subarray(offset, offset + size)));
    offset += size;
  }
  chunks.push(leveler.flush());
  assert.equal(leveler.flush().length, 0);
  const output = new Float32Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  return output;
}

test('quiet and louder speech reach the same level while preserving timing and zero crossings', () => {
  const quiet = tone(0.04), louder = tone(0.09);
  const a = process(quiet), b = process(louder);
  assert.equal(a.length, quiet.length);
  assert.ok(Math.abs(20 * Math.log10(rms(a) / rms(b))) < 1);
  assert.ok(Math.abs(20 * Math.log10(rms(a)) + 22) < 1);
  assert.deepEqual(Array.from(a, Math.sign), Array.from(quiet, Math.sign));
});

test('network packet boundaries do not change normalization or truncate a partial final frame', () => {
  const input = tone(0.065, 24317);
  const whole = process(input), fragmented = process(input, [1, 73, 957, 2, 4093]);
  assert.equal(fragmented.length, input.length);
  assert.deepEqual(fragmented, whole);
});

test('silence and low background noise stay unchanged and do not increase later gain', () => {
  const input = new Float32Array(1920), spoken = tone(0.06, 480);
  input.set(spoken, 480); input.fill(0.00001, 960, 1440); input.set(spoken, 1440);
  const output = process(input);
  assert.deepEqual(output.slice(0, 480), input.slice(0, 480));
  assert.deepEqual(output.slice(960, 1440), input.slice(960, 1440));
  assert.ok(Math.abs(rms(output.slice(480, 960)) - rms(output.slice(1440))) < 0.001);
});

test('a loud transient is kept within headroom without dropping the end of the utterance', () => {
  const input = tone(0.03, 1117); input[500] = 0.99; input[1100] = -1;
  const output = process(input, [37, 101]);
  assert.equal(output.length, input.length);
  assert.ok(output.every(value => Number.isFinite(value) && Math.abs(value) <= 0.9));
  assert.ok(output[500] > 0 && output[1100] < 0);
});

test('the first complete 20ms frame can be played before the network response ends', () => {
  assert.equal(typeof createSpeechLeveler, 'function');
  const leveler = createSpeechLeveler(24000), samples = tone(0.06, 480);
  assert.equal(leveler.push(samples.subarray(0, 479)).length, 0);
  assert.equal(leveler.push(samples.subarray(479)).length, 480);
});

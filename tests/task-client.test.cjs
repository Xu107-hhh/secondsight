const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const clientPath = path.join(__dirname, '../web/task-client.js');
const impl = fs.existsSync(clientPath) ? require(clientPath) : {};
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const response = (revision = 1) => ({ state: { id: 'task-a', revision, domain: 'aid', status: 'active', facts: { private: true } }, answer: '回答', speech: '只读这句', evidence: [], missing: [], next_steps: [], changes: [], warnings: [] });

test('new dialogue turns use unique IDs and retry preserves the complete original request', async () => {
  const sent = []; let fail = true;
  const client = impl.createTaskClient({ turn: async body => { sent.push(body); if (fail) { fail = false; throw new Error('断线'); } return response(); } });
  await client.submit({ text: '哪种材质更符合我的需求', scene: 'aid' });
  await client.retry(); await client.submit({ action: 'next', scene: 'aid' });
  assert.equal(sent[0].dialogue_version, 1); assert.ok(sent[0].turn_id);
  assert.deepEqual(sent[1], sent[0]); assert.notEqual(sent[2].turn_id, sent[0].turn_id);
  assert.equal(sent[2].dialogue_version, 1);
});

test('local visual pairs retain frame identity, are bounded, and restore only with their scene', async () => {
  const sent = []; const client = impl.createTaskClient({ turn: async body => { sent.push(body); return response(); } });
  for (let i = 0; i < 4; i++) client.rememberExchange({ question: '看这张图' + i, answer: '字'.repeat(1200), image: { id: 'frame-' + i }, id: 'quick-' + i });
  const look = client.saveSession(); client.restoreSession(null);
  await client.submit({ scene: 'aid', text: '选盲杖' }); assert.deepEqual(sent[0].conversation_context, []);
  client.restoreSession(look);
  await client.submit({ scene: 'look', text: '左边那个呢', images: [{ id: 'frame-3', data_url: 'data:image/jpeg;base64,AA==' }], focus_image_id: 'frame-3' });
  const context = sent[1].conversation_context;
  assert.equal(context.length, 6); assert.deepEqual(context.map(item => item.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
  assert.ok(context.every(item => item.text.length <= 1000));
  assert.match(context[0].text, /frame-1/); assert.match(context[4].text, /frame-3/);
  assert.match(context[4].text, /历史画面/); assert.equal(sent[1].focus_image_id, 'frame-3');
});

test('committed dialogue message is one frozen answer for display and all speech', async () => {
  const server = { ...response(), message: { id: 'm1', text: '可见正文。必要提醒。' } };
  const client = impl.createTaskClient({ turn: async () => server });
  const committed = await client.submit({ text: '问问题' }); server.message.text = '后来变化';
  assert.equal(committed.answer, '可见正文。必要提醒。'); assert.equal(committed.speech, committed.answer);
  assert.equal(committed.message.id, 'm1');
});

test('local context survives failure and is consumed only after canonical dialogue accepts it', async () => {
  const sent = []; let fail = true;
  const client = impl.createTaskClient({ turn: async body => {
    sent.push(body); if (fail) { fail = false; throw new Error('断线'); }
    return { ...response(), state: { ...response().state, dialogue: { history: body.conversation_context } } };
  } });
  client.rememberExchange({ question: '看一眼', answer: '左边有两个盒子', image: { id: 'frame-a' } });
  await client.submit({ text: '左边那个' }); await client.retry(); await client.submit({ text: '然后呢' });
  assert.equal(sent[0].conversation_context.length, 2); assert.deepEqual(sent[1], sent[0]);
  assert.equal(sent[2].conversation_context.length, 0); assert.equal(sent[2].state.dialogue.history[1].text, '左边有两个盒子');
});

test('cancel suppresses a late response even when the transport ignores abort', async () => {
  assert.equal(typeof impl.createTaskClient, 'function', 'task client must exist');
  const wait = deferred(); let signal;
  const client = impl.createTaskClient({ turn: (_body, options) => { signal = options.signal; return wait.promise; } });
  const pending = client.submit({ text: '旧问题', images: [] });
  client.cancel(); assert.equal(signal.aborted, true);
  wait.resolve(response()); await pending;
  assert.equal(client.snapshot().state, null);
  assert.equal(client.snapshot().busy, false);
});

test('an interrupted unanswered input reaches the next turn without its old image or a fabricated assistant', async () => {
  const old = deferred(), sent = [];
  const client = impl.createTaskClient({ turn: async body => { sent.push(body); return sent.length === 1 ? old.promise : response(); } });
  const first = client.submit({ text: '我要一根轻便的盲杖', images: [{ id: 'old-image', data_url: 'data:image/png;base64,T0xE' }] });
  client.cancel();
  await client.submit({ text: '而且预算二百元', images: [{ id: 'new-image', data_url: 'data:image/png;base64,TkVX' }] });
  assert.deepEqual(sent[1].unanswered_user_turns, [{ turn_id: sent[0].turn_id, text: '我要一根轻便的盲杖' }]);
  assert.notEqual(sent[1].turn_id, sent[0].turn_id); assert.deepEqual(sent[1].conversation_context, []);
  assert.deepEqual(sent[1].images.map(image => image.id), ['new-image']);
  old.resolve(response(99)); await first;
  await client.submit({ text: '继续' }); assert.deepEqual(sent[2].unanswered_user_turns, []);
  assert.equal(sent[2].state.revision, 1);
});

test('failed unanswered turns survive exact retries and successful IDs are consumed once', async () => {
  const sent = []; let fail = true;
  const client = impl.createTaskClient({ turn: async body => { sent.push(body); if (fail) { fail = false; throw new Error('断线'); } return response(); } });
  await client.submit({ text: '需要轻便' }); await client.retry(); await client.submit({ text: '需要折叠' });
  assert.deepEqual(sent[1], sent[0]); assert.deepEqual(sent[2].unanswered_user_turns, []);
  fail = true; await client.submit({ text: '预算二百' }); await client.submit({ text: '走路用' });
  assert.deepEqual(sent[4].unanswered_user_turns, [{ turn_id: sent[3].turn_id, text: '预算二百' }]);
  assert.equal(sent[4].unanswered_user_turns.some(turn => turn.turn_id === sent[4].turn_id), false);
});

test('unanswered inputs are bounded text only and follow saved scene ownership and new-task reset', async () => {
  const sent = []; const client = impl.createTaskClient({ turn: async body => { sent.push(body); return response(); } });
  for (let i = 0; i < 8; i++) client.rememberUserTurn({ turn_id: 'unanswered-' + i, text: String(i) + '字'.repeat(6500), images: ['must not be saved'] });
  const aid = client.saveSession(); client.restoreSession(null);
  await client.submit({ text: '铁路协助', scene: 'travel' }); assert.deepEqual(sent[0].unanswered_user_turns, []);
  client.restoreSession(aid); await client.submit({ text: '补充条件', scene: 'aid' });
  assert.deepEqual(sent[1].unanswered_user_turns.map(turn => turn.turn_id), Array.from({ length: 6 }, (_, i) => 'unanswered-' + (i + 2)));
  assert.ok(sent[1].unanswered_user_turns.every(turn => turn.text.length === 6000 && Object.keys(turn).sort().join(',') === 'text,turn_id'));
  client.restoreSession(aid); client.newTask(); await client.submit({ text: '新对话' }); assert.deepEqual(sent[2].unanswered_user_turns, []);
});

test('a recorded native input reuses its ID when checked and leaves the queue after a paired reply', async () => {
  const sent = []; const client = impl.createTaskClient({ turn: async body => { sent.push(body); return response(); } });
  const turn_id = client.rememberUserTurn({ text: '这是什么' });
  await client.submit({ text: '这是什么', turn_id });
  assert.equal(sent[0].turn_id, turn_id); assert.deepEqual(sent[0].unanswered_user_turns, []);
  const native = client.rememberUserTurn({ text: '聊聊天' });
  client.rememberExchange({ question: '聊聊天', answer: '想聊什么', user_turn_id: native });
  await client.submit({ text: '读一下' }); assert.deepEqual(sent[1].unanswered_user_turns, []);
  assert.deepEqual(sent[1].conversation_context, [{ role: 'user', text: '聊聊天' }, { role: 'assistant', text: '想聊什么' }]);
});

test('new task and input changes invalidate captured ASR and speech tokens', () => {
  assert.equal(typeof impl.createTaskClient, 'function');
  const client = impl.createTaskClient({ turn: async () => response() });
  const recording = client.token(); client.inputChanged();
  assert.equal(client.isCurrent(recording), false);
  const speech = client.token(); client.newTask();
  assert.equal(client.isCurrent(speech), false);
  assert.deepEqual(client.snapshot().history, []);
});

test('opaque state and all labeled images survive domain changes; reuse is explicit', async () => {
  assert.equal(typeof impl.createTaskClient, 'function');
  const sent = []; const source = response();
  const client = impl.createTaskClient({ turn: async body => { sent.push(body); return source; } });
  await client.submit({ text: '选辅具', images: [{ id: 'p1', data_url: 'data:image/jpeg;base64,AA==', label: '说明书' }] });
  const photos = [{ id: 'p1', data_url: 'data:image/jpeg;base64,AA==', label: '说明书' }];
  await client.submit({ text: '坐高铁', images: photos });
  assert.deepEqual(sent[1].state, source.state);
  assert.deepEqual(sent[1].images, photos);
  assert.equal(sent[1].reuse_aid, false);
  assert.equal(client.snapshot().history.length, 2);
  await client.submit({ text: '带这个辅具', images: photos, reuse_aid: true });
  assert.equal(sent[2].reuse_aid, true);
});

test('retry retains original failed payload and later edits cannot mutate it', async () => {
  assert.equal(typeof impl.createTaskClient, 'function');
  let n = 0; const bodies = [];
  const client = impl.createTaskClient({ turn: async body => { bodies.push(structuredClone(body)); if (!n++) throw new Error('网络连接失败'); return response(); } });
  const images = [{ id: 'p1', data_url: 'data:image/jpeg;base64,AA==', label: '原图' }];
  await client.submit({ text: '检查承重', images }); images[0].label = '改变';
  assert.match(client.snapshot().error, /网络/);
  await client.retry(); assert.deepEqual(bodies[1], bodies[0]);
  assert.equal(client.snapshot().error, '');
});

test('ending a task invalidates previous work and accepts authoritative completed status', async () => {
  assert.equal(typeof impl.createTaskClient, 'function');
  const wait = deferred(); const done = response(2); done.state.status = 'completed';
  const client = impl.createTaskClient({ turn: body => body.action === 'end' ? Promise.resolve(done) : wait.promise });
  const old = client.submit({ text: '继续' });
  await client.submit({ action: 'end' });
  wait.resolve(response()); await old;
  assert.equal(client.snapshot().state.status, 'completed');
  assert.equal(client.snapshot().history.length, 1);
});

test('settings allow only local preferences, tolerate corrupt or denied storage', () => {
  assert.equal(typeof impl.savePreferences, 'function');
  const map = new Map(); const storage = { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value) };
  impl.savePreferences(storage, { font: 'large', rate: 1.2, autoSpeak: false, state: { secret: 1 }, images: ['private'], apiKey: 'secret' });
  const saved = JSON.parse([...map.values()][0]);
  assert.deepEqual(saved, { font: 'large', rate: 1.2, autoSpeak: false });
  assert.equal(impl.loadPreferences(storage).font, 'large');
  assert.equal(impl.loadPreferences({ getItem() { throw new Error('denied'); } }).rate, 1);
});

test('speech chunks preserve every character and prefer sentence boundaries under 300', () => {
  assert.equal(typeof impl.splitSpeech, 'function');
  const text = '先确认尺寸。' + '尺'.repeat(302) + '然后联系车站。' + 'A'.repeat(620);
  const parts = impl.splitSpeech(text);
  assert.equal(parts.join(''), text);
  assert.ok(parts.every(part => part.length > 0 && part.length <= 300));
  assert.equal(parts[0], '先确认尺寸。');
  assert.deepEqual(impl.splitSpeech(''), []);
});

test('WAV conversion uses 16k mono PCM and preserves duration', () => {
  assert.equal(typeof impl.encodeWav, 'function');
  const bytes = impl.encodeWav(new Float32Array(48000).fill(0.5), 48000);
  const view = new DataView(bytes);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(40, true), 32000);
  assert.equal(bytes.byteLength, 32044);
});

test('travel extraction preserves the last confirmed result and never adds a draft to history', async () => {
  const confirmed = response();
  const draft = { task_id: 'task-a', base_revision: 1, upserts: [{ id: 'l1', mode: 'rail' }], remove_ids: [], missing: [], summary: '请确认' };
  const sent = [];
  const client = impl.createTaskClient({ turn: async body => { sent.push(body); return body.action === 'travel_draft' ? { ...confirmed, travel_draft: draft } : confirmed; } });
  await client.submit({ text: '旧问题' });
  await client.submit({ action: 'travel_draft', text: '明天高铁' });
  assert.deepEqual(client.snapshot().travelDraft, draft);
  assert.equal(client.snapshot().result.answer, confirmed.answer);
  assert.equal(client.snapshot().result.speech, confirmed.answer);
  assert.deepEqual(client.snapshot().result.state, confirmed.state);
  assert.equal(client.snapshot().history.length, 1);
  await client.confirmTravelDraft({ upserts: [{ id: 'l1', mode: 'air', operator: 'MU' }], remove_ids: [] });
  assert.equal(sent[2].text, '', 'structured confirmation must not mix a natural-language turn');
  assert.deepEqual(sent[2].travel_update, { task_id: 'task-a', base_revision: 1, upserts: [{ id: 'l1', mode: 'air', operator: 'MU' }], remove_ids: [] });
  assert.equal(client.snapshot().travelDraft, null);
});

test('cancel, changed input and new tasks invalidate a draft; late or mismatched drafts cannot be confirmed', async () => {
  const wait = deferred();
  const client = impl.createTaskClient({ turn: () => wait.promise });
  const pending = client.submit({ action: 'travel_draft', text: '明天高铁' });
  client.cancel(); wait.resolve({ ...response(), travel_draft: { task_id: 'task-a', base_revision: 1, upserts: [] } }); await pending;
  assert.equal(client.snapshot().travelDraft, null);
  assert.equal(await client.confirmTravelDraft({ upserts: [] }), null);
  const valid = impl.createTaskClient({ turn: async () => ({ ...response(), travel_draft: { task_id: 'task-a', base_revision: 1, upserts: [], remove_ids: [] } }) });
  await valid.submit({ action: 'travel_draft' }); valid.inputChanged();
  assert.equal(valid.snapshot().travelDraft, null);
  await valid.submit({ action: 'travel_draft' }); valid.newTask();
  assert.equal(await valid.confirmTravelDraft({ upserts: [] }), null);
  const wrong = impl.createTaskClient({ turn: async () => ({ ...response(), travel_draft: { task_id: 'old-task', base_revision: 1, upserts: [] } }) });
  await wrong.submit({ action: 'travel_draft' });
  assert.equal(wrong.snapshot().travelDraft, null);
  assert.match(wrong.snapshot().error, /行程草稿/);
});

test('manual and recheck draft binding uses only the new task identity', async () => {
  const sent = [];
  const client = impl.createTaskClient({ turn: async body => { sent.push(body); return { ...response(0), state: { id: 'new-task', revision: 0 }, travel_draft: { task_id: 'new-task', base_revision: 0, upserts: [], remove_ids: [] } }; } });
  await client.submit({ action: 'travel_draft' });
  client.setTravelDraft({ upserts: [{ id: 'l1', mode: 'rail' }], remove_ids: [], summary: '重新确认' });
  assert.equal(client.snapshot().travelDraft.task_id, 'new-task');
  assert.equal(client.snapshot().travelDraft.base_revision, 0);
  assert.equal(sent[0].state, null);
});

test('a server-detected travel draft in a normal turn is still unconfirmed', async () => {
  const client = impl.createTaskClient({ turn: async () => ({ ...response(), travel_draft: { task_id: 'task-a', base_revision: 1, upserts: [], remove_ids: [], missing: ['选择行程段'] } }) });
  await client.submit({ action: 'turn', text: '改成明天' });
  assert.equal(client.snapshot().result, null);
  assert.equal(client.snapshot().history.length, 0);
  assert.deepEqual(client.snapshot().travelDraft.missing, ['选择行程段']);
});

test('manual fallback clears a failed extraction retry without changing confirmed state', async () => {
  let calls = 0;
  const client = impl.createTaskClient({ turn: async () => { if (calls++) throw new Error('提取失败'); return response(); } });
  await client.submit({ text: '已有结果' }); await client.submit({ action: 'travel_draft', text: '修改行程' });
  assert.equal(client.snapshot().canRetry, true);
  client.setTravelDraft({ upserts: [{ id: 'l1', mode: 'rail' }] });
  assert.equal(client.snapshot().error, ''); assert.equal(client.snapshot().canRetry, false);
  assert.equal(client.snapshot().state.id, 'task-a');
});

test('general preparation preserves topic on retry and ignores a reply after transport changes', async () => {
  const sent = []; let rejectFirst = true;
  const client = impl.createTaskClient({ turn: async body => { sent.push(body); if (rejectFirst) { rejectFirst = false; throw new Error('网络暂不可用'); } return response(); } });
  const topic = { mode: 'rail', operator: 'CR', service: 'transfer' };
  await client.submit({ action: 'travel_info', travel_info: topic, text: '高铁／火车：中转换乘' });
  topic.mode = 'air';
  await client.retry();
  assert.deepEqual(sent[1].travel_info, { mode: 'rail', operator: 'CR', service: 'transfer' });
  assert.equal(client.snapshot().travelDraft, null);
  let resolve;
  const late = impl.createTaskClient({ turn: () => new Promise(done => { resolve = done; }) });
  const pending = late.submit({ action: 'travel_info', travel_info: topic });
  late.cancel(); resolve(response()); await pending;
  assert.equal(late.snapshot().result, null);
});

test('shopping scene and entry survive retry without leaking into later unselected requests', async () => {
  const sent = []; let fail = true;
  const client = impl.createTaskClient({ turn: async body => {
    sent.push(structuredClone(body));
    if (fail) { fail = false; throw new Error('连接失败'); }
    return response();
  } });
  await client.submit({ text: '看看这件商品', scene: 'aid', shopping_entry: 'product' });
  assert.equal(sent[0].scene, 'aid'); assert.equal(sent[0].shopping_entry, 'product');
  await client.retry(); assert.deepEqual(sent[1], sent[0]);
  client.newTask();
  await client.submit({ text: '这是什么', scene: 'look' });
  assert.equal(sent[2].state, null); assert.equal(sent[2].scene, 'look');
  assert.equal(sent[2].shopping_entry, undefined);
});

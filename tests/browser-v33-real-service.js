/* Actual local/authorized candidate knowledge API; no mocks or model calls.
   This checks topic coverage and saved advice, not reservations or real devices. */
async (page) => {
  await page.unrouteAll({ behavior: 'wait' });
  await page.addInitScript(() => {
    window.confirm = () => true;
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
  });
  await page.setViewportSize({ width: 390, height: 844 }); await page.reload();
  const byId = id => page.locator('#' + id), records = [];
  const check = (value, message) => { if (!value) throw new Error(message); };
  const query = async service => {
    const pending = page.waitForResponse(r => r.url().endsWith('/task/turn') && r.request().method() === 'POST');
    await byId('travel-topic-' + service).click(); const response = await pending, data = await response.json();
    check(response.ok(), 'Knowledge request failed: ' + response.status());
    check(data.meta.llm_calls === 0 && !data.travel_draft && !data.state.journey.legs.length, 'Knowledge query invoked a model or created an itinerary');
    records.push({ topic: data.travel_info, status: response.status(), answer: data.answer, sourceIds: data.evidence.map(e => e.source_id), meta: data.meta });
    await page.waitForFunction(() => document.getElementById('answer-panel').getAttribute('aria-busy') === 'false'); return data;
  };
  await byId('scene-travel').click();
  await byId('travel-browse').click();
  for (const mode of ['metro', 'bus', 'taxi', 'rail', 'coach', 'ferry', 'walk']) {
    await byId('travel-mode-' + mode).click(); await query('visual_assistance'); await byId('travel-back').click();
  }
  await byId('travel-mode-air').click(); await byId('travel-carrier-MU').click();
  const east = await query('guide_dog'); check(east.evidence.some(e => e.source_id === 'air-ceair-domestic-guide-dog'), 'East source missing');
  await byId('travel-back').click(); await byId('travel-carrier-CA').click();
  const ca = await query('guide_dog');
  check(ca.evidence.some(e => e.source_id === 'air-airchina-guide-dog') && !ca.evidence.some(e => e.source_id.startsWith('air-ceair')), 'Carrier change retained stale evidence');
  check(await page.locator('#journey-tools, #journey-draft, #travel-check-time').count() === 0, 'Retired itinerary form returned');
  await byId('save-result').click(); await page.reload(); await byId('open-saved').click();
  await byId('saved-list').getByText('查看结果', { exact: true }).first().click();
  check((await byId('saved-detail-body').innerText()).includes(ca.answer), 'Saved guidance missing after refresh');
  await byId('close-saved').click(); await page.setViewportSize({ width: 1280, height: 900 });
  await byId('scene-travel').click(); await byId('travel-browse').click(); check(await byId('travel-mode-walk').isVisible(), 'Desktop transport list missing');
  return { records, savedAfterReload: true, limitation: 'Real knowledge endpoint; no cloud speech, actual device or screen-reader validation.' };
}

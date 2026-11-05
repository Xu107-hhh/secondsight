/* Uses the actual local/authorized candidate API, no mocks and no model calls.
   Manually confirmed synthetic itinerary; not a real reservation or phone test. */
async (page) => {
  await page.unrouteAll({ behavior: 'wait' });
  await page.addInitScript(() => {
    window.confirm = () => true;
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
  });
  await page.setViewportSize({ width: 390, height: 844 }); await page.reload();
  const byId = id => page.locator('#' + id), records = [];
  const check = (condition, text) => { if (!condition) throw new Error(text); };
  const future = hours => new Date(Date.now() + (hours + 8) * 3600000).toISOString().slice(0, 16);
  const confirm = async label => {
    const responsePromise = page.waitForResponse(r => r.url().endsWith('/task/turn') && r.request().method() === 'POST');
    await byId('journey-confirm').click(); const response = await responsePromise, data = await response.json();
    check(response.ok(), label + ': HTTP ' + response.status() + ' ' + JSON.stringify(data.detail));
    records.push({ label, status: response.status(), answer: data.answer, journey_view: data.journey_view, meta: data.meta });
    await byId('journey-draft').waitFor({ state: 'hidden' }); return data;
  };
  await byId('scene-travel').click(); await byId('travel-manual').click();
  await byId('journey-1-mode').selectOption('rail'); await byId('journey-1-operator').selectOption('CR');
  await byId('journey-1-scope').selectOption('mainland_domestic'); await byId('journey-1-visual_assistance').check();
  await byId('journey-1-departure_at').fill(future(24));
  await byId('journey-add-leg').click(); await byId('journey-2-mode').selectOption('air');
  await byId('journey-2-operator').selectOption('MU'); await byId('journey-2-marketing_carrier').selectOption('MU');
  await byId('journey-2-scope').selectOption('mainland_domestic'); await byId('journey-2-guide_dog').check();
  await byId('journey-2-departure_at').fill(future(30));
  const first = await confirm('rail-and-east-dog');
  check(first.journey_view.legs.length === 2, 'Must retain two confirmed legs');
  const originalRail = first.journey_view.legs.find(l => l.mode === 'rail');
  check(first.journey_view.legs.find(l => l.mode === 'air').result.evidence.some(e => e.source_id === 'air-ceair-domestic-guide-dog'), 'East source missing');
  await byId('travel-manual').click();
  await byId('journey-2-operator').selectOption('CA'); await byId('journey-2-marketing_carrier').selectOption('CA');
  const second = await confirm('change-airchina-only');
  const rail = second.journey_view.legs.find(l => l.mode === 'rail'), air = second.journey_view.legs.find(l => l.mode === 'air');
  for (const key of ['id', 'mode', 'operator', 'scope', 'departure_at']) check(rail[key] === originalRail[key], 'Unrelated rail input changed: ' + key);
  check(air.result.answer.includes('48小时') && air.result.answer.includes('已过'), 'CA30h must explain48h application window');
  check(!air.result.evidence.some(e => e.source_id.startsWith('air-ceair')), 'Old airline evidence survived');
  check(air.result.evidence.some(e => e.source_id === 'air-airchina-guide-dog'), 'CA source missing');
  await byId('save-result').click(); await page.reload(); await byId('open-saved').click();
  await byId('saved-list').getByText('查看结果', { exact: true }).last().click();
  check((await byId('saved-detail-body').innerText()).includes('48小时'), 'Saved readable result lost current guidance');
  await page.screenshot({ path: 'output/playwright/v33-real-service-mobile.png' });
  await byId('close-saved').click(); await page.setViewportSize({ width: 1280, height: 900 });
  await byId('open-saved').click(); await byId('saved-list').getByText('查看结果', { exact: true }).last().click();
  await page.screenshot({ path: 'output/playwright/v33-real-service-desktop.png' });
  return { records, savedAfterReload: true, scope: 'Real API/manual synthetic itinerary; no LLM, actual phone, audio or TalkBack verification.' };
}

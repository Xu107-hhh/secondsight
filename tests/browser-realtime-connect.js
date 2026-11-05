/* Real provider handshake and audio RTP, with Chromium synthetic microphone.
   Run with --use-fake-ui-for-media-stream --use-fake-device-for-media-stream.
   Only connection milestones are recorded: no credentials, SDP, IDs or speech. */
async page => {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  await page.addInitScript(() => {
    localStorage.setItem('secondsight_v2_preferences', JSON.stringify({ autoSpeak: false, font: 'normal', rate: 1 }));
    window.realtimeConnectionProbe = { peers: [], media: [], events: [] };
    const media = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await media(constraints);
      window.realtimeConnectionProbe.media.push(stream); return stream;
    };
    const NativePeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends NativePeer {
      constructor(...args) {
        super(...args); window.realtimeConnectionProbe.peers.push(this);
        const watch = channel => channel.addEventListener('message', event => {
          try {
            const type = JSON.parse(event.data).type;
            if (['session.created', 'session.updated', 'error'].includes(type))
              window.realtimeConnectionProbe.events.push(type);
          } catch (_) {}
        });
        this.addEventListener('datachannel', event => watch(event.channel));
        const createChannel = this.createDataChannel.bind(this);
        this.createDataChannel = (...params) => { const channel = createChannel(...params); watch(channel); return channel; };
      }
    };
  });
  const statuses = [];
  const onResponse = response => { if (new URL(response.url()).pathname === '/realtime/session') statuses.push(response.status()); };
  page.on('response', onResponse);
  try {
    await page.reload();
    await page.locator('#scene-travel').click();
    const configuration = await page.evaluate(async () => {
      const info = await (await fetch('/realtime/health')).json();
      return { configured: info.configured, connection_tested: info.connection_tested, model: info.model };
    });
    check(configuration.configured && configuration.connection_tested === false, 'Health must report configuration only');
    await page.locator('#realtime-toggle').click();
    await page.locator('#realtime-confirm').click();
    await page.waitForFunction(() => performance.getEntriesByName('secondsight.realtime.media_ready').length > 0,
      null, { timeout: 30000 });
    await page.waitForFunction(async () => {
      const peer = window.realtimeConnectionProbe.peers.at(-1);
      if (!peer) return false;
      const stats = await peer.getStats();
      return [...stats.values()].some(stat => stat.type === 'outbound-rtp' && stat.kind === 'audio' && stat.packetsSent > 0);
    }, null, { timeout: 5000 });
    const connection = await page.evaluate(() => {
      const probe = window.realtimeConnectionProbe;
      return { events: probe.events, peer_state: probe.peers.at(-1).connectionState,
        ui: document.querySelector('#realtime-state').textContent,
        camera_requested: probe.media.some(stream => stream.getVideoTracks().length > 0),
        timings: performance.getEntriesByType('mark').filter(mark => mark.name.startsWith('secondsight.realtime.'))
          .map(mark => ({ stage: mark.name.replace('secondsight.realtime.', ''), elapsed_ms: mark.detail?.elapsed_ms })) };
    });
    check(statuses.length === 1 && statuses[0] === 200, 'Expected one successful SDP exchange');
    check(connection.events.includes('session.created') && connection.events.includes('session.updated'), 'Session configuration was not accepted');
    check(!connection.events.includes('error') && connection.peer_state === 'connected', 'Media connection failed');
    check(!connection.camera_requested, 'Travel must not request the camera');
    await page.locator('#realtime-end').click();
    const released = await page.evaluate(() => ({
      panel_hidden: document.querySelector('#realtime-panel').hidden,
      peers_closed: window.realtimeConnectionProbe.peers.every(peer => peer.connectionState === 'closed'),
      microphone_stopped: window.realtimeConnectionProbe.media.every(stream => stream.getTracks().every(track => track.readyState === 'ended')),
    }));
    check(Object.values(released).every(Boolean), 'Ending did not release the realtime connection');
    return { environment: 'Chromium synthetic microphone / real official provider', configuration,
      statuses, connection, audio_rtp_sent: true, released,
      not_tested: ['physical microphone', 'spoken recognition and model audio reply', 'physical camera', 'VoiceOver'] };
  } finally {
    page.off('response', onResponse);
    if (await page.locator('#realtime-end').isVisible()) await page.locator('#realtime-end').click();
  }
}

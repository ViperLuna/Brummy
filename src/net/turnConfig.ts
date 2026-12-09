/**
 * Our own relay (TURN) servers from Metered's free plan. Used when two devices can't reach each other directly,
 * e.g. Chrome on the same Wi-Fi. The password ships in the public page (that's how browser games work); the free
 * plan has a hard monthly cap and never bills. If usage looks odd, delete the credential in Metered and make a new one.
 */
const RELAY_USERNAME = '16153580f294186f8e8db06f';
const RELAY_PASSWORD = 'HMmT7AKgCpe3ymtQ';

export const RELAY_SERVERS: RTCIceServer[] = RELAY_PASSWORD
  ? [
      { urls: 'stun:stun.relay.metered.ca:80' },
      ...['turn:global.relay.metered.ca:80', 'turn:global.relay.metered.ca:80?transport=tcp', 'turn:global.relay.metered.ca:443', 'turns:global.relay.metered.ca:443?transport=tcp']
        .map((urls) => ({ urls, username: RELAY_USERNAME, credential: RELAY_PASSWORD })),
    ]
  : [];

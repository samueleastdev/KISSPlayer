/* Copy to local-config.js and fill in. local-config.js is gitignored.
 *
 * NOTHING IN HERE IS EVER COMMITTED. This repo is open source, and that
 * includes "public" vendor test tokens: committing one teaches whoever reads
 * the repo next that it is fine to commit the next one.
 *
 * The harness loads local-config.js with onerror -> {}, so its absence is
 * normal and every clear stream still works without it.
 */
window.KISS_LOCAL = {

  /* Where "POST to collector" sends the probe report.
     `./build.sh collect` runs a throwaway one on this machine and prints the
     LAN URL to paste here. */
  reportEndpoint: null,          // e.g. 'http://192.0.2.10:8099/report'

  /* OTNet source. The harness mints a playback session, which gives it the
     stitched manifest URL, the DRM block and the ad-break list.

     The API key is a credential: it belongs here and nowhere else. The
     content id is not — it is just an asset identifier, so the sample below
     is safe to keep in the committed example. */
  otnet: {
    apiKey: null,                            // e.g. 'otn_...' — never committed
    baseUrl: 'https://otnet.io',
    contentId: '6a70656a40f957eb6b2e16ed'    // sample: Jamiroquai - Love Foolosophy
  },

  /* S3Bubble source. The harness asks the playback API for a document, which
     gives it every protocol the asset has, the DRM block and the ad breaks.

     There is no API key: access is controlled by an origin allowlist compiled
     into the asset. So nothing here is a credential - the code is an asset
     identifier and the base url is an address - and both are safe in this
     committed example. That is the difference from the otnet block above, and
     it changes when a key is introduced. */
  s3bubble: {
    baseUrl: 'http://localhost:8801',        // or the publisher's own delivery domain
    code: null                               // e.g. 'x3TKqgxmC2tG'
  },

  /* AWS MediaTailor, SSAI with client-side reporting.
     contracts/mediatailor.

     `sessionUrl` is a SESSION INITIALISATION endpoint, not a manifest - the
     player POSTs to it and plays the manifestUrl that comes back. Pointing
     this at a content manifest gets the programme with no adverts in it,
     which looks like success and is the commonest way to get this wrong.

     Nothing here is a credential: the endpoint is an address and adParams
     are targeting values a publisher chooses. It is still gitignored,
     because a session prefix identifies somebody's AWS account and their
     origin, and that is theirs to publish rather than ours. */
  mediatailor: {
    sessionUrl: null,     // e.g. 'https://<hash>.mediatailor.<region>.amazonaws.com/v1/session/<hash>/<origin>/<asset>.mpd'
    adParams: {},         // e.g. { adsParams: { sectionId: 'news' } }
    /* 'client' = this player fires the beacons (AWS default).
       'server' = MediaTailor fires them and the player still reads the
       tracking document for pods, countdown, numbering and the seek wall.
       AWS calls that hybrid mode, and it is usually the right answer on an
       old television: the UI is identical and no revenue depends on whether
       a 2016 WebKit managed an image request. */
    reportingMode: 'client',
    refreshMs: 15000      // live only: how often to re-read the tracking document
  },

  drm: {
    /* Axinom public multi-DRM test vectors (the dash-drm-multidrm stream).
       Their licence servers want an X-AxDRM-Message JWT. Axinom publish a
       test token in their own public documentation — fetch it from there and
       paste it here. Do not commit it. */
    axinom: {
      widevineLicenceUrl:  'https://drm-widevine-licensing.axtest.net/AcquireLicense',
      playreadyLicenceUrl: 'https://drm-playready-licensing.axtest.net/AcquireLicense',
      headers: {
        // 'X-AxDRM-Message': 'paste.the.test.token.here'
      }
    }

    /* Your own DRM, if you are testing against it. Same rule: never committed.
    mine: {
      widevineLicenceUrl: 'https://licence.example.com/wv',
      headers: { 'Authorization': 'Bearer ...' }
    }
    */
  }
};

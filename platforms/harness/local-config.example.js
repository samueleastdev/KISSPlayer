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
  reportEndpoint: null,          // e.g. 'http://192.168.8.50:8099/report'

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

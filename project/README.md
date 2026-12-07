# Fieldline

Fieldline is a private outdoor game for phone browsers. A host marks out a field, chooses one of seven games, and invites friends by link, QR code, or room code.

## Run locally

Use Node.js 24 and npm. From this directory run `npm ci`. Copy `.dev.vars.example` to `.dev.vars` once. Keep your existing file if you already configured a key.

Fill in `ARCGIS_BROWSER_KEY` with a public-application key that grants Basemap Styles access and allows `http://localhost:8787` as a referrer. The browser receives this key. Keep its privileges limited to map access.

Run `npm run dev` and open `http://localhost:8787`. The command builds the frontend and starts a local Cloudflare Worker and SQLite-backed Durable Object. Restart after changing environment settings. Localhost on a phone refers to that phone. Use the deployed HTTPS site for a field test.

## Host on Cloudflare

1. From this directory run `npx wrangler login` to authorize your own Cloudflare account. Enable a workers.dev subdomain when prompted. Change the Worker name in `wrangler.jsonc` if your account already uses it for another app.
2. Run `npm run check` for a local Worker packaging check, then `npm run deploy`. The Worker serves the bundled pages and room API on the same origin. The configuration creates the room binding, SQLite migration, and edge rate limits.
3. Create an ArcGIS browser key for the exact deployed HTTPS origin. Set it using `npx wrangler secret put ARCGIS_BROWSER_KEY` and paste the key at the prompt.
4. On Turnix, select the **Free** plan and create a project API token. Save it locally as `TURN_KEYS_API_TOKEN` in `.dev.vars`. For deployment, run `npx wrangler secret put TURN_KEYS_API_TOKEN` and paste it at the prompt. This plan requires no payment card. Keep Cloudflare Workers on Free.
5. Open the HTTPS address on two phones. Keep the hosting tab in the foreground during play. Use the same host tab to recover from a brief disconnect.

## Play a quick Race

- Choose **Race**, then **Find me**. Allow location. Tap three or more corners around a walkable area, choose **Checkpoint** in the map tool, and tap one location inside the field. As an alternative, search US parks to use a park polygon as your field.
- Choose **Match settings**, review the field, enter your name, and create the room. Share the QR code or invite link. The second player enters their name, enables location, and marks themselves ready.
- Start the match from the host lobby. At the checkpoint, tap **Check in**. Both screens should show the winner. The host can return everyone to the lobby for another round.

## Networking and privacy

The host plays and coordinates the match. Players send GPS fixes and actions to the host over WebRTC. The host computes outcomes and sends each browser the markers permitted by its role. Heatmaps use coarse coordinates. Directional signals carry only a compass sector. The host browser necessarily receives exact fixes to adjudicate proximity. It keeps a recovery snapshot in session storage while the match is active.

The Cloudflare room handles invitations, membership and WebRTC negotiation. The Worker requests temporary Turnix credentials for authenticated room members. Routine position messages travel over data channels, directly where possible. Turnix Free includes 10 GB of relay traffic per month with no overage. At the limit, new relay credentials are refused. Direct connections can still work. Players on restrictive networks may need to change networks before rejoining. The Turnix dashboard reports usage. Keep the long-lived Turnix token on the Worker. HTTP-only room cookies expire and the room removes temporary membership when it ends. A lost host suspends the game for up to 90 seconds. There is no host migration.

Rooms admit up to 128 people, including the host. Field performance depends on the host phone, network and visibility settings. Precise updates target 1 second for 1–23 players, 3 seconds for 24–63, and 5–6 seconds for 64–128. Approximate updates target 3 seconds below 64 players and 5–6 seconds otherwise. Compass directions update about every 5–6 seconds. A browser may suspend GPS or networking when backgrounded.

## Verification

From this directory run `npm run build` before `npm run check`. With the development server running, run `node ../tests/browser.mjs` and `node ../tests/map.mjs` from a full workspace checkout with Microsoft Edge installed. These use simulated phone-sized browser sessions and location fixes. The map check uses real ArcGIS services. For field verification, try a phone on cellular and a second phone on Wi-Fi, including a host disconnect and return within 90 seconds.

For a relay-only test, run `node ../tests/browser.mjs --relay --popup`. It uses a small amount of Turnix bandwidth, verifies the negotiated relay connection after a host reload, and taps a live map overlay. In a running game, **Host controls** shows direct and relayed connections along with bytes sent and received for the current connections.

Run `node --test ../tests/rules.test.mjs ../tests/relay.test.mjs` for all seven rule sets and the relay failure cases. Use `node ../tests/capacity.mjs` to check room admission and host expiry, and `node ../tests/peer-load.mjs` for a 128-player desktop loopback load test.

[ArcGIS developer credentials](https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/) · [Turnix Free plan](https://turnix.io/) · [Turnix quota enforcement](https://turnix.io/docs/concepts/usage-limits)

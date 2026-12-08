# Fieldline

Fieldline is a phone-friendly outdoor game. A host creates a private room, chooses a game, marks a play area on a map, and invites other players.

## Live Website

[Open Fieldline](https://fieldline-game.konakeawekane.workers.dev)

## Instructions for Build and Use

Build and run the project:

1. Open PowerShell in the `project` folder.
2. Run `npm ci`.
3. Copy `.dev.vars.example` to `.dev.vars` and add the ArcGIS browser key.
4. Run `npm run dev`.
5. Open `http://localhost:8787` in a browser.

To use the game:

1. Choose a game mode.
2. Use the map to draw a field and add objectives.
3. Create a private room and share the invite link or room code.
4. Have the other players join and mark themselves ready.
5. Start the match and follow the instructions on the map.

To check the project before deployment, run `npm run check`. To deploy it to Cloudflare, run `npm run deploy` after signing in with Wrangler.

## Development Environment

The project uses:

* Node.js 24 and npm
* Vite
* Cloudflare Workers and Durable Objects
* ArcGIS Maps SDK for JavaScript
* WebRTC for player connections
* Turnix for TURN relay connections

## Useful Websites to Learn More

I found these websites useful in developing this software:

* [Geographic Information System (GIS)](https://www.nationalgeographic.org/encyclopedia/geographic-information-system-gis/)
* [ArcGIS JavaScript Labs](https://developers.arcgis.com/labs/browse/?product=javascript&topic=any)
* [ArcGIS API key authentication](https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/)
* [Turnix](https://turnix.io/)
* [Turnix usage limits](https://turnix.io/docs/concepts/usage-limits)

## Future Work

The following items could be improved in the future:

* [ ] Add more map and gameplay options.
* [ ] Improve testing on different phones and networks.
* [ ] Add more help for new players.

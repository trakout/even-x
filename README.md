# X-Gaze

Read your X Following feed on Even G2. 

Beta disclaimer: this app uses X’s website, so changes to X can interrupt the feed.

## Setup

The Even Hub store release is in development. Once available, set it up in this order.

1. Install **X-Gaze** from the Even Hub store in the Even Realities phone app.
2. Install Tailscale on your phone and sign in. On your Debian or Ubuntu server, run this one-liner to install the latest release and print your private pairing QR.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/trakout/even-x/master/server/install.sh | bash
   ```

3. Open **X-Gaze → Settings** in the phone app. Scan the pairing QR or enter the address and key, then tap **Connect to server**.
4. Tap **Open X sign-in**, sign in, and tap **Done**. On the glasses, tap to refresh Following and swipe to read.

## Frontend development

From `frontend/`, run `npm ci` once. Use `npm run dev` to open the Even simulator with live reload and `npm run build` to type-check and build with Vite.
Run `npm test` with Google Chrome installed to check pairing and feed reading. Chrome is only the frontend test runner; the server uses Camofox (Camoufox/Firefox).

## Private browser

The server builds a pinned Camofox container with Xvfb, x11vnc and noVNC. The existing phone sign-in flow and short-lived desktop tickets are unchanged. Neither the browser API nor native VNC is published to the host. The gateway remains bound to localhost for private HTTPS access through Tailscale.

Upgrading from Chromium requires signing into X again. Camofox stores cookies and localStorage in `camofox-home`; Chromium's old `browser-home` volume is no longer part of the stack. Graceful container shutdown checkpoints the new session; use `docker compose stop` rather than force-killing it. Recent changes can be lost on a hard crash before a checkpoint.

The browser's Playwright version is pinned because newer Firefox protocol fields can break Camoufox. The `portrait` launch plugin removes fixed window-dimension spoofing, which otherwise causes portrait viewport resizing to hang. Keep its test and the real VNC smoke test when updating browser dependencies.

From the repository root, run `cargo test --locked --manifest-path server/Cargo.toml`, `node --test server/browser/portrait.test.mjs`, and `bash server/tests/installer.sh`.

For an isolated Docker integration test (requires port 8787 free, frontend test dependencies, Chrome, and internet access):

```sh
PAIR_KEY=$(printf '%064d' 0) docker compose -p even-x-camofox-test -f server/compose.yaml up -d --build --wait
node server/tests/browser-smoke.mjs
PAIR_KEY=$(printf '%064d' 0) docker compose -p even-x-camofox-test -f server/compose.yaml down -v
```

This disposable stack uses a public test key: never sign into a real account in it. The smoke test opens X's public sign-in page, tests keyboard input through noVNC on a local fixture, runs the Following extractor against fixture posts in Camoufox, and verifies cookie/localStorage restoration and API restart behavior. An authenticated X feed and the installed phone app still require an account/device acceptance test.

To check the native simulator rather than a mocked SDK bridge, run the disposable stack in the `colima-even-x` Docker context, expose its localhost gateway through a private HTTPS origin, then run `QA_SERVER=https://your-local-test-origin node scripts/simulator-qa.mjs` from `frontend/`. This local-only driver starts the installed native simulator and clicks the real app controls. Pair using its normal pairing screen (the disposable key is 64 zeros). From the repository root, run `node server/tests/simulator-smoke.mjs`. It verifies repeated signed-out refreshes, pauses the disposable browser container to reproduce a stalled refresh, checks that the UI recovers within the server's 40-second deadline, unpauses in a `finally` block, and checks subsequent refresh/sign-in recovery. It does not test an authenticated feed. Stop the QA driver when finished; never use it with a production server.

Sign-in explicitly activates the API-controlled X tab so noVNC does not show a different window. Refresh and sign-in each share a 40-second browser-operation budget; a stalled browser returns a retryable timeout instead of accumulating per-request waits. This releases the refresh lock but does not forcibly terminate browser-side JavaScript.

## Releases

To publish a GitHub release, run **Actions → Release → Run workflow** on `master`. The first run creates `v0.1.0`. Later runs default to a minor bump, with patch and major available. The workflow publishes the `.ehpk` package and Linux server bundle to GitHub only.

After the workflow succeeds, run `./scripts/publish-evenhub.sh` locally. Install prerequisites with `npm ci --prefix frontend`, authenticate GitHub CLI with `gh auth login`, and sign into Even Hub with `./frontend/node_modules/.bin/evenhub login`. The script downloads `X-Gaze.ehpk` from the latest GitHub release, uploads it using your local Even Hub session, and deletes its temporary downloads on success or failure. It does not delete the GitHub release or your credentials, and needs no GitHub Actions Even Hub secret. An already-uploaded version succeeds only if the downloaded Even Hub package is identical. Run the offline shell tests with `python3 scripts/test-publish-evenhub.py`.

Store networking still needs an installed-app test against a user's private server. Even documents exact origins, while Message Lens declares a wildcard and connects directly to a user-entered Tailscale address. [Even networking guide](https://hub.evenrealities.com/docs/build/networking) · [Message Lens manifest](https://github.com/thibautrey/even-messages/blob/main/app.json) · [Message Lens setup](https://github.com/thibautrey/even-messages/blob/main/docs/TAILSCALE_SETUP.md)

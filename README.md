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
Run `npm test` with Google Chrome installed to check pairing and feed reading.

To publish a release, run **Actions → Release → Run workflow** on `master`. The first run creates `v0.1.0`. Later runs default to a minor bump, with patch and major available. The workflow publishes the Even Hub package and Linux server bundle together.

Store networking still needs an installed-app test against a user's private server. Even documents exact origins, while Message Lens declares a wildcard and connects directly to a user-entered Tailscale address. [Even networking guide](https://hub.evenrealities.com/docs/build/networking) · [Message Lens manifest](https://github.com/thibautrey/even-messages/blob/main/app.json) · [Message Lens setup](https://github.com/thibautrey/even-messages/blob/main/docs/TAILSCALE_SETUP.md)

# Even X

Read your X Following feed on Even G2. 

Beta disclaimer: this app uses X’s website, so changes to X can interrupt the feed.

## Setup

The Even Hub store release is in development. Once available, set it up in this order.

1. Install **Even X** from the Even Hub store in the Even Realities phone app.
2. Install Tailscale on your phone and sign in. On your Debian or Ubuntu server, run this one-liner to install the latest release and print your private pairing QR.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/trakout/even-x/master/server/install.sh | bash
   ```

3. Open **Even X → Settings** in the phone app. Scan the pairing QR or enter the address and key, then tap **Connect to server**.
4. Tap **Open X sign-in**, sign in, and tap **Done**. On the glasses, tap to refresh Following and swipe to read.

## Frontend development

From `frontend/`, run `npm ci` once. Use `npm run dev` to open the Even simulator with live reload and `npm run build` to type-check and build with Vite.

To publish a release, run **Actions → Release → Run workflow** on `master`. The first run creates `v0.1.0`. Later runs default to a minor bump, with patch and major available. The workflow publishes the Even Hub package and Linux server bundle together.

Store networking is pending. The production service origin must be declared in `frontend/app.json` for the installed app to reach it. [Even Hub networking guide](https://hub.evenrealities.com/docs/build/networking)

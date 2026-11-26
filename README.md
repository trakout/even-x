# Even X

Read your X Following feed on Even G2. 

Beta disclaimer: this app uses X’s website, so changes to X can interrupt the feed.

## Setup

Install Tailscale on your phone and sign in. On a Linux machine running Debian or Ubuntu, run this command from the repo:

```sh
bash ./server/install.sh
```

The script sets up Tailscale (if Tailscale is not yet set up) and starts the Dockerized server. If prompted, sign in to the same Tailscale network as your phone.

<!-- TODO: Replace the local command with the GitHub-hosted installer link once published. -->

## Connect your glasses

1. Enable Developer Mode in the Even phone app. In Even Hub, scan the private QR code printed by the installer.
2. Open **Settings → Open X sign-in**. Sign in to X, then tap **Done**.
3. On the glasses, tap to refresh Following and swipe to read.

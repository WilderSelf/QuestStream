# 7. Phone and Stream Deck remote

[← Play into Discord](discord.md) · Next: [Settings →](settings.md)

You can control QuestStream from a phone or a Stream Deck on the same network.
Use it to play scenes, control playback and fire the soundboard from across the table.

> The remote connection is not encrypted. Turn it on only on a network that you trust.

## Pair a phone

1. Select **Settings**, then **Remote**. You can also select the Wi-Fi icon in the top bar.
2. Select **Enable remote**.
3. Scan the QR code with your phone camera. The code works one time and expires after a few minutes.

<img src="../images/settings-remote.png" alt="Settings, Remote tab, with the Enable remote button" width="640">

The phone opens a remote page in its browser. Keep the page as a bookmark.

## Stream Deck and other HTTP clients

A Stream Deck cannot scan a QR code. Use the raw token:

1. Open **Settings** → **Remote** and turn on the remote.
2. Select **Reveal token** and copy the token.
3. Send commands as `POST /api/cmd` with the header `Authorization: Bearer <token>`.

Keep the token secret. Anyone with it can control QuestStream on your network.

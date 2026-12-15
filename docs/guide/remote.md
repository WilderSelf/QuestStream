# 7. Phone and Stream Deck remote

[← Play into Discord](discord.md) · Next: [Settings →](settings.md)

You can control QuestStream from your phone or a Stream Deck, as long as it is on the same
Wi-Fi network as your computer. Use it to play scenes, control the music and fire sound effects
from across the table.

> The connection between your phone and QuestStream is not encrypted. Only turn the remote on
> at home or on another network you trust.

## Connect your phone

1. Click the Wi-Fi icon in the top bar. (You can also open **Settings** and click the
   **Remote** tab.)
2. Click **Enable remote**.
3. A QR code appears. Point your phone's camera at it and open the link.
   The code works once and expires after a few minutes.

<img src="../images/settings-remote.png" alt="Settings, Remote tab, with the Enable remote button" width="640">

The remote opens in your phone's browser. Bookmark the page so you can open it again later.

## Stream Deck and other devices

A Stream Deck cannot scan a QR code. It sends web requests instead, and it needs a **token**
(a secret code) to prove it is allowed to.

1. Open **Settings** → **Remote** and turn the remote on.
2. Click **Reveal token** and copy the token.
3. Set up your Stream Deck plugin (or other tool) to send a `POST` request to `/api/cmd` with
   the header `Authorization: Bearer <token>`.

Keep the token secret. Anyone on your network who has it can control QuestStream.

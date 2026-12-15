# 6. Play into Discord

[← Scenes and playlists](scenes.md) · Next: [Phone and Stream Deck remote →](remote.md)

QuestStream can stream your mix into a Discord voice channel through a bot.
You make the bot one time. It is free.

## Step 1: Make the bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications).
2. Select **New Application**. Type a name, for example `QuestStream`, and create it.
3. Open the **Bot** page and select **Reset Token**. Copy the token.

   > The token is a password. Do not share it or put it in a screenshot.

QuestStream uses only the `Guilds` and `GuildVoiceStates` intents.
You do not need to turn on a privileged intent.

## Step 2: Invite the bot to your server

1. Open **OAuth2** → **URL Generator**.
2. Under **Scopes**, select `bot`.
3. Under **Bot Permissions**, select **Connect** and **Speak**.
4. Open the URL that the page makes, and add the bot to your server.

## Step 3: Connect QuestStream

1. In QuestStream, select **Settings** (the gear icon), then **General**.
2. Paste the token in **Bot Token**.
3. Select **Save & Connect**.

<img src="../images/settings-general.png" alt="Settings, General tab, with the Bot Token field and Save and Connect button" width="640">

QuestStream keeps the token on your computer only. It is encrypted at rest.

## Step 4: Join a voice channel

1. In the top bar, select your server and a voice channel.
2. Select **Join**.
3. Play music, ambience or a scene. The voice channel hears the full mix.

To hear the mix yourself, keep **Monitor** on in the transport bar.

# 6. Play into Discord

[← Scenes and playlists](scenes.md) · Next: [Phone and Stream Deck remote →](remote.md)

QuestStream can play your mix into a Discord voice channel. To do this it uses a **bot**:
a Discord account that a program controls instead of a person. You make your own bot once.
It is free and takes about five minutes.

## Step 1: Make the bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and sign in
   with your normal Discord account.
2. Click **New Application**. Give it a name, such as `QuestStream`, and click **Create**.
3. In the menu on the left, click **Bot**.
4. Click **Reset Token**, then **Copy**. The **token** is a long secret code that lets
   QuestStream log in as your bot.

   > Treat the token like a password. Do not share it or show it on a stream or in a screenshot.
   > If it leaks, click **Reset Token** again to make a new one.

QuestStream needs only basic access. You do not need to turn on any of the "Privileged
Gateway Intents" switches on the Bot page.

## Step 2: Invite the bot to your server

1. In the menu on the left, click **OAuth2**, then **URL Generator**.
2. Under **Scopes**, check `bot`.
3. Under **Bot Permissions**, check **Connect** and **Speak**.
4. Copy the URL at the bottom of the page and open it in your browser.
5. Pick your server and click **Authorize**.

## Step 3: Connect QuestStream

1. In QuestStream, click the gear icon to open **Settings**. Stay on the **General** tab.
2. Paste the token into **Bot Token**.
3. Click **Save & Connect**.

<img src="../images/settings-general.png" alt="Settings, General tab, with the Bot Token field, the Save and Connect button and the Playback tools section" width="640">

QuestStream stores the token on your computer only, in encrypted form.

## Step 4: Join a voice channel

1. In the top bar, pick your server and a voice channel.
2. Click **Join**.
3. Play music, background sound or a scene. Everyone in the voice channel hears it.

The **Discord** volume slider in the player bar now works. It sets how loud the mix is for the
players in the call. QuestStream also mutes the **Local** slider so you do not hear the sound
twice. To listen on your own speakers too, click the headphones icon next to **Local**.

import { BrowserWindow, ipcMain } from "electron";
import { ChannelType, Client, Events, GatewayIntentBits } from "discord.js";
import {
  createAudioPlayer,
  getVoiceConnection,
  joinVoiceChannel,
  NoSubscriberBehavior,
  VoiceConnection,
} from "@discordjs/voice";
import { TypedEmitter } from "tiny-typed-emitter";

type VoiceChannel = {
  id: string;
  name: string;
  position: number;
};

type Guild = {
  id: string;
  name: string;
  icon: string;
  voiceChannels: VoiceChannel[];
};

export interface DiscordVoiceJoinInfo {
  connection: VoiceConnection;
  guildId: string;
  channelId: string;
  botUserId?: string;
}

export interface DiscordBroadcastEvents {
  voiceJoined: (info: DiscordVoiceJoinInfo) => void;
  voiceLeft: (info: { guildId: string; channelId: string }) => void;
}

export class DiscordBroadcast extends TypedEmitter<DiscordBroadcastEvents> {
  window: BrowserWindow;
  client?: Client;
  /** When true, joinVoiceChannel passes `selfDeaf: false` so VoiceReceiver can decrypt incoming speech (RFC 0001 §7 rule 2). */
  listenEnabled = false;
  activeVoice?: DiscordVoiceJoinInfo;
  audioPlayer = createAudioPlayer({
    behaviors: {
      noSubscriber: NoSubscriberBehavior.Play,
      // Set max missed frames to 60 seconds (20ms per frame)
      maxMissedFrames: 3000,
    },
  });
  constructor(window: BrowserWindow) {
    super();
    this.window = window;
    ipcMain.on("DISCORD_CONNECT", this._handleConnect);
    ipcMain.on("DISCORD_DISCONNECT", this._handleDisconnect);
    ipcMain.on("DISCORD_JOIN_CHANNEL", this._handleJoinChannel);
    ipcMain.on("DISCORD_LEAVE_CHANNEL", this._handleLeaveChannel);
    this.audioPlayer.on("error", this._handleBroadcastError);
  }

  destroy() {
    ipcMain.off("DISCORD_CONNECT", this._handleConnect);
    ipcMain.off("DISCORD_DISCONNECT", this._handleDisconnect);
    ipcMain.off("DISCORD_JOIN_CHANNEL", this._handleJoinChannel);
    ipcMain.off("DISCORD_LEAVE_CHANNEL", this._handleLeaveChannel);
    if (this.activeVoice) {
      const prev = this.activeVoice;
      this.activeVoice = undefined;
      this.emit("voiceLeft", {
        guildId: prev.guildId,
        channelId: prev.channelId,
      });
    }
    this.client?.destroy();
    this.client = undefined;
  }

  /**
   * Toggle voice receive mode. Only joins with `selfDeaf: false` when enabled;
   * if already in a voice channel, updates the voice state in-place on the same
   * single bot connection without spawning a second bot.
   */
  setListenEnabled(enabled: boolean) {
    this.listenEnabled = enabled;
    if (this.activeVoice && this.client) {
      const { guildId, channelId } = this.activeVoice;
      const guild = this.client.guilds.cache.get(guildId);
      if (guild) {
        try {
          const connection = joinVoiceChannel({
            channelId,
            guildId,
            adapterCreator: guild.voiceAdapterCreator,
            selfDeaf: !this.listenEnabled,
          });
          connection.subscribe(this.audioPlayer);
          this.activeVoice = {
            connection,
            guildId,
            channelId,
            botUserId: this.client.user?.id,
          };
        } catch (e) {
          console.error("Failed to update selfDeaf on voice connection:", e);
        }
      }
    }
  }

  async resolveDisplayName(guildId: string, userId: string): Promise<string> {
    if (!this.client) return userId;
    try {
      const guild = await this.client.guilds.fetch(guildId);
      const member = await guild.members.fetch(userId);
      return member.displayName || member.user.username || userId;
    } catch {
      return userId;
    }
  }

  /**
   * Post a message to a Discord text channel with mentions disabled
   * (`allowedMentions: { parse: [] }`, RFC 0001 §7 rule 5).
   */
  async sendTextMessage(channelId: string, content: string): Promise<void> {
    if (!this.client || !channelId) return;
    const channel = await this.client.channels.fetch(channelId);
    if (channel && channel.isTextBased() && "send" in channel) {
      await channel.send({
        content,
        allowedMentions: { parse: [] },
      });
    }
  }

  _handleConnect = async (event: Electron.IpcMainEvent, token: string) => {
    if (!token) {
      event.reply("DISCORD_DISCONNECTED");
      event.reply("ERROR", "Error connecting to bot: Invalid token");
      return;
    }
    if (this.client) {
      this.client.destroy();
      this.client = undefined;
    }

    try {
      this.client = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
      });
      this.client.once(Events.ClientReady, async () => {
        event.reply("DISCORD_READY");
        event.reply("MESSAGE", "Connected");
        const rawGuilds = await this.client.guilds.fetch();
        const guilds: Guild[] = await Promise.all(
          rawGuilds.map(async (baseGuild) => {
            const guild = await baseGuild.fetch();
            const voiceChannels: VoiceChannel[] = [];
            const channels = await guild.channels.fetch();
            channels.forEach((channel) => {
              if (channel && channel.isVoiceBased()) {
                voiceChannels.push({
                  id: channel.id,
                  name: channel.name,
                  position: channel.rawPosition,
                });
              }
            });
            return {
              id: guild.id,
              name: guild.name,
              icon: guild.iconURL(),
              voiceChannels: voiceChannels.sort(
                (a, b) => a.position - b.position,
              ),
            };
          }),
        );
        event.reply("DISCORD_GUILDS", guilds);
      });
      this.client.on("error", (err) => {
        event.reply("DISCORD_DISCONNECTED");
        event.reply("ERROR", `Error connecting to bot: ${err.message}`);
      });
      await this.client.login(token);
    } catch (err) {
      event.reply("DISCORD_DISCONNECTED");
      event.reply("ERROR", `Error connecting to bot: ${err.message}`);
    }
  };

  _handleDisconnect = async (event: Electron.IpcMainEvent) => {
    event.reply("DISCORD_DISCONNECTED");
    event.reply("DISCORD_GUILDS", []);
    event.reply("DISCORD_CHANNEL_JOINED", "local");
    if (this.activeVoice) {
      const prev = this.activeVoice;
      this.activeVoice = undefined;
      this.emit("voiceLeft", {
        guildId: prev.guildId,
        channelId: prev.channelId,
      });
    }
    this.client?.destroy();
    this.client = undefined;
  };

  _handleJoinChannel = async (
    event: Electron.IpcMainEvent,
    channelId: string,
  ) => {
    if (this.client) {
      const channel = await this.client.channels.fetch(channelId);
      if (channel && channel.isVoiceBased() && channel.joinable) {
        try {
          const connection = joinVoiceChannel({
            channelId: channel.id,
            guildId: channel.guild.id,
            adapterCreator: channel.guild.voiceAdapterCreator,
            selfDeaf: !this.listenEnabled,
          });
          connection.subscribe(this.audioPlayer);
          const info: DiscordVoiceJoinInfo = {
            connection,
            guildId: channel.guild.id,
            channelId: channel.id,
            botUserId: this.client.user?.id,
          };
          this.activeVoice = info;
          this.emit("voiceJoined", info);
          event.reply("DISCORD_CHANNEL_JOINED", channelId);
          connection.on("error", (e) => {
            console.error(e);
            connection.destroy();
            if (this.activeVoice?.channelId === channelId) {
              this.activeVoice = undefined;
              this.emit("voiceLeft", {
                guildId: channel.guild.id,
                channelId,
              });
            }
            event.reply("DISCORD_CHANNEL_LEFT", channelId);
            event.reply(
              "ERROR",
              `Error connecting to voice channel: ${e.message}`,
            );
          });
        } catch (e) {
          console.error(e);
          event.reply("DISCORD_CHANNEL_LEFT", channelId);
          event.reply(
            "ERROR",
            `Error connecting to voice channel: ${e.message}`,
          );
        }
      }
    } else {
      event.reply("DISCORD_CHANNEL_LEFT", channelId);
      event.reply(
        "ERROR",
        `Unable to join voice channel. This channel might be full or this bot might not have permission to join.`,
      );
    }
  };

  _handleLeaveChannel = async (
    event: Electron.IpcMainEvent,
    channelId: string,
  ) => {
    const channel = await this.client?.channels.fetch(channelId);
    if (channel && channel.type === ChannelType.GuildVoice) {
      const connection = getVoiceConnection(channel.guild.id);
      connection?.destroy();
      if (this.activeVoice?.guildId === channel.guild.id) {
        this.activeVoice = undefined;
        this.emit("voiceLeft", { guildId: channel.guild.id, channelId });
      }
    }
    event.reply("DISCORD_CHANNEL_LEFT", channelId);
  };

  _handleBroadcastError = (error: Error) => {
    this.window.webContents.send("ERROR", error.message);
    console.error(error);
  };
}

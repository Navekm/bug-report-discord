import 'dotenv/config';
import { Client, GatewayIntentBits, ChannelType, Partials } from 'discord.js';
import fetch from 'node-fetch';
import FormData from 'form-data';

const {
  DISCORD_TOKEN,
  DISCORD_FORUM_CHANNEL_ID,
  CLICKUP_TOKEN,
  CLICKUP_LIST_ID,
  DEFAULT_ASSIGNEES
} = process.env;

const FORUM_CHANNEL_ID = DISCORD_FORUM_CHANNEL_ID || '';
if (!FORUM_CHANNEL_ID) {
  console.error('Missing DISCORD_FORUM_CHANNEL_ID in .env');
  process.exit(1);
}

const DEFAULT_ASSIGNEE_IDS = (DEFAULT_ASSIGNEES || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean)
  .map(n => Number(n));

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ],
  partials: [Partials.Channel, Partials.Message, Partials.GuildMember]
});

client.once('clientReady', () => {
  console.log(`Logged in as ${client.user.tag}`);
  console.log('Watching forum channel:', FORUM_CHANNEL_ID);
});

// Create ClickUp Task
async function createClickUpTask(name, description) {
  const res = await fetch(`https://api.clickup.com/api/v2/list/${CLICKUP_LIST_ID}/task`, {
    method: 'POST',
    headers: {
      Authorization: CLICKUP_TOKEN,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      name,
      description,
      assignees: DEFAULT_ASSIGNEE_IDS,
      due_date_time: false
    })
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`ClickUp create error ${res.status}: ${text}`);
  const json = JSON.parse(text);
  return json.id;
}

// Upload Attachments
async function uploadAttachment(taskId, buffer, filename, contentType) {
  const form = new FormData();
  form.append('attachment', buffer, {
    filename: filename || 'file',
    contentType: contentType || 'application/octet-stream'
  });

  const res = await fetch(`https://api.clickup.com/api/v2/task/${taskId}/attachment`, {
    method: 'POST',
    headers: { Authorization: CLICKUP_TOKEN },
    body: form
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Upload failed ${res.status}: ${text}`);
  }
}

// Handle new forum post
client.on('threadCreate', async (thread) => {
  try {
    if (String(thread.parentId) !== String(FORUM_CHANNEL_ID)) return;
    if (thread.parent?.type !== ChannelType.GuildForum) return;

    console.log('[threadCreate] New forum thread:', thread.name);

    // Get starter message
    let starter = null;
    try {
      starter = await thread.fetchStarterMessage();
    } catch (e) {
      console.log('[threadCreate] fetchStarterMessage failed, fallback to first message:', e.message);
      const messages = await thread.messages.fetch({ limit: 1 });
      starter = messages.first() || null;
    }

    if (!starter) {
      console.log('[threadCreate] No starter message found, skipping');
      return;
    }

    const title = thread.name || starter.content.split('\n')[0] || 'New Forum Post';
    const messageLink = `https://discord.com/channels/${thread.guildId}/${thread.id}/${starter.id}`;
    const description = `**Original Post:** ${messageLink}\n\n${starter.content || '(No content)'}`;

    // Create ClickUp task
    const taskId = await createClickUpTask(title, description);
    console.log('[threadCreate] ClickUp task created:', taskId);

    // Upload attachments if any
    let ok = 0, fail = 0;
    for (const att of starter.attachments.values()) {
      try {
        const fileResp = await fetch(att.url);
        if (!fileResp.ok) throw new Error(`Download failed ${fileResp.status}`);
        const buf = Buffer.from(await fileResp.arrayBuffer());
        await uploadAttachment(taskId, buf, att.name, att.contentType);
        ok++;
      } catch (e) {
        console.log('[threadCreate] Attachment upload error:', e.message);
        fail++;
      }
      await new Promise(r => setTimeout(r, 200)); // small delay
    }

    // Confirm in thread
    await thread.send(`Task created: ${taskId}${fail ? ` | Attachments ok ${ok}, failed ${fail}` : ''}`);
  } catch (err) {
    console.log('[threadCreate] Error:', err.message);
    try { await thread.send('Error while creating ClickUp task'); } catch {}
  }
});

client.login(DISCORD_TOKEN);

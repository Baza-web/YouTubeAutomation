import { randomBytes } from 'node:crypto';
import { prisma } from '../prisma/client.js';

/**
 * Telegram post alerts. The same note the owner's bell gets is also sent to
 * the Telegram chats the business connected. It only ever sends to a chat
 * where a person pressed Start on a one-time link made while signed in here,
 * so knowing the bot's name is not enough to receive anything.
 *
 * The bot's token lives only in the TELEGRAM_BOT_TOKEN setting. It is part of
 * the address of every request, so errors here never log an address.
 */

const LINK_MINUTES = 60;
const TIMEOUT_MS = 8_000;

interface TelegramReply {
  ok: boolean;
  result?: unknown;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number; migrate_to_chat_id?: number };
}

export type TelegramCall = (method: string, body: Record<string, unknown>) => Promise<TelegramReply>;

const token = () => process.env.TELEGRAM_BOT_TOKEN?.trim() || null;
export const telegramReady = () => token() !== null;

const callTelegram: TelegramCall = async (method, body) => {
  const key = token();
  if (!key) return { ok: false, description: 'not set up' };
  try {
    const response = await fetch(`https://api.telegram.org/bot${key}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return (await response.json()) as TelegramReply;
  } catch {
    return { ok: false, description: 'Telegram did not answer' };
  }
};

/** The bot's public name, or null when the token is missing or wrong. */
export async function telegramBotName(call: TelegramCall = callTelegram): Promise<string | null> {
  const reply = await call('getMe', {});
  return reply.ok ? ((reply.result as { username?: string }).username ?? null) : null;
}

export interface TelegramState {
  chats: Array<{ id: string; title: string }>;
  /** A link waiting for Start to be pressed. */
  linkCode: string | null;
}

const freshSince = () => new Date(Date.now() - LINK_MINUTES * 60_000);

export async function telegramState(accountId: string): Promise<TelegramState> {
  const rows = await prisma.telegramChat.findMany({ where: { accountId }, orderBy: { createdAt: 'asc' } });
  return {
    chats: rows.filter((row) => row.chatId).map((row) => ({ id: row.id, title: row.title ?? 'Telegram chat' })),
    linkCode: rows.filter((row) => row.linkCode && !row.chatId && row.createdAt > freshSince()).at(-1)?.linkCode ?? null,
  };
}

/** Makes a new one-time link; an older unused one stops working. */
export async function startTelegramLink(accountId: string): Promise<string> {
  await prisma.telegramChat.deleteMany({ where: { accountId, chatId: null } });
  const linkCode = randomBytes(18).toString('base64url');
  await prisma.telegramChat.create({ data: { accountId, linkCode } });
  return linkCode;
}

interface Update {
  message?: { text?: string; chat: { id: number; title?: string; first_name?: string; last_name?: string; username?: string } };
}

/** Looks for the Start press that carries this business's code. True when a chat was connected. */
export async function finishTelegramLink(accountId: string, call: TelegramCall = callTelegram): Promise<boolean> {
  const { linkCode } = await telegramState(accountId);
  if (!linkCode) return false;
  // The newest 100 updates, so old unread chatter can never hide the one we want.
  const reply = await call('getUpdates', { offset: -100, limit: 100, timeout: 0, allowed_updates: ['message'] });
  if (!reply.ok) return false;
  const match = (reply.result as Update[]).find(({ message }) => {
    const [command, code] = (message?.text ?? '').trim().split(/\s+/);
    return /^\/start(@\w+)?$/.test(command ?? '') && code === linkCode;
  });
  if (!match?.message) return false;
  const { chat } = match.message;
  const chatId = String(chat.id);
  const title = chat.title ?? ([chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || 'Telegram chat');
  await prisma.$transaction([
    prisma.telegramChat.deleteMany({ where: { accountId, chatId } }),
    prisma.telegramChat.updateMany({ where: { accountId, linkCode }, data: { chatId, title, linkCode: null, linkedAt: new Date() } }),
  ]);
  await sendTelegram(accountId, '✅ Baza Content Engine is connected. You will get a message here each time a post goes live.', call);
  return true;
}

export async function removeTelegramChat(accountId: string, id: string): Promise<void> {
  await prisma.telegramChat.deleteMany({ where: { id, accountId } });
}

/** Sends to every connected chat of one business. Returns how many got it. Never throws. */
export async function sendTelegram(accountId: string, text: string, call: TelegramCall = callTelegram): Promise<number> {
  try {
    if (call === callTelegram && !telegramReady()) return 0;
    const chats = await prisma.telegramChat.findMany({ where: { accountId, chatId: { not: null } } });
    let sent = 0;
    for (const chat of chats) {
      let chatId = chat.chatId!;
      let reply = await call('sendMessage', { chat_id: chatId, text: text.slice(0, 4000) });
      const movedTo = reply.parameters?.migrate_to_chat_id;
      const wait = reply.parameters?.retry_after;
      if (!reply.ok && movedTo) {
        // A group that grew into a "supergroup" gets a new id.
        chatId = String(movedTo);
        await prisma.telegramChat.update({ where: { id: chat.id }, data: { chatId } });
        reply = await call('sendMessage', { chat_id: chatId, text: text.slice(0, 4000) });
      } else if (!reply.ok && wait && wait <= 10) {
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
        reply = await call('sendMessage', { chat_id: chatId, text: text.slice(0, 4000) });
      }
      if (reply.ok) sent += 1;
      // 403: the person blocked the bot, or it was removed from the group.
      else if (reply.error_code === 403) await prisma.telegramChat.deleteMany({ where: { id: chat.id } });
      else console.error('[telegram] a message was not sent:', reply.error_code ?? '', reply.description ?? '');
    }
    return sent;
  } catch (err) {
    console.error('[telegram] could not send', err instanceof Error ? err.name : 'error');
    return 0;
  }
}

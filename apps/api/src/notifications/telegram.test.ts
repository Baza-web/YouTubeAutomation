import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../prisma/client.js';
import { telegramText } from './post-alert.js';
import { finishTelegramLink, removeTelegramChat, sendTelegram, startTelegramLink, telegramState, type TelegramCall } from './telegram.js';

// Local test database only, with a pretend Telegram: nothing is sent.
const tag = `telegram-${Date.now()}`;
const makeAccount = (name: string) =>
  prisma.account.create({ data: { name, email: `${tag}-${name}@example.test`, passwordHash: 'not-a-real-hash' } });

after(async () => {
  await prisma.telegramChat.deleteMany({ where: { account: { email: { startsWith: tag } } } });
  await prisma.account.deleteMany({ where: { email: { startsWith: tag } } });
  await prisma.$disconnect();
});

function pretend(updates: unknown[], onSend: (body: Record<string, unknown>) => object = () => ({ ok: true })) {
  const sent: Array<Record<string, unknown>> = [];
  const call: TelegramCall = async (method, body) => {
    if (method === 'getUpdates') return { ok: true, result: updates };
    sent.push(body);
    return onSend(body) as { ok: boolean };
  };
  return { call, sent };
}

test('only the chat that pressed Start with the right code is connected, to the right business', async () => {
  const [a, b] = [await makeAccount('a'), await makeAccount('b')];
  const code = await startTelegramLink(a.id);
  const stranger = { message: { text: '/start', chat: { id: 1, first_name: 'Stranger' } } };
  const wrong = { message: { text: '/start abc', chat: { id: 2, first_name: 'Wrong' } } };
  assert.equal(await finishTelegramLink(a.id, pretend([stranger, wrong]).call), false);

  const right = { message: { text: `/start@bot ${code}`, chat: { id: -300, title: 'Baza team' } } };
  const phone = pretend([stranger, wrong, right]);
  assert.equal(await finishTelegramLink(b.id, phone.call), false, 'another business cannot use it');
  assert.equal(await finishTelegramLink(a.id, phone.call), true);
  assert.deepEqual(phone.sent.map((body) => body.chat_id), ['-300']);
  const state = await telegramState(a.id);
  assert.deepEqual(state.chats.map((chat) => chat.title), ['Baza team']);
  assert.equal(state.linkCode, null, 'the link works once');
  assert.equal(await sendTelegram(b.id, 'hi', phone.call), 0);

  await removeTelegramChat(b.id, state.chats[0]!.id);
  assert.equal((await telegramState(a.id)).chats.length, 1, 'another business cannot remove it');
});

test('an old link no longer works', async () => {
  const account = await makeAccount('old');
  const code = await startTelegramLink(account.id);
  await prisma.telegramChat.updateMany({ where: { linkCode: code }, data: { createdAt: new Date(Date.now() - 2 * 3_600_000) } });
  assert.equal(await finishTelegramLink(account.id, pretend([{ message: { text: `/start ${code}`, chat: { id: 5 } } }]).call), false);
});

test('a moved group is followed, and a chat that blocked the bot is dropped', async () => {
  const account = await makeAccount('moved');
  await prisma.telegramChat.create({ data: { accountId: account.id, chatId: '-1', title: 'Group' } });
  const moved = pretend([], (body) => (body.chat_id === '-1' ? { ok: false, parameters: { migrate_to_chat_id: -1001 } } : { ok: true }));
  assert.equal(await sendTelegram(account.id, 'hi', moved.call), 1);
  assert.equal(await sendTelegram(account.id, 'hi', pretend([], () => ({ ok: false, error_code: 403 })).call), 0);
  assert.equal((await telegramState(account.id)).chats.length, 0);
});

test('words: every live link once', () => {
  assert.equal(
    telegramText({ title: 'Silver — posted to YouTube', body: 'Ring', kind: 'POSTED', links: ['https://a.test', null, 'https://a.test', 'https://b.test'] }),
    '✅ Silver — posted to YouTube\n\nRing\n\nhttps://a.test\nhttps://b.test',
  );
});

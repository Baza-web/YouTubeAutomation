import { telegramBotName, telegramReady, telegramState } from '@baza/api';
import { SubmitButton } from '../ui';
import { connectTelegram, disconnectTelegram, finishTelegram, testTelegram } from './telegram-actions';

const RESULT: Record<string, string> = {
  connected: 'Connected. Check Telegram for a hello message.',
  'not-yet': 'No Start press seen yet. Open the link below, press Start in Telegram, then try again.',
  tested: 'Test sent. Check Telegram.',
  failed: 'The test did not go through. Connect the chat again.',
  removed: 'Disconnected. That chat gets no more alerts.',
};

/** Owner only: which Telegram chats get a message when a post goes live. */
export async function TelegramSection({ accountId, result }: { accountId: string; result?: string }) {
  const botName = telegramReady() ? await telegramBotName() : null;
  const { chats, linkCode } = await telegramState(accountId);
  const message = result ? RESULT[result] : undefined;

  return (
    <section className="card telegram-card" id="telegram" style={{ marginTop: '1rem' }}>
      <h2>Telegram alerts</h2>
      <p className="section-hint">A message on your phone each time a post goes live, with links to it.</p>
      {message && (
        <p className="telegram-result" role="status">
          {message}
        </p>
      )}

      {!botName ? (
        <p className="section-hint">
          {telegramReady()
            ? 'Telegram did not accept the bot key, or did not answer. Reload this page; if it stays, check the key.'
            : 'Not set up yet. The site needs its own Telegram bot first.'}
        </p>
      ) : (
        <>
          {chats.length > 0 && (
            <ul className="telegram-chats">
              {chats.map((chat) => (
                <li key={chat.id}>
                  <strong>{chat.title}</strong>
                  <form action={disconnectTelegram}>
                    <input type="hidden" name="id" value={chat.id} />
                    <SubmitButton className="secondary" pendingLabel="Removing…" aria-label={`Disconnect ${chat.title}`}>
                      Disconnect
                    </SubmitButton>
                  </form>
                </li>
              ))}
            </ul>
          )}

          {linkCode ? (
            <>
              <ol className="telegram-steps">
                <li>
                  <a href={`https://t.me/${botName}?start=${linkCode}`} target="_blank" rel="noopener noreferrer">
                    Open in Telegram
                  </a>{' '}
                  and press Start. For a team group,{' '}
                  <a href={`https://t.me/${botName}?startgroup=${linkCode}`} target="_blank" rel="noopener noreferrer">
                    add it to a group
                  </a>{' '}
                  instead.
                </li>
                <li>Come back here and press the button.</li>
              </ol>
              <form action={finishTelegram}>
                <SubmitButton pendingLabel="Checking…">I pressed Start</SubmitButton>
              </form>
            </>
          ) : (
            <div className="telegram-buttons">
              <form action={connectTelegram}>
                <SubmitButton className={chats.length > 0 ? 'secondary' : undefined} pendingLabel="Making a link…">
                  {chats.length > 0 ? 'Connect another chat' : 'Connect Telegram'}
                </SubmitButton>
              </form>
              {chats.length > 0 && (
                <form action={testTelegram}>
                  <SubmitButton className="secondary" pendingLabel="Sending…">
                    Send a test
                  </SubmitButton>
                </form>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

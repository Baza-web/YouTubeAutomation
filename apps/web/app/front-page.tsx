import { EngineLogo } from './logo';
import { TryYes } from './try-yes';
import s from './front-page.module.css';

/** Where a question goes: the group's help desk, which already knows this system by this name. */
const ASK = 'https://operation.baza-boutique.com/help?product=content-engine';

/** What a stranger sees at the front door. People who are signed in get their studio instead (page.tsx). */
export function FrontPage() {
  return (
    <main className={s.page}>
      <TryYes
        top={
          <div className={s.top}>
            <EngineLogo size={44} />
            <a className={`${s.btn} ${s.line}`} href="/login">
              Log in
            </a>
          </div>
        }
        ask={
          <a className={`${s.btn} ${s.line}`} href={ASK}>
            Ask us about it
          </a>
        }
      />

      <div className={s.steps}>
        <section className={s.step}>
          <div>
            <h2>Look, then swipe</h2>
            <p>Each video waits for you with its caption ready. Say yes, say no, or leave it for later.</p>
          </div>
          <Phone src="/front/screen-review.webp" alt="A video waiting on a phone, with its caption, and buttons for no, later and yes." />
        </section>
        <section className={`${s.step} ${s.flip}`}>
          <div>
            <h2>Fix it without leaving</h2>
            <p>Trim a clip, add words or add sound, right there on your phone.</p>
          </div>
          <Phone src="/front/screen-editor.webp" alt="The clip editor on a phone, with the video, its timeline, and buttons to trim, add audio and add text." />
        </section>
        <section className={s.step}>
          <div>
            <h2>See the whole week</h2>
            <p>Every brand has its own schedule. Hold a post by its mark and drag it to another day.</p>
          </div>
          <Phone src="/front/screen-schedule.webp" alt="One brand's schedule on a phone: seven days, and the posts that go out on them." />
        </section>
        <section className={`${s.step} ${s.flip} ${s.ads}`}>
          <div>
            <h2>Know which ads work</h2>
            <p>Your Facebook and Instagram ads, sorted into working and not working, with the reason in plain words. It only reads them: every change stays in your hands.</p>
          </div>
          <img
            className={s.glass}
            src="/front/ads.webp"
            alt="Two ads, one marked Not working and one marked Working, each with the reason in plain words, and a suggestion to give the working ad more budget, with Agree and No buttons."
            width={1200}
            height={900}
            loading="lazy"
          />
        </section>
        <p className={s.note}>The screens are real. The posts, times and numbers in them are samples.</p>
      </div>

      <section className={s.end}>
        <h2>Your next post is one yes away</h2>
        <p>Already with us? Your brands are waiting.</p>
        <div>
          <a className={s.btn} href="/login">
            Log in
          </a>
          <a className={`${s.btn} ${s.line}`} href={ASK}>
            Ask us about it
          </a>
        </div>
      </section>
    </main>
  );
}

function Phone({ src, alt }: { src: string; alt: string }) {
  return (
    <div className={s.pic}>
      <img className={s.phone} src={src} alt={alt} width={693} height={1500} loading="lazy" />
    </div>
  );
}

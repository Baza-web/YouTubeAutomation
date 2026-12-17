import { test } from 'node:test';
import assert from 'node:assert/strict';
import { automaticEditorState, isAccountMusicUrl, AUTO_MUSIC_VOLUME } from './library-music.js';

test('only the account\u2019s own music folder in the app\u2019s Blob store counts', () => {
  const own = 'https://abc.public.blob.vercel-storage.com/music/acct1/song.mp3';
  assert.equal(isAccountMusicUrl(own, 'acct1'), true);
  assert.equal(isAccountMusicUrl(own, 'acct2'), false, 'another business cannot use it');
  assert.equal(isAccountMusicUrl('https://evil.example.com/music/acct1/song.mp3', 'acct1'), false);
  assert.equal(isAccountMusicUrl('http://abc.public.blob.vercel-storage.com/music/acct1/song.mp3', 'acct1'), false);
  assert.equal(isAccountMusicUrl('https://abc.public.blob.vercel-storage.com/drive-library/x.mp4', 'acct1'), false);
  assert.equal(isAccountMusicUrl('not a url', 'acct1'), false);
});

test('an automatic video opens in the editor with its song and no text', () => {
  const state = JSON.parse(
    automaticEditorState({ trackId: 't1', trackName: 'My song', bytes: Buffer.alloc(0), extension: 'mp3' }),
  );
  assert.equal(state.text, '');
  assert.equal(state.musicTrackId, 't1');
  assert.equal(state.musicTrackName, 'My song');
  assert.equal(state.musicVolume, AUTO_MUSIC_VOLUME);

  const none = JSON.parse(automaticEditorState(null));
  assert.equal(none.text, '');
  assert.equal(none.musicTrackId, null);
});

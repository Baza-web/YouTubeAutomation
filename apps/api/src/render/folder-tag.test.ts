import assert from 'node:assert/strict';
import { folderTag, withFolderTag } from './folder-tag.js';

const cases: Array<[string | null, string | null]> = [
  ['GB 1111', 'GB1111'],
  ['GB 2048', 'GB2048'],
  ['SG 053', 'SG053'],
  ['BZ1320 Bi Color - 8.03 Carats - Parti Sapphire', 'BZ1320'],
  ['BZ922-whisky sapphire-12.00', 'BZ922'],
  ['OBK-IMD010 Grossular Garnet', 'OBK-IMD010'],
  ['OBK-IMD012 Blue 3.08 BZ Half', 'OBK-IMD012'],
  ['BWY001', 'BWY001'],
  ['Edited', null],
  ['Teal Sapphire', null],
  ['ALL CONTENT - CGB', null],
  ['GIA Certificates', null],
  ['Insta/Facebook AD Posts', null],
  ['Pink & Purple Sapphire', null],
  [null, null],
];
for (const [name, want] of cases) assert.equal(folderTag(name), want, String(name));

assert.equal(withFolderTag('Lovely teal stone.', 'GB1111'), 'Lovely teal stone.\n\n[GB1111]');
assert.equal(withFolderTag('Lovely teal stone.\n\n[GB1111]', 'GB1111'), 'Lovely teal stone.\n\n[GB1111]');
assert.equal(withFolderTag('Lovely.\n\n[SG053]', 'GB1111'), 'Lovely.\n\n[GB1111]');
assert.equal(withFolderTag('Lovely.', null), 'Lovely.');
console.log('folder-tag: all checks passed');

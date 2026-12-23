import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_DRIVE_FOLDERS, brandDriveFolders, changeDriveFolders, changePriorityFolders, parseExtraDriveFolders } from './drive-folders.js';

// The picker's rules for a brand's Drive folders. Pure functions: no database, no Drive.

const main = { id: 'MAIN_FOLDER_1', name: '1. BAZA GEMS' };
const extra = { id: 'EXTRA_FOLDER_2', name: '2. Maison Dor' };

test('A brand lists its main folder first, then the others, each once', () => {
  const folders = brandDriveFolders({
    driveFolderId: main.id,
    driveFolderName: main.name,
    extraDriveFolders: JSON.stringify([extra, extra, main, { id: 'bad id with spaces', name: 'x' }]),
  });
  assert.deepEqual(folders, [main, extra]);
  assert.deepEqual(brandDriveFolders({ driveFolderId: null, extraDriveFolders: JSON.stringify([extra]) }), [], 'no main folder means Drive is not in use');
  assert.deepEqual(brandDriveFolders({ driveFolderId: 'root', extraDriveFolders: JSON.stringify([extra]) }), [{ id: 'root', name: 'My Drive' }]);
  assert.deepEqual(parseExtraDriveFolders('not json'), []);
});

test('Use replaces, Add adds, Remove takes one away, Clear stops using Drive', () => {
  assert.deepEqual(changeDriveFolders([main], { mode: 'use', folder: extra }), { folders: [extra] });
  assert.deepEqual(changeDriveFolders([main], { mode: 'add', folder: extra }), { folders: [main, extra] });
  assert.deepEqual(changeDriveFolders([main, extra], { mode: 'add', folder: extra }), { folders: [main, extra] }, 'adding twice changes nothing');
  assert.deepEqual(changeDriveFolders([main, extra], { mode: 'remove', folder: main }), { folders: [extra] }, 'the next folder becomes the main one');
  assert.deepEqual(changeDriveFolders([main, extra], { mode: 'clear' }), { folders: [] });
});

test('My Drive cannot be mixed with other folders, nothing odd is saved, and there is a limit', () => {
  assert.ok('error' in changeDriveFolders([{ id: 'root', name: 'My Drive' }], { mode: 'add', folder: extra }));
  assert.ok('error' in changeDriveFolders([main], { mode: 'add', folder: { id: 'root', name: 'My Drive' } }));
  assert.ok('error' in changeDriveFolders([main], { mode: 'add', folder: { id: "x' or 1=1", name: 'odd' } }));
  const ten = Array.from({ length: MAX_DRIVE_FOLDERS }, (_, i) => ({ id: `FOLDER_NUMBER_${i}`, name: `${i}` }));
  assert.ok('error' in changeDriveFolders(ten, { mode: 'add', folder: extra }));
});

test('A brand can have two priority folders, never the whole of My Drive', () => {
  const one = changePriorityFolders([], { mode: 'add', folder: main });
  assert.deepEqual(one, { folders: [main] });
  const two = changePriorityFolders([main], { mode: 'add', folder: extra });
  assert.deepEqual(two, { folders: [main, extra] });
  assert.ok('error' in changePriorityFolders([main, extra], { mode: 'add', folder: { id: 'THIRD_FOLDER_3', name: 'x' } }));
  assert.ok('error' in changePriorityFolders([], { mode: 'add', folder: { id: 'root', name: 'My Drive' } }));
  assert.deepEqual(changePriorityFolders([main, extra], { mode: 'remove', folder: main }), { folders: [extra] });
});

import { describe, it, expect } from 'vitest';
import { recordingFolderUrl, folderUrl } from '../hostFolder';

describe('hostFolder', () => {
  it('encodes each part of a recording path', () => {
    expect(
      recordingFolderUrl('/data/recordings/koofr/TV_Shows/Match été/a b.mkv')
    ).toBe(
      'dispatcharr-dossier://ouvrir/enregistrements/koofr/TV_Shows/Match%20%C3%A9t%C3%A9/a%20b.mkv'
    );
  });

  it('gives no link without a path in the recordings folder', () => {
    expect(recordingFolderUrl(undefined)).toBeNull();
    expect(recordingFolderUrl('/etc/passwd')).toBeNull();
  });

  it('builds a downloads link', () => {
    expect(folderUrl('telechargements', 'koofr/Films/A?.mkv')).toBe(
      'dispatcharr-dossier://ouvrir/telechargements/koofr/Films/A%3F.mkv'
    );
  });
});

// A web page cannot open the Finder: these links are handled on the Mac that
// runs Dispatcharr by the small app built from docker/ouvrir-dossier.sh.
const RECORDINGS = '/data/recordings/';

export const isOnHost = () =>
  ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

export const folderUrl = (area, relativePath) =>
  `dispatcharr-dossier://ouvrir/${area}/${relativePath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;

export const recordingFolderUrl = (filePath) =>
  filePath?.startsWith(RECORDINGS)
    ? folderUrl('enregistrements', filePath.slice(RECORDINGS.length))
    : null;

export const openFolder = (url) => {
  window.location.href = url;
};

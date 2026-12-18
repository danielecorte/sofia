// Edizione chiosco di sofIA: il pacchetto per il mini PC dedicato (Debian 13 senza desktop, sotto cage).
// Stessi sorgenti dell'edizione per il PC, ma un'altra app: si chiama sofia-chiosco, si installa accanto
// all'altra, parte sempre in modalità chiosco e non si aggiorna da sola (lo fa lo script del chiosco, che
// segue solo le release chiosco-v…). Compila con:  npx electron-builder --config chiosco.config.js
const { win, nsis, publish, ...base } = require('./package.json').build; // eslint-disable-line no-unused-vars

module.exports = {
  ...base,
  appId: 'com.github.danielecorte.sofia.chiosco',
  productName: 'sofIA-chiosco',
  artifactName: 'sofIA-chiosco-${version}-${os}-${arch}.${ext}',
  extraMetadata: { name: 'sofia-chiosco', productName: 'sofIA-chiosco', sofiaEdition: 'chiosco' },
  linux: {
    ...base.linux,
    target: ['deb'],
    executableName: 'sofia-chiosco',
    synopsis: 'sofIA in modalità chiosco (dispositivo dedicato)',
  },
  // Lo script del chiosco viaggia con il pacchetto: l'aggiornamento notturno ne installa la versione nuova.
  extraResources: [...base.extraResources, { from: '../installer/chiosco/installa_chiosco.sh', to: 'installa_chiosco.sh' }],
  deb: {}, // niente «replaces» dell'edizione per il PC: sono due app diverse
};

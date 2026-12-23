// The Microsoft Store package: `npm run dist:store`. Everything not named here is the same as the normal build in package.json.
// The three identity values come from Partner Center -> the app -> Product identity. Until they are set, this builds a TEST package
// that the Store does not accept.
const { build } = require('../package.json')
const { STORE_IDENTITY_NAME, STORE_PUBLISHER, STORE_PUBLISHER_NAME } = process.env

module.exports = {
  ...build,
  publish: null, // the Store updates the app, so no update feed goes in
  win: { ...build.win, target: [{ target: 'appx', arch: ['x64'] }] },
  appx: {
    applicationId: 'DZAVector',
    identityName: STORE_IDENTITY_NAME || 'DZAdevs.DZAVector.Test',
    publisher: STORE_PUBLISHER || 'CN=DZA Vector Test',
    publisherDisplayName: STORE_PUBLISHER_NAME || 'DZA devs',
    displayName: 'DZA Vector',
    backgroundColor: 'transparent',
    languages: ['en-US'],
    minVersion: '10.0.19041.0',
    maxVersionTested: '10.0.26100.0',
    capabilities: ['runFullTrust', 'internetClient', 'microphone'],
    customExtensionsPath: 'store/extensions.xml',
    artifactName: 'DZA-Vector-Store.${ext}',
  },
}

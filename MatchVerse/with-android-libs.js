const { withGradleProperties } = require('expo/config-plugins');
// Extract ABI-specific native libraries so Android native-bridge devices load the installed ABI.
module.exports = (config) =>
  withGradleProperties(config, (c) => {
    const key = 'expo.useLegacyPackaging';
    c.modResults = c.modResults.filter((item) => item.key !== key);
    c.modResults.push({ type: 'property', key, value: 'true' });
    return c;
  });

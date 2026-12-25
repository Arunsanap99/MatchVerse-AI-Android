const { withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs'),
  path = require('node:path');
function install(root) {
  const dir = path.join(root, 'app/src/main/java/ai/matchverse/careers');
  fs.copyFileSync(path.join(__dirname, 'native/MatchTools.kt'), path.join(dir, 'MatchTools.kt'));
  for (const [file, key, anchor, statement] of [
    [
      path.join(dir, 'MainApplication.kt'),
      'add(MatchToolsPackage())',
      'PackageList(this).packages.apply {',
      'add(MatchToolsPackage())',
    ],
    [
      path.join(root, 'app/build.gradle'),
      'com.google.mlkit:text-recognition',
      'dependencies {',
      "implementation 'com.google.mlkit:text-recognition:16.0.1'",
    ],
  ]) {
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes(key)) continue;
    if (!text.includes(anchor)) throw Error('Android integration anchor missing');
    fs.writeFileSync(file, text.replace(anchor, anchor + '\n        ' + statement));
  }
}
module.exports = (config) =>
  withDangerousMod(config, [
    'android',
    async (mod) => {
      install(mod.modRequest.platformProjectRoot);
      return mod;
    },
  ]);
module.exports.install = install;

const { withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs'),
  path = require('node:path');
function install(root) {
  const gradle = path.join(root, 'app/build.gradle');
  const source = fs.readFileSync(gradle, 'utf8');
  const debugBlock = /(buildTypes\s*\{\s*debug\s*\{)([^{}]*)(?=\})/;
  const match = source.match(debugBlock);
  if (!match) throw Error('Android debug buildTypes block missing');
  if (!/applicationIdSuffix\s+['"]\.debug['"]/.test(match[2])) {
    if (/applicationIdSuffix/.test(match[2])) throw Error('Unexpected debug applicationIdSuffix');
    fs.writeFileSync(gradle, source.replace(debugBlock, '$1\n            applicationIdSuffix ".debug"$2'));
  }
  const debugGoogle = process.env.GOOGLE_SERVICES_DEBUG_JSON;
  if (debugGoogle) {
    const contents = fs.readFileSync(path.resolve(__dirname, debugGoogle), 'utf8');
    const config = JSON.parse(contents);
    if (config.private_key || !config.client?.some(client =>
      client.client_info?.android_client_info?.package_name === 'ai.matchverse.careers.debug'
    )) throw Error('Expected a Firebase Android client for ai.matchverse.careers.debug');
    const target = path.join(root, 'app/src/debug/google-services.json');
    fs.mkdirSync(path.dirname(target), {recursive:true});
    fs.writeFileSync(target, contents);
  }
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

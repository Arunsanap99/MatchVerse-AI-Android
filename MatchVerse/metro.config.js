const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const config = getDefaultConfig(__dirname);

// The installed Reanimated package ships complete JS modules but omits several TSX sources.
config.resolver.resolveRequest=(context,name,platform)=>{
 if(name==='react-native-reanimated')return {type:'sourceFile',filePath:require.resolve('react-native-reanimated/lib/module/index.js')};
 return context.resolveRequest(context,name,platform);
};
module.exports = withNativeWind(config, { input: './src/global.css' });

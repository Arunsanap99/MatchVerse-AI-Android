const fs = require('node:fs');
const path = require('node:path');
module.exports = ({ config }) => {
  const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
  const google = process.env.GOOGLE_SERVICES_JSON;
  const isPlayStore = process.env.EXPO_PUBLIC_DISTRIBUTION === 'play_store';
  if (
    process.env.EAS_BUILD_PROFILE?.startsWith('production') &&
    (!projectId ||
      !google ||
      !process.env.EXPO_PUBLIC_API_BASE_URL?.startsWith('https://') ||
      !process.env.EXPO_PUBLIC_SUPABASE_URL ||
      !process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
  )
    throw Error(
      'Production requires EAS project ID, Google services file, HTTPS backend and public Supabase configuration',
    );
  if (projectId && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(projectId)) {
    throw Error('Expected the EAS project UUID in EXPO_PUBLIC_EAS_PROJECT_ID');
  }
  if (google) {
    let services;
    try {
      services = JSON.parse(fs.readFileSync(path.resolve(__dirname, google), 'utf8'));
    } catch {
      throw Error('GOOGLE_SERVICES_JSON must point to a readable Firebase Android configuration file');
    }
    if (services?.private_key || services?.type === 'service_account') {
      throw Error('Never bundle the FCM service account. Use the Firebase Android client configuration.');
    }
    if (services?.project_info?.project_id !== 'matchverse-ai-da83c') {
      throw Error('Firebase client must belong to MatchVerse');
    }
    const matching =
      Array.isArray(services?.client) &&
      services.client.some(
        (client) =>
          client?.client_info?.android_client_info?.package_name === config.android.package &&
          !!client.client_info.mobilesdk_app_id,
      );
    if (!matching || !services?.project_info?.project_number) {
      throw Error('Firebase Android client must match ' + config.android.package);
    }
  }
  const basePermissions = Array.isArray(config.android?.permissions) ? config.android.permissions : [];
  const permissions = isPlayStore
    ? basePermissions.filter((p) => p !== 'android.permission.REQUEST_INSTALL_PACKAGES')
    : basePermissions;
  return {
    ...config,
    android: {
      ...config.android,
      permissions,
      ...(google ? { googleServicesFile: google } : {}),
    },
    extra: {
      ...config.extra,
      distribution: isPlayStore ? 'play_store' : 'github',
      ...(projectId ? { eas: { projectId } } : {}),
    },
  };
};

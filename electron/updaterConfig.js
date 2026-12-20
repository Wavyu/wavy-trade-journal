import fs from 'node:fs';
import path from 'node:path';

export function isUpdaterConfigured(
  rootDir,
  { isPackaged = false, resourcesPath = '' } = {}
) {
  if (!isPackaged) {
    return { ok: false, reason: 'Auto-updates only run in packaged builds.', releaseUrl: null };
  }

  // electron-builder strips "build" from packaged app.asar/package.json and writes
  // the publish feed configuration into resources/app-update.yml.
  if (resourcesPath) {
    const appUpdateYmlPath = path.join(resourcesPath, 'app-update.yml');
    try {
      if (fs.existsSync(appUpdateYmlPath)) {
        const yml = fs.readFileSync(appUpdateYmlPath, 'utf8');
        const hasProvider = /^\s*provider\s*:\s*\S+/m.test(yml);
        const ownerMatch = /^\s*owner\s*:\s*['"]?([^'"\r\n#]+?)['"]?\s*$/m.exec(yml);
        const repoMatch = /^\s*repo\s*:\s*['"]?([^'"\r\n#]+?)['"]?\s*$/m.exec(yml);
        const hasUrl = /^\s*url\s*:\s*\S+/m.test(yml);
        const owner = ownerMatch?.[1]?.trim() || '';
        const repo = repoMatch?.[1]?.trim() || '';
        if (hasProvider && ((owner && owner !== 'YOUR_GITHUB_USERNAME' && repo) || hasUrl)) {
          const releaseUrl =
            owner && repo ? `https://github.com/${owner}/${repo}/releases/latest` : null;
          return { ok: true, reason: '', releaseUrl };
        }
      }
    } catch {
      // Fall through to package.json check
    }
  }

  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const publishList = Array.isArray(pkg?.build?.publish)
      ? pkg.build.publish
      : pkg?.build?.publish
        ? [pkg.build.publish]
        : [];
    const first = publishList[0];
    if (!first || !first.owner || first.owner === 'YOUR_GITHUB_USERNAME') {
      return {
        ok: false,
        reason: 'GitHub release repo not configured yet (see RELEASE_GUIDE.md).',
        releaseUrl: null,
      };
    }
    const releaseUrl =
      first.owner && first.repo
        ? `https://github.com/${first.owner}/${first.repo}/releases/latest`
        : null;
    return { ok: true, reason: '', releaseUrl };
  } catch {
    return { ok: false, reason: 'Could not read updater configuration.', releaseUrl: null };
  }
}

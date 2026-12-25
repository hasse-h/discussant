const fs = require('fs');
const { FusesPlugin } = require('@electron-forge/plugin-fuses');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');

const { execFileSync } = require('child_process');
const path = require('path');

// Local builds are ad-hoc signed by default, and their designated requirement is the cdhash, which changes on every
// build, so macOS forgets the privacy permissions (Accessibility, microphone, screen recording) after each rebuild.
// Re-sign the packaged app with a stable identity so the requirement stays the same: DISCUSSANT_SIGN_IDENTITY if set,
// otherwise the self-signed "Whitsun Local Signing" certificate in the login keychain when it exists.
const LOCAL_SIGN_IDENTITY = 'Whitsun Local Signing';

function findLocalSignIdentity() {
    if (process.env.DISCUSSANT_SIGN_IDENTITY) return null; // forge already signs with that identity
    try {
        const ids = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
        return ids.includes(`"${LOCAL_SIGN_IDENTITY}"`) ? LOCAL_SIGN_IDENTITY : null;
    } catch {
        return null;
    }
}

const extraResource = ['./src/assets/SystemAudioDump'];
if (fs.existsSync('./src/assets/MeetingChatReader')) {
    extraResource.push('./src/assets/MeetingChatReader');
}

module.exports = {
    packagerConfig: {
        asar: true,
        extraResource,
        name: 'Whitsun',
        // Keep the previous bundle identifier so macOS treats the renamed app as the same app
        // (microphone and screen & system audio recording permissions stay granted).
        appBundleId: 'com.electron.discussant',
        icon: 'src/assets/logo',
        extendInfo: {
            NSMicrophoneUsageDescription: 'Whitsun listens to your microphone to transcribe the meeting and answer questions.',
            NSAudioCaptureUsageDescription: 'Whitsun captures system audio to transcribe the other meeting participants.',
            NSScreenCaptureUsageDescription: 'Whitsun captures the screen only when you ask it about what is shown.',
        },
        // Keep dev-only files out of the app bundle. Patterns are matched against paths relative to the project root.
        ignore: [
            /^\/\.git($|\/)/,
            /^\/\.github($|\/)/,
            /^\/\.vscode($|\/)/,
            /^\/\.claude($|\/)/,
            /^\/test($|\/)/,
            /^\/out($|\/)/,
            /^\/docs($|\/)/,
            /^\/src\/assets\/old($|\/)/,
            /^\/src\/assets\/SystemAudioDump$/, // shipped via extraResource instead
            /^\/src\/assets\/MeetingChatReader$/, // shipped via extraResource instead
            /^\/(CLAUDE|AGENTS|README|CHANGELOG)\.md$/,
            /^\/\.(prettierrc|prettierignore|gitignore|editorconfig|env.*)$/,
            /^\/entitlements\.plist$/,
            /^\/forge\.config\.js$/,
        ],
        // Signing is opt-in: set DISCUSSANT_SIGN_IDENTITY to a "Developer ID Application" identity to sign with entitlements.plist.
        // Unset, `npm run package` produces a local unsigned/ad-hoc build.
        ...(process.env.DISCUSSANT_SIGN_IDENTITY
            ? {
                  osxSign: {
                      identity: process.env.DISCUSSANT_SIGN_IDENTITY,
                      optionsForFile: () => ({ entitlements: 'entitlements.plist' }),
                  },
              }
            : {}),
    },
    hooks: {
        postPackage: async (_forgeConfig, packageResult) => {
            if (packageResult.platform !== 'darwin') return;
            const identity = findLocalSignIdentity();
            if (!identity) return;
            for (const outputPath of packageResult.outputPaths) {
                const appPath = path.join(outputPath, 'Whitsun.app');
                if (!fs.existsSync(appPath)) continue;
                // Runs after packaging is finished, so nothing changes Info.plist afterwards.
                execFileSync('codesign', ['--force', '--deep', '--sign', identity, appPath], { stdio: 'inherit' });
                execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
                console.log(`Signed ${appPath} with "${identity}"`);
            }
        },
    },
    rebuildConfig: {},
    makers: [
        {
            name: '@electron-forge/maker-squirrel',
            config: {
                name: 'discussant',
                productName: 'Whitsun',
                shortcutName: 'Whitsun',
                createDesktopShortcut: true,
                createStartMenuShortcut: true,
            },
        },
        {
            name: '@electron-forge/maker-dmg',
            platforms: ['darwin'],
        },
        {
            name: '@reforged/maker-appimage',
            platforms: ['linux'],
            config: {
                options: {
                    name: 'Whitsun',
                    productName: 'Whitsun',
                    genericName: 'AI Assistant',
                    description: 'Real-time meeting Q&A assistant',
                    categories: ['Office'],
                    icon: 'src/assets/logo.png',
                },
            },
        },
    ],
    plugins: [
        {
            name: '@electron-forge/plugin-auto-unpack-natives',
            config: {},
        },
        // Fuses are used to enable/disable various Electron functionality
        // at package time, before code signing the application
        new FusesPlugin({
            version: FuseVersion.V1,
            [FuseV1Options.RunAsNode]: false,
            [FuseV1Options.EnableCookieEncryption]: true,
            [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
            [FuseV1Options.EnableNodeCliInspectArguments]: false,
            [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
            [FuseV1Options.OnlyLoadAppFromAsar]: true,
        }),
    ],
};

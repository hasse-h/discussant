const fs = require('fs');
const { FusesPlugin } = require('@electron-forge/plugin-fuses');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');

const extraResource = ['./src/assets/SystemAudioDump'];
if (fs.existsSync('./src/assets/MeetingChatReader')) {
    extraResource.push('./src/assets/MeetingChatReader');
}

module.exports = {
    packagerConfig: {
        asar: true,
        extraResource,
        name: 'White Sun',
        // Keep the previous bundle identifier so macOS treats the renamed app as the same app
        // (microphone and screen & system audio recording permissions stay granted).
        appBundleId: 'com.electron.discussant',
        icon: 'src/assets/logo',
        extendInfo: {
            NSMicrophoneUsageDescription: 'White Sun listens to your microphone to transcribe the meeting and answer questions.',
            NSAudioCaptureUsageDescription: 'White Sun captures system audio to transcribe the other meeting participants.',
            NSScreenCaptureUsageDescription: 'White Sun captures the screen only when you ask it about what is shown.',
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
    rebuildConfig: {},
    makers: [
        {
            name: '@electron-forge/maker-squirrel',
            config: {
                name: 'discussant',
                productName: 'White Sun',
                shortcutName: 'White Sun',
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
                    name: 'White Sun',
                    productName: 'White Sun',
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

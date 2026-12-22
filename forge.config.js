const { FusesPlugin } = require('@electron-forge/plugin-fuses');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');

module.exports = {
    packagerConfig: {
        asar: true,
        extraResource: ['./src/assets/SystemAudioDump'],
        name: 'Discussant',
        icon: 'src/assets/logo',
        extendInfo: {
            NSMicrophoneUsageDescription: 'Discussant listens to your microphone to transcribe the meeting and answer questions.',
            NSAudioCaptureUsageDescription: 'Discussant captures system audio to transcribe the other meeting participants.',
            NSScreenCaptureUsageDescription: 'Discussant captures the screen only when you ask it about what is shown.',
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
                productName: 'Discussant',
                shortcutName: 'Discussant',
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
                    name: 'Discussant',
                    productName: 'Discussant',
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

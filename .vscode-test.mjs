import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
	files: 'out/test/**/*.test.js',
	// CI runs the oldest supported version (engines.vscode) and the current release.
	version: process.env.VSCODE_TEST_VERSION || 'stable',
	mocha: {
		ui: 'tdd',
		timeout: 20000,
	},
});

import typescriptEslint from 'typescript-eslint';

export default [
	{
		files: ['**/*.ts'],
		plugins: { '@typescript-eslint': typescriptEslint.plugin },
		languageOptions: {
			parser: typescriptEslint.parser,
			ecmaVersion: 2023,
			sourceType: 'module',
			parserOptions: { projectService: true },
		},
		rules: {
			'@typescript-eslint/no-floating-promises': 'error',
			'@typescript-eslint/no-misused-promises': 'error',
			curly: ['error', 'multi-line'],
			eqeqeq: 'error',
			'no-throw-literal': 'error',
			semi: 'error',
		},
	},
	{
		// The core must stay a plain Node module.
		files: ['src/core/**/*.ts'],
		rules: { 'no-restricted-imports': ['error', 'vscode'] },
	},
];

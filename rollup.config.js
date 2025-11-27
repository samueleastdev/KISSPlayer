const typescript = require('rollup-plugin-typescript2');
const { babel } = require('@rollup/plugin-babel');

module.exports = [
    {
        input: 'src/index.ts',
        output: [
            { file: 'dist/kissplayer.cjs.js', format: 'cjs', sourcemap: true },
            { file: 'dist/kissplayer.esm.js', format: 'esm', sourcemap: true },
        ],
        plugins: [typescript()],
    },
    {
        input: 'src/index.ts',
        output: {
            file: 'public/kissplayer.js',
            format: 'iife',
            name: 'KissPlayer',
            sourcemap: false,
        },
        plugins: [
            typescript({
                tsconfig: 'tsconfig.json',
            }),

            babel({
                babelHelpers: 'bundled',
                exclude: 'node_modules/**',
                presets: [
                    [
                        '@babel/preset-env',
                        {
                            targets: {
                                browsers: ['last 2 versions', 'Safari >= 7'],
                            },
                            useBuiltIns: false,
                            modules: false,
                            bugfixes: true,
                        },
                    ],
                ],
            }),
        ],
    },
];

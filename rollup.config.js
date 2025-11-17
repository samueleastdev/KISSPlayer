const typescript = require('rollup-plugin-typescript2');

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
      sourcemap: true,
    },
    plugins: [
      typescript({
        tsconfig: 'tsconfig.json',
        clean: true,
      }),
    ],
  },
];

# Vendored third-party files

Served from our own origin. No CDN, no import map.

## three.js 0.188.0

- Source: npm package `three@0.188.0` (`npm pack three@0.188.0`), https://registry.npmjs.org/three/-/three-0.188.0.tgz
- Registry integrity: `sha512-GaivmqgAanchd5Jcw3qV2BY6HwWjkJsYDIuG7MHFNAiVFqrJJjgUtZR+wfCNNIfoWb7pFGcI5nywzfeyvCamYg==`
- Licence: MIT, kept in `pwa/lib/three/LICENSE`
- The two build files used as input, `build/three.module.js` and `build/three.core.js` (this release ships no minified build), are not committed. Their SHA-256:
  - `three.module.js` `39285d39d35cc2200d6f702a4ecdd72289ee905fdc47efee823b3b254221e25d`
  - `three.core.js` `d1b39908842386771ba74ea324af1e0e9778f9c3667a95fb2e4bef07038519a7`
- `three.hero.min.js` is a one-off tree-shaken bundle of only the names `ocp-hero3d.js` uses, made with esbuild 0.28.2. esbuild is not a dependency of the app.
- Compressed size (gzip -9): 137433 bytes, down from 430632 for the two full files.

To rebuild, put the two build files in `pwa/lib/three/`, write `entry.js` as
`export { AmbientLight, BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DirectionalLight, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshLambertMaterial, PerspectiveCamera, Points, PointsMaterial, Scene, TorusGeometry, WebGLRenderer, setConsoleFunction } from './three.module.js';` beside them, then run
`esbuild entry.js --bundle --format=esm --minify --legal-comments=none --outfile=three.hero.min.js`
with this banner: `/*! three.js 0.188.0 (MIT, see ./LICENSE) - tree-shaken bundle, see docs/vendored.md. Copyright 2010-2026 three.js authors. */`
Adding a `THREE.` name to `ocp-hero3d.js` means rebuilding.

| File | SHA-256 |
|---|---|
| `pwa/lib/three/three.hero.min.js` | `d11955d2a87186568b499097f4f59ed6c91ca92358c4965229aac5d17d67eaea` |
| `pwa/lib/three/LICENSE` | `8b378ebe60e2fe500158cb0ac71cb5e8b7d92953c2abcc63a0eb90499653b5bc` |
